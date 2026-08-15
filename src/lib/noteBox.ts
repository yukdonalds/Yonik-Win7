/** Inner inset for note / leader text boxes (canvas + editor). */
export const NOTE_PAD = 6;
export const NOTE_LINE = 1.15;
export const NOTE_MIN_W = 36;
export const NOTE_MAX_W = 420;

/** Match AnnotationCanvas: pad inside the stroke edge. */
export function noteTextInset(strokeWidth: number): number {
  return NOTE_PAD + Math.max(1, strokeWidth * 0.7) / 2;
}

/**
 * Where the leader line meets the note frame: intersection of the
 * center→anchor ray with the rectangle perimeter (walks edges as the
 * box moves around the tip).
 */
export function leaderAttachPoint(
  ax: number,
  ay: number,
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = ax - cx;
  const dy = ay - cy;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    return { x, y: cy };
  }
  const hw = w / 2;
  const hh = h / 2;
  const tx = Math.abs(dx) > 1e-9 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-9 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t };
}

let measureCtx: CanvasRenderingContext2D | null = null;

function getMeasureCtx() {
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  return measureCtx;
}

function noteContent(text: string, emptyFallback: string) {
  return text.trim().length === 0 ? emptyFallback : text;
}

function longestLineWidth(content: string, fontSize: number): number {
  const ctx = getMeasureCtx();
  const font = `${fontSize}px "Segoe UI", sans-serif`;
  const lines = content.split(/\n/);
  let longest = 0;
  if (ctx) {
    ctx.font = font;
    for (const line of lines) {
      longest = Math.max(longest, ctx.measureText(line || ' ').width);
    }
  } else {
    longest = content.length * fontSize * 0.55;
  }
  return longest;
}

function countWrappedLines(content: string, fontSize: number, innerW: number): number {
  const ctx = getMeasureCtx();
  const lines = content.split(/\n/);
  let lineCount = 0;
  if (ctx) {
    ctx.font = `${fontSize}px "Segoe UI", sans-serif`;
    for (const line of lines) {
      if (!line) {
        lineCount += 1;
        continue;
      }
      const words = line.split(/\s+/);
      let row = '';
      for (const word of words) {
        const trial = row ? `${row} ${word}` : word;
        if (ctx.measureText(trial).width > innerW && row) {
          lineCount += 1;
          row = word;
        } else {
          row = trial;
        }
      }
      if (row) lineCount += 1;
    }
  } else {
    lineCount = Math.max(1, lines.length);
  }
  return Math.max(1, lineCount);
}

function heightFromLineCount(
  fontSize: number,
  lineCount: number,
  inset: number,
): number {
  // Extra px so Konva line-box / baseline doesn't clip the last line
  const fudge = Math.max(2, Math.ceil(fontSize * 0.15));
  return Math.max(
    Math.ceil(fontSize * NOTE_LINE + inset * 2 + fudge),
    Math.ceil(lineCount * fontSize * NOTE_LINE + inset * 2 + fudge),
  );
}

/** Height needed to show all text when wrapped to the given outer width. */
export function measureNoteHeightForWidth(
  text: string,
  fontSize: number,
  width: number,
  emptyFallback = 'Note',
  strokeWidth = 5,
): number {
  const content = noteContent(text, emptyFallback);
  const inset = noteTextInset(strokeWidth);
  const innerW = Math.max(fontSize * 1.2, width - inset * 2);
  return heightFromLineCount(
    fontSize,
    countWrappedLines(content, fontSize, innerW),
    inset,
  );
}

/**
 * Fit note/leader frame so the full message is always visible.
 * Width-dominant resize → height follows wrap; height-dominant → width expands/shrinks.
 */
export function fitNoteBoxToSize(
  text: string,
  fontSize: number,
  desiredWidth: number,
  desiredHeight: number,
  prevWidth: number,
  prevHeight: number,
  emptyFallback = 'Note',
  strokeWidth = 5,
): { width: number; height: number } {
  const snug = measureNoteBox(
    text,
    fontSize,
    NOTE_MAX_W,
    emptyFallback,
    strokeWidth,
  );
  const dw = Math.abs(desiredWidth - prevWidth);
  const dh = Math.abs(desiredHeight - prevHeight);

  if (dw >= dh) {
    const width = Math.min(
      NOTE_MAX_W,
      Math.max(NOTE_MIN_W, Math.round(desiredWidth)),
    );
    return {
      width,
      height: measureNoteHeightForWidth(
        text,
        fontSize,
        width,
        emptyFallback,
        strokeWidth,
      ),
    };
  }

  const maxH = measureNoteHeightForWidth(
    text,
    fontSize,
    NOTE_MIN_W,
    emptyFallback,
    strokeWidth,
  );
  const targetH = Math.min(
    maxH,
    Math.max(snug.height, Math.round(desiredHeight)),
  );

  let lo = NOTE_MIN_W;
  let hi = NOTE_MAX_W;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (
      measureNoteHeightForWidth(
        text,
        fontSize,
        mid,
        emptyFallback,
        strokeWidth,
      ) <= targetH
    ) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const width = lo;
  return {
    width,
    height: measureNoteHeightForWidth(
      text,
      fontSize,
      width,
      emptyFallback,
      strokeWidth,
    ),
  };
}

/** Size the frame snugly around wrapped text (includes stroke inset). */
export function measureNoteBox(
  text: string,
  fontSize: number,
  maxWidth = NOTE_MAX_W,
  emptyFallback = 'Note',
  strokeWidth = 5,
): { width: number; height: number } {
  const content = noteContent(text, emptyFallback);
  const inset = noteTextInset(strokeWidth);
  const longest = longestLineWidth(content, fontSize);
  // Horizontal fudge — canvas measureText is often slightly tight vs Konva
  const glyphFudge = Math.max(4, Math.ceil(fontSize * 0.25));
  const innerW = Math.min(
    maxWidth - inset * 2,
    Math.max(fontSize * 1.2, Math.ceil(longest + glyphFudge)),
  );
  const lineCount = countWrappedLines(content, fontSize, innerW);
  const width = Math.max(NOTE_MIN_W, Math.ceil(innerW + inset * 2));
  return { width, height: heightFromLineCount(fontSize, lineCount, inset) };
}

/**
 * Single-line dimension label — grows with whatever is typed (no 3-digit cap).
 * Extra fudge so Konva/CSS don't clip glyphs.
 */
export function measureDimLabel(
  text: string,
  fontSize: number,
): { width: number; height: number } {
  const ctx = getMeasureCtx();
  const content = text.length > 0 ? text : '0';
  const font = `600 ${fontSize}px "Segoe UI", sans-serif`;
  let w = content.length * fontSize * 0.62;
  if (ctx) {
    ctx.font = font;
    w = ctx.measureText(content).width;
  }
  const fudge = Math.max(4, Math.ceil(fontSize * 0.35));
  return {
    width: Math.max(
      Math.ceil(fontSize * 0.9 + NOTE_PAD * 2),
      Math.ceil(w + NOTE_PAD * 2 + fudge),
    ),
    height: Math.ceil(fontSize * NOTE_LINE + NOTE_PAD * 2),
  };
}

/** Floating text — minimal pad, no frame stroke. */
export const TEXT_PAD = 2;

export function measureFloatingText(
  text: string,
  fontSize: number,
): { width: number; height: number } {
  const ctx = getMeasureCtx();
  const content = text.length > 0 ? text : 'Text';
  const font = `${fontSize}px "Segoe UI", sans-serif`;
  const lines = content.split('\n');
  let longest = fontSize * 0.6;
  if (ctx) {
    ctx.font = font;
    longest = Math.max(...lines.map((line) => ctx.measureText(line || ' ').width));
  } else {
    longest = Math.max(...lines.map((line) => (line.length || 1) * fontSize * 0.55));
  }
  const fudge = Math.max(4, Math.ceil(fontSize * 0.25));
  return {
    width: Math.max(
      Math.ceil(fontSize * 1.2),
      Math.ceil(longest + TEXT_PAD * 2 + fudge),
    ),
    height: Math.max(
      Math.ceil(fontSize * NOTE_LINE + TEXT_PAD * 2),
      Math.ceil(lines.length * fontSize * NOTE_LINE + TEXT_PAD * 2),
    ),
  };
}
