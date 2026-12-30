/*
 * Quick Image Saver — background service worker.
 * Picks the best candidate URL (checking guesses with the server first) and
 * hands it to the browser's download manager — no "Save as" dialog.
 * Also turns downloaded WebP/AVIF/HEIC/GIF pictures into JPGs (src/autojpg.js).
 */
'use strict';

importScripts('resolve.js', 'xvideo.js', 'ttvideo.js', 'imagesize.js', 'samephoto.js');
const QIS = globalThis.QIS;
const QISX = globalThis.QISX;
const QISTT = globalThis.QISTT;
const QISSIZE = globalThis.QISSIZE;
const QISSAME = globalThis.QISSAME;

const DEFAULTS = { hoverButton: true, altClick: true, buttonPosition: 'outside', folder: '', perSite: false, autoUpdate: true, convertJpg: true, stripMeta: true };

// Prefer original JPG/PNG/GIF over CDN-converted formats when the server offers a choice.
const ACCEPT = 'image/png,image/jpeg,image/gif,image/*;q=0.9,*/*;q=0.8';

const MEDIA_EXT_RE = /\.(jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|bmp|svg|tiff?|heic|heif|ico|mp4|m4v|webm|mov|ogv)$/i;
const TYPE_EXT = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/png': 'png', 'image/apng': 'png',
  'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg',
  'image/bmp': 'bmp', 'image/x-ms-bmp': 'bmp', 'image/tiff': 'tif', 'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico', 'image/heic': 'heic', 'image/heif': 'heif',
  'video/mp4': 'mp4', 'video/x-m4v': 'm4v', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv'
};
const SAME_EXT = { jpg: ['jpg', 'jpeg', 'jfif', 'pjpeg'], tif: ['tif', 'tiff'], png: ['png', 'apng'], mp4: ['mp4', 'm4v'] };

// ---------- checking candidates ----------
async function probe(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 7000);
  const base = { credentials: 'include', redirect: 'follow', signal: ctl.signal, cache: 'no-cache' };
  try {
    let res = await fetch(url, { ...base, method: 'HEAD', headers: { Accept: ACCEPT } });
    if (!res.ok && [400, 403, 405, 501].includes(res.status)) {
      // Some servers refuse HEAD; ask for a single byte instead.
      res = await fetch(url, { ...base, method: 'GET', headers: { Accept: ACCEPT, Range: 'bytes=0-0' } });
      try { res.body && res.body.cancel(); } catch (e) { /* ignore */ }
    }
    return {
      ok: res.ok,
      status: res.status,
      type: (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(),
      finalUrl: res.url || url
    };
  } catch (e) {
    return { ok: false, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

function isMediaResponse(p, url) {
  if (!p.ok) return false;
  if (p.type.startsWith('image/') || p.type.startsWith('video/')) return true;
  const path = safePath(url);
  if ((!p.type || p.type.includes('octet-stream')) && MEDIA_EXT_RE.test(path)) return true;
  return false;
}

function safePath(url) {
  try { return new URL(url).pathname; } catch (e) { return ''; }
}

// Copy a GIF exactly. A CDN that is offered JPEG/PNG/WebP will hand back a still
// (or a recompressed animation); asking for the GIF and checking its file header
// keeps every frame.
async function fetchExactGif(url) {
  saveJobs++;
  try {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ target: 'qis-offscreen', type: 'exact-gif', url });
    if (!res || typeof res !== 'object') return { network: true };
    if (res.ok && res.url) return { exact: true, url: res.url, type: 'image/gif', sourceUrl: url };
    if (res.tooBig) return { tooBig: true };
    if (res.network) return { network: true };
    return null;
  } catch (e) {
    return { network: true };
  } finally {
    saveJobs--;
    scheduleOffscreenClose();
  }
}

// Look at one copy of a picture: does it exist, what is it, and how big is it really?
// Reads only the start of the file, up to where the size is written.
async function measure(c) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  const out = { url: c.url, verify: !!c.verify, ok: false, type: '', w: 0, h: 0, bytes: 0 };
  try {
    const opts = { credentials: 'include', redirect: 'follow', signal: ctl.signal, cache: 'no-cache' };
    let res = await fetch(c.url, { ...opts, headers: { Accept: ACCEPT, Range: 'bytes=0-262143' } });
    if (!res.ok && [400, 403, 405, 416, 501].includes(res.status)) { // some servers don't do partial files
      try { res.body && res.body.cancel(); } catch (e) { /* ignore */ }
      res = await fetch(c.url, { ...opts, headers: { Accept: ACCEPT } });
    }
    out.type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    out.ok = isMediaResponse({ ok: res.ok, type: out.type }, c.url);
    const total = (res.headers.get('content-range') || '').match(/\/(\d+)$/);
    out.bytes = +(total ? total[1] : res.headers.get('content-length')) || 0;
    if (!out.ok || !res.body) return out;
    const reader = res.body.getReader();
    let buf = new Uint8Array(0);
    let looked = 0;
    while (buf.length < 1048576) {
      const { done, value } = await reader.read();
      if (value) {
        const next = new Uint8Array(buf.length + value.length);
        next.set(buf); next.set(value, buf.length);
        buf = next;
      }
      if (done || buf.length - looked > 16384 || !looked) {
        looked = buf.length;
        const s = QISSIZE.imageSize(buf);
        if (s) { out.w = s.w; out.h = s.h; break; }
      }
      if (done) break;
    }
    reader.cancel().catch(() => {});
  } catch (e) { /* unreachable or too slow: the others decide */ } finally {
    clearTimeout(timer);
  }
  return out;
}

// Which copy to save. For pictures: measure every copy we know of, all at once, and
// take the one with the most pixels. GIFs, videos and anything that can't be measured
// go through the list in order instead (chooseInOrder).
async function choose(candidates, kind) {
  const list = [];
  for (const c of candidates) {
    if (c && typeof c.url === 'string' && /^(https?:|data:image\/)/i.test(c.url) && !list.some((x) => x.url === c.url)) list.push(c);
  }
  const moving = (u) => QIS.isGifUrl(u) || /^data:image\/gif/i.test(u) || /\.(mp4|webm|mov|m4v)$/i.test(safePath(u));
  if (kind !== 'video' && list.length && !list.some((c) => moving(c.url))) {
    const copies = await Promise.all(list.map(measure));
    const good = copies.filter((c) => c.ok);
    if (!good.some((c) => c.type === 'image/gif' || c.type.startsWith('video/'))) {
      const best = good.find((c) => c.type === 'image/svg+xml') || QISSIZE.largest(good); // SVG is sharp at any size
      if (best) return { url: best.url, type: best.type, sourceUrl: best.url, w: best.w, h: best.h };
    }
  }
  return chooseInOrder(candidates);
}

async function chooseInOrder(candidates) {
  let fallback = null;
  const seen = new Set();
  for (const c of candidates) {
    if (!c || typeof c.url !== 'string' || seen.has(c.url)) continue;
    seen.add(c.url);
    if (c.url.startsWith('data:')) {
      return { url: c.url, type: (c.url.match(/^data:([^;,]+)/) || [])[1] || '', sourceUrl: c.url };
    }
    if (!/^https?:/i.test(c.url)) continue;

    if (QIS.isGifUrl(c.url)) {
      const got = await fetchExactGif(c.url);
      if (got && got.exact) return got;
      if (got && got.tooBig) return { url: c.url, type: 'image/gif', directGif: true, sourceUrl: c.url };
      // Not a GIF body. Keep looking for the real file; remember the page's own URL last.
      if (!c.verify && !fallback) {
        if (got && got.network) fallback = { url: c.url, type: 'image/gif', directGif: true, sourceUrl: c.url };
        else {
          const p = await probe(c.url);
          if (p.networkError) fallback = { url: c.url, type: 'image/gif', directGif: true, sourceUrl: c.url };
          else if (isMediaResponse(p, c.url)) fallback = { url: c.url, type: p.type, sourceUrl: c.url };
        }
      }
      continue;
    }

    const p = await probe(c.url);
    if (p.type === 'image/gif') {
      const got = await fetchExactGif(c.url);
      if (got && got.exact) return got;
      if (got && got.tooBig) return { url: c.url, type: 'image/gif', directGif: true, sourceUrl: c.url };
      if (!(got && got.network)) continue;
    }
    if (isMediaResponse(p, c.url)) return { url: c.url, type: p.type, sourceUrl: c.url };
    if (!c.verify && !fallback) fallback = { url: c.url, type: '', sourceUrl: c.url };
    if (!c.verify && p.networkError) return { url: c.url, type: '', sourceUrl: c.url };
  }
  return fallback;
}

// The same photo is often on the page a second time, bigger and under an unrelated
// address: a hidden full-screen viewer, a background, the link-preview picture.
// Compare the picture being saved with the page's others and add the addresses of
// every copy that shows the same photo; choose() then measures them all.
async function withOtherCopies(candidates, shown, others) {
  if (!shown || !shown.url || !Array.isArray(others) || !others.length) return candidates;
  const queue = QISSAME.worthComparing(shown, others, QIS.isGifUrl, 60);
  if (!queue.length) return candidates;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000); // whatever was found by then counts
  const extra = [];
  try {
    const mine = await QISSAME.dotsOf(shown.url, ctl.signal);
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (queue.length && !ctl.signal.aborted) {
        const o = queue.shift();
        try {
          if (QISSAME.samePhoto(mine, await QISSAME.dotsOf(o.thumb, ctl.signal))) extra.push(...o.candidates);
        } catch (e) { /* can't compare this one */ }
      }
    }));
  } catch (e) { /* can't read the picture itself: save it the usual way */ } finally {
    clearTimeout(timer);
  }
  const out = [...candidates];
  for (const c of extra) if (!out.some((x) => x.url === c.url)) out.push({ url: c.url, verify: true });
  return out.slice(0, 40);
}

// ---------- file names ----------
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function cleanSegment(s, max) {
  s = String(s || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*~]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (s.length > max) s = s.slice(0, max).replace(/[\s.]+$/g, '');
  if (RESERVED.test(s)) s = '_' + s;
  return s;
}

function buildFilename(url, type, hint, kind) {
  const isVideo = kind === 'video' || /^video\//.test(type);
  let name = isVideo ? 'video' : 'image';
  let ext = '';
  if (url.startsWith('data:')) {
    name = 'image-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  } else {
    try {
      const u = new URL(url);
      let seg = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
      try { seg = decodeURIComponent(seg); } catch (e) { /* keep raw */ }
      seg = seg.replace(/:[a-z]+$/i, ''); // twitter-style ":large"
      seg = seg.replace(/=[\w-]+$/, '');  // google-style "=s0"
      const m = seg.match(/^(.*)\.([a-z0-9]{2,5})$/i);
      if (m && MEDIA_EXT_RE.test('.' + m[2])) { name = m[1]; ext = m[2].toLowerCase(); }
      else name = seg;
      if (!ext) {
        const f = (u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
        if (/^(jpe?g|png|gif|webp|avif)$/.test(f)) ext = f.replace('jpeg', 'jpg');
      }
    } catch (e) { /* keep defaults */ }
  }
  const typeExt = TYPE_EXT[type];
  if (typeExt) {
    const same = SAME_EXT[typeExt] || [typeExt];
    if (!same.includes(ext)) ext = typeExt; // name the file for what it really is
  }
  if (!ext) ext = isVideo ? 'mp4' : 'jpg';
  if (hint) name = hint; // e.g. "natgeo_C9xYz12AbCd" for Instagram
  name = cleanSegment(name, 120) || (isVideo ? 'video' : 'image');
  return `${name}.${ext}`;
}

function folderFor(settings, pageUrl) {
  const parts = String(settings.folder || '')
    .split(/[\\/]+/)
    .map((p) => cleanSegment(p, 60))
    .filter(Boolean);
  if (settings.perSite && pageUrl) {
    try {
      const h = new URL(pageUrl).hostname.replace(/^www\./, '');
      if (h) parts.push(cleanSegment(h, 60));
    } catch (e) { /* ignore */ }
  }
  if (settings.subfolder) { // set for one batch in the gallery
    parts.push(...String(settings.subfolder).split(/[\\/]+/).map((p) => cleanSegment(p, 60)).filter(Boolean));
  }
  return parts.join('/');
}

// ---------- downloading ----------
async function download(url, filename, kind) {
  const opts = { url, conflictAction: 'uniquify', saveAs: false };
  if (/^https?:/i.test(url)) {
    // image/gif only — listing JPEG or PNG ahead of it makes CDNs return a still frame.
    if (kind === 'gif' || QIS.isGifUrl(url)) opts.headers = [{ name: 'Accept', value: 'image/gif' }];
    else if (kind !== 'video') opts.headers = [{ name: 'Accept', value: ACCEPT }];
  }
  try {
    return await chrome.downloads.download({ ...opts, filename });
  } catch (e) {
    // If the name was rejected for any reason, let the browser pick one.
    return await chrome.downloads.download(opts);
  }
}

let counting = Promise.resolve(); // one at a time, so saves finishing together are all counted
function bumpCount(n) {
  counting = counting.then(async () => {
    const { savedCount = 0 } = await chrome.storage.local.get({ savedCount: 0 });
    await chrome.storage.local.set({ savedCount: savedCount + n });
  }).catch(() => {});
  return counting;
}

async function saveOne(candidates, pageUrl, settings, seen, opts) {
  opts = opts || {};
  const kind = opts.kind === 'video' ? 'video' : 'image';
  const list = Array.isArray(candidates) ? candidates : [];
  const pick = await choose(list, kind);
  if (!pick) return { ok: false, error: `Could not find a downloadable ${kind} here` };
  const savedUrl = pick.sourceUrl || pick.url;
  if (seen) {
    if (seen.has(savedUrl)) return { ok: true, duplicate: true };
    seen.add(savedUrl);
  }
  const gifSave = !!(pick.exact || pick.directGif || pick.type === 'image/gif');
  const hint = (typeof opts.name === 'string' && opts.name) || (gifSave ? QIS.gifFileName(list, savedUrl) : '');
  const file = buildFilename(savedUrl, pick.type, hint, gifSave ? 'image' : kind);
  const folder = folderFor(settings, pageUrl);
  const id = await download(pick.url, folder ? `${folder}/${file}` : file, gifSave ? 'gif' : kind);
  if (pick.exact) pendingBlobs.set(id, pick.url);
  return { ok: true, filename: file, url: savedUrl, quality: gifSave ? 'original' : pick.w ? `${pick.w} × ${pick.h}` : undefined };
}

// 2.0.1: files go straight into Downloads. Earlier versions stored a "Saved Images"
// folder in the settings, so clear it once; a folder chosen after this is kept.
const folderMoved = (async () => {
  const { straightToDownloads } = await chrome.storage.local.get({ straightToDownloads: false });
  if (straightToDownloads) return;
  await chrome.storage.sync.set({ folder: '', perSite: false });
  await chrome.storage.local.set({ straightToDownloads: true });
})().catch(() => {});

async function getSettings() {
  await folderMoved;
  return chrome.storage.sync.get(DEFAULTS);
}

// ---------- best-quality videos ----------
// Instagram keeps its sharpest copies as separate picture + sound streams.
// A hidden helper page (offscreen/) picks the best copy and joins the streams.
const OFFSCREEN_URL = 'offscreen/offscreen.html';
let creatingOffscreen = null;
let saveJobs = 0; // video joins and exact GIF copies still in progress
let closeTimer = 0;
const pendingBlobs = new Map(); // download id -> blob address to free when done

async function ensureOffscreen() {
  if (chrome.runtime.getContexts) {
    const found = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    });
    if (found.length) return;
  } else if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) {
    return;
  }
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['BLOBS'],
      justification: 'Keep original GIF bytes, join Instagram video and sound into one file, add the username to story videos, and convert downloaded WebP/AVIF/HEIC/GIF pictures to JPG'
    }).finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

function scheduleOffscreenClose() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    if (saveJobs || pendingBlobs.size) return;
    chrome.offscreen.closeDocument().catch(() => {});
  }, 30000);
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state || !pendingBlobs.has(delta.id)) return;
  if (delta.state.current !== 'complete' && delta.state.current !== 'interrupted') return;
  const url = pendingBlobs.get(delta.id);
  pendingBlobs.delete(delta.id);
  chrome.runtime.sendMessage({ target: 'qis-offscreen', type: 'revoke', url }).catch(() => {});
  scheduleOffscreenClose();
});

const qualityLabel = (w, h) => (w && h ? `${Math.min(w, h)}p` : '');

// ---------- TikTok videos ----------
// TikTok's file servers refuse requests that don't say they come from
// tiktok.com. A rule adds that (Referer: https://www.tiktok.com/) to the
// extension's own requests to TikTok's servers, never to anything a tab loads.
const TT_RULE_ID = 9101;
const TT_DOMAINS = ['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'tiktokv.com', 'tiktokv.us', 'tiktokv.eu', 'byteoversea.com', 'ibytedtos.com', 'muscdn.com'];
let ttRuleReady = null;
function ensureTikTokRule() {
  if (!ttRuleReady) {
    ttRuleReady = chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [TT_RULE_ID],
      addRules: [{
        id: TT_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.tiktok.com/' }]
        },
        condition: {
          requestDomains: TT_DOMAINS,
          tabIds: [chrome.tabs.TAB_ID_NONE],
          resourceTypes: ['xmlhttprequest', 'media', 'other']
        }
      }]
    }).catch(() => { ttRuleReady = null; });
  }
  return ttRuleReady;
}

async function saveTikTok(msg, settings, pageUrl) {
  const copies = (Array.isArray(msg.video.tiktok) ? msg.video.tiktok : []).filter((c) => c && Array.isArray(c.urls) && c.urls.length).slice(0, 4);
  if (!copies.length) return { ok: false, error: 'Couldn’t find this TikTok’s video file' };
  const file = `${cleanSegment(msg.name || '', 120) || 'tiktok_video'}.mp4`;
  const folder = folderFor(settings, pageUrl);
  const target = folder ? `${folder}/${file}` : file;
  await ensureTikTokRule();
  saveJobs++;
  try {
    await ensureOffscreen();
    const got = await chrome.runtime.sendMessage({ target: 'qis-offscreen', type: 'fetch-video', copies });
    if (got && got.url) {
      const id = await download(got.url, target, 'video');
      pendingBlobs.set(id, got.url);
      return { ok: true, filename: file, quality: qualityLabel(got.w, got.h) };
    }
  } catch (e) {
    /* fall back to a plain download below */
  } finally {
    saveJobs--;
    scheduleOffscreenClose();
  }
  // Last try: let the browser download the sharpest copy itself.
  const first = copies[0];
  await download(first.urls[0], target, 'video');
  return { ok: true, filename: file, quality: qualityLabel(first.w, first.h) };
}

// A pasted TikTok link. First read the post's page quietly; if TikTok answers
// with a check page instead, open the post in a muted background tab (where its
// own page works normally), read it there and close the tab again.
async function saveTikTokLink(link) {
  const ask = QISTT.parseLink(link);
  if (!ask) return { ok: false, error: 'That isn’t a TikTok link' };
  await ensureTikTokRule();
  let post = null;
  let photo = ask.photo;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    try {
      const res = await fetch(ask.url, { credentials: 'include', signal: ctl.signal });
      const end = QISTT.parseLink(res.url); // short links lead to the real address
      if (end && end.id) { ask.id = end.id; ask.user = end.user; ask.url = end.url; photo = photo || end.photo; }
      if (res.ok && ask.id) {
        const known = QISTT.pageDataFromHtml(await res.text()).flatMap((d) => QISTT.collect(d));
        post = QISTT.result(QISTT.pick(known, { id: ask.id }), ask);
      }
    } finally { clearTimeout(timer); }
  } catch (e) { /* try the tab */ }
  if (!post && !photo) post = await readTikTokInTab(ask);
  if (!post) {
    return { ok: false, error: photo ? 'That’s a photo post: open it, then use “Choose images & videos”' : 'Couldn’t get that TikTok. Check that it’s public and still up' };
  }
  const res = await saveTikTok({ name: post.name, video: { tiktok: post.copies } }, await getSettings(), 'https://www.tiktok.com/');
  if (res.ok) bumpCount(1);
  return res;
}

async function readTikTokInTab(ask) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url: ask.url, active: false });
    chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1000));
      const got = await chrome.tabs.sendMessage(tab.id, { type: 'tiktok-post', id: ask.id }, { frameId: 0 }).catch(() => null);
      if (got && Array.isArray(got.copies) && got.copies.length) return got;
    }
  } catch (e) { /* not found */ } finally {
    if (tab) chrome.tabs.remove(tab.id).catch(() => {});
  }
  return null;
}

// ---------- the gallery ----------
async function openGallery(tab) {
  if (!tab || tab.id == null) return;
  // while the page is still in front, let it load everything (hidden pages don't)
  await heal(tab.id);
  await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: () => (window.__qis && window.__qis.sweep ? window.__qis.sweep() : null)
  }).catch(() => {});
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`gallery/gallery.html?tab=${tab.id}`),
    index: tab.index + 1, windowId: tab.windowId, openerTabId: tab.id
  });
}

async function saveVideo(msg, settings, pageUrl) {
  const v = msg.video;
  if (v && Array.isArray(v.tiktok)) return saveTikTok(msg, settings, pageUrl);
  let best = null;
  if (v && v.dash) {
    saveJobs++;
    try {
      await ensureOffscreen();
      best = await chrome.runtime.sendMessage({
        target: 'qis-offscreen',
        type: 'best-video',
        progressive: { url: v.url, w: v.w, h: v.h },
        dash: v.dash
      });
    } catch (e) {
      best = null; // anything goes wrong: fall back to the single-file version below
    } finally {
      saveJobs--;
      scheduleOffscreenClose();
    }
  }
  if (best && best.use === 'blob' && best.url) {
    const file = `${cleanSegment(msg.name || '', 120) || 'video'}.mp4`;
    const folder = folderFor(settings, pageUrl);
    const id = await download(best.url, folder ? `${folder}/${file}` : file, 'video');
    pendingBlobs.set(id, best.url);
    return { ok: true, filename: file, quality: qualityLabel(best.w, best.h), joined: true };
  }
  const res = await saveOne(msg.candidates, pageUrl, settings, null, { name: msg.name, kind: 'video' });
  if (res.ok && v) res.quality = qualityLabel(v.w, v.h);
  return res;
}

// ---------- X / Twitter videos ----------
// Fallback when the page helper hasn't seen the tweet's data (for example a tab
// that was open before the extension started): X's public embed data for the
// tweet lists the same MP4 copies.
const xCache = new Map(); // tweet id -> items
async function xVideo(req) {
  req = req && typeof req === 'object' ? req : {};
  const tweetId = /^\d{5,25}$/.test(String(req.tweetId || '')) ? String(req.tweetId) : '';
  if (!tweetId) return { error: 'Couldn’t tell which post this video is from — open the post and try again' };
  let items = xCache.get(tweetId);
  if (!items) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await fetch(QISX.embedUrl(tweetId), { credentials: 'omit', signal: ctl.signal });
      if (!res.ok) return { error: 'Couldn’t find this video — open the post and try again' };
      items = QISX.collect(await res.json());
    } finally {
      clearTimeout(timer);
    }
    xCache.set(tweetId, items);
    if (xCache.size > 200) xCache.delete(xCache.keys().next().value);
  }
  const found = QISX.pick(items, { key: req.key || '', tweetId, duration: +req.duration || 0 });
  const out = found && QISX.result(found, { tweetId, user: req.user || '' });
  return out || { error: 'Couldn’t find this video — open the post and try again' };
}

async function handleSave(msg, sender) {
  try {
    const settings = await getSettings();
    if (typeof msg.subfolder === 'string') settings.subfolder = msg.subfolder;
    const pageUrl = msg.pageUrl || (sender.tab && sender.tab.url) || '';
    const res = msg.kind === 'video' && msg.video
      ? await saveVideo(msg, settings, pageUrl)
      : await saveOne(await withOtherCopies(msg.candidates, msg.shown, msg.others), pageUrl, settings, null, { name: msg.name, kind: msg.kind });
    if (res.ok) bumpCount(1);
    return res;
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'Download failed' };
  }
}

// ---------- Instagram story screenshot ----------
// The page has already hidden our buttons and Instagram's reply bar; take a
// picture of the visible tab, cut out the story frame (offscreen page) and save it as PNG.
async function handleStoryShot(msg, sender) {
  const tab = sender.tab;
  if (!tab || tab.windowId == null) return { ok: false, error: 'Couldn’t find this tab' };
  const r = msg.rect || {};
  if (!(r.w > 20 && r.h > 20)) return { ok: false, error: 'Couldn’t find the story on screen' };
  saveJobs++;
  try {
    let shot;
    try {
      shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (e) {
      return { ok: false, error: 'Couldn’t take the screenshot — keep the story window in front and try again' };
    }
    await ensureOffscreen();
    const cut = await chrome.runtime.sendMessage({ target: 'qis-offscreen', type: 'crop', dataUrl: shot, rect: r, viewport: msg.viewport });
    if (!cut || !cut.url) return { ok: false, error: (cut && cut.error) || 'Couldn’t cut out the story' };
    const settings = await getSettings();
    const file = `${cleanSegment(msg.name || '', 120) || 'instagram_story_screenshot'}.png`;
    const folder = folderFor(settings, msg.pageUrl || tab.url || '');
    const id = await download(cut.url, folder ? `${folder}/${file}` : file, 'image');
    pendingBlobs.set(id, cut.url);
    bumpCount(1);
    return { ok: true, filename: file, size: `${cut.w}×${cut.h}` };
  } finally {
    saveJobs--;
    scheduleOffscreenClose();
  }
}

// ---------- Instagram story video with the username ----------
// The offscreen page re-makes the video with Instagram's header on every frame.
const storyJobs = new Map(); // job id -> tab id, for progress messages
let storyJobSeq = 0;

async function handleStoryVideo(msg, sender) {
  const tab = sender.tab;
  const v = msg.video || {};
  const direct = Array.isArray(msg.candidates) && msg.candidates[0] ? msg.candidates[0].url : '';
  const progressive = { url: v.url || direct || '', w: v.w || 0, h: v.h || 0 };
  if (!progressive.url && !v.dash) return { ok: false, error: 'Couldn’t find this story’s video file' };
  const job = `${Date.now()}-${++storyJobSeq}`;
  if (tab && tab.id != null) storyJobs.set(job, tab.id);
  saveJobs++;
  try {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({
      target: 'qis-offscreen', type: 'story-video', job, progressive, dash: v.dash || '', overlay: msg.overlay || {}
    });
    if (!res || !res.url) return { ok: false, error: (res && res.error) || 'Couldn’t add the username to this video' };
    const settings = await getSettings();
    const file = `${cleanSegment(msg.name || '', 120) || 'instagram_story'}_username.mp4`;
    const folder = folderFor(settings, msg.pageUrl || (tab && tab.url) || '');
    const id = await download(res.url, folder ? `${folder}/${file}` : file, 'video');
    pendingBlobs.set(id, res.url);
    bumpCount(1);
    return { ok: true, filename: file, quality: qualityLabel(res.w, res.h), hasAudio: res.hasAudio };
  } finally {
    storyJobs.delete(job);
    saveJobs--;
    scheduleOffscreenClose();
  }
}

async function handleSaveMany(msg) {
  const items = Array.isArray(msg.items) ? msg.items : [];
  const settings = await getSettings();
  const seen = new Set();
  const total = items.length;
  let done = 0, saved = 0, failed = 0;
  const report = () => chrome.runtime.sendMessage({ type: 'progress', done, total, saved, failed }).catch(() => {});
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        const r = await saveOne(items[i], msg.pageUrl, settings, seen);
        if (r.ok && !r.duplicate) saved++;
        else if (!r.ok) failed++;
      } catch (e) { failed++; }
      done++;
      report();
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (saved) bumpCount(saved);
  return { ok: true, saved, failed, total };
}

// ---------- automatic updates ----------
// New versions are published to GitHub. The extension checks there when the
// browser starts and every few hours. Extensions can't rewrite their own files,
// so a small helper (updater/, turned on once with "Turn on auto-update.bat")
// downloads and installs the new version; then the extension restarts itself.
const UPDATE = {
  manifestUrl: 'https://raw.githubusercontent.com/aduseii/quick-image-saver/main/manifest.json',
  commitsUrl: 'https://api.github.com/repos/aduseii/quick-image-saver/commits/main',
  releaseZip: 'https://github.com/aduseii/quick-image-saver/archive/refs/heads/main.zip',
  helper: 'com.aduseii.quick_image_saver',
  alarm: 'qis-update-check',
  everyMinutes: 180
};

function isNewer(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

function askHelper(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(UPDATE.helper, msg, (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const missing = /not found|forbidden/i.test(err.message || '');
          resolve({ ok: false, missing, error: missing ? '' : err.message });
        } else {
          resolve(res || { ok: false, error: 'The updater did not answer' });
        }
      });
    } catch (e) {
      resolve({ ok: false, missing: true, error: '' });
    }
  });
}

async function setUpdateBadge(state) {
  const show = state && state.available;
  await chrome.action.setBadgeText({ text: show ? 'NEW' : '' }).catch(() => {});
  if (show) await chrome.action.setBadgeBackgroundColor({ color: '#f2481f' }).catch(() => {});
}

function ensureUpdateAlarm(firstInMinutes) {
  chrome.alarms.get(UPDATE.alarm).then((a) => {
    if (!a) chrome.alarms.create(UPDATE.alarm, { delayInMinutes: firstInMinutes, periodInMinutes: UPDATE.everyMinutes });
  }).catch(() => {});
}

function restartInto(from, to) {
  return chrome.storage.local.set({
    justUpdated: { from, to, at: Date.now() },
    update: { running: to, latest: to, available: false, checkedAt: Date.now(), helper: 'on' }
  }).then(() => chrome.runtime.reload());
}

let updateCheck = null;
function checkForUpdate(manual) {
  if (!updateCheck) updateCheck = runUpdateCheck(!!manual).finally(() => { updateCheck = null; });
  return updateCheck;
}

// The plain main URL can stay stale for a few minutes. The commit id never does.
async function fetchRemoteManifest() {
  try {
    const head = await fetch(UPDATE.commitsUrl, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (head.ok) {
      const commit = await head.json();
      const sha = commit && commit.sha;
      if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
        const pinned = UPDATE.manifestUrl.replace('/main/', `/${sha}/`);
        const res = await fetch(pinned, { cache: 'no-store' });
        if (res.ok) return res.json();
      }
    }
  } catch (e) { /* fall through to the branch URL */ }
  const res = await fetch(`${UPDATE.manifestUrl}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

// The silent installer only runs after a one-time setup. Without it, put the
// new version in the downloads folder so Check for updates still delivers a file.
async function downloadRelease(version, force) {
  if (!force) {
    const { updateZipFor = '' } = await chrome.storage.local.get({ updateZipFor: '' });
    if (updateZipFor === version) return { ok: true, already: true };
  }
  const filename = `Quick Image Saver ${version}.zip`;
  try {
    await chrome.downloads.download({
      url: UPDATE.releaseZip,
      filename,
      conflictAction: 'uniquify',
      saveAs: false
    });
    await chrome.storage.local.set({ updateZipFor: version });
    return { ok: true };
  } catch (e) {
    try {
      await chrome.downloads.download({ url: UPDATE.releaseZip, conflictAction: 'uniquify', saveAs: false });
      await chrome.storage.local.set({ updateZipFor: version });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || (e && e.message) || 'Could not download the update' };
    }
  }
}

async function runUpdateCheck(manual) {
  const running = chrome.runtime.getManifest().version;
  const prev = (await chrome.storage.local.get({ update: {} })).update || {};
  const state = { running, latest: prev.latest || null, available: false, checkedAt: Date.now(), helper: prev.helper || 'unknown', error: '', downloaded: false };
  try {
    // New files already on disk (helper finished, or folder replaced by hand)? Restart into them.
    const disk = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (disk && isNewer(disk.version, running)) { await restartInto(running, disk.version); return state; }

    const remote = await fetchRemoteManifest();
    if (!remote || remote.name !== 'Quick Image Saver' || !remote.version) throw new Error('Unexpected update file');
    state.latest = remote.version;
    state.available = isNewer(remote.version, running);

    const { autoUpdate } = await chrome.storage.sync.get({ autoUpdate: true });
    let needZip = false;
    if (state.available && autoUpdate) {
      if (saveJobs || pendingBlobs.size) {
        chrome.alarms.create('qis-update-retry', { delayInMinutes: 2 }); // don't restart in the middle of a save
      } else {
        const r = await askHelper({ type: 'update', expect: remote.version });
        if (r.ok && r.version) { await restartInto(running, r.version); return state; }
        state.helper = r.missing ? 'missing' : 'error';
        state.error = r.missing ? '' : (r.error || 'Update failed');
        needZip = true;
      }
    } else if (state.available && manual) {
      needZip = true;
    } else if (manual) {
      const r = await askHelper({ type: 'ping' });
      state.helper = r.ok ? 'on' : r.missing ? 'missing' : 'error';
      if (!r.ok && !r.missing) state.error = r.error || '';
    }
    if (needZip) {
      const dl = await downloadRelease(remote.version, !!manual);
      if (dl.ok) state.downloaded = true;
      else state.error = state.error || dl.error || 'Could not download the update';
    }
  } catch (e) {
    state.error = (e && e.message) || 'Could not check for updates';
  }
  await chrome.storage.local.set({ update: state });
  await setUpdateBadge(state);
  return state;
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === UPDATE.alarm || a.name === 'qis-update-retry') checkForUpdate(false);
});
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.set({ instanceStart: Date.now() }); // pages newer than this can't hold an outdated copy
  ensureUpdateAlarm(1);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'check-update') {
    checkForUpdate(true).then(sendResponse, (e) => sendResponse({ error: String(e) }));
    return true;
  }
  if (msg.type === 'save') {
    handleSave(msg, sender).then(sendResponse);
    return true;
  }
  if (msg.type === 'open-gallery') {
    chrome.tabs.get(msg.tabId).then(openGallery).catch(() => {});
    return false;
  }
  if (msg.type === 'tiktok-link') {
    saveTikTokLink(msg.link).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'save-many') {
    handleSaveMany(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'story-video') {
    handleStoryVideo(msg, sender).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'story-video-progress') {
    const tabId = storyJobs.get(msg.job);
    if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'story-video-progress', pct: msg.pct }, { frameId: 0 }).catch(() => {});
    return false;
  }
  if (msg.type === 'x-video') {
    xVideo(msg.req).then(sendResponse, () => sendResponse({ error: 'Couldn’t reach X — try again' }));
    return true;
  }
  if (msg.type === 'story-shot') {
    handleStoryShot(msg, sender).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  return false;
});

// ---------- keyboard shortcuts ----------
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-hovered' && command !== 'screenshot-story' && command !== 'story-video-username' && command !== 'open-gallery') return;
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return;
  if (command === 'open-gallery') openGallery(tab);
  else if (command === 'save-hovered') chrome.tabs.sendMessage(tab.id, { type: 'save-hovered' }).catch(() => {});
  else if (command === 'story-video-username') chrome.tabs.sendMessage(tab.id, { type: 'story-video-request' }, { frameId: 0 }).catch(() => {});
  else chrome.tabs.sendMessage(tab.id, { type: 'story-shot-request' }, { frameId: 0 }).catch(() => {});
});

// ---------- install: defaults + start working in already-open tabs ----------
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({ instanceStart: Date.now() });
  await folderMoved;
  const current = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set(current);
  chrome.alarms.clear(UPDATE.alarm).finally(() => ensureUpdateAlarm(1));
  setUpdateBadge(null);
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const t of tabs) injectInto(t);
});

// Put the extension's page scripts into a tab that is already open.
async function injectInto(tab) {
  const url = tab.url || '';
  const target = { tabId: tab.id };
  const helper = /^https:\/\/www\.instagram\.com\//.test(url) ? ['src/ig-main.js']
    : /^https:\/\/([^/]+\.)?(x|twitter)\.com\//.test(url) ? ['src/xvideo.js', 'src/x-main.js']
      : /^https:\/\/([^/]+\.)?tiktok\.com\//.test(url) ? ['src/ttvideo.js', 'src/tt-main.js'] : null;
  if (helper) await chrome.scripting.executeScript({ target, files: helper, world: 'MAIN' }).catch(() => {});
  await chrome.scripting.executeScript({
    target: { ...target, allFrames: true }, files: ['src/resolve.js', 'src/xvideo.js', 'src/content.js']
  }).catch(() => {});
}

// A tab can end up without the extension (it was switched off and on, or an update
// came while the tab slept). Check whenever a tab comes to the front, so nobody
// has to refresh to get the button back.
async function heal(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!/^(https?|file):/i.test(tab.url || '') || tab.discarded || tab.status !== 'complete') return;
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!window.__qis });
    if (r && !r.result) await injectInto(tab);
  } catch (e) { /* a page the browser keeps extensions out of */ }
}
chrome.tabs.onActivated.addListener(({ tabId }) => heal(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.status === 'complete') heal(tabId); });
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  if (tab) heal(tab.id);
});

// ---------- Auto JPG (downloads Windows Photos can't save edits to -> JPG) ----------
importScripts('autojpg.js');
