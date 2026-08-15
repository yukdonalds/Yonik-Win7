/**
 * YOINK document on disk = a normal .png file (Explorer thumbnails work).
 *
 * Leading image = annotated preview (folder thumb).
 * Editable payload lives in a private PNG chunk `ykJS` before IEND:
 *   { version, type, createdAt, updatedAt, image, annotations }
 *
 * Also readable:
 *   - legacy .yk (same bytes, old extension)
 *   - older PNG + "\nYK1\n" + JSON trailers
 *   - pure JSON .yk files
 */

const zlib = require('zlib');
const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crc32Table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const YK_MAGIC = Buffer.from('\nYK1\n', 'utf8');
const CHUNK_TYPE = Buffer.from('ykJS', 'ascii'); // private ancillary

function isPngBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function findPngEnd(buf) {
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > buf.length) break;
    if (type === 'IEND') return next;
    offset = next;
  }
  return -1;
}

function findIendOffset(buf) {
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if (type === 'IEND') return offset;
    offset += 12 + length;
    if (offset > buf.length) break;
  }
  return -1;
}

function makeChunk(typeBuf, dataBuf) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(dataBuf.length, 0);
  const typeAndData = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crcBuf]);
}

function readChunkPayload(buf, typeName) {
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const next = dataEnd + 4;
    if (next > buf.length) break;
    if (type === typeName) return Buffer.from(buf.subarray(dataStart, dataEnd));
    if (type === 'IEND') break;
    offset = next;
  }
  return null;
}

function stripPrivateChunks(pngBuf) {
  const out = [Buffer.from(pngBuf.subarray(0, 8))];
  let offset = 8;
  while (offset + 8 <= pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    const type = pngBuf.toString('ascii', offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > pngBuf.length) break;
    const chunk = pngBuf.subarray(offset, next);
    if (type !== 'ykJS') out.push(chunk);
    if (type === 'IEND') break;
    offset = next;
  }
  return Buffer.concat(out);
}

/**
 * Build a valid PNG: preview image + ykJS chunk (deflated JSON) + IEND.
 */
function encodeYkBuffer(previewPngBuffer, meta) {
  const payload = {
    version: 1,
    type: 'yoink',
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    image: meta.image,
    annotations: Array.isArray(meta.annotations) ? meta.annotations : [],
  };
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const compressed = zlib.deflateRawSync(json);

  const clean = stripPrivateChunks(previewPngBuffer);
  const iendAt = findIendOffset(clean);
  if (iendAt < 0) throw new Error('Preview is not a valid PNG');

  const beforeIend = clean.subarray(0, iendAt);
  const iend = clean.subarray(iendAt, iendAt + 12);
  const ykChunk = makeChunk(CHUNK_TYPE, compressed);
  return Buffer.concat([beforeIend, ykChunk, iend]);
}

function decodeYkJsChunk(data) {
  try {
    const json = zlib.inflateRawSync(data).toString('utf8');
    return JSON.parse(json);
  } catch {
    try {
      return JSON.parse(data.toString('utf8'));
    } catch {
      return null;
    }
  }
}

/**
 * @returns {{ previewPng: Buffer, meta: object } | { legacyJson: string } | null}
 */
function decodeYkBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;

  if (isPngBuffer(buf)) {
    const pngEnd = findPngEnd(buf);
    if (pngEnd < 0) return null;

    // Preferred: embedded ykJS chunk (valid PNG for Explorer)
    const chunk = readChunkPayload(buf, 'ykJS');
    if (chunk) {
      const meta = decodeYkJsChunk(chunk);
      if (meta && meta.type === 'yoink') {
        return {
          previewPng: Buffer.from(buf.subarray(0, pngEnd)),
          meta,
        };
      }
    }

    // Older: PNG + trailing \nYK1\n JSON
    let rest = buf.subarray(pngEnd);
    if (rest.length >= YK_MAGIC.length && rest.subarray(0, YK_MAGIC.length).equals(YK_MAGIC)) {
      rest = rest.subarray(YK_MAGIC.length);
    }
    const text = rest.toString('utf8').trim();
    if (text) {
      try {
        const meta = JSON.parse(text);
        return {
          previewPng: Buffer.from(buf.subarray(0, pngEnd)),
          meta,
        };
      } catch {
        /* fall through */
      }
    }

    return {
      previewPng: Buffer.from(buf.subarray(0, pngEnd)),
      meta: { annotations: [] },
    };
  }

  const text = buf.toString('utf8').trim();
  if (text.startsWith('{')) return { legacyJson: text };
  return null;
}

function thumbFromPng(nativeImage, pngBuffer, targetW = 96) {
  try {
    let img = nativeImage.createFromBuffer(pngBuffer);
    const size = img.getSize();
    if (size.width > targetW && size.width > 0) {
      const targetH = Math.max(1, Math.round((size.height * targetW) / size.width));
      img = img.resize({ width: targetW, height: targetH });
    }
    return img.toDataURL();
  } catch {
    return '';
  }
}

module.exports = {
  YK_MAGIC,
  isPngBuffer,
  findPngEnd,
  encodeYkBuffer,
  decodeYkBuffer,
  thumbFromPng,
};
