import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { loadImage } from './stitch';
import { encodeTeamsGifFromFrames } from './teamsGif';

export const GIF_MAX_SECONDS = 30;
/** Target sample rate — live desktop stream can sustain this; still captures could not. */
export const GIF_FPS = 15;
export const GIF_MAX_WIDTH = 960;

export type GifCaptureOptions = {
  maxSeconds?: number;
  fps?: number;
  maxWidth?: number;
  shouldStop?: () => boolean;
  onProgress?: (info: {
    elapsedSec: number;
    maxSeconds: number;
    frameCount: number;
  }) => void;
  onEncoding?: () => void;
};

export type GifCaptureResult = {
  gifBytes: Uint8Array;
  /** Smaller looping GIF with play watermark — for Teams/chat paste */
  teamsGifBytes: Uint8Array;
  dataUrl: string;
  previewDataUrl: string;
  width: number;
  height: number;
  frameCount: number;
  durationSec: number;
};

type CapturedFrame = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** Display time for this frame in milliseconds (gifenc uses ms) */
  delayMs: number;
};

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

async function dataUrlToFrame(
  dataUrl: string,
  maxWidth: number,
): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const img = await loadImage(dataUrl);
  let w = img.width;
  let h = img.height;
  if (w > maxWidth) {
    const scale = maxWidth / w;
    w = maxWidth;
    h = Math.max(1, Math.round(img.height * scale));
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  return { data, width: w, height: h };
}

function scaleSize(srcW: number, srcH: number, maxWidth: number) {
  if (srcW <= maxWidth) return { width: srcW, height: srcH };
  const scale = maxWidth / srcW;
  return {
    width: maxWidth,
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

export function encodeGifFromFrames(frames: CapturedFrame[]): Uint8Array {
  if (frames.length === 0) throw new Error('No frames to encode');
  const { width, height } = frames[0];
  const gif = GIFEncoder();
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const palette = quantize(frame.data, 256);
    const index = applyPalette(frame.data, palette);
    gif.writeFrame(index, width, height, {
      palette,
      // gifenc expects milliseconds; it divides by 10 for GIF centiseconds
      delay: Math.max(20, Math.round(frame.delayMs)),
      repeat: i === 0 ? 0 : undefined,
    });
  }
  gif.finish();
  return gif.bytes();
}

export function gifBytesToDataUrl(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return `data:image/gif;base64,${btoa(binary)}`;
}

async function openDesktopStream(sourceId: string): Promise<MediaStream> {
  // Electron desktop capture constraints (Chromium)
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
      },
    },
  } as unknown as MediaStreamConstraints;
  return navigator.mediaDevices.getUserMedia(constraints);
}

function waitForVideo(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error('Desktop stream timed out')), 8000);
    const done = () => {
      window.clearTimeout(t);
      video.removeEventListener('loadeddata', done);
      resolve();
    };
    video.addEventListener('loadeddata', done);
  });
}

/**
 * Fast path: sample a live desktop MediaStream (smooth ~20fps).
 */
async function captureViaStream(
  rect: { x: number; y: number; width: number; height: number },
  options?: GifCaptureOptions,
): Promise<GifCaptureResult> {
  const maxSeconds = options?.maxSeconds ?? GIF_MAX_SECONDS;
  const fps = options?.fps ?? GIF_FPS;
  const maxWidth = options?.maxWidth ?? GIF_MAX_WIDTH;
  const intervalMs = Math.round(1000 / fps);

  const prep = await window.ancaGrab.prepareGifStream(rect);
  const stream = await openDesktopStream(prep.sourceId);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  await waitForVideo(video);

  const scaleX = video.videoWidth / Math.max(1, prep.displayBounds.width);
  const scaleY = video.videoHeight / Math.max(1, prep.displayBounds.height);
  const sx = (rect.x - prep.displayBounds.x) * scaleX;
  const sy = (rect.y - prep.displayBounds.y) * scaleY;
  const sw = Math.max(1, rect.width * scaleX);
  const sh = Math.max(1, rect.height * scaleY);
  const out = scaleSize(Math.round(sw), Math.round(sh), maxWidth);

  const canvas = document.createElement('canvas');
  canvas.width = out.width;
  canvas.height = out.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const frames: CapturedFrame[] = [];
  const started = performance.now();
  let previewDataUrl = '';
  let nextDue = started;

  try {
    while (true) {
      if (options?.shouldStop?.()) break;
      const now = performance.now();
      if ((now - started) / 1000 >= maxSeconds) break;

      // Pace to target fps
      if (now < nextDue) {
        await sleep(Math.min(8, nextDue - now));
        continue;
      }
      nextDue = now + intervalMs;

      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, out.width, out.height);
      const { data } = ctx.getImageData(0, 0, out.width, out.height);
      frames.push({
        data,
        width: out.width,
        height: out.height,
        delayMs: intervalMs,
      });

      if (!previewDataUrl) {
        previewDataUrl = canvas.toDataURL('image/png');
      }

      options?.onProgress?.({
        elapsedSec: Math.min(maxSeconds, (performance.now() - started) / 1000),
        maxSeconds,
        frameCount: frames.length,
      });
    }
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }

  if (frames.length === 0) throw new Error('GIF capture produced no frames');

  options?.onEncoding?.();
  await sleep(16);
  const gifBytes = encodeGifFromFrames(frames);
  const teamsGifBytes = encodeTeamsGifFromFrames(frames);
  return {
    gifBytes,
    teamsGifBytes,
    dataUrl: gifBytesToDataUrl(gifBytes),
    previewDataUrl: previewDataUrl || gifBytesToDataUrl(gifBytes),
    width: out.width,
    height: out.height,
    frameCount: frames.length,
    durationSec: frames.length / fps,
  };
}

/** Fallback: slower per-shot capture if the desktop stream is unavailable. */
async function captureViaShots(
  rect: { x: number; y: number; width: number; height: number },
  options?: GifCaptureOptions,
): Promise<GifCaptureResult> {
  const maxSeconds = options?.maxSeconds ?? GIF_MAX_SECONDS;
  const fps = Math.min(options?.fps ?? GIF_FPS, 12);
  const maxWidth = options?.maxWidth ?? GIF_MAX_WIDTH;
  const intervalMs = Math.round(1000 / fps);

  const frames: CapturedFrame[] = [];
  const started = performance.now();
  let previewDataUrl = '';
  let lastFrameAt = started;

  while (true) {
    if (options?.shouldStop?.()) break;
    if ((performance.now() - started) / 1000 >= maxSeconds) break;

    const frameStarted = performance.now();
    const shot = await window.ancaGrab.captureRegion(rect);
    if (!shot?.dataUrl) throw new Error('GIF capture failed to grab a frame');
    if (!previewDataUrl) previewDataUrl = shot.dataUrl;

    const pixels = await dataUrlToFrame(shot.dataUrl, maxWidth);
    const capturedAt = performance.now();
    if (frames.length > 0) {
      frames[frames.length - 1].delayMs = Math.max(
        20,
        Math.round(capturedAt - lastFrameAt),
      );
    }
    lastFrameAt = capturedAt;
    frames.push({ ...pixels, delayMs: intervalMs });

    options?.onProgress?.({
      elapsedSec: Math.min(maxSeconds, (performance.now() - started) / 1000),
      maxSeconds,
      frameCount: frames.length,
    });

    if (options?.shouldStop?.()) break;
    if ((performance.now() - started) / 1000 >= maxSeconds) break;

    const wait = Math.max(0, intervalMs - (performance.now() - frameStarted));
    if (wait > 0) await sleep(wait);
  }

  if (frames.length === 0) throw new Error('GIF capture produced no frames');
  if (frames.length >= 2) {
    const sum = frames.slice(0, -1).reduce((a, f) => a + f.delayMs, 0);
    frames[frames.length - 1].delayMs = Math.max(
      20,
      Math.round(sum / (frames.length - 1)),
    );
  }

  options?.onEncoding?.();
  await sleep(16);
  const gifBytes = encodeGifFromFrames(frames);
  const teamsGifBytes = encodeTeamsGifFromFrames(frames);
  return {
    gifBytes,
    teamsGifBytes,
    dataUrl: gifBytesToDataUrl(gifBytes),
    previewDataUrl: previewDataUrl || gifBytesToDataUrl(gifBytes),
    width: frames[0].width,
    height: frames[0].height,
    frameCount: frames.length,
    durationSec: frames.reduce((a, f) => a + f.delayMs, 0) / 1000,
  };
}

/**
 * Record a screen region as an animated GIF (prefers live desktop stream @ ~20fps).
 */
export async function captureRegionGif(
  rect: { x: number; y: number; width: number; height: number },
  options?: GifCaptureOptions,
): Promise<GifCaptureResult> {
  if (!window.ancaGrab) throw new Error('GIF capture requires the YOINK app window');

  await window.ancaGrab.hideForCapture();
  await sleep(80);

  try {
    if (typeof window.ancaGrab.prepareGifStream === 'function') {
      return await captureViaStream(rect, options);
    }
  } catch (err) {
    console.warn('Stream GIF capture failed, falling back to still shots:', err);
  }
  return captureViaShots(rect, options);
}
