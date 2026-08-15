export type Tool =
  | 'none'
  | 'select'
  | 'crop'
  | 'cut'
  | 'fill'
  | 'draw'
  | 'eraser'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'note'
  | 'leader'
  | 'dimension';

/** Fill tool: eyedropper samples a colour; pour applies flood-fill. */
export type FillMode = 'sample' | 'pour';

/** Select tool marquee shape — rectangle, ellipse, or freehand lasso */
export type SelectShape = 'rect' | 'ellipse' | 'lasso';

/** Solid fluoro yellow — use stroke/fill Translucent toggles for marker look */
export const HIGHLIGHT_YELLOW = '#ffeb00' as const;

/** Alpha when a Translucent toggle is on (marker / highlighter) */
export const TRANSLUCENT_ALPHA = 0.45;

export type AnnoColor =
  | '#e53935'
  | '#43a047'
  | '#1e88e5'
  | '#111111'
  | typeof HIGHLIGHT_YELLOW;

/** Shape / note fill — transparent = no fill (see-through) */
export type FillColor = AnnoColor | 'transparent' | '#ffffff';

export const COLORS: { id: AnnoColor; label: string }[] = [
  { id: '#e53935', label: 'Red' },
  { id: '#43a047', label: 'Green' },
  { id: '#1e88e5', label: 'Blue' },
  { id: '#111111', label: 'Black' },
  { id: HIGHLIGHT_YELLOW, label: 'Yellow' },
];

export const FILL_COLORS: { id: FillColor; label: string }[] = [
  { id: 'transparent', label: 'Transparent' },
  { id: '#ffffff', label: 'White' },
  { id: HIGHLIGHT_YELLOW, label: 'Yellow' },
  { id: '#e53935', label: 'Red' },
  { id: '#43a047', label: 'Green' },
  { id: '#1e88e5', label: 'Blue' },
  { id: '#111111', label: 'Black' },
];

/** Apply or strip translucency on a CSS colour (transparent stays as-is). */
export function colorWithTranslucency(
  css: string,
  translucent: boolean,
): string {
  if (!css || css === 'transparent') return css;
  const parsed = parseHexOrRgb(css);
  if (!parsed) return css;
  if (translucent) {
    return `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${TRANSLUCENT_ALPHA})`;
  }
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`;
}

function parseHexOrRgb(
  css: string,
): { r: number; g: number; b: number } | null {
  const s = css.trim().toLowerCase();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return {
        r: parseInt(h[0]! + h[0]!, 16),
        g: parseInt(h[1]! + h[1]!, 16),
        b: parseInt(h[2]! + h[2]!, 16),
      };
    }
    if (h.length === 6) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
      };
    }
    return null;
  }
  const m = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.]+)?\s*\)$/,
  );
  if (!m) return null;
  return {
    r: Math.round(Number(m[1])),
    g: Math.round(Number(m[2])),
    b: Math.round(Number(m[3])),
  };
}

export type ArrowEnds = 'end' | 'start' | 'both' | 'none';

/** Line stroke pattern */
export type LineStyle = 'solid' | 'centre' | 'dashed';

/** Stroke end cap — round (default) or square */
export type LineEnd = 'round' | 'square';

/** Rectangle corners — sharp (default) or radius */
export type RectCorner = 'sharp' | 'round';

/** Konva dash array for a line style (scaled by stroke). */
export function lineDash(
  style: LineStyle | undefined,
  strokeWidth: number,
): number[] | undefined {
  const s = Math.max(1, strokeWidth);
  if (!style || style === 'solid') return undefined;
  if (style === 'dashed') {
    return [Math.max(6, s * 2.5), Math.max(4, s * 1.8)];
  }
  // Centre line: long–short–long (CAD centerline)
  return [
    Math.max(28, s * 8),
    Math.max(4, s * 1.5),
    Math.max(5, s * 1.6),
    Math.max(4, s * 1.5),
  ];
}

/** Resolve stored / legacy line end to a Konva lineCap. */
export function lineEndCap(end: LineEnd | undefined): 'round' | 'square' {
  return end === 'square' ? 'square' : 'round';
}

/** Corner radius for a rectangle (0 = sharp). Clamped to half the short side. */
export function rectCornerRadius(
  corner: RectCorner | undefined,
  width: number,
  height: number,
  radiusPx?: number,
): number {
  if (corner !== 'round') return 0;
  const m = Math.min(Math.abs(width), Math.abs(height));
  if (m < 2) return 0;
  const maxR = m / 2;
  const r = radiusPx != null && radiusPx > 0 ? radiusPx : Math.min(16, maxR);
  return Math.min(Math.max(0, r), maxR);
}

type BaseAnno = {
  id: string;
  /** Stroke / text colour — preset or sampled CSS colour */
  color: string;
  strokeWidth: number;
  /** Shared when items are grouped together */
  groupId?: string;
};

export type DrawAnno = BaseAnno & {
  type: 'draw';
  /** Flat point list: [x1, y1, x2, y2, ...] */
  points: number[];
};

export type LineAnno = BaseAnno & {
  type: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Defaults to solid when missing (older .yk files) */
  lineStyle?: LineStyle;
  /** Defaults to round when missing (older .yk files) */
  lineEnd?: LineEnd;
  /**
   * Multi-segment polyline in image space [x1,y1,x2,y2,…].
   * When set (length ≥ 4), this is the geometry; x1/y1/x2/y2 mirror first/last.
   */
  points?: number[];
  /** Closed loop (Enter while drawing polyline) — fillable + fill boundary */
  closed?: boolean;
  /** Interior fill when closed — CSS colour (may be translucent) */
  fill?: string;
};

/** Flat point list for a line (polyline or simple segment). */
export function lineAnnoPoints(a: LineAnno): number[] {
  if (a.points && a.points.length >= 4) return a.points;
  return [a.x1, a.y1, a.x2, a.y2];
}

/** True when the line is an explicitly closed loop (or first≈last). */
export function isClosedLineAnno(a: LineAnno): boolean {
  if (a.closed) return true;
  const pts = lineAnnoPoints(a);
  if (pts.length < 6) return false;
  const dx = pts[0]! - pts[pts.length - 2]!;
  const dy = pts[1]! - pts[pts.length - 1]!;
  return Math.hypot(dx, dy) < 3;
}

export type ArrowAnno = BaseAnno & {
  type: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ends: ArrowEnds;
  curved: boolean;
  /** Cubic bezier control point 1 */
  c1x: number;
  c1y: number;
  /** Cubic bezier control point 2 */
  c2x: number;
  c2y: number;
};

export type RectAnno = BaseAnno & {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  /** CSS colour — may include translucency */
  fill: string;
  /** Defaults to sharp when missing (older .yk files) */
  corner?: RectCorner;
  /** Corner radius in image px when corner === 'round' */
  cornerRadius?: number;
  /** Degrees; optional for older docs */
  rotation?: number;
};

export type EllipseAnno = BaseAnno & {
  type: 'ellipse';
  x: number;
  y: number;
  width: number;
  height: number;
  /** CSS colour — may include translucency */
  fill: string;
};

export type NoteAnno = BaseAnno & {
  type: 'note';
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  /** Letter stroke weight (0 = plain). Optional on older docs. */
  textWeight?: number;
  /** Letter / glyph colour. Optional on older docs (was auto dark/light). */
  textColor?: string;
  /** CSS colour — may include translucency */
  fill: string;
};

/** Floating text — no background or frame */
export type TextAnno = BaseAnno & {
  type: 'text';
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  /** Letter stroke weight (0 = plain). Optional on older docs. */
  textWeight?: number;
  /**
   * Letter colour. Optional on older docs — fall back to `color`.
   */
  textColor?: string;
  /** Degrees; optional for older docs */
  rotation?: number;
};

export type LeaderAnno = BaseAnno & {
  type: 'leader';
  /** Anchor point on the image (tip) */
  ax: number;
  ay: number;
  /** Note box */
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  /** Letter stroke weight (0 = plain). Optional on older docs. */
  textWeight?: number;
  /** Letter / glyph colour. Optional on older docs. */
  textColor?: string;
  /** CSS colour — may include translucency */
  fill: string;
};

/** Linear dimension: measured segment + perpendicular offset leaders/label */
export type DimensionAnno = BaseAnno & {
  type: 'dimension';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Signed perpendicular distance from the segment to the dimension line */
  offset: number;
  text: string;
  fontSize: number;
  /** Letter stroke weight (0 = plain). Optional on older docs. */
  textWeight?: number;
  /** Letter / glyph colour. Optional on older docs. */
  textColor?: string;
  /** Label box fill. Optional on older docs (was always white). */
  fill?: string;
};

/** Pasted / clipped bitmap — separate from the base capture, same window */
export type ImageAnno = {
  id: string;
  type: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  /** PNG data URL */
  src: string;
  /** Degrees; optional for older docs */
  rotation?: number;
  /** Shared when items are grouped together */
  groupId?: string;
  /** Library sticker this instance was placed from — resize updates that sticker’s place size */
  stickerId?: string;
  /**
   * @deprecated Legacy paint-bucket overlay. Fills now bake into the capture;
   * these are stripped on load and ignored when rendering.
   */
  fillOverlay?: boolean;
  /**
   * Annotations in this paste’s local pixel space. Kept across enter/exit so
   * double-click edit stays non-destructive (not baked into `src`).
   */
  innerAnnotations?: Annotation[];
};

export type Annotation =
  | DrawAnno
  | LineAnno
  | ArrowAnno
  | RectAnno
  | EllipseAnno
  | TextAnno
  | NoteAnno
  | LeaderAnno
  | DimensionAnno
  | ImageAnno;

export type EditorSettings = {
  tool: Tool;
  /** Stroke colour — preset or sampled CSS colour (solid base) */
  color: string;
  /** Floating text / letter colour — separate from stroke */
  textColor: string;
  /** Shape / note fill — transparent, preset, or custom CSS colour */
  fill: string;
  /** When on, stroke/text colours are drawn at TRANSLUCENT_ALPHA */
  strokeTranslucent: boolean;
  /** When on, fill / paint-bucket colours are drawn at TRANSLUCENT_ALPHA */
  fillTranslucent: boolean;
  strokeWidth: number;
  fontSize: number;
  /**
   * Extra stroke on letterforms (0 = plain fill). Makes text look heavier
   * without changing height.
   */
  textWeight: number;
  arrowEnds: ArrowEnds;
  lineStyle: LineStyle;
  /** Line tool end cap — round (default) or square */
  lineEnd: LineEnd;
  /** Rectangle corners — sharp (default) or radius */
  rectCorner: RectCorner;
  /** Corner radius in px when rectCorner === 'round' */
  rectCornerRadius: number;
  /** Line tool: click vertices to build a polyline (vs drag a single segment) */
  polyline: boolean;
  /** Eyedropper vs paint-tin when tool === 'fill' */
  fillMode: FillMode;
  /** Colour used by the fill (pour) tool — any CSS colour */
  paintColor: string;
  /** How far neighbouring pixels may differ before fill stops (0–100) */
  fillTolerance: number;
  /** When tool === 'draw', click samples stroke colour from the image */
  strokeSample: boolean;
  /** Select tool: rectangle / ellipse / lasso marquee */
  selectShape: SelectShape;
};

export function konvaFill(fill: string | undefined): string | undefined {
  if (!fill || fill === 'transparent') return undefined;
  return fill;
}

/** Stroke colour for Konva — undefined / empty = no stroke. */
export function konvaStroke(color: AnnoColor | string | undefined): string | undefined {
  if (!color || color === 'transparent') return undefined;
  return color;
}

/** Round thickness to 2 decimal places. */
export function roundStrokeWidth(n: number): number {
  return Math.round(Math.max(0, n) * 100) / 100;
}

/** Letter stroke weight for text glyphs (0–8). */
export function roundTextWeight(n: number): number {
  return Math.round(Math.max(0, Math.min(8, n)) * 100) / 100;
}

/** Letter colour for text / note / leader / dimension glyphs. */
export function annoLetterColor(
  a: {
    type: string;
    color: string;
    textColor?: string;
    fill?: string;
  },
): string {
  if (a.textColor) return a.textColor;
  if (a.type === 'text') return a.color;
  // Legacy notes: light text on black fill, else near-black
  if ((a.type === 'note' || a.type === 'leader') && a.fill === '#111111') {
    return '#ffffff';
  }
  return '#1a1a1a';
}

/** Konva Text stroke props — same colour as fill thickens the letterforms. */
export function textGlyphStrokeProps(
  weight: number | undefined,
  fillColor: string | undefined,
): {
  stroke?: string;
  strokeWidth?: number;
  fillAfterStrokeEnabled?: boolean;
} {
  const w = roundTextWeight(weight ?? 0);
  const stroke = konvaStroke(fillColor);
  if (w < 0.05 || !stroke) return {};
  return {
    stroke,
    strokeWidth: w,
    fillAfterStrokeEnabled: true,
  };
}
