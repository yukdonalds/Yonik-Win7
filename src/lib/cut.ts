import type { Annotation } from '../types';
import type { CropRect } from './crop';
import { loadImage } from './stitch';

export type CutOrientation = 'horizontal' | 'vertical';

/** Resolved strip to remove (full span across the image). */
export type CutStrip = {
  orientation: CutOrientation;
  /** Top (horizontal) or left (vertical) of the removed band */
  start: number;
  /** Thickness of the removed band (short side of the drawn rect) */
  thickness: number;
};

/**
 * Aspect of the drawn rectangle sets orientation:
 * - wider than tall → horizontal cut (remove a horizontal band; height = slice width)
 * - taller than wide → vertical cut (remove a vertical band; width = slice width)
 * Long side = cut direction (band spans the full image); short side = thickness.
 */
export function resolveCutFromRect(rect: CropRect, imageW: number, imageH: number): CutStrip | null {
  if (rect.width < 2 || rect.height < 2) return null;

  if (rect.width >= rect.height) {
    const start = Math.max(0, Math.min(rect.y, imageH - 1));
    const thickness = Math.max(1, Math.min(rect.height, imageH - start));
    if (thickness >= imageH) return null;
    return { orientation: 'horizontal', start, thickness };
  }

  const start = Math.max(0, Math.min(rect.x, imageW - 1));
  const thickness = Math.max(1, Math.min(rect.width, imageW - start));
  if (thickness >= imageW) return null;
  return { orientation: 'vertical', start, thickness };
}

/** Pixel bounds of the band that will be removed (for overlay preview). */
export function cutStripBounds(
  strip: CutStrip,
  imageW: number,
  imageH: number,
): CropRect {
  if (strip.orientation === 'horizontal') {
    return { x: 0, y: strip.start, width: imageW, height: strip.thickness };
  }
  return { x: strip.start, y: 0, width: strip.thickness, height: imageH };
}

export async function cutImageToDataUrl(
  image: HTMLImageElement,
  strip: CutStrip,
): Promise<string> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;

  if (strip.orientation === 'horizontal') {
    const topH = strip.start;
    const botY = strip.start + strip.thickness;
    const botH = image.height - botY;
    canvas.width = image.width;
    canvas.height = Math.max(1, topH + botH);
    if (topH > 0) {
      ctx.drawImage(image, 0, 0, image.width, topH, 0, 0, image.width, topH);
    }
    if (botH > 0) {
      ctx.drawImage(image, 0, botY, image.width, botH, 0, topH, image.width, botH);
    }
  } else {
    const leftW = strip.start;
    const rightX = strip.start + strip.thickness;
    const rightW = image.width - rightX;
    canvas.width = Math.max(1, leftW + rightW);
    canvas.height = image.height;
    if (leftW > 0) {
      ctx.drawImage(image, 0, 0, leftW, image.height, 0, 0, leftW, image.height);
    }
    if (rightW > 0) {
      ctx.drawImage(image, rightX, 0, rightW, image.height, leftW, 0, rightW, image.height);
    }
  }

  return canvas.toDataURL('image/png');
}

export async function applyCutToImage(
  image: HTMLImageElement,
  strip: CutStrip,
): Promise<HTMLImageElement> {
  const dataUrl = await cutImageToDataUrl(image, strip);
  return loadImage(dataUrl);
}

function mapPoint(
  x: number,
  y: number,
  strip: CutStrip,
): { x: number; y: number; dropped: boolean } {
  if (strip.orientation === 'horizontal') {
    const end = strip.start + strip.thickness;
    if (y >= strip.start && y < end) return { x, y, dropped: true };
    if (y >= end) return { x, y: y - strip.thickness, dropped: false };
    return { x, y, dropped: false };
  }
  const end = strip.start + strip.thickness;
  if (x >= strip.start && x < end) return { x, y, dropped: true };
  if (x >= end) return { x: x - strip.thickness, y, dropped: false };
  return { x, y, dropped: false };
}

/** Shift / drop annotations after a strip is removed and the image is sewn shut. */
export function shiftAnnotationsForCut(
  annotations: Annotation[],
  strip: CutStrip,
): Annotation[] {
  const out: Annotation[] = [];
  const end = strip.start + strip.thickness;

  for (const a of annotations) {
    if (a.type === 'draw') {
      const pts: number[] = [];
      let anyKept = false;
      for (let i = 0; i < a.points.length; i += 2) {
        const m = mapPoint(a.points[i], a.points[i + 1], strip);
        if (m.dropped) continue;
        pts.push(m.x, m.y);
        anyKept = true;
      }
      if (anyKept && pts.length >= 4) out.push({ ...a, points: pts });
    } else if (a.type === 'line') {
      const src = a.points && a.points.length >= 4 ? a.points : [a.x1, a.y1, a.x2, a.y2];
      const pts: number[] = [];
      let anyKept = false;
      for (let i = 0; i < src.length; i += 2) {
        const m = mapPoint(src[i], src[i + 1], strip);
        if (m.dropped) continue;
        pts.push(m.x, m.y);
        anyKept = true;
      }
      if (anyKept && pts.length >= 4) {
        out.push({
          ...a,
          x1: pts[0],
          y1: pts[1],
          x2: pts[pts.length - 2],
          y2: pts[pts.length - 1],
          points: pts.length > 4 ? pts : undefined,
        });
      }
    } else if (a.type === 'dimension') {
      const p1 = mapPoint(a.x1, a.y1, strip);
      const p2 = mapPoint(a.x2, a.y2, strip);
      if (p1.dropped && p2.dropped) continue;
      out.push({
        ...a,
        x1: p1.dropped ? p2.x : p1.x,
        y1: p1.dropped ? p2.y : p1.y,
        x2: p2.dropped ? p1.x : p2.x,
        y2: p2.dropped ? p1.y : p2.y,
      });
    } else if (a.type === 'arrow') {
      const p1 = mapPoint(a.x1, a.y1, strip);
      const p2 = mapPoint(a.x2, a.y2, strip);
      const c1 = mapPoint(a.c1x, a.c1y, strip);
      const c2 = mapPoint(a.c2x, a.c2y, strip);
      if (p1.dropped && p2.dropped) continue;
      out.push({
        ...a,
        x1: p1.dropped ? p2.x : p1.x,
        y1: p1.dropped ? p2.y : p1.y,
        x2: p2.dropped ? p1.x : p2.x,
        y2: p2.dropped ? p1.y : p2.y,
        c1x: c1.dropped ? (p1.dropped ? p2.x : p1.x) : c1.x,
        c1y: c1.dropped ? (p1.dropped ? p2.y : p1.y) : c1.y,
        c2x: c2.dropped ? (p2.dropped ? p1.x : p2.x) : c2.x,
        c2y: c2.dropped ? (p2.dropped ? p1.y : p2.y) : c2.y,
      });
    } else if (
      a.type === 'rect' ||
      a.type === 'ellipse' ||
      a.type === 'note' ||
      a.type === 'text' ||
      a.type === 'image'
    ) {
      const x2 = a.x + a.width;
      const y2 = a.y + a.height;
      if (strip.orientation === 'horizontal') {
        if (y2 <= strip.start) {
          out.push(a);
        } else if (a.y >= end) {
          out.push({ ...a, y: a.y - strip.thickness });
        } else if (a.y < strip.start && y2 > end) {
          // Spans the cut — shrink height
          out.push({ ...a, height: Math.max(4, a.height - strip.thickness) });
        }
        // else fully inside strip → drop
      } else if (x2 <= strip.start) {
        out.push(a);
      } else if (a.x >= end) {
        out.push({ ...a, x: a.x - strip.thickness });
      } else if (a.x < strip.start && x2 > end) {
        out.push({ ...a, width: Math.max(4, a.width - strip.thickness) });
      }
    } else if (a.type === 'leader') {
      const tip = mapPoint(a.ax, a.ay, strip);
      const box = mapPoint(a.x, a.y, strip);
      if (tip.dropped && box.dropped) continue;
      const ax = tip.dropped ? box.x : tip.x;
      const ay = tip.dropped ? box.y : tip.y;
      let x = box.dropped ? tip.x : box.x;
      let y = box.dropped ? tip.y : box.y;
      let width = a.width;
      let height = a.height;
      if (strip.orientation === 'horizontal' && !box.dropped) {
        const y2 = a.y + a.height;
        if (a.y < strip.start && y2 > end) {
          height = Math.max(4, a.height - strip.thickness);
        }
      } else if (strip.orientation === 'vertical' && !box.dropped) {
        const x2 = a.x + a.width;
        if (a.x < strip.start && x2 > end) {
          width = Math.max(4, a.width - strip.thickness);
        }
      }
      out.push({ ...a, ax, ay, x, y, width, height });
    }
  }

  return out;
}
