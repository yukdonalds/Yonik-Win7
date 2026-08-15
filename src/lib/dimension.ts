/** Geometry for CAD-style linear dimensions (witness lines + offset dim line). */

/** Small gap between arrow tip and witness/leader end (px). */
export function dimArrowTipInset(dimStroke: number): number {
  return Math.max(3, Math.round(dimStroke * 0.9 + 2));
}

export type DimensionGeom = {
  /** Witness-line outer ends (where leaders meet the dim line) */
  d1x: number;
  d1y: number;
  d2x: number;
  d2y: number;
  /**
   * Arrow tip positions — inset from d1/d2 along the dim line
   * (shaft ends at the tips; gap remains to each witness).
   */
  a1x: number;
  a1y: number;
  a2x: number;
  a2y: number;
  /** Label center on the dimension line */
  midX: number;
  midY: number;
  /** Unit perpendicular used for offset */
  nx: number;
  ny: number;
  /** Angle of the dimension line (radians) */
  angle: number;
};

function segmentNormal(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { nx: number; ny: number; len: number; angle: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  return {
    nx: -dy / len,
    ny: dx / len,
    len,
    angle: Math.atan2(dy, dx),
  };
}

/** Signed perpendicular offset of a pointer from the P1–P2 segment. */
export function dimensionOffsetFromPointer(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  px: number,
  py: number,
): number {
  const { nx, ny } = segmentNormal(x1, y1, x2, y2);
  return (px - x1) * nx + (py - y1) * ny;
}

export function dimensionGeometry(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  offset: number,
  /** Dim-line stroke (after 0.55 scale) — drives tip inset */
  dimStroke = 2,
): DimensionGeom {
  const { nx, ny, angle, len } = segmentNormal(x1, y1, x2, y2);
  const d1x = x1 + nx * offset;
  const d1y = y1 + ny * offset;
  const d2x = x2 + nx * offset;
  const d2y = y2 + ny * offset;
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const gap = Math.min(dimArrowTipInset(dimStroke), Math.max(0, (len - 4) / 2));
  return {
    d1x,
    d1y,
    d2x,
    d2y,
    a1x: d1x + ux * gap,
    a1y: d1y + uy * gap,
    a2x: d2x - ux * gap,
    a2y: d2y - uy * gap,
    midX: (d1x + d2x) / 2,
    midY: (d1y + d2y) / 2,
    nx,
    ny,
    angle,
  };
}
