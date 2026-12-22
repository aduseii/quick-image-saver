/*
 * Quick Image Saver — TikTok videos: reading TikTok's data.
 *
 * TikTok's own data lists every copy of each video (several qualities and
 * formats, each with a few mirror addresses). These helpers find those lists
 * and pick the sharpest copy without TikTok's watermark.
 *
 * Used by the TikTok page helper (src/tt-main.js) and the tests.
 */
(() => {
  'use strict';

  const str = (v) => (v == null ? '' : String(v));
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const SAFE_HOST = /(^|\.)(tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|tiktokv\.com|tiktokv\.us|tiktokv\.eu|byteoversea\.com|ibytedtos\.com|ibyteimg\.com|muscdn\.com)$/i;

  function safeUrl(u) {
    const s = str(u);
    if (!/^https:\/\//i.test(s)) return '';
    try { return SAFE_HOST.test(new URL(s).hostname) ? s : ''; } catch (e) { return ''; }
  }

  // The part of a TikTok file address that names the file itself (the same on every mirror).
  //   https://v16-webapp-prime.tiktok.com/video/tos/maliva/tos-maliva-ve-0068c799-us/oQAbCdEf.../?a=1988 -> oQAbCdEf...
  function fileKey(url) {
    let path = '';
    try { path = new URL(str(url)).pathname; } catch (e) { return ''; }
    const parts = path.split('/').filter((p) => p.length >= 16 && !/^tos-/.test(p));
    let best = '';
    for (const p of parts) if (p.length > best.length) best = p;
    return best.replace(/~.*$/, '').replace(/\.[a-z0-9]{2,5}$/i, '');
  }

  const isH265 = (codec, gear) => /265|hevc|hvc1|bytevc1/i.test(str(codec) + ' ' + str(gear));

  function urlList(addr) {
    if (!addr) return [];
    if (typeof addr === 'string') return [addr];
    if (Array.isArray(addr.UrlList)) return addr.UrlList;
    if (Array.isArray(addr.url_list)) return addr.url_list;
    if (Array.isArray(addr.urlList)) return addr.urlList;
    return [];
  }

  function variantsOf(video) {
    const out = [];
    const add = (urls, w, h, bitrate, codec, size, gear) => {
      const list = [...new Set(urls.map(safeUrl).filter(Boolean))];
      if (!list.length) return;
      out.push({ urls: list, w: num(w), h: num(h), bitrate: num(bitrate), h265: isH265(codec, gear), size: num(size) });
    };
    const rates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : Array.isArray(video.bit_rate) ? video.bit_rate : [];
    for (const b of rates) {
      if (!b || typeof b !== 'object') continue;
      const addr = b.PlayAddr || b.play_addr || b.playAddr;
      if (!addr) continue;
      add(urlList(addr), addr.Width || addr.width, addr.Height || addr.height,
        b.Bitrate || b.bit_rate || b.bitrate, b.CodecType || b.codec_type || (b.is_bytevc1 ? 'bytevc1' : ''),
        addr.DataSize || addr.data_size, b.GearName || b.gear_name);
    }
    // The copy the player starts with (always watermark-free).
    const play = video.playAddr || video.play_addr || video.PlayAddrStruct;
    if (play) {
      const w = (play && play.Width) || video.width;
      const h = (play && play.Height) || video.height;
      add(urlList(play), w, h, video.bitrate, video.codecType || video.encodedType || '', play && play.DataSize, '');
    }
    return out;
  }

  function authorOf(item) {
    const a = item.author;
    if (typeof a === 'string') return a;
    if (a && typeof a === 'object') return str(a.uniqueId || a.unique_id || a.nickname || '');
    return str(item.authorUniqueId || '');
  }

  function coverKeys(video) {
    const keys = [];
    for (const k of ['cover', 'originCover', 'dynamicCover', 'reflowCover', 'zoomCover']) {
      const v = video[k];
      const u = typeof v === 'string' ? v : urlList(v)[0];
      const key = u ? fileKey(u) : '';
      if (key) keys.push(key);
    }
    return keys;
  }

  function coverUrl(video) {
    for (const k of ['cover', 'originCover', 'dynamicCover']) {
      const u = safeUrl(typeof video[k] === 'string' ? video[k] : urlList(video[k])[0]);
      if (u) return u;
    }
    return '';
  }

  function makeItem(node) {
    const video = node.video;
    const variants = variantsOf(video);
    if (!variants.length) return null;
    const keys = new Set();
    for (const v of variants) for (const u of v.urls) { const k = fileKey(u); if (k) keys.add(k); }
    return {
      id: str(node.id || node.aweme_id || ''),
      user: authorOf(node),
      duration: num(video.duration) > 1000 ? num(video.duration) / 1000 : num(video.duration),
      w: num(video.width),
      h: num(video.height),
      keys: [...keys],
      covers: coverKeys(video),
      cover: coverUrl(video),
      variants
    };
  }

  // A TikTok post: an id plus a "video" with its copies.
  function isPost(node) {
    const id = str(node.id || node.aweme_id || '');
    const v = node.video;
    return /^\d{8,25}$/.test(id) && v && typeof v === 'object' &&
      !!(v.playAddr || v.play_addr || v.PlayAddrStruct || Array.isArray(v.bitrateInfo) || Array.isArray(v.bit_rate));
  }

  // Every video in a piece of TikTok data.
  function collect(root) {
    const out = [];
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 60) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (isPost(node)) {
        const item = makeItem(node);
        if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
      }
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }

  // The sharpest copy: biggest picture first; at the same size H.264 (plays and
  // edits everywhere) before H.265; then the one carrying more detail.
  function rank(list) {
    return list.slice().sort((a, b) => {
      const pa = Math.min(a.w, a.h) || 0, pb = Math.min(b.w, b.h) || 0;
      if (pb !== pa) return pb - pa;
      if (a.h265 !== b.h265) return a.h265 ? 1 : -1;
      return (b.bitrate - a.bitrate) || (b.size - a.size);
    });
  }

  // Which known post is the one on screen.
  //   req: { id?, src?, poster?, duration? }
  function pick(items, req) {
    req = req || {};
    if (req.id) {
      const byId = items.filter((i) => i.id === req.id);
      if (byId.length) return byId[byId.length - 1];
    }
    const srcKey = req.src ? fileKey(req.src) : '';
    if (srcKey) {
      const bySrc = items.filter((i) => i.keys.includes(srcKey));
      if (bySrc.length) return bySrc[bySrc.length - 1];
    }
    const posterKey = req.poster ? fileKey(req.poster) : '';
    if (posterKey) {
      const byPoster = items.filter((i) => i.covers.includes(posterKey));
      if (byPoster.length) return byPoster[byPoster.length - 1];
    }
    return null;
  }

  function fileName(item, req) {
    const user = (item.user || (req && req.user) || 'tiktok').replace(/^@/, '');
    return `${user}_${item.id || (req && req.id) || 'video'}`;
  }

  // What the extension needs to save it: every copy, sharpest first.
  function result(item, req) {
    const list = item && rank(item.variants);
    if (!list || !list.length) return null;
    const b = list[0];
    return {
      copies: list.slice(0, 4).map((v) => ({ urls: v.urls, w: v.w || item.w, h: v.h || item.h, h265: v.h265 })),
      width: b.w || item.w,
      height: b.h || item.h,
      name: fileName(item, req)
    };
  }

  // Every known post for the gallery; on a profile page, only that account's.
  function listAll(items, path) {
    const m = str(path).match(/^\/@([^/?#]+)\/?$/);
    let who = m ? m[1] : '';
    try { who = decodeURIComponent(who); } catch (e) { /* keep raw */ }
    who = who.toLowerCase();
    return items
      .filter((i) => !who || i.user.toLowerCase() === who)
      .map((i) => { const r = result(i, {}); return r && Object.assign(r, { thumb: i.cover, duration: i.duration }); })
      .filter(Boolean);
  }

  // The post a link points to: { id, user }, or null. Short links (vm.tiktok.com/...) have no id yet.
  function parseLink(link) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(str(link)) ? link : `https://${link}`); } catch (e) { return null; }
    if (!/(^|\.)tiktok\.com$/i.test(u.hostname)) return null;
    u.protocol = 'https:';
    const m = u.pathname.match(/\/@([^/]*)\/(video|photo)\/(\d{8,25})/) || u.pathname.match(/\/(?:v|embed(?:\/v2)?|player\/v1)\/()()(\d{8,25})/);
    return { url: u.href, id: m ? m[3] : '', user: m ? m[1] : '', photo: !!(m && m[2] === 'photo') };
  }

  // Data TikTok puts in the page it serves (a post opened from a link).
  function pageData(doc) {
    const out = [];
    for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE', '__NEXT_DATA__']) {
      const el = doc.getElementById(id);
      if (!el || !el.textContent) continue;
      try { out.push(JSON.parse(el.textContent)); } catch (e) { /* not JSON */ }
    }
    return out;
  }

  // Same, from the HTML text of a TikTok page.
  function pageDataFromHtml(html) {
    const out = [];
    const re = /<script[^>]+id="(__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|__NEXT_DATA__)"[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(str(html)))) {
      try { out.push(JSON.parse(m[2])); } catch (e) { /* not JSON */ }
    }
    return out;
  }

  const api = { fileKey, collect, rank, pick, fileName, result, listAll, parseLink, pageData, pageDataFromHtml, safeUrl };
  globalThis.QISTT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
