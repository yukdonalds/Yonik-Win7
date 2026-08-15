import type {
  Annotation,
  ArrowEnds,
  EditorSettings,
  LineEnd,
  LineStyle,
  RectCorner,
  Tool,
} from '../types';
import { annoLetterColor, HIGHLIGHT_YELLOW } from '../types';

/** Saved style snapshot for Tool Box reuse. */
export type ToolboxStyle = {
  tool: Exclude<Tool, 'none' | 'select' | 'crop' | 'cut' | 'fill' | 'eraser'>;
  color: string;
  textColor: string;
  strokeWidth: number;
  fontSize: number;
  textWeight: number;
  fill: string;
  strokeTranslucent: boolean;
  fillTranslucent: boolean;
  arrowEnds: ArrowEnds;
  lineStyle: LineStyle;
  lineEnd: LineEnd;
  rectCorner: RectCorner;
  rectCornerRadius: number;
};

export type ToolboxPreset = {
  id: string;
  /** Short type label shown under the thumb */
  label: string;
  /** Small symbol preview (data URL) */
  preview: string;
  style: ToolboxStyle;
  createdAt: string;
};

const TOOL_LABELS: Record<ToolboxStyle['tool'], string> = {
  draw: 'Draw',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Circle',
  text: 'Text',
  note: 'Note',
  leader: 'Leader',
  dimension: 'Dimension',
};

export function toolboxToolFromAnno(
  a: Annotation,
): ToolboxStyle['tool'] | null {
  switch (a.type) {
    case 'draw':
    case 'line':
    case 'arrow':
    case 'rect':
    case 'ellipse':
    case 'text':
    case 'note':
    case 'leader':
    case 'dimension':
      return a.type;
    default:
      return null;
  }
}

function looksTranslucent(css: string): boolean {
  const m = /rgba?\([^)]+,\s*([0-9.]+)\s*\)/i.exec(css);
  if (!m) return false;
  const a = Number(m[1]);
  return Number.isFinite(a) && a > 0 && a < 0.99;
}

/** Pull adjustable settings from a selected annotation. */
export function extractToolboxStyle(
  a: Annotation,
  settings: EditorSettings,
): ToolboxStyle | null {
  const tool = toolboxToolFromAnno(a);
  if (!tool || a.type === 'image') return null;
  const item = a;

  const color = item.type === 'text' ? settings.color : item.color;
  const textColor =
    item.type === 'text' ||
    item.type === 'note' ||
    item.type === 'leader' ||
    item.type === 'dimension'
      ? annoLetterColor(item)
      : settings.textColor;

  let fill = settings.fill;
  if (
    item.type === 'rect' ||
    item.type === 'ellipse' ||
    item.type === 'note' ||
    item.type === 'leader'
  ) {
    fill = item.fill;
  } else if (item.type === 'dimension') {
    fill = item.fill ?? '#ffffff';
  } else if (item.type === 'line' && item.fill) {
    fill = item.fill;
  }

  return {
    tool,
    color,
    textColor,
    strokeWidth: item.strokeWidth,
    fontSize:
      item.type === 'text' ||
      item.type === 'note' ||
      item.type === 'leader' ||
      item.type === 'dimension'
        ? item.fontSize
        : settings.fontSize,
    textWeight:
      item.type === 'text' ||
      item.type === 'note' ||
      item.type === 'leader' ||
      item.type === 'dimension'
        ? item.textWeight ?? 0
        : settings.textWeight,
    fill,
    strokeTranslucent:
      looksTranslucent(item.type === 'text' ? textColor : item.color) ||
      settings.strokeTranslucent,
    fillTranslucent: looksTranslucent(fill) || settings.fillTranslucent,
    arrowEnds: item.type === 'arrow' ? item.ends : settings.arrowEnds,
    lineStyle:
      item.type === 'line' ? item.lineStyle ?? 'solid' : settings.lineStyle,
    lineEnd: item.type === 'line' ? item.lineEnd ?? 'round' : settings.lineEnd,
    rectCorner:
      item.type === 'rect' ? item.corner ?? 'sharp' : settings.rectCorner,
    rectCornerRadius:
      item.type === 'rect'
        ? item.cornerRadius ?? settings.rectCornerRadius
        : settings.rectCornerRadius,
  };
}

export function toolboxStyleToSettingsPatch(
  style: ToolboxStyle,
): Partial<EditorSettings> {
  return {
    tool: style.tool,
    color: style.color,
    textColor: style.textColor,
    strokeWidth: style.strokeWidth,
    fontSize: style.fontSize,
    textWeight: style.textWeight,
    fill: style.fill,
    paintColor: style.fill === 'transparent' ? '#ffffff' : style.fill,
    strokeTranslucent: style.strokeTranslucent,
    fillTranslucent: style.fillTranslucent,
    arrowEnds: style.arrowEnds,
    lineStyle: style.lineStyle,
    lineEnd: style.lineEnd,
    rectCorner: style.rectCorner,
    rectCornerRadius: style.rectCornerRadius,
    strokeSample: false,
  };
}

export function toolboxPresetLabel(tool: ToolboxStyle['tool']): string {
  return TOOL_LABELS[tool];
}

/** Tiny symbol preview of the style (checker under translucent paints). */
export function renderToolboxPreview(style: ToolboxStyle): string {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Checker background
  const tile = 8;
  for (let y = 0; y < size; y += tile) {
    for (let x = 0; x < size; x += tile) {
      ctx.fillStyle = (x / tile + y / tile) % 2 === 0 ? '#f4f5f7' : '#ffffff';
      ctx.fillRect(x, y, tile, tile);
    }
  }

  const stroke = style.color || '#e53935';
  const fill =
    style.fill && style.fill !== 'transparent' ? style.fill : undefined;
  const letter = style.textColor || '#111111';
  const sw = Math.max(1.5, Math.min(8, style.strokeWidth * 0.55));

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke;
  ctx.fillStyle = fill || stroke;
  ctx.lineWidth = sw;

  const pad = 12;
  const mid = size / 2;

  switch (style.tool) {
    case 'draw': {
      ctx.beginPath();
      ctx.moveTo(pad, size - pad - 4);
      ctx.bezierCurveTo(22, 18, 42, 48, size - pad, pad + 6);
      ctx.stroke();
      break;
    }
    case 'line': {
      ctx.beginPath();
      ctx.moveTo(pad, size - pad);
      ctx.lineTo(size - pad, pad);
      ctx.stroke();
      break;
    }
    case 'arrow': {
      const x1 = pad;
      const y1 = size - pad;
      const x2 = size - pad - 6;
      const y2 = pad + 8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const ends = style.arrowEnds || 'end';
      if (ends === 'end' || ends === 'both') {
        drawArrowHead(ctx, x2, y2, Math.atan2(y2 - y1, x2 - x1), stroke);
      }
      if (ends === 'start' || ends === 'both') {
        drawArrowHead(ctx, x1, y1, Math.atan2(y1 - y2, x1 - x2), stroke);
      }
      break;
    }
    case 'rect': {
      const r =
        style.rectCorner === 'round'
          ? Math.min(8, style.rectCornerRadius * 0.35)
          : 0;
      roundRect(ctx, pad, pad + 4, size - pad * 2, size - pad * 2 - 8, r);
      if (fill) ctx.fill();
      ctx.stroke();
      break;
    }
    case 'ellipse': {
      ctx.beginPath();
      ctx.ellipse(mid, mid, size / 2 - pad, size / 2 - pad - 2, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
      break;
    }
    case 'text': {
      ctx.fillStyle = letter;
      ctx.font = `700 ${Math.max(18, Math.min(28, style.fontSize * 1.1))}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (style.textWeight > 0.05) {
        ctx.strokeStyle = letter;
        ctx.lineWidth = Math.max(0.5, style.textWeight * 0.6);
        ctx.strokeText('A', mid, mid + 1);
      }
      ctx.fillText('A', mid, mid + 1);
      break;
    }
    case 'note': {
      roundRect(ctx, pad - 2, pad, size - pad * 2 + 4, size - pad * 2, 4);
      ctx.fillStyle = fill || '#ffffff';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = letter;
      ctx.font = `600 ${Math.max(14, Math.min(22, style.fontSize * 0.9))}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Aa', mid, mid + 1);
      break;
    }
    case 'leader': {
      ctx.beginPath();
      ctx.moveTo(pad, size - pad);
      ctx.lineTo(mid - 4, mid + 6);
      ctx.stroke();
      roundRect(ctx, mid - 6, pad, size - mid - pad + 6, size / 2 - 2, 3);
      ctx.fillStyle = fill || '#ffffff';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = letter;
      ctx.font = '600 11px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Aa', mid + 8, pad + (size / 2 - 2) / 2);
      break;
    }
    case 'dimension': {
      ctx.beginPath();
      ctx.moveTo(pad, size - pad - 6);
      ctx.lineTo(pad, pad + 10);
      ctx.moveTo(size - pad, size - pad - 6);
      ctx.lineTo(size - pad, pad + 10);
      ctx.moveTo(pad, pad + 14);
      ctx.lineTo(size - pad, pad + 14);
      ctx.stroke();
      // tips
      drawDimTip(ctx, pad, pad + 14, 1, stroke);
      drawDimTip(ctx, size - pad, pad + 14, -1, stroke);
      roundRect(ctx, mid - 14, pad + 4, 28, 16, 3);
      ctx.fillStyle = fill || '#ffffff';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = letter;
      ctx.font = '600 10px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('12', mid, pad + 12);
      break;
    }
    default:
      break;
  }

  // Accent corner for yellow highlight readability
  if (stroke === HIGHLIGHT_YELLOW || fill === HIGHLIGHT_YELLOW) {
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }

  return canvas.toDataURL('image/png');
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawDimTip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dir: 1 | -1,
  color: string,
) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + dir * 8, y - 4);
  ctx.lineTo(x + dir * 8, y + 4);
  ctx.closePath();
  ctx.fill();
}

/** Filled arrowhead; `ang` is the direction the tip points (radians). */
function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  ang: number,
  color: string,
) {
  const len = 10;
  const w = 7;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(
    x - Math.cos(ang) * len + Math.cos(ang + Math.PI / 2) * (w / 2),
    y - Math.sin(ang) * len + Math.sin(ang + Math.PI / 2) * (w / 2),
  );
  ctx.lineTo(
    x - Math.cos(ang) * len - Math.cos(ang + Math.PI / 2) * (w / 2),
    y - Math.sin(ang) * len - Math.sin(ang + Math.PI / 2) * (w / 2),
  );
  ctx.closePath();
  ctx.fill();
}
