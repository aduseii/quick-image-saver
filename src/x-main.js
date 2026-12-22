/*
 * Quick Image Saver — X / Twitter helper. Runs in X's own page context, after src/xvideo.js.
 *
 * Notes the video files listed in the data X already loads (its own network
 * responses and the data the page starts with), so saving needs no extra
 * requests. It only reads data; it never changes how X works.
 *
 * The extension's content script talks to it through two DOM events:
 *   "qis:x-req"  { v, id, key?, tweetId?, duration?, user? }
 *   "qis:x-res"  { v, id, ack?, result? }
 */
(() => {
  'use strict';

  const V = 1;
  if (window.__qisX === V) return;
  window.__qisX = V;

  const X = globalThis.QISX;
  if (!X) return;
  const MAX_ITEMS = 5000;
  const items = new Map(); // "tweetId|key" -> item, oldest first
  const noop = () => {};
  const str = (v) => (v == null ? '' : String(v));

  function remember(list) {
    for (const it of list) {
      const k = (it.tweetId || '?') + '|' + it.key;
      const had = items.get(k);
      it.pages = ((had && had.pages) || []).filter((p) => p !== location.pathname).slice(-9).concat(location.pathname);
      items.delete(k); // newest data sits last
      items.set(k, it);
    }
    while (items.size > MAX_ITEMS) items.delete(items.keys().next().value);
  }

  function scanJson(data) {
    try { remember(X.collect(data)); } catch (err) { /* ignore odd shapes */ }
  }

  function scanText(text) {
    if (typeof text !== 'string' || text.indexOf('video_info') === -1) return;
    try { scanJson(JSON.parse(text)); } catch (err) { /* not JSON */ }
  }

  const isDataUrl = (url) => /\/i\/api\/|\/graphql\/|api\.(x|twitter)\.com\//.test(url);

  try {
    const nativeFetch = window.fetch;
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

  // The data the page starts with (tweets opened directly from a link).
  let startScanned = false;
  function scanStart() {
    if (startScanned) return;
    try {
      if (window.__INITIAL_STATE__) { startScanned = true; scanJson(window.__INITIAL_STATE__); }
    } catch (err) { /* ignore */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanStart, { once: true });
  else scanStart();

  // Every video for the gallery: those loaded on this page (X swaps pages without
  // reloading, so older ones from other pages are left out unless there's nothing else).
  function list() {
    const all = [...items.values()];
    const here = all.filter((i) => i.pages && i.pages.includes(location.pathname));
    return (here.length ? here : all).map((i) => {
      const r = X.result(i, {});
      return r && Object.assign(r, { thumb: i.thumb, duration: i.duration });
    }).filter(Boolean);
  }

  function resolve(req) {
    scanStart();
    if (req.list) return { list: list() };
    const found = X.pick([...items.values()], req);
    return found ? X.result(found, req) : null;
  }

  document.addEventListener('qis:x-req', (e) => {
    let req;
    try { req = JSON.parse(e.detail); } catch (err) { return; }
    if (!req || req.v !== V || !req.id) return;
    const reply = (body) => document.dispatchEvent(new CustomEvent('qis:x-res', {
      detail: JSON.stringify(Object.assign({ v: V, id: req.id }, body))
    }));
    reply({ ack: true }); // tells the extension a helper is here (sent synchronously)
    let result = null;
    try { result = resolve(req); } catch (err) { result = null; }
    reply({ result });
  });
})();
