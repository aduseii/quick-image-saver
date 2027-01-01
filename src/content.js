/*
 * Quick Image Saver — in-page behaviour.
 *  - A small save button appears on the image under the mouse.
 *  - Alt + click on any image saves it.
 *  - Keyboard shortcut (default Alt+Shift+S) saves the image under the mouse.
 */
(() => {
  'use strict';

  // If an older copy is running (extension was updated/reloaded), shut it down first.
  if (window.__qis && typeof window.__qis.destroy === 'function') {
    try { window.__qis.destroy(); } catch (e) { /* ignore */ }
  }

  const R = globalThis.QIS;
  const MIN_SIZE = 96; // smaller pictures are icons, avatars and emoji
  const MIN_BG = 120; // a background picture has to be bigger still to count as a picture
  const BTN = 32;
  const GAP = 6; // space between the picture and the button when it sits outside the picture
  const EDGE = 4; // keep the button at least this far from the window edge
  const POSITIONS = ['outside', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const settings = { hoverButton: true, altClick: true, buttonPosition: 'outside' };
  const cleanups = [];
  const wired = []; // page-wide listeners, see heartbeat()

  // Every listener first checks that this copy still belongs to the running
  // extension. After an update, pages that were open keep the old copy of this
  // script; it switches itself off at its first event instead of showing a
  // second button.
  const on = (target, type, fn, opts) => {
    const guarded = function (e) {
      if (!alive()) { shutDown(); return undefined; }
      return fn.call(this, e);
    };
    target.addEventListener(type, guarded, opts);
    if (target === window || target === document) wired.push([target, type, guarded, opts]);
    cleanups.push(() => target.removeEventListener(type, guarded, opts));
  };

  const alive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  };

  // ---------- settings ----------
  try {
    chrome.storage.sync.get({ hoverButton: true, altClick: true, buttonPosition: 'outside' }).then((s) => {
      Object.assign(settings, s);
      if (!settings.hoverButton) hide(true);
    }).catch(() => {});
    const onStore = (changes, area) => {
      if (area !== 'sync') return;
      for (const k of ['hoverButton', 'altClick', 'buttonPosition']) {
        if (changes[k]) settings[k] = changes[k].newValue;
      }
      if (!settings.hoverButton) hide(true);
      else if (changes.buttonPosition && current) place();
    };
    chrome.storage.onChanged.addListener(onStore);
    cleanups.push(() => { try { chrome.storage.onChanged.removeListener(onStore); } catch (e) { /* ignore */ } });
  } catch (e) { /* ignore */ }

  // ---------- UI (isolated in a closed shadow root so page CSS can't touch it) ----------
  const ICONS = {
    save: '<svg class="i i-save" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    busy: '<svg class="i i-busy" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-opacity=".3" stroke-width="2.4"/><path d="M20 12a8 8 0 0 0-8-8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    done: '<svg class="i i-done" viewBox="0 0 24 24" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    error: '<svg class="i i-error" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    info: '<svg class="i i-info" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11v7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="6.5" r="1.7" fill="currentColor"/></svg>',
    storyvid: '<svg class="i i-storyvid" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3.5" width="16" height="17" rx="2.6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8.4" cy="7.9" r="1.5" fill="currentColor"/><path d="M11.2 7.9h4.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M10.2 11.6v5.3l4.6-2.65z" fill="currentColor"/></svg>',
    slides: '<svg class="i i-slides" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7.5" width="13" height="13" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.8h9.6a2.6 2.6 0 0 1 2.6 2.6V16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M10 10.8v6m0 0-2.4-2.4M10 16.8l2.4-2.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    camera: '<svg class="i i-camera" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 8.2c0-.9.7-1.6 1.6-1.6h2.2l1.4-2h4.6l1.4 2h2.2c.9 0 1.6.7 1.6 1.6v9.2c0 .9-.7 1.6-1.6 1.6H6.1c-.9 0-1.6-.7-1.6-1.6z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12.6" r="3.3" fill="none" stroke="currentColor" stroke-width="2"/></svg>'
  };

  const host = document.createElement('qis-ui');
  host.style.cssText = 'all:initial!important;position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;';
  let extId = '';
  let extVersion = '0';
  try {
    extId = chrome.runtime.id;
    extVersion = chrome.runtime.getManifest().version;
    host.dataset.qisExt = extId;
    host.dataset.qisVer = extVersion;
  } catch (e) { /* ignore */ }
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .btn {
        position: fixed; top: 0; left: 0; width: ${BTN}px; height: ${BTN}px;
        margin: 0; padding: 0; border: 0; border-radius: 9px;
        display: grid; place-items: center; cursor: pointer; pointer-events: auto;
        color: #fff; background: rgba(18, 18, 20, .78);
        box-shadow: 0 0 0 1px rgba(255,255,255,.16) inset, 0 4px 14px rgba(0,0,0,.32);
        -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
        opacity: 0; visibility: hidden; transform: scale(.82);
        transition: opacity .12s ease, transform .12s ease, background-color .12s ease, visibility 0s linear .12s;
        outline: none;
      }
      .btn.show { opacity: 1; visibility: visible; transform: scale(1); transition-delay: 0s; }
      .btn:hover { background: #f2481f; }
      .btn:active { transform: scale(.92); }
      .btn:focus-visible { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #f2481f; }
      .btn[data-state="done"] { background: #16a34a; }
      .btn[data-state="error"] { background: #dc2626; }
      .i { width: 18px; height: 18px; display: none; }
      .btn[data-state="idle"]:not(.cam):not(.vid):not(.all) .i-save,
      .btn.all[data-state="idle"] .i-slides,
      .btn.cam[data-state="idle"] .i-camera,
      .btn.vid[data-state="idle"] .i-storyvid,
      .btn[data-state="busy"] .i-busy,
      .btn[data-state="done"] .i-done,
      .btn[data-state="error"] .i-error { display: block; }
      .count {
        position: absolute; top: -5px; right: -5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
        font: 700 10px/16px "Segoe UI", system-ui, -apple-system, Roboto, sans-serif; text-align: center;
        color: #121214; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.4); pointer-events: none;
      }
      .count:empty, .btn:not([data-state="idle"]) .count { display: none; }
      .i-busy { animation: spin .7s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }

      .toast {
        position: fixed; left: 50%; bottom: 22px; max-width: min(460px, calc(100vw - 32px));
        display: flex; align-items: center; gap: 9px;
        padding: 9px 14px 9px 11px; border-radius: 999px;
        font: 500 13px/1.3 "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
        letter-spacing: .1px; color: #fff; background: rgba(18, 18, 20, .92);
        box-shadow: 0 0 0 1px rgba(255,255,255,.1) inset, 0 8px 26px rgba(0,0,0,.35);
        opacity: 0; transform: translate(-50%, 10px); pointer-events: none;
        transition: opacity .16s ease, transform .16s ease;
      }
      .toast.show { opacity: 1; transform: translate(-50%, 0); }
      .dot { flex: none; width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; background: #16a34a; }
      .toast.err .dot { background: #dc2626; }
      .toast.info .dot { background: #2563eb; }
      .toast.long { border-radius: 14px; padding-top: 10px; padding-bottom: 10px; }
      .toast.long .msg { white-space: normal; overflow: visible; }
      .toast.wait .dot { background: transparent; }
      .toast.wait .dot svg { width: 16px; height: 16px; display: block; animation: spin .7s linear infinite; }
      .dot svg { width: 12px; height: 12px; display: block; }
      .msg { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .msg b { font-weight: 600; }
    </style>
    <button class="btn" type="button" data-state="idle" title="Save full-size image  (or Alt + click)" aria-label="Save full-size image">
      ${ICONS.save}${ICONS.busy}${ICONS.done}${ICONS.error}
    </button>
    <button class="btn cam" type="button" data-state="idle" title="Screenshot this story with the username  (or Alt + Shift + D)" aria-label="Screenshot this story">
      ${ICONS.camera}${ICONS.busy}${ICONS.done}${ICONS.error}
    </button>
    <button class="btn vid" type="button" data-state="idle" title="Save this story video with the username on it  (or Alt + Shift + V)" aria-label="Save story video with the username">
      ${ICONS.storyvid}${ICONS.busy}${ICONS.done}${ICONS.error}
    </button>
    <button class="btn all" type="button" data-state="idle" title="Save all slides of this post" aria-label="Save all slides of this post">
      ${ICONS.slides}${ICONS.busy}${ICONS.done}${ICONS.error}<span class="count"></span>
    </button>
    <div class="toast" role="status" aria-live="polite"><span class="dot"></span><span class="msg"></span></div>
  `;
  const btn = shadow.querySelector('.btn:not(.cam):not(.vid):not(.all)');
  const camBtn = shadow.querySelector('.btn.cam');
  const vidBtn = shadow.querySelector('.btn.vid');
  const allBtn = shadow.querySelector('.btn.all');
  const toastEl = shadow.querySelector('.toast');
  const toastDot = shadow.querySelector('.dot');
  const toastMsg = shadow.querySelector('.msg');

  // Pop-up photo viewers (<dialog>, full screen) lie above everything else on the
  // page, so for a picture in one of those the button has to live inside it.
  function layerOf(el) {
    try {
      const full = document.fullscreenElement;
      if (full && (!el || full.contains(el)) && !/^(IMG|VIDEO|IFRAME)$/.test(full.tagName)) return full;
      const pop = el && el.closest && el.closest('dialog:modal, :popover-open');
      if (pop) return pop;
    } catch (e) { /* older browser */ }
    return document.documentElement;
  }
  function mount(el) {
    const layer = el ? layerOf(el) : host.isConnected ? host.parentNode : document.documentElement;
    if (layer && (!host.isConnected || host.parentNode !== layer)) layer.appendChild(host);
  }

  // ---------- finding the image under the pointer ----------
  function stackAt(x, y, root, depth) {
    root = root || document;
    depth = depth || 0;
    let list;
    try { list = root.elementsFromPoint(x, y); } catch (e) { return []; }
    if (depth > 3) return list;
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (i < 8 && el.shadowRoot && el !== host) {
        for (const inner of stackAt(x, y, el.shadowRoot, depth + 1)) {
          if (!out.includes(inner)) out.push(inner);
        }
      }
      if (!out.includes(el)) out.push(el);
    }
    return out;
  }

  function bigEnough(el, min) {
    const r = el.getBoundingClientRect();
    min = min || MIN_SIZE;
    return r.width >= min && r.height >= min;
  }

  function bgUrl(el) {
    let s, cs;
    try { cs = getComputedStyle(el); s = cs.backgroundImage; } catch (e) { return null; }
    if (!s || s === 'none') return null;
    // A small picture tiled across a box is a texture or pattern, not a photo.
    const tiled = !/no-repeat/.test(cs.backgroundRepeat) && /^(auto|auto auto)$/.test(cs.backgroundSize || 'auto');
    if (tiled) return null;
    const m = s.match(/url\((['"]?)(.*?)\1\)/);
    return m ? R.abs(m[2], document.baseURI) : null;
  }

  function imgInside(el, x, y) {
    const imgs = el.getElementsByTagName ? el.getElementsByTagName('img') : [];
    const n = Math.min(imgs.length, 60);
    for (let i = 0; i < n; i++) {
      const img = imgs[i];
      const r = img.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && r.width >= MIN_SIZE && r.height >= MIN_SIZE) {
        const cs = getComputedStyle(img);
        if (cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05) return img;
      }
    }
    return null;
  }

  function findImageIn(stack, x, y) {
    const limit = Math.min(stack.length, 15);
    for (let i = 0; i < limit; i++) {
      const el = stack[i];
      if (el === host || el === document.documentElement || el === document.body) continue;
      const tag = el.tagName;
      if (tag === 'IMG') {
        if (bigEnough(el)) return { el, kind: 'img', index: i };
        continue;
      }
      if (tag === 'PICTURE') {
        const img = el.querySelector('img');
        if (img && bigEnough(img)) return { el: img, kind: 'img', index: i };
        continue;
      }
      if (tag === 'svg' || tag === 'SVG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'IFRAME') continue;
      const bg = bgUrl(el);
      if (bg && bigEnough(el, MIN_BG)) return { el, kind: 'bg', url: bg, index: i };
      if (i < 5) {
        const inner = imgInside(el, x, y);
        if (inner) return { el: inner, kind: 'img', index: i };
      }
    }
    return null;
  }

  function findVideoIn(stack) {
    const limit = Math.min(stack.length, 15);
    for (let i = 0; i < limit; i++) {
      const el = stack[i];
      if (el.tagName === 'VIDEO' && bigEnough(el) && canSaveVideo(el)) return { el, kind: 'video', index: i };
    }
    return null;
  }

  const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };

  function urlLooksLikeGif(url) {
    if (!url) return false;
    const s = String(url);
    if (/^data:image\/gif/i.test(s) || /\.gif([?#\s,]|$)/i.test(s)) return true;
    if (/giphy\.com\/media\/[A-Za-z0-9]+\/[^/\s"']+\.(webp|mp4)/i.test(s)) return true;
    if (/i\.giphy\.com\/[A-Za-z0-9]+\.(webp|mp4)/i.test(s)) return true;
    if (/tenor\.com\/\S+\.(webp|mp4|webm)/i.test(s)) return true;
    if (/i\.imgur\.com\/[A-Za-z0-9]+\.gifv([?#\s,]|$)/i.test(s)) return true;
    if (/pbs\.twimg\.com\/tweet_video_thumb\//i.test(s)) return true;
    return false;
  }

  function isGifTarget(found) {
    if (!found) return false;
    if (found.kind === 'bg') return urlLooksLikeGif(found.url);
    if (found.kind === 'img') {
      const el = found.el;
      const bits = [el.currentSrc, el.src, el.getAttribute('srcset'), el.getAttribute('data-src')];
      if (bits.some((s) => urlLooksLikeGif(s))) return true;
      const picture = el.parentElement && el.parentElement.tagName === 'PICTURE' ? el.parentElement : null;
      if (picture) {
        for (const source of picture.querySelectorAll('source')) {
          if (urlLooksLikeGif(source.getAttribute('srcset') || source.getAttribute('src'))) return true;
        }
      }
      return false;
    }
    if (found.kind === 'video') return urlLooksLikeGif(directVideoSrc(found.el));
    return false;
  }

  // Text of its own (not just inside its children), e.g. a caption or a headline.
  function ownText(el) {
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.nodeValue.trim().length > 1) return true;
    }
    return false;
  }

  const FIELD = /^(INPUT|TEXTAREA|SELECT|OPTION|LABEL)$/;
  const isField = (el) => FIELD.test(el.tagName) || el.isContentEditable || el.getAttribute('role') === 'textbox';

  // The pointer is really on the picture, not on something lying on top of it.
  // elementsFromPoint lists everything under the pointer, including pictures hidden
  // behind a menu, a pop-up, a sticky header or a block of text: those don't count.
  // Things that only sit on the picture (play buttons, the transparent layer
  // Instagram puts over photos, a small label) do count.
  function covered(found, stack) {
    const mr = found.el.getBoundingClientRect();
    const mArea = mr.width * mr.height;
    if (!mArea) return true;
    for (let i = 0; i < found.index && i < stack.length; i++) {
      const el = stack[i];
      if (el === host || el === found.el || el.contains(found.el)) continue;
      const r = el.getBoundingClientRect();
      const a = r.width * r.height;
      if (!a) continue;
      const w = Math.min(r.right, mr.right) - Math.max(r.left, mr.left);
      const h = Math.min(r.bottom, mr.bottom) - Math.max(r.top, mr.top);
      const onPicture = w > 0 && h > 0 ? w * h : 0;
      if (onPicture < 0.6 * a) return true; // mostly somewhere else: a header, menu, pop-up, card...
      if (isField(el)) return true; // a text box (search, comment, reply)
      // an invisible link stretched over the whole photo, with a short label in it, is fine
      const label = found.kind === 'img' && a >= 0.85 * mArea && onPicture >= 0.95 * a && el.textContent.trim().length <= 120;
      if (!label && ownText(el) && (found.kind === 'bg' || a > 0.2 * mArea)) return true; // reading text, not looking at the picture
    }
    return false;
  }

  function findImageAt(x, y) {
    const stack = stackAt(x, y);
    const vid = findVideoIn(stack);
    const img = findImageIn(stack, x, y);
    let found = vid || img;
    if (vid && img) {
      // A cover/thumbnail over a video is the same thing: save the video.
      // A much smaller image sitting on top of a video is its own thing: save the image.
      found = img.index < vid.index && area(img.el) < 0.6 * area(vid.el) ? img : vid;
    }
    if (found && covered(found, stack)) return null;
    return found;
  }

  // ---------- videos ----------
  const IG = /(^|\.)instagram\.com$/i.test(location.hostname);
  const XSITE = /(^|\.)(x|twitter)\.com$/i.test(location.hostname);
  const TTSITE = /(^|\.)tiktok\.com$/i.test(location.hostname);

  function directVideoSrc(v) {
    const list = [v.currentSrc, v.src];
    v.querySelectorAll('source').forEach((s) => list.push(s.src));
    for (const u of list) {
      if (u && /^https?:/i.test(u) && !/\.(m3u8|mpd)(\?|#|$)/i.test(u)) return u;
    }
    return null;
  }

  function canSaveVideo(v) {
    if (IG || directVideoSrc(v)) return true;
    return XSITE || TTSITE; // X and TikTok stream their videos; the file is found from their data when saving
  }

  // Which TikTok post a <video> belongs to.
  const TT_POST = /\/@([^/?#]*)\/(?:video|photo)\/(\d{8,25})/;
  function ttContext(video) {
    let postId = '';
    let user = '';
    let el = video;
    for (let i = 0; el && el !== document.body && i < 25; i++, el = el.parentElement) {
      // TikTok's player box is named after the post: id="xgwrapper-0-7312345678901234567"
      const m = (el.id || '').match(/(?:^|-)(\d{15,25})$/);
      if (m) { postId = m[1]; break; }
      if (i > 0) {
        const links = el.querySelectorAll('a[href*="/video/"]');
        const ids = new Set();
        let who = '';
        for (let j = 0; j < links.length && j < 40; j++) {
          const lm = (links[j].getAttribute('href') || '').match(TT_POST);
          if (lm) { ids.add(lm[2]); who = who || lm[1]; }
        }
        if (ids.size === 1) { postId = [...ids][0]; user = who; break; }
        if (ids.size > 1) break;
      }
    }
    const pm = location.pathname.match(TT_POST);
    if (!postId && pm) { postId = pm[2]; user = pm[1]; }
    if (postId && !user) {
      // The account name next to the video (feed items link to the poster's profile).
      let box = video.parentElement;
      for (let i = 0; box && box !== document.body && i < 12 && !user; i++, box = box.parentElement) {
        const a = box.querySelector('a[href^="/@"]');
        const um = a && (a.getAttribute('href') || '').match(/^\/@([^/?#]+)/);
        if (um) user = um[1];
      }
      if (!user && pm && pm[2] === postId) user = pm[1];
    }
    const src = video.currentSrc || video.src || '';
    return {
      postId,
      user: decodeURIComponent(user || ''),
      src: /^https:/i.test(src) ? src : '',
      poster: video.getAttribute('poster') || '',
      duration: Number.isFinite(video.duration) ? video.duration : 0
    };
  }

  // Which tweet a <video> on X belongs to, and which of its videos it is.
  const STATUS = /\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/;
  function xContext(video) {
    const poster = video.getAttribute('poster') || video.poster || '';
    const key = globalThis.QISX ? globalThis.QISX.mediaKey(poster) || globalThis.QISX.mediaKey(directVideoSrc(video)) : '';
    let tweetId = '';
    let user = '';
    // The nearest tweet around the video: its time stamp links to the tweet.
    let el = video.parentElement;
    for (let i = 0; el && el !== document.body && i < 30; i++, el = el.parentElement) {
      let link = null;
      for (const t of el.querySelectorAll('a[href*="/status/"] time')) { link = t.closest('a'); break; }
      if (!link && el.tagName === 'ARTICLE') link = el.querySelector('a[href*="/status/"]');
      if (link) {
        const m = (link.getAttribute('href') || '').match(STATUS);
        if (m) { user = m[1]; tweetId = m[2]; }
        break;
      }
      if (el.tagName === 'ARTICLE') break;
    }
    if (!tweetId) { // a tweet opened on its own page, or its full-screen video view
      const m = location.pathname.match(STATUS);
      if (m) { user = m[1]; tweetId = m[2]; }
    }
    return { key, tweetId, user, duration: Number.isFinite(video.duration) ? video.duration : 0 };
  }

  // Which Instagram post/reel/story a <video> belongs to.
  const POST_LINK = /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{8,})/;
  function codesIn(root) {
    const codes = new Set();
    const links = root.querySelectorAll('a[href]');
    for (let i = 0; i < links.length && i < 300; i++) {
      const m = (links[i].getAttribute('href') || '').match(POST_LINK);
      if (m) codes.add(m[1]);
    }
    return [...codes];
  }

  function igContext(video) {
    const path = location.pathname;
    let m = path.match(/^\/stories\/highlights\/(\d+)/);
    if (m) return { story: true, highlight: m[1] };
    m = path.match(/^\/stories\/[^/]+\/(\d+)/);
    if (m) return { story: true, pk: m[1] };
    const article = video.closest('article');
    if (article) {
      const codes = codesIn(article);
      if (codes.length) return { code: codes[0] };
    }
    m = path.match(/^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{8,})/);
    if (m) return { code: m[1] };
    let el = video.parentElement;
    for (let i = 0; el && el !== document.body && i < 14; i++, el = el.parentElement) {
      const codes = codesIn(el);
      if (codes.length === 1) return { code: codes[0] };
      if (codes.length > 1) break;
    }
    return {};
  }

  // Ask a helper running in the page (src/ig-main.js or src/x-main.js) for the video file.
  let igSeq = 0;
  function igAsk(fields) { return pageAsk('qis:ig-req', 'qis:ig-res', fields, 'Instagram'); }
  function xAsk(fields) { return pageAsk('qis:x-req', 'qis:x-res', fields, 'X'); }
  function ttAsk(fields) { return pageAsk('qis:tt-req', 'qis:tt-res', fields, 'TikTok'); }
  function pageAsk(reqType, resType, fields, site) {
    return new Promise((resolve) => {
      const id = `${Date.now()}-${++igSeq}`;
      let acked = false;
      let timer = 0;
      let finished = false;
      const done = (value) => {
        if (finished) return;
        finished = true;
        document.removeEventListener(resType, onRes);
        clearTimeout(timer);
        resolve(value);
      };
      const onRes = (e) => {
        let d;
        try { d = JSON.parse(e.detail); } catch (err) { return; }
        if (!d || d.id !== id) return;
        if (d.ack) { acked = true; return; }
        if ('result' in d) done(d.result || null);
      };
      document.addEventListener(resType, onRes);
      document.dispatchEvent(new CustomEvent(reqType, { detail: JSON.stringify(Object.assign({ v: reqType === 'qis:ig-req' ? 3 : 1, id }, fields)) }));
      if (!acked) return done(null); // helper not on this page
      timer = setTimeout(() => done({ error: `${site} took too long to answer — try again` }), 15000);
    });
  }

  async function videoRequest(video) {
    const direct = directVideoSrc(video);
    if (IG) {
      const ctx = igContext(video);
      const res = await igAsk(Object.assign(ctx, {
        duration: video.duration,
        aspect: video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 0
      }));
      if (res && (res.url || res.dash)) {
        return {
          candidates: res.url ? [{ url: res.url, verify: false }] : [],
          name: res.name,
          video: { url: res.url || '', w: res.width || 0, h: res.height || 0, dash: res.dash || '' }
        };
      }
      if (direct) return { candidates: [{ url: direct, verify: false }] };
      if (!res) throw new Error('Refresh this Instagram page, then try again');
      throw new Error(res.error || 'Couldn’t find this video’s file');
    }
    if (TTSITE) {
      // TikTok: the page helper knows every copy of the post from TikTok's own data.
      // TikTok's file servers only answer when the request looks like it came from
      // TikTok, so the background fetches the file (see saveTikTok there).
      const res = await ttAsk(ttContext(video));
      if (res && Array.isArray(res.copies) && res.copies.length) {
        return {
          candidates: [],
          name: res.name,
          video: { url: '', w: res.width || 0, h: res.height || 0, dash: '', tiktok: res.copies }
        };
      }
      if (direct) {
        return { candidates: [], video: { url: '', w: video.videoWidth || 0, h: video.videoHeight || 0, dash: '', tiktok: [{ urls: [direct], w: video.videoWidth || 0, h: video.videoHeight || 0 }] } };
      }
      if (!res) throw new Error('Refresh this TikTok page, then try again');
      throw new Error(res.error || 'Couldn’t find this TikTok’s video — open the post and try again');
    }
    if (XSITE && !(direct && /\/tweet_video\//.test(direct))) {
      // X videos: the page helper knows them from X's own data; if it doesn't
      // (the tab was open before the extension started), the background asks X's embed data.
      const ctx = xContext(video);
      let res = await xAsk(ctx);
      if (!res || !res.url) {
        try {
          const bg = await chrome.runtime.sendMessage({ type: 'x-video', req: ctx });
          if (bg && (bg.url || bg.error)) res = bg;
        } catch (e) {
          if (/context invalidated/i.test(String(e && e.message))) throw e;
        }
      }
      if (res && res.url) {
        return {
          candidates: [{ url: res.url, verify: false }],
          name: res.name,
          video: { url: res.url, w: res.width || 0, h: res.height || 0, dash: '' }
        };
      }
      if (!direct) throw new Error((res && res.error) || 'Couldn’t find this video — open the post and try again');
    }
    if (!direct) throw new Error('This video can’t be saved');
    // Giphy, Tenor and Imgur often play a GIF as a small MP4. Ask for the GIF first.
    let originals = [];
    try { originals = R.gifOriginals(direct) || []; } catch (e) { originals = []; }
    return {
      candidates: [
        ...originals.filter((url) => url && url !== direct).map((url) => ({ url, verify: true })),
        { url: direct, verify: false }
      ]
    };
  }

  // ---------- hover button ----------
  let mx = -1, my = -1;
  let pointerInside = false;
  let current = null;
  let rafPending = false;
  let hideTimer = 0;
  let stateTimer = 0;

  let placedOutside = false;

  // A corner inside the visible part of the picture ("top-left", "bottom-right", ...).
  function insideCorner(r, corner) {
    const pad = 8;
    const visTop = Math.max(r.top, 0), visBottom = Math.min(r.bottom, innerHeight);
    const visLeft = Math.max(r.left, 0), visRight = Math.min(r.right, innerWidth);
    const atTop = corner.startsWith('top'), atLeft = corner.endsWith('left');
    let top = atTop ? visTop + pad : visBottom - BTN - pad;
    let left = atLeft ? visLeft + pad : visRight - BTN - pad;
    top = atTop ? Math.min(top, visBottom - BTN - pad) : Math.max(top, visTop + pad);
    left = atLeft ? Math.min(left, visRight - BTN - pad) : Math.max(left, visLeft + pad);
    return { top, left, outside: false, where: corner };
  }

  // Default: just outside the picture so it never covers it. Above the top-right
  // corner if there's room, else beside the picture, else (picture fills the
  // window) inside its top-right corner.
  function outsideSpot(r) {
    const above = r.top - GAP - BTN;
    if (above >= EDGE) {
      const left = Math.min(Math.max(r.right - BTN, EDGE), innerWidth - BTN - EDGE);
      return { top: above, left, outside: true, where: 'above' };
    }
    const top = Math.min(Math.max(r.top, EDGE), Math.min(r.bottom, innerHeight) - BTN);
    if (r.right + GAP + BTN <= innerWidth - EDGE) return { top, left: r.right + GAP, outside: true, where: 'right' };
    if (r.left - GAP - BTN >= EDGE) return { top, left: r.left - GAP - BTN, outside: true, where: 'left' };
    return insideCorner(r, 'top-right');
  }

  // The story screenshot button sits right next to the save button:
  // to its left when they're above the picture, otherwise below it (above it in a bottom corner).
  // The story video button comes next in the same row/column.
  function camSpot(spot, nth) {
    const step = (BTN + 6) * (nth || 1);
    if (spot.where === 'above') return { top: spot.top, left: Math.max(EDGE, spot.left - step) };
    if (String(spot.where).startsWith('bottom')) return { top: spot.top - step, left: spot.left };
    const below = spot.top + step;
    return { top: below + BTN <= innerHeight - EDGE ? below : spot.top - step, left: spot.left };
  }

  function place() {
    if (!current || !current.el.isConnected) return hide();
    const r = current.el.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE || r.bottom < 0 || r.top > innerHeight) return hide();
    const pos = POSITIONS.includes(settings.buttonPosition) ? settings.buttonPosition : 'outside';
    const spot = pos === 'outside' ? outsideSpot(r) : insideCorner(r, pos);
    placedOutside = spot.outside;
    // inside a moved/zoomed viewer, "fixed" counts from the viewer, not the window
    const o = host.parentNode === document.documentElement ? { top: 0, left: 0 } : host.getBoundingClientRect();
    btn.style.top = `${Math.round(spot.top - o.top)}px`;
    btn.style.left = `${Math.round(spot.left - o.left)}px`;
    const story = isActiveStory(current);
    camBtn.classList.toggle('show', story);
    if (story) {
      const c = camSpot(spot, 1);
      camBtn.style.top = `${Math.round(c.top - o.top)}px`;
      camBtn.style.left = `${Math.round(c.left - o.left)}px`;
    }
    const slides = !story && hasSlides(current.el);
    allBtn.classList.toggle('show', slides);
    if (slides) {
      const c = camSpot(spot, 1);
      allBtn.style.top = `${Math.round(c.top - o.top)}px`;
      allBtn.style.left = `${Math.round(c.left - o.left)}px`;
    }
    const storyVid = story && current.kind === 'video';
    vidBtn.classList.toggle('show', storyVid);
    if (storyVid) {
      const c = camSpot(spot, 2);
      vidBtn.style.top = `${Math.round(c.top - o.top)}px`;
      vidBtn.style.left = `${Math.round(c.left - o.left)}px`;
    }
  }

  // While the pointer travels from the picture to a button sitting outside it,
  // it may cross the page or a neighbouring picture: keep the button where it is.
  function headingToButton(x, y) {
    if (!placedOutside || !current || !btn.classList.contains('show')) return false;
    const m = GAP + 6;
    const near = (el) => {
      const b = el.getBoundingClientRect();
      return x >= b.left - m && x <= b.right + m && y >= b.top - m && y <= b.bottom + m;
    };
    return near(btn) || (camBtn.classList.contains('show') && near(camBtn)) || (vidBtn.classList.contains('show') && near(vidBtn)) ||
      (allBtn.classList.contains('show') && near(allBtn));
  }

  function show(found) {
    mount(found.el);
    clearTimeout(hideTimer);
    hideTimer = 0;
    if (!current || current.el !== found.el) {
      current = found;
      if (btn.dataset.state !== 'busy') setState('idle');
      const label = isGifTarget(found) ? 'Save GIF' : found.kind === 'video' ? 'Save video' : 'Save full-size image';
      btn.title = `${label}  (or Alt + click)`;
      btn.setAttribute('aria-label', label);
      checkSlides(found);
    } else {
      current = found;
    }
    place();
    btn.classList.add('show');
  }

  function hide(now) {
    if (now) {
      clearTimeout(hideTimer);
      hideTimer = 0;
      btn.classList.remove('show');
      camBtn.classList.remove('show');
      vidBtn.classList.remove('show');
      allBtn.classList.remove('show');
      current = null;
      return;
    }
    if (hideTimer) return;
    hideTimer = setTimeout(() => {
      hideTimer = 0;
      btn.classList.remove('show');
      camBtn.classList.remove('show');
      vidBtn.classList.remove('show');
      allBtn.classList.remove('show');
      current = null;
    }, 140);
  }

  function update() {
    rafPending = false;
    if (!settings.hoverButton || standingDown || mx < 0) return hide(true);
    const top = stackAt(mx, my)[0];
    if (top === host || headingToButton(mx, my)) { // on / heading to our button
      clearTimeout(hideTimer);
      hideTimer = 0;
      if (current) place(); // follow the picture if the page scrolls
      return;
    }
    const found = findImageAt(mx, my);
    if (found) show(found);
    else hide();
  }

  function schedule() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(update);
  }

  const track = (e) => { // on window, and from the very start, so a site can't swallow it first
    mx = e.clientX; my = e.clientY;
    pointerInside = true;
    if (settings.hoverButton) schedule();
    if (e.altKey && staleCopySeen && !staleHinted && findImageAt(mx, my)) hintRefresh(); // about to Alt + click
  };
  for (const type of ['mousemove', 'pointermove']) on(window, type, track, { capture: true, passive: true });

  on(document, 'mouseover', () => { pointerInside = true; }, { capture: true, passive: true });
  on(document, 'mouseout', (e) => {
    if (!e.relatedTarget) { pointerInside = false; hide(); }
  }, { capture: true, passive: true });
  on(window, 'scroll', () => { if (current || settings.hoverButton) schedule(); }, { capture: true, passive: true });
  on(window, 'resize', () => { if (current) schedule(); }, { passive: true });
  on(window, 'blur', () => hide(true));

  // Every half second: notice photos that arrive under a mouse that isn't moving, and
  // re-attach our listeners (a page that rebuilds itself while loading throws them
  // away without a word; attaching one that is still there changes nothing).
  function heartbeat() {
    if (!alive()) { shutDown(); return; }
    for (const [target, type, fn, opts] of wired) target.addEventListener(type, fn, opts);
    if (settings.hoverButton && pointerInside && !document.hidden && mx >= 0 && !hideTimer &&
        (!current || !current.el.isConnected || !host.isConnected)) schedule();
  }
  const beat = setInterval(heartbeat, 500);
  cleanups.push(() => clearInterval(beat));

  on(btn, 'mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  on(btn, 'pointerdown', (e) => e.stopPropagation());
  on(btn, 'click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (current) save(current);
  });
  on(camBtn, 'mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  on(camBtn, 'pointerdown', (e) => e.stopPropagation());
  on(camBtn, 'click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (current) storyShot(current.el);
  });
  on(vidBtn, 'mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  on(vidBtn, 'pointerdown', (e) => e.stopPropagation());
  on(vidBtn, 'click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (current) storyVideo(current.el);
  });

  on(allBtn, 'mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  on(allBtn, 'pointerdown', (e) => e.stopPropagation());
  on(allBtn, 'click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (album && album.code) saveSlides(album.code);
  });

  // ---------- Alt + click ----------
  function altHit(e) {
    if (standingDown || !settings.altClick || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.button !== 0) return null;
    if (e.target === host) return null;
    return findImageAt(e.clientX, e.clientY);
  }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    on(window, type, (e) => { if (altHit(e)) e.stopImmediatePropagation(); }, true);
  }
  on(window, 'click', (e) => {
    const found = altHit(e);
    if (!found) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    save(found);
  }, true);

  // ---------- saving ----------
  function setState(state) {
    btn.dataset.state = state;
    clearTimeout(stateTimer);
    if (state === 'done' || state === 'error') {
      stateTimer = setTimeout(() => { btn.dataset.state = 'idle'; }, 1400);
    }
  }

  let toastTimer = 0;
  // mode: 'wait' (spinner), 'info' (a notice, not a result) or 'long' (a notice worth reading; wraps)
  function toast(html, isError, mode) {
    mount();
    const waiting = mode === 'wait';
    const info = mode === 'info';
    const long = mode === 'long' || info;
    toastDot.innerHTML = isError ? ICONS.error : waiting ? ICONS.busy : info ? ICONS.info : ICONS.done;
    toastMsg.innerHTML = html;
    toastEl.classList.toggle('err', !!isError);
    toastEl.classList.toggle('wait', waiting);
    toastEl.classList.toggle('info', info);
    toastEl.classList.toggle('long', long);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), waiting ? 60000 : long ? 8000 : isError ? 3200 : 2400);
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function readAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  function canvasDataUrl(img) {
    try {
      if (!img.naturalWidth) return null;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/png');
    } catch (e) { return null; }
  }

  async function asGifBlob(blob) {
    if (/^image\/gif/i.test(blob.type)) return blob;
    try {
      const head = new Uint8Array(await blob.slice(0, 6).arrayBuffer());
      if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38 &&
          (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) {
        return new Blob([blob], { type: 'image/gif' });
      }
    } catch (e) { /* keep the original blob */ }
    return blob;
  }

  // blob: URLs only exist inside this page, so turn them into data: URLs first.
  // A GIF drawn onto a canvas is one frame — never do that.
  async function portable(candidates, imgEl) {
    const keepGif = (imgEl && urlLooksLikeGif(imgEl.currentSrc || imgEl.src)) ||
      candidates.some((c) => /^data:image\/gif/i.test(c.url) || /\.gif([?#]|$)/i.test(c.url));
    const out = [];
    for (const c of candidates) {
      if (!c.url.startsWith('blob:')) { out.push(c); continue; }
      try {
        const blob = await asGifBlob(await (await fetch(c.url)).blob());
        out.push({ url: await readAsDataUrl(blob), verify: false });
      } catch (e) {
        if (keepGif) continue;
        const d = imgEl && canvasDataUrl(imgEl);
        if (d) out.push({ url: d, verify: false });
      }
    }
    return out;
  }

  function candidatesFor(found) {
    if (found.kind === 'img') return R.candidatesForImg(found.el, document.baseURI);
    return R.candidatesForUrl(found.url, document.baseURI);
  }

  function postCode(el) { // the Instagram post a photo belongs to
    const a = el.closest && el.closest('a[href]');
    const m = a && (a.getAttribute('href') || '').match(POST_LINK);
    return m ? m[1] : igContext(el).code || '';
  }

  // Instagram: put the largest copy of each photo (known to the page helper) in front.
  // lists: one candidate list per photo. el: the photo itself, when saving just one.
  async function withLargestIg(lists, el) {
    if (!IG) return lists;
    const urls = lists.flat().map((c) => c.url).filter((u) => /^https?:/i.test(u));
    if (!urls.length) return lists;
    const ask = igAsk({ photos: [...new Set(urls)], code: (el && postCode(el)) || '' });
    const res = await Promise.race([ask, new Promise((r) => setTimeout(r, 6000, null))]);
    if (!res || !res.photos) return lists;
    return lists.map((cands) => {
      const best = cands.map((c) => res.photos[c.url]).find(Boolean);
      return best && !cands.some((c) => c.url === best) ? [{ url: best, verify: true }, ...cands] : cands;
    });
  }

  // The page's other pictures, so the background can look for a bigger copy of this
  // photo among them.
  async function otherPictures(found, candidates) {
    if (isGifTarget(found)) return null;
    try {
      const mine = new Set(candidates.map((c) => c.url));
      const others = [];
      for (const it of (await collectMedia('pictures')).items) {
        if (it.kind !== 'image') continue;
        if (it.candidates.some((c) => mine.has(c.url))) { // this very photo: take over its other addresses
          for (const c of it.candidates) if (!mine.has(c.url)) { mine.add(c.url); candidates.push({ url: c.url, verify: true }); }
        } else others.push({ thumb: it.thumb, w: it.w, h: it.h, candidates: it.candidates });
      }
      (await withLargestIg(others.map((o) => o.candidates))).forEach((c, n) => { others[n].candidates = c; });
      const el = found.kind === 'img' ? found.el : null;
      const real = candidates.filter((c) => !c.verify).pop() || candidates[0];
      const seenAs = el && /^https?:/i.test(el.currentSrc) ? el.currentSrc : real && real.url;
      return { shown: { url: seenAs, w: el ? el.naturalWidth : 0, h: el ? el.naturalHeight : 0 }, others };
    } catch (e) { return null; } // never let the search stop a save
  }

  async function save(found) {
    if (!alive()) {
      toast('Quick Image Saver was updated — <b>refresh this page</b> to keep saving.', true);
      return false;
    }
    const showOnButton = current && current.el === found.el;
    if (showOnButton) setState('busy');
    let slowTimer = 0;
    try {
      let candidates;
      let name = null;
      let video = null;
      let page = null;
      if (found.kind === 'video') {
        const req = await videoRequest(found.el);
        candidates = req.candidates;
        name = req.name || null;
        video = req.video || null;
      } else {
        candidates = await portable(candidatesFor(found), found.kind === 'img' ? found.el : null);
        [candidates] = await withLargestIg([candidates], found.el);
        page = await otherPictures(found, candidates);
      }
      if (!candidates.length && !(video && (video.dash || video.tiktok))) throw new Error('No image address found');
      if (video && (video.dash || video.tiktok)) {
        slowTimer = setTimeout(() => toast('Getting the best quality…', false, 'wait'), 900);
      } else if (found.kind !== 'video' && !isGifTarget(found)) {
        slowTimer = setTimeout(() => toast('Finding the largest version…', false, 'wait'), 900);
      } else if (isGifTarget(found)) {
        slowTimer = setTimeout(() => toast('Getting the full GIF…', false, 'wait'), 900);
      }
      const send = (msg) => chrome.runtime.sendMessage(msg).catch(async (e) => {
        if (!/receiving end|establish connection/i.test(String(e))) throw e;
        await new Promise((r) => setTimeout(r, 400)); // the extension was just waking up
        return chrome.runtime.sendMessage(msg);
      });
      const res = await send({
        type: 'save', candidates, pageUrl: location.href, name, video, kind: found.kind === 'video' ? 'video' : 'image', ...page
      });
      clearTimeout(slowTimer);
      if (res && res.ok) {
        if (showOnButton) setState('done');
        toast(`Saved <b>${esc(res.filename)}</b>${res.quality ? ` · ${esc(res.quality)}` : ''}`);
        return true;
      }
      throw new Error((res && res.error) || 'Could not save this image');
    } catch (err) {
      clearTimeout(slowTimer);
      if (showOnButton) setState('error');
      const msg = /context invalidated/i.test(String(err && err.message))
        ? 'Quick Image Saver was updated — <b>refresh this page</b> to keep saving.'
        : esc((err && err.message) || 'Could not save this image');
      toast(msg, true);
      return false;
    }
  }

  // ---------- Instagram: every slide of a post ----------
  let album = null; // the post under the mouse: { el, code, count }
  const hasSlides = (el) => !!album && album.el === el;

  // Signs on the page that a post has several slides, for posts whose data went by
  // before the helper was there: the arrows over the photo, or the grid's small icon.
  function looksLikeSlides(el) {
    const a = el.closest('a[href]');
    if (a && POST_LINK.test(a.getAttribute('href') || '')) return !!a.querySelector('svg[aria-label="Carousel"]');
    let box = el.parentElement;
    for (let i = 0; box && box !== document.body && i < 16; i++, box = box.parentElement) {
      if (box.querySelector('button[aria-label="Next"], button[aria-label="Go back"]')) return !box.querySelector('a[href*="/p/"] img');
      if (box.tagName === 'ARTICLE') break;
    }
    return false;
  }

  async function checkSlides(found) {
    album = null;
    if (!IG || onStoryPage() || found.kind === 'bg') return;
    const el = found.el;
    const code = postCode(el);
    if (!code) return;
    const res = await igAsk({ slides: 'count', code });
    if (!current || current.el !== el) return;
    if (!res || res.error) return;
    const count = res.count || 0;
    if (!(res.several === null ? looksLikeSlides(el) : res.several)) return;
    album = { el, code, count };
    allBtn.querySelector('.count').textContent = count > 1 ? count : '';
    const label = count > 1 ? `Save all ${count} slides` : 'Save all slides';
    allBtn.title = label;
    allBtn.setAttribute('aria-label', label);
    place();
  }

  let slidesBusy = false;
  async function saveSlides(code) {
    if (slidesBusy) { toast('Still saving the last post’s slides…', false, 'info'); return; }
    slidesBusy = true;
    allBtn.dataset.state = 'busy';
    let state = 'error';
    try {
      if (!alive()) throw new Error('context invalidated');
      toast('Getting the slides…', false, 'wait');
      const res = await igAsk({ slides: 'all', code });
      if (!res) throw new Error('Refresh this Instagram page, then try again');
      if (!res.files) throw new Error(res.error || 'Couldn’t find this post’s slides');
      const files = res.files;
      const total = Math.max(files.length, res.total || 0);
      const missed = [];
      for (let i = files.length; i < total; i++) missed.push(i + 1);
      let next = 0;
      let saved = 0;
      let stale = false;
      const progress = () => toast(`Saving slides… <b>${saved} of ${total}</b>`, false, 'wait');
      progress();
      const worker = async () => {
        while (next < files.length && !stale) {
          const i = next++;
          const f = files[i];
          let ok = false;
          for (let go = 0; go < 2 && !ok && !stale && (f.url || f.dash); go++) {
            try {
              const r = await chrome.runtime.sendMessage({
                type: 'save', kind: f.kind, name: f.name, pageUrl: location.href,
                candidates: f.url ? [{ url: f.url, verify: false }] : [],
                video: f.kind === 'video' ? { url: f.url, w: f.width, h: f.height, dash: f.dash } : null
              });
              ok = !!(r && r.ok);
            } catch (e) { stale = !alive(); }
          }
          if (ok) { saved++; progress(); } else missed.push(i + 1);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (stale) throw new Error('context invalidated');
      if (!saved) throw new Error('Couldn’t save these slides — refresh the page and try again');
      if (missed.length) {
        missed.sort((a, b) => a - b);
        toast(`Saved ${saved} of ${total} slides. Missing: <b>${missed.join(', ')}</b>`, true, 'long');
      } else {
        state = 'done';
        toast(`Saved all <b>${total} slides</b>`);
      }
    } catch (err) {
      toast(/context invalidated/i.test(String(err && err.message))
        ? 'Quick Image Saver was updated — <b>refresh this page</b> to keep saving.'
        : esc((err && err.message) || 'Couldn’t save the slides'), true);
    } finally {
      slidesBusy = false;
      allBtn.dataset.state = state;
      setTimeout(() => { if (!slidesBusy) allBtn.dataset.state = 'idle'; }, 1400);
    }
  }

  // ---------- Instagram story screenshot ----------
  // Saves exactly what's on screen inside the story frame: the picture or the
  // current video frame plus Instagram's own header (profile picture,
  // username, time) and anything drawn on top (text, stickers). Our own
  // buttons and Instagram's "Reply to…" bar are hidden for the moment of the shot.
  const onStoryPage = () => IG && /^\/stories\//.test(location.pathname);

  // The big story in the middle (not the small previews of the next/previous ones).
  function isActiveStory(found) {
    if (!found || !onStoryPage() || found.kind === 'bg') return false;
    return found.el.getBoundingClientRect().height >= innerHeight * 0.5;
  }

  function activeStoryMedia() {
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('video, img')) {
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      if (w <= 0 || h < innerHeight * 0.5) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.05) continue;
      if (w * h > bestArea) { best = el; bestArea = w * h; }
    }
    return best;
  }

  function storyPath() {
    const m = location.pathname.match(/^\/stories\/([^/]+)\/(\d+)?/);
    if (!m || m[1] === 'highlights') return { user: '', pk: '' };
    return { user: m[1], pk: m[2] || '' };
  }

  // The frame to capture: the smallest box that holds both the picture and the
  // poster's username link at its top.
  function storyFrame(media) {
    const mr = media.getBoundingClientRect();
    const path = storyPath();
    let header = null;
    let user = path.user;
    for (const a of document.querySelectorAll('a[href]')) {
      let p;
      try { p = new URL(a.href, location.href); } catch (e) { continue; }
      if (!/(^|\.)instagram\.com$/i.test(p.hostname)) continue;
      const m = p.pathname.match(/^\/([A-Za-z0-9._]{1,30})\/?$/);
      if (!m || ['stories', 'explore', 'reels', 'direct', 'accounts'].includes(m[1])) continue;
      if (path.user && m[1] !== path.user) continue;
      const r = a.getBoundingClientRect();
      if (!r.width || r.left < mr.left - 4 || r.right > mr.right + 4) continue;
      if (r.top < mr.top - 140 || r.top > mr.top + mr.height * 0.25) continue;
      header = a;
      user = user || m[1];
      break;
    }
    let el = media;
    let rect = { left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom };
    if (header) {
      for (let a = media.parentElement; a && a !== document.body; a = a.parentElement) {
        if (!a.contains(header)) continue;
        const r = a.getBoundingClientRect();
        if (r.width <= mr.width * 1.3) { el = a; rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }
        break;
      }
      if (el === media) { // no tight frame found: stretch the picture's box up to include the username
        const hr = header.getBoundingClientRect();
        rect.top = Math.min(rect.top, hr.top - 12);
      }
    }
    rect.left = Math.max(0, rect.left);
    rect.top = Math.max(0, rect.top);
    rect.right = Math.min(innerWidth, rect.right);
    rect.bottom = Math.min(innerHeight, rect.bottom);
    return { el, rect, user, header };
  }

  // Hide Instagram's "Reply to…" bar (and the like/share icons next to it) if it sits inside the frame.
  function hideReplyBar(rect, hidden) {
    const frameH = rect.bottom - rect.top;
    for (const input of document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]')) {
      const ir = input.getBoundingClientRect();
      if (!ir.width || ir.bottom < rect.top || ir.top > rect.bottom || ir.right < rect.left || ir.left > rect.right) continue;
      let row = input;
      for (let a = input.parentElement; a && a !== document.body; a = a.parentElement) {
        const r = a.getBoundingClientRect();
        if (r.height > frameH * 0.25 || r.left < rect.left - 2 || r.right > rect.right + 2) break;
        row = a;
      }
      if (hidden.some(([el]) => el === row)) continue;
      // opacity hides the whole row; unlike visibility, nothing inside it can override that
      hidden.push([row, ['opacity', 'transition'].map((k) => [k, row.style.getPropertyValue(k), row.style.getPropertyPriority(k)])]);
      row.style.setProperty('transition', 'none', 'important');
      row.style.setProperty('opacity', '0', 'important');
    }
  }

  const twoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30))));

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  let shooting = false;
  function setCamState(state) {
    camBtn.dataset.state = state;
    if (state === 'done' || state === 'error') setTimeout(() => { camBtn.dataset.state = 'idle'; }, 1400);
  }

  async function storyShot(media) {
    if (shooting) return;
    if (!alive()) { toast('Quick Image Saver was updated — <b>refresh this page</b> to keep saving.', true); return; }
    if (!onStoryPage()) { toast('Open an Instagram story to take a story screenshot.', true); return; }
    media = media || activeStoryMedia();
    if (!media) { toast('Couldn’t find the story on screen — try again once it has loaded.', true); return; }
    shooting = true;
    const frame = storyFrame(media);
    const path = storyPath();
    const name = `${frame.user || 'instagram'}_story_${path.pk || stamp()}_screenshot`;
    const hidden = [];
    let res = null;
    let error = '';
    try {
      hideReplyBar(frame.rect, hidden);
      host.style.setProperty('display', 'none', 'important'); // our buttons + messages
      await twoFrames(); // let the page repaint without them before the picture is taken
      const r = frame.rect;
      res = await chrome.runtime.sendMessage({
        type: 'story-shot',
        rect: { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top },
        viewport: { w: innerWidth, h: innerHeight },
        name,
        pageUrl: location.href
      });
    } catch (e) {
      error = (e && e.message) || '';
    } finally {
      for (const [el, props] of hidden) {
        for (const [k, value, priority] of props) {
          if (value) el.style.setProperty(k, value, priority); else el.style.removeProperty(k);
        }
      }
      host.style.setProperty('display', 'block', 'important');
      shooting = false;
    }
    if (res && res.ok) {
      if (camBtn.classList.contains('show')) setCamState('done');
      toast(`Saved <b>${esc(res.filename)}</b>${res.size ? ` · ${esc(res.size)}` : ''}`);
    } else {
      if (camBtn.classList.contains('show')) setCamState('error');
      toast(esc((res && res.error) || error || 'Couldn’t take the screenshot'), true);
    }
  }

  // ---------- Instagram story video with the username ----------
  // Saves the story's video (sharpest copy) with Instagram's header drawn on
  // every frame: profile picture, username and time, measured from the page so
  // it sits where Instagram shows it.

  // The part of the element the video picture really covers (object-fit), in CSS pixels.
  function videoBox(v) {
    const r = v.getBoundingClientRect();
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return { left: r.left, top: r.top, width: r.width, height: r.height };
    const fit = getComputedStyle(v).objectFit;
    const s = fit === 'cover' ? Math.max(r.width / vw, r.height / vh)
      : fit === 'fill' ? r.width / vw
      : Math.min(r.width / vw, r.height / vh);
    return { left: r.left + (r.width - vw * s) / 2, top: r.top + (r.height - vh * s) / 2, width: vw * s, height: vh * s };
  }

  function seenOpacity(el, stop) {
    let o = 1;
    for (let a = el, i = 0; a && a !== stop && i < 8; a = a.parentElement, i++) o *= parseFloat(getComputedStyle(a).opacity) || 1;
    return o;
  }

  function colorWithOpacity(color, o) {
    const m = /rgba?\(([^)]+)\)/.exec(color || '');
    if (!m) return `rgba(255,255,255,${(0.7 * o).toFixed(3)})`;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    const a = (p.length > 3 ? p[3] : 1) * o;
    return `rgba(${p[0] | 0},${p[1] | 0},${p[2] | 0},${a.toFixed(3)})`;
  }

  function headerSpec(media) {
    const frame = storyFrame(media);
    const box = videoBox(media);
    const fr = frame.rect;
    const spec = { frameW: box.width, user: frame.user || '', timeText: '' };
    const rel = (r) => ({ x: r.left - box.left, y: r.top - box.top });
    let rowCy = null;
    const link = frame.header;
    if (link && spec.user) {
      const named = [link, ...link.querySelectorAll('*')].filter((e) => (e.textContent || '').trim() === spec.user);
      const nameEl = named[named.length - 1] || link;
      const nr = nameEl.getBoundingClientRect();
      if (nr.width && nr.height) {
        const cs = getComputedStyle(nameEl);
        rowCy = nr.top + nr.height / 2;
        spec.name = {
          x: rel(nr).x,
          cy: rowCy - box.top,
          size: parseFloat(cs.fontSize) || 14,
          weight: cs.fontWeight || 600,
          family: cs.fontFamily || ''
        };
      }
    }
    const nearRow = (r) => (rowCy == null ? r.top >= fr.top - 4 && r.bottom <= fr.top + 130 : Math.abs(r.top + r.height / 2 - rowCy) < 26);

    // Profile picture: a small round-ish image on the header row, left of the name.
    let best = null;
    for (const img of document.querySelectorAll('img')) {
      const r = img.getBoundingClientRect();
      if (r.width < 14 || r.width > 72 || Math.abs(r.width - r.height) > 4) continue;
      if (r.left < fr.left - 2 || r.right > fr.right + 2 || !nearRow(r)) continue;
      if (spec.name && r.left > spec.name.x + box.left) continue;
      const src = img.currentSrc || img.src || '';
      if (!/^https:/.test(src)) continue;
      const d = Math.abs(r.left - fr.left);
      if (!best || d < best.d) best = { img, r, d, src };
    }
    if (best) {
      const p = rel(best.r);
      spec.avatar = { x: p.x, y: p.y, size: (best.r.width + best.r.height) / 2 };
      spec.avatarUrl = best.src;
      if (rowCy == null) rowCy = best.r.top + best.r.height / 2;
    }

    // Time ("5h"): a <time> element on the same row.
    for (const t of document.querySelectorAll('time')) {
      const r = t.getBoundingClientRect();
      if (!r.width || r.left < fr.left - 2 || r.right > fr.right + 2 || !nearRow(r)) continue;
      const text = (t.textContent || '').trim();
      if (!text || text.length > 24) continue;
      const cs = getComputedStyle(t);
      spec.timeText = text;
      spec.time = {
        x: r.left - box.left,
        cy: r.top + r.height / 2 - box.top,
        size: parseFloat(cs.fontSize) || 14,
        weight: cs.fontWeight || 400,
        family: cs.fontFamily || '',
        color: colorWithOpacity(cs.color, seenOpacity(t, frame.el))
      };
      break;
    }

    // Header sitting above the picture (not on it): move it onto the picture's top edge.
    const tops = [spec.avatar && spec.avatar.y, spec.name && spec.name.cy - spec.name.size / 2, spec.time && spec.time.cy - spec.time.size / 2]
      .filter((v) => typeof v === 'number');
    const minTop = tops.length ? Math.min(...tops) : 0;
    if (minTop < 6) {
      const shift = 16 - minTop;
      if (spec.avatar) spec.avatar.y += shift;
      if (spec.name) spec.name.cy += shift;
      if (spec.time) spec.time.cy += shift;
    }
    return spec;
  }

  let vidBusy = false;
  let vidToastTimer = 0;
  function setVidState(state) {
    vidBtn.dataset.state = state;
    if (state === 'done' || state === 'error') setTimeout(() => { vidBtn.dataset.state = 'idle'; }, 1400);
  }

  function storyVideoProgress(pct) {
    if (!vidBusy) return;
    clearTimeout(vidToastTimer);
    toast(`Adding the username to the video… <b>${Math.max(0, Math.min(100, pct | 0))}%</b>`, false, 'wait');
  }

  async function storyVideo(media) {
    if (vidBusy) { toast('Still working on the last story video…', false, 'info'); return; }
    if (!alive()) { toast('Quick Image Saver was updated — <b>refresh this page</b> to keep saving.', true); return; }
    if (!onStoryPage()) { toast('Open an Instagram story to save it with the username.', true); return; }
    media = media || activeStoryMedia();
    if (!media) { toast('Couldn’t find the story on screen — try again once it has loaded.', true); return; }
    if (media.tagName !== 'VIDEO') {
      toast('This story is a photo — use the <b>camera</b> button to save it with the username.', false, 'info');
      return;
    }
    vidBusy = true;
    if (vidBtn.classList.contains('show')) setVidState('busy');
    vidToastTimer = setTimeout(() => toast('Getting the story video…', false, 'wait'), 300);
    try {
      const overlay = headerSpec(media);
      const req = await videoRequest(media);
      const path = storyPath();
      const name = req.name || `${overlay.user || 'instagram'}_story_${path.pk || stamp()}`;
      const res = await chrome.runtime.sendMessage({
        type: 'story-video', video: req.video || null, candidates: req.candidates, name, overlay, pageUrl: location.href
      });
      clearTimeout(vidToastTimer);
      if (!res || !res.ok) throw new Error((res && res.error) || 'Couldn’t save the story video');
      if (vidBtn.classList.contains('show')) setVidState('done');
      toast(`Saved <b>${esc(res.filename)}</b>${res.quality ? ` · ${esc(res.quality)}` : ''}`);
    } catch (err) {
      clearTimeout(vidToastTimer);
      if (vidBtn.classList.contains('show')) setVidState('error');
      const msg = /context invalidated/i.test(String(err && err.message))
        ? 'Quick Image Saver was updated — <b>refresh this page</b> to keep saving.'
        : esc((err && err.message) || 'Couldn’t save the story video');
      toast(msg, true);
    } finally {
      vidBusy = false;
    }
  }

  // ---------- "save all on page" (popup) ----------
  function collectAll() {
    const items = [];
    const seen = new Set();
    for (const img of Array.from(document.images)) {
      const r = img.getBoundingClientRect();
      const w = Math.max(img.naturalWidth || 0, r.width);
      const h = Math.max(img.naturalHeight || 0, r.height);
      if (w < 100 || h < 100) continue;
      const cands = R.candidatesForImg(img, document.baseURI).filter((c) => !c.url.startsWith('blob:'));
      if (!cands.length) continue;
      const key = cands[cands.length - 1].url;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(cands);
    }
    return items;
  }

  // ---------- the gallery (gallery/) ----------
  // Everything on this page that can be saved: pictures, background pictures,
  // links to pictures, and videos (on Instagram, X and TikTok: every video the
  // site has loaded so far, from the page helpers).
  function* everything(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot && el !== host) yield* everything(el.shadowRoot);
    }
  }

  // mode true: pictures only, while running down the page (see sweepPage)
  // mode 'pictures': every picture but no videos, for the save button
  async function collectMedia(mode) {
    const quick = mode === true;
    const videos = !mode;
    const items = [];
    const seen = new Map(); // any address of an item -> the item
    const add = (it, keys) => {
      keys = keys.filter(Boolean);
      const had = keys.map((k) => seen.get(k)).find(Boolean);
      if (had) {
        // the same picture again (another size): keep one, with the bigger numbers
        if ((it.w || 0) * (it.h || 0) > (had.w || 0) * (had.h || 0)) { had.w = it.w; had.h = it.h; if (it.thumb) had.thumb = it.thumb; }
        if (!it.linked) had.linked = false;
        if (it.kind === 'image' && had.kind === 'image') { // keep every address: the largest is chosen on saving
          const more = it.candidates.filter((c) => !had.candidates.some((x) => x.url === c.url)).map((c) => ({ url: c.url, verify: true }));
          had.candidates = [...had.candidates, ...more].slice(0, 24);
        }
        if (it.kind === 'video' && !had.thumb) had.thumb = it.thumb;
      } else items.push(it);
      for (const k of keys) if (!seen.has(k)) seen.set(k, had || it);
    };
    const addPicture = (cands, extra) => {
      if (cands.length) add(Object.assign({ kind: 'image', candidates: cands, w: 0, h: 0, thumb: '' }, extra), cands.map((c) => c.url));
    };

    // what turned up while running down the page (some sites drop photos again once they scroll away)
    if (!quick && swept.path === location.pathname) {
      for (const it of swept.items) add({ ...it }, it.kind === 'video' ? ['v:' + it.name] : it.candidates.map((c) => c.url));
    }

    let note = '';
    const addVideo = (r) => add({
      kind: 'video', name: r.name || '', w: r.width || 0, h: r.height || 0, thumb: r.thumb || '', duration: r.duration || 0,
      candidates: r.url ? [{ url: r.url, verify: false }] : [],
      video: { url: r.url || '', w: r.width || 0, h: r.height || 0, dash: r.dash || '', ...(r.copies ? { tiktok: r.copies } : {}) }
    }, ['v:' + (r.name || r.url)]);
    if (videos && window.top === window && (IG || XSITE || TTSITE)) {
      const res = await (IG ? igAsk : XSITE ? xAsk : ttAsk)({ list: true });
      if (res && Array.isArray(res.list)) res.list.forEach(addVideo);
      else note = 'refresh'; // this tab was open before the extension updated
    }
    let asked = 0;
    for (const v of videos ? document.querySelectorAll('video') : []) {
      const direct = directVideoSrc(v);
      const poster = R.abs(v.getAttribute('poster'), document.baseURI) || '';
      const size = { width: v.videoWidth || 0, height: v.videoHeight || 0, thumb: poster, duration: Number.isFinite(v.duration) ? v.duration : 0 };
      if (IG || XSITE || TTSITE) {
        if (!bigEnough(v) || ++asked > 12) continue;
        try {
          const q = await videoRequest(v);
          const vid = q.video || {};
          addVideo({ ...size, url: vid.url || (q.candidates[0] && q.candidates[0].url), width: vid.w || size.width, height: vid.h || size.height, dash: vid.dash, copies: vid.tiktok, name: q.name });
        } catch (e) { /* not found: skip it */ }
      } else if (direct) addVideo({ ...size, url: direct });
    }

    let blobs = 0;
    let budget = 15000; // elements checked for background pictures
    for (const el of everything(document)) {
      const tag = el.tagName;
      if (tag === 'IMG') {
        const r = el.getBoundingClientRect();
        let w = el.naturalWidth || Math.round(r.width);
        let h = el.naturalHeight || Math.round(r.height);
        // not loaded yet: its size is unknown, not small
        const waiting = !el.complete || el.naturalWidth < 40 && /^(data:|$)/.test(el.getAttribute('src') || '') || el.loading === 'lazy' && !el.naturalWidth;
        const tiny = +el.getAttribute('width') > 0 && +el.getAttribute('width') < 40 || +el.getAttribute('height') > 0 && +el.getAttribute('height') < 40;
        if (tiny || !waiting && (Math.max(w, r.width) < 40 || Math.max(h, r.height) < 40)) continue;
        if (waiting && (w < 40 || h < 40)) { w = 0; h = 0; }
        let cands = R.candidatesForImg(el, document.baseURI).filter((c) => !waiting || !/^data:/i.test(c.url));
        if (cands.some((c) => c.url.startsWith('blob:'))) {
          if (!videos) continue;
          if (++blobs > 25) continue;
          cands = await portable(cands, el);
        }
        const widest = Math.max(0, ...R.parseSrcset(el.getAttribute('srcset'), document.baseURI).map((s) => s.w));
        if (widest > w && w) { h = Math.round(h * widest / w); w = widest; }
        const shown = el.currentSrc || el.src || '';
        const real = cands.filter((c) => !c.verify).pop();
        const thumb = /^https?:/i.test(shown) ? shown : (real || cands[0] || {}).url;
        addPicture(cands, { w, h, thumb, alt: (el.alt || '').slice(0, 120) });
      } else if (tag === 'A') {
        const href = R.abs(el.getAttribute('href'), document.baseURI);
        if (href && /^https?:/i.test(href) && R.looksLikeImageUrl(href) && !/\/(wiki|File:)/.test(href)) {
          addPicture(R.candidatesForUrl(href, document.baseURI), { thumb: href, linked: true });
        }
      } else if (tag === 'NOSCRIPT') {
        // lazy-loading plugins keep the real picture in here
        const inner = /<img/i.test(el.textContent) && new DOMParser().parseFromString(el.textContent, 'text/html');
        for (const im of inner ? inner.querySelectorAll('img') : []) {
          if (+im.getAttribute('width') === 1 || +im.getAttribute('height') === 1) continue; // visitor counters
          const c = R.candidatesForImg(im, document.baseURI).filter((x) => R.looksLikeImageUrl(x.url));
          if (c.length) addPicture(c, { thumb: (c.filter((x) => !x.verify).pop() || c[0]).url, linked: true });
        }
      } else if (!quick && tag !== 'VIDEO' && tag !== 'SCRIPT' && tag !== 'STYLE' && el instanceof HTMLElement && budget-- > 0) {
        const bg = bgUrl(el);
        if (!bg || !/^(https?|data:image)/i.test(bg)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        addPicture(R.candidatesForUrl(bg, document.baseURI), { thumb: bg });
      }
    }
    // the picture the page offers for link previews (often the full-size lead photo)
    if (!quick && window.top === window) {
      for (const m of document.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]')) {
        const u = R.abs(m.content, document.baseURI);
        if (u && /^https?:/i.test(u)) addPicture(R.candidatesForUrl(u, document.baseURI), { thumb: u, linked: true });
      }
    }
    if (!videos) return { items };
    const pics = items.filter((i) => i.kind === 'image');
    (await withLargestIg(pics.map((i) => i.candidates))).forEach((c, n) => { pics[n].candidates = c; });
    return { items, note, host: location.hostname, url: location.href, title: document.title };
  }

  // Run down the page so everything on it loads, gather as we go, then go back to where
  // the reader was. Any click, key or mouse wheel stops it early.
  const swept = { path: '', items: [], keys: new Set() };
  let sweeping = null;

  function scroller() {
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight > innerHeight + 40 && getComputedStyle(root).overflowY !== 'hidden') return root;
    let best = root;
    let size = 0.3 * innerWidth * innerHeight;
    for (const el of document.querySelectorAll('div, main, section, article, ul')) {
      if (el.scrollHeight <= el.clientHeight + 40) continue;
      const a = el.clientWidth * el.clientHeight;
      if (a > size && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) { size = a; best = el; }
    }
    return best;
  }

  function sweepPage(opts) {
    if (!sweeping) sweeping = runDown(opts || {}).finally(() => { sweeping = null; });
    return sweeping;
  }

  async function runDown({ ms = 12000, further = false }) {
    if (document.hidden) return { stopped: true };
    if (swept.path !== location.pathname) { swept.path = location.pathname; swept.items = []; swept.keys = new Set(); }
    const start = swept.path;
    const box = scroller();
    const home = box.scrollTop;
    const go = (top) => box.scrollTo({ top, behavior: 'instant' });
    const wait = (t) => new Promise((r) => setTimeout(r, t));
    let stopped = false;
    const stop = (e) => { if (e.isTrusted) stopped = true; };
    const kinds = ['wheel', 'pointerdown', 'keydown', 'touchstart'];
    kinds.forEach((k) => window.addEventListener(k, stop, { capture: true, passive: true }));
    const gather = async () => {
      for (const it of (await collectMedia(true)).items) {
        if (it.candidates.some((c) => swept.keys.has(c.url))) continue;
        it.candidates.forEach((c) => swept.keys.add(c.url));
        swept.items.push(it);
      }
    };
    const until = Date.now() + ms;
    const notice = setTimeout(() => toast('Finding every photo… <b>click to stop</b>', false, 'wait'), 400);
    try {
      if (further) go(Math.max(home, box.scrollHeight - 2 * box.clientHeight));
      await gather();
      while (!stopped && Date.now() < until && location.pathname === start && alive()) {
        const before = box.scrollTop;
        const tall = box.scrollHeight;
        go(before + Math.max(300, box.clientHeight * 0.85));
        await wait(100);
        await gather();
        if (box.scrollTop - before > 2) continue;
        // at the bottom: give an endless page a moment to add more
        for (let i = 0; i < 8 && !stopped && box.scrollHeight <= tall + 2; i++) await wait(200);
        if (box.scrollHeight <= tall + 2) break;
      }
      await wait(250);
      await gather();
    } finally {
      clearTimeout(notice);
      toastEl.classList.remove('show');
      kinds.forEach((k) => window.removeEventListener(k, stop, { capture: true }));
      if (!stopped && location.pathname === start) go(home);
    }
    return { stopped, found: swept.items.length };
  }

  const onMessage = (msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'collect-all') {
      if (window.top !== window) return false;
      const lists = collectAll();
      withLargestIg(lists).then((items) => sendResponse({ items }), () => sendResponse({ items: lists }));
      return true;
    }
    if (msg.type === 'tiktok-post') { // a pasted TikTok link, opened in a background tab
      if (window.top !== window || !TTSITE) return false;
      const m = location.pathname.match(TT_POST);
      ttAsk({ postId: msg.id || (m ? m[2] : ''), user: m ? m[1] : '' }).then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (msg.type === 'story-video-request') {
      if (window.top !== window) return false;
      storyVideo(null);
      sendResponse({ handled: true });
      return false;
    }
    if (msg.type === 'story-video-progress') {
      if (window.top !== window) return false;
      storyVideoProgress(msg.pct);
      return false;
    }
    if (msg.type === 'story-shot-request') {
      if (window.top !== window) return false;
      storyShot(null);
      sendResponse({ handled: true });
      return false;
    }
    if (msg.type === 'save-hovered') {
      if (!pointerInside || mx < 0) return false;
      const found = findImageAt(mx, my);
      if (!found) return false;
      save(found);
      sendResponse({ handled: true });
      return false;
    }
    return false;
  };
  try {
    chrome.runtime.onMessage.addListener(onMessage);
    cleanups.push(() => { try { chrome.runtime.onMessage.removeListener(onMessage); } catch (e) { /* ignore */ } });
  } catch (e) { /* ignore */ }

  // ---------- only one button per page ----------
  // Pages that were open while the extension updated still run the old copy of
  // this script, in a separate space this copy can't reach - only the page is
  // shared. So the current copy hides every other copy's button. Copies from
  // 1.4.4 on also switch themselves off (see on() above and the takeover event).
  let instanceStart = 0; // when the running extension started (set by the background)
  try {
    chrome.storage.local.get({ instanceStart: 0 }).then((s) => { instanceStart = s.instanceStart || 0; }).catch(() => {});
  } catch (e) { /* ignore */ }

  // A page opened after the extension started can't hold an outdated copy of
  // it, so a second button there comes from a second, older install.
  const isDuplicateInstall = (el) =>
    (el.dataset.qisExt && el.dataset.qisExt !== extId) ||
    (instanceStart > 0 && performance.timeOrigin > instanceStart);

  let dupWarned = false;
  function warnDuplicate() {
    if (dupWarned) return;
    dupWarned = true;
    try {
      chrome.storage.local.get({ dupWarnedAt: 0 }).then((s) => {
        chrome.storage.local.set({ duplicateSeenAt: Date.now() });
        if (Date.now() - s.dupWarnedAt < 24 * 3600 * 1000) return;
        chrome.storage.local.set({ dupWarnedAt: Date.now() });
        toast('Two copies of Quick Image Saver are installed. Remove the older one in <b>chrome://extensions</b>.', true, 'long');
      }).catch(() => {});
    } catch (e) { /* ignore */ }
  }

  function newerThanMe(el) {
    const a = String(el.dataset.qisVer || '0').split('.').map((n) => parseInt(n, 10) || 0);
    const b = String(extVersion).split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    }
    return String(el.dataset.qisExt) < extId; // same version: a stable tie-break
  }

  let standingDown = false;
  function silence(el) {
    if (el === host || el.dataset.qisSilenced) return;
    if (isDuplicateInstall(el)) warnDuplicate();
    if (el.dataset.qisExt && el.dataset.qisExt !== extId) {
      // Another install that also has this logic: the newer one keeps its button.
      if (newerThanMe(el)) { standingDown = true; hide(true); }
      return;
    }
    el.dataset.qisSilenced = '1';
    el.style.setProperty('display', 'none', 'important');
    if (!isDuplicateInstall(el)) staleCopySeen = true;
  }

  // Copies from before 1.4.4 can't switch themselves off and still catch
  // Alt + click in this page; say so once instead of silently doing nothing.
  let staleCopySeen = false;
  let staleHinted = false;
  function hintRefresh() {
    if (!staleCopySeen || staleHinted || !settings.altClick) return;
    staleHinted = true;
    toast('Quick Image Saver just updated. <b>Refresh this page</b> so Alt + click works here again.', false, 'info');
  }

  function sweep() {
    document.querySelectorAll('qis-ui').forEach(silence);
  }

  const watcher = new MutationObserver((records) => {
    if (!alive()) { shutDown(); return; }
    for (const r of records) {
      for (const n of r.addedNodes) if (n.nodeName === 'QIS-UI') silence(n);
    }
  });
  try { watcher.observe(document.documentElement, { childList: true }); } catch (e) { /* ignore */ }
  cleanups.push(() => watcher.disconnect());
  // Copies from 1.4.4 on hear this and remove themselves right away (on()'s check)...
  try { document.dispatchEvent(new CustomEvent('qis:takeover')); } catch (e) { /* ignore */ }
  on(document, 'qis:takeover', () => {});
  // ...so whatever is still here is older and gets hidden.
  sweep();

  function shutDown() {
    if (shutDown.done) return;
    shutDown.done = true;
    cleanups.splice(0).forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
    clearTimeout(hideTimer);
    clearTimeout(toastTimer);
    host.remove();
    if (window.__qis && window.__qis.destroy === shutDown) window.__qis = null;
  }

  window.__qis = { destroy: shutDown, version: extVersion, collect: () => collectMedia(), sweep: sweepPage };
})();
