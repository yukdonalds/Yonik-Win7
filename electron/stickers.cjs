/**
 * Persistent sticker library (screen-cap snippets for reuse).
 * Ships with bundled defaults (electron/bundled-stickers.json) seeded on first run.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_STICKERS = 24;

function stickersPath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'stickers.json');
}

/** Factory stickers packaged with the app. */
function bundledStickersPath() {
  return path.join(__dirname, 'bundled-stickers.json');
}

function normalizeSticker(s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.id !== 'string' || typeof s.src !== 'string') return null;
  if (!s.src.startsWith('data:image/')) return null;
  const width = Math.max(1, Math.round(Number(s.width) || 1));
  const height = Math.max(1, Math.round(Number(s.height) || 1));
  const placeWidth = Math.max(8, Math.round(Number(s.placeWidth) || width));
  const placeHeight = Math.max(8, Math.round(Number(s.placeHeight) || height));
  return {
    id: s.id,
    src: s.src,
    width,
    height,
    placeWidth,
    placeHeight,
    createdAt:
      typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
  };
}

function normalizeList(raw) {
  if (!raw || !Array.isArray(raw.stickers)) return [];
  const out = [];
  for (const s of raw.stickers) {
    const n = normalizeSticker(s);
    if (n) out.push(n);
  }
  return out.slice(0, MAX_STICKERS);
}

function readBundledStickers() {
  try {
    const file = bundledStickersPath();
    if (!fs.existsSync(file)) return [];
    return normalizeList(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

/**
 * First launch (no user stickers.json yet) → copy factory stickers into userData.
 * Existing libraries are left alone.
 */
function ensureStickersSeeded() {
  const file = stickersPath();
  if (fs.existsSync(file)) return;
  const bundled = readBundledStickers();
  if (bundled.length === 0) return;
  writeStickers(bundled);
}

function readStickers() {
  ensureStickersSeeded();
  try {
    const file = stickersPath();
    if (!fs.existsSync(file)) return [];
    return normalizeList(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

function writeStickers(list) {
  const file = stickersPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    version: 1,
    stickers: list.slice(0, MAX_STICKERS),
  };
  fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, 'utf8');
}

function listStickers() {
  return readStickers();
}

function addSticker({ src, width, height, placeWidth, placeHeight }) {
  if (typeof src !== 'string' || !src.startsWith('data:image/')) {
    return { ok: false, error: 'Invalid sticker image' };
  }
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const pw = Math.max(8, Math.round(Number(placeWidth) || w));
  const ph = Math.max(8, Math.round(Number(placeHeight) || h));
  const list = readStickers();
  const sticker = {
    id: crypto.randomUUID(),
    src,
    width: w,
    height: h,
    placeWidth: pw,
    placeHeight: ph,
    createdAt: new Date().toISOString(),
  };
  const next = [sticker, ...list].slice(0, MAX_STICKERS);
  writeStickers(next);
  return { ok: true, sticker, stickers: next };
}

function updateStickerPlaceSize(id, placeWidth, placeHeight) {
  const list = readStickers();
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) {
    return { ok: false, error: 'Sticker not found', stickers: list };
  }
  const pw = Math.max(8, Math.round(Number(placeWidth) || list[idx].placeWidth));
  const ph = Math.max(8, Math.round(Number(placeHeight) || list[idx].placeHeight));
  const next = list.slice();
  next[idx] = { ...next[idx], placeWidth: pw, placeHeight: ph };
  writeStickers(next);
  return { ok: true, stickers: next };
}

function removeSticker(id) {
  const list = readStickers();
  const next = list.filter((s) => s.id !== id);
  if (next.length === list.length) {
    return { ok: false, error: 'Sticker not found', stickers: list };
  }
  writeStickers(next);
  return { ok: true, stickers: next };
}

/** Move sticker `fromId` to the index of `toId` (insert before / at target). */
function reorderStickers(fromId, toId) {
  const list = readStickers();
  const from = list.findIndex((s) => s.id === fromId);
  const to = list.findIndex((s) => s.id === toId);
  if (from < 0 || to < 0 || from === to) {
    return { ok: false, error: 'Could not reorder', stickers: list };
  }
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  writeStickers(next);
  return { ok: true, stickers: next };
}

module.exports = {
  MAX_STICKERS,
  listStickers,
  addSticker,
  updateStickerPlaceSize,
  removeSticker,
  reorderStickers,
};
