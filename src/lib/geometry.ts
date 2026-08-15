/** Two cubic-bezier control points for converting a straight arrow to a curve */
export function defaultCurveControls(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ox = (-dy / len) * len * 0.22;
  const oy = (dx / len) * len * 0.22;

  // Place controls at ~33% and ~66% along the chord, offset perpendicular
  return {
    c1x: x1 + dx * 0.33 + ox,
    c1y: y1 + dy * 0.33 + oy,
    c2x: x1 + dx * 0.66 + ox,
    c2y: y1 + dy * 0.66 + oy,
  };
}

export function cubicPoint(
  t: number,
  x1: number,
  y1: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x2: number,
  y2: number,
): { x: number; y: number } {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return {
    x: uu * u * x1 + 3 * uu * t * c1x + 3 * u * tt * c2x + tt * t * x2,
    y: uu * u * y1 + 3 * uu * t * c1y + 3 * u * tt * c2y + tt * t * y2,
  };
}

/** Tangent angle at end of cubic bezier (t=1): 3(P2 - C2) */
export function endTangentAngle(
  _x1: number,
  _y1: number,
  _c1x: number,
  _c1y: number,
  c2x: number,
  c2y: number,
  x2: number,
  y2: number,
): number {
  return Math.atan2(y2 - c2y, x2 - c2x);
}

/** Tangent angle at start of cubic bezier (t=0): 3(C1 - P0) */
export function startTangentAngle(
  x1: number,
  y1: number,
  c1x: number,
  c1y: number,
  _c2x: number,
  _c2y: number,
  _x2: number,
  _y2: number,
): number {
  return Math.atan2(c1y - y1, c1x - x1);
}

/**
 * Snap (x2,y2) to the nearest of 8 directions from (x1,y1):
 * horizontal, vertical, and both 45° diagonals. Keeps original length.
 */
export function constrainToOctant(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: x2, y: y2 };
  const step = Math.PI / 4;
  const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: x1 + Math.cos(snapped) * len,
    y: y1 + Math.sin(snapped) * len,
  };
}
