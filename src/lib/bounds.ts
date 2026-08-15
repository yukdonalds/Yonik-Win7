import type { Annotation } from '../types';
import { lineAnnoPoints } from '../types';
import { dimensionGeometry } from './dimension';
import { measureDimLabel } from './noteBox';

export type ContentLayout = {
  /** Offset of image (0,0) within the expanded stage content */
  padL: number;
  padT: number;
  /** Total content size (image + overflow from annotations) */
  contentW: number;
  contentH: number;
};

const MARGIN = 12;
/** Extra room past the capture edge so dim labels aren't flush against it. */
const OUTSIDE_BREATHING = 7;

function includePoint(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  x: number,
  y: number,
  pad = 0,
) {
  return {
    minX: Math.min(minX, x - pad),
    minY: Math.min(minY, y - pad),
    maxX: Math.max(maxX, x + pad),
    maxY: Math.max(maxY, y + pad),
  };
}

function includeRect(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  x: number,
  y: number,
  w: number,
  h: number,
  pad = 0,
) {
  return {
    minX: Math.min(minX, x - pad),
    minY: Math.min(minY, y - pad),
    maxX: Math.max(maxX, x + w + pad),
    maxY: Math.max(maxY, y + h + pad),
  };
}

/** Axis-aligned bounds of a rect rotated around its top-left (Konva default). */
function includeRotatedRect(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rotationDeg: number,
  pad = 0,
) {
  const rad = ((rotationDeg || 0) * Math.PI) / 180;
  if (Math.abs(rad) < 1e-9) {
    return includeRect(minX, minY, maxX, maxY, x, y, w, h, pad);
  }
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (const [lx, ly] of [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ] as const) {
    const wx = x + lx * cos - ly * sin;
    const wy = y + lx * sin + ly * cos;
    minX = Math.min(minX, wx - pad);
    minY = Math.min(minY, wy - pad);
    maxX = Math.max(maxX, wx + pad);
    maxY = Math.max(maxY, wy + pad);
  }
  return { minX, minY, maxX, maxY };
}

/** Bounds of annotations in image space (may extend outside the bitmap). */
export function annotationBounds(annotations: Annotation[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} | null {
  if (annotations.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const a of annotations) {
    const strokePad = (('strokeWidth' in a ? a.strokeWidth : 0) ?? 0) / 2 + MARGIN;
    if (a.type === 'draw') {
      for (let i = 0; i < a.points.length; i += 2) {
        ({ minX, minY, maxX, maxY } = includePoint(
          minX,
          minY,
          maxX,
          maxY,
          a.points[i],
          a.points[i + 1],
          strokePad,
        ));
      }
    } else if (a.type === 'line') {
      const pts = lineAnnoPoints(a);
      for (let i = 0; i < pts.length; i += 2) {
        ({ minX, minY, maxX, maxY } = includePoint(
          minX,
          minY,
          maxX,
          maxY,
          pts[i],
          pts[i + 1],
          strokePad + 4,
        ));
      }
    } else if (a.type === 'dimension') {
      const g = dimensionGeometry(
        a.x1,
        a.y1,
        a.x2,
        a.y2,
        a.offset,
        Math.max(1, a.strokeWidth * 0.55),
      );
      for (const [x, y] of [
        [a.x1, a.y1],
        [a.x2, a.y2],
        [g.d1x, g.d1y],
        [g.d2x, g.d2y],
      ] as const) {
        ({ minX, minY, maxX, maxY } = includePoint(minX, minY, maxX, maxY, x, y, strokePad + 8));
      }
      const label = measureDimLabel(a.text, a.fontSize);
      ({ minX, minY, maxX, maxY } = includeRect(
        minX,
        minY,
        maxX,
        maxY,
        g.midX - label.width / 2,
        g.midY - label.height / 2,
        label.width,
        label.height,
        strokePad + 8,
      ));
    } else if (a.type === 'arrow') {
      for (const [x, y] of [
        [a.x1, a.y1],
        [a.x2, a.y2],
        [a.c1x, a.c1y],
        [a.c2x, a.c2y],
      ] as const) {
        ({ minX, minY, maxX, maxY } = includePoint(minX, minY, maxX, maxY, x, y, strokePad + 8));
      }
    } else if (
      a.type === 'rect' ||
      a.type === 'ellipse' ||
      a.type === 'note' ||
      a.type === 'text' ||
      a.type === 'image'
    ) {
      // Paint-bucket overlays (legacy) — ignore for layout
      if (a.type === 'image' && a.fillOverlay) continue;
      if (
        (a.type === 'rect' || a.type === 'text' || a.type === 'image') &&
        a.rotation
      ) {
        ({ minX, minY, maxX, maxY } = includeRotatedRect(
          minX,
          minY,
          maxX,
          maxY,
          a.x,
          a.y,
          a.width,
          a.height,
          a.rotation,
          strokePad,
        ));
      } else {
        ({ minX, minY, maxX, maxY } = includeRect(
          minX,
          minY,
          maxX,
          maxY,
          a.x,
          a.y,
          a.width,
          a.height,
          strokePad,
        ));
      }
    } else if (a.type === 'leader') {
      ({ minX, minY, maxX, maxY } = includeRect(
        minX,
        minY,
        maxX,
        maxY,
        a.x,
        a.y,
        a.width,
        a.height,
        strokePad,
      ));
      ({ minX, minY, maxX, maxY } = includePoint(
        minX,
        minY,
        maxX,
        maxY,
        a.ax,
        a.ay,
        strokePad + 8,
      ));
    }
  }

  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/** Image + annotation extents in image space (may extend past the bitmap). */
export function contentBounds(
  imageW: number,
  imageH: number,
  annotations: Annotation[],
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = 0;
  let minY = 0;
  let maxX = imageW;
  let maxY = imageH;
  const ab = annotationBounds(annotations);
  if (ab) {
    minX = Math.min(minX, ab.minX);
    minY = Math.min(minY, ab.minY);
    maxX = Math.max(maxX, ab.maxX);
    maxY = Math.max(maxY, ab.maxY);
  }
  return {
    minX: Math.floor(minX),
    minY: Math.floor(minY),
    maxX: Math.ceil(maxX),
    maxY: Math.ceil(maxY),
  };
}

/** Expand stage so the image plus any overflowing annotations all fit. */
export function computeContentLayout(
  imageW: number,
  imageH: number,
  annotations: Annotation[],
  /** Live capture drag-resize size in image space. */
  liveCapture?: { x: number; y: number; w: number; h: number } | null,
): ContentLayout {
  const { minX, minY, maxX, maxY } = contentBounds(imageW, imageH, annotations);

  const overflowL = Math.max(0, Math.ceil(-minX));
  const overflowT = Math.max(0, Math.ceil(-minY));
  const overflowR = Math.max(0, Math.ceil(maxX - imageW));
  const overflowB = Math.max(0, Math.ceil(maxY - imageH));

  // When annotations stick outside the capture, leave breathing room so
  // dimension text boxes aren't hard against the image / stage edge.
  const padL = overflowL > 0 ? overflowL + OUTSIDE_BREATHING : 0;
  const padT = overflowT > 0 ? overflowT + OUTSIDE_BREATHING : 0;
  const padR = overflowR > 0 ? overflowR + OUTSIDE_BREATHING : 0;
  const padB = overflowB > 0 ? overflowB + OUTSIDE_BREATHING : 0;

  let contentW = Math.max(1, imageW + padL + padR);
  let contentH = Math.max(1, imageH + padT + padB);

  if (liveCapture) {
    // Grow to the live size without changing pads mid-drag (pad shifts would
    // jump the Transformer). Room is added on the right/bottom.
    const liveW = Math.max(imageW, liveCapture.w, liveCapture.x + liveCapture.w);
    const liveH = Math.max(imageH, liveCapture.h, liveCapture.y + liveCapture.h);
    contentW = Math.max(contentW, Math.ceil(padL + liveW + 8));
    contentH = Math.max(contentH, Math.ceil(padT + liveH + 8));
  }

  return {
    padL,
    padT,
    contentW,
    contentH,
  };
}
