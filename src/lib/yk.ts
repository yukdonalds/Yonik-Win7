import type { Annotation } from '../types';

export const YK_VERSION = 1 as const;

/**
 * In-memory / IPC document shape.
 * On disk this is a `.yk` file: valid PNG preview bytes plus a private `ykJS`
 * chunk holding editable `image` + `annotations`. Explorer thumbs use the
 * YOINK IThumbnailProvider.
 */
export type YkDocument = {
  version: typeof YK_VERSION;
  type: 'yoink';
  createdAt: string;
  updatedAt: string;
  /** Base capture image (annotations not baked in) */
  image: string;
  annotations: Annotation[];
  /** Flattened preview with annotations — used as the on-disk PNG thumbnail */
  preview?: string;
};

export function buildYkDocument(
  imageDataUrl: string,
  annotations: Annotation[],
  previous?: YkDocument | null,
): YkDocument {
  const now = new Date().toISOString();
  return {
    version: YK_VERSION,
    type: 'yoink',
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    image: imageDataUrl,
    annotations: structuredClone(annotations),
  };
}

export function parseYkDocument(raw: string): YkDocument {
  const data = JSON.parse(raw) as Partial<YkDocument>;
  if (data?.type !== 'yoink' || typeof data.image !== 'string') {
    throw new Error('Not a valid YOINK (.yk) file');
  }
  if (!Array.isArray(data.annotations)) {
    throw new Error('YOINK file is missing annotations');
  }
  return {
    version: YK_VERSION,
    type: 'yoink',
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
    image: data.image,
    annotations: data.annotations as Annotation[],
  };
}

export function serializeYkDocument(doc: YkDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
