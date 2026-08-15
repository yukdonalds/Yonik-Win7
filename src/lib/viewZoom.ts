export const VIEW_ZOOM_MIN = 0.2;
/** Allow high zoom so small captures can fit the workspace on first place */
export const VIEW_ZOOM_MAX = 8;
/** Wheel / ± buttons move in 10% steps (0.1). */
export const VIEW_ZOOM_PERCENT_STEP = 10;

export function clampViewZoom(z: number): number {
  return Math.min(VIEW_ZOOM_MAX, Math.max(VIEW_ZOOM_MIN, z));
}

/** Snap to the nearest 10% tick (e.g. 0.87 → 0.90). */
export function snapViewZoom(z: number): number {
  const step = VIEW_ZOOM_PERCENT_STEP;
  const pct = Math.round((z * 100) / step) * step;
  return clampViewZoom(pct / 100);
}

/**
 * Step zoom by ±10%. If currently off-grid (e.g. after fit-to-view),
 * move to the next tick in that direction (87% + → 90%, 87% − → 80%).
 */
export function stepViewZoom(z: number, direction: 1 | -1): number {
  const pct = z * 100;
  const step = VIEW_ZOOM_PERCENT_STEP;
  if (direction > 0) {
    const next = Math.floor(pct / step + 1e-9) * step + step;
    return clampViewZoom(next / 100);
  }
  const next = Math.ceil(pct / step - 1e-9) * step - step;
  return clampViewZoom(next / 100);
}
