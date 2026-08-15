/**
 * Persistent Tool Box style presets (geometry look & feel for reuse).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_PRESETS = 32;

const TOOLS = new Set([
  'draw',
  'line',
  'arrow',
  'rect',
  'ellipse',
  'text',
  'note',
  'leader',
  'dimension',
]);

function toolboxPath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'toolbox.json');
}

function normalizeStyle(s) {
  if (!s || typeof s !== 'object') return null;
  if (!TOOLS.has(s.tool)) return null;
  if (typeof s.color !== 'string' || typeof s.strokeWidth !== 'number') {
    return null;
  }
  return {
    tool: s.tool,
    color: s.color,
    textColor: typeof s.textColor === 'string' ? s.textColor : '#111111',
    strokeWidth: Math.max(0.5, Number(s.strokeWidth) || 5),
    fontSize: Math.max(10, Math.min(48, Math.round(Number(s.fontSize) || 16))),
    textWeight: Math.max(0, Math.min(8, Number(s.textWeight) || 0)),
    fill: typeof s.fill === 'string' ? s.fill : '#ffffff',
    strokeTranslucent: Boolean(s.strokeTranslucent),
    fillTranslucent: Boolean(s.fillTranslucent),
    arrowEnds:
      s.arrowEnds === 'start' || s.arrowEnds === 'both' || s.arrowEnds === 'none'
        ? s.arrowEnds
        : 'end',
    lineStyle:
      s.lineStyle === 'centre' || s.lineStyle === 'dashed'
        ? s.lineStyle
        : 'solid',
    lineEnd: s.lineEnd === 'square' ? 'square' : 'round',
    rectCorner: s.rectCorner === 'round' ? 'round' : 'sharp',
    rectCornerRadius: Math.max(
      1,
      Math.round(Number(s.rectCornerRadius) || 16),
    ),
  };
}

function normalizePreset(p) {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.id !== 'string') return null;
  if (typeof p.preview !== 'string' || !p.preview.startsWith('data:image/')) {
    return null;
  }
  const style = normalizeStyle(p.style);
  if (!style) return null;
  return {
    id: p.id,
    label: typeof p.label === 'string' && p.label ? p.label : style.tool,
    preview: p.preview,
    style,
    createdAt:
      typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
  };
}

function normalizeList(raw) {
  if (!raw || !Array.isArray(raw.presets)) return [];
  const out = [];
  for (const p of raw.presets) {
    const n = normalizePreset(p);
    if (n) out.push(n);
  }
  return out.slice(0, MAX_PRESETS);
}

function readPresets() {
  try {
    const file = toolboxPath();
    if (!fs.existsSync(file)) return [];
    return normalizeList(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

function writePresets(list) {
  const file = toolboxPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    version: 1,
    presets: list.slice(0, MAX_PRESETS),
  };
  fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, 'utf8');
}

function listToolboxPresets() {
  return readPresets();
}

function addToolboxPreset(payload) {
  const style = normalizeStyle(payload && payload.style);
  if (!style) return { ok: false, error: 'Invalid toolbox style' };
  const preview =
    payload && typeof payload.preview === 'string' ? payload.preview : '';
  if (!preview.startsWith('data:image/')) {
    return { ok: false, error: 'Invalid toolbox preview' };
  }
  const label =
    typeof payload.label === 'string' && payload.label
      ? payload.label
      : style.tool;
  const list = readPresets();
  const preset = {
    id: crypto.randomUUID(),
    label,
    preview,
    style,
    createdAt: new Date().toISOString(),
  };
  const next = [preset, ...list].slice(0, MAX_PRESETS);
  writePresets(next);
  return { ok: true, preset, presets: next };
}

function removeToolboxPreset(id) {
  const list = readPresets();
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) {
    return { ok: false, error: 'Preset not found', presets: list };
  }
  writePresets(next);
  return { ok: true, presets: next };
}

/** Move preset `fromId` to the index of `toId`. */
function reorderToolboxPresets(fromId, toId) {
  const list = readPresets();
  const from = list.findIndex((p) => p.id === fromId);
  const to = list.findIndex((p) => p.id === toId);
  if (from < 0 || to < 0 || from === to) {
    return { ok: false, error: 'Could not reorder', presets: list };
  }
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  writePresets(next);
  return { ok: true, presets: next };
}

module.exports = {
  MAX_PRESETS,
  listToolboxPresets,
  addToolboxPreset,
  removeToolboxPreset,
  reorderToolboxPresets,
};
