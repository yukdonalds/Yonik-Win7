const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  /**
   * Underlay behind the capture (shows through eraser holes).
   * 'clear' = checkered transparency; otherwise #rrggbb.
   */
  canvasBackground: 'clear',
  /** Electron accelerator for region capture (e.g. PrintScreen, F8, CommandOrControl+Shift+Y) */
  captureHotkey: 'PrintScreen',
};

function preferencesPath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'preferences.json');
}

function normalizeHex(color, fallback) {
  const s = String(color || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1];
    const g = s[2];
    const b = s[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function normalizeCanvasBackground(color, fallback) {
  const s = String(color || '').trim().toLowerCase();
  if (!s || s === 'clear' || s === 'transparent' || s === 'checker') {
    return 'clear';
  }
  // Previous mistaken default was workspace grey — treat as clear
  if (s === '#d9dee6') return 'clear';
  return normalizeHex(s, fallback === 'clear' ? '#ffffff' : fallback);
}

function normalizeHotkey(hotkey, fallback) {
  const s = String(hotkey || '').trim();
  if (!s || s.length > 80) return fallback;
  // Basic sanity — Electron will reject invalid accelerators on register
  if (/[\r\n]/.test(s)) return fallback;
  return s;
}

function readPreferences() {
  try {
    const file = preferencesPath();
    if (!fs.existsSync(file)) return { ...DEFAULTS };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      canvasBackground: normalizeCanvasBackground(
        raw.canvasBackground,
        DEFAULTS.canvasBackground,
      ),
      captureHotkey: normalizeHotkey(
        raw.captureHotkey,
        DEFAULTS.captureHotkey,
      ),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writePreferences(patch) {
  const current = readPreferences();
  const next = {
    canvasBackground: normalizeCanvasBackground(
      patch.canvasBackground ?? current.canvasBackground,
      DEFAULTS.canvasBackground,
    ),
    captureHotkey: normalizeHotkey(
      patch.captureHotkey ?? current.captureHotkey,
      DEFAULTS.captureHotkey,
    ),
  };
  const file = preferencesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

module.exports = {
  DEFAULTS,
  readPreferences,
  writePreferences,
};
