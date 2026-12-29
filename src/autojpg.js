/*
 * Quick Image Saver — Auto JPG (merged in from the old Auto JPG extension).
 *
 * The Windows 11 Photos app can only save edits back into JPG, PNG, BMP, TIFF and
 * JPEG XR files. Pictures in other formats (WebP, AVIF, HEIC/HEIF, GIF) can only be
 * saved as a copy after editing. So downloads in those formats are turned into JPGs.
 *
 * When a download finishes (from any site, any extension, or Quick Image Saver itself),
 * it's checked. If it's one of those pictures, a JPG copy is saved in the same place
 * under the same name, then the original is removed from disk and from the downloads
 * list, so "Open file" opens the JPG. Animated GIF/WebP/AVIF are left alone (a JPG
 * can't move), and so is everything else. If anything goes wrong, the original stays.
 *
 * Hidden photo info (EXIF: GPS location, camera, date; XMP; IPTC; comments) is also
 * removed from downloaded JPG, PNG and WebP pictures, without re-compressing them
 * (src/stripmeta.js). Converted JPGs never carry any. Switch: "stripMeta".
 *
 * The converting happens in the shared offscreen page (src/jpg-offscreen.js).
 * Loaded by background.js with importScripts, after it defines ensureOffscreen,
 * scheduleOffscreenClose, saveJobs and pendingBlobs.
 *
 * (It deliberately does NOT use chrome.downloads.onDeterminingFilename: in Chrome,
 * using that makes other extensions lose the file names they choose.)
 */
'use strict';

const AJ = (() => {
  const handling = new Set(); // download ids being processed or already done
  const ownJpgs = new Set();  // blob addresses of JPGs this made (never convert those again)

  const baseName = (p) => (p || '').split(/[\\/]/).pop() || 'image';
  const extOf = (name) => ((/\.([^.]+)$/.exec(name) || [])[1] || '').toLowerCase();
  const toJpgName = (name) => (name.replace(/\.[^./]*$/, '') || 'image') + '.jpg';

  // "C:\Users\me\Downloads\Pics\cat.png" -> "Pics/cat.png"   (null if not inside Downloads)
  function relativeToDownloads(fullPath) {
    const parts = fullPath.split(/[\\/]/);
    const i = parts.findIndex((p) => p.toLowerCase() === 'downloads');
    return i >= 0 && i < parts.length - 1 ? parts.slice(i + 1).join('/') : null;
  }

  const CONVERT_MIME = new Set([
    'image/webp', 'image/avif', 'image/gif',
    'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'
  ]);
  const CONVERT_EXT = new Set(['webp', 'avif', 'gif', 'heic', 'heif', 'hif']);
  const mimeOf = (item) => (item.mime || '').split(';')[0].trim().toLowerCase();

  function needsJpg(item) {
    const ext = extOf(baseName(item.filename));
    const mime = mimeOf(item);
    if (mime.startsWith('video/') || mime.startsWith('text/')) return false;
    return CONVERT_MIME.has(mime) || CONVERT_EXT.has(ext);
  }

  // Files that say they're a JPG or PNG, and files with no stated type: sites often
  // label an AVIF or WebP that way, so these get a quick look at their first bytes.
  const CLAIMED_EXT = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'jif', 'pjpeg', 'pjp', 'png', 'apng']);
  const CLAIMED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/apng', 'image/x-png']);
  const UNNAMED_MIME = new Set(['', 'application/octet-stream', 'binary/octet-stream',
    'application/binary', 'application/x-binary', 'application/unknown']);
  const UNNAMED_EXT = new Set(['', 'bin', 'dat', 'tmp', 'php', 'asp', 'aspx', 'ashx', 'jsp', 'cgi', 'image', 'img']);

  function worthALook(item) {
    const ext = extOf(baseName(item.filename));
    const mime = mimeOf(item);
    if (CLAIMED_MIME.has(mime) || CLAIMED_EXT.has(ext)) return true;
    return UNNAMED_MIME.has(mime) && UNNAMED_EXT.has(ext);
  }

  async function enabled() {
    const { convertJpg } = await chrome.storage.sync.get({ convertJpg: true });
    return !!convertJpg;
  }
  async function getOpts() {
    const s = await chrome.storage.sync.get({ convertJpg: true, stripMeta: true });
    return { convertJpg: !!s.convertJpg, stripMeta: !!s.stripMeta };
  }
  // Every picture type that can carry hidden info and that this can clean.
  const STRIPPABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'image/heif']);

  const missed = new Set(); // news that came in while a download was being looked at

  async function consider(id) {
    if (handling.has(id)) { missed.add(id); return; }
    handling.add(id);
    saveJobs++; // counted straight away so the offscreen page isn't closed under us
    let done = false;
    let name = '';
    try {
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.state === 'interrupted' || ownJpgs.has(item.url)) { done = true; return; }
      if (!item.filename || item.state !== 'complete') return; // comes back on "complete"
      done = true;
      const opts = await getOpts();
      if (!opts.convertJpg && !opts.stripMeta) return;
      name = baseName(item.filename);
      const convert = needsJpg(item);
      if (!convert && !worthALook(item)) return;
      await replaceWithJpg(item, convert && opts.convertJpg ? 'convert' : 'check', opts);
    } catch (err) {
      console.warn('Auto JPG: couldn’t convert', name, err);
    } finally {
      const again = missed.delete(id);
      if (!done) {
        handling.delete(id);
        if (again) consider(id); // it finished in the meantime: a quick download
      }
      saveJobs--;
      scheduleOffscreenClose();
    }
  }

  // "C:\Users\me\Downloads\my pic.avif" -> "file:///C:/Users/me/Downloads/my%20pic.avif"
  function fileUrl(fullPath) {
    const parts = fullPath.replace(/\\/g, '/').split('/');
    if (parts[0] === '') parts.shift();
    return 'file:///' + parts.map((p, i) => (i === 0 && /^[a-z]:$/i.test(p) ? p : encodeURIComponent(p))).join('/');
  }

  const canReadFiles = () => new Promise((resolve) => {
    try { chrome.extension.isAllowedFileSchemeAccess((ok) => resolve(!!ok)); } catch (e) { resolve(false); }
  });

  async function ask(message) {
    for (let attempt = 0; ; attempt++) {
      await ensureOffscreen();
      try {
        return await chrome.runtime.sendMessage({ target: 'qis-jpg', ...message });
      } catch (e) {
        // the offscreen page was closing just as we asked: open it again once
        if (attempt > 0 || !/establish connection|receiving end/i.test(String(e))) throw e;
      }
    }
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Read the downloaded file itself, so it's exactly the picture you got.
  // Only if that isn't possible, fetch it from the site again.
  async function convertDownload(item, mode, opts) {
    const tries = [];
    if (item.exists !== false && (await canReadFiles())) tries.push({ url: fileUrl(item.filename), local: true });
    const web = item.finalUrl || item.url;
    if (web && !/^blob:/i.test(web)) tries.push({ url: web, local: false });

    let result = { ok: false, error: 'nowhere to read it from' };
    for (const t of tries) {
      for (let attempt = 0; attempt < (t.local ? 3 : 1); attempt++) {
        if (mode === 'check') {
          const peek = await ask({ type: 'peek', url: t.url }).catch(() => null);
          const work = peek && peek.type && ((opts.convertJpg && peek.convertible) || (opts.stripMeta && STRIPPABLE.has(peek.type)));
          if (peek && peek.type && !work) return { ok: false, skip: true };
          if (!peek || !peek.type) {
            result = { ok: false, error: 'couldn’t look at it' };
            if (t.local && attempt < 2) { await wait(400); continue; }
            break;
          }
        }
        result = await ask({ type: 'convert', url: t.url, check: mode === 'check', convertJpg: opts.convertJpg, stripMeta: opts.stripMeta })
          .catch((e) => ({ ok: false, error: String(e) }));
        if (result && (result.ok || result.skip || result.final)) return result;
        if (t.local && attempt < 2) await wait(400); // file may still be locked (virus scan)
      }
    }
    return result || { ok: false };
  }

  async function replaceWithJpg(item, mode, opts) {
    const name = baseName(item.filename);
    const relative = relativeToDownloads(item.filename);
    const result = await convertDownload(item, mode, opts);
    if (result.skip) return; // a real JPG/PNG with nothing hidden in it, or not a picture
    if (!result.ok) {
      console.log('Auto JPG: kept original', name, '-', result.error);
      return;
    }
    const newName = result.rename ? toJpgName(name) : name;
    const sameName = newName.toLowerCase() === name.toLowerCase();

    ownJpgs.add(result.blobUrl);
    setTimeout(() => ownJpgs.delete(result.blobUrl), 120000);
    if (result.removed && result.removed.length) console.log('Auto JPG: removed from', name, '-', result.removed.join(', '));

    if (relative == null) {
      // Saved outside Downloads with "Save as": the browser can only write there by asking
      // where, so a Save window opens for the cleaned copy (choose the same file to replace it).
      // The original is only removed once the new copy has saved somewhere else; if the window
      // is cancelled, the original stays as it was.
      const id = await chrome.downloads.download({ url: result.blobUrl, filename: newName, conflictAction: 'uniquify', saveAs: true });
      pendingBlobs.set(id, result.blobUrl);
      if ((await finished(id, 600000)) !== 'complete') {
        chrome.downloads.erase({ id }).catch(() => {}); // no "Cancelled" line left in the list
        console.log('Auto JPG: Save window closed, kept original', name);
        return;
      }
      const [d] = await chrome.downloads.search({ id });
      const samePath = d && d.filename && d.filename.toLowerCase() === item.filename.toLowerCase();
      if (samePath) await chrome.downloads.erase({ id: item.id }).catch(() => {}); // replaced in place
      else await removeOriginal(item.id);
      return;
    }
    if (sameName) {
      // Write the cleaned copy over the original. The original is only replaced once the
      // new file has fully saved, so nothing is lost if the save fails.
      const id = await chrome.downloads.download({ url: result.blobUrl, filename: relative, conflictAction: 'overwrite', saveAs: false });
      pendingBlobs.set(id, result.blobUrl);
      const state = await finished(id);
      if (state === 'complete') await chrome.downloads.erase({ id: item.id }).catch(() => {}); // same file now: only tidy the list
      return;
    }
    const id = await chrome.downloads.download({
      url: result.blobUrl,
      filename: toJpgName(relative),
      conflictAction: 'uniquify',
      saveAs: false
    });
    pendingBlobs.set(id, result.blobUrl); // freed once the JPG has finished saving
    if ((await finished(id)) === 'complete') await removeOriginal(item.id);
  }

  // Wait until a download completes or fails (up to 2 minutes, or longer for a Save window).
  function finished(id, ms = 120000) {
    return new Promise((resolve) => {
      let timer = 0;
      const done = (state) => { chrome.downloads.onChanged.removeListener(on); clearTimeout(timer); resolve(state); };
      const on = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') done(d.state.current); };
      chrome.downloads.onChanged.addListener(on);
      timer = setTimeout(() => done('timeout'), ms);
      chrome.downloads.search({ id }).then(([d]) => { if (d && d.state !== 'in_progress') done(d.state); }).catch(() => {});
    });
  }

  async function removeOriginal(id) {
    await chrome.downloads.cancel(id).catch(() => {});
    const [d] = await chrome.downloads.search({ id });
    if (d && d.state === 'complete') await chrome.downloads.removeFile(id).catch(() => {});
    await chrome.downloads.erase({ id }).catch(() => {});
  }

  chrome.downloads.onCreated.addListener((item) => {
    if (item.filename && item.state === 'complete') consider(item.id);
  });
  chrome.downloads.onChanged.addListener((delta) => {
    const state = delta.state && delta.state.current;
    if ((delta.filename && delta.filename.current) || state === 'complete') consider(delta.id);
  });

  // The old Auto JPG extension (1.5+) asks whether this one converts now; if so it stops,
  // so pictures aren't converted twice while both are installed.
  const OLD_AUTO_JPG = 'eilpbddhblbmgoijklniblgjnlpobcjf';
  chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
    if (sender.id !== OLD_AUTO_JPG || !msg || msg.type !== 'qis-converts-jpg') return false;
    enabled().then((on) => sendResponse({ converts: on, version: chrome.runtime.getManifest().version }));
    return true;
  });

  return { enabled };
})();
