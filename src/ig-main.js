/*
 * Quick Image Saver — Instagram helper. Runs in Instagram's own page context.
 *
 * Instagram plays videos from in-memory streams (blob: addresses), so the real
 * video file isn't on the <video> element. This helper:
 *   1. notes the video file addresses inside the data Instagram already loads
 *      (page data + its own network responses), so no extra requests are needed;
 *   2. if a post isn't known yet, asks Instagram's API for that one post.
 * It only reads data; it never changes how Instagram works.
 *
 * The extension's content script talks to it through two DOM events:
 *   "qis:ig-req"  { v, id, code?, pk?, story?, highlight?, duration?, aspect? }
 *                 or { v, id, photos: [addresses], code? } for the largest copy of photos
 *                 or { v, id, slides: 'count' | 'all', code } for every slide of a post
 *   "qis:ig-res"  { v, id, ack? , result? }
 */
(() => {
  'use strict';

  const V = 3; // raise this when the helper changes, so open tabs get the new one
  if (window.__qisIG === V) return;
  window.__qisIG = V;

  const APP_ID = '936619743392459'; // Instagram web app id (sent by instagram.com itself)
  const MAX_ENTRIES = 4000;
  const nativeFetch = window.fetch;

  const entries = new Map(); // key (pk or "code:XYZ") -> entry, oldest first
  const codeIndex = new Map(); // shortcode -> key
  const SAFE_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/i;
  const noop = () => {};

  // ---------- reading Instagram's data ----------
  const str = (v) => (v == null ? '' : String(v));
  const num = (v) => (Number.isFinite(+v) ? +v : 0);

  function thumbOf(o) {
    const c = o.image_versions2 && Array.isArray(o.image_versions2.candidates) ? o.image_versions2.candidates.filter((x) => x && x.url) : [];
    const fit = c.filter((x) => num(x.width) >= 240).sort((a, b) => a.width - b.width)[0] || c[0];
    return str((fit && fit.url) || o.thumbnail_src || o.display_url || '');
  }

  function makeEntry(o) {
    const pk = str(o.pk || (o.id != null && String(o.id).split('_')[0]) || '');
    const code = str(o.code || o.shortcode || '');
    let versions = [];
    if (Array.isArray(o.video_versions)) {
      versions = o.video_versions
        .filter((v) => v && typeof v.url === 'string')
        .map((v) => ({ url: v.url, w: num(v.width), h: num(v.height) }));
    } else if (typeof o.video_url === 'string') {
      const d = o.dimensions || {};
      versions = [{ url: o.video_url, w: num(d.width), h: num(d.height) }];
    }
    const owner = o.user || o.owner || {};
    const d = o.dimensions || {};
    // The full quality list (DASH): sharper copies, stored as separate picture + sound streams.
    let dash = '';
    if (typeof o.video_dash_manifest === 'string') dash = o.video_dash_manifest;
    else if (o.dash_info && typeof o.dash_info.video_dash_manifest === 'string') dash = o.dash_info.video_dash_manifest;
    const e = {
      pk,
      code,
      user: str(owner.username || ''),
      duration: num(o.video_duration),
      w: num(o.original_width || d.width),
      h: num(o.original_height || d.height),
      versions,
      dash,
      thumb: thumbOf(o),
      children: null
    };
    let kids = null;
    if (Array.isArray(o.carousel_media)) kids = o.carousel_media;
    else if (o.edge_sidecar_to_children && Array.isArray(o.edge_sidecar_to_children.edges)) {
      kids = o.edge_sidecar_to_children.edges.map((x) => x && x.node).filter(Boolean);
    }
    if (kids) {
      e.children = kids.map((k, i) => {
        const c = makeEntry(k);
        c.parentCode = code;
        c.index = i;
        c.count = kids.length;
        if (!c.user) c.user = e.user;
        return c;
      });
    }
    return e;
  }

  // Photos: Instagram lists every size of a photo, all with the same file name. The page
  // shows one that fits your screen; this remembers the largest. file name -> { url, w, h }
  const photos = new Map();
  const photoKey = (url) => {
    try { return new URL(url, location.href).pathname.split('/').pop().replace(/\.\w+$/, ''); } catch (err) { return ''; }
  };
  function photoCopies(o) {
    const list = [];
    const from = (c) => { if (c && typeof (c.url || c.src) === 'string') list.push({ url: c.url || c.src, w: num(c.width || c.config_width), h: num(c.height || c.config_height) }); };
    if (o.image_versions2 && Array.isArray(o.image_versions2.candidates)) o.image_versions2.candidates.forEach(from);
    if (Array.isArray(o.display_resources)) o.display_resources.forEach(from);
    if (typeof o.display_url === 'string') { const d = o.dimensions || {}; from({ url: o.display_url, width: d.width, height: d.height }); }
    if (o.hd_profile_pic_url_info) from(o.hd_profile_pic_url_info);
    if (typeof o.profile_pic_url_hd === 'string') from({ url: o.profile_pic_url_hd, width: 320, height: 320 });
    return list;
  }
  function largestOf(o) {
    let best = null;
    for (const c of photoCopies(o)) {
      try { if (!SAFE_HOST.test(new URL(c.url, location.href).hostname)) continue; } catch (err) { continue; }
      if (!best || c.w * c.h > best.w * best.h) best = c;
    }
    return best;
  }
  function notePhotos(o) {
    for (const c of photoCopies(o)) {
      const key = photoKey(c.url);
      if (!key) continue;
      const had = photos.get(key);
      photos.delete(key);
      photos.set(key, had && had.w * had.h > c.w * c.h ? had : c);
    }
    while (photos.size > MAX_ENTRIES) photos.delete(photos.keys().next().value);
  }

  async function largestPhotos(req) {
    const urls = req.photos.slice(0, 2000).map(str);
    const find = () => {
      const out = {};
      for (const url of urls) {
        const p = photos.get(photoKey(url));
        if (p && SAFE_HOST.test(new URL(p.url, location.href).hostname)) out[url] = p.url;
      }
      return out;
    };
    let found = find();
    if (!Object.keys(found).length && req.code) { // not loaded yet: ask for that one post
      await fetchPost(codeToPk(req.code));
      found = find();
    }
    return { photos: found };
  }

  // Posts with several slides, photos included. shortcode -> { user, code, total, slides }
  const albums = new Map();
  const several = new Map(); // shortcode -> does this post have several slides?
  function noteKind(o) {
    const code = str(o.code || o.shortcode);
    if (!code) return;
    const many = num(o.media_type) === 8 || num(o.carousel_media_count) > 1 || /Sidecar/.test(str(o.__typename)) || !!o.carousel_media || !!o.edge_sidecar_to_children;
    if (!many && !o.media_type && !o.__typename) return; // can't tell
    several.delete(code);
    several.set(code, many);
    while (several.size > MAX_ENTRIES) several.delete(several.keys().next().value);
  }
  function noteAlbum(o, e) {
    if (!e.code || !e.children || !e.children.length) return;
    const nodes = Array.isArray(o.carousel_media) ? o.carousel_media : o.edge_sidecar_to_children.edges.map((x) => x && x.node).filter(Boolean);
    const had = albums.get(e.code);
    const album = {
      user: e.user || (had && had.user) || '',
      code: e.code,
      total: Math.max(nodes.length, num(o.carousel_media_count)),
      slides: nodes.map((n, i) => ({ item: e.children[i], photo: largestOf(n) }))
    };
    if (had && had.slides.length > album.slides.length) return; // Instagram sometimes sends only the first few
    albums.delete(e.code);
    albums.set(e.code, album);
    while (albums.size > MAX_ENTRIES) albums.delete(albums.keys().next().value);
  }

  const expired = (url) => { // Instagram's file addresses carry their own end date
    try { const t = parseInt(new URL(url).searchParams.get('oe'), 16); return t > 0 && t * 1000 < Date.now(); } catch (err) { return false; }
  };

  function albumFiles(album) {
    return album.slides.map(({ item, photo }, i) => {
      const name = `${album.user || 'instagram'}_${album.code}_${i + 1}`;
      if (isVid(item)) {
        const b = bestUrl(item);
        if (b || item.dash) return { kind: 'video', name, url: b ? b.url : '', width: b ? b.w : 0, height: b ? b.h : 0, dash: item.dash || '' };
      }
      return { kind: 'image', name, url: photo ? photo.url : '' };
    });
  }

  async function slidesOf(req) {
    const code = str(req.code);
    let album = albums.get(code);
    if (req.slides === 'count') {
      // several: true, false, or null when this post isn't known yet
      return { count: album ? album.total : 0, several: album ? album.total > 1 : several.has(code) ? several.get(code) : null };
    }
    const good = (a) => a && a.slides.length >= a.total && albumFiles(a).every((f) => (f.url || f.dash) && !expired(f.url));
    if (!good(album)) {
      await fetchPost(codeToPk(code));
      album = albums.get(code);
    }
    if (!album) return { error: 'Couldn’t find this post’s slides — open the post and try again' };
    return { files: albumFiles(album), total: album.total };
  }

  const isVid = (x) => x.versions.length > 0 || !!x.dash;
  const hasVideo = (e) => !!e && (isVid(e) || (!!e.children && e.children.some(isVid)));

  function merge(prev, e) {
    if (!prev) return e;
    const out = Object.assign({}, prev);
    for (const k of Object.keys(e)) {
      const v = e[k];
      if (k === 'versions') { if (v.length) out.versions = v; continue; } // newest addresses win (they expire)
      if (k === 'dash') { if (v) out.dash = v; continue; }
      if (k === 'children') { if (v && v.length) out.children = v; continue; }
      const empty = out[k] == null || out[k] === '' || out[k] === 0;
      if (empty && v != null && v !== '' && v !== 0) out[k] = v;
    }
    return out;
  }

  function record(e) {
    if (!hasVideo(e) || (!e.pk && !e.code)) return;
    const key = e.pk || 'code:' + e.code;
    const prev = entries.get(key);
    entries.delete(key); // re-insert so the newest data sits last
    const next = merge(prev, e);
    next.pages = ((prev && prev.pages) || []).filter((p) => p !== location.pathname).slice(-9).concat(location.pathname);
    entries.set(key, next);
    if (e.code) codeIndex.set(e.code, key);
    if (e.children) {
      for (const c of e.children) if (isVid(c) && c.pk) record(c);
    }
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }

  function scan(node, depth) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) scan(node[i], depth + 1);
      return;
    }
    if (Array.isArray(node.video_versions) || Array.isArray(node.carousel_media) || node.edge_sidecar_to_children ||
        (typeof node.video_url === 'string' && node.shortcode)) {
      try { const e = makeEntry(node); noteAlbum(node, e); record(e); } catch (err) { /* ignore odd shapes */ }
    }
    if (node.image_versions2 || node.display_url || node.display_resources || node.hd_profile_pic_url_info || node.profile_pic_url_hd) {
      try { noteKind(node); notePhotos(node); } catch (err) { /* ignore odd shapes */ }
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') scan(v, depth + 1);
    }
  }

  function scanText(text) {
    if (typeof text !== 'string' || !/video_versions|video_url|image_versions2|display_url|profile_pic_url_hd|hd_profile_pic/.test(text)) return;
    text = text.replace(/^\s*for\s*\(;;\);/, '');
    try { scan(JSON.parse(text), 0); return; } catch (err) { /* maybe several JSON documents */ }
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (t[0] !== '{' && t[0] !== '[') continue;
      try { scan(JSON.parse(t), 0); } catch (err) { /* skip */ }
    }
  }

  const scannedScripts = new WeakSet();
  function scanPageData() {
    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (const s of scripts) {
      if (scannedScripts.has(s)) continue;
      scannedScripts.add(s);
      scanText(s.textContent);
    }
  }

  // Watch Instagram's own data requests (read-only copies of the responses).
  const isDataUrl = (url) => /\/(graphql|api)\//.test(url) || /\/api\/graphql/.test(url) || /[?&]__a=1/.test(url);

  try {
    window.fetch = function (input, init) {
      const p = nativeFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || str(input);
        if (isDataUrl(url)) {
          p.then((res) => {
            try { res.clone().text().then(scanText, noop); } catch (err) { /* ignore */ }
          }, noop);
        }
      } catch (err) { /* never interfere */ }
      return p;
    };
  } catch (err) { /* ignore */ }

  try {
    const XHR = XMLHttpRequest.prototype;
    const open = XHR.open;
    const send = XHR.send;
    const urls = new WeakMap();
    const onLoad = function () {
      try {
        const t = this.responseType;
        if (t === '' || t === 'text') scanText(this.responseText);
        else if (t === 'json') scan(this.response, 0);
      } catch (err) { /* ignore */ }
    };
    XHR.open = function (method, url) {
      try { urls.set(this, str(url)); } catch (err) { /* ignore */ }
      return open.apply(this, arguments);
    };
    XHR.send = function () {
      try { if (isDataUrl(urls.get(this) || '')) this.addEventListener('load', onLoad); } catch (err) { /* ignore */ }
      return send.apply(this, arguments);
    };
  } catch (err) { /* ignore */ }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPageData, { once: true });
  else scanPageData();

  // ---------- asking Instagram for one post ----------
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function codeToPk(code) {
    if (!code || typeof BigInt !== 'function') return '';
    let id = BigInt(0);
    for (const ch of code.slice(0, 11)) {
      const i = ALPHABET.indexOf(ch);
      if (i < 0) return '';
      id = id * BigInt(64) + BigInt(i);
    }
    return id.toString();
  }

  async function getJson(path) {
    try {
      const res = await nativeFetch.call(window, path, {
        credentials: 'include',
        headers: { 'X-IG-App-ID': APP_ID, 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      return null;
    }
  }

  async function fetchPost(pk) {
    if (!/^\d+$/.test(pk)) return;
    const data = await getJson(`/api/v1/media/${pk}/info/`);
    if (data) scan(data, 0);
  }

  async function fetchHighlight(id) {
    if (!/^\d+$/.test(id)) return;
    const data = await getJson(`/api/v1/feed/reels_media/?reel_ids=highlight%3A${id}`);
    if (data) scan(data, 0);
  }

  // ---------- picking the right video ----------
  function lookup(req) {
    if (req.pk && entries.has(req.pk)) return entries.get(req.pk);
    if (req.code) {
      const key = codeIndex.get(req.code);
      if (key && entries.has(key)) return entries.get(key);
      const pk = codeToPk(req.code);
      if (pk && entries.has(pk)) return entries.get(pk);
    }
    return null;
  }

  function closeness(item, req) {
    let score = 0;
    if (req.duration > 0 && item.duration > 0) score += Math.abs(item.duration - req.duration);
    else score += 0.5;
    const a = item.w && item.h ? item.w / item.h : 0;
    if (req.aspect > 0 && a > 0) score += Math.abs(a - req.aspect) * 2;
    return score;
  }

  function pickInside(entry, req) {
    const vids = entry.children ? entry.children.filter(isVid) : [];
    if (!vids.length) return isVid(entry) ? entry : null;
    if (vids.length === 1) return vids[0];
    if (Number.isInteger(req.index)) {
      const byIndex = vids.find((c) => c.index === req.index);
      if (byIndex) return byIndex;
    }
    return vids.reduce((best, c) => (closeness(c, req) < closeness(best, req) ? c : best));
  }

  // Last resort: the cached video whose length matches what's playing.
  function matchByLength(req) {
    if (!(req.duration > 0)) return null;
    let best = null;
    let bestScore = Infinity;
    for (const e of entries.values()) { // newest last, so ties go to what loaded most recently
      if (!isVid(e) || !(e.duration > 0)) continue;
      const diff = Math.abs(e.duration - req.duration);
      if (diff > 0.35) continue;
      const score = closeness(e, req);
      if (score <= bestScore) { best = e; bestScore = score; }
    }
    return best;
  }

  function bestUrl(item) {
    const list = item.versions.slice().sort((a, b) => b.w * b.h - a.w * a.h);
    for (const v of list) {
      try {
        const u = new URL(v.url, location.href);
        if (u.protocol === 'https:' && SAFE_HOST.test(u.hostname)) return { url: u.href, w: v.w, h: v.h };
      } catch (err) { /* skip */ }
    }
    return null;
  }

  function fileName(item, req) {
    const user = item.user || 'instagram';
    if (req.story) return `${user}_story_${item.pk || req.pk || 'video'}`;
    const code = item.parentCode || item.code || req.code || item.pk;
    const part = item.parentCode && item.count > 1 ? `_${item.index + 1}` : '';
    return `${user}_${code}${part}`;
  }

  // Every video for the gallery: those loaded on this page (or all, if there are none).
  function list() {
    const all = [...entries.values()].filter((e) => !e.parentCode); // slides come with their post
    const here = all.filter((e) => e.pages && e.pages.includes(location.pathname));
    const story = /^\/stories\//.test(location.pathname);
    const out = [];
    for (const e of here.length ? here : all) {
      for (const v of e.children ? e.children.filter(isVid) : isVid(e) ? [e] : []) {
        const b = bestUrl(v);
        if (!b && !v.dash) continue;
        out.push({
          url: b ? b.url : '', width: (b && b.w) || v.w, height: (b && b.h) || v.h, dash: v.dash || '',
          name: fileName(v, { story }), thumb: v.thumb || e.thumb, duration: v.duration
        });
      }
    }
    return out;
  }

  async function resolve(req) {
    scanPageData();
    if (req.list) return { list: list() };
    if (Array.isArray(req.photos)) return largestPhotos(req);
    if (req.slides) return slidesOf(req);
    let entry = lookup(req);
    if (!hasVideo(entry)) {
      if (req.highlight) await fetchHighlight(req.highlight);
      else await fetchPost(req.pk || codeToPk(req.code));
      entry = lookup(req);
    }
    let item = entry ? pickInside(entry, req) : null;
    if (!item) item = matchByLength(req);
    if (!item) return { error: 'Couldn’t find this video — open the post and try again' };
    const best = bestUrl(item);
    if (!best && !item.dash) return { error: 'Couldn’t find this video’s file' };
    return {
      url: best ? best.url : '',
      width: best ? best.w : 0,
      height: best ? best.h : 0,
      dash: item.dash || '',
      name: fileName(item, req)
    };
  }

  document.addEventListener('qis:ig-req', (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (err) { return; }
    if (!req || req.v !== V || !req.id) return;
    const reply = (body) => document.dispatchEvent(new CustomEvent('qis:ig-res', {
      detail: JSON.stringify(Object.assign({ v: V, id: req.id }, body))
    }));
    reply({ ack: true }); // tells the extension a helper is here (sent synchronously)
    resolve(req).then(
      (result) => reply({ result }),
      (err) => reply({ result: { error: str(err && err.message) || 'Something went wrong' } })
    );
  });
})();
