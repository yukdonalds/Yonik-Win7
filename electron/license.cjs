const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/** Days of free use from first launch. */
const TRIAL_DAYS = 30;
/** Each activation key is valid for this many days from issue. */
const LICENSE_DAYS = 365;

/**
 * Ed25519 public key only — private key lives in scripts/keys/ (gitignored).
 * Colleagues who unpack the app can verify keys but cannot mint new ones.
 */
const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAUHZyMeRJtnxZFugA+J2cdZdmNnO3WB619MYnHEqrbMg=
-----END PUBLIC KEY-----
`;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

function isPackagedApp() {
  try {
    const { app } = require('electron');
    return Boolean(app?.isPackaged);
  } catch {
    return false;
  }
}

function licenseFilePath() {
  // Lazy-require so `npm run license:keygen` can import verify helpers without Electron.
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'license.json');
}

/**
 * Durable trial identity — survives uninstall and deleting Electron userData.
 * - HKCU registry (not removed by NSIS uninstall)
 * - %LOCALAPPDATA%\YOINK-Win7\… (outside Roaming userData)
 */
function durableFilePath() {
  const local =
    process.env.LOCALAPPDATA ||
    path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const name = isPackagedApp() ? 'license-state.json' : 'license-state-dev.json';
  return path.join(local, 'YOINK-Win7', name);
}

function registryKeyPath() {
  return isPackagedApp()
    ? 'HKCU\\Software\\YOINK-Win7\\License'
    : 'HKCU\\Software\\YOINK-Win7\\LicenseDev';
}

function randomCode(groups = 4, groupLen = 4) {
  const bytes = crypto.randomBytes(groups * groupLen);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0 && i % groupLen === 0) out += '-';
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function normalizeCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function formatCode(raw) {
  const n = normalizeCode(raw);
  const parts = [];
  for (let i = 0; i < n.length; i += 4) {
    parts.push(n.slice(i, i + 4));
  }
  return parts.join('-');
}

function ymdFromDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function parseYmd(ymd) {
  const s = String(ymd || '');
  if (!/^\d{8}$/.test(s)) return null;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  const dt = new Date(y, m - 1, d, 23, 59, 59, 999);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function b64urlToBuf(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64');
}

function buildPayload(installNorm, expiryYmd) {
  return `${installNorm}|${expiryYmd}`;
}

/**
 * License key format (offline, public-key signed):
 *   Y1.<base64url(payload)>.<base64url(ed25519-sig)>
 * payload = INSTALLCODE|YYYYMMDD
 */
function verifyLicenseKey(installCode, licenseKey) {
  const raw = String(licenseKey || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'Y1') {
    return { ok: false, error: 'Invalid key format (need a Y1… key from the new keygen)' };
  }
  let payload;
  let sig;
  try {
    payload = b64urlToBuf(parts[1]).toString('utf8');
    sig = b64urlToBuf(parts[2]);
  } catch {
    return { ok: false, error: 'Corrupt key encoding' };
  }
  const [payloadInstall, expiryYmd] = payload.split('|');
  if (!payloadInstall || !expiryYmd) {
    return { ok: false, error: 'Corrupt key payload' };
  }
  const installNorm = normalizeCode(installCode);
  if (normalizeCode(payloadInstall) !== installNorm) {
    return { ok: false, error: 'Key does not match this install' };
  }
  const expiry = parseYmd(expiryYmd);
  if (!expiry) return { ok: false, error: 'Invalid key date' };

  const ok = crypto.verify(
    null,
    Buffer.from(payload, 'utf8'),
    crypto.createPublicKey(PUBLIC_KEY_PEM),
    sig,
  );
  if (!ok) return { ok: false, error: 'Key signature invalid' };
  return { ok: true, expiryYmd, expiresAt: expiry.toISOString() };
}

/** In-memory cache — avoid disk reads on every PrintScreen / IPC check. */
let storeCache = null;
let statusCache = null;
let statusCacheAt = 0;
const STATUS_TTL_MS = 30_000;

function normalizeStore(data) {
  if (!data || typeof data !== 'object') return null;
  if (!data.installCode || !data.firstRunAt) return null;
  const first = Date.parse(data.firstRunAt);
  if (!Number.isFinite(first)) return null;
  return {
    installCode: formatCode(data.installCode),
    firstRunAt: new Date(first).toISOString(),
    licenseKey: data.licenseKey || null,
    licensedUntil: data.licensedUntil || null,
  };
}

function readLocalStore() {
  const file = licenseFilePath();
  try {
    if (fs.existsSync(file)) {
      return normalizeStore(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  } catch {
    /* ignore */
  }
  return null;
}

function readDurableFile() {
  try {
    const file = durableFilePath();
    if (fs.existsSync(file)) {
      return normalizeStore(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  } catch {
    /* ignore */
  }
  return null;
}

function readRegistryValue(name) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'reg',
      ['query', registryKeyPath(), '/v', name],
      { encoding: 'utf8', windowsHide: true },
    );
    const line = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.toUpperCase().startsWith(name.toUpperCase()));
    if (!line) return null;
    // NAME    REG_SZ    value (value may contain spaces)
    const m = line.match(/^(\S+)\s+REG_\w+\s+(.*)$/i);
    return m ? m[2] : null;
  } catch {
    return null;
  }
}

function readDurableRegistry() {
  if (process.platform !== 'win32') return null;
  const installCode = readRegistryValue('InstallCode');
  const firstRunAt = readRegistryValue('FirstRunAt');
  if (!installCode || !firstRunAt) return null;
  return normalizeStore({
    installCode,
    firstRunAt,
    licenseKey: readRegistryValue('LicenseKey') || null,
    licensedUntil: readRegistryValue('LicensedUntil') || null,
  });
}

function writeDurableRegistry(data) {
  if (process.platform !== 'win32') return;
  const key = registryKeyPath();
  const set = (name, value) => {
    if (value == null || value === '') {
      try {
        execFileSync('reg', ['delete', key, '/v', name, '/f'], {
          encoding: 'utf8',
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        /* missing is fine */
      }
      return;
    }
    execFileSync(
      'reg',
      ['add', key, '/v', name, '/t', 'REG_SZ', '/d', String(value), '/f'],
      { encoding: 'utf8', windowsHide: true, stdio: 'ignore' },
    );
  };
  try {
    execFileSync('reg', ['add', key, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: 'ignore',
    });
    set('InstallCode', data.installCode);
    set('FirstRunAt', data.firstRunAt);
    set('LicenseKey', data.licenseKey);
    set('LicensedUntil', data.licensedUntil);
  } catch {
    /* registry may be restricted — file backup still applies */
  }
}

function writeDurableFile(data) {
  try {
    const file = durableFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    /* ignore */
  }
}

function writeLocalStore(data) {
  const file = licenseFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Merge two store copies. Earliest firstRunAt always wins so deleting
 * userData / reinstall cannot start a fresh trial on the same PC.
 */
function mergeStores(a, b) {
  if (!a) return b;
  if (!b) return a;
  const aFirst = Date.parse(a.firstRunAt);
  const bFirst = Date.parse(b.firstRunAt);
  const primary = aFirst <= bFirst ? a : b;
  const secondary = aFirst <= bFirst ? b : a;

  let licenseKey = primary.licenseKey || null;
  let licensedUntil = primary.licensedUntil || null;

  // Prefer a valid key from either copy (longer remaining licence wins)
  for (const cand of [primary, secondary]) {
    if (!cand.licenseKey) continue;
    const v = verifyLicenseKey(primary.installCode, cand.licenseKey);
    if (!v.ok) continue;
    if (
      !licenseKey ||
      new Date(v.expiresAt).getTime() >
        new Date(licensedUntil || 0).getTime()
    ) {
      licenseKey = cand.licenseKey;
      licensedUntil = v.expiresAt;
    }
  }

  // If codes differ, keep the earlier trial's install code (anti-reset)
  return {
    installCode: formatCode(primary.installCode),
    firstRunAt: new Date(Math.min(aFirst, bFirst)).toISOString(),
    licenseKey,
    licensedUntil,
  };
}

function readDurableStore() {
  return mergeStores(readDurableFile(), readDurableRegistry());
}

function persistAll(data) {
  const norm = normalizeStore(data);
  if (!norm) return;
  try {
    writeLocalStore(norm);
  } catch {
    /* ignore */
  }
  writeDurableFile(norm);
  writeDurableRegistry(norm);
  storeCache = norm;
  statusCache = null;
  statusCacheAt = 0;
}

function readStore() {
  if (storeCache) return storeCache;
  return null;
}

function writeStore(data) {
  persistAll(data);
}

function ensureStore() {
  if (storeCache?.installCode && storeCache?.firstRunAt) {
    return storeCache;
  }

  const local = readLocalStore();
  const durable = readDurableStore();
  let data = mergeStores(local, durable);

  if (!data) {
    data = {
      installCode: randomCode(4, 4),
      firstRunAt: new Date().toISOString(),
      licenseKey: null,
      licensedUntil: null,
    };
  }

  // Always rewrite all locations so uninstall / wiped userData is healed
  persistAll(data);
  return data;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function computeLicenseStatus() {
  const data = ensureStore();
  const now = Date.now();
  const first = new Date(data.firstRunAt).getTime();
  const trialEnds = first + TRIAL_DAYS * 24 * 60 * 60 * 1000;
  const trialMsLeft = Math.max(0, trialEnds - now);
  const trialDaysLeft = Math.ceil(trialMsLeft / (24 * 60 * 60 * 1000));
  const inTrial = now <= trialEnds;

  let licensedUntil = null;
  let licenseValid = false;
  if (data.licenseKey) {
    const v = verifyLicenseKey(data.installCode, data.licenseKey);
    if (v.ok) {
      licensedUntil = v.expiresAt;
      licenseValid = new Date(v.expiresAt).getTime() >= startOfToday().getTime();
      if (data.licensedUntil !== v.expiresAt) {
        data.licensedUntil = v.expiresAt;
        persistAll(data);
      }
    }
  }

  const allowed = licenseValid || inTrial;
  let state = 'trial';
  if (licenseValid) state = 'licensed';
  else if (!inTrial) state = 'locked';

  return {
    installCode: formatCode(data.installCode),
    firstRunAt: data.firstRunAt,
    trialDays: TRIAL_DAYS,
    trialDaysLeft: inTrial ? trialDaysLeft : 0,
    trialEndsAt: new Date(trialEnds).toISOString(),
    licensedUntil,
    licenseValid,
    inTrial,
    allowed,
    state,
  };
}

function getLicenseStatus() {
  const now = Date.now();
  if (statusCache && now - statusCacheAt < STATUS_TTL_MS) {
    return statusCache;
  }
  statusCache = computeLicenseStatus();
  statusCacheAt = now;
  return statusCache;
}

function activateLicense(licenseKey) {
  const data = ensureStore();
  const trimmed = String(licenseKey || '').trim();
  const v = verifyLicenseKey(data.installCode, trimmed);
  if (!v.ok) return { ok: false, error: v.error || 'Invalid key' };
  if (new Date(v.expiresAt).getTime() < startOfToday().getTime()) {
    return { ok: false, error: 'This key has already expired' };
  }
  data.licenseKey = trimmed;
  data.licensedUntil = v.expiresAt;
  writeStore(data);
  return { ok: true, status: getLicenseStatus() };
}

function assertCaptureAllowed() {
  const status = getLicenseStatus();
  if (status.allowed) return { ok: true, status };
  return {
    ok: false,
    status,
    error: 'Trial ended — activate YOINK with a security key (About)',
  };
}

module.exports = {
  TRIAL_DAYS,
  LICENSE_DAYS,
  PUBLIC_KEY_PEM,
  getLicenseStatus,
  activateLicense,
  assertCaptureAllowed,
  verifyLicenseKey,
  normalizeCode,
  formatCode,
  ymdFromDate,
  buildPayload,
  b64url,
};
