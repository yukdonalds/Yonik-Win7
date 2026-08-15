/** Preference value: checkered clear, or a solid #rrggbb. */
export type CanvasBackground = 'clear' | string;

const CHECKER_LIGHT = '#ffffff';
const CHECKER_DARK = '#d8dde4';
const CHECKER_CELL = 8;

let checkerTile: HTMLCanvasElement | null = null;

/** Tiny repeating tile for Konva fillPatternImage. */
export function getCheckerTile(): HTMLCanvasElement {
  if (checkerTile) return checkerTile;
  const size = CHECKER_CELL * 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = CHECKER_LIGHT;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = CHECKER_DARK;
    ctx.fillRect(0, 0, CHECKER_CELL, CHECKER_CELL);
    ctx.fillRect(CHECKER_CELL, CHECKER_CELL, CHECKER_CELL, CHECKER_CELL);
  }
  checkerTile = c;
  return c;
}

export function isClearCanvasBackground(value: string | undefined | null): boolean {
  const s = String(value || 'clear').trim().toLowerCase();
  return !s || s === 'clear' || s === 'transparent' || s === 'checker';
}

type StageLike = {
  findOne: (sel: string) => { visible: (v?: boolean) => boolean } | null | undefined;
};

/**
 * Run `fn` with the #yoink-canvas-bg node hidden when background is clear,
 * so exports keep real transparency instead of baking the checker pattern.
 */
export function withExportCanvasBackground<T>(
  stage: StageLike,
  canvasBackground: string,
  fn: () => T,
): T {
  const bg = stage.findOne('#yoink-canvas-bg');
  if (!bg || !isClearCanvasBackground(canvasBackground)) {
    return fn();
  }
  const was = bg.visible();
  bg.visible(false);
  try {
    return fn();
  } finally {
    bg.visible(was);
  }
}
