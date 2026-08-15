import type { CropRect } from './crop';
import { loadImage } from './stitch';

export type ImageSnippet = {
  dataUrl: string;
  width: number;
  height: number;
  /** Preferred paste origin in image space (fallback if no click point) */
  pasteX: number;
  pasteY: number;
  /**
   * When true, place the paste so it fits in half the destination canvas
   * (entire-canvas / history copies).
   */
  fitHalfCanvas?: boolean;
};

/** Committed Select-tool marquee (rect, ellipse, or lasso). */
export type MarqueeSelection =
  | { shape: 'rect'; rect: CropRect }
  | { shape: 'ellipse'; rect: CropRect }
  | { shape: 'lasso'; points: number[] };

/** Bitmaps primed before the annotation is added so paste appears immediately. */
const primedSnippets = new Map<string, HTMLImageElement>();

export function primeSnippetBitmap(src: string, img: HTMLImageElement) {
  primedSnippets.set(src, img);
}

export function takePrimedSnippetBitmap(
  src: string,
): HTMLImageElement | undefined {
  return primedSnippets.get(src);
}

/** Axis-aligned bounds of any marquee shape. */
export function marqueeBounds(sel: MarqueeSelection): CropRect {
  if (sel.shape === 'lasso') {
    const pts = sel.points;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i]!;
      const y = pts[i + 1]!;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: Math.floor(minX),
      y: Math.floor(minY),
      width: Math.max(1, Math.ceil(maxX) - Math.floor(minX)),
      height: Math.max(1, Math.ceil(maxY) - Math.floor(minY)),
    };
  }
  return sel.rect;
}

/** True when the marquee is large enough to copy / cut / delete. */
export function marqueeIsValid(sel: MarqueeSelection | null | undefined): boolean {
  if (!sel) return false;
  if (sel.shape === 'lasso') {
    if (sel.points.length < 6) return false;
    const b = marqueeBounds(sel);
    return b.width >= 4 && b.height >= 4;
  }
  return sel.rect.width >= 4 && sel.rect.height >= 4;
}

function clipPathForSelection(
  ctx: CanvasRenderingContext2D,
  sel: MarqueeSelection,
  offsetX = 0,
  offsetY = 0,
) {
  ctx.beginPath();
  if (sel.shape === 'rect') {
    ctx.rect(
      sel.rect.x - offsetX,
      sel.rect.y - offsetY,
      sel.rect.width,
      sel.rect.height,
    );
  } else if (sel.shape === 'ellipse') {
    const { x, y, width, height } = sel.rect;
    ctx.ellipse(
      x - offsetX + width / 2,
      y - offsetY + height / 2,
      Math.max(0.5, width / 2),
      Math.max(0.5, height / 2),
      0,
      0,
      Math.PI * 2,
    );
  } else {
    const pts = sel.points;
    if (pts.length < 6) return;
    ctx.moveTo(pts[0]! - offsetX, pts[1]! - offsetY);
    for (let i = 2; i < pts.length; i += 2) {
      ctx.lineTo(pts[i]! - offsetX, pts[i + 1]! - offsetY);
    }
    ctx.closePath();
  }
}

/** Copy a marquee region from the base capture (transparent outside the shape). */
export async function extractImageRegion(
  image: HTMLImageElement,
  sel: MarqueeSelection | CropRect,
): Promise<ImageSnippet> {
  const selection: MarqueeSelection =
    'shape' in sel ? sel : { shape: 'rect', rect: sel };
  const bounds = marqueeBounds(selection);
  const x = Math.max(0, Math.round(bounds.x));
  const y = Math.max(0, Math.round(bounds.y));
  const width = Math.max(1, Math.round(bounds.width));
  const height = Math.max(1, Math.round(bounds.height));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not extract selection');

  if (selection.shape === 'rect') {
    ctx.drawImage(image, x, y, width, height, 0, 0, width, height);
  } else {
    ctx.save();
    clipPathForSelection(ctx, selection, x, y);
    ctx.clip();
    ctx.drawImage(image, x, y, width, height, 0, 0, width, height);
    ctx.restore();
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    width,
    height,
    pasteX: x + 16,
    pasteY: y + 16,
  };
}

/** Erase a marquee region (transparent) on the base capture. */
export async function clearImageRegion(
  image: HTMLImageElement,
  sel: MarqueeSelection | CropRect,
): Promise<HTMLImageElement> {
  const selection: MarqueeSelection =
    'shape' in sel ? sel : { shape: 'rect', rect: sel };
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not cut selection');
  ctx.drawImage(image, 0, 0);

  if (selection.shape === 'rect') {
    ctx.clearRect(
      Math.round(selection.rect.x),
      Math.round(selection.rect.y),
      Math.round(selection.rect.width),
      Math.round(selection.rect.height),
    );
  } else {
    ctx.save();
    clipPathForSelection(ctx, selection);
    ctx.clip();
    const b = marqueeBounds(selection);
    ctx.clearRect(b.x - 1, b.y - 1, b.width + 2, b.height + 2);
    ctx.restore();
  }

  return loadImage(canvas.toDataURL('image/png'));
}
