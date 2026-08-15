import { loadImage } from './stitch';

export type Rgba = { r: number; g: number; b: number; a: number };

/** Parse #rgb / #rrggbb / rgb() / rgba() / 'transparent'. */
export function parseCssColor(css: string): Rgba | null {
  const s = css.trim().toLowerCase();
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 255,
      };
    }
    if (h.length === 6) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 255,
      };
    }
    return null;
  }
  const m = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  );
  if (!m) return null;
  const a = m[4] != null ? Math.round(Number(m[4]) * 255) : 255;
  return {
    r: Math.round(Number(m[1])),
    g: Math.round(Number(m[2])),
    b: Math.round(Number(m[3])),
    a: Math.max(0, Math.min(255, a)),
  };
}

export function rgbaToCss(c: Rgba): string {
  if (c.a <= 0) return 'transparent';
  if (c.a >= 255) {
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
  }
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${(c.a / 255).toFixed(3)})`;
}

/** True when paint should erase (alpha 0) rather than cover. */
export function isClearPaintColor(css: string): boolean {
  const s = String(css || '')
    .trim()
    .toLowerCase();
  if (s === 'transparent' || s === 'clear') return true;
  const p = parseCssColor(css);
  return Boolean(p && p.a <= 0);
}

function colorDist2(
  r: number,
  g: number,
  b: number,
  a: number,
  tr: number,
  tg: number,
  tb: number,
  ta: number,
): number {
  const dr = r - tr;
  const dg = g - tg;
  const db = b - tb;
  const da = (a - ta) * 0.5;
  return dr * dr + dg * dg + db * db + da * da;
}

function readImageData(image: HTMLImageElement): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  data: ImageData;
} {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  // srgb + willReadFrequently — avoid colour-managed/averaged readbacks
  const ctx = canvas.getContext('2d', {
    willReadFrequently: true,
    colorSpace: 'srgb',
  })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0);
  return { canvas, ctx, data: ctx.getImageData(0, 0, canvas.width, canvas.height) };
}

/**
 * Sample exactly one image pixel (no neighbourhood average).
 * Coordinates are floored to the pixel under the cursor.
 */
export function sampleColorAt(
  image: HTMLImageElement,
  x: number,
  y: number,
): { css: string; rgba: Rgba } {
  const px = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
  const py = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
  const { ctx } = readImageData(image);
  // 1×1 read — never a region / average
  const bit = ctx.getImageData(px, py, 1, 1).data;
  const rgba: Rgba = {
    r: bit[0]!,
    g: bit[1]!,
    b: bit[2]!,
    a: bit[3]!,
  };
  return { css: rgbaToCss(rgba), rgba };
}

/**
 * Flood-fill connected pixels around (x,y) whose colour matches the seed
 * within `bleed` (0–100 UI). Stops at colour boundaries so paint does not
 * bleed across dissimilar regions.
 *
 * Optional `boundary` mask (1 = wall) blocks travel — used for closed
 * vector geometry (rect / ellipse / closed polyline) that isn’t baked into
 * the bitmap.
 *
 * bleed 0  → exact match only
 * bleed 100 → very loose (~whole soft gradients / compression noise)
 */
export async function floodFillAt(
  image: HTMLImageElement,
  x: number,
  y: number,
  fillCss: string,
  bleed = 28,
  boundary?: Uint8Array | null,
): Promise<{ image: HTMLImageElement; filled: number; sample: string }> {
  const fill = parseCssColor(fillCss);
  if (!fill) {
    throw new Error(`Invalid fill colour: ${fillCss}`);
  }

  const px = Math.max(0, Math.min(image.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(image.height - 1, Math.round(y)));
  const { canvas, ctx, data: imgData } = readImageData(image);
  const d = imgData.data;
  const w = canvas.width;
  const h = canvas.height;
  const wall =
    boundary && boundary.length === w * h
      ? boundary
      : null;

  const i0 = (py * w + px) * 4;
  const seedIdx = py * w + px;
  // Click on a vector boundary — nothing to pour
  if (wall && wall[seedIdx]) {
    const sample = rgbaToCss({
      r: d[i0]!,
      g: d[i0 + 1]!,
      b: d[i0 + 2]!,
      a: d[i0 + 3]!,
    });
    return { image, filled: 0, sample };
  }

  const tr = d[i0]!;
  const tg = d[i0 + 1]!;
  const tb = d[i0 + 2]!;
  const ta = d[i0 + 3]!;
  const sample = rgbaToCss({ r: tr, g: tg, b: tb, a: ta });

  // Already the fill colour — nothing to do
  if (colorDist2(tr, tg, tb, ta, fill.r, fill.g, fill.b, fill.a) <= 1) {
    return { image, filled: 0, sample };
  }

  // Map 0–100 bleed → Euclidean RGB(+A) threshold (max channel distance ≈ 441)
  const t = Math.max(0, Math.min(100, bleed)) / 100;
  const threshold = t * t * 40 + t * 200; // ease-in: fine control at low end
  const tol2 = threshold * threshold;
  const matches = (i: number) =>
    colorDist2(d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!, tr, tg, tb, ta) <=
    tol2;
  const blocked = (idx: number) => Boolean(wall && wall[idx]);

  if (!matches(i0)) {
    return { image, filled: 0, sample };
  }

  const visited = new Uint8Array(w * h);
  const stack: number[] = [px, py];
  visited[seedIdx] = 1;
  let filled = 0;
  const painted = wall ? new Uint8Array(w * h) : null;

  while (stack.length) {
    const cy = stack.pop()!;
    const cx = stack.pop()!;
    const idx = cy * w + cx;
    if (blocked(idx)) continue;
    const i = idx * 4;
    if (!matches(i)) continue;

    d[i] = fill.r;
    d[i + 1] = fill.g;
    d[i + 2] = fill.b;
    d[i + 3] = fill.a;
    filled++;
    if (painted) painted[idx] = 1;

    if (cx > 0 && !visited[idx - 1] && !blocked(idx - 1)) {
      visited[idx - 1] = 1;
      stack.push(cx - 1, cy);
    }
    if (cx + 1 < w && !visited[idx + 1] && !blocked(idx + 1)) {
      visited[idx + 1] = 1;
      stack.push(cx + 1, cy);
    }
    if (cy > 0 && !visited[idx - w] && !blocked(idx - w)) {
      visited[idx - w] = 1;
      stack.push(cx, cy - 1);
    }
    if (cy + 1 < h && !visited[idx + w] && !blocked(idx + w)) {
      visited[idx + w] = 1;
      stack.push(cx, cy + 1);
    }
  }

  if (filled === 0) {
    return { image, filled: 0, sample };
  }

  // One-pixel tuck into the stroke wall only (not past it). Closes the AA
  // halo; stroke is drawn on top of the fill layer so ink stays clean.
  if (wall && painted) {
    const grow: number[] = [];
    for (let idx = 0; idx < painted.length; idx++) {
      if (!painted[idx]) continue;
      const x = idx % w;
      const y = (idx / w) | 0;
      if (x > 0 && wall[idx - 1] && !painted[idx - 1]) grow.push(idx - 1);
      if (x + 1 < w && wall[idx + 1] && !painted[idx + 1]) grow.push(idx + 1);
      if (y > 0 && wall[idx - w] && !painted[idx - w]) grow.push(idx - w);
      if (y + 1 < h && wall[idx + w] && !painted[idx + w]) grow.push(idx + w);
    }
    for (const n of grow) {
      if (painted[n]) continue;
      const i = n * 4;
      d[i] = fill.r;
      d[i + 1] = fill.g;
      d[i + 2] = fill.b;
      d[i + 3] = fill.a;
      painted[n] = 1;
      filled++;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const next = await loadImage(canvas.toDataURL('image/png'));
  return { image: next, filled, sample };
}
