const {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  screen,
  dialog,
  nativeImage,
  clipboard,
  globalShortcut,
  Tray,
  Menu,
  shell,
} = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const {
  encodeYkBuffer,
  decodeYkBuffer,
  thumbFromPng,
  findPngEnd,
} = require('./ykFormat.cjs');
const {
  gifFirstFrameToPng,
  dataUrlToPngBuffer,
  gifStillSidecarPath,
} = require('./gifStill.cjs');
const {
  getLicenseStatus,
  activateLicense,
  assertCaptureAllowed,
} = require('./license.cjs');
const { isEulaAccepted, acceptEula } = require('./eula.cjs');
const {
  listStickers,
  addSticker,
  updateStickerPlaceSize,
  removeSticker,
  reorderStickers,
} = require('./stickers.cjs');
const {
  listToolboxPresets,
  addToolboxPreset,
  removeToolboxPreset,
  reorderToolboxPresets,
} = require('./toolbox.cjs');
const {
  readPreferences,
  writePreferences,
} = require('./preferences.cjs');

const overlayCacheDir = path.join(os.tmpdir(), 'yoink-overlays');
try {
  fs.mkdirSync(overlayCacheDir, { recursive: true });
} catch {
  /* ignore */
}

let uIOhook = null;
let UiohookKey = null;
try {
  ({ uIOhook, UiohookKey } = require('uiohook-napi'));
} catch (err) {
  console.warn('uiohook-napi not available:', err.message);
}

/**
 * Renaming electron.exe → YOINK-dev.exe makes Electron set isPackaged=true
 * (process.defaultApp is only set for the stock electron.exe). Detect real
 * source launches so we still use Vite + yoink-dev userData.
 */
const runningFromSource = fs.existsSync(path.join(__dirname, '../src', 'App.tsx'));
const isDev =
  !app.isPackaged ||
  process.defaultApp === true ||
  process.argv.includes('--yoink-dev') ||
  process.env.YOINK_DEV === '1' ||
  runningFromSource;
/** Windows 7 is NT 6.1 — last OS Electron 22 officially supports. */
const isWindows7 =
  process.platform === 'win32' && /^6\.1/.test(os.release());
if (isWindows7) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}
/** Must be set before ready — otherwise Windows jump lists stay labeled "Electron". */
const APP_USER_MODEL_ID = isDev
  ? 'com.yoink.win7.capture.dev'
  : 'com.yoink.win7.capture';
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}
// Keep dev separate from the installed app so YOINK Test is not blocked by Yoink-win7.exe
if (isDev) {
  app.setPath('userData', path.join(app.getPath('appData'), 'yoink-win7-dev'));
  app.setName('YOINK Win7 Dev');
} else {
  app.setName('YOINK Win7');
}
const appIconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(__dirname, '../build/icon.ico');
const wantsCaptureOnLaunch = process.argv.includes('--capture');
const overlayHtml = path.join(__dirname, 'overlay.html');

/** Current capture accelerator string (cached — avoid disk reads on every key). */
let captureHotkeyAccelerator = 'PrintScreen';
/** True while Options is listening for a new hotkey — don't start capture. */
let suppressCaptureHotkey = false;

function inputMatchesAccelerator(input, accelerator) {
  if (!input || input.type !== 'keyDown') return false;
  // Chromium auto-repeat would re-trigger capture every frame
  if (input.isAutoRepeat) return false;
  const parts = String(accelerator || '')
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return false;
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  const wantCtrl = mods.some((m) =>
    /^(CommandOrControl|Control|Ctrl|Cmd|Command)$/i.test(m),
  );
  const wantAlt = mods.some((m) => /^(Alt|Option)$/i.test(m));
  const wantShift = mods.some((m) => /^Shift$/i.test(m));
  const wantMeta = mods.some((m) => /^(Super|Meta|Win)$/i.test(m));

  if (!!input.control !== wantCtrl) return false;
  if (!!input.alt !== wantAlt) return false;
  if (!!input.shift !== wantShift) return false;
  if (!!input.meta !== wantMeta) return false;

  const inputKey = String(input.key || '').toUpperCase();
  const inputCode = String(input.code || '').toUpperCase();
  const want = key.toUpperCase();
  if (want === 'PRINTSCREEN') {
    return inputKey === 'PRINTSCREEN' || inputCode === 'PRINTSCREEN';
  }
  if (want === 'SPACE') {
    return inputKey === ' ' || inputKey === 'SPACE' || inputCode === 'SPACE';
  }
  return inputKey === want || inputCode === want;
}

/**
 * When YOINK is focused, Chromium steals F12 for DevTools and some F-keys never
 * reach globalShortcut. Intercept here so the assigned capture hotkey always wins.
 */
function installCaptureHotkeyInterceptor(contents) {
  if (!contents || contents.isDestroyed?.()) return;
  contents.on('before-input-event', (event, input) => {
    if (
      !suppressCaptureHotkey &&
      inputMatchesAccelerator(input, captureHotkeyAccelerator)
    ) {
      event.preventDefault();
      triggerRegionCapture();
      return;
    }
    if (isDev || !input || input.type !== 'keyDown') return;
    // Production hardening — block DevTools / reload chords
    const key = String(input.key || '').toUpperCase();
    if (key === 'F12') event.preventDefault();
    if (input.control && input.shift && (key === 'I' || key === 'J' || key === 'C')) {
      event.preventDefault();
    }
    if (input.control && key === 'R') event.preventDefault();
  });
}

function hardenWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (!isDev) {
    win.setMenuBarVisibility(true);
    win.webContents.on('devtools-opened', () => {
      win.webContents.closeDevTools();
    });
  }
}

let mainWindow = null;
/** Tiny always-on-top HUD while recording a GIF */
let gifHudWindow = null;
let gifRecordingActive = false;
/** @type {Map<string, BrowserWindow>} displayId -> reusable overlay */
const overlayPool = new Map();
/** @type {Map<string, { image: Electron.NativeImage, bounds: any, scaleFactor: number }>} */
let overlayShots = new Map();
let capturing = false;
let tray = null;
let isQuitting = false;
let captureGeneration = 0;
let lastCaptureTriggerAt = 0;
/** @type {null | { mode: string, start: {x:number,y:number}, current: {x:number,y:number}, awaitingSecondClick: boolean }} */
let globalDrag = null;
let dragBroadcastTimer = null;
const CLICK_SELECT_SLOP = 5; // DIP px — below this, treat as click (wait for 2nd click)
const CAPTURE_TRIGGER_DEBOUNCE_MS = 450;

/** Electron DIP cursor point — never use raw uiohook pixels (breaks scaled DPI / "needs 2 clicks") */
function cursorDip() {
  return screen.getCursorScreenPoint();
}

/** Pending YOINK doc path from shell / second instance */
let pendingOpenYk = null;

function isYoinkDocFile(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.yk')) return true;
  if (!lower.endsWith('.png')) return false;
  try {
    const buf = fs.readFileSync(filePath);
    const decoded = decodeYkBuffer(buf);
    return !!(
      decoded &&
      !decoded.legacyJson &&
      decoded.meta &&
      decoded.meta.type === 'yoink'
    );
  } catch {
    return false;
  }
}

function extractYkPath(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    try {
      const resolved = path.resolve(arg);
      if (!fs.existsSync(resolved)) continue;
      if (isYoinkDocFile(resolved)) return resolved;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function getYoinkImagesDir() {
  const pictures = app.getPath('pictures');
  const dir = path.join(pictures, 'YOINK Images');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function listYoinkDocNames(dir) {
  return fs
    .readdirSync(dir)
    .filter((n) => {
      const lower = n.toLowerCase();
      // Hide Teams paste sidecars from Recent / doc lists
      if (lower.endsWith('.teams.gif')) return false;
      return lower.endsWith('.png') || lower.endsWith('.yk') || lower.endsWith('.gif');
    });
}

function teamsGifSidecarPath(gifPath) {
  return String(gifPath).replace(/\.gif$/i, '.teams.gif');
}

/** Prefer a real still PNG — Electron nativeImage often blacks out animated GIFs. */
function thumbFromGifFile(filePath, siblingPath) {
  // 1) Sibling still (.png / .yk) written at save time or from older sessions
  if (siblingPath) {
    const fromSib = thumbFromYkFile(siblingPath);
    if (fromSib) return fromSib;
  }
  const stillPath = gifStillSidecarPath(filePath);
  if (stillPath !== siblingPath && fs.existsSync(stillPath)) {
    const fromStill = thumbFromYkFile(stillPath);
    if (fromStill) return fromStill;
  }

  // 2) Decode first frame ourselves and cache as sibling PNG
  try {
    const buf = fs.readFileSync(filePath);
    const frame = gifFirstFrameToPng(buf);
    if (frame?.png?.length) {
      try {
        if (!fs.existsSync(stillPath)) {
          fs.writeFileSync(stillPath, frame.png);
        }
      } catch {
        /* cache optional */
      }
      return thumbFromPng(nativeImage, frame.png, 96);
    }
  } catch {
    /* fall through */
  }

  // 3) Last resort placeholder (never use nativeImage on .gif — blacks out)
  return (
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="100%" height="100%" fill="#2b3036"/><text x="50%" y="54%" text-anchor="middle" fill="#fff" font-size="22" font-family="Segoe UI,sans-serif">GIF</text></svg>',
    )
  );
}

function thumbFromYkFile(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    const decoded = decodeYkBuffer(buf);
    if (!decoded) return '';
    if (decoded.previewPng) {
      return thumbFromPng(nativeImage, decoded.previewPng, 96);
    }
    if (decoded.legacyJson) {
      const data = JSON.parse(decoded.legacyJson);
      if (typeof data.image === 'string') {
        return thumbFromNativeImage(
          nativeImage.createFromDataURL(data.image),
          160,
        );
      }
    }
  } catch {
    /* ignore */
  }
  return '';
}

/**
 * Full-resolution flattened capture image for clipboard / paste-into-canvas.
 * .yk → leading annotated preview PNG; .gif → still sidecar / first frame.
 */
function readCaptureImage(filePath) {
  if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) {
    return { ok: false, error: 'File not found' };
  }
  try {
    if (/\.gif$/i.test(filePath)) {
      const stillPath = gifStillSidecarPath(filePath);
      if (fs.existsSync(stillPath)) {
        const decoded = decodeYkBuffer(fs.readFileSync(stillPath));
        if (decoded?.previewPng) {
          const img = nativeImage.createFromBuffer(decoded.previewPng);
          if (!img.isEmpty()) {
            const size = img.getSize();
            return {
              ok: true,
              dataUrl: img.toDataURL(),
              width: size.width,
              height: size.height,
            };
          }
        }
      }
      const siblingYk = filePath.replace(/\.gif$/i, '.yk');
      if (fs.existsSync(siblingYk)) {
        return readCaptureImage(siblingYk);
      }
      const frame = gifFirstFrameToPng(fs.readFileSync(filePath));
      if (frame?.png) {
        const img = nativeImage.createFromBuffer(frame.png);
        if (!img.isEmpty()) {
          const size = img.getSize();
          return {
            ok: true,
            dataUrl: img.toDataURL(),
            width: size.width || frame.width,
            height: size.height || frame.height,
          };
        }
      }
      return { ok: false, error: 'Could not read GIF frame' };
    }

    const buf = fs.readFileSync(filePath);
    const decoded = decodeYkBuffer(buf);
    if (!decoded) return { ok: false, error: 'Not a valid YOINK file' };
    if (decoded.previewPng) {
      const img = nativeImage.createFromBuffer(decoded.previewPng);
      if (!img.isEmpty()) {
        const size = img.getSize();
        return {
          ok: true,
          dataUrl: img.toDataURL(),
          width: size.width,
          height: size.height,
        };
      }
    }
    if (decoded.legacyJson) {
      const data = JSON.parse(decoded.legacyJson);
      if (typeof data.image === 'string') {
        const img = nativeImage.createFromDataURL(data.image);
        if (!img.isEmpty()) {
          const size = img.getSize();
          return {
            ok: true,
            dataUrl: img.toDataURL(),
            width: size.width,
            height: size.height,
          };
        }
      }
    }
    return { ok: false, error: 'No image in file' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function writeGifStillSidecar(gifPath, previewDataUrl) {
  const png = dataUrlToPngBuffer(previewDataUrl);
  if (!png) return false;
  try {
    const stillPath = gifStillSidecarPath(gifPath);
    fs.writeFileSync(stillPath, png);
    return true;
  } catch {
    return false;
  }
}

function thumbFromNativeImage(img, maxW = 160) {
  if (!img || img.isEmpty()) return '';
  const size = img.getSize();
  if (size.width > maxW && size.width > 0) {
    return img
      .resize({
        width: maxW,
        height: Math.max(1, Math.round((size.height * maxW) / size.width)),
      })
      .toDataURL();
  }
  return img.toDataURL();
}

/** file:// URL for <img> playback — avoid shipping GIF bytes over IPC. */
function gifPlayUrl(filePath) {
  let mtime = 0;
  try {
    mtime = fs.statSync(filePath).mtimeMs;
  } catch {
    mtime = Date.now();
  }
  return `${pathToFileURL(filePath).href}?t=${Math.floor(mtime)}`;
}

function makeStampName(ext) {
  const dir = getYoinkImagesDir();
  const d = new Date();
  const stamp = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
    '-',
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join('');
  let filePath = path.join(dir, `yoink-${stamp}.${ext}`);
  let n = 1;
  while (fs.existsSync(filePath)) {
    filePath = path.join(dir, `yoink-${stamp}-${n}.${ext}`);
    n += 1;
  }
  return filePath;
}

/** Editable YOINK docs use .yk (PNG + ykJS). Explorer thumbs via YkThumbnailProvider. */
function makeYkFilePath() {
  return makeStampName('yk');
}

function makeGifFilePath() {
  return makeStampName('gif');
}

function hideGifHud() {
  gifRecordingActive = false;
  try {
    globalShortcut.unregister('Escape');
  } catch {
    /* ignore */
  }
  if (gifHudWindow && !gifHudWindow.isDestroyed()) {
    gifHudWindow.close();
  }
  gifHudWindow = null;
}

function requestGifStop() {
  if (!gifRecordingActive) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gif-stop');
  }
}

function showGifHud(rect) {
  hideGifHud();
  gifRecordingActive = true;

  const display = screen.getDisplayNearestPoint({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  const hudW = 280;
  const hudH = 72;
  // Park the HUD on the same display, bottom-right, preferably outside the capture rect
  let x = display.bounds.x + display.bounds.width - hudW - 16;
  let y = display.bounds.y + display.bounds.height - hudH - 48;
  if (
    x < rect.x + rect.width &&
    x + hudW > rect.x &&
    y < rect.y + rect.height &&
    y + hudH > rect.y
  ) {
    x = display.bounds.x + 16;
    y = display.bounds.y + 16;
  }

  gifHudWindow = new BrowserWindow({
    width: hudW,
    height: hudH,
    x: Math.round(x),
    y: Math.round(y),
    frame: false,
    transparent: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#1c1c1c',
    webPreferences: {
      preload: path.join(__dirname, 'gifHudPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  gifHudWindow.setAlwaysOnTop(true, 'screen-saver');
  gifHudWindow.loadFile(path.join(__dirname, 'gif-hud.html'));
  gifHudWindow.once('ready-to-show', () => {
    if (gifHudWindow && !gifHudWindow.isDestroyed()) gifHudWindow.showInactive();
  });
  gifHudWindow.on('closed', () => {
    gifHudWindow = null;
  });

  try {
    globalShortcut.register('Escape', () => {
      requestGifStop();
    });
  } catch (err) {
    console.warn('Could not register Escape for GIF stop:', err.message || err);
  }
}

function tickGifHud(payload) {
  if (gifHudWindow && !gifHudWindow.isDestroyed()) {
    gifHudWindow.webContents.send('gif-hud-tick', payload);
  }
}

function ykDocToJsonText(doc) {
  return `${JSON.stringify(doc)}\n`;
}

/** Normalize any on-disk .yk into renderer JSON document text. */
function readYkAsJsonText(filePath) {
  const buf = fs.readFileSync(filePath);
  const decoded = decodeYkBuffer(buf);
  if (!decoded) throw new Error('Not a valid YOINK (.yk) file');

  if (decoded.legacyJson) {
    const data = JSON.parse(decoded.legacyJson);
    if (data?.type !== 'yoink' || typeof data.image !== 'string') {
      throw new Error('Not a valid YOINK (.yk) file');
    }
    return ykDocToJsonText({
      version: 1,
      type: 'yoink',
      createdAt: data.createdAt || new Date().toISOString(),
      updatedAt: data.updatedAt || new Date().toISOString(),
      image: data.image,
      annotations: Array.isArray(data.annotations) ? data.annotations : [],
    });
  }

  const meta = decoded.meta || {};
  // Prefer editable base from JSON; fall back to leading PNG (older files)
  const baseImage =
    typeof meta.image === 'string' && meta.image.startsWith('data:')
      ? meta.image
      : nativeImage.createFromBuffer(decoded.previewPng).toDataURL();
  return ykDocToJsonText({
    version: 1,
    type: 'yoink',
    createdAt: meta.createdAt || new Date().toISOString(),
    updatedAt: meta.updatedAt || new Date().toISOString(),
    image: baseImage,
    annotations: Array.isArray(meta.annotations) ? meta.annotations : [],
  });
}

function writeYkFromJsonText(filePath, jsonText) {
  const data = JSON.parse(jsonText);
  if (data?.type !== 'yoink' || typeof data.image !== 'string') {
    throw new Error('Invalid YOINK document');
  }
  // Leading PNG = annotated preview for Explorer / recent thumbs
  const previewUrl =
    typeof data.preview === 'string' && data.preview.startsWith('data:')
      ? data.preview
      : data.image;
  const previewPng = nativeImage.createFromDataURL(previewUrl).toPNG();
  const out = encodeYkBuffer(previewPng, {
    createdAt: data.createdAt || new Date().toISOString(),
    updatedAt: data.updatedAt || new Date().toISOString(),
    image: data.image,
    annotations: Array.isArray(data.annotations) ? data.annotations : [],
  });
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, filePath);
}

const YKJS_MARKER = Buffer.from('ykJS', 'ascii');

/**
 * Prefer .yk. Only touch files that still need migration (legacy .png name,
 * JSON-only docs, or PNG without an embedded ykJS chunk). Skips healthy .yk
 * files so startup does not rewrite the whole library every launch.
 */
function migrateYkFiles() {
  let dir;
  try {
    dir = getYoinkImagesDir();
  } catch {
    return;
  }
  let names = [];
  try {
    names = listYoinkDocNames(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const filePath = path.join(dir, name);
    try {
      if (!isYoinkDocFile(filePath)) continue;

      const buf = fs.readFileSync(filePath);
      const decoded = decodeYkBuffer(buf);
      if (!decoded) continue;

      const lower = name.toLowerCase();
      const needsExt = lower.endsWith('.png');
      const needsChunk = !!decoded.legacyJson || !buf.includes(YKJS_MARKER);
      if (!needsExt && !needsChunk) continue;

      const jsonText = readYkAsJsonText(filePath);
      const data = JSON.parse(jsonText);
      if (decoded.previewPng) {
        data.preview = nativeImage.createFromBuffer(decoded.previewPng).toDataURL();
      }

      let destPath = filePath;
      if (needsExt) {
        destPath = filePath.replace(/\.png$/i, '.yk');
        let n = 1;
        while (fs.existsSync(destPath) && path.resolve(destPath) !== path.resolve(filePath)) {
          destPath = filePath.replace(/\.png$/i, `-${n}.yk`);
          n += 1;
        }
      }

      writeYkFromJsonText(destPath, ykDocToJsonText(data));
      if (path.resolve(destPath) !== path.resolve(filePath) && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      console.log('Migrated YOINK doc:', path.basename(destPath));
    } catch (err) {
      console.warn('Skip migrate', name, err.message || err);
    }
  }
}

const YK_THUMB_CLSID = '{E8B7C2A1-4D5E-4F6A-9B0C-1D2E3F4A5B6C}';
const YK_THUMB_SHELLEX = '{e357fccd-a995-4576-b01f-234630154e96}';

function getBundledYkThumbDll() {
  if (isDev) {
    return path.join(__dirname, '..', 'native', 'bin', 'YkThumbnailProvider.dll');
  }
  return path.join(process.resourcesPath, 'YkThumbnailProvider.dll');
}

/** Build the thumbnail DLL in-repo when missing (dev / first launch). */
function ensureYkThumbDllBuilt() {
  const dll = getBundledYkThumbDll();
  if (fs.existsSync(dll)) return dll;
  if (!isDev) return null;
  const script = path.join(__dirname, '..', 'scripts', 'build-yk-thumbnail.ps1');
  if (!fs.existsSync(script)) return null;
  try {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: 'ignore' },
    );
  } catch {
    return null;
  }
  return fs.existsSync(dll) ? dll : null;
}

/**
 * Copy provider to %LOCALAPPDATA%\YOINK (mscoree breaks on OneDrive paths with spaces)
 * and wire HKCU CLSID + .yk ShellEx.
 */
function installYkThumbnailProvider(sourceDll) {
  if (!sourceDll || !fs.existsSync(sourceDll)) return false;
  const localApp = process.env.LOCALAPPDATA || app.getPath('appData');
  const destDir = path.join(localApp, 'YOINK');
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, 'YkThumbnailProvider.dll');
  try {
    fs.copyFileSync(sourceDll, dest);
  } catch (err) {
    // Explorer/dllhost may lock the loaded provider — keep the installed copy
    if (!fs.existsSync(dest)) throw err;
  }
  // file:/// URI — no spaces in this path
  const codeBase = pathToFileURL(dest).href;
  const clsid = YK_THUMB_CLSID;
  const thumbEx = YK_THUMB_SHELLEX;
  const progId = 'Yoink.yk';
  const asm = 'YkThumbnailProvider, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null';
  const cls = 'YoinkThumb.YkThumbnailProvider';

  const ps = `
$ErrorActionPreference = 'Stop'
function Ensure-Key($p) { if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null } }
function Set-InProc($inproc, $codeBase) {
  Ensure-Key $inproc
  Set-ItemProperty $inproc -Name '(default)' -Value 'mscoree.dll'
  New-ItemProperty $inproc -Name 'ThreadingModel' -Value 'Both' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'Class' -Value '${cls}' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'Assembly' -Value '${asm}' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'RuntimeVersion' -Value 'v4.0.30319' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'CodeBase' -Value $codeBase -PropertyType String -Force | Out-Null
  $ver = Join-Path $inproc '1.0.0.0'
  Ensure-Key $ver
  New-ItemProperty $ver -Name 'Class' -Value '${cls}' -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'Assembly' -Value '${asm}' -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'RuntimeVersion' -Value 'v4.0.30319' -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'CodeBase' -Value $codeBase -PropertyType String -Force | Out-Null
}
$clsid = '${clsid}'
$thumbEx = '${thumbEx}'
$progId = '${progId}'
$codeBase = '${codeBase.replace(/'/g, "''")}'
Ensure-Key "HKCU:\\Software\\Classes\\CLSID\\$clsid"
Set-ItemProperty "HKCU:\\Software\\Classes\\CLSID\\$clsid" -Name '(default)' -Value 'YOINK YK Thumbnail Provider'
New-ItemProperty "HKCU:\\Software\\Classes\\CLSID\\$clsid" -Name 'DisableProcessIsolation' -Value 1 -PropertyType DWord -Force | Out-Null
Remove-ItemProperty "HKCU:\\Software\\Classes\\CLSID\\$clsid" -Name 'AppID' -ErrorAction SilentlyContinue
Set-InProc "HKCU:\\Software\\Classes\\CLSID\\$clsid\\InProcServer32" $codeBase
Remove-Item "HKCU:\\Software\\Classes\\AppID\\$clsid" -Recurse -Force -ErrorAction SilentlyContinue
Ensure-Key 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Approved'
New-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Approved' -Name $clsid -Value 'YOINK YK Thumbnail Provider' -PropertyType String -Force | Out-Null
Ensure-Key 'HKCU:\\Software\\Classes\\.yk'
Set-ItemProperty 'HKCU:\\Software\\Classes\\.yk' -Name '(default)' -Value $progId
New-ItemProperty 'HKCU:\\Software\\Classes\\.yk' -Name 'PerceivedType' -Value 'image' -PropertyType String -Force | Out-Null
New-ItemProperty 'HKCU:\\Software\\Classes\\.yk' -Name 'Content Type' -Value 'image/png' -PropertyType String -Force | Out-Null
Ensure-Key "HKCU:\\Software\\Classes\\.yk\\ShellEx\\$thumbEx"
Set-ItemProperty "HKCU:\\Software\\Classes\\.yk\\ShellEx\\$thumbEx" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\\Software\\Classes\\SystemFileAssociations\\.yk\\ShellEx\\$thumbEx"
Set-ItemProperty "HKCU:\\Software\\Classes\\SystemFileAssociations\\.yk\\ShellEx\\$thumbEx" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\\Software\\Classes\\$progId\\ShellEx\\$thumbEx"
Set-ItemProperty "HKCU:\\Software\\Classes\\$progId\\ShellEx\\$thumbEx" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\\Software\\Classes\\.yk\\ShellEx\\IconHandler"
Set-ItemProperty "HKCU:\\Software\\Classes\\.yk\\ShellEx\\IconHandler" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\\Software\\Classes\\$progId\\ShellEx\\IconHandler"
Set-ItemProperty "HKCU:\\Software\\Classes\\$progId\\ShellEx\\IconHandler" -Name '(default)' -Value $clsid
Ensure-Key 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\KindMap'
New-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\KindMap' -Name '.yk' -Value 'Picture' -PropertyType String -Force | Out-Null
Ensure-Key "HKCU:\\Software\\Classes\\.yk\\DefaultIcon"
Set-ItemProperty "HKCU:\\Software\\Classes\\.yk\\DefaultIcon" -Name '(default)' -Value '%SystemRoot%\\System32\\imageres.dll,-71'
Ensure-Key "HKCU:\\Software\\Classes\\$progId\\DefaultIcon"
Set-ItemProperty "HKCU:\\Software\\Classes\\$progId\\DefaultIcon" -Name '(default)' -Value '%SystemRoot%\\System32\\imageres.dll,-71'
`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
    windowsHide: true,
    stdio: 'ignore',
  });
  return true;
}

/** Bump when the .yk assoc / thumbnail registry script changes. */
const YK_ASSOC_STAMP = '2';

function ykAssocStampPath() {
  return path.join(app.getPath('userData'), 'yk-assoc-stamp.json');
}

function readYkAssocStamp() {
  try {
    return JSON.parse(fs.readFileSync(ykAssocStampPath(), 'utf8'));
  } catch {
    return null;
  }
}

function writeYkAssocStamp(openCmd, dllPath) {
  try {
    const dllMtime =
      dllPath && fs.existsSync(dllPath) ? fs.statSync(dllPath).mtimeMs : 0;
    fs.writeFileSync(
      ykAssocStampPath(),
      JSON.stringify({ stamp: YK_ASSOC_STAMP, openCmd, dllMtime }),
    );
  } catch (err) {
    console.warn('Could not save .yk assoc stamp:', err.message || err);
  }
}

/**
 * Register .yk open command + Explorer IThumbnailProvider.
 * Skips the (slow) PowerShell work when nothing changed since last launch.
 */
function registerYkFileType() {
  if (process.platform !== 'win32') return;
  try {
    const progId = 'Yoink.yk';
    const openCmd = isDev
      ? `"${process.execPath}" "${path.join(__dirname, '..')}" "%1"`
      : `"${process.execPath}" "%1"`;

    const dll = ensureYkThumbDllBuilt() || getBundledYkThumbDll();
    const dllMtime = dll && fs.existsSync(dll) ? fs.statSync(dll).mtimeMs : 0;
    const prev = readYkAssocStamp();
    if (
      prev &&
      prev.stamp === YK_ASSOC_STAMP &&
      prev.openCmd === openCmd &&
      prev.dllMtime === dllMtime
    ) {
      return;
    }

    if (!installYkThumbnailProvider(dll)) {
      console.warn('YK thumbnail DLL missing — Explorer thumbs may be blank');
    }

    const ps = `
$ErrorActionPreference = 'Stop'
function Ensure-Key($p) { if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null } }
$progId = '${progId}'
Ensure-Key 'HKCU:\\Software\\Classes\\.yk'
Set-ItemProperty 'HKCU:\\Software\\Classes\\.yk' -Name '(default)' -Value $progId
Ensure-Key 'HKCU:\\Software\\Classes\\.yk\\OpenWithProgids'
New-ItemProperty 'HKCU:\\Software\\Classes\\.yk\\OpenWithProgids' -Name $progId -PropertyType None -Force | Out-Null
Ensure-Key 'HKCU:\\Software\\Classes\\.yk\\shell\\open\\command'
Set-ItemProperty 'HKCU:\\Software\\Classes\\.yk\\shell\\open\\command' -Name '(default)' -Value @'
${openCmd}
'@
Ensure-Key "HKCU:\\Software\\Classes\\$progId"
Set-ItemProperty "HKCU:\\Software\\Classes\\$progId" -Name '(default)' -Value 'YOINK Document'
Ensure-Key "HKCU:\\Software\\Classes\\$progId\\shell\\open\\command"
Set-ItemProperty "HKCU:\\Software\\Classes\\$progId\\shell\\open\\command" -Name '(default)' -Value @'
${openCmd}
'@
Add-Type -Namespace Native -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int w, uint f, IntPtr a, IntPtr b);' -ErrorAction SilentlyContinue
[Native.Shell]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      windowsHide: true,
      stdio: 'ignore',
    });
    writeYkAssocStamp(openCmd, dll);
  } catch (err) {
    console.warn('Could not register .yk file type:', err.message || err);
  }
}

function sendOpenYk(filePath) {
  if (!filePath) return;
  const open = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('open-yk', filePath);
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', open);
    } else {
      open();
    }
  } else {
    pendingOpenYk = filePath;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

app.on('second-instance', (_event, argv) => {
  const yk = extractYkPath(argv);
  if (yk) {
    showMainWindow();
    sendOpenYk(yk);
    return;
  }
  if (argv.includes('--capture')) {
    void beginQuickCapture('region');
    return;
  }
  showMainWindow();
});

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  if (!fs.existsSync(appIconPath)) return;
  tray = new Tray(appIconPath);
  tray.setToolTip(
    isDev
      ? 'YOINK Win7 Dev — Print Screen to capture'
      : 'YOINK Win7 — Print Screen to capture',
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Capture (Print Screen)',
        click: () => void beginQuickCapture('region'),
      },
      {
        label: isDev ? 'Open YOINK Win7 Dev' : 'Open YOINK Win7',
        click: () => showMainWindow(),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('double-click', () => showMainWindow());
}

function createMainWindow() {
  const startHidden = wantsCaptureOnLaunch;
  const work =
    process.platform === 'win32'
      ? screen.getPrimaryDisplay().workAreaSize
      : { width: 1280, height: 860 };

  // Windows 7 often has 1366×768 / 1280×1024 — don't demand a 1280×860 client.
  mainWindow = new BrowserWindow({
    width: Math.min(1280, Math.max(900, work.width)),
    height: Math.min(860, Math.max(640, work.height)),
    minWidth: 900,
    minHeight: 640,
    title: isDev ? 'YOINK Win7 Dev' : 'YOINK Win7',
    backgroundColor: '#e8eaed',
    autoHideMenuBar: false,
    // Win7 has no Window Controls Overlay — renderer draws min/max/close.
    titleBarStyle: 'hidden',
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    show: !startHidden,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // Allow file:// GIF playback from the Vite/renderer origin.
      webSecurity: false,
      devTools: isDev,
      sandbox: true,
    },
  });

  if (process.platform === 'win32' && fs.existsSync(appIconPath)) {
    // AUMID already set at startup; keep window icon in sync for the taskbar
    mainWindow.setIcon(appIconPath);
  }

  hardenWindow(mainWindow);

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  const sendMaximized = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(
        'window-maximize-change',
        mainWindow.isMaximized(),
      );
    }
  };
  mainWindow.on('maximize', sendMaximized);
  mainWindow.on('unmaximize', sendMaximized);

  if (isDev) {
    mainWindow.loadURL('http://127.0.0.1:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (wantsCaptureOnLaunch) {
      void beginQuickCapture('region');
    }
  });
}

function hideOverlays() {
  for (const win of overlayPool.values()) {
    if (!win.isDestroyed()) win.hide();
  }
}

function destroyOverlayPool() {
  for (const win of overlayPool.values()) {
    if (!win.isDestroyed()) win.destroy();
  }
  overlayPool.clear();
}

/** Fast native capture for one display — keeps NativeImage (no base64 yet) */
async function captureDisplayNative(display) {
  const scale = display.scaleFactor || 1;
  const physW = Math.round(display.bounds.width * scale);
  const physH = Math.round(display.bounds.height * scale);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: physW, height: physH },
  });

  const source =
    sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) ||
    sources.find((s) => s.id.includes('screen')) ||
    sources[0];

  if (!source) throw new Error('No screen source available');

  // Clone so we own the pixels independently of the source thumbnail
  const png = source.thumbnail.toPNG();
  const image = nativeImage.createFromBuffer(png);

  return {
    image,
    png,
    bounds: display.bounds,
    scaleFactor: scale,
    displayId: display.id,
  };
}

function cropFromShot(shot, rect) {
  const img = shot.image;
  const imgSize = img.getSize();
  const relX = (rect.x - shot.bounds.x) * shot.scaleFactor;
  const relY = (rect.y - shot.bounds.y) * shot.scaleFactor;
  const relW = rect.width * shot.scaleFactor;
  const relH = rect.height * shot.scaleFactor;

  const cropX = Math.max(0, Math.round(relX));
  const cropY = Math.max(0, Math.round(relY));
  const cropW = Math.min(imgSize.width - cropX, Math.round(relW));
  const cropH = Math.min(imgSize.height - cropY, Math.round(relH));

  if (cropW < 1 || cropH < 1) {
    throw new Error('Capture region is empty — try selecting again');
  }

  const cropped = img.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
  return {
    dataUrl: cropped.toDataURL(),
    width: cropW,
    height: cropH,
    rect,
  };
}

function getOrCreateOverlay(display) {
  const key = String(display.id);
  let win = overlayPool.get(key);
  if (win && !win.isDestroyed()) {
    const { x, y, width, height } = display.bounds;
    win.setBounds({ x, y, width, height });
    return win;
  }

  const { x, y, width, height } = display.bounds;
  win = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,
    transparent: false,
    backgroundColor: '#111820',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    thickFrame: false,
    focusable: true,
    show: false,
    paintWhenInitiallyHidden: true,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // Allow loading freeze-frame PNGs from the temp folder
      webSecurity: false,
      devTools: isDev,
    },
  });

  win.setMenuBarVisibility(false);
  hardenWindow(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(overlayHtml);

  win.on('closed', () => {
    if (overlayPool.get(key) === win) overlayPool.delete(key);
  });

  overlayPool.set(key, win);
  return win;
}

function sendOverlayPayload(win, payload) {
  if (!win || win.isDestroyed()) return;
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send('overlay-init', payload);
  };
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function pushShotToOverlay(win, display, mode, shot) {
  // Write to temp file and pass a file URL (strings survive contextBridge; Buffers often don't)
  const tmp = path.join(overlayCacheDir, `display-${display.id}.png`);
  fs.writeFileSync(tmp, shot.png);
  sendOverlayPayload(win, {
    mode,
    originX: display.bounds.x,
    originY: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    displayId: display.id,
    primary: display.id === screen.getPrimaryDisplay().id,
    fileUrl: `${pathToFileURL(tmp).href}?t=${Date.now()}`,
    ready: true,
  });
}

/**
 * Fast capture — must screenshot WHILE overlays are hidden, or we capture ourselves (blank).
 * 1) Hide app + overlays
 * 2) Capture cursor monitor, then show that overlay with the image
 * 3) Capture/show other monitors (still desktop-visible until each overlay appears)
 */
async function startFastCapture(mode) {
  const gen = ++captureGeneration;
  overlayShots = new Map();

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
  }
  // Critical: never show overlays before capture
  hideOverlays();

  const displays = screen.getAllDisplays();
  const cursor = screen.getCursorScreenPoint();
  const activeDisplay = screen.getDisplayNearestPoint(cursor);

  /** @type {Map<string, BrowserWindow>} */
  const wins = new Map();
  for (const display of displays) {
    const win = getOrCreateOverlay(display);
    wins.set(String(display.id), win);
    win.setBounds(display.bounds);
    if (!win.isDestroyed()) win.hide();
  }

  // Let the desktop paint without our windows
  await new Promise((r) => setTimeout(r, 30));
  if (gen !== captureGeneration) return;

  // Cursor monitor first
  const activeShot = await captureDisplayNative(activeDisplay);
  if (gen !== captureGeneration) return;

  overlayShots.set(String(activeDisplay.id), {
    image: activeShot.image,
    bounds: activeShot.bounds,
    scaleFactor: activeShot.scaleFactor,
  });

  const activeWin = wins.get(String(activeDisplay.id));
  pushShotToOverlay(activeWin, activeDisplay, mode, activeShot);
  if (activeWin && !activeWin.isDestroyed()) {
    activeWin.setAlwaysOnTop(true, 'screen-saver');
    activeWin.show();
    activeWin.focus();
  }

  // Other monitors — still showing real desktop until each is shown
  const others = displays.filter((d) => d.id !== activeDisplay.id);
  await Promise.all(
    others.map(async (display) => {
      try {
        const shot = await captureDisplayNative(display);
        if (gen !== captureGeneration) return;
        overlayShots.set(String(display.id), {
          image: shot.image,
          bounds: shot.bounds,
          scaleFactor: shot.scaleFactor,
        });
        const win = wins.get(String(display.id));
        pushShotToOverlay(win, display, mode, shot);
        if (win && !win.isDestroyed()) {
          win.setAlwaysOnTop(true, 'screen-saver');
          win.showInactive();
        }
      } catch (err) {
        console.warn('Background display capture failed', display.id, err);
      }
    }),
  );
}

async function beginQuickCapture(mode = 'region') {
  const now = Date.now();
  // globalShortcut + uiohook both see PrintScreen — only honour one trigger
  if (now - lastCaptureTriggerAt < CAPTURE_TRIGGER_DEBOUNCE_MS) {
    return;
  }
  lastCaptureTriggerAt = now;

  const gate = assertCaptureAllowed();
  if (!gate.ok) {
    showMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('license-required', gate.status);
    }
    return;
  }
  if (!isEulaAccepted()) {
    showMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('eula-required');
    }
    return;
  }

  if (capturing) {
    // Allow re-trigger: cancel in-flight and restart
    captureGeneration += 1;
  }
  capturing = true;
  globalDrag = null;
  try {
    await startFastCapture(mode);
  } catch (err) {
    console.error('Quick capture failed', err);
    capturing = false;
    hideOverlays();
    showMainWindow();
  }
}

function intersectRects(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function normalizeScreenRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.abs(b.x - a.x)),
    height: Math.round(Math.abs(b.y - a.y)),
  };
}

async function ensureShot(display) {
  let cached = overlayShots.get(String(display.id));
  if (cached) return cached;
  const shot = await captureDisplayNative(display);
  cached = {
    image: shot.image,
    bounds: shot.bounds,
    scaleFactor: shot.scaleFactor,
  };
  overlayShots.set(String(display.id), cached);
  return cached;
}

/**
 * Single- or multi-monitor crop.
 * @param {{ live?: boolean }} [opts] live=true always re-screenshots (required for scroll capture)
 */
async function captureRegion(rect, opts = {}) {
  const live = !!opts.live;
  if (live) {
    // Scroll capture must not reuse freeze-frame / prior IPC caches
    overlayShots = new Map();
  }

  const displays = screen.getAllDisplays();
  const hits = displays
    .map((d) => ({ display: d, inter: intersectRects(rect, d.bounds) }))
    .filter((h) => h.inter);

  if (hits.length === 0) {
    throw new Error('Capture region is empty — try selecting again');
  }

  // Fast path: entirely on one monitor
  if (hits.length === 1) {
    const { display, inter } = hits[0];
    const shot = live
      ? await (async () => {
          const native = await captureDisplayNative(display);
          return {
            image: native.image,
            bounds: native.bounds,
            scaleFactor: native.scaleFactor,
          };
        })()
      : await ensureShot(display);
    return cropFromShot(shot, inter);
  }

  // Cross-monitor: stitch pieces (renderer composites parts)
  const outScale = Math.max(
    ...hits.map(({ display }) => {
      if (live) return display.scaleFactor || 1;
      const s = overlayShots.get(String(display.id));
      return s ? s.scaleFactor : display.scaleFactor || 1;
    }),
  );
  const parts = [];
  for (const { display, inter } of hits) {
    const shot = live
      ? await (async () => {
          const native = await captureDisplayNative(display);
          return {
            image: native.image,
            bounds: native.bounds,
            scaleFactor: native.scaleFactor,
          };
        })()
      : await ensureShot(display);
    const piece = cropFromShot(shot, inter);
    parts.push({
      dataUrl: piece.dataUrl,
      x: Math.round((inter.x - rect.x) * outScale),
      y: Math.round((inter.y - rect.y) * outScale),
      destW: Math.round(inter.width * outScale),
      destH: Math.round(inter.height * outScale),
    });
  }

  return {
    multi: true,
    width: Math.round(rect.width * outScale),
    height: Math.round(rect.height * outScale),
    parts,
    rect,
  };
}

function broadcastDrag() {
  const payload = globalDrag
    ? {
        mode: globalDrag.mode,
        rect: normalizeScreenRect(globalDrag.start, globalDrag.current),
        awaitingSecondClick: !!globalDrag.awaitingSecondClick,
      }
    : null;
  for (const win of overlayPool.values()) {
    if (!win.isDestroyed()) {
      win.webContents.send('overlay-drag', payload);
    }
  }
}

function dragDistance() {
  if (!globalDrag) return 0;
  return Math.hypot(
    globalDrag.current.x - globalDrag.start.x,
    globalDrag.current.y - globalDrag.start.y,
  );
}

function scheduleDragBroadcast() {
  if (dragBroadcastTimer) return;
  dragBroadcastTimer = setTimeout(() => {
    dragBroadcastTimer = null;
    broadcastDrag();
  }, 8);
}

async function completeGlobalDrag() {
  if (!globalDrag) return;
  const mode = globalDrag.mode;
  const rect = normalizeScreenRect(globalDrag.start, globalDrag.current);

  // Ignore tiny regions without tearing down the session (lets user try again)
  if (rect.width < 4 || rect.height < 4) {
    globalDrag = null;
    broadcastDrag();
    return;
  }

  globalDrag = null;
  broadcastDrag();

  // Scroll / GIF capture takes live frames later — don't steal focus from the target
  if (mode === 'scroll' || mode === 'gif') {
    finishCaptureSession();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isVisible()) mainWindow.hide();
      mainWindow.webContents.send('region-selected', { mode, rect });
    }
    if (mode === 'gif') {
      showGifHud(rect);
    }
    return;
  }

  let result = null;
  try {
    result = await captureRegion(rect);
  } catch (err) {
    console.error(err);
  }

  finishCaptureSession();

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('region-selected', {
      mode,
      rect,
      ...(result || {}),
    });
    mainWindow.show();
    mainWindow.focus();
  }
}

/** Legacy helper used by scroll capture / IPC */
async function captureDisplayToDataUrl(displayId) {
  const display =
    screen.getAllDisplays().find((d) => String(d.id) === String(displayId)) ||
    screen.getPrimaryDisplay();
  const shot = await captureDisplayNative(display);
  return {
    dataUrl: shot.image.toDataURL(),
    bounds: shot.bounds,
    size: display.size,
    scaleFactor: shot.scaleFactor,
    displayId: display.id,
  };
}

/** Electron rect/points are DIP — Win32 SetCursorPos needs physical pixels. */
function toPhysicalPoint(point) {
  const dip = {
    x: Math.round(Number(point?.x) || 0),
    y: Math.round(Number(point?.y) || 0),
  };
  try {
    if (typeof screen.dipToScreenPoint === 'function') {
      const phys = screen.dipToScreenPoint(dip);
      return { x: Math.round(phys.x), y: Math.round(phys.y) };
    }
  } catch {
    /* fall through */
  }
  const display = screen.getDisplayNearestPoint(dip);
  const scale = display?.scaleFactor || 1;
  return {
    x: Math.round(dip.x * scale),
    y: Math.round(dip.y * scale),
  };
}

function runMouseScript(body) {
  // Unique type name — Add-Type fails if the same name was loaded in this PS process
  const typeName = `YoinkInput_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ${typeName} {
  public const int WM_MOUSEWHEEL = 0x020A;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  public static void ClickAt(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(30);
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
  }
  public static void ScrollAt(int x, int y, int amount) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(20);
    POINT p; p.X = x; p.Y = y;
    IntPtr hwnd = WindowFromPoint(p);
    // Prefer discrete WHEEL_DELTA notches (120) — many apps ignore odd totals
    int sign = amount < 0 ? -1 : 1;
    int left = Math.Abs(amount);
    if (left < 120) left = 120;
    while (left > 0) {
      int step = left >= 120 ? 120 : left;
      int delta = step * sign;
      mouse_event(MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)delta), UIntPtr.Zero);
      if (hwnd != IntPtr.Zero) {
        int wParam = (delta << 16);
        int lParam = ((y & 0xFFFF) << 16) | (x & 0xFFFF);
        SendMessage(hwnd, WM_MOUSEWHEEL, new IntPtr(wParam), new IntPtr(lParam));
      }
      left -= step;
      System.Threading.Thread.Sleep(16);
    }
  }
}
"@
${body.replace(/YoinkInput/g, typeName)}
`;
  const tmp = path.join(os.tmpdir(), `yoink-input-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`);
  fs.writeFileSync(tmp, script, 'utf8');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { windowsHide: true },
      (err) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        if (err) reject(err);
        else resolve(true);
      },
    );
  });
}

function scrollWheelAt(deltaY, point) {
  const dx = Number(deltaY) || -480;
  const cursor = screen.getCursorScreenPoint();
  const dip = {
    x: point && typeof point.x === 'number' ? point.x : cursor.x,
    y: point && typeof point.y === 'number' ? point.y : cursor.y,
  };
  const phys = toPhysicalPoint(dip);
  return runMouseScript(`[YoinkInput]::ScrollAt(${phys.x}, ${phys.y}, ${dx})`);
}

/** Focus the control under a screen point so wheel scrolling hits the right window. */
function clickScreenPoint(x, y) {
  const phys = toPhysicalPoint({ x, y });
  return runMouseScript(`[YoinkInput]::ClickAt(${phys.x}, ${phys.y})`);
}

function killWindowsSnipping() {
  for (const name of ['ScreenClippingHost', 'SnippingTool', 'ScreenSketch']) {
    try {
      execFile('taskkill', ['/F', '/IM', `${name}.exe`], { windowsHide: true }, () => {});
    } catch {
      /* ignore */
    }
  }
}

/** Accelerators currently registered for capture (so Options can rebind safely). */
let registeredCaptureAccelerators = [];
let captureHotkeyListenerAttached = false;
/**
 * Low-level match for the user-chosen capture hotkey.
 * Bare F-keys often fail `globalShortcut.register` on Windows — uiohook still sees them.
 * @type {{ keycode: number, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean } | null}
 */
let captureHotkeyHookMatch = null;

function triggerRegionCapture() {
  // Windows often still pops Snipping Tool even when the registry toggle is off —
  // kill it and take over immediately.
  killWindowsSnipping();
  claimPrintScreenFromWindows();
  void beginQuickCapture('region');
}

/** Map an Electron accelerator to a uiohook keycode + modifiers. */
function parseAcceleratorForUiohook(accelerator) {
  if (!UiohookKey || !accelerator) return null;
  const parts = String(accelerator)
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1).map((p) => p.toLowerCase());
  const ctrl = mods.some((m) =>
    ['commandorcontrol', 'control', 'ctrl', 'cmd', 'command'].includes(m),
  );
  const alt = mods.some((m) => ['alt', 'option'].includes(m));
  const shift = mods.includes('shift');
  const meta = mods.some((m) => ['super', 'meta', 'win'].includes(m));

  let keycode = null;
  if (key === 'PrintScreen') keycode = UiohookKey.PrintScreen;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    keycode = UiohookKey[key.toUpperCase()];
  } else if (key === 'Space') keycode = UiohookKey.Space;
  else if (/^[A-Z]$/i.test(key)) keycode = UiohookKey[key.toUpperCase()];
  else if (/^[0-9]$/.test(key)) keycode = UiohookKey[`Num${key}`] ?? UiohookKey[key];

  if (keycode == null) return null;
  return { keycode, ctrl, alt, shift, meta };
}

function eventMatchesHotkeyHook(e, match) {
  if (!match || e.keycode !== match.keycode) return false;
  // CommandOrControl is stored as ctrl; Win/Super as meta
  if (!!match.ctrl !== !!e.ctrlKey) return false;
  if (!!match.alt !== !!e.altKey) return false;
  if (!!match.shift !== !!e.shiftKey) return false;
  if (!!match.meta !== !!e.metaKey) return false;
  return true;
}

function registerCaptureHotkeys() {
  const prefs = readPreferences();
  const custom = prefs.captureHotkey || 'PrintScreen';
  captureHotkeyAccelerator = custom;
  captureHotkeyHookMatch = parseAcceleratorForUiohook(custom);

  const backups = [
    'CommandOrControl+PrintScreen',
    'CommandOrControl+Alt+G',
    'CommandOrControl+Shift+G',
  ];
  // Always keep PrintScreen as a backup unless the custom key is already PrintScreen
  const wanted = [...new Set([custom, 'PrintScreen', ...backups])];

  for (const acc of registeredCaptureAccelerators) {
    try {
      globalShortcut.unregister(acc);
    } catch {
      /* ignore */
    }
  }
  registeredCaptureAccelerators = [];

  let customOk = false;
  for (const acc of wanted) {
    try {
      const ok = globalShortcut.register(acc, triggerRegionCapture);
      if (ok) {
        registeredCaptureAccelerators.push(acc);
        if (acc === custom) customOk = true;
      } else {
        console.warn(`Capture hotkey could not be registered: ${acc}`);
      }
    } catch (err) {
      console.warn(`Capture hotkey invalid: ${acc}`, err);
    }
  }

  // F-keys / keys rejected by globalShortcut still work via uiohook when we can map them
  const hookOk = !!captureHotkeyHookMatch && !!uIOhook;
  if (!customOk && !hookOk) {
    console.warn(
      `Capture hotkey "${custom}" is not available (OS/other app may own it)`,
    );
  } else if (!customOk && hookOk) {
    console.info(
      `Capture hotkey "${custom}" uses low-level hook (globalShortcut unavailable)`,
    );
  }

  return {
    custom,
    globalShortcutOk: customOk,
    hookOk,
    ok: customOk || hookOk,
  };
}

function registerHotkeys() {
  registerCaptureHotkeys();

  if (uIOhook && UiohookKey && !captureHotkeyListenerAttached) {
    captureHotkeyListenerAttached = true;
    // Low-level hook: Print Screen (Win11) + user F-keys when globalShortcut can't claim them
    uIOhook.on('keydown', (e) => {
      if (suppressCaptureHotkey) return;
      const isBarePrintScreen =
        e.keycode === UiohookKey.PrintScreen &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey;
      if (isBarePrintScreen) {
        triggerRegionCapture();
        return;
      }
      // Custom hotkey (F12 etc.) — works even when Electron/DevTools ate globalShortcut
      if (
        captureHotkeyHookMatch &&
        captureHotkeyHookMatch.keycode !== UiohookKey.PrintScreen &&
        eventMatchesHotkeyHook(e, captureHotkeyHookMatch)
      ) {
        triggerRegionCapture();
      }
    });
    // Cross-monitor tracking — always read DIP via Electron (uiohook px ≠ DIP on scaled displays)
    uIOhook.on('mousemove', () => {
      if (!globalDrag) return;
      globalDrag.current = cursorDip();
      scheduleDragBroadcast();
    });
    uIOhook.on('mouseup', (e) => {
      if (!globalDrag) return;
      // uiohook: 1 = left on Windows; some builds use 0
      if (e.button !== 1 && e.button !== 0) return;
      globalDrag.current = cursorDip();
      // Small movement = first click released → wait for second click
      if (globalDrag.awaitingSecondClick) return;
      if (dragDistance() <= CLICK_SELECT_SLOP) {
        globalDrag.awaitingSecondClick = true;
        broadcastDrag();
        return;
      }
      // Real drag → capture on mouse up
      void completeGlobalDrag();
    });
    try {
      uIOhook.start();
    } catch (err) {
      console.warn('Failed to start uiohook:', err);
    }
  }
}

function finishCaptureSession() {
  captureGeneration += 1;
  globalDrag = null;
  if (dragBroadcastTimer) {
    clearTimeout(dragBroadcastTimer);
    dragBroadcastTimer = null;
  }
  hideOverlays();
  capturing = false;
  overlayShots = new Map();
}

function registerIpc() {
  ipcMain.handle('popup-app-menu', (event, menuId) => {
    popupAppMenu(event, menuId);
    return { ok: true };
  });
  ipcMain.handle('window-minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
    return { ok: true };
  });
  ipcMain.handle('window-maximize-toggle', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false, maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { ok: true, maximized: win.isMaximized() };
  });
  ipcMain.handle('window-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
    return { ok: true };
  });
  ipcMain.handle('window-is-maximized', (event) =>
    Boolean(BrowserWindow.fromWebContents(event.sender)?.isMaximized()),
  );

  ipcMain.handle('get-license-status', async () => getLicenseStatus());

  ipcMain.handle('get-eula-status', async () => ({
    accepted: isEulaAccepted(),
  }));

  ipcMain.handle('accept-eula', async () => {
    try {
      return acceptEula();
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('get-preferences', async () => readPreferences());

  ipcMain.handle('list-stickers', async () => listStickers());

  ipcMain.handle('list-toolbox-presets', async () => listToolboxPresets());

  ipcMain.handle('add-toolbox-preset', async (_e, payload) => {
    try {
      return addToolboxPreset(payload || {});
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('remove-toolbox-preset', async (_e, id) => {
    try {
      return removeToolboxPreset(id);
    } catch (err) {
      return {
        ok: false,
        error: err.message || String(err),
        presets: listToolboxPresets(),
      };
    }
  });

  ipcMain.handle('reorder-toolbox-presets', async (_e, payload) => {
    try {
      const { fromId, toId } = payload || {};
      return reorderToolboxPresets(fromId, toId);
    } catch (err) {
      return {
        ok: false,
        error: err.message || String(err),
        presets: listToolboxPresets(),
      };
    }
  });

  ipcMain.handle('add-sticker', async (_e, payload) => {
    try {
      return addSticker(payload || {});
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('update-sticker-place-size', async (_e, payload) => {
    try {
      const { id, placeWidth, placeHeight } = payload || {};
      return updateStickerPlaceSize(id, placeWidth, placeHeight);
    } catch (err) {
      return { ok: false, error: err.message || String(err), stickers: listStickers() };
    }
  });

  ipcMain.handle('remove-sticker', async (_e, id) => {
    try {
      return removeSticker(id);
    } catch (err) {
      return { ok: false, error: err.message || String(err), stickers: listStickers() };
    }
  });

  ipcMain.handle('reorder-stickers', async (_e, payload) => {
    try {
      const { fromId, toId } = payload || {};
      return reorderStickers(fromId, toId);
    } catch (err) {
      return {
        ok: false,
        error: err.message || String(err),
        stickers: listStickers(),
      };
    }
  });

  ipcMain.handle('set-hotkey-assign-mode', async (_e, enabled) => {
    suppressCaptureHotkey = !!enabled;
    return { ok: true };
  });

  ipcMain.handle('set-preferences', async (_e, patch) => {
    try {
      const next = writePreferences(patch && typeof patch === 'object' ? patch : {});
      const hotkey = registerCaptureHotkeys();
      return {
        ok: true,
        preferences: next,
        hotkeyOk: hotkey.ok,
        hotkeyGlobalOk: hotkey.globalShortcutOk,
        hotkeyHookOk: hotkey.hookOk,
        error: hotkey.ok
          ? undefined
          : `Could not bind “${hotkey.custom}” — try another key (F-keys need Fn unlocked on some laptops)`,
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('activate-license', async (_e, licenseKey) => {
    try {
      return activateLicense(licenseKey);
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('get-displays', () =>
    screen.getAllDisplays().map((d) => ({
      id: d.id,
      bounds: d.bounds,
      size: d.size,
      scaleFactor: d.scaleFactor,
      primary: d.id === screen.getPrimaryDisplay().id,
    })),
  );

  ipcMain.handle('capture-screen', async (_e, displayId) => {
    return captureDisplayToDataUrl(displayId);
  });

  ipcMain.handle('capture-region', async (_e, rect) => {
    // Always live — callers (esp. scroll stitch) need a fresh desktop shot
    return captureRegion(rect, { live: true });
  });

  /** Desktop source + display geometry so the renderer can stream-sample a GIF region. */
  ipcMain.handle('prepare-gif-stream', async (_e, rect) => {
    if (!rect || typeof rect.width !== 'number') {
      throw new Error('Invalid GIF region');
    }
    const point = {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
    const display = screen.getDisplayNearestPoint(point);
    const scale = display.scaleFactor || 1;
    const physW = Math.max(1, Math.round(display.bounds.width * scale));
    const physH = Math.max(1, Math.round(display.bounds.height * scale));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
    const source =
      sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) ||
      sources.find((s) => s.id.includes('screen')) ||
      sources[0];
    if (!source) throw new Error('No desktop source for GIF capture');
    return {
      sourceId: source.id,
      displayId: display.id,
      displayBounds: display.bounds,
      scaleFactor: scale,
      streamSize: { width: physW, height: physH },
    };
  });

  ipcMain.handle('start-region-capture', async (_e, mode) => {
    await beginQuickCapture(mode || 'region');
    return true;
  });

  ipcMain.handle('cancel-capture', async () => {
    hideGifHud();
    finishCaptureSession();
    showMainWindow();
    return true;
  });

  ipcMain.handle('hide-for-capture', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    hideOverlays();
    await new Promise((r) => setTimeout(r, 16));
    return true;
  });

  ipcMain.handle('show-main', async () => {
    hideGifHud();
    finishCaptureSession();
    showMainWindow();
    return true;
  });

  ipcMain.handle('stop-gif-capture', async () => {
    requestGifStop();
    return true;
  });

  ipcMain.handle('scroll-wheel', async (_e, deltaY, point) => {
    await scrollWheelAt(deltaY, point);
    return true;
  });

  ipcMain.handle('click-screen', async (_e, point) => {
    if (!point || typeof point.x !== 'number' || typeof point.y !== 'number') {
      return false;
    }
    await clickScreenPoint(point.x, point.y);
    return true;
  });

  ipcMain.handle('get-yoink-images-dir', async () => getYoinkImagesDir());

  ipcMain.handle('create-yk-path', async () => makeYkFilePath());

  ipcMain.handle('create-gif-path', async () => makeGifFilePath());

  ipcMain.handle('save-gif', async (_e, filePath, bytes, previewDataUrl) => {
    try {
      if (!filePath || typeof filePath !== 'string') {
        return { ok: false, error: 'Invalid path' };
      }
      let buf;
      if (Buffer.isBuffer(bytes)) {
        buf = bytes;
      } else if (bytes instanceof Uint8Array) {
        buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      } else if (bytes?.type === 'Buffer' && Array.isArray(bytes.data)) {
        buf = Buffer.from(bytes.data);
      } else if (Array.isArray(bytes)) {
        buf = Buffer.from(bytes);
      } else {
        return { ok: false, error: 'Invalid GIF bytes' };
      }
      if (buf.length < 16) return { ok: false, error: 'Empty GIF' };
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, filePath);
      // Still PNG for Recent history — nativeImage blacks out animated GIFs
      // (skip Teams sidecars — those must not appear as separate Recent items)
      if (!/\.teams\.gif$/i.test(filePath)) {
        if (previewDataUrl) {
          writeGifStillSidecar(filePath, previewDataUrl);
        } else {
          try {
            const frame = gifFirstFrameToPng(buf);
            if (frame?.png?.length) {
              fs.writeFileSync(gifStillSidecarPath(filePath), frame.png);
            }
          } catch {
            /* optional */
          }
        }
      }
      return { ok: true, filePath, fileUrl: gifPlayUrl(filePath) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('gif-progress', async (_e, payload) => {
    tickGifHud(payload || {});
    return true;
  });

  ipcMain.handle('gif-recording-finished', async () => {
    hideGifHud();
    return true;
  });

  ipcMain.on('gif-hud-stop', () => {
    requestGifStop();
  });

  ipcMain.handle('list-recent-yk', async (_e, limit = 40) => {
    const dir = getYoinkImagesDir();
    const max = Math.max(1, Math.min(80, Number(limit) || 40));
    let names = [];
    try {
      names = listYoinkDocNames(dir);
    } catch {
      return [];
    }

    const entries = names
      .map((name) => {
        const filePath = path.join(dir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(filePath).mtimeMs;
        } catch {
          return null;
        }
        return { filePath, name, mtimeMs };
      })
      .filter(Boolean);

    // Still-frame .yk/.png siblings of a .gif (same basename) steal Recent slots
    // and open as static docs — hide them, but borrow their mtime/thumb for the GIF.
    const gifBasenames = new Set();
    const siblingByBase = new Map(); // base -> { filePath, mtimeMs }
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      const base = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
      if (lower.endsWith('.gif')) {
        gifBasenames.add(base);
        continue;
      }
      if (!lower.endsWith('.yk') && !lower.endsWith('.png')) continue;
      const prev = siblingByBase.get(base);
      if (!prev || entry.mtimeMs > prev.mtimeMs) {
        siblingByBase.set(base, { filePath: entry.filePath, mtimeMs: entry.mtimeMs });
      }
    }

    const ranked = entries
      .filter((entry) => {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.gif')) return true;
        if (!lower.endsWith('.yk') && !lower.endsWith('.png')) return false;
        const base = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
        return !gifBasenames.has(base);
      })
      .map((entry) => {
        const lower = entry.name.toLowerCase();
        if (!lower.endsWith('.gif')) return entry;
        const base = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
        const sib = siblingByBase.get(base);
        // Boost GIF sort key so newer sibling stills don't bury the real GIF.
        return {
          ...entry,
          mtimeMs: Math.max(entry.mtimeMs, sib?.mtimeMs || 0),
          siblingPath: sib?.filePath || null,
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, max);

    const out = [];
    for (const entry of ranked) {
      try {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.gif')) {
          const thumb = thumbFromGifFile(entry.filePath, entry.siblingPath);
          out.push({
            filePath: entry.filePath,
            name: entry.name,
            mtimeMs: entry.mtimeMs,
            thumb,
            kind: 'gif',
          });
          continue;
        }

        const thumb = thumbFromYkFile(entry.filePath);
        if (!thumb) continue;
        out.push({
          filePath: entry.filePath,
          name: entry.name,
          mtimeMs: entry.mtimeMs,
          thumb,
          kind: 'yk',
        });
      } catch {
        /* skip corrupt */
      }
    }
    return out;
  });

  ipcMain.handle('read-gif', async (_e, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: 'File not found' };
      }
      if (!String(filePath).toLowerCase().endsWith('.gif')) {
        return { ok: false, error: 'Not a GIF file' };
      }
      // Do NOT base64 the whole GIF over IPC — large files fail and leave stale lastGif.
      const fileUrl = gifPlayUrl(filePath);
      let previewDataUrl = '';
      // Prefer still sidecar / first-frame decode — nativeImage blacks out GIFs
      const stillPath = gifStillSidecarPath(filePath);
      const siblingYk = filePath.replace(/\.gif$/i, '.yk');
      if (fs.existsSync(stillPath)) {
        try {
          const decoded = decodeYkBuffer(fs.readFileSync(stillPath));
          if (decoded?.previewPng) {
            previewDataUrl = nativeImage
              .createFromBuffer(decoded.previewPng)
              .toDataURL();
          }
        } catch {
          /* ignore */
        }
      }
      if (!previewDataUrl && fs.existsSync(siblingYk)) {
        try {
          const decoded = decodeYkBuffer(fs.readFileSync(siblingYk));
          if (decoded?.previewPng) {
            previewDataUrl = nativeImage
              .createFromBuffer(decoded.previewPng)
              .toDataURL();
          }
        } catch {
          /* ignore */
        }
      }
      if (!previewDataUrl) {
        try {
          const frame = gifFirstFrameToPng(fs.readFileSync(filePath));
          if (frame?.png?.length) {
            try {
              if (!fs.existsSync(stillPath)) {
                fs.writeFileSync(stillPath, frame.png);
              }
            } catch {
              /* optional cache */
            }
            previewDataUrl = nativeImage.createFromBuffer(frame.png).toDataURL();
          }
        } catch {
          /* ignore */
        }
      }
      if (!previewDataUrl) {
        previewDataUrl =
          'data:image/svg+xml;utf8,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="#1c2128"/><text x="50%" y="52%" text-anchor="middle" fill="#fff" font-size="28" font-family="Segoe UI,sans-serif">GIF</text></svg>',
          );
      }
      return {
        ok: true,
        filePath,
        fileUrl,
        // Back-compat alias used by renderer as play src
        dataUrl: fileUrl,
        previewDataUrl,
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('autosave-yk', async (_e, filePath, jsonText) => {
    if (!filePath || typeof jsonText !== 'string') {
      return { ok: false, error: 'Invalid save payload' };
    }
    if (String(filePath).toLowerCase().endsWith('.gif')) {
      return { ok: false, error: 'Refusing to overwrite a GIF with a still document' };
    }
    try {
      writeYkFromJsonText(filePath, jsonText);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Autosave failed' };
    }
  });

  ipcMain.handle('read-yk', async (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: 'File not found' };
    }
    try {
      const jsonText = readYkAsJsonText(filePath);
      return { ok: true, filePath, jsonText };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not read file' };
    }
  });

  ipcMain.handle('read-capture-image', async (_e, filePath) => {
    return readCaptureImage(filePath);
  });

  ipcMain.handle('open-yk-dialog', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Open YOINK file',
      defaultPath: getYoinkImagesDir(),
      filters: [
        { name: 'YOINK Document', extensions: ['yk', 'png'] },
        { name: 'PNG Image', extensions: ['png'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (canceled || !filePaths?.[0]) return { ok: false };
    const filePath = filePaths[0];
    try {
      const jsonText = readYkAsJsonText(filePath);
      return { ok: true, filePath, jsonText };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not open file' };
    }
  });

  ipcMain.handle('open-yoink-images-folder', async () => {
    const dir = getYoinkImagesDir();
    await shell.openPath(dir);
    return { ok: true, dir };
  });

  ipcMain.handle('get-pending-open-yk', async () => {
    const p = pendingOpenYk;
    pendingOpenYk = null;
    return p;
  });

  ipcMain.handle('copy-image', async (_e, dataUrl) => {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
    return true;
  });

  /**
   * Copy a .gif as a real file on the Windows clipboard (CF_HDROP),
   * so paste into Teams/Explorer keeps animation. writeImage() would flatten it.
   * Prefers the smaller `.teams.gif` sidecar when present (chat-optimized).
   */
  ipcMain.handle('copy-gif', async (_e, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) {
        return { ok: false, error: 'GIF file not found' };
      }
      if (!filePath.toLowerCase().endsWith('.gif')) {
        return { ok: false, error: 'Not a GIF file' };
      }
      let pathToCopy = filePath;
      if (!filePath.toLowerCase().endsWith('.teams.gif')) {
        const teamsPath = teamsGifSidecarPath(filePath);
        if (fs.existsSync(teamsPath)) pathToCopy = teamsPath;
      }
      if (process.platform !== 'win32') {
        // Best-effort: macOS/Linux get the image bitmap only
        const img = nativeImage.createFromPath(pathToCopy);
        if (!img.isEmpty()) clipboard.writeImage(img);
        return { ok: true, filePath: pathToCopy, note: 'bitmap-only' };
      }
      const ps = `
$ErrorActionPreference = 'Stop'
$path = ${JSON.stringify(pathToCopy)}
if (-not (Test-Path -LiteralPath $path)) { throw "Missing $path" }
Set-Clipboard -Path $path
`;
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
        windowsHide: true,
        stdio: 'ignore',
      });
      return {
        ok: true,
        filePath: pathToCopy,
        teamsOptimized: pathToCopy.toLowerCase().endsWith('.teams.gif'),
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('teams-gif-exists', async (_e, gifPath) => {
    if (!gifPath || typeof gifPath !== 'string') return { ok: false, exists: false };
    const teamsPath = teamsGifSidecarPath(gifPath);
    return { ok: true, exists: fs.existsSync(teamsPath), teamsPath };
  });

  /** Delete a capture from YOINK Images (and GIF Teams sidecar if present). */
  ipcMain.handle('delete-yoink-doc', async (_e, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') {
        return { ok: false, error: 'Invalid path' };
      }
      const dir = path.resolve(getYoinkImagesDir());
      const resolved = path.resolve(filePath);
      if (
        resolved !== dir &&
        !resolved.toLowerCase().startsWith(dir.toLowerCase() + path.sep)
      ) {
        return { ok: false, error: 'Can only delete files in YOINK Images' };
      }
      const lower = resolved.toLowerCase();
      if (
        !lower.endsWith('.yk') &&
        !lower.endsWith('.png') &&
        !lower.endsWith('.gif')
      ) {
        return { ok: false, error: 'Not a YOINK capture file' };
      }
      if (lower.endsWith('.teams.gif')) {
        return { ok: false, error: 'Not a YOINK capture file' };
      }
      if (!fs.existsSync(resolved)) {
        return { ok: false, error: 'File not found' };
      }
      // Prefer Recycle Bin so accidental deletes can be restored
      try {
        await shell.trashItem(resolved);
      } catch {
        fs.unlinkSync(resolved);
      }
      if (lower.endsWith('.gif')) {
        const teamsPath = teamsGifSidecarPath(resolved);
        if (fs.existsSync(teamsPath)) {
          try {
            await shell.trashItem(teamsPath);
          } catch {
            try {
              fs.unlinkSync(teamsPath);
            } catch {
              /* ignore sidecar */
            }
          }
        }
        // Still-frame sibling used for Recent thumbs
        const stillPath = gifStillSidecarPath(resolved);
        if (fs.existsSync(stillPath)) {
          try {
            await shell.trashItem(stillPath);
          } catch {
            try {
              fs.unlinkSync(stillPath);
            } catch {
              /* ignore */
            }
          }
        }
      }
      return { ok: true, filePath: resolved };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.on('overlay-selection', async (_e, payload) => {
    // Legacy single-overlay commit (still supported)
    globalDrag = null;
    let result = null;
    try {
      result = await captureRegion(payload.rect);
    } catch (err) {
      console.error(err);
    }

    finishCaptureSession();

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('region-selected', {
        ...payload,
        ...(result || {}),
      });
      mainWindow.show();
      mainWindow.focus();
    }
  });

  ipcMain.on('overlay-drag-start', (_e, payload) => {
    // Second click → capture
    if (globalDrag && globalDrag.awaitingSecondClick) {
      globalDrag.current = { x: payload.x, y: payload.y };
      void completeGlobalDrag();
      return;
    }
    globalDrag = {
      mode: payload.mode || 'region',
      start: { x: payload.x, y: payload.y },
      current: { x: payload.x, y: payload.y },
      awaitingSecondClick: false,
    };
    broadcastDrag();
  });

  ipcMain.on('overlay-drag-move', (_e, payload) => {
    if (!globalDrag) return;
    globalDrag.current = { x: payload.x, y: payload.y };
    scheduleDragBroadcast();
  });

  ipcMain.on('overlay-drag-end', (_e, payload) => {
    if (!globalDrag) return;
    if (payload && typeof payload.x === 'number') {
      globalDrag.current = { x: payload.x, y: payload.y };
    }
    // Already waiting for second click — ignore this mouseup
    if (globalDrag.awaitingSecondClick) return;
    // Click (no drag) → arm second-click capture
    if (dragDistance() <= CLICK_SELECT_SLOP) {
      globalDrag.awaitingSecondClick = true;
      broadcastDrag();
      return;
    }
    // Drag release → capture
    void completeGlobalDrag();
  });

  ipcMain.on('overlay-cancel', () => {
    finishCaptureSession();
    showMainWindow();
  });
}

function claimPrintScreenFromWindows() {
  // Inline script so the packaged ASAR build does not need an external .ps1
  const script = `
$path = 'HKCU:\\Control Panel\\Keyboard'
if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
Set-ItemProperty -Path $path -Name 'PrintScreenKeyForSnippingEnabled' -Type DWord -Value 0 -Force
foreach ($name in @('ScreenClippingHost','SnippingTool','ScreenSketch')) {
  Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
`;
  const tmp = path.join(os.tmpdir(), `yoink-claim-prtsc-${Date.now()}.ps1`);
  try {
    fs.writeFileSync(tmp, script, 'utf8');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { windowsHide: true },
      () => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
      },
    );
  } catch (err) {
    console.warn('Could not claim Print Screen from Windows:', err);
  }
  killWindowsSnipping();
}

function openAboutInRenderer() {
  showMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('open-about');
  }
}

function openOptionsInRenderer() {
  showMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('open-options');
  }
}

function openNewDocumentInRenderer() {
  showMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('file-new');
  }
}

function saveAsStickerInRenderer() {
  showMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('file-save-sticker');
  }
}

function installAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New',
          accelerator: 'CommandOrControl+N',
          click: () => openNewDocumentInRenderer(),
        },
        {
          label: 'Save as Sticker',
          accelerator: 'CommandOrControl+Shift+S',
          click: () => saveAsStickerInRenderer(),
        },
        {
          label: 'Open YOINK Images folder',
          click: () => {
            void shell.openPath(getYoinkImagesDir());
          },
        },
        { type: 'separator' },
        {
          label: 'Options…',
          accelerator: 'CommandOrControl+,',
          click: () => openOptionsInRenderer(),
        },
        { type: 'separator' },
        { role: 'quit', label: 'Quit YOINK Win7' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(isDev
          ? [
              { role: 'reload' },
              { role: 'toggleDevTools' },
              { type: 'separator' },
            ]
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'About',
      submenu: [
        {
          label: 'License & install code…',
          click: () => openAboutInRenderer(),
        },
        {
          label: 'Capture tips',
          click: () => openAboutInRenderer(),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Popup a top-level app menu under the in-window menubar (custom title bar). */
function popupAppMenu(event, menuId) {
  const appMenu = Menu.getApplicationMenu();
  if (!appMenu) return;
  const id = String(menuId || '');
  const item = appMenu.items.find((entry) => {
    if (id === 'File') return entry.label === 'File';
    if (id === 'Edit') return entry.role === 'editMenu' || entry.label === 'Edit';
    if (id === 'View') return entry.label === 'View' || entry.role === 'viewMenu';
    if (id === 'About') return entry.label === 'About';
    return entry.label === id;
  });
  if (!item?.submenu) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  item.submenu.popup({ window: win || undefined });
}

app.whenReady().then(() => {
  installAppMenu();
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => {
      if (!isDev) e.preventDefault();
    });
    // F12 (and other assigned keys) while a YOINK window is focused —
    // Chromium otherwise steals F12 for DevTools.
    installCaptureHotkeyInterceptor(contents);
  });

  pendingOpenYk = extractYkPath(process.argv) || pendingOpenYk;

  try {
    getLicenseStatus();
  } catch (err) {
    console.warn('License init failed:', err);
  }

  registerIpc();
  createTray();
  // Show UI first — registry / migrate / Print Screen claim are deferred
  createMainWindow();
  registerHotkeys();

  if (pendingOpenYk) {
    const p = pendingOpenYk;
    pendingOpenYk = null;
    sendOpenYk(p);
  }

  setImmediate(() => {
    try {
      getYoinkImagesDir();
    } catch (err) {
      console.warn('Could not create YOINK Images folder:', err);
    }
    claimPrintScreenFromWindows();
    try {
      registerYkFileType();
    } catch (err) {
      console.warn('YK file type register failed:', err);
    }
    try {
      migrateYkFiles();
    } catch (err) {
      console.warn('YK migrate failed:', err);
    }
  });

  // Pre-warm overlay windows so first capture is faster
  setTimeout(() => {
    try {
      for (const display of screen.getAllDisplays()) {
        const win = getOrCreateOverlay(display);
        // Keep hidden until capture
        if (!win.isDestroyed()) win.hide();
      }
    } catch (err) {
      console.warn('Overlay pre-warm failed', err);
    }
  }, 800);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  destroyOverlayPool();
  try {
    if (uIOhook) uIOhook.stop();
  } catch {
    /* ignore */
  }
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return;
  if (!isQuitting) return;
  app.quit();
});
