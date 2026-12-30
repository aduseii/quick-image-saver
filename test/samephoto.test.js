'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { samePhoto, worthComparing } = require('../src/samephoto.js');

const pic = (w, h, fn) => ({ w, h, flat: false, px: Uint8ClampedArray.from({ length: 1024 }, (_, i) => (i % 4 === 3 ? 255 : fn(i))) });

test('same photo in another size matches, a different or cropped one does not', () => {
  const a = pic(600, 400, (i) => i % 200);
  assert.ok(samePhoto(a, pic(2400, 1600, (i) => (i % 200) + 2)));
  assert.ok(!samePhoto(a, pic(2400, 1600, (i) => 200 - (i % 200))));
  assert.ok(!samePhoto(a, pic(1600, 1600, (i) => i % 200)));
  assert.ok(!samePhoto({ ...a, flat: true }, a));
});

test('compares likely copies first and leaves out other shapes and GIFs', () => {
  const it = (thumb, w, h) => ({ thumb, w, h, candidates: [{ url: thumb }] });
  const list = [it('small.jpg', 300, 200), it('big.jpg', 2400, 1600), it('tall.jpg', 800, 1200), it('x.gif', 600, 400), it('unknown.jpg', 0, 0)];
  const got = worthComparing({ w: 600, h: 400 }, list, (u) => u.endsWith('.gif'), 10).map((o) => o.thumb);
  assert.deepEqual(got, ['unknown.jpg', 'big.jpg', 'small.jpg']);
});
