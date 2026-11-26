/*
 * Quick Image Saver — hidden helper page.
 * Picks the sharpest copy of an Instagram video, downloads its picture and
 * sound streams, joins them losslessly (src/mp4mux.js) and hands the finished
 * file back to the background worker as a blob: address to download.
 */
'use strict';

const SAFE_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024; // beyond this, use the single-file version
const BLOB_LIFETIME = 5 * 60 * 1000;

function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && SAFE_HOST.test(url.hostname) ? url.href : null;
  } catch (e) {
    return null;
  }
}

function seconds(iso) {
  const m = /^P(?:\d+D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso || '');
  if (!m) return 0;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}

// Read Instagram's quality list (an MPEG-DASH manifest).
function parseManifest(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  const mpd = doc.getElementsByTagName('MPD')[0];
  if (!mpd) return null;
  const out = { video: [], audio: [], duration: seconds(mpd.getAttribute('mediaPresentationDuration')) };
  for (const rep of Array.from(doc.getElementsByTagName('Representation'))) {
    const set = rep.parentElement;
    const attr = (n) => rep.getAttribute(n) || (set && set.getAttribute(n)) || '';
    const base = rep.getElementsByTagName('BaseURL')[0];
    const url = base && safeUrl(base.textContent.trim());
    if (!url) continue;
    const mime = attr('mimeType');
    const type = (set && set.getAttribute('contentType')) || '';
    const item = {
      url,
      w: +rep.getAttribute('width') || 0,
      h: +rep.getAttribute('height') || 0,
      bandwidth: +rep.getAttribute('bandwidth') || 0,
      codecs: attr('codecs'),
      label: rep.getAttribute('FBQualityLabel') || ''
    };
    if (/^video\//.test(mime) || type === 'video' || item.w) out.video.push(item);
    else if (/^audio\//.test(mime) || type === 'audio' || rep.hasAttribute('audioSamplingRate')) out.audio.push(item);
  }
  return out;
}

// Most compatible codec first, for copies of equal sharpness.
function codecRank(c) {
  if (/^(avc1|avc3)/i.test(c)) return 3;
  if (/^(vp09|vp9)/i.test(c)) return 2;
  if (/^av01/i.test(c)) return 1;
  return 0; // HEVC and others: may not play everywhere
}

function pickVideo(list) {
  const playable = list.filter((v) => !/^(hev1|hvc1)/i.test(v.codecs));
  const pool = playable.length ? playable : list;
  return pool.slice().sort((a, b) =>
    b.w * b.h - a.w * a.h || codecRank(b.codecs) - codecRank(a.codecs) || b.bandwidth - a.bandwidth)[0] || null;
}

function pickAudio(list) {
  return list.slice().sort((a, b) => b.bandwidth - a.bandwidth)[0] || null;
}

async function headSize(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return res.ok ? +res.headers.get('content-length') || 0 : 0;
  } catch (e) {
    return 0;
  }
}

async function getBytes(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function bestVideo(msg) {
  const prog = msg.progressive && msg.progressive.url ? msg.progressive : null;
  const m = msg.dash ? parseManifest(msg.dash) : null;
  if (!m || !m.video.length) return { use: 'progressive', why: 'no quality list' };
  const v = pickVideo(m.video);
  const a = pickAudio(m.audio);
  const progPixels = prog ? (prog.w || 0) * (prog.h || 0) : 0;
  const dashPixels = v.w * v.h;

  if (prog && progPixels > dashPixels) return { use: 'progressive', why: 'single file is sharper' };
  const estimate = ((v.bandwidth + (a ? a.bandwidth : 0)) * (m.duration || 0)) / 8;
  if (prog && progPixels === dashPixels) {
    // Same size picture: keep whichever carries more detail (more data).
    const progBytes = await headSize(prog.url);
    if (!progBytes || !(estimate > progBytes * 1.05)) return { use: 'progressive', why: 'single file is as good' };
  }
  if (estimate > MAX_BYTES) return { use: 'progressive', why: 'too large to join' };

  const [vBytes, aBytes] = await Promise.all([getBytes(v.url), a ? getBytes(a.url) : null]);
  const joined = QISMux.remux([vBytes, aBytes]);
  const vt = joined.tracks.find((t) => t.kind === 'video') || {};
  const url = URL.createObjectURL(joined.blob);
  setTimeout(() => URL.revokeObjectURL(url), BLOB_LIFETIME);
  return {
    use: 'blob',
    url,
    w: vt.width || v.w,
    h: vt.height || v.h,
    size: joined.blob.size,
    hasAudio: joined.tracks.some((t) => t.kind === 'audio')
  };
}

const MAX_GIF_BYTES = 250 * 1024 * 1024;

// TikTok: fetch the sharpest copy that answers (each copy has a few mirror
// addresses). The background has already set the Referer TikTok asks for.
// Only accept a real MP4 file, never an error page.
async function fetchVideo(msg) {
  const copies = Array.isArray(msg.copies) ? msg.copies : [];
  let last = '';
  for (const c of copies) {
    for (const url of (Array.isArray(c.urls) ? c.urls : []).slice(0, 4)) {
      if (!/^https:\/\//i.test(url)) continue;
      try {
        const res = await fetch(url, { cache: 'no-store', credentials: 'include' });
        if (!res.ok) { last = `TikTok answered ${res.status}`; continue; }
        const blob = await res.blob();
        const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
        const isMp4 = head.length >= 8 && String.fromCharCode(head[4], head[5], head[6], head[7]) === 'ftyp';
        if (!isMp4 || blob.size < 10000) { last = 'TikTok sent something that isn’t a video'; continue; }
        const out = URL.createObjectURL(new Blob([blob], { type: 'video/mp4' }));
        setTimeout(() => URL.revokeObjectURL(out), BLOB_LIFETIME);
        return { url: out, w: c.w || 0, h: c.h || 0, size: blob.size };
      } catch (e) {
        last = (e && e.message) || 'network error';
      }
    }
  }
  return { error: last || 'Couldn’t download this TikTok' };
}

// Download the GIF and keep the bytes exactly. Reject anything that is not a GIF
// file (a still JPEG/WebP, or an HTML page), so a save never silently drops frames.
async function exactGif(url) {
  let parsed;
  try { parsed = new URL(url); } catch (e) { return { ok: false }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false };
  let res;
  try {
    res = await fetch(parsed.href, {
      cache: 'no-store',
      credentials: 'include',
      redirect: 'follow',
      headers: { Accept: 'image/gif' }
    });
  } catch (e) {
    return { ok: false, network: true };
  }
  if (!res.ok) return { ok: false, status: res.status };
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (/^(text\/|application\/(json|xml|xhtml)|video\/|image\/(jpeg|png|webp|avif|svg))/.test(type)) {
    try { res.body && res.body.cancel(); } catch (e) { /* ignore */ }
    return { ok: false };
  }
  const len = +res.headers.get('content-length') || 0;
  if (len > MAX_GIF_BYTES) {
    try { res.body && res.body.cancel(); } catch (e) { /* ignore */ }
    const maybe = type === 'image/gif' || type === 'application/octet-stream' || type === '';
    return maybe ? { ok: false, tooBig: true } : { ok: false };
  }
  if (!res.body || !res.body.getReader) return { ok: false, network: true };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let head = new Uint8Array(0);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (head.length < 6) {
        const take = value.subarray(0, 6 - head.length);
        const next = new Uint8Array(head.length + take.length);
        next.set(head, 0);
        next.set(take, head.length);
        head = next;
      }
      total += value.length;
      if (total > MAX_GIF_BYTES) {
        try { await reader.cancel(); } catch (e) { /* ignore */ }
        return QIS.isGifBytes(head) ? { ok: false, tooBig: true } : { ok: false };
      }
      chunks.push(value);
    }
  } catch (e) {
    return { ok: false, network: true };
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.length;
  }
  if (!QIS.isGifBytes(buf)) return { ok: false };
  const blob = new Blob([buf], { type: 'image/gif' });
  const blobUrl = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(blobUrl), BLOB_LIFETIME);
  return { ok: true, url: blobUrl, size: blob.size };
}

// Cut the story frame out of a picture of the whole visible tab. The page
// measured the frame in CSS pixels; the picture is in screen pixels, so scale.
async function cropShot(msg) {
  const img = await createImageBitmap(await (await fetch(msg.dataUrl)).blob());
  const scale = img.width / Math.max(1, (msg.viewport && msg.viewport.w) || img.width);
  const r = msg.rect;
  const sx = Math.max(0, Math.round(r.x * scale));
  const sy = Math.max(0, Math.round(r.y * scale));
  const sw = Math.min(img.width - sx, Math.round(r.w * scale));
  const sh = Math.min(img.height - sy, Math.round(r.h * scale));
  if (sw < 10 || sh < 10) return { error: 'The story isn’t on screen' };
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  img.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return { error: 'Couldn’t make the picture' };
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), BLOB_LIFETIME);
  return { url, w: sw, h: sh };
}

// ---------- Instagram story video with the username ----------
// Picks the sharpest copy the browser can read, then has src/storyburn.js put
// Instagram's header (profile picture, username, time) on every frame.
async function canDecode(codecs) {
  if (!codecs || !self.VideoDecoder) return !!self.VideoDecoder;
  try {
    const s = await VideoDecoder.isConfigSupported({ codec: codecs });
    return !!(s && s.supported);
  } catch (e) {
    return false;
  }
}

async function loadAvatar(url) {
  const safe = safeUrl(url);
  if (!safe) return null;
  try {
    const res = await fetch(safe, { cache: 'force-cache' });
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch (e) {
    return null;
  }
}

async function storyVideo(msg) {
  const prog = msg.progressive && safeUrl(msg.progressive.url) ? msg.progressive : null;
  const m = msg.dash ? parseManifest(msg.dash) : null;
  const options = [];
  if (m && m.video.length) {
    const list = m.video.slice().sort((a, b) =>
      b.w * b.h - a.w * a.h || codecRank(b.codecs) - codecRank(a.codecs) || b.bandwidth - a.bandwidth);
    for (const v of list) {
      if (await canDecode(v.codecs)) { options.push({ dash: v, audio: pickAudio(m.audio), px: v.w * v.h }); break; }
    }
  }
  if (prog) options.push({ url: prog.url, px: (prog.w || 0) * (prog.h || 0) });
  options.sort((a, b) => b.px - a.px); // sharpest first (stable: the split copy wins a tie)
  if (!options.length) return { error: 'Couldn’t find this story’s video file' };

  const avatar = await loadAvatar(msg.overlay && msg.overlay.avatarUrl);
  let lastSent = -1;
  const onProgress = (p) => {
    const pct = Math.floor(p * 100);
    if (pct < lastSent + 5 && pct < 100) return;
    lastSent = pct;
    chrome.runtime.sendMessage({ type: 'story-video-progress', job: msg.job, pct }).catch(() => {});
  };
  let lastError = null;
  for (const o of options) {
    try {
      let video, audio;
      if (o.dash) {
        const [vb, ab] = await Promise.all([getBytes(o.dash.url), o.audio ? getBytes(o.audio.url) : null]);
        video = QISMux.parseTrack(vb);
        audio = ab ? QISMux.parseTrack(ab) : null;
      } else {
        const tracks = QISMux.parseFile(await getBytes(o.url));
        video = tracks.find((t) => t.handler === 'vide');
        audio = tracks.find((t) => t.handler === 'soun') || null;
      }
      if (!video) throw new Error('This story has no picture track');
      const r = await QISBurn.burn({
        video,
        audio,
        overlay: (W, H) => QISBurn.header(msg.overlay, W, H, avatar),
        onProgress
      });
      const url = URL.createObjectURL(r.blob);
      setTimeout(() => URL.revokeObjectURL(url), BLOB_LIFETIME);
      return { url, w: r.w, h: r.h, size: r.blob.size, hasAudio: r.hasAudio };
    } catch (e) {
      lastError = e;
    }
  }
  if (avatar && avatar.close) avatar.close();
  return { error: (lastError && lastError.message) || 'Couldn’t add the username to this video' };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'qis-offscreen') return false;
  if (msg.type === 'story-video') {
    storyVideo(msg).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'crop') {
    cropShot(msg).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'exact-gif') {
    exactGif(msg.url).then(sendResponse, () => sendResponse({ ok: false, network: true }));
    return true;
  }
  if (msg.type === 'fetch-video') {
    fetchVideo(msg).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'best-video') {
    bestVideo(msg).then(sendResponse, (e) => sendResponse({ use: 'progressive', why: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'revoke') {
    try { URL.revokeObjectURL(msg.url); } catch (e) { /* ignore */ }
    sendResponse({ ok: true });
  }
  return false;
});
