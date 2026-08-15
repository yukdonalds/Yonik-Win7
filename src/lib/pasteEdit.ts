import type { Annotation, ImageAnno } from '../types';

export type PasteEditHistoryEntry = {
  imageSrc: string;
  annotations: Annotation[];
  /** Full-fidelity bitmap for resize (optional for older stashed stacks). */
  resizeSourceSrc?: string;
};

/** Parent document stashed while a pasted image is the working canvas. */
export type PasteEditSession = {
  annoId: string;
  parentImageDataUrl: string;
  parentAnnotations: Annotation[];
  /** Frame of the paste on the parent canvas */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  groupId?: string;
  /** Undo stack from the parent document (restored on exit) */
  parentHistory: PasteEditHistoryEntry[];
};

export function imageElementToDataUrl(img: HTMLImageElement): string {
  if (img.src.startsWith('data:')) return img.src;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, img.naturalWidth || img.width);
  canvas.height = Math.max(1, img.naturalHeight || img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return img.src;
  ctx.drawImage(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export function sessionFromImageAnno(
  anno: ImageAnno,
  parentImage: HTMLImageElement,
  parentAnnotations: Annotation[],
  parentHistory: PasteEditHistoryEntry[],
): PasteEditSession {
  return {
    annoId: anno.id,
    parentImageDataUrl: imageElementToDataUrl(parentImage),
    parentAnnotations: structuredClone(parentAnnotations),
    x: anno.x,
    y: anno.y,
    width: anno.width,
    height: anno.height,
    rotation: anno.rotation ?? 0,
    groupId: anno.groupId,
    parentHistory: parentHistory.map((h) => ({
      imageSrc: h.imageSrc,
      annotations: structuredClone(h.annotations),
      resizeSourceSrc: h.resizeSourceSrc,
    })),
  };
}

/**
 * Restore the paste on the parent document.
 * `imageDataUrl` is the paste bitmap only (pixel edits); vector marks stay in
 * `innerAnnotations` so the paste can be opened again for editing.
 * Pass `frame` when crop/resize changed the paste pixel size.
 */
export function mergePasteIntoParent(
  session: PasteEditSession,
  imageDataUrl: string,
  innerAnnotations: Annotation[],
  frame?: { width: number; height: number },
): Annotation[] {
  const next: ImageAnno = {
    id: session.annoId,
    type: 'image',
    x: session.x,
    y: session.y,
    width: frame?.width ?? session.width,
    height: frame?.height ?? session.height,
    src: imageDataUrl,
    rotation: session.rotation,
    groupId: session.groupId,
    innerAnnotations: structuredClone(innerAnnotations),
  };
  const without = session.parentAnnotations.filter((a) => a.id !== session.annoId);
  // Keep original stacking order when possible
  const idx = session.parentAnnotations.findIndex((a) => a.id === session.annoId);
  if (idx < 0) return [...without, next];
  const out = [...without];
  out.splice(Math.min(idx, out.length), 0, next);
  return out;
}
