/**
 * Extract a still (first composited frame) from an animated GIF.
 * Electron nativeImage often returns black/empty for GIFs — use this instead.
 */

const zlib = require('zlib');

function readColorTable(buf, offset, count) {
  const table = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = offset + i * 3;
    table[i] = [buf[o], buf[o + 1], buf[o + 2]];
  }
  return table;
}

/** GIF LZW decode → index stream */
function lzwDecode(minCodeSize, data) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  const maxCode = 4096;
  const prefixes = new Int32Array(maxCode);
  const suffixes = new Uint8Array(maxCode);
  const pixelStack = new Uint8Array(maxCode + 1);

  for (let i = 0; i < clearCode; i++) {
    prefixes[i] = -1;
    suffixes[i] = i;
  }

  const out = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let dataPos = 0;

  const readCode = () => {
    while (bitCount < codeSize && dataPos < data.length) {
      bitBuffer |= data[dataPos++] << bitCount;
      bitCount += 8;
    }
    const code = bitBuffer & ((1 << codeSize) - 1);
    bitBuffer >>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  let code = readCode();
  if (code !== clearCode) return out;
  codeSize = minCodeSize + 1;
  nextCode = endCode + 1;

  let prev = -1;
  while (dataPos <= data.length || bitCount >= codeSize) {
    code = readCode();
    if (code === endCode || code < 0) break;
    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = endCode + 1;
      prev = -1;
      continue;
    }

    let k;
    let codeToWrite = code;
    if (code >= nextCode) {
      if (prev < 0) break;
      pixelStack[0] = k = suffixes[prev];
      codeToWrite = prev;
      let stackSize = 1;
      while (codeToWrite >= clearCode) {
        pixelStack[stackSize++] = suffixes[codeToWrite];
        codeToWrite = prefixes[codeToWrite];
        if (stackSize >= maxCode) break;
      }
      pixelStack[stackSize++] = suffixes[codeToWrite];
      for (let i = stackSize - 1; i >= 0; i--) out.push(pixelStack[i]);
    } else {
      let stackSize = 0;
      while (codeToWrite >= clearCode) {
        pixelStack[stackSize++] = suffixes[codeToWrite];
        codeToWrite = prefixes[codeToWrite];
        if (stackSize >= maxCode) break;
      }
      pixelStack[stackSize++] = suffixes[codeToWrite];
      k = suffixes[codeToWrite];
      for (let i = stackSize - 1; i >= 0; i--) out.push(pixelStack[i]);
    }

    if (prev >= 0 && nextCode < maxCode) {
      prefixes[nextCode] = prev;
      suffixes[nextCode] = k;
      nextCode++;
      if (nextCode === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = code;
  }
  return out;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Encode RGBA → PNG (no filtering). */
function rgbaToPng(rgba, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    rgba.copy(raw, row + 1, y * stride, y * stride + stride);
  }
  const compressed = zlib.deflateSync(raw);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * @param {Buffer} buf
 * @returns {{ png: Buffer, width: number, height: number } | null}
 */
function gifFirstFrameToPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 13) return null;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;

  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  if (width < 1 || height < 1 || width > 8192 || height > 8192) return null;

  const packed = buf[10];
  const gctFlag = (packed & 0x80) !== 0;
  const gctSize = gctFlag ? 1 << ((packed & 7) + 1) : 0;
  let offset = 13;
  let gct = null;
  if (gctFlag) {
    gct = readColorTable(buf, offset, gctSize);
    offset += gctSize * 3;
  }

  let transparentIndex = -1;
  const canvas = Buffer.alloc(width * height * 4, 0);

  while (offset < buf.length) {
    const block = buf[offset++];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      // extension
      const label = buf[offset++];
      if (label === 0xf9 && offset + 5 <= buf.length) {
        // Graphic Control — peek size then fields
        const bsize = buf[offset++];
        if (bsize >= 4) {
          const flags = buf[offset];
          transparentIndex = flags & 1 ? buf[offset + 3] : -1;
        }
        offset += bsize;
        while (offset < buf.length && buf[offset] !== 0) {
          offset += 1 + buf[offset];
        }
        offset++; // block terminator
      } else {
        while (offset < buf.length && buf[offset] !== 0) {
          offset += 1 + buf[offset];
        }
        offset++;
      }
      continue;
    }
    if (block !== 0x2c) break; // not image descriptor

    const left = buf.readUInt16LE(offset);
    const top = buf.readUInt16LE(offset + 2);
    const fw = buf.readUInt16LE(offset + 4);
    const fh = buf.readUInt16LE(offset + 6);
    const ipacked = buf[offset + 8];
    offset += 9;

    let lct = null;
    if (ipacked & 0x80) {
      const lctSize = 1 << ((ipacked & 7) + 1);
      lct = readColorTable(buf, offset, lctSize);
      offset += lctSize * 3;
    }
    const table = lct || gct;
    if (!table || fw < 1 || fh < 1) return null;

    const minCodeSize = buf[offset++];
    const parts = [];
    while (offset < buf.length && buf[offset] !== 0) {
      const n = buf[offset++];
      parts.push(buf.subarray(offset, offset + n));
      offset += n;
    }
    offset++; // terminator

    const indices = lzwDecode(minCodeSize, Buffer.concat(parts));
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const x = left + (i % fw);
      const y = top + Math.floor(i / fw);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      if (idx === transparentIndex) continue;
      const rgb = table[idx];
      if (!rgb) continue;
      const p = (y * width + x) * 4;
      canvas[p] = rgb[0];
      canvas[p + 1] = rgb[1];
      canvas[p + 2] = rgb[2];
      canvas[p + 3] = 255;
    }

    // First frame only — enough for a history still
    return { png: rgbaToPng(canvas, width, height), width, height };
  }
  return null;
}

function dataUrlToPngBuffer(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = /^data:image\/png;base64,(.+)$/i.exec(dataUrl.replace(/\s/g, ''));
  if (!m) return null;
  try {
    return Buffer.from(m[1], 'base64');
  } catch {
    return null;
  }
}

function gifStillSidecarPath(gifPath) {
  return String(gifPath).replace(/\.gif$/i, '.png');
}

module.exports = {
  gifFirstFrameToPng,
  dataUrlToPngBuffer,
  gifStillSidecarPath,
};
