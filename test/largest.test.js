'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/imagesize.js');
const QIS = require('../src/resolve.js');

const bytes = (...parts) => {
  const b = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
  return new Uint8Array(Buffer.concat([b, Buffer.alloc(Math.max(0, 64 - b.length))]));
};
const sof = (w, h) => [0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3];

test('reads real sizes', () => {
  // a JPEG with a small preview inside its camera data: the preview must not count
  const exif = [0xff, 0xd8, ...sof(160, 120)];
  assert.deepEqual(S.imageSize(bytes([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2], exif, sof(4000, 3000))), { w: 4000, h: 3000 });
  assert.deepEqual(S.imageSize(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 0, 8, 0, 0, 0, 4, 0])), { w: 2048, h: 1024 });
  assert.equal(S.imageSize(bytes('<!doctype html><title>x</title>')), null);
});

test('picks the most pixels, then the heavier file', () => {
  const a = { w: 736, h: 1104, bytes: 9e4 };
  const b = { w: 2000, h: 3000, bytes: 8e4 };
  assert.equal(S.largest([a, b]), b);
  assert.equal(S.largest([b, a]), b);
  const heavy = { w: 2000, h: 3000, bytes: 9e5 };
  assert.equal(S.largest([b, heavy, a]), heavy);
  assert.equal(S.largest([{ w: 0, h: 0 }]), null);
});

test('knows where TV and photo sites keep the original', () => {
  const has = (from, to) => assert.ok(QIS.upgrades(from).includes(to), `${from} -> ${QIS.upgrades(from).join(' ')}`);
  has('https://image.tmdb.org/t/p/w500/abc.jpg', 'https://image.tmdb.org/t/p/original/abc.jpg');
  has('https://static.tvmaze.com/uploads/images/medium_portrait/1/2.jpg', 'https://static.tvmaze.com/uploads/images/original_untouched/1/2.jpg');
  has('https://static.wikia.nocookie.net/friends/images/a/ab/X.jpg/revision/latest/scale-to-width-down/350?cb=2', 'https://static.wikia.nocookie.net/friends/images/a/ab/X.jpg/revision/latest?cb=2');
  has('https://media-cldnry.s-nbcnews.com/image/upload/t_fit-760w,f_auto,q_auto:best/rockcms/2026-01/a.jpg', 'https://media-cldnry.s-nbcnews.com/image/upload/rockcms/2026-01/a.jpg');
  has('https://res.cloudinary.com/demo/image/upload/w_300,c_fill/v1/a.jpg', 'https://res.cloudinary.com/demo/image/upload/v1/a.jpg');
  has('https://i.pinimg.com/736x/a/b/c.jpg', 'https://i.pinimg.com/originals/a/b/c.png');
  has('https://pbs.twimg.com/media/Abc?format=webp&name=small', 'https://pbs.twimg.com/media/Abc?format=jpg&name=orig');
});
