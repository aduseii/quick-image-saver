/*
 * Crave Saver — the iPhone part of Quick Image Saver (runs in the Scriptable app).
 *
 * The "Crave Saver" shortcut hands this a link (shared from Instagram, X, TikTok,
 * Safari or any app). It works out the full-quality photo and video files behind
 * it and hands back a list; the shortcut then downloads each one, removes the
 * hidden photo info (location, camera, date) and saves it to Photos.
 *
 *   returns [{ url, kind: "photo" | "video" | "gif", name, referer, cookie, ua }]
 *
 * Everything runs on the phone itself: no server, nothing is sent anywhere else.
 * It reuses the extension's own tested readers (src/xvideo.js, src/ttvideo.js,
 * src/resolve.js), bundled in front of this file by iphone/build.js.
 *
 * `Req` is Scriptable's Request (or a stand-in for tests): new Req(url), .method,
 * .headers, .body, .timeoutInterval, await .loadString(), .response.{statusCode, cookies, url}.
 */
'use strict';

const CRAVE_SAVER = '1.0.0';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_APP_ID = '936619743392459';

const X = globalThis.QISX;
const TT = globalThis.QISTT;
const R = globalThis.QIS;

function makeCore(Req) {
  async function get(url, opts) {
    opts = opts || {};
    const r = new Req(url);
    r.method = opts.method || 'GET';
    r.headers = Object.assign({ 'User-Agent': opts.ua || IPHONE_UA, 'Accept-Language': 'en-US,en;q=0.9' }, opts.headers || {});
    if (opts.body) r.body = opts.body;
    r.timeoutInterval = opts.timeout || 12;
    const text = await r.loadString();
    const res = r.response || {};
    return { text, status: res.statusCode || 0, cookies: res.cookies || [], url: res.url || url };
  }
  const json = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  const cookieHeader = (list) => (list || []).filter((c) => c && c.name).map((c) => `${c.name}=${c.value}`).join('; ');

  // ---------------- X (Twitter) ----------------
  async function fromX(link) {
    const m = link.match(/(?:x|twitter)\.com\/(?:([^/?#]+)\/status(?:es)?|i\/(?:web\/)?status)\/(\d{5,25})/i);
    if (!m) return [];
    const id = m[2];
    const res = await get(X.embedUrl(id));
    const data = json(res.text);
    if (!data || data.error || !data.mediaDetails && !data.__typename) throw new Error('X didn’t answer — try again in a moment');
    const user = (data.user && data.user.screen_name) || m[1] || 'x';
    const out = [];
    let n = 0;
    const media = Array.isArray(data.mediaDetails) ? data.mediaDetails : [];
    for (const md of media) {
      n++;
      const name = `${user}_${id}${media.length > 1 ? '_' + n : ''}`;
      if (md.type === 'photo' && md.media_url_https) {
        const base = md.media_url_https.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        const ext = (md.media_url_https.match(/\.(jpg|jpeg|png|webp)$/i) || [, 'jpg'])[1];
        out.push({ url: `${base}?format=${ext}&name=orig`, kind: 'photo', name });
      } else if (md.video_info) {
        const items = X.collect({ id_str: id, user: { screen_name: user }, mediaDetails: [md] });
        const r = items[0] && X.result(items[0], { tweetId: id, user });
        if (r && r.url) out.push({ url: r.url, kind: 'video', name });
      }
    }
    return out;
  }

  // ---------------- TikTok ----------------
  async function fromTikTok(link) {
    // Short links (vm.tiktok.com/…) lead to the post; the page holds every copy of the video.
    const page = await get(link, { ua: DESKTOP_UA });
    const cookie = cookieHeader(page.cookies);
    const finalUrl = page.url || link;
    const info = TT.parseLink(finalUrl) || {};
    const out = [];
    const datas = TT.pageDataFromHtml(page.text);
    // Photo posts (slideshows)
    for (const d of datas) {
      const found = [];
      const walk = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 40 || found.length) return;
        if (node.imagePost && Array.isArray(node.imagePost.images)) { found.push(node); return; }
        for (const k in node) if (node[k] && typeof node[k] === 'object') walk(node[k], depth + 1);
      };
      walk(d, 0);
      if (found.length) {
        const post = found[0];
        const user = (post.author && (post.author.uniqueId || post.author)) || info.user || 'tiktok';
        post.imagePost.images.forEach((img, i) => {
          const list = (img.imageURL && (img.imageURL.urlList || img.imageURL.url_list)) || [];
          const url = list.find((u) => /\.jpe?g|format=jpe?g|\.image/i.test(u)) || list[0];
          if (url) out.push({ url, kind: 'photo', name: `${user}_${post.id || info.id}_${i + 1}`, referer: 'https://www.tiktok.com/', cookie, ua: DESKTOP_UA });
        });
        return out;
      }
    }
    let items = [];
    for (const d of datas) items = items.concat(TT.collect(d));
    const item = (info.id && items.find((i) => i.id === info.id)) || items[0];
    const r = item && TT.result(item, info);
    if (!r) throw new Error('Couldn’t find this TikTok’s video — open it in TikTok and share it again');
    // Sharpest copy first; the iPhone plays and saves H.265 too.
    const best = r.copies[0];
    out.push({ url: best.urls[0], kind: 'video', name: r.name, referer: 'https://www.tiktok.com/', cookie, ua: DESKTOP_UA });
    return out;
  }

  // ---------------- Instagram (public posts) ----------------
  const isIgVideo = (n) => !!(n.is_video || n.video_url || /Video/.test(n.__typename || '') || n.media_type === 2 || n.product_type === 'clips');
  function igMediaOf(node, user, code) {
    const out = [];
    const one = (n, i, count) => {
      const name = `${user}_${code}${count > 1 ? '_' + (i + 1) : ''}`;
      if (isIgVideo(n)) {
        const url = n.video_url || (Array.isArray(n.video_versions) && n.video_versions.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0] || {}).url;
        if (url) out.push({ url, kind: 'video', name });
        else out.missingVideo = true; // never swap a video for its cover picture
        return;
      }
      const res = Array.isArray(n.display_resources) ? n.display_resources.slice().sort((a, b) => (b.config_width || 0) - (a.config_width || 0)) : [];
      const url = (res[0] && res[0].src) || n.display_url;
      if (url) out.push({ url, kind: 'photo', name });
    };
    const kids = node.edge_sidecar_to_children && node.edge_sidecar_to_children.edges;
    if (Array.isArray(kids) && kids.length) kids.forEach((e, i) => e && e.node && one(e.node, i, kids.length));
    else one(node, 0, 1);
    return out;
  }

  async function fromInstagram(link) {
    const m = link.match(/instagram\.com\/(?:[^/]+\/)?(p|reels?|tv)\/([A-Za-z0-9_-]{5,})/i);
    if (!m) {
      if (/instagram\.com\/stories\//i.test(link)) throw new Error('Instagram stories need your login, so they can only be saved with the computer extension');
      return [];
    }
    const code = m[2];
    // 1) Instagram's own post data (the same Instagram's website asks for when logged out).
    try {
      const vars = encodeURIComponent(JSON.stringify({ shortcode: code, fetch_tagged_user_count: null, hoisted_comment_id: null, hoisted_reply_id: null }));
      const res = await get('https://www.instagram.com/graphql/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded', 'X-IG-App-ID': IG_APP_ID, 'X-FB-LSD': 'AVqbxe3J_YA',
          'X-ASBD-ID': '129477', 'Sec-Fetch-Site': 'same-origin', Referer: `https://www.instagram.com/p/${code}/`
        },
        body: `lsd=AVqbxe3J_YA&variables=${vars}&doc_id=8845758582119845`
      });
      const d = json(res.text);
      const node = d && d.data && (d.data.xdt_shortcode_media || d.data.shortcode_media);
      if (node) {
        const user = (node.owner && node.owner.username) || 'instagram';
        const got = igMediaOf(node, user, code);
        if (got.length) return got;
      }
    } catch (e) { /* fall back to the embed page */ }
    // 2) The public embed page (photos; videos when Instagram includes them).
    const page = await get(`https://www.instagram.com/p/${code}/embed/captioned/`);
    const html = page.text.replace(/\\\//g, '/');
    let sawVideo = false;
    const ctx = page.text.match(/"contextJSON":"((?:\\.|[^"\\])*)"/);
    if (ctx) {
      const d = json(json(`"${ctx[1]}"`) || '');
      const node = d && d.context && d.context.media || (d && d.gql_data && d.gql_data.shortcode_media);
      if (node) {
        const got = igMediaOf(node, (node.owner && node.owner.username) || (d.context && d.context.username) || 'instagram', code);
        if (got.length && !got.missingVideo) return got;
        if (got.missingVideo) sawVideo = true;
      }
    }
    const user = (html.match(/class="UsernameText"[^>]*>([^<]+)</) || [, 'instagram'])[1].trim();
    const video = html.match(/"video_url":"([^"]+)"/);
    if (video) return [{ url: json(`"${video[1]}"`), kind: 'video', name: `${user}_${code}` }];
    if (sawVideo || /\\?"is_video\\?":true|\\?"__typename\\?":\\?"(?:Graph|XDT)Video/.test(html)) {
      throw new Error('Instagram didn’t hand over this video just now — wait a minute and share it again');
    }
    const img = html.match(/class="EmbeddedMediaImage"[^>]*>/);
    if (img) {
      const tag = img[0].replace(/&amp;/g, '&');
      const srcset = (tag.match(/srcset="([^"]+)"/) || [])[1];
      const best = srcset && R.largestFromSrcset(R.parseSrcset(srcset, 'https://www.instagram.com/'));
      const url = (best && best.url) || (tag.match(/src="([^"]+)"/) || [])[1];
      if (url) return [{ url, kind: 'photo', name: `${user}_${code}` }];
    }
    throw new Error('Couldn’t read this Instagram post (private accounts and stories need the computer extension)');
  }

  // ---------------- Any other page or picture link ----------------
  async function fromPage(link) {
    if (R.looksLikeImageUrl(link)) return [{ url: await bestCopy(link), kind: R.isGifUrl(link) ? 'gif' : 'photo', name: '' }];
    const page = await get(link);
    const html = page.text;
    const base = page.url || link;
    const found = [];
    const add = (u, why) => { const a = R.abs(String(u || '').replace(/&amp;/g, '&'), base); if (a && !/^data:/.test(a) && !found.some((f) => f.url === a)) found.push({ url: a, why }); };
    for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/gi)) add((m[0].match(/content=["']([^"']+)/i) || [])[1], 'main');
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      const attr = (n) => (tag.match(new RegExp(`\\s${n}=["']([^"']+)["']`, 'i')) || [])[1];
      const set = attr('srcset') || attr('data-srcset');
      const big = set && R.largestFromSrcset(R.parseSrcset(set.replace(/&amp;/g, '&'), base));
      const w = parseInt(attr('width') || '0', 10);
      const src = (big && big.url) || attr('data-orig-file') || attr('data-zoom-image') || attr('data-src') || attr('src');
      if (!src || /\.svg(\?|$)|sprite|icon|logo|avatar|pixel|spacer|donate|badge|button|emoji|static\/images/i.test(src)) continue;
      if ((big && (big.w || 0) >= 500) || w >= 300) add(src, 'img');
      else if (!w) add(src, 'maybe'); // size unknown: only used when nothing bigger is found
    }
    const sure = found.filter((f) => f.why === 'main').concat(found.filter((f) => f.why === 'img'));
    const pick = (sure.length ? sure : found).slice(0, 12);
    const out = [];
    for (const f of pick) out.push({ url: await bestCopy(f.url), kind: R.isGifUrl(f.url) ? 'gif' : 'photo', name: '' });
    return out;
  }

  // The largest real copy of a picture (the extension's own rules), checked with the server.
  async function bestCopy(url) {
    const list = R.candidatesForUrl(url, url) || [];
    for (const c of list.slice(0, 6)) {
      if (!c.verify) return c.url;
      try {
        const r = await get(c.url, { method: 'HEAD', timeout: 6 });
        if (r.status >= 200 && r.status < 300) return c.url;
      } catch (e) { /* try the next one */ }
    }
    return url;
  }

  // ---------------- what was shared ----------------
  function linkFrom(input) {
    const all = [].concat(input == null ? [] : input).flat().map((v) => (v && typeof v === 'object' && v.url) || v).map(String);
    for (const s of all) {
      const m = s.match(/https?:\/\/[^\s"'<>]+/i);
      if (m) return m[0].replace(/[).,]+$/, '');
    }
    return '';
  }

  async function find(input) {
    const link = linkFrom(input);
    if (!link) throw new Error('Share a link to a post, page or picture (or copy one first)');
    let list;
    if (/(^|\/\/|\.)(x|twitter)\.com\//i.test(link)) list = await fromX(link);
    else if (/tiktok\.com\//i.test(link)) list = await fromTikTok(link);
    else if (/instagram\.com\//i.test(link)) list = await fromInstagram(link);
    else list = await fromPage(link);
    if (!list.length) throw new Error('No photos or videos found at this link');
    return list.map((i) => Object.assign({ referer: '', cookie: '', ua: IPHONE_UA }, i));
  }

  return { find, linkFrom, fromX, fromTikTok, fromInstagram, fromPage };
}

// What the shortcut gets: one link per file, ready for "Get Contents of URL" → "Save to Photo Album".
// Photos (and anything that needs cookies) are downloaded here and cleaned of hidden info
// (location, camera, date), then handed over as data: links; plain videos are handed over as
// their own address, so big files never have to pass through here.
function sniffType(b) {
  const a = (i, n) => String.fromCharCode(...b.slice(i, i + n));
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && a(1, 3) === 'PNG') return 'image/png';
  if (a(0, 4) === 'GIF8') return 'image/gif';
  if (a(0, 4) === 'RIFF' && a(8, 4) === 'WEBP') return 'image/webp';
  if (a(4, 4) === 'ftyp') return /^(heic|heix|mif1|avif)/.test(a(8, 4)) ? 'image/heic' : 'video/mp4';
  return '';
}

async function deliver(items, Req, Img, DataCls) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'video' && !it.cookie) { out.push(it.url); continue; }
    const r = new Req(it.url);
    r.headers = { 'User-Agent': it.ua, ...(it.referer ? { Referer: it.referer } : {}), ...(it.cookie ? { Cookie: it.cookie } : {}) };
    r.timeoutInterval = 60;
    let data = await r.load();
    if (!data || (r.response && r.response.statusCode >= 400)) throw new Error('Couldn’t download one of the files (the site said ' + (r.response && r.response.statusCode) + ')');
    let bytes = data.getBytes();
    let type = sniffType(bytes);
    if (it.kind !== 'video' && type.startsWith('image/')) {
      const clean = globalThis.QISMeta.strip(bytes);
      if (clean && clean.changed) { data = DataCls.fromBytes(Array.from(clean.bytes)); }
      else if (!clean && type !== 'image/gif') { data = DataCls.fromJPEG(Img.fromData(data)); type = 'image/jpeg'; } // HEIC/AVIF etc: a fresh JPEG has no hidden info
    }
    out.push(`data:${type || (it.kind === 'video' ? 'video/mp4' : 'image/jpeg')};base64,${data.toBase64String()}`);
  }
  return out;
}

// Download one file (with any cookies it needs) and, for photos, remove the hidden info.
async function fetchFile(it, Req, DataCls) {
  const r = new Req(it.url);
  r.headers = { 'User-Agent': it.ua, ...(it.referer ? { Referer: it.referer } : {}), ...(it.cookie ? { Cookie: it.cookie } : {}) };
  r.timeoutInterval = 60;
  let data = await r.load();
  if (!data || (r.response && r.response.statusCode >= 400)) throw new Error('Couldn’t download one of the files (the site said ' + (r.response && r.response.statusCode) + ')');
  const type = sniffType(data.getBytes());
  if (it.kind !== 'video' && type.startsWith('image/')) {
    const clean = globalThis.QISMeta.strip(data.getBytes());
    if (clean && clean.changed) data = DataCls.fromBytes(Array.from(clean.bytes));
  }
  return { data, type };
}

// In Scriptable itself: save straight to Photos. Photos are saved as fresh pictures (no
// location, camera or date). Videos open in a preview: tap Share, then Save Video.
async function saveHere(items) {
  let photos = 0, videos = 0, failed = 0;
  const fm = FileManager.local();
  for (const it of items) {
    try {
      const { data, type } = await fetchFile(it, Request, Data);
      if (it.kind === 'video' || type.startsWith('video/')) {
        const path = fm.joinPath(fm.temporaryDirectory(), `${(it.name || 'video').replace(/[^\w.-]+/g, '_')}.mp4`);
        fm.write(path, data);
        await QuickLook.present(path, true);
        videos++;
      } else {
        Photos.save(Image.fromData(data));
        photos++;
      }
    } catch (e) { failed++; }
  }
  return { photos, videos, failed };
}

async function main(args) {
  const core = makeCore(Request);
  const given = args && (args.shortcutParameter || (args.urls && args.urls.length && args.urls) || (args.plainTexts && args.plainTexts.length && args.plainTexts));
  let input = given;
  if (!input) { try { input = Pasteboard.pasteString(); } catch (e) { input = ''; } }
  let items, err;
  try { items = await core.find(input); } catch (e) { err = String((e && e.message) || e); }
  const byShortcut = typeof config !== 'undefined' && config.runsWithSiri;
  if (byShortcut) {
    // Kept for anyone using the shortcut: hand the files over as data links.
    if (err) throw new Error(err);
    Script.setShortcutOutput(await deliver(items, Request, Image, Data));
    Script.complete();
    return;
  }
  const a = new Alert();
  if (err) {
    a.title = 'Crave Saver';
    a.message = err;
  } else {
    const r = await saveHere(items);
    const said = [];
    if (r.photos) said.push(`${r.photos} photo${r.photos === 1 ? '' : 's'} saved to Photos (hidden info removed)`);
    if (r.videos) said.push(`${r.videos} video${r.videos === 1 ? '' : 's'} opened — use Share › Save Video if you didn't already`);
    if (r.failed) said.push(`${r.failed} couldn’t be downloaded`);
    a.title = r.photos || r.videos ? 'Saved ✓' : 'Crave Saver';
    a.message = said.join('\n') || 'Nothing to save';
  }
  a.addAction('OK');
  await a.present();
  Script.complete();
}

module.exports = { main, makeCore, deliver, fetchFile, sniffType, CRAVE_SAVER };
