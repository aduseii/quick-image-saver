'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/stripmeta.js');
const { strip } = globalThis.QISMeta;

const B = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p)))));
const seg = (marker, body) => B([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255], body);
const has = (b, s) => Buffer.from(b).includes(Buffer.from(s, 'latin1'));

// EXIF (big-endian) with Orientation=6 and a GPS pointer, plus a fake "Make" string.
const tiff = B([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2,
  0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0,
  0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0x26,
  0, 0, 0, 0], 'GPS 5.6N 0.2W iPhone');
const exif = B('Exif\0\0', tiff);

test('JPG: removes EXIF, XMP, IPTC, comments and trailers; keeps only the rotation', () => {
  const scan = B([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], [0x12, 0x34, 0xff, 0x00, 0x56], [0xff, 0xd9]);
  const jpg = B([0xff, 0xd8], seg(0xe0, B('JFIF\0', [1, 1, 0, 0, 1, 0, 1, 0, 0])), seg(0xe1, exif),
    seg(0xe1, B('http://ns.adobe.com/xap/1.0/\0<city>Accra</city>')), seg(0xe2, B('ICC_PROFILE\0', [1, 1, 9, 9])),
    seg(0xed, B('Photoshop 3.0\0author')), seg(0xfe, B('shot at home')), seg(0xdb, B([0, 1, 2, 3])), scan, B('TRAILER-with-location'));
  const r = strip(jpg);
  assert.equal(r.changed, true);
  assert.equal(r.orientation, 6);
  for (const s of ['GPS', 'iPhone', 'Accra', 'author', 'shot at home', 'TRAILER']) assert.equal(has(r.bytes, s), false, s);
  assert.equal(has(r.bytes, 'ICC_PROFILE'), true); // colours stay the same
  assert.equal(has(r.bytes, 'JFIF'), true);
  assert.ok(Buffer.from(r.bytes).includes(Buffer.from(scan))); // picture data untouched
  const again = strip(r.bytes);
  assert.equal(again.changed, false); // nothing left to remove
});

test('JPG with nothing hidden is left alone', () => {
  const jpg = B([0xff, 0xd8], seg(0xe0, B('JFIF\0', [1, 1, 0, 0, 1, 0, 1, 0, 0])), seg(0xdb, B([0, 1])),
    [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 9, 9, 0xff, 0xd9]);
  assert.equal(strip(jpg).changed, false);
});

const chunk = (type, data) => B([0, 0, 0, data.length].map((x, i) => (i === 3 ? data.length & 255 : 0)), type, data, [0, 0, 0, 0]);

test('PNG: removes text, date and EXIF chunks; keeps the picture chunks', () => {
  const png = B([0x89], 'PNG\r\n\x1a\n', chunk('IHDR', B([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk('tEXt', B('Author\0Sitcom Crave')), chunk('tIME', B([7, 234, 12, 20, 18, 0, 0])), chunk('eXIf', tiff),
    chunk('IDAT', B([1, 2, 3])), chunk('IEND', B([])));
  const r = strip(png);
  assert.equal(r.changed, true);
  for (const s of ['Author', 'tIME', 'GPS', 'iPhone']) assert.equal(has(r.bytes, s), false, s);
  for (const s of ['IHDR', 'IDAT', 'IEND', 'eXIf']) assert.equal(has(r.bytes, s), true, s); // eXIf now holds only the rotation
});

test('WebP: removes EXIF and XMP, keeps the rotation and fixes the sizes', () => {
  const ck = (id, data) => B(id, [data.length & 255, (data.length >> 8) & 255, 0, 0], data, data.length & 1 ? [0] : []);
  const body = B('WEBP', ck('VP8X', B([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), ck('VP8 ', B([1, 2, 3, 4])), ck('EXIF', tiff), ck('XMP ', B('<city>Accra</city>')));
  const webp = B('RIFF', [body.length & 255, (body.length >> 8) & 255, 0, 0], body);
  const r = strip(webp);
  assert.equal(r.changed, true);
  for (const s of ['GPS', 'iPhone', 'Accra', 'XMP ']) assert.equal(has(r.bytes, s), false, s);
  assert.equal(Buffer.from(r.bytes).readUInt32LE(4), r.bytes.length - 8);
  assert.equal(r.bytes[20] & 0x04, 0); // "has XMP" flag cleared
});

test('other files and broken files are never touched', () => {
  assert.equal(strip(B('BM', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), null);
  assert.equal(strip(B([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2])), null);
});

test('GIF: removes comments and XMP, keeps every frame and the loop', () => {
  const frame = B([0x21, 0xf9, 4, 0, 10, 0, 0, 0], [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0], [2, 2, 0x4c, 0x01, 0]);
  const gif = B('GIF89a', [1, 0, 1, 0, 0x80, 0, 0], [0, 0, 0, 255, 255, 255],
    [0x21, 0xff, 11], 'NETSCAPE2.0', [3, 1, 0, 0, 0],
    [0x21, 0xfe, 12], 'East Legon!!', [0],
    frame, frame,
    [0x21, 0xff, 11], 'XMP DataXMP', [7], '<Accra>', [0], ';');
  const r = strip(gif);
  assert.equal(r.changed, true);
  for (const s of ['Legon', 'Accra', 'XMP']) assert.equal(has(r.bytes, s), false, s);
  assert.equal(has(r.bytes, 'NETSCAPE2.0'), true); // keeps looping
  assert.equal(Buffer.from(r.bytes).indexOf(Buffer.from(frame)) > 0, true);
  assert.equal(strip(r.bytes).changed, false);
});
