import type { Annotation } from '../types';
import { annotationBounds, computeContentLayout } from './bounds';
import {
  applyCropToImage,
  shiftAnnotationsForCrop,
  type CropRect,
} from './crop';
import { loadImage } from './stitch';

/** Pixels with alpha above this count as content when shrink-wrapping. */
const OPAQUE_ALPHA = 8;

/**
 * If annotations extend past the capture, expand the bitmap to the full
 * content layout (transparent outside the original) and shift annotations
 * so (0,0) is the top-left of that layout. No-op when already tight.
 */
export async function expandCaptureToContent(
  image: HTMLImageElement,
  annotations: Annotation[],
): Promise<{
  image: HTMLImageElement;
  annotations: Annotation[];
  /** Add to old image-space coords to get new bitmap coords */
  offsetX: number;
  offsetY: number;
  expanded: boolean;
}> {
  const layout = computeContentLayout(image.width, image.height, annotations);
  const { padL, padT, contentW, contentH } = layout;

  if (
    padL === 0 &&
    padT === 0 &&
    contentW === image.width &&
    contentH === image.height
  ) {
    return {
      image,
      annotations,
      offsetX: 0,
      offsetY: 0,
      expanded: false,
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(contentW));
  canvas.height = Math.max(1, Math.round(contentH));
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, padL, padT);

  const next = await loadImage(canvas.toDataURL('image/png'));
  // shiftAnnotationsForCrop: new = old - crop.x → use crop.x = -pad to add pad
  const shifted = shiftAnnotationsForCrop(annotations, {
    x: -padL,
    y: -padT,
    width: canvas.width,
    height: canvas.height,
  });

  return {
    image: next,
    annotations: shifted,
    offsetX: padL,
    offsetY: padT,
    expanded: true,
  };
}

/** Bounding box of non-transparent pixels, or null if fully clear. */
export function opaquePixelBounds(
  image: HTMLImageElement,
): CropRect | null {
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  if (w < 1 || h < 1) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, w, h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > OPAQUE_ALPHA) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

/**
 * Shrink the bitmap to opaque pixels ∪ annotation bounds.
 * Removes the empty transparent frame left after expand-while-editing.
 */
export async function trimCaptureToContent(
  image: HTMLImageElement,
  annotations: Annotation[],
): Promise<{
  image: HTMLImageElement;
  annotations: Annotation[];
  trimmed: boolean;
}> {
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  const pix = opaquePixelBounds(image);
  const ab = annotationBounds(annotations);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  if (pix) {
    minX = Math.min(minX, pix.x);
    minY = Math.min(minY, pix.y);
    maxX = Math.max(maxX, pix.x + pix.width);
    maxY = Math.max(maxY, pix.y + pix.height);
  }
  if (ab) {
    minX = Math.min(minX, ab.minX);
    minY = Math.min(minY, ab.minY);
    maxX = Math.max(maxX, ab.maxX);
    maxY = Math.max(maxY, ab.maxY);
  }

  // Fully empty — keep a 1×1 clear tile so the paste still exists
  if (!Number.isFinite(minX)) {
    if (w <= 1 && h <= 1) {
      return { image, annotations, trimmed: false };
    }
    const crop: CropRect = { x: 0, y: 0, width: 1, height: 1 };
    const nextImg = await applyCropToImage(image, crop);
    return {
      image: nextImg,
      annotations: shiftAnnotationsForCrop(annotations, crop),
      trimmed: true,
    };
  }

  const crop: CropRect = {
    x: Math.max(0, Math.floor(minX)),
    y: Math.max(0, Math.floor(minY)),
    width: Math.max(1, Math.min(w, Math.ceil(maxX)) - Math.max(0, Math.floor(minX))),
    height: Math.max(1, Math.min(h, Math.ceil(maxY)) - Math.max(0, Math.floor(minY))),
  };

  if (crop.x <= 0 && crop.y <= 0 && crop.width >= w && crop.height >= h) {
    return { image, annotations, trimmed: false };
  }

  const nextImg = await applyCropToImage(image, crop);
  return {
    image: nextImg,
    annotations: shiftAnnotationsForCrop(annotations, crop),
    trimmed: true,
  };
}
