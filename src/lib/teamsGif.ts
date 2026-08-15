import { GIFEncoder, quantize, applyPalette } from 'gifenc';

/** Sidecar next to the full-quality capture, used only for chat paste. */
export function teamsGifPathFor(gifPath: string) {
  return gifPath.replace(/\.gif$/i, '.teams.gif');
}

export const TEAMS_GIF_MAX_WIDTH = 480;
export const TEAMS_GIF_FPS = 10;
export const TEAMS_GIF_MAX_SECONDS = 12;
export const TEAMS_GIF_COLORS = 96;
/** Soft target — Teams truncates / freezes oversized chat GIFs. */
export const TEAMS_GIF_MAX_BYTES = 2.5 * 1024 * 1024;

type RgbaFrame = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  delayMs: number;
};

function scaleFrame(frame: RgbaFrame, maxWidth: number): RgbaFrame {
  let w = frame.width;
  let h = frame.height;
  if (w > maxWidth) {
    const scale = maxWidth / w;
    w = maxWidth;
    h = Math.max(1, Math.round(frame.height * scale));
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const src = document.createElement('canvas');
  src.width = frame.width;
  src.height = frame.height;
  const sctx = src.getContext('2d', { willReadFrequently: true })!;
  sctx.putImageData(
    new ImageData(frame.data, frame.width, frame.height),
    0,
    0,
  );
  ctx.drawImage(src, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  return { data, width: w, height: h, delayMs: frame.delayMs };
}

function subsampleForTeams(frames: RgbaFrame[]): RgbaFrame[] {
  if (!frames.length) return [];
  const outDelay = Math.round(1000 / TEAMS_GIF_FPS);
  const maxFrames = Math.max(1, Math.floor(TEAMS_GIF_MAX_SECONDS * TEAMS_GIF_FPS));

  // Prefer even time sampling from the source timeline.
  const timeline: { frame: RgbaFrame; t: number }[] = [];
  let t = 0;
  for (const frame of frames) {
    timeline.push({ frame, t });
    t += Math.max(20, frame.delayMs);
  }
  const total = t;
  const duration = Math.min(total, TEAMS_GIF_MAX_SECONDS * 1000);
  const out: RgbaFrame[] = [];
  for (let i = 0; i < maxFrames; i++) {
    const at = (i * duration) / Math.max(1, maxFrames);
    if (at >= duration && out.length > 0) break;
    let best = timeline[0];
    for (const entry of timeline) {
      if (entry.t <= at) best = entry;
      else break;
    }
    out.push({ ...best.frame, delayMs: outDelay });
  }
  return out.length ? out : [{ ...frames[0], delayMs: outDelay }];
}

function buildSharedPalette(frames: RgbaFrame[], maxColors: number) {
  const sampleEvery = Math.max(1, Math.floor(frames.length / 12));
  const chunks: Uint8ClampedArray[] = [];
  let total = 0;
  for (let i = 0; i < frames.length; i += sampleEvery) {
    chunks.push(frames[i].data);
    total += frames[i].data.length;
  }
  const merged = new Uint8ClampedArray(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return quantize(merged, maxColors);
}

function encodeWithPalette(
  frames: RgbaFrame[],
  maxColors: number,
): Uint8Array {
  if (!frames.length) throw new Error('No frames for Teams GIF');
  const { width, height } = frames[0];
  const palette = buildSharedPalette(frames, maxColors);
  const gif = GIFEncoder();
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const index = applyPalette(frame.data, palette);
    gif.writeFrame(index, width, height, {
      palette: i === 0 ? palette : undefined,
      delay: Math.max(40, Math.round(frame.delayMs)),
      repeat: i === 0 ? 0 : undefined,
    });
  }
  gif.finish();
  return gif.bytes();
}

/**
 * Encode a chat-friendly GIF: smaller, shared palette, looping (no watermark).
 * Shrinks further if the first pass exceeds TEAMS_GIF_MAX_BYTES.
 */
export function encodeTeamsGifFromFrames(
  sourceFrames: Array<{
    data: Uint8ClampedArray;
    width: number;
    height: number;
    delayMs: number;
  }>,
): Uint8Array {
  const sampled = subsampleForTeams(sourceFrames);
  const attempts: Array<{ maxWidth: number; colors: number }> = [
    { maxWidth: TEAMS_GIF_MAX_WIDTH, colors: TEAMS_GIF_COLORS },
    { maxWidth: 400, colors: 64 },
    { maxWidth: 320, colors: 48 },
  ];

  let best: Uint8Array | null = null;
  for (const attempt of attempts) {
    const prepared = sampled.map((f) => scaleFrame(f, attempt.maxWidth));
    const bytes = encodeWithPalette(prepared, attempt.colors);
    best = bytes;
    if (bytes.byteLength <= TEAMS_GIF_MAX_BYTES) return bytes;
  }
  return best!;
}

async function decodeGifViaImageDecoder(fileUrl: string): Promise<RgbaFrame[]> {
  const res = await fetch(fileUrl);
  if (!res.ok) throw new Error('Could not read GIF for Teams optimize');
  const data = await res.arrayBuffer();

  if (typeof ImageDecoder === 'undefined') {
    throw new Error('ImageDecoder unavailable — update Electron/Chromium');
  }

  const decoder = new ImageDecoder({ data, type: 'image/gif' });
  await decoder.tracks.ready;
  const track = decoder.tracks.selectedTrack;
  if (!track) throw new Error('GIF has no video track');
  const frameCount = track.frameCount || 1;

  const frames: RgbaFrame[] = [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  for (let i = 0; i < frameCount; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    canvas.width = image.displayWidth;
    canvas.height = image.displayHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    const { data: rgba } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // ImageDecoder duration is microseconds
    const delayMs = Math.max(20, Math.round((image.duration || 70_000) / 1000));
    image.close();
    frames.push({
      data: rgba,
      width: canvas.width,
      height: canvas.height,
      delayMs,
    });
  }
  decoder.close();
  return frames;
}

/** Build Teams-optimized bytes from an on-disk / file:// GIF. */
export async function buildTeamsGifFromFileUrl(fileUrl: string): Promise<Uint8Array> {
  const frames = await decodeGifViaImageDecoder(fileUrl);
  return encodeTeamsGifFromFrames(frames);
}
