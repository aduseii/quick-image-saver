/*
 * Quick Image Saver — the gallery: pick images and videos from a page (or from
 * every tab in the window) and save them together.
 * Finding them is done in the page (collectMedia in src/content.js); saving goes
 * through the same background code as the hover button, so quality is the same.
 */
'use strict';

const $ = (id) => document.getElementById(id);
const sourceTab = Number(new URLSearchParams(location.search).get('tab'));
const REMEMBER = ['minW', 'minH', 'shape', 'type', 'sort', 'tile'];
const DEFAULTS = { minW: '150', minH: '150', shape: '', type: '', sort: 'page', tile: '190', links: true };

let kind = 'all';
let items = [];             // { ...what the page found, tile, on, state }
let byKey = new Map();      // address or name -> item
let anchor = null;          // last clicked tile, for Shift + click
let saving = false;
let stop = false;

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON = {
  check: svg('m5.5 12.5 4 4 9-9.5'),
  save: svg('M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14'),
  open: svg('M14 5h5v5M19 5l-8 8M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4'),
  copy: svg('M9 9h10v10H9zM5 15V5h10')
};

// ---------- finding ----------
const site = (h) => String(h || '').split('.').slice(-2).join('.');

async function look(tab) {
  const run = () => chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => (window.__qis && window.__qis.collect ? window.__qis.collect() : null)
  });
  let frames = await run();
  const top = () => (frames.find((f) => f.frameId === 0) || {}).result;
  if (!top()) { // page opened before the extension was installed
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/resolve.js', 'src/xvideo.js', 'src/content.js'] });
    frames = await run();
  }
  const main = top();
  if (!main) throw new Error('unreachable');
  const found = [...main.items];
  for (const f of frames) { // embedded parts of the same site, not ads
    if (f.frameId !== 0 && f.result && site(f.result.host) === site(main.host)) found.push(...f.result.items);
  }
  for (const it of found) it.pageUrl = main.url;
  return { found, main };
}

const urlOf = (it) => {
  const c = it.candidates || [];
  return (c.filter((x) => !x.verify).pop() || c[0] || {}).url || (it.video && it.video.tiktok && it.video.tiktok[0].urls[0]) || '';
};

function typeOf(it) {
  if (it.kind === 'video') return 'mp4';
  const url = urlOf(it);
  const data = url.match(/^data:image\/([a-z]+)/i);
  if (data) return data[1].toLowerCase().replace('jpeg', 'jpg');
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\.(jpe?g|jfif|png|gif|webp|avif|svg)(?=$|[:!~])/i);
    const t = (m ? m[1] : u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
    return t.replace(/^(jpeg|jfif|pjpg)$/, 'jpg');
  } catch (e) { return ''; }
}

function addAll(found) {
  let added = 0;
  for (const it of found) {
    const keys = it.kind === 'video' ? ['v:' + (it.name || urlOf(it))] : it.candidates.map((c) => c.url);
    const had = keys.map((k) => byKey.get(k)).find(Boolean);
    if (had) { // known already: just take over any new addresses
      if (it.kind === 'image' && had.kind === 'image') {
        const more = it.candidates.filter((c) => !had.candidates.some((x) => x.url === c.url)).map((c) => ({ url: c.url, verify: true }));
        had.candidates = [...had.candidates, ...more].slice(0, 24);
        for (const k of keys) if (!byKey.has(k)) byKey.set(k, had);
      }
      continue;
    }
    for (const k of keys) byKey.set(k, it);
    it.ext = typeOf(it);
    it.on = false;
    it.state = '';
    items.push(it);
    makeTile(it);
    added++;
  }
  return added;
}

function say(text) { $('note').textContent = text || ''; $('note').hidden = !text; }

async function targets() {
  const tab = await chrome.tabs.get(sourceTab);
  if ($('scope').value === 'tab') return [tab];
  const tabs = await chrome.tabs.query({ windowId: tab.windowId });
  return tabs.filter((t) => /^https?:/i.test(t.url || '') && !t.discarded);
}

let looking = 0;
async function scan() {
  const run = ++looking;
  items = []; byKey = new Map(); anchor = null; hiddenCopies = 0;
  if (!saving) $('status').textContent = '';
  $('grid').textContent = '';
  say('');
  $('empty').hidden = false;
  $('empty').textContent = 'Looking for images and videos…';
  $('rescan').disabled = $('more').disabled = true;
  let tabs = [];
  try { tabs = await targets(); } catch (e) { say('The page you came from is closed. Open it again and press Choose images & videos there.'); }
  const blocked = [];
  let stale = false;
  await Promise.all(tabs.map(async (tab) => {
    try {
      const { found, main } = await look(tab);
      if (run !== looking) return;
      if (tab.id === sourceTab) { $('title').textContent = main.title || main.host; document.title = `Save from ${main.host}`; }
      stale = stale || main.note === 'refresh';
      addAll(found);
      apply();
    } catch (e) { blocked.push(tab); }
  }));
  if (run !== looking) return;
  $('rescan').disabled = false;
  $('more').disabled = !tabs.length || $('scope').value !== 'tab';
  if (stale) say('Some videos may be missing: refresh the page, then press Look again.');
  else if (blocked.length) say(tabs.length === 1 ? 'The browser doesn’t allow saving from this page.' : `${blocked.length} tab${blocked.length === 1 ? '' : 's'} couldn’t be read.`);
  apply();
  hideSmallerCopies();
}

// Sites like TikTok and Instagram load more as you scroll, and only while the
// page is in front. So: go to the page, scroll it, note what turns up on the
// way (some sites drop things again), and come back.
async function scrollForMore() {
  const me = await chrome.tabs.getCurrent();
  const step = () => {
    const root = document.scrollingElement;
    let box = root;
    if (root.scrollHeight <= innerHeight + 40) {
      let size = 0;
      for (const el of document.querySelectorAll('div, main, section')) {
        if (el.scrollHeight <= el.clientHeight + 40 || !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) continue;
        const a = el.clientWidth * el.clientHeight;
        if (a > size) { size = a; box = el; }
      }
    }
    const before = box.scrollTop;
    box.scrollTop = before + Math.max(400, box.clientHeight * 0.9);
    return box.scrollTop - before > 2;
  };
  $('more').disabled = $('rescan').disabled = true;
  let added = 0;
  let stuck = 0;
  try {
    const tab = await chrome.tabs.update(sourceTab, { active: true });
    for (let i = 0; i < 15 && stuck < 3; i++) {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: step });
      stuck = r && r.result ? 0 : stuck + 1;
      await new Promise((ok) => setTimeout(ok, 900));
      added += addAll((await look(tab)).found);
    }
    say('');
  } catch (e) {
    say('Couldn’t scroll that page. Scroll it yourself, then press Look again.');
  }
  await chrome.tabs.update(me.id, { active: true }).catch(() => {});
  $('more').disabled = $('rescan').disabled = false;
  apply();
  hideSmallerCopies();
  $('status').textContent = added ? `Found ${added} more` : 'Nothing new turned up';
}

// ---------- one tile per photo ----------
// Pages often hold the same photo in several sizes. Each picture is shrunk to
// 16 x 16 dots and compared: same dots, same shape, different size = same photo.
// Only the biggest stays, and it takes over the others' addresses, so saving can
// still choose among all of them. Same-size lookalikes (burst photos) are kept apart.
const DOTS = 16;
let hiddenCopies = 0;

async function dotsOf(it) {
  const blob = await (await fetch(it.thumb, { credentials: 'include' })).blob();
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

let compared = Promise.resolve();
function hideSmallerCopies() {
  compared = compared.then(async () => {
    const list = items;
    const todo = list.filter((i) => i.kind === 'image' && i.thumb && !i.dots && !i.dotsTried).slice(0, 800);
    const queue = todo.slice();
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (queue.length) {
        const it = queue.shift();
        it.dotsTried = true;
        try { it.dots = await dotsOf(it); if (!it.w) { it.w = it.dots.w; it.h = it.dots.h; refreshTile(it); } } catch (e) { /* can't compare this one */ }
      }
    }));
    if (list !== items) return; // looked again meanwhile
    const kept = [];
    const width = (i) => i.w || i.dots.w;
    for (const it of items.filter((i) => i.dots && !i.dead).sort((a, b) => width(b) - width(a))) {
      const big = kept.find((k) => width(it) < width(k) * 0.97 && samePhoto(k.dots, it.dots));
      if (!big || it.state || big.state === 'busy') { kept.push(it); continue; }
      it.dead = true;
      hiddenCopies++;
      if (it.on) { big.on = true; refreshTile(big); }
      if (!it.linked) big.linked = false;
      const add = it.candidates.filter((c) => !big.candidates.some((x) => x.url === c.url)).map((c) => ({ url: c.url, verify: true }));
      big.candidates = [...big.candidates, ...add].slice(0, 24);
    }
    apply();
    if (hiddenCopies && !saving) $('status').textContent = `${hiddenCopies} smaller cop${hiddenCopies === 1 ? 'y' : 'ies'} hidden`;
  }).catch(() => {});
}

// ---------- tiles ----------
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function label(it) {
  if (it.state === 'busy') return 'Saving…';
  if (it.state === 'saved') return `Saved${it.quality ? ` · ${it.quality}` : ''}`;
  if (it.state === 'failed') return it.error || 'Couldn’t save';
  return [it.w && it.h ? `${it.w} × ${it.h}` : '', it.ext.toUpperCase()].filter(Boolean).join(' · ') || 'Image';
}

function refreshTile(it) {
  it.tile.classList.toggle('on', it.on);
  it.tile.dataset.state = it.state;
  it.tile.querySelector('.pick').setAttribute('aria-pressed', it.on);
  const text = it.tile.querySelector('.info span');
  text.textContent = label(it);
  text.title = it.error || it.name || urlOf(it).slice(0, 300);
}

function makeTile(it) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  tile.innerHTML = `<button type="button" class="pick"></button><span class="mark">${ICON.check}</span><div class="info"><span></span></div>`;
  const pick = tile.querySelector('.pick');
  pick.setAttribute('aria-label', it.alt || it.name || (it.kind === 'video' ? 'Video' : 'Image'));
  pick.addEventListener('click', (e) => choose(it, e.shiftKey));
  const none = () => {
    if (it.linked && it.kind === 'image') { it.dead = true; tile.remove(); apply(); return; } // the link wasn't a picture after all
    if (it.kind === 'video' && !it.framed && it.video && /^https?:/i.test(it.video.url || '')) { // no cover: show the video's own first moment
      it.framed = true;
      const v = document.createElement('video');
      v.muted = true; v.preload = 'metadata'; v.onerror = none; v.src = it.video.url + '#t=0.5';
      pick.replaceChildren(v);
      return;
    }
    const s = document.createElement('span');
    s.className = 'none';
    s.textContent = it.kind === 'video' ? 'Video (no preview)' : 'No preview';
    pick.replaceChildren(s);
  };
  if (it.thumb) {
    const img = new Image();
    img.loading = 'lazy';
    img.alt = '';
    img.draggable = false;
    let retried = false;
    img.onload = () => {
      if (it.kind === 'image' && !it.w) { it.w = img.naturalWidth; it.h = img.naturalHeight; refreshTile(it); apply(); }
    };
    img.onerror = async () => {
      if (retried) return none();
      retried = true; // some sites only refuse pictures shown on other pages: read the file instead
      try {
        const blob = await (await fetch(it.thumb, { credentials: 'include' })).blob();
        if (!/^image\//.test(blob.type)) throw new Error('not a picture');
        img.src = URL.createObjectURL(blob);
      } catch (e) { none(); }
    };
    img.src = it.thumb;
    pick.append(img);
  } else none();
  if (it.kind === 'video') {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = it.duration ? `▶ ${clock(it.duration)}` : '▶ Video';
    tile.append(b);
  }
  const act = (icon, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); b.innerHTML = icon;
    b.addEventListener('click', () => fn(b));
    tile.querySelector('.info').append(b);
  };
  const url = urlOf(it);
  if (/^https?:/i.test(url) && !(it.video && it.video.tiktok)) { // TikTok files don't open on their own
    act(ICON.open, 'Open in a new tab', () => chrome.tabs.create({ url, active: false }));
    act(ICON.copy, 'Copy address', (b) => navigator.clipboard.writeText(url).then(() => {
      b.innerHTML = ICON.check; setTimeout(() => { b.innerHTML = ICON.copy; }, 1200);
    }));
  }
  act(ICON.save, 'Save just this one', () => { if (it.state !== 'busy') saveOne(it, ''); });
  it.tile = tile;
  refreshTile(it);
}

// ---------- filtering + selecting ----------
function passes(it) {
  if (it.dead) return false;
  if (kind !== 'all' && it.kind !== kind) return false;
  if (it.linked && !$('links').checked) return false;
  if (it.w && it.w < +$('minW').value) return false;
  if (it.h && it.h < +$('minH').value) return false;
  const type = $('type').value;
  if (type && it.ext !== type) return false;
  const shape = $('shape').value;
  if (shape) {
    if (!it.w || !it.h) return false;
    const r = it.w / it.h;
    if ((r > 1.05 ? 'wide' : r < 0.95 ? 'tall' : 'square') !== shape) return false;
  }
  const q = $('find').value.trim().toLowerCase();
  return !q || [it.name, it.alt, urlOf(it).slice(0, 2000)].some((s) => String(s || '').toLowerCase().includes(q));
}

let shown = [];
function apply() {
  shown = items.filter(passes);
  if ($('sort').value === 'big') shown = shown.slice().sort((a, b) => b.w * b.h - a.w * a.h);
  const grid = $('grid');
  const want = shown.map((i) => i.tile);
  if (want.length !== grid.children.length || want.some((t, i) => grid.children[i] !== t)) grid.replaceChildren(...want);
  $('empty').hidden = shown.length > 0;
  if (!shown.length && !$('rescan').disabled) {
    $('empty').textContent = items.length ? `${items.length} found, but none match the filters.` : 'No images or videos found here.';
  }
  count();
}

const chosen = () => shown.filter((i) => i.on); // only what you can see gets saved

function count() {
  const n = chosen().length;
  $('all').checked = n > 0 && n === shown.length;
  $('all').indeterminate = n > 0 && n < shown.length;
  $('allLabel').textContent = `Select all ${shown.length || ''}`.trim();
  if (saving) return;
  $('save').disabled = !n;
  $('save').textContent = n ? `Save ${n} selected` : 'Save';
}

function choose(it, range) {
  const on = !it.on;
  const a = shown.indexOf(anchor);
  const b = shown.indexOf(it);
  const list = range && a >= 0 ? shown.slice(Math.min(a, b), Math.max(a, b) + 1) : [it];
  for (const i of list) { i.on = on; refreshTile(i); }
  anchor = it;
  count();
}

function selectAll(on) { for (const i of shown) { i.on = on; refreshTile(i); } count(); }

// ---------- saving ----------
async function saveOne(it, name) {
  it.state = 'busy'; it.error = ''; refreshTile(it);
  const res = await chrome.runtime.sendMessage({
    type: 'save', kind: it.kind, candidates: it.candidates, video: it.video || null, name: name || it.name || null,
    pageUrl: it.pageUrl, subfolder: $('sub').value.trim()
  }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  const ok = !!(res && res.ok);
  it.state = ok ? 'saved' : 'failed';
  it.quality = ok ? res.quality || '' : '';
  it.error = ok ? '' : (res && res.error) || 'Couldn’t save';
  if (ok) it.on = false; // what's left selected is what still needs saving
  refreshTile(it);
  return ok;
}

async function saveChosen() {
  if (saving) { stop = true; $('save').textContent = 'Stopping…'; $('save').disabled = true; return; }
  const list = chosen();
  if (!list.length) return;
  saving = true; stop = false;
  const prefix = $('prefix').value.trim();
  const digits = Math.max(2, String(list.length).length);
  const jobs = list.map((it, i) => ({ it, name: prefix ? `${prefix}_${String(i + 1).padStart(digits, '0')}` : '' }));
  $('save').textContent = 'Stop';
  let saved = 0;
  let failed = 0;
  const show = () => { $('status').textContent = `Saving ${saved + failed} of ${list.length}…`; };
  show();
  const worker = async (queue) => {
    while (queue.length && !stop) {
      const job = queue.shift();
      if (await saveOne(job.it, job.name)) saved++; else failed++;
      show(); count();
    }
  };
  const pictures = jobs.filter((j) => j.it.kind === 'image');
  const videos = jobs.filter((j) => j.it.kind === 'video'); // whole files in memory: two at a time
  await Promise.all([worker(pictures), worker(pictures), worker(pictures), worker(pictures), worker(videos), worker(videos)]);
  saving = false;
  $('status').textContent = `Saved ${saved}${failed ? ` · ${failed} couldn’t be saved` : ''}${stop ? ' · stopped' : ''}`;
  count();
}

// ---------- controls ----------
$('kind').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  kind = b.dataset.v;
  for (const x of $('kind').children) x.setAttribute('aria-pressed', x === b);
  apply();
});
const keep = () => {
  const s = { links: $('links').checked };
  for (const id of REMEMBER) s[id] = $(id).value;
  chrome.storage.local.set({ gallery: s });
};
for (const id of ['minW', 'minH', 'shape', 'type', 'sort', 'find', 'links']) $(id).addEventListener('input', () => { keep(); apply(); });
const sizeTiles = () => document.documentElement.style.setProperty('--tile', `${$('tile').value}px`);
$('tile').addEventListener('input', () => { sizeTiles(); keep(); });
$('scope').addEventListener('change', scan);
$('rescan').addEventListener('click', scan);
$('more').addEventListener('click', scrollForMore);
$('all').addEventListener('change', (e) => selectAll(e.target.checked));
$('save').addEventListener('click', saveChosen);
document.addEventListener('keydown', (e) => {
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(true); }
  if (e.key === 'Escape') selectAll(false);
});

chrome.storage.local.get({ gallery: {} }).then(({ gallery }) => {
  const s = { ...DEFAULTS, ...gallery };
  for (const id of REMEMBER) $(id).value = s[id];
  $('links').checked = !!s.links;
  sizeTiles();
  scan();
});
