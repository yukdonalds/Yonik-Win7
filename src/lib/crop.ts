import type { Annotation } from '../types';
import { loadImage } from './stitch';

export type CropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function normalizeCropRect(
  a: { x: number; y: number },
  b: { x: number; y: number },
  maxW: number,
  maxH: number,
): CropRect {
  return normalizeCropRectBounds(a, b, {
    minX: 0,
    minY: 0,
    maxX: maxW,
    maxY: maxH,
  });
}

/** Crop rect clamped to an arbitrary content box (may extend past the original bitmap). */
export function normalizeCropRectBounds(
  a: { x: number; y: number },
  b: { x: number; y: number },
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
): CropRect {
  const x = Math.max(bounds.minX, Math.min(a.x, b.x));
  const y = Math.max(bounds.minY, Math.min(a.y, b.y));
  const right = Math.min(bounds.maxX, Math.max(a.x, b.x));
  const bottom = Math.min(bounds.maxY, Math.max(a.y, b.y));
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(right - x)),
    height: Math.max(0, Math.round(bottom - y)),
  };
}

/**
 * Crop to rect in image space. Rect may extend outside the bitmap —
 * outside areas become transparent in the new image.
 */
export async function cropImageToDataUrl(
  image: HTMLImageElement,
  rect: CropRect,
): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, rect.width);
  canvas.height = Math.max(1, rect.height);
  const ctx = canvas.getContext('2d')!;
  // Place the original capture so (rect.x, rect.y) maps to (0,0)
  ctx.drawImage(image, -rect.x, -rect.y);
  return canvas.toDataURL('image/png');
}

function intersects(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

/** Translate annotations into cropped image space; drop ones fully outside */
export function shiftAnnotationsForCrop(
  annotations: Annotation[],
  crop: CropRect,
): Annotation[] {
  const out: Annotation[] = [];
  for (const a of annotations) {
    if (a.type === 'draw') {
      const pts = a.points.map((v, i) => (i % 2 === 0 ? v - crop.x : v - crop.y));
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]);
        maxX = Math.max(maxX, pts[i]);
        minY = Math.min(minY, pts[i + 1]);
        maxY = Math.max(maxY, pts[i + 1]);
      }
      if (
        !intersects(minX, minY, maxX - minX, maxY - minY, 0, 0, crop.width, crop.height)
      ) {
        continue;
      }
      out.push({ ...a, points: pts });
    } else if (a.type === 'line') {
      const pts = (a.points && a.points.length >= 4
        ? a.points
        : [a.x1, a.y1, a.x2, a.y2]
      ).map((v, i) => (i % 2 === 0 ? v - crop.x : v - crop.y));
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]);
        maxX = Math.max(maxX, pts[i]);
        minY = Math.min(minY, pts[i + 1]);
        maxY = Math.max(maxY, pts[i + 1]);
      }
      if (!intersects(minX, minY, maxX - minX, maxY - minY, 0, 0, crop.width, crop.height)) {
        continue;
      }
      out.push({
        ...a,
        x1: pts[0],
        y1: pts[1],
        x2: pts[pts.length - 2],
        y2: pts[pts.length - 1],
        points: pts.length > 4 ? pts : undefined,
      });
    } else if (a.type === 'dimension') {
      const next = {
        ...a,
        x1: a.x1 - crop.x,
        y1: a.y1 - crop.y,
        x2: a.x2 - crop.x,
        y2: a.y2 - crop.y,
      };
      const minX = Math.min(next.x1, next.x2);
      const maxX = Math.max(next.x1, next.x2);
      const minY = Math.min(next.y1, next.y2);
      const maxY = Math.max(next.y1, next.y2);
      if (!intersects(minX, minY, maxX - minX, maxY - minY, 0, 0, crop.width, crop.height)) {
        continue;
      }
      out.push(next);
    } else if (a.type === 'arrow') {
      const next = {
        ...a,
        x1: a.x1 - crop.x,
        y1: a.y1 - crop.y,
        x2: a.x2 - crop.x,
        y2: a.y2 - crop.y,
        c1x: a.c1x - crop.x,
        c1y: a.c1y - crop.y,
        c2x: a.c2x - crop.x,
        c2y: a.c2y - crop.y,
      };
      const minX = Math.min(next.x1, next.x2, next.c1x, next.c2x);
      const maxX = Math.max(next.x1, next.x2, next.c1x, next.c2x);
      const minY = Math.min(next.y1, next.y2, next.c1y, next.c2y);
      const maxY = Math.max(next.y1, next.y2, next.c1y, next.c2y);
      if (!intersects(minX, minY, maxX - minX, maxY - minY, 0, 0, crop.width, crop.height)) {
        continue;
      }
      out.push(next);
    } else if (
      a.type === 'rect' ||
      a.type === 'ellipse' ||
      a.type === 'note' ||
      a.type === 'text' ||
      a.type === 'image'
    ) {
      const next = { ...a, x: a.x - crop.x, y: a.y - crop.y };
      if (!intersects(next.x, next.y, next.width, next.height, 0, 0, crop.width, crop.height)) {
        continue;
      }
      out.push(next);
    } else if (a.type === 'leader') {
      const next = {
        ...a,
        ax: a.ax - crop.x,
        ay: a.ay - crop.y,
        x: a.x - crop.x,
        y: a.y - crop.y,
      };
      const minX = Math.min(next.ax, next.x);
      const maxX = Math.max(next.ax, next.x + next.width);
      const minY = Math.min(next.ay, next.y);
      const maxY = Math.max(next.ay, next.y + next.height);
      if (!intersects(minX, minY, maxX - minX, maxY - minY, 0, 0, crop.width, crop.height)) {
        continue;
      }
      out.push(next);
    }
  }
  return out;
}

export async function applyCropToImage(
  image: HTMLImageElement,
  rect: CropRect,
): Promise<HTMLImageElement> {
  const dataUrl = await cropImageToDataUrl(image, rect);
  return loadImage(dataUrl);
}
