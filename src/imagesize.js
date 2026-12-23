/*
 * Quick Image Saver — reads a picture's real pixel size from the first bytes of
 * its file, so copies can be compared without downloading them whole.
 * imageSize(bytes) -> { w, h } or null (not enough bytes yet, or not a known type).
 */
(function (root) {
  'use strict';

  const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
  const be16 = (b, i) => (b[i] << 8) | b[i + 1];
  const be32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const le16 = (b, i) => b[i] | (b[i + 1] << 8);
  const le24 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const size = (w, h) => (w > 0 && h > 0 ? { w, h } : null);

  function jpeg(b) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
      if (m === 0xda || m === 0xd9) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return size(be16(b, i + 7), be16(b, i + 5));
      i += 2 + be16(b, i + 2); // skips camera data, including the small preview inside it
    }
    return null;
  }

  function webp(b) {
    const kind = text(b, 12, 4);
    if (kind === 'VP8X') return size(le24(b, 24) + 1, le24(b, 27) + 1);
    if (kind === 'VP8 ') return size(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
    if (kind === 'VP8L') {
      const v = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return size((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1);
    }
    return null;
  }

  // AVIF / HEIC list a size for the picture and for each of its tiles: the biggest is the picture.
  function heif(b) {
    let best = null;
    for (let i = 4; i + 16 <= b.length && i < 65536; i++) {
      if (b[i] !== 0x69 || b[i + 1] !== 0x73 || b[i + 2] !== 0x70 || b[i + 3] !== 0x65) continue; // "ispe"
      const s = size(be32(b, i + 8), be32(b, i + 12));
      if (s && s.w < 65536 && s.h < 65536 && (!best || s.w * s.h > best.w * best.h)) best = s;
    }
    return best;
  }

  function imageSize(b) {
    if (!b || b.length < 30) return null;
    if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
    if (be32(b, 0) === 0x89504e47) return size(be32(b, 16), be32(b, 20));
    if (text(b, 0, 4) === 'GIF8') return size(le16(b, 6), le16(b, 8));
    if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return webp(b);
    if (text(b, 4, 4) === 'ftyp') return /avi[fs]|hei[cfsx]|hev[cx]|mif1|msf1/.test(text(b, 8, Math.min(32, b.length - 8))) ? heif(b) : null;
    if (b[0] === 0x42 && b[1] === 0x4d) return size(le16(b, 18) | (le16(b, 20) << 16), Math.abs(le16(b, 22) | (le16(b, 24) << 16)));
    return null;
  }

  // The best of several measured copies ({ w, h, bytes }), listed best guess first: most pixels;
  // when that's (nearly) equal, the heavier file, which is the less squeezed one.
  function largest(copies) {
    let best = null;
    for (const c of copies) {
      if (!c || !c.w || !c.h) continue;
      if (!best) { best = c; continue; }
      const ratio = (c.w * c.h) / (best.w * best.h);
      if (ratio > 1.02 || (ratio >= 0.98 && (c.bytes || 0) > (best.bytes || 0) * 1.02)) best = c;
    }
    return best;
  }

  const api = { imageSize, largest };
  root.QISSIZE = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
