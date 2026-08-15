/** Load a data URL into an HTMLImageElement */
export function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

/** Stitch cross-monitor capture parts into one PNG */
export async function composeMultiCapture(parts: {
  width: number;
  height: number;
  parts: Array<{ dataUrl: string; x: number; y: number; destW: number; destH: number }>;
}): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, parts.width);
  canvas.height = Math.max(1, parts.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (const p of parts.parts) {
    const img = await loadImage(p.dataUrl);
    ctx.drawImage(img, p.x, p.y, p.destW, p.destH);
  }
  return canvas.toDataURL('image/png');
}

function getRowSignature(
  ctx: CanvasRenderingContext2D,
  y: number,
  width: number,
  step = 4,
): number[] {
  const data = ctx.getImageData(0, y, width, 1).data;
  const sig: number[] = [];
  for (let x = 0; x < width; x += step) {
    const i = x * 4;
    sig.push(data[i], data[i + 1], data[i + 2]);
  }
  return sig;
}

function rowDistance(a: number[], b: number[]): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum / Math.max(1, n);
}

function bandDistance(
  prevCtx: CanvasRenderingContext2D,
  nextCtx: CanvasRenderingContext2D,
  prevY: number,
  nextY: number,
  width: number,
  bandH: number,
): number {
  let score = 0;
  let n = 0;
  for (let row = 0; row < bandH; row += 2) {
    score += rowDistance(
      getRowSignature(prevCtx, prevY + row, width),
      getRowSignature(nextCtx, nextY + row, width),
    );
    n += 1;
  }
  return score / Math.max(1, n);
}

/**
 * How many pixels content advanced between frames (scroll down).
 * Matches a strip from the TOP of `next` against rows inside `prev`.
 * Result = y in prev where next's top aligns → place next frame at that offset.
 */
export function findVerticalOverlap(
  prev: HTMLImageElement,
  next: HTMLImageElement,
  searchMax?: number,
): number {
  const w = Math.min(prev.width, next.width);
  const h = Math.min(prev.height, next.height);
  if (w < 8 || h < 32) return Math.max(8, Math.floor(h * 0.4));

  const bandH = Math.min(48, Math.floor(h * 0.12));
  // Ignore sticky header / chrome — don't match next's top against prev's very top
  const minAdvance = Math.max(8, Math.floor(h * 0.06));
  const maxAdvance = Math.min(
    searchMax ?? Math.floor(h * 0.92),
    h - bandH - 2,
  );

  const c1 = document.createElement('canvas');
  c1.width = w;
  c1.height = h;
  const ctx1 = c1.getContext('2d', { willReadFrequently: true })!;
  ctx1.drawImage(prev, 0, 0);

  const c2 = document.createElement('canvas');
  c2.width = w;
  c2.height = h;
  const ctx2 = c2.getContext('2d', { willReadFrequently: true })!;
  ctx2.drawImage(next, 0, 0);

  // Match a band below chrome/sticky header: after scroll by `advance`,
  // next[y] ≈ prev[y + advance]
  const nextBandY = Math.max(4, Math.floor(h * 0.08));

  let bestOffset = Math.floor(h * 0.45);
  let bestScore = Infinity;

  for (let advance = minAdvance; advance <= maxAdvance; advance++) {
    const prevY = advance + nextBandY;
    if (prevY + bandH >= h) break;
    const score = bandDistance(ctx1, ctx2, prevY, nextBandY, w, bandH);
    if (score < bestScore) {
      bestScore = score;
      bestOffset = advance;
    }
  }

  // If nothing matched well (uniform UI), fall back to a solid chunk of the frame
  if (bestScore > 800) {
    return Math.max(minAdvance, Math.floor(h * 0.55));
  }

  return bestOffset;
}

export async function framesLookSame(
  aUrl: string,
  bUrl: string,
): Promise<boolean> {
  const a = await loadImage(aUrl);
  const b = await loadImage(bUrl);
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const c1 = document.createElement('canvas');
  c1.width = w;
  c1.height = h;
  const ctx1 = c1.getContext('2d', { willReadFrequently: true })!;
  ctx1.drawImage(a, 0, 0);
  const c2 = document.createElement('canvas');
  c2.width = w;
  c2.height = h;
  const ctx2 = c2.getContext('2d', { willReadFrequently: true })!;
  ctx2.drawImage(b, 0, 0);

  // Compare the middle band — sticky headers/footers often stay identical
  let diff = 0;
  const samples = 36;
  const y0 = Math.floor(h * 0.25);
  const y1 = Math.floor(h * 0.85);
  for (let i = 0; i < samples; i++) {
    const y = y0 + Math.floor((i / samples) * (y1 - y0));
    diff += rowDistance(getRowSignature(ctx1, y, w), getRowSignature(ctx2, y, w));
  }
  return diff / samples < 18;
}

export async function stitchVertical(
  frames: string[],
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (frames.length === 0) throw new Error('No frames to stitch');
  if (frames.length === 1) {
    const only = await loadImage(frames[0]);
    return { dataUrl: frames[0], width: only.width, height: only.height };
  }

  const images = await Promise.all(frames.map(loadImage));
  const width = images[0].width;
  const advances: number[] = [0];

  for (let i = 1; i < images.length; i++) {
    const advance = findVerticalOverlap(images[i - 1], images[i]);
    advances.push(advance);
  }

  // Cumulative Y where each frame is placed
  const offsets: number[] = [0];
  for (let i = 1; i < images.length; i++) {
    offsets.push(offsets[i - 1] + advances[i]);
  }

  const last = images.length - 1;
  let totalHeight = offsets[last] + images[last].height;

  // Browser canvas safety (~16k on many GPUs)
  const MAX_H = 16384;
  if (totalHeight > MAX_H) {
    totalHeight = MAX_H;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(1, totalHeight);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, totalHeight);

  // Draw first frame fully; later frames overwrite overlap and extend downward
  ctx.drawImage(images[0], 0, 0);
  for (let i = 1; i < images.length; i++) {
    const destY = offsets[i];
    if (destY >= totalHeight) break;
    const drawH = Math.min(images[i].height, totalHeight - destY);
    if (drawH > 0) {
      ctx.drawImage(
        images[i],
        0,
        0,
        width,
        drawH,
        0,
        destY,
        width,
        drawH,
      );
    }
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    width,
    height: totalHeight,
  };
}

export async function captureScrollingRegion(
  rect: { x: number; y: number; width: number; height: number },
  options?: {
    maxFrames?: number;
    scrollDelta?: number;
    settleMs?: number;
    onProgress?: (frame: number, max: number) => void;
  },
): Promise<{ dataUrl: string; width: number; height: number; frameCount: number }> {
  const maxFrames = options?.maxFrames ?? 20;
  const scrollDelta = options?.scrollDelta ?? -480;
  const settleMs = options?.settleMs ?? 420;
  const frames: string[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const focus = {
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + Math.min(rect.height * 0.45, rect.height - 8)),
  };

  await window.ancaGrab.hideForCapture();
  await sleep(80);
  if (typeof window.ancaGrab.clickScreen === 'function') {
    await window.ancaGrab.clickScreen(focus);
    await sleep(220);
  }

  for (let i = 0; i < maxFrames; i++) {
    options?.onProgress?.(i + 1, maxFrames);
    await window.ancaGrab.hideForCapture();
    await sleep(100);
    const shot = await window.ancaGrab.captureRegion(rect);
    if (!shot?.dataUrl) {
      throw new Error('Scroll capture failed to grab a frame');
    }

    if (frames.length > 0) {
      const same = await framesLookSame(frames[frames.length - 1], shot.dataUrl);
      if (same) break;
    }

    frames.push(shot.dataUrl);

    if (i < maxFrames - 1) {
      await window.ancaGrab.scrollWheel(scrollDelta, focus);
      await sleep(settleMs);
    }
  }

  if (frames.length === 0) throw new Error('Scrolling capture produced no frames');
  const stitched = await stitchVertical(frames);
  return { ...stitched, frameCount: frames.length };
}
