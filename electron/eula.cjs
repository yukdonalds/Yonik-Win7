/**
 * First-launch / updated EULA acceptance (separate from paid licence keys).
 */
const fs = require('fs');
const path = require('path');

/** Bump when legal/eula.txt terms change materially — users must re-accept. */
const EULA_VERSION = 1;

function eulaAcceptancePath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'eula-acceptance.json');
}

function readEulaAcceptance() {
  try {
    const file = eulaAcceptancePath();
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object') return null;
    return {
      version: Number(data.version) || 0,
      acceptedAt: typeof data.acceptedAt === 'string' ? data.acceptedAt : null,
    };
  } catch {
    return null;
  }
}

function isEulaAccepted() {
  const data = readEulaAcceptance();
  return Boolean(data && data.version === EULA_VERSION && data.acceptedAt);
}

function acceptEula() {
  const file = eulaAcceptancePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    version: EULA_VERSION,
    acceptedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { ok: true, version: EULA_VERSION, acceptedAt: payload.acceptedAt };
}

function getEulaText() {
  const candidates = [
    path.join(__dirname, '..', 'legal', 'eula.txt'),
    path.join(process.resourcesPath || '', 'eula.txt'),
    path.join(__dirname, 'eula.txt'),
  ];
  for (const file of candidates) {
    try {
      if (file && fs.existsSync(file)) {
        return fs.readFileSync(file, 'utf8');
      }
    } catch {
      /* try next */
    }
  }
  return '';
}

module.exports = {
  EULA_VERSION,
  isEulaAccepted,
  acceptEula,
  getEulaText,
  readEulaAcceptance,
};
