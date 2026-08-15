import type { Annotation } from '../types';

/** Translate any annotation by (dx, dy) in image space. */
export function translateAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return a;
  if (a.type === 'draw') {
    return {
      ...a,
      points: a.points.map((v, i) => (i % 2 === 0 ? v + dx : v + dy)),
    };
  }
  if (a.type === 'line') {
    return {
      ...a,
      x1: a.x1 + dx,
      y1: a.y1 + dy,
      x2: a.x2 + dx,
      y2: a.y2 + dy,
      points: a.points?.map((v, i) => (i % 2 === 0 ? v + dx : v + dy)),
    };
  }
  if (a.type === 'dimension') {
    return {
      ...a,
      x1: a.x1 + dx,
      y1: a.y1 + dy,
      x2: a.x2 + dx,
      y2: a.y2 + dy,
    };
  }
  if (a.type === 'arrow') {
    return {
      ...a,
      x1: a.x1 + dx,
      y1: a.y1 + dy,
      x2: a.x2 + dx,
      y2: a.y2 + dy,
      c1x: a.c1x + dx,
      c1y: a.c1y + dy,
      c2x: a.c2x + dx,
      c2y: a.c2y + dy,
    };
  }
  if (a.type === 'leader') {
    return {
      ...a,
      ax: a.ax + dx,
      ay: a.ay + dy,
      x: a.x + dx,
      y: a.y + dy,
    };
  }
  // rect, ellipse, text, note, image
  return { ...a, x: a.x + dx, y: a.y + dy };
}

export function translateAnnotations(
  annotations: Annotation[],
  ids: string[],
  dx: number,
  dy: number,
): Annotation[] {
  if (ids.length === 0) return annotations;
  const set = new Set(ids);
  return annotations.map((a) => (set.has(a.id) ? translateAnnotation(a, dx, dy) : a));
}

/** Move listed ids to the end of the array (top / front). Keeps relative order. */
export function bringIdsToFront(
  annotations: Annotation[],
  ids: string[],
): Annotation[] {
  const set = new Set(ids);
  const moving = annotations.filter((a) => set.has(a.id));
  const rest = annotations.filter((a) => !set.has(a.id));
  if (moving.length === 0) return annotations;
  return [...rest, ...moving];
}

/** Move listed ids to the start of the array (bottom / back). Keeps relative order. */
export function sendIdsToBack(
  annotations: Annotation[],
  ids: string[],
): Annotation[] {
  const set = new Set(ids);
  const moving = annotations.filter((a) => set.has(a.id));
  const rest = annotations.filter((a) => !set.has(a.id));
  if (moving.length === 0) return annotations;
  return [...moving, ...rest];
}

export function idsInSameGroup(
  annotations: Annotation[],
  id: string,
): string[] {
  const a = annotations.find((x) => x.id === id);
  if (!a?.groupId) return [id];
  return annotations.filter((x) => x.groupId === a.groupId).map((x) => x.id);
}

/** Axis-aligned highlight box for multi-select (ignores rotation). */
export function selectionHighlightBox(
  a: Annotation,
): { x: number; y: number; width: number; height: number } | null {
  if (a.type === 'draw') {
    if (a.points.length < 2) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < a.points.length; i += 2) {
      minX = Math.min(minX, a.points[i]);
      maxX = Math.max(maxX, a.points[i]);
      minY = Math.min(minY, a.points[i + 1]);
      maxY = Math.max(maxY, a.points[i + 1]);
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }
  if (a.type === 'line') {
    const pts = a.points && a.points.length >= 4 ? a.points : [a.x1, a.y1, a.x2, a.y2];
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
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }
  if (a.type === 'dimension') {
    const minX = Math.min(a.x1, a.x2);
    const minY = Math.min(a.y1, a.y2);
    return {
      x: minX,
      y: minY,
      width: Math.max(1, Math.abs(a.x2 - a.x1)),
      height: Math.max(1, Math.abs(a.y2 - a.y1)),
    };
  }
  if (a.type === 'arrow') {
    const xs = [a.x1, a.x2, a.c1x, a.c2x];
    const ys = [a.y1, a.y2, a.c1y, a.c2y];
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return {
      x: minX,
      y: minY,
      width: Math.max(1, Math.max(...xs) - minX),
      height: Math.max(1, Math.max(...ys) - minY),
    };
  }
  if (a.type === 'leader') {
    const minX = Math.min(a.ax, a.x);
    const minY = Math.min(a.ay, a.y);
    const maxX = Math.max(a.ax, a.x + a.width);
    const maxY = Math.max(a.ay, a.y + a.height);
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }
  return {
    x: a.x,
    y: a.y,
    width: Math.max(1, a.width),
    height: Math.max(1, a.height),
  };
}

/** Union bounds of selected annotations (for paste placement). */
export function annotationsUnionBox(
  annotations: Annotation[],
): { x: number; y: number; width: number; height: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const a of annotations) {
    const b = selectionHighlightBox(a);
    if (!b) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function remapAnnotationIds(
  a: Annotation,
  idMap: Map<string, string>,
  groupMap: Map<string, string>,
  newId: () => string,
): Annotation {
  const nextId = idMap.get(a.id) ?? newId();
  idMap.set(a.id, nextId);
  let groupId = a.groupId;
  if (groupId) {
    if (!groupMap.has(groupId)) groupMap.set(groupId, newId());
    groupId = groupMap.get(groupId);
  }
  if (a.type === 'image' && a.innerAnnotations?.length) {
    const inners = a.innerAnnotations.map((inner) =>
      remapAnnotationIds(inner, idMap, groupMap, newId),
    );
    return { ...a, id: nextId, groupId, innerAnnotations: inners };
  }
  return { ...a, id: nextId, groupId };
}

/**
 * Deep-clone annotations with fresh ids (and group ids), then translate.
 * Used for Ctrl+C / Ctrl+V of selected geometry.
 */
export function cloneAnnotationsForPaste(
  items: Annotation[],
  dx: number,
  dy: number,
  newId: () => string,
): Annotation[] {
  const idMap = new Map<string, string>();
  const groupMap = new Map<string, string>();
  return items.map((a) => {
    const cloned = remapAnnotationIds(
      structuredClone(a),
      idMap,
      groupMap,
      newId,
    );
    return translateAnnotation(cloned, dx, dy);
  });
}
