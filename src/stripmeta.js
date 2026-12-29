/*
 * Quick Image Saver — removes hidden photo info (metadata) from JPG, PNG, WebP and GIF files.
 *
 * Photos can carry hidden info: GPS location, camera and phone model, serial
 * numbers, the date and time taken, the editing software, author names, captions,
 * and small preview copies of the photo (which may show the uncropped original).
 * This removes all of that without touching the picture itself (no re-compressing,
 * so no quality is lost). Kept: colour profile (so colours look the same) and, for
 * JPGs, only the rotation tag (so a sideways phone photo still shows upright).
 *
 * Pure functions on bytes, used by the offscreen page and by the tests (node).
 * strip(bytes) -> { type, changed, bytes, removed: [what was taken out] } or null
 * for a file type it doesn't handle.
 */
(function (root) {
  'use strict';

  const ascii = (b, start, len) => {
    let s = '';
    for (let i = 0; i < len && start + i < b.length; i++) s += String.fromCharCode(b[start + i]);
    return s;
  };
  const u16be = (b, i) => (b[i] << 8) | b[i + 1];
  const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  // ---------------- JPG ----------------
  // Reads the rotation tag (EXIF Orientation, 1-8) from an APP1 "Exif" segment body.
  function exifOrientation(seg) {
    if (ascii(seg, 0, 6) !== 'Exif\0\0') return 1;
    const t = seg.subarray(6);
    if (t.length < 8) return 1;
    const le = t[0] === 0x49 && t[1] === 0x49;
    if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1;
    const r16 = (i) => (le ? t[i] | (t[i + 1] << 8) : (t[i] << 8) | t[i + 1]);
    const r32 = (i) => (le ? u32le(t, i) : u32be(t, i));
    const ifd = r32(4);
    if (ifd + 2 > t.length) return 1;
    const n = r16(ifd);
    for (let k = 0; k < n; k++) {
      const e = ifd + 2 + k * 12;
      if (e + 12 > t.length) break;
      if (r16(e) === 0x0112) {
        const v = r16(e + 8);
        return v >= 1 && v <= 8 ? v : 1;
      }
    }
    return 1;
  }

  // A tiny EXIF (TIFF) block holding only the rotation tag.
  const orientationTiff = (o) => [
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,               // big-endian TIFF header, IFD0 at 8
    0, 1,                                          // 1 entry
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0,      // Orientation, SHORT, 1, value
    0, 0, 0, 0                                     // no next IFD
  ];
  const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0, 0];   // "Exif\0\0"
  const tiffOrientation = (tiff) => exifOrientation(concat([new Uint8Array(EXIF_ID), tiff]));
  // True when the EXIF holds nothing but the rotation (what this file writes): nothing to remove.
  function onlyOrientation(tiff) {
    const t = tiff;
    if (t.length < 8) return false;
    const le = t[0] === 0x49 && t[1] === 0x49;
    const r16 = (i) => (le ? t[i] | (t[i + 1] << 8) : (t[i] << 8) | t[i + 1]);
    const r32 = (i) => (le ? u32le(t, i) : u32be(t, i));
    const ifd = r32(4);
    if (ifd + 18 > t.length || r16(ifd) !== 1 || r16(ifd + 2) !== 0x0112) return false;
    return r32(ifd + 14) === 0 && t.length <= ifd + 18 + 4;
  }

  function orientationOnlyApp1(o) {
    const body = [...EXIF_ID, ...orientationTiff(o)];
    const len = body.length + 2;
    return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
  }

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

  function pngOrientationChunk(o) {
    const typeAndData = new Uint8Array([0x65, 0x58, 0x49, 0x66, ...orientationTiff(o)]); // "eXIf" + TIFF
    return new Uint8Array([...be32(typeAndData.length - 4), ...typeAndData, ...be32(crc32(typeAndData))]);
  }

  function stripJpeg(b) {
    const keep = [b.subarray(0, 2)]; // SOI
    const removed = new Set();
    let orientation = 1;
    let i = 2;
    let firstApp0End = -1;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null; // not a JPEG layout we understand: leave it alone
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; } // fill byte
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { keep.push(b.subarray(i, i + 2)); i += 2; continue; }
      if (m === 0xd9) { keep.push(b.subarray(i, i + 2)); i += 2; break; }
      const len = u16be(b, i + 2);
      if (len < 2 || i + 2 + len > b.length) return null;
      const seg = b.subarray(i, i + 2 + len);
      const bodyStart = i + 4;
      if (m === 0xda) {
        // Start of scan: image data follows; find the end-of-image marker.
        let j = i + 2 + len;
        while (j + 1 < b.length) {
          if (b[j] === 0xff && b[j + 1] === 0xd9) break;
          j++;
        }
        const end = Math.min(b.length, j + 2);
        keep.push(b.subarray(i, end));
        if (end < b.length) removed.add('extra data after the picture');
        i = b.length;
        break;
      }
      let drop = false;
      if (m === 0xe1) { // EXIF or XMP
        const id = ascii(b, bodyStart, 6);
        const body = b.subarray(bodyStart, i + 2 + len);
        if (id === 'Exif\0\0' && onlyOrientation(body.subarray(6))) {
          // already holds nothing but the rotation: keep as it is
        } else if (id === 'Exif\0\0') {
          orientation = exifOrientation(body);
          removed.add('EXIF (camera, date, location)');
          drop = true;
        } else {
          removed.add('XMP');
          drop = true;
        }
      } else if (m === 0xe2) { // keep the colour profile only (drop FlashPix, MPF extra-picture index)
        if (ascii(b, bodyStart, 12) !== 'ICC_PROFILE\0') { drop = true; removed.add('extra info'); }
      } else if (m === 0xed) { drop = true; removed.add('IPTC (captions, author, place)'); }
      else if (m === 0xfe) { drop = true; removed.add('comment'); }
      else if ((m >= 0xe3 && m <= 0xec) || m === 0xef) { drop = true; removed.add('extra info'); }
      // APP0 (JFIF) and APP14 (Adobe colour info) are kept: they're about how to draw the picture.
      if (!drop) {
        keep.push(seg);
        if (m === 0xe0 && firstApp0End < 0) firstApp0End = keep.length;
      }
      i += 2 + len;
    }
    if (!removed.size) return { type: 'image/jpeg', changed: false, bytes: b, removed: [] };
    if (orientation !== 1) keep.splice(firstApp0End > 0 ? firstApp0End : 1, 0, orientationOnlyApp1(orientation));
    return { type: 'image/jpeg', changed: true, bytes: concat(keep), removed: [...removed], orientation };
  }

  // ---------------- PNG ----------------
  // Chunks that describe how to draw the picture are kept; text, dates and EXIF go.
  const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB',
    'cICP', 'mDCV', 'mDCv', 'cLLI', 'cLLi', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT']);
  function stripPng(b) {
    const keep = [b.subarray(0, 8)];
    const removed = new Set();
    let i = 8;
    while (i + 12 <= b.length) {
      const len = u32be(b, i);
      const type = ascii(b, i + 4, 4);
      const end = i + 12 + len;
      if (end > b.length) return null;
      const ancillary = (b[i + 4] & 0x20) !== 0;
      if (PNG_KEEP.has(type) || !ancillary) keep.push(b.subarray(i, end));
      else if (type === 'eXIf' && onlyOrientation(b.subarray(i + 8, i + 8 + len))) keep.push(b.subarray(i, end));
      else if (type === 'eXIf') {
        const o = tiffOrientation(b.subarray(i + 8, i + 8 + len));
        if (o !== 1) keep.push(pngOrientationChunk(o)); // keep only the rotation
        removed.add('EXIF (camera, date, location)');
      } else removed.add(type === 'eXIf' ? 'EXIF (camera, date, location)'
        : type === 'tIME' ? 'date' : /^(tEXt|zTXt|iTXt)$/.test(type) ? 'text info' : 'extra info');
      i = end;
      if (type === 'IEND') break;
    }
    if (i < b.length) removed.add('extra data after the picture');
    if (!removed.size) return { type: 'image/png', changed: false, bytes: b, removed: [] };
    return { type: 'image/png', changed: true, bytes: concat(keep), removed: [...removed] };
  }

  // ---------------- WebP ----------------
  function stripWebp(b) {
    if (b.length < 12) return null;
    const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
    const keep = [];
    const removed = new Set();
    let i = 12;
    let vp8x = -1;
    let keepExif = false;
    while (i + 8 <= riffEnd) {
      const id = ascii(b, i, 4);
      const size = u32le(b, i + 4);
      const end = i + 8 + size + (size & 1);
      if (i + 8 + size > b.length) return null;
      let tiff = id === 'EXIF' ? b.subarray(i + 8, i + 8 + size) : null;
      if (tiff && ascii(tiff, 0, 6) === 'Exif\0\0') tiff = tiff.subarray(6);
      if (tiff && onlyOrientation(tiff)) { keep.push(b.slice(i, Math.min(end, b.length))); keepExif = true; }
      else if (id === 'EXIF') {
        const o = tiffOrientation(tiff);
        if (o !== 1) { // keep only the rotation
          const data = orientationTiff(o);
          keep.push(new Uint8Array([0x45, 0x58, 0x49, 0x46, ...le32(data.length), ...data]));
          keepExif = true;
        }
        removed.add('EXIF (camera, date, location)');
      }
      else if (id === 'XMP ') removed.add('XMP');
      else {
        if (id === 'VP8X') vp8x = keep.length;
        keep.push(b.slice(i, Math.min(end, b.length)));
      }
      i = end;
    }
    if (!removed.size) return { type: 'image/webp', changed: false, bytes: b, removed: [] };
    if (vp8x >= 0) keep[vp8x][8] &= ~((keepExif ? 0 : 0x08) | 0x04); // clear the "has EXIF"/"has XMP" flags
    const body = concat(keep);
    const head = new Uint8Array(12);
    head.set(b.subarray(0, 4), 0); // "RIFF"
    const size = body.length + 4;
    head[4] = size & 0xff; head[5] = (size >> 8) & 0xff; head[6] = (size >> 16) & 0xff; head[7] = (size >>> 24) & 0xff;
    head.set(b.subarray(8, 12), 8); // "WEBP"
    return { type: 'image/webp', changed: true, bytes: concat([head, body]), removed: [...removed] };
  }

  // ---------------- GIF ----------------
  // Comments and app data blocks (XMP etc.) go; frames, timing, loop and colour profile stay.
  const GIF_KEEP_APPS = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012']);
  function stripGif(b) {
    if (b.length < 13) return null;
    const removed = new Set();
    const keep = [];
    let i = 13;
    if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1)); // global colour table
    if (i > b.length) return null;
    keep.push(b.subarray(0, i));
    const subBlocksEnd = (j) => { // j points at the first sub-block size byte
      while (j < b.length && b[j] !== 0) j += b[j] + 1;
      return j < b.length ? j + 1 : -1;
    };
    let ended = false;
    while (i < b.length) {
      const t = b[i];
      if (t === 0x3b) { keep.push(b.subarray(i, i + 1)); i++; ended = true; break; }
      if (t === 0x2c) { // a frame
        let j = i + 10;
        if (j > b.length) return null;
        if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 7) + 1));
        const end = subBlocksEnd(j + 1);
        if (end < 0) return null;
        keep.push(b.subarray(i, end));
        i = end;
      } else if (t === 0x21) { // an extension
        const label = b[i + 1];
        const end = subBlocksEnd(i + 2);
        if (end < 0) return null;
        let drop = false;
        if (label === 0xfe) { drop = true; removed.add('comment'); }
        else if (label === 0xff) {
          const app = b[i + 2] === 11 ? ascii(b, i + 3, 11) : '';
          if (!GIF_KEEP_APPS.has(app)) { drop = true; removed.add(app.startsWith('XMP') ? 'XMP' : 'extra info'); }
        }
        if (!drop) keep.push(b.subarray(i, end));
        i = end;
      } else return null; // not a layout we understand: leave it alone
    }
    if (!ended) return null;
    if (i < b.length) removed.add('extra data after the picture');
    if (!removed.size) return { type: 'image/gif', changed: false, bytes: b, removed: [] };
    return { type: 'image/gif', changed: true, bytes: concat(keep), removed: [...removed] };
  }

  function strip(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    try {
      if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return stripJpeg(b);
      if (b.length > 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return stripPng(b);
      if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return stripWebp(b);
      if (ascii(b, 0, 4) === 'GIF8') return stripGif(b);
    } catch (e) {
      return null; // never damage a file: if anything is odd, it's left as it is
    }
    return null;
  }

  root.QISMeta = { strip, exifOrientation };
})(typeof globalThis !== 'undefined' ? globalThis : this);
