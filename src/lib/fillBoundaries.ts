import type { Annotation } from '../types';
import {
  isClosedLineAnno,
  lineAnnoPoints,
  rectCornerRadius,
} from '../types';

/**
 * Rasterize closed vector geometry into a 1-bit boundary mask (1 = wall).
 * Used so the paint-bucket flood stops at rect / ellipse / closed polyline strokes.
 */
export function buildFillBoundaryMask(
  width: number,
  height: number,
  annotations: Annotation[],
): Uint8Array {
  const mask = new Uint8Array(Math.max(0, width * height));
  if (width < 1 || height < 1) return mask;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = '#000000';
  ctx.fillStyle = '#000000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Match drawn stroke width exactly — fill stops at the stroke, not before it
  const wallWidth = (strokeWidth: number) => Math.max(1, strokeWidth);

  for (const a of annotations) {
    if (a.type === 'rect') {
      const lw = wallWidth(a.strokeWidth);
      ctx.lineWidth = lw;
      const w = a.width;
      const h = a.height;
      const r = rectCornerRadius(a.corner, w, h, a.cornerRadius);
      const rot = ((a.rotation ?? 0) * Math.PI) / 180;
      ctx.save();
      ctx.translate(a.x + w / 2, a.y + h / 2);
      if (rot) ctx.rotate(rot);
      ctx.translate(-w / 2, -h / 2);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(0, 0, w, h, r);
      } else {
        pathRoundedRect(ctx, 0, 0, w, h, r);
      }
      ctx.stroke();
      ctx.restore();
    } else if (a.type === 'ellipse') {
      ctx.lineWidth = wallWidth(a.strokeWidth);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      const rx = Math.abs(a.width / 2);
      const ry = Math.abs(a.height / 2);
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (a.type === 'line' && isClosedLineAnno(a)) {
      const pts = lineAnnoPoints(a);
      if (pts.length < 6) continue;
      ctx.lineWidth = wallWidth(a.strokeWidth);
      ctx.beginPath();
      ctx.moveTo(pts[0]!, pts[1]!);
      for (let i = 2; i < pts.length; i += 2) {
        ctx.lineTo(pts[i]!, pts[i + 1]!);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  const data = ctx.getImageData(0, 0, width, height).data;
  // Any inked pixel is a hard wall — fill must not cross the stroke
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (data[p + 3]! > 0) mask[i] = 1;
  }
  return mask;
}

/**
 * Topmost closed rect / ellipse / polyline that contains (x, y).
 * Pouring here should set the shape’s vector fill so it moves with geometry.
 */
export function findFillableShapeAt(
  annotations: Annotation[],
  x: number,
  y: number,
): Annotation | null {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const a = annotations[i]!;
    if (closedShapeContains(a, x, y)) return a;
  }
  return null;
}

function closedShapeContains(a: Annotation, x: number, y: number): boolean {
  if (a.type === 'rect') {
    const w = a.width;
    const h = a.height;
    if (Math.abs(w) < 1e-6 || Math.abs(h) < 1e-6) return false;
    const rot = ((a.rotation ?? 0) * Math.PI) / 180;
    const cx = a.x + w / 2;
    const cy = a.y + h / 2;
    const dx = x - cx;
    const dy = y - cy;
    const cos = Math.cos(-rot);
    const sin = Math.sin(-rot);
    const lx = dx * cos - dy * sin + w / 2;
    const ly = dx * sin + dy * cos + h / 2;
    const r = rectCornerRadius(a.corner, w, h, a.cornerRadius);
    if (r <= 0) {
      return lx >= 0 && ly >= 0 && lx <= w && ly <= h;
    }
    // Rounded rect: corner discs + inner box
    if (lx < 0 || ly < 0 || lx > w || ly > h) return false;
    const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    if (lx >= rr && lx <= w - rr) return true;
    if (ly >= rr && ly <= h - rr) return true;
    const cx0 = lx < rr ? rr : w - rr;
    const cy0 = ly < rr ? rr : h - rr;
    const ddx = lx - cx0;
    const ddy = ly - cy0;
    return ddx * ddx + ddy * ddy <= rr * rr;
  }
  if (a.type === 'ellipse') {
    const rx = Math.abs(a.width / 2) || 1;
    const ry = Math.abs(a.height / 2) || 1;
    const nx = (x - (a.x + a.width / 2)) / rx;
    const ny = (y - (a.y + a.height / 2)) / ry;
    return nx * nx + ny * ny <= 1;
  }
  if (a.type === 'line' && isClosedLineAnno(a)) {
    const pts = lineAnnoPoints(a);
    if (pts.length < 6) return false;
    return pointInPolygon(pts, x, y);
  }
  return false;
}

/** Ray-cast point-in-polygon on flat [x,y,…] ring. */
function pointInPolygon(pts: number[], x: number, y: number): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2]!;
    const yi = pts[i * 2 + 1]!;
    const xj = pts[j * 2]!;
    const yj = pts[j * 2 + 1]!;
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pathRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
