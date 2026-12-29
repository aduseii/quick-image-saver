'use strict';

const DEFAULTS = { hoverButton: true, altClick: true, buttonPosition: 'outside', folder: '', perSite: false, autoUpdate: true, convertJpg: true, stripMeta: true };
const $ = (id) => document.getElementById(id);

let items = [];
let tabId = null;
let pageUrl = '';

// ---------- settings ----------
async function loadSettings() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  $('hoverButton').checked = !!s.hoverButton;
  $('altClick').checked = !!s.altClick;
  $('perSite').checked = !!s.perSite;
  $('convertJpg').checked = !!s.convertJpg;
  $('stripMeta').checked = !!s.stripMeta;
  $('autoUpdate').checked = !!s.autoUpdate;
  $('buttonPosition').value = s.buttonPosition || 'outside';
  if (!$('buttonPosition').value) $('buttonPosition').value = 'outside';
  $('folder').value = s.folder || '';
  updatePerSiteHint();
  updatePositionRow();
}

for (const id of ['hoverButton', 'altClick', 'perSite', 'convertJpg', 'stripMeta']) {
  $(id).addEventListener('change', (e) => {
    chrome.storage.sync.set({ [id]: e.target.checked });
    if (id === 'perSite') updatePerSiteHint();
    if (id === 'hoverButton') updatePositionRow();
  });
}

$('buttonPosition').addEventListener('change', (e) => {
  chrome.storage.sync.set({ buttonPosition: e.target.value });
});

function updatePositionRow() {
  const on = $('hoverButton').checked;
  $('positionRow').classList.toggle('off', !on);
  $('buttonPosition').disabled = !on;
}

let folderTimer = 0;
$('folder').addEventListener('input', () => {
  clearTimeout(folderTimer);
  folderTimer = setTimeout(() => {
    chrome.storage.sync.set({ folder: $('folder').value.trim() });
    updatePerSiteHint();
  }, 250);
});
$('folder').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

function updatePerSiteHint() {
  let host = 'example.com';
  try { host = new URL(pageUrl).hostname.replace(/^www\./, '') || host; } catch (e) { /* ignore */ }
  const folder = $('folder').value.trim().replace(/[\\/]+$/, '');
  $('perSiteHint').textContent = `e.g. ${folder ? folder + ' / ' : ''}${host}`;
}

// ---------- shortcut ----------
function showKeys(el, shortcut, fallback) {
  el.textContent = '';
  if (!shortcut) { el.textContent = fallback; return; }
  shortcut.split('+').forEach((key, i) => {
    if (i) el.append(' + ');
    const k = document.createElement('kbd');
    k.textContent = key.trim();
    el.append(k);
  });
}

async function loadShortcut() {
  const cmds = await chrome.commands.getAll();
  const find = (name) => (cmds.find((c) => c.name === name) || {}).shortcut;
  showKeys($('shortcut'), find('save-hovered'), 'Keyboard shortcut (not set)');
  showKeys($('storyShortcut'), find('screenshot-story'), 'a keyboard shortcut (set one with Change)');
  showKeys($('storyVideoShortcut'), find('story-video-username'), 'a keyboard shortcut (set one with Change)');
}
$('changeShortcut').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// ---------- save all ----------
function setLabel(text) { $('saveAllLabel').textContent = text; }

async function collect() {
  const ask = () => chrome.tabs.sendMessage(tabId, { type: 'collect-all' }, { frameId: 0 });
  try {
    return await ask();
  } catch (e) {
    // Content script not there yet (page opened before install) — inject and retry once.
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/resolve.js', 'src/xvideo.js', 'src/content.js'] });
    return await ask();
  }
}

async function loadPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^(https?|file):/i.test(tab.url || '')) {
    setLabel('Images can’t be saved on this page');
    return;
  }
  tabId = tab.id;
  pageUrl = tab.url;
  $('openGallery').disabled = false;
  updatePerSiteHint();
  try {
    const res = await collect();
    items = (res && res.items) || [];
  } catch (e) {
    setLabel('Images can’t be saved on this page');
    return;
  }
  showCount();
  // photos keep arriving while a page loads: keep the number up to date
  const again = setInterval(async () => {
    if (saveAllPressed) { clearInterval(again); return; }
    const res = await collect().catch(() => null);
    if (res && res.items && !saveAllPressed) { items = res.items; showCount(); }
  }, 1500);
}

let saveAllPressed = false;
function showCount() {
  setLabel(!items.length ? 'Save all images on this page' : items.length === 1 ? 'Save the 1 image on this page' : `Save all ${items.length} images on this page`);
  $('saveAll').disabled = false;
}

// Run down the page first, so photos that load on scrolling are included.
async function everyPhoto() {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      if (!window.__qis || !window.__qis.sweep) return null;
      await window.__qis.sweep();
      return (await window.__qis.collect()).items
        .filter((i) => i.kind === 'image' && !i.linked && (!i.w || i.w >= 100) && (!i.h || i.h >= 100))
        .map((i) => i.candidates);
    }
  });
  return (r && r.result) || [];
}

let savingAll = false;
$('saveAll').addEventListener('click', async () => {
  const button = $('saveAll');
  button.disabled = true;
  saveAllPressed = true;
  setLabel('Finding every photo…');
  const all = await everyPhoto().catch(() => []);
  if (all.length >= items.length) items = all;
  if (!items.length) { setLabel('No large images on this page'); return; }
  savingAll = true;
  setLabel(`Saving 0 of ${items.length}…`);
  $('bar').hidden = false;
  const res = await chrome.runtime.sendMessage({ type: 'save-many', items, pageUrl }).catch(() => null);
  savingAll = false; // a late progress message must not overwrite the result
  $('barFill').style.width = '100%';
  if (res && res.ok) {
    $('bar').hidden = true;
    button.classList.add('done');
    setLabel(res.failed
      ? `Saved ${res.saved} · ${res.failed} couldn’t be saved`
      : `Saved ${res.saved} image${res.saved === 1 ? '' : 's'}`);
  } else {
    setLabel('Something went wrong — try again');
    button.disabled = false;
  }
  loadCount();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (savingAll && msg && msg.type === 'progress' && msg.total) {
    setLabel(`Saving ${msg.done} of ${msg.total}…`);
    $('barFill').style.width = `${Math.round((msg.done / msg.total) * 100)}%`;
  }
});

// ---------- choose what to save ----------
$('openGallery').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'open-gallery', tabId }).catch(() => {});
  window.close();
});

// ---------- TikTok links ----------
$('ttForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const links = [...new Set($('ttLink').value.split(/[\s,]+/).filter(Boolean))];
  const status = $('ttStatus');
  const say = (text, tone) => { status.textContent = text; status.className = `hint status ${tone || ''}`; };
  if (!links.length) { say('Paste a TikTok link first', 'warn'); return; }
  $('ttSave').disabled = true;
  let saved = 0;
  let last = null;
  let problem = '';
  for (let i = 0; i < links.length; i++) {
    say(links.length > 1 ? `Saving ${i + 1} of ${links.length}…` : 'Getting the video…');
    const res = await chrome.runtime.sendMessage({ type: 'tiktok-link', link: links[i] }).catch(() => null);
    if (res && res.ok) { saved++; last = res; } else problem = (res && res.error) || 'Something went wrong, try again';
  }
  $('ttSave').disabled = false;
  if (saved === links.length) {
    $('ttLink').value = '';
    say(saved > 1 ? `Saved ${saved} TikToks` : `Saved ${last.filename}${last.quality ? ` · ${last.quality}` : ''}`, 'good');
  } else say(links.length > 1 ? `Saved ${saved} of ${links.length}. ${problem}` : problem, 'warn');
  loadCount();
});

// ---------- counter ----------
async function loadCount() {
  const { savedCount = 0 } = await chrome.storage.local.get({ savedCount: 0 });
  $('count').textContent = savedCount
    ? `${savedCount.toLocaleString()} image${savedCount === 1 ? '' : 's'} saved so far`
    : '';
}

// ---------- updates ----------
function showUpdate(state, justUpdated) {
  const el = $('updateStatus');
  const running = chrome.runtime.getManifest().version;
  let text = `Version ${running}`;
  let tone = '';
  let needsSetup = false;
  state = state || {};
  const available = state.available && state.latest && state.running === running;
  if (available && state.downloaded) {
    text = `Downloaded ${state.latest}. Unzip it over the extension folder, then Reload.`;
    tone = 'warn';
    needsSetup = state.helper === 'missing';
  } else if (available && !$('autoUpdate').checked) {
    text = `Version ${state.latest} is out · switch this on to install it`;
    tone = 'warn';
  } else if (available && state.helper === 'missing') {
    text = `Version ${state.latest} is out · needs one-time setup`;
    tone = 'warn';
    needsSetup = true;
  } else if (available && state.error) {
    text = `Version ${state.latest} is out · couldn’t install yet, will retry`;
    tone = 'warn';
  } else if (available) {
    text = `Version ${state.latest} is out · installing soon`;
    tone = 'warn';
  } else if (justUpdated && justUpdated.to === running && Date.now() - justUpdated.at < 36 * 3600 * 1000) {
    text = `Updated to ${running} ✓`;
    tone = 'good';
  } else if (state.helper === 'missing') {
    text = `Version ${running} · auto-update needs one-time setup`;
    needsSetup = true;
  } else if (state.error) {
    text = `Version ${running} · couldn’t check (${state.error})`;
  } else if (state.latest && state.helper === 'on') {
    text = `Version ${running} · up to date, auto-update on ✓`;
    tone = 'good';
  } else if (state.latest) {
    text = `Version ${running} · up to date`;
  }
  el.textContent = text;
  el.className = `hint ${tone}`;
  $('setupLink').hidden = !needsSetup;
}

async function loadUpdate() {
  const { update, justUpdated } = await chrome.storage.local.get({ update: null, justUpdated: null });
  showUpdate(update, justUpdated);
}

$('checkNow').addEventListener('click', async () => {
  const btn = $('checkNow');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  const state = await chrome.runtime.sendMessage({ type: 'check-update' }).catch(() => null);
  btn.disabled = false;
  btn.textContent = 'Check for updates';
  showUpdate(state, null); // if an update installs, the extension restarts and this popup closes
});

$('autoUpdate').addEventListener('change', async (e) => {
  await chrome.storage.sync.set({ autoUpdate: e.target.checked });
  if (e.target.checked) $('checkNow').click(); // turning it on installs any waiting update
  else loadUpdate();
});

// ---------- second install warning ----------
async function loadDuplicateNotice() {
  const { duplicateSeenAt } = await chrome.storage.local.get({ duplicateSeenAt: 0 });
  $('dupNotice').hidden = !(duplicateSeenAt && Date.now() - duplicateSeenAt < 3 * 24 * 3600 * 1000);
  $('dupKeep').textContent = chrome.runtime.getManifest().version;
}
$('openExtensions').addEventListener('click', () => {
  chrome.tabs.create({ url: navigator.userAgent.includes('Edg/') ? 'edge://extensions' : 'chrome://extensions' });
});
loadDuplicateNotice();

// Auto JPG reads the file you downloaded; without file access it has to fetch it again.
try { chrome.extension.isAllowedFileSchemeAccess((ok) => { $('fileAccess').hidden = !!ok; }); } catch (e) { /* ignore */ }

loadSettings().then(loadUpdate);
loadShortcut();
loadCount();
loadPage();
