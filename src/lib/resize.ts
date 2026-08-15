import type { Annotation } from '../types';
import { roundStrokeWidth } from '../types';
import { loadImage } from './stitch';

/** Selection id for the capture bitmap (not an annotation). */
export const CAPTURE_IMAGE_ID = '__yoink_capture__';

export function isCaptureImageId(id: string | null | undefined): boolean {
  return id === CAPTURE_IMAGE_ID;
}

/** Scale annotation geometry (and stroke/text sizes) into a resized image. */
export function scaleAnnotations(
  annotations: Annotation[],
  scaleX: number,
  scaleY: number,
): Annotation[] {
  const sx = scaleX || 1;
  const sy = scaleY || 1;
  const sStroke = (Math.abs(sx) + Math.abs(sy)) / 2;
  return annotations.map((a) => {
    if (a.type === 'image') {
      return {
        ...a,
        x: a.x * sx,
        y: a.y * sy,
        width: a.width * sx,
        height: a.height * sy,
        rotation: a.rotation,
      };
    }
    const strokeWidth = roundStrokeWidth(Math.max(0.5, a.strokeWidth * sStroke));
    if (a.type === 'draw') {
      return {
        ...a,
        strokeWidth,
        points: a.points.map((v, i) => (i % 2 === 0 ? v * sx : v * sy)),
      };
    }
    if (a.type === 'line') {
      const points = a.points?.map((v, i) => (i % 2 === 0 ? v * sx : v * sy));
      return {
        ...a,
        strokeWidth,
        x1: a.x1 * sx,
        y1: a.y1 * sy,
        x2: a.x2 * sx,
        y2: a.y2 * sy,
        points,
      };
    }
    if (a.type === 'dimension') {
      return {
        ...a,
        strokeWidth,
        x1: a.x1 * sx,
        y1: a.y1 * sy,
        x2: a.x2 * sx,
        y2: a.y2 * sy,
        offset: a.offset * sStroke,
        fontSize: Math.max(8, a.fontSize * sStroke),
      };
    }
    if (a.type === 'arrow') {
      return {
        ...a,
        strokeWidth,
        x1: a.x1 * sx,
        y1: a.y1 * sy,
        x2: a.x2 * sx,
        y2: a.y2 * sy,
        c1x: a.c1x * sx,
        c1y: a.c1y * sy,
        c2x: a.c2x * sx,
        c2y: a.c2y * sy,
      };
    }
    if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'note' || a.type === 'text') {
      const next = {
        ...a,
        strokeWidth,
        x: a.x * sx,
        y: a.y * sy,
        width: a.width * sx,
        height: a.height * sy,
      };
      if (a.type === 'note' || a.type === 'text') {
        return { ...next, fontSize: Math.max(8, a.fontSize * sStroke) };
      }
      return next;
    }
    if (a.type === 'leader') {
      return {
        ...a,
        strokeWidth,
        ax: a.ax * sx,
        ay: a.ay * sy,
        x: a.x * sx,
        y: a.y * sy,
        width: a.width * sx,
        height: a.height * sy,
        fontSize: Math.max(8, a.fontSize * sStroke),
      };
    }
    return a;
  });
}

/** Resample the capture to an exact pixel size. */
export async function applyResizeToImage(
  image: HTMLImageElement,
  width: number,
  height: number,
): Promise<HTMLImageElement> {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not resize image');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, w, h);
  return loadImage(canvas.toDataURL('image/png'));
}
