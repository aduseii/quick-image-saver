/*
 * Quick Image Saver — TikTok helper. Runs in TikTok's own page context, after src/ttvideo.js.
 *
 * Notes the video files listed in the data TikTok already loads (the data the
 * page starts with and its own feed responses). If a post isn't known yet, it
 * reads that one post's page, the same way opening it would. It only reads
 * data; it never changes how TikTok works.
 *
 * The extension's content script talks to it through two DOM events:
 *   "qis:tt-req"  { v, id, postId?, user?, src?, poster?, duration? }   or { v, id, list: true }
 *   "qis:tt-res"  { v, id, ack?, result? }
 */
(() => {
  'use strict';

  const V = 1;
  if (window.__qisTT === V) return;
  window.__qisTT = V;

  const T = globalThis.QISTT;
  if (!T) return;
  const MAX_ITEMS = 3000;
  const items = new Map(); // post id -> item, oldest first
  const noop = () => {};
  const str = (v) => (v == null ? '' : String(v));
  const nativeFetch = window.fetch;

  function remember(list) {
    for (const it of list) {
      items.delete(it.id); // newest data sits last
      items.set(it.id, it);
    }
    while (items.size > MAX_ITEMS) items.delete(items.keys().next().value);
  }

  function scanJson(data) {
    try { remember(T.collect(data)); } catch (err) { /* ignore odd shapes */ }
  }

  function scanText(text) {
    if (typeof text !== 'string' || (text.indexOf('playAddr') === -1 && text.indexOf('bitrateInfo') === -1 && text.indexOf('play_addr') === -1)) return;
    try { scanJson(JSON.parse(text)); } catch (err) { /* not JSON */ }
  }

  const isDataUrl = (url) => /\/api\//.test(url) && /tiktok\.com|^\//.test(url);

  try {
    window.fetch = function (input) {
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
        else if (t === 'json') scanJson(this.response);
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

  // The data the page starts with. TikTok swaps pages without reloading, so
  // read it again whenever it may have changed.
  let lastStart = '';
  function scanStart() {
    try {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__') || document.getElementById('SIGI_STATE');
      const sig = el ? el.textContent.length + ':' + location.pathname : '';
      if (!sig || sig === lastStart) return;
      lastStart = sig;
      for (const d of T.pageData(document)) scanJson(d);
    } catch (err) { /* ignore */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanStart, { once: true });
  else scanStart();

  // A post TikTok hasn't loaded yet: read its page (same as opening it).
  const fetched = new Map(); // post id -> promise
  function fetchPost(postId, user) {
    if (!/^\d{8,25}$/.test(postId)) return Promise.resolve();
    if (!fetched.has(postId)) {
      const path = `/@${encodeURIComponent(user || '')}/video/${postId}`;
      const p = nativeFetch.call(window, path, { credentials: 'include' })
        .then((res) => (res.ok ? res.text() : ''))
        .then((html) => { for (const d of T.pageDataFromHtml(html)) scanJson(d); })
        .catch(noop);
      fetched.set(postId, p);
      if (fetched.size > 100) fetched.delete(fetched.keys().next().value);
    }
    return fetched.get(postId);
  }

  async function resolve(req) {
    scanStart();
    if (req.list) return { list: T.listAll([...items.values()], location.pathname) };
    const ask = { id: str(req.postId), src: str(req.src), poster: str(req.poster), duration: +req.duration || 0, user: str(req.user) };
    let found = T.pick([...items.values()], ask);
    if (!found && ask.id) {
      await fetchPost(ask.id, ask.user);
      found = T.pick([...items.values()], ask);
    }
    if (!found) {
      return { error: ask.id ? 'Couldn’t find this TikTok’s video — open the post and try again' : 'Couldn’t tell which TikTok this is — open the post and try again' };
    }
    return T.result(found, ask);
  }

  document.addEventListener('qis:tt-req', (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (err) { return; }
    if (!req || req.v !== V || !req.id) return;
    const reply = (body) => document.dispatchEvent(new CustomEvent('qis:tt-res', {
      detail: JSON.stringify(Object.assign({ v: V, id: req.id }, body))
    }));
    reply({ ack: true }); // tells the extension a helper is here (sent synchronously)
    resolve(req).then((result) => reply({ result }), () => reply({ result: null }));
  });
})();
