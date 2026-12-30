/*
 * Quick Image Saver — tells whether two picture files show the same photo.
 * Each picture is shrunk to 16 x 16 dots and compared: same dots, same shape = same
 * photo, whatever its size or address. Used by the gallery (one tile per photo) and
 * by the save button (to find a bigger copy elsewhere on the page).
 */
(function (root) {
  'use strict';

  const DOTS = 16;

  async function dotsOf(url, signal) {
    const blob = await (await fetch(url, { credentials: 'include', signal })).blob();
    const bmp = await createImageBitmap(blob);
    const { width: w, height: h } = bmp;
    bmp.close();
    // shrinking in two steps keeps big and small copies comparable
    const mid = await createImageBitmap(blob, { resizeWidth: 128, resizeHeight: 128, resizeQuality: 'high' });
    const small = await createImageBitmap(mid, { resizeWidth: DOTS, resizeHeight: DOTS, resizeQuality: 'high' });
    const g = new OffscreenCanvas(DOTS, DOTS).getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, DOTS, DOTS);
    g.drawImage(small, 0, 0);
    mid.close(); small.close();
    const px = g.getImageData(0, 0, DOTS, DOTS).data;
    let lo = 255; let hi = 0;
    for (let i = 0; i < px.length; i += 4) { lo = Math.min(lo, px[i + 1]); hi = Math.max(hi, px[i + 1]); }
    return { px, w, h, flat: hi - lo < 24 }; // plain colours say nothing about being the same photo
  }

  function samePhoto(a, b) {
    if (a.flat || b.flat || Math.abs((a.w / a.h) / (b.w / b.h) - 1) > 0.03) return false;
    let sum = 0;
    for (let i = 0; i < a.px.length; i++) {
      const d = Math.abs(a.px[i] - b.px[i]);
      if (d > 26) return false;
      sum += d;
    }
    return sum / (a.px.length * 0.75) < 4;
  }

  // Which of the page's other pictures are worth comparing with the one being saved
  // ({ w, h }): the same shape as far as we know, no GIFs, biggest first.
  function worthComparing(shown, others, isGif, max) {
    const size = (o) => (o.w || 0) * (o.h || 0);
    const shape = shown.w && shown.h ? shown.w / shown.h : 0;
    return others
      .filter((o) => o && o.thumb && Array.isArray(o.candidates) && !o.candidates.some((c) => isGif(c.url)))
      .filter((o) => !shape || !size(o) || Math.abs(o.w / o.h / shape - 1) < 0.05)
      // unknown sizes first: links and preview pictures are usually the full-size file
      .sort((a, b) => (size(b) || 1e12) - (size(a) || 1e12))
      .slice(0, max);
  }

  const api = { dotsOf, samePhoto, worthComparing };
  root.QISSAME = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
