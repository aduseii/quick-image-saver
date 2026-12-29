// Crave Saver for iPhone (Scriptable) — built by iphone/build.js from: src/resolve.js, src/xvideo.js, src/ttvideo.js, iphone/core.js
// Don't edit this file: edit iphone/core.js and run node iphone/build.js.

// ===== src/resolve.js =====
/*
 * Quick Image Saver — finds the highest-quality version of an image.
 *
 * Produces an ordered list of candidate URLs (best first). Each candidate is
 * { url, verify } where verify=true means "this is a guess; only use it if the
 * server confirms it is a real image". The background worker walks the list.
 */
(function (root) {
  'use strict';

  const IMAGE_EXT_RE = /\.(jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|bmp|svg|tiff?|heic|heif|ico)$/i;
  const MAX_CANDIDATES = 16;

  function abs(url, base) {
    if (url == null) return null;
    url = String(url).trim();
    if (!url || /^(javascript|about):/i.test(url)) return null;
    try { return new URL(url, base).href; } catch (e) { return null; }
  }

  function looksLikeImageUrl(href) {
    try {
      const u = new URL(href);
      if (u.protocol === 'data:') return /^data:image\//i.test(href);
      if (IMAGE_EXT_RE.test(u.pathname)) return true;
      if (/^(i\.redd\.it|i\.imgur\.com|pbs\.twimg\.com|i\.pinimg\.com|upload\.wikimedia\.org)$/i.test(u.hostname)) return true;
      if (/(^|\.)googleusercontent\.com$/i.test(u.hostname)) return true;
      if (u.searchParams.has('format') && /^(jpe?g|png|webp|gif|avif)$/i.test(u.searchParams.get('format'))) return true;
      return false;
    } catch (e) { return false; }
  }

  // Spec-style srcset parser. Handles commas inside URLs (e.g. "w_300,h_200").
  function parseSrcset(srcset, base) {
    const out = [];
    if (!srcset) return out;
    const s = String(srcset);
    const n = s.length;
    const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
    let i = 0;
    while (i < n) {
      while (i < n && (isSpace(s[i]) || s[i] === ',')) i++;
      if (i >= n) break;
      let start = i;
      while (i < n && !isSpace(s[i])) i++;
      let url = s.slice(start, i);
      let descriptor = '';
      if (url.endsWith(',')) {
        url = url.replace(/,+$/, '');
      } else {
        let depth = 0;
        start = i;
        while (i < n) {
          const c = s[i];
          if (c === '(') depth++;
          else if (c === ')') depth = Math.max(0, depth - 1);
          else if (c === ',' && depth === 0) break;
          i++;
        }
        descriptor = s.slice(start, i).trim();
        i++;
      }
      const href = abs(url, base);
      if (!href) continue;
      let w = 0, x = 0;
      const mw = descriptor.match(/(\d+(?:\.\d+)?)w\b/i);
      const mx = descriptor.match(/(\d*\.?\d+)x\b/i);
      if (mw) w = parseFloat(mw[1]);
      else if (mx) x = parseFloat(mx[1]);
      else x = 1;
      out.push({ url: href, w, x });
    }
    return out;
  }

  function largestFromSrcset(entries) {
    if (!entries.length) return null;
    const withW = entries.filter((e) => e.w > 0);
    const pool = withW.length ? withW : entries;
    const key = withW.length ? 'w' : 'x';
    return pool.reduce((best, e) => (e[key] > best[key] ? e : best)).url;
  }

  const SIZE_PARAMS = [
    'w', 'h', 'width', 'height', 'resize', 'fit', 'crop', 'quality', 'q', 'dpr',
    'size', 'maxwidth', 'maxheight', 'max-w', 'max-h', 'auto', 'fm', 'imwidth',
    'imheight', 'scale', 'sz', 'thumbnail', 'thumb', 'compress', 'ssl'
  ];

  // Tenor sticks a size code on the end of the media id (…AAAAC = full GIF).
  const TENOR_TRANSPARENT = new Set(['Ai', 'Aj', 'Ak', 'Al', 'Am', 'An', 'At', 'Au', 'Av']);

  function isGifUrl(url) {
    try {
      const u = new URL(url);
      if (/\.gif$/i.test(u.pathname)) return true;
      const fmt = (u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
      return fmt === 'gif';
    } catch (e) { return false; }
  }

  // True only for the raw GIF file bytes (GIF87a / GIF89a). A JPEG, WebP or HTML page is not.
  function isGifBytes(buf) {
    if (!buf || buf.length < 6) return false;
    return buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
      (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61;
  }

  function giphyId(u) {
    const host = u.hostname.toLowerCase();
    if (!/^(i|media\d*)\.giphy\.com$/.test(host)) return '';
    const parts = u.pathname.split('/').filter(Boolean);
    const at = parts.lastIndexOf('media');
    if (at !== -1) {
      let i = at + 1;
      if (parts[i] && /^v1\./.test(parts[i])) i++;
      const id = parts[i];
      if (id && parts[i + 1] && /^[A-Za-z0-9]+$/.test(id)) return id;
    }
    if (parts.length === 1) {
      const m = parts[0].match(/^([A-Za-z0-9]{5,})\.(?:gif|webp|mp4|jpe?g|png)$/i);
      if (m) return m[1];
    }
    return '';
  }

  function tenorOriginals(u) {
    const host = u.hostname.toLowerCase();
    if (!/^(c|media\d*)\.tenor\.com$/.test(host)) return [];
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'images' && parts[1] && /^[A-Za-z0-9]+$/.test(parts[1])) {
      return [`https://media.tenor.com/images/${parts[1]}/tenor.gif`];
    }
    let id = '';
    if (parts[0] === 'm' && parts[1]) id = parts[1];
    else if (parts.length >= 2) id = parts[0];
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return [];
    const coded = id.match(/^(.*)AAA([A-Za-z0-9]{2})$/);
    let full = id;
    let alreadyFull = false;
    if (coded) {
      const target = TENOR_TRANSPARENT.has(coded[2]) ? 'Ai' : 'AC';
      alreadyFull = coded[2] === target;
      full = `${coded[1]}AAA${target}`;
    }
    // media1.tenor.com answers with a web page. c.tenor.com and media.tenor.com serve the file.
    const servesFile = host === 'c.tenor.com' || host === 'media.tenor.com';
    if (alreadyFull && servesFile && /\.gif$/i.test(u.pathname)) return [];
    return [
      `https://c.tenor.com/${full}/tenor.gif`,
      `https://media.tenor.com/${full}/tenor.gif`
    ];
  }

  function imgurGif(u) {
    if (u.hostname.toLowerCase() !== 'i.imgur.com') return [];
    const m = u.pathname.match(/^\/([A-Za-z0-9]{5}|[A-Za-z0-9]{7})([sbtmlh])?\.(gifv?|mp4|webm|gif)$/i);
    if (!m) return [];
    const ext = m[3].toLowerCase();
    if (ext === 'gif' && !m[2]) return [];
    return [`${u.origin}/${m[1]}.gif`];
  }

  // Full-quality GIF addresses for a URL the page is showing. Best first.
  // These are guesses: a preview, a still, or an MP4/WebP stand-in often hides the real GIF.
  function gifOriginals(href) {
    let u;
    try { u = new URL(href); } catch (e) { return []; }
    if (!/^https?:$/.test(u.protocol)) return [];
    const out = [];
    const add = (v) => { if (v && v !== href && !out.includes(v)) out.push(v); };

    const gid = giphyId(u);
    if (gid) {
      // source.gif is the upload. giphy.gif is the full rendition. Never step down from either.
      const file = (u.pathname.split('/').pop() || '').toLowerCase();
      if (file !== 'source.gif') add(`https://media.giphy.com/media/${gid}/source.gif`);
      if (file !== 'source.gif' && file !== 'giphy.gif') add(`https://media.giphy.com/media/${gid}/giphy.gif`);
    }
    for (const t of tenorOriginals(u)) add(t);
    for (const g of imgurGif(u)) add(g);

    const wrapped = u.pathname.match(/^(.*\.gif)\.(?:webp|avif|jpe?g|png)$/i);
    if (wrapped) add(u.origin + wrapped[1] + u.search);

    if (/\.gif$/i.test(u.pathname)) {
      const c = new URL(u.href);
      let changed = false;
      for (const k of [...c.searchParams.keys()]) {
        const low = k.toLowerCase();
        const dropSize = SIZE_PARAMS.includes(low);
        const fmt = low === 'format' || low === 'fm' || low === 'f';
        if (fmt && c.searchParams.get(k) && !/^gif$/i.test(c.searchParams.get(k))) {
          c.searchParams.delete(k);
          changed = true;
        } else if (dropSize) {
          c.searchParams.delete(k);
          changed = true;
        }
      }
      if (changed) add(c.href);
    }
    return out;
  }

  // source.gif, tenor.gif and 200w.gif are real files with useless names.
  const GENERIC_GIF_NAME = /^(source|giphy|tenor|gif|raw|image|preview|thumbnail|thumb|media)$/i;
  const SIZE_GIF_NAME = /^(?:\d{2,4}w?(?:_[sd])?|giphy-downsized(?:-[a-z]+)?|tinygif|nanogif|mediumgif|preview_gif)$/i;

  function gifFileName(candidates, sourceUrl) {
    const baseName = (url) => {
      try {
        let seg = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
        try { seg = decodeURIComponent(seg); } catch (e) { /* keep raw */ }
        seg = seg.replace(/:[a-z]+$/i, '');
        const m = seg.match(/^(.*)\.[a-z0-9]{2,5}$/i);
        return m ? m[1] : '';
      } catch (e) { return ''; }
    };
    const nice = (n) => n && !GENERIC_GIF_NAME.test(n) && !SIZE_GIF_NAME.test(n);
    const list = Array.isArray(candidates) ? candidates : [];
    for (const pass of [false, true]) {
      for (const c of list) {
        if (!c || typeof c.url !== 'string' || !!c.verify !== pass) continue;
        if (/^(data|blob):/i.test(c.url)) continue;
        const n = baseName(c.url);
        if (nice(n)) return n;
      }
    }
    const src = String(sourceUrl || '');
    const gid = src.match(/\/media\/([A-Za-z0-9]+)\/(?:source|giphy)\.gif/i) || src.match(/i\.giphy\.com\/([A-Za-z0-9]+)\.gif/i);
    if (gid) return gid[1];
    const tid = src.match(/tenor\.com\/(?:images\/)?([A-Za-z0-9_-]{6,})\/tenor\.gif/i);
    if (tid) return tid[1];
    return '';
  }

  // Known URL patterns that point to a smaller copy, and how to reach the original.
  // Returns guesses, best first.
  function upgrades(href) {
    let u;
    try { u = new URL(href); } catch (e) { return []; }
    if (!/^https?:$/.test(u.protocol)) return [];
    const out = [];
    const add = (v) => { if (v && v !== href && !out.includes(v)) out.push(v); };
    const host = u.hostname.toLowerCase();
    const path = u.pathname;

    // A GIF the page shrunk, froze, or swapped for WebP/MP4 — ask for the real file first.
    for (const g of gifOriginals(href)) add(g);

    // Original URL embedded inside a proxy/CDN URL (Substack, Cloudflare, Next.js, wsrv...)
    for (const key of ['url', 'src', 'image', 'img', 'source']) {
      const v = u.searchParams.get(key);
      if (v && (/^https?:\/\//i.test(v) || v.startsWith('/'))) {
        const inner = abs(v, u.origin);
        if (inner && looksLikeImageUrl(inner)) add(inner);
      }
    }
    const embedded = path.match(/\/(https?(?::|%3A)(?:\/\/|%2F%2F).+)$/i);
    if (embedded) {
      try { add(abs(decodeURIComponent(embedded[1]))); } catch (e) { /* ignore */ }
    }
    const cfImage = path.match(/^\/cdn-cgi\/image\/[^/]+\/(.+)$/);
    if (cfImage && !/^https?:/i.test(cfImage[1])) add(`${u.origin}/${cfImage[1]}`);
    const ipx = path.match(/^\/_ipx\/[^/]+\/(.+)$/);
    if (ipx) add(`${u.origin}/${ipx[1]}`);

    // X / Twitter
    if (host === 'pbs.twimg.com') {
      // A Twitter GIF is stored as a video. The thumbnail is one still frame; the MP4 is the file itself.
      if (/^\/tweet_video_thumb\//.test(path)) {
        const id = path.match(/^\/tweet_video_thumb\/([^./]+)/);
        if (id) {
          add(`https://video.twimg.com/tweet_video/${id[1]}.mp4`);
          add(`https://pbs.twimg.com/tweet_video/${id[1]}.mp4`);
        }
      }
      if (/^\/(media|card_img|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(path)) {
        const c = new URL(u.href);
        const m = c.pathname.match(/^(.*?)\.(jpe?g|png|webp|gif)(?::\w+)?$/i);
        if (m) {
          c.pathname = m[1];
          c.searchParams.set('format', m[2].toLowerCase().replace('jpeg', 'jpg'));
        }
        const webp = c.searchParams.get('format') === 'webp';
        if (webp) c.searchParams.set('format', 'jpg'); // webp is a re-made copy; the upload is usually a jpg
        for (const name of ['orig', '4096x4096']) { c.searchParams.set('name', name); add(c.href); }
        if (webp) { c.searchParams.set('format', 'webp'); c.searchParams.set('name', 'orig'); add(c.href); }
      }
      if (/^\/profile_images\//.test(path)) {
        add(u.origin + path.replace(/_(normal|bigger|mini|x96|200x200|400x400)(\.\w+)$/, '$2'));
      }
    }

    // Pinterest
    if (host === 'i.pinimg.com') {
      const m = path.match(/^\/(\d+)x(\d*)\/(.+)$/);
      if (m) {
        add(`${u.origin}/originals/${m[3]}`);
        // the original can be another file type than the copy on the page
        for (const ext of ['jpg', 'png', 'webp']) add(`${u.origin}/originals/${m[3].replace(/\.\w+$/, '.' + ext)}`);
        if (+m[1] < 736) add(`${u.origin}/736x/${m[3]}`);
      }
    }

    // Reddit
    if (host === 'preview.redd.it') {
      let name = path.replace(/^\//, '');
      const v0 = name.lastIndexOf('-v0-');
      if (v0 !== -1) name = name.slice(v0 + 4);
      add(`https://i.redd.it/${name}`);
    }

    // Wikipedia / Wikimedia thumbnails
    if (host === 'upload.wikimedia.org' && path.includes('/thumb/')) {
      const m = path.match(/^(.*)\/thumb\/(.+)\/[^/]+$/);
      if (m) add(`${u.origin}${m[1]}/${m[2]}`);
    }

    // Google-hosted images (Blogger, Google Photos, Play Store, avatars)
    if (/(^|\.)(googleusercontent\.com|ggpht\.com)$/.test(host)) {
      if (/=[\w-]+$/.test(path)) add(u.origin + path.replace(/=[\w-]+$/, '=s0'));
      else if (/\/(?:s\d+|w\d+-h\d+)(?:-[\w-]+)?\//.test(path)) add(u.origin + path.replace(/\/(?:s\d+|w\d+-h\d+)(?:-[\w-]+)?\//, '/s0/'));
      else add(u.origin + path + '=s0');
    }

    // YouTube thumbnails
    if (/^i\d?\.ytimg\.com$/.test(host)) {
      const m = path.match(/^\/(?:vi|vi_webp)\/([^/]+)\/(\w+)\.(?:jpg|webp)$/);
      if (m && m[2] !== 'maxresdefault') add(`https://i.ytimg.com/vi/${m[1]}/maxresdefault.jpg`);
    }

    // Imgur ("abcdefgl.jpg" = large thumbnail of "abcdefg.jpg")
    if (host === 'i.imgur.com') {
      const m = path.match(/^\/([a-zA-Z0-9]{5}|[a-zA-Z0-9]{7})[sbtmlh]\.(\w+)$/);
      if (m) add(`${u.origin}/${m[1]}.${m[2]}`);
      else if (u.search) add(u.origin + path);
    }

    // Amazon ("._AC_SX679_.jpg")
    if (/(^|\.)(media-amazon\.com|ssl-images-amazon\.com)$/.test(host)) {
      const p = path.replace(/\._[^/]*_\.(\w+)$/, '.$1');
      if (p !== path) add(u.origin + p);
    }

    // Etsy
    if (host === 'i.etsystatic.com') {
      const p = path.replace(/\/il_\d+x[\dN]+\./, '/il_fullxfull.');
      if (p !== path) add(u.origin + p);
    }

    // eBay
    if (host === 'i.ebayimg.com') {
      const p = path.replace(/\/s-l\d+\./, '/s-l1600.');
      if (p !== path) add(u.origin + p);
    }

    // Medium
    if (host === 'miro.medium.com') {
      const p = path
        .replace(/^\/v2\/(?:[a-z_]+:[^/]+\/)+/i, '/v2/')
        .replace(/^\/(?:max|fit\/c)\/\d+(?:\/\d+)?\//, '/');
      if (p !== path) add(u.origin + p);
    }

    // Cloudinary transformations
    if (/\/image\/(?:upload|fetch)\//.test(path)) { // also on sites' own addresses (NBC and others)
      const m = path.match(/^((?:\/[^/]+)?\/image\/(?:upload|fetch))\/((?:[a-z]{1,3}_[^/]+\/)+)(.+)$/);
      if (m) add(u.origin + m[1] + '/' + m[3]);
    }

    // TMDB, TVmaze, Fandom, Wix, Squarespace
    if (/(^|\.)(tmdb\.org|themoviedb\.org)$/.test(host)) add(u.origin + path.replace(/^\/t\/p\/[^/]+\//, '/t/p/original/'));
    if (host === 'static.tvmaze.com') add(u.origin + path.replace(/\/uploads\/images\/(?!original_untouched)[^/]+\//, '/uploads/images/original_untouched/'));
    if (/(^|\.)wikia\.nocookie\.net$/.test(host)) {
      const c = new URL(u.origin + path.replace(/(\/revision\/latest)\/.*$/, '$1') + u.search);
      add(c.href);
      c.searchParams.set('format', 'original'); // without it Fandom answers with a WebP copy
      add(c.href);
    }
    if (host === 'static.wixstatic.com') add(u.origin + path.replace(/^(\/media\/[^/]+)\/v1\/.*$/, '$1'));
    if (/^\d+w$/i.test(u.searchParams.get('format') || '')) {
      const c = new URL(u.href);
      for (const v of ['original', '2500w']) { c.searchParams.set('format', v); add(c.href); }
    }

    // Jetpack / WordPress.com image CDN (i0.wp.com/example.com/pic.jpg)
    const wp = host.match(/^i\d\.wp\.com$/) && path.match(/^\/([^/]+\.[^/]+)\/(.+)$/);
    if (wp) add(`https://${wp[1]}/${wp[2]}`);

    // Shopify ("shirt_300x300.jpg", "shirt_x800@2x.jpg")
    if (host === 'cdn.shopify.com' || path.includes('/cdn/shop/')) {
      const p = path.replace(/_(?:\d+x\d*|x\d+|pico|icon|thumb|small|compact|medium|large|grande)(?:@\dx)?(?:_crop_\w+)?(\.\w+)$/i, '$1');
      if (p !== path) add(u.origin + p + u.search);
    }

    // WordPress-style size suffix ("photo-300x200.jpg") and "-scaled" copies
    const suffix = path.match(/^(.*?)-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|gif|webp|avif))$/i);
    if (suffix) add(u.origin + suffix[1] + suffix[2]);
    const scaled = path.match(/^(.*?)-scaled(\.(?:jpe?g|png|webp))$/i);
    if (scaled) add(u.origin + scaled[1] + scaled[2]);

    // Generic resize parameters (?w=400&q=80)
    const hasSizeParam = [...u.searchParams.keys()].some((k) => SIZE_PARAMS.includes(k.toLowerCase()));
    if (hasSizeParam) {
      const c = new URL(u.href);
      for (const k of [...c.searchParams.keys()]) {
        if (SIZE_PARAMS.includes(k.toLowerCase())) c.searchParams.delete(k);
      }
      add(c.href);
    }

    return out;
  }

  const FULL_SIZE_ATTRS = [
    'data-orig-file', 'data-full', 'data-full-src', 'data-fullsrc', 'data-full-url',
    'data-zoom-image', 'data-zoom-src', 'data-zoom', 'data-hires', 'data-hi-res',
    'data-highres', 'data-large-file', 'data-large', 'data-src-large', 'data-pin-media'
  ];
  const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-lazy', 'data-original', 'data-original-src', 'data-url', 'data-image'];
  const LAZY_SRCSET_ATTRS = ['data-srcset', 'data-lazy-srcset'];

  // Real URLs found on the page for an <img>, best first.
  function sourcesForImg(img, base) {
    const out = [];
    const push = (url, verify) => {
      const href = abs(url, base);
      if (href && !out.some((c) => c.url === href)) out.push({ url: href, verify: !!verify });
    };

    // 1. The image is a link to a bigger image (galleries, lightboxes)
    const link = img.closest && img.closest('a[href]');
    if (link) {
      const href = abs(link.getAttribute('href'), base);
      if (href && looksLikeImageUrl(href)) push(href, true);
      // Google and Bing image results carry the real picture's address in the link
      try {
        const q = new URL(href);
        if (/(^|\.)(google\.[a-z.]+|bing\.com)$/i.test(q.hostname)) {
          const real = q.searchParams.get('imgurl') || q.searchParams.get('mediaurl');
          if (real && /^https?:/i.test(real)) push(real, true);
        }
      } catch (e) { /* no link */ }
    }

    // 2. Attributes sites use to point at the full-size file
    for (const attr of FULL_SIZE_ATTRS) {
      const v = img.getAttribute(attr);
      if (v && !/^\s*[{[]/.test(v)) push(v, true);
    }

    // 3. Largest entry across srcset and <picture> sources
    const entries = [];
    const collect = (el) => {
      for (const attr of ['srcset', ...LAZY_SRCSET_ATTRS]) {
        const v = el.getAttribute && el.getAttribute(attr);
        if (v) entries.push(...parseSrcset(v, base));
      }
    };
    collect(img);
    const picture = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null;
    if (picture) picture.querySelectorAll('source').forEach(collect);
    const largest = largestFromSrcset(entries);
    if (largest) push(largest, false);

    // 4. Lazy-load attributes
    for (const attr of LAZY_ATTRS) {
      const v = img.getAttribute(attr);
      if (v && !/^data:image\/(gif|svg)/i.test(v)) push(v, false);
    }

    // 5. What the browser is currently showing
    if (img.currentSrc) push(img.currentSrc, false);
    if (img.src) push(img.src, false);

    // Tiny lazy-load placeholders (data:image/gif, data:image/svg) are never what you want
    const real = out.filter((c) => !/^data:image\/(gif|svg)/i.test(c.url));
    return real.length ? real : out;
  }

  // Expand real sources with upgraded guesses: [guess, guess, real, guess, real, ...]
  function expand(sources) {
    const out = [];
    const push = (c) => { if (!out.some((o) => o.url === c.url)) out.push(c); };
    for (const s of sources) {
      for (const g of upgrades(s.url)) push({ url: g, verify: true });
      push(s);
      if (out.length >= MAX_CANDIDATES) break;
    }
    return out.slice(0, MAX_CANDIDATES);
  }

  function candidatesForImg(img, base) {
    return expand(sourcesForImg(img, base));
  }

  function candidatesForUrl(url, base) {
    const href = abs(url, base);
    return href ? expand([{ url: href, verify: false }]) : [];
  }

  const api = {
    abs, parseSrcset, largestFromSrcset, upgrades, looksLikeImageUrl, sourcesForImg,
    candidatesForImg, candidatesForUrl, gifOriginals, gifFileName, isGifUrl, isGifBytes, IMAGE_EXT_RE
  };
  root.QIS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);


// ===== src/xvideo.js =====
/*
 * Quick Image Saver — X / Twitter videos: reading X's data.
 *
 * X plays videos from in-memory streams (blob: addresses), so the real file
 * isn't on the <video> element. X's own data lists every copy of each video
 * (as plain MP4 files at several qualities). These helpers find those lists in
 * that data, and pick the sharpest MP4.
 *
 * Used in three places: the X page helper (src/x-main.js), the background
 * (as a fallback, from X's public embed data) and the tests.
 */
(() => {
  'use strict';

  const str = (v) => (v == null ? '' : String(v));
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const SAFE_HOST = /(^|\.)twimg\.com$/i;

  // The id a picture of a video carries in its address. Works for the video's
  // poster on the page and for "media_url_https" in X's data, so the two can be matched.
  //   https://pbs.twimg.com/ext_tw_video_thumb/1790000000000000000/pu/img/abc.jpg -> 1790000000000000000
  //   https://pbs.twimg.com/amplify_video_thumb/1790000000000000000/img/abc.jpg   -> 1790000000000000000
  //   https://pbs.twimg.com/tweet_video_thumb/GabcDEF123.jpg                       -> gif:GabcDEF123
  function mediaKey(url) {
    const s = str(url);
    let m = s.match(/\/(?:ext_tw_video_thumb|amplify_video_thumb|media_preview_thumb)\/(\d+)\//);
    if (m) return m[1];
    m = s.match(/\/tweet_video_thumb\/([A-Za-z0-9_-]+)/);
    if (m) return 'gif:' + m[1];
    m = s.match(/video\.twimg\.com\/(?:ext_tw_video|amplify_video)\/(\d+)\//);
    if (m) return m[1];
    m = s.match(/video\.twimg\.com\/tweet_video\/([A-Za-z0-9_-]+)\./);
    if (m) return 'gif:' + m[1];
    return '';
  }

  // "…/vid/avc1/1280x720/abc.mp4" -> { w: 1280, h: 720 }
  function sizeFromUrl(url) {
    const m = str(url).match(/\/(\d{2,5})x(\d{2,5})\//);
    return m ? { w: +m[1], h: +m[2] } : { w: 0, h: 0 };
  }

  function isMp4(v) {
    const type = str(v.content_type || v.type).toLowerCase();
    const url = str(v.url || v.src);
    if (!/^https:/i.test(url)) return false;
    if (type) return type === 'video/mp4';
    return /\.mp4([?#]|$)/i.test(url);
  }

  function variantsOf(media) {
    const info = media.video_info || {};
    const list = Array.isArray(info.variants) ? info.variants : [];
    return list.filter((v) => v && isMp4(v)).map((v) => {
      const url = str(v.url || v.src);
      const size = sizeFromUrl(url);
      return { url, bitrate: num(v.bitrate || v.bit_rate), w: size.w, h: size.h };
    });
  }

  function screenName(tweet) {
    if (!tweet || typeof tweet !== 'object') return '';
    if (tweet.user && typeof tweet.user === 'object' && tweet.user.screen_name) return str(tweet.user.screen_name);
    const u = tweet.core && tweet.core.user_results && tweet.core.user_results.result;
    if (u) {
      const r = u.user || u; // "UserWithVisibilityResults" wraps the user once more
      if (r.core && r.core.screen_name) return str(r.core.screen_name);
      if (r.legacy && r.legacy.screen_name) return str(r.legacy.screen_name);
    }
    return '';
  }

  // A tweet object in any of X's shapes: GraphQL ("rest_id" + "legacy"), the
  // older REST / page shape ("id_str" + "extended_entities"), or the embed
  // shape ("id_str" + "mediaDetails").
  function tweetIdOf(node) {
    if (node.media_url_https || node.media_key || node.video_info) return ''; // that's a picture/video, not a tweet
    if (node.rest_id && node.legacy && typeof node.legacy === 'object') return str(node.rest_id);
    if (node.id_str && (node.extended_entities || node.mediaDetails || node.full_text != null || node.text != null)) return str(node.id_str);
    return '';
  }

  function mediaListOf(node) {
    if (node.extended_entities && Array.isArray(node.extended_entities.media)) return node.extended_entities.media;
    if (Array.isArray(node.mediaDetails)) return node.mediaDetails;
    return null;
  }

  function makeItem(media, ctx, index, count) {
    const variants = variantsOf(media);
    if (!variants.length) return null;
    const info = media.video_info || {};
    const orig = media.original_info || {};
    const type = str(media.type);
    return {
      tweetId: ctx.id || '',
      user: ctx.user || '',
      mediaId: str(media.id_str || ''),
      key: mediaKey(media.media_url_https) || mediaKey(variants[0].url) || str(media.id_str || ''),
      gif: type === 'animated_gif' || /\/tweet_video\//.test(variants[0].url),
      duration: num(info.duration_millis) / 1000,
      w: num(orig.width),
      h: num(orig.height),
      index,
      count,
      thumb: /^https:\/\/pbs\.twimg\.com\//.test(str(media.media_url_https)) ? str(media.media_url_https) : '',
      variants
    };
  }

  // Every video and GIF in a piece of X data, with the tweet it belongs to.
  function collect(root) {
    const out = [];
    const seen = new Set();
    const add = (item) => {
      if (!item) return;
      const id = (item.tweetId || '?') + '|' + (item.key || item.variants[0].url);
      if (seen.has(id)) return;
      seen.add(id);
      out.push(item);
    };
    const walk = (node, ctx, depth) => {
      if (!node || typeof node !== 'object' || depth > 90) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], ctx, depth + 1);
        return;
      }
      const id = tweetIdOf(node);
      if (id) {
        const user = screenName(node) || (ctx.id === id ? ctx.user : '');
        ctx = { id, user };
        const list = mediaListOf(node);
        if (list) {
          for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (m && typeof m === 'object' && m.video_info) add(makeItem(m, ctx, i, list.length));
          }
        }
      } else if (node.video_info && typeof node.video_info === 'object' && Array.isArray(node.video_info.variants)) {
        add(makeItem(node, ctx, 0, 1)); // a video outside the usual list (cards, older shapes)
      }
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, ctx, depth + 1);
      }
    };
    walk(root, { id: '', user: '' }, 0);
    return out;
  }

  // The sharpest copy: most detail (bitrate) first, then the largest picture.
  function best(item) {
    const list = item.variants.filter((v) => {
      try { return SAFE_HOST.test(new URL(v.url).hostname); } catch (e) { return false; }
    });
    list.sort((a, b) => (b.bitrate - a.bitrate) || (b.w * b.h - a.w * a.h));
    return list[0] || null;
  }

  // Which of the known videos is the one on screen.
  //   req: { key?, tweetId?, duration? }
  function pick(items, req) {
    req = req || {};
    if (req.key) {
      const byKey = items.filter((i) => i.key === req.key || i.mediaId === req.key);
      if (byKey.length) return byKey.find((i) => req.tweetId && i.tweetId === req.tweetId) || byKey[byKey.length - 1];
    }
    if (!req.tweetId) return null;
    const inTweet = items.filter((i) => i.tweetId === req.tweetId);
    if (!inTweet.length) return null;
    if (inTweet.length === 1 || !(req.duration > 0)) return inTweet[0];
    return inTweet.reduce((a, b) => (Math.abs(b.duration - req.duration) < Math.abs(a.duration - req.duration) ? b : a));
  }

  function fileName(item, req) {
    const user = (item.user || (req && req.user) || 'x').replace(/^@/, '');
    const id = item.tweetId || (req && req.tweetId) || item.mediaId || 'video';
    const part = item.count > 1 ? `_${item.index + 1}` : '';
    return `${user}_${id}${part}`;
  }

  // What the extension needs to save it.
  function result(item, req) {
    const b = item && best(item);
    if (!b) return null;
    return { url: b.url, width: b.w || item.w, height: b.h || item.h, name: fileName(item, req), gif: item.gif };
  }

  // Token X's public embed data asks for (the same one X's own embeds compute).
  function embedToken(id) {
    return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  }

  function embedUrl(id) {
    return `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(id)}&lang=en&token=${embedToken(id)}`;
  }

  const api = { mediaKey, sizeFromUrl, collect, best, pick, fileName, result, embedToken, embedUrl };
  globalThis.QISX = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();


// ===== src/ttvideo.js =====
/*
 * Quick Image Saver — TikTok videos: reading TikTok's data.
 *
 * TikTok's own data lists every copy of each video (several qualities and
 * formats, each with a few mirror addresses). These helpers find those lists
 * and pick the sharpest copy without TikTok's watermark.
 *
 * Used by the TikTok page helper (src/tt-main.js) and the tests.
 */
(() => {
  'use strict';

  const str = (v) => (v == null ? '' : String(v));
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  const SAFE_HOST = /(^|\.)(tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|tiktokv\.com|tiktokv\.us|tiktokv\.eu|byteoversea\.com|ibytedtos\.com|ibyteimg\.com|muscdn\.com)$/i;

  function safeUrl(u) {
    const s = str(u);
    if (!/^https:\/\//i.test(s)) return '';
    try { return SAFE_HOST.test(new URL(s).hostname) ? s : ''; } catch (e) { return ''; }
  }

  // The part of a TikTok file address that names the file itself (the same on every mirror).
  //   https://v16-webapp-prime.tiktok.com/video/tos/maliva/tos-maliva-ve-0068c799-us/oQAbCdEf.../?a=1988 -> oQAbCdEf...
  function fileKey(url) {
    let path = '';
    try { path = new URL(str(url)).pathname; } catch (e) { return ''; }
    const parts = path.split('/').filter((p) => p.length >= 16 && !/^tos-/.test(p));
    let best = '';
    for (const p of parts) if (p.length > best.length) best = p;
    return best.replace(/~.*$/, '').replace(/\.[a-z0-9]{2,5}$/i, '');
  }

  const isH265 = (codec, gear) => /265|hevc|hvc1|bytevc1/i.test(str(codec) + ' ' + str(gear));

  function urlList(addr) {
    if (!addr) return [];
    if (typeof addr === 'string') return [addr];
    if (Array.isArray(addr.UrlList)) return addr.UrlList;
    if (Array.isArray(addr.url_list)) return addr.url_list;
    if (Array.isArray(addr.urlList)) return addr.urlList;
    return [];
  }

  function variantsOf(video) {
    const out = [];
    const add = (urls, w, h, bitrate, codec, size, gear) => {
      const list = [...new Set(urls.map(safeUrl).filter(Boolean))];
      if (!list.length) return;
      out.push({ urls: list, w: num(w), h: num(h), bitrate: num(bitrate), h265: isH265(codec, gear), size: num(size) });
    };
    const rates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : Array.isArray(video.bit_rate) ? video.bit_rate : [];
    for (const b of rates) {
      if (!b || typeof b !== 'object') continue;
      const addr = b.PlayAddr || b.play_addr || b.playAddr;
      if (!addr) continue;
      add(urlList(addr), addr.Width || addr.width, addr.Height || addr.height,
        b.Bitrate || b.bit_rate || b.bitrate, b.CodecType || b.codec_type || (b.is_bytevc1 ? 'bytevc1' : ''),
        addr.DataSize || addr.data_size, b.GearName || b.gear_name);
    }
    // The copy the player starts with (always watermark-free).
    const play = video.playAddr || video.play_addr || video.PlayAddrStruct;
    if (play) {
      const w = (play && play.Width) || video.width;
      const h = (play && play.Height) || video.height;
      add(urlList(play), w, h, video.bitrate, video.codecType || video.encodedType || '', play && play.DataSize, '');
    }
    return out;
  }

  function authorOf(item) {
    const a = item.author;
    if (typeof a === 'string') return a;
    if (a && typeof a === 'object') return str(a.uniqueId || a.unique_id || a.nickname || '');
    return str(item.authorUniqueId || '');
  }

  function coverKeys(video) {
    const keys = [];
    for (const k of ['cover', 'originCover', 'dynamicCover', 'reflowCover', 'zoomCover']) {
      const v = video[k];
      const u = typeof v === 'string' ? v : urlList(v)[0];
      const key = u ? fileKey(u) : '';
      if (key) keys.push(key);
    }
    return keys;
  }

  function coverUrl(video) {
    for (const k of ['cover', 'originCover', 'dynamicCover']) {
      const u = safeUrl(typeof video[k] === 'string' ? video[k] : urlList(video[k])[0]);
      if (u) return u;
    }
    return '';
  }

  function makeItem(node) {
    const video = node.video;
    const variants = variantsOf(video);
    if (!variants.length) return null;
    const keys = new Set();
    for (const v of variants) for (const u of v.urls) { const k = fileKey(u); if (k) keys.add(k); }
    return {
      id: str(node.id || node.aweme_id || ''),
      user: authorOf(node),
      duration: num(video.duration) > 1000 ? num(video.duration) / 1000 : num(video.duration),
      w: num(video.width),
      h: num(video.height),
      keys: [...keys],
      covers: coverKeys(video),
      cover: coverUrl(video),
      variants
    };
  }

  // A TikTok post: an id plus a "video" with its copies.
  function isPost(node) {
    const id = str(node.id || node.aweme_id || '');
    const v = node.video;
    return /^\d{8,25}$/.test(id) && v && typeof v === 'object' &&
      !!(v.playAddr || v.play_addr || v.PlayAddrStruct || Array.isArray(v.bitrateInfo) || Array.isArray(v.bit_rate));
  }

  // Every video in a piece of TikTok data.
  function collect(root) {
    const out = [];
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 60) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (isPost(node)) {
        const item = makeItem(node);
        if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
      }
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }

  // The sharpest copy: biggest picture first; at the same size H.264 (plays and
  // edits everywhere) before H.265; then the one carrying more detail.
  function rank(list) {
    return list.slice().sort((a, b) => {
      const pa = Math.min(a.w, a.h) || 0, pb = Math.min(b.w, b.h) || 0;
      if (pb !== pa) return pb - pa;
      if (a.h265 !== b.h265) return a.h265 ? 1 : -1;
      return (b.bitrate - a.bitrate) || (b.size - a.size);
    });
  }

  // Which known post is the one on screen.
  //   req: { id?, src?, poster?, duration? }
  function pick(items, req) {
    req = req || {};
    if (req.id) {
      const byId = items.filter((i) => i.id === req.id);
      if (byId.length) return byId[byId.length - 1];
    }
    const srcKey = req.src ? fileKey(req.src) : '';
    if (srcKey) {
      const bySrc = items.filter((i) => i.keys.includes(srcKey));
      if (bySrc.length) return bySrc[bySrc.length - 1];
    }
    const posterKey = req.poster ? fileKey(req.poster) : '';
    if (posterKey) {
      const byPoster = items.filter((i) => i.covers.includes(posterKey));
      if (byPoster.length) return byPoster[byPoster.length - 1];
    }
    return null;
  }

  function fileName(item, req) {
    const user = (item.user || (req && req.user) || 'tiktok').replace(/^@/, '');
    return `${user}_${item.id || (req && req.id) || 'video'}`;
  }

  // What the extension needs to save it: every copy, sharpest first.
  function result(item, req) {
    const list = item && rank(item.variants);
    if (!list || !list.length) return null;
    const b = list[0];
    return {
      copies: list.slice(0, 4).map((v) => ({ urls: v.urls, w: v.w || item.w, h: v.h || item.h, h265: v.h265 })),
      width: b.w || item.w,
      height: b.h || item.h,
      name: fileName(item, req)
    };
  }

  // Every known post for the gallery; on a profile page, only that account's.
  function listAll(items, path) {
    const m = str(path).match(/^\/@([^/?#]+)\/?$/);
    let who = m ? m[1] : '';
    try { who = decodeURIComponent(who); } catch (e) { /* keep raw */ }
    who = who.toLowerCase();
    return items
      .filter((i) => !who || i.user.toLowerCase() === who)
      .map((i) => { const r = result(i, {}); return r && Object.assign(r, { thumb: i.cover, duration: i.duration }); })
      .filter(Boolean);
  }

  // The post a link points to: { id, user }, or null. Short links (vm.tiktok.com/...) have no id yet.
  function parseLink(link) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(str(link)) ? link : `https://${link}`); } catch (e) { return null; }
    if (!/(^|\.)tiktok\.com$/i.test(u.hostname)) return null;
    u.protocol = 'https:';
    const m = u.pathname.match(/\/@([^/]*)\/(video|photo)\/(\d{8,25})/) || u.pathname.match(/\/(?:v|embed(?:\/v2)?|player\/v1)\/()()(\d{8,25})/);
    return { url: u.href, id: m ? m[3] : '', user: m ? m[1] : '', photo: !!(m && m[2] === 'photo') };
  }

  // Data TikTok puts in the page it serves (a post opened from a link).
  function pageData(doc) {
    const out = [];
    for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE', '__NEXT_DATA__']) {
      const el = doc.getElementById(id);
      if (!el || !el.textContent) continue;
      try { out.push(JSON.parse(el.textContent)); } catch (e) { /* not JSON */ }
    }
    return out;
  }

  // Same, from the HTML text of a TikTok page.
  function pageDataFromHtml(html) {
    const out = [];
    const re = /<script[^>]+id="(__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|__NEXT_DATA__)"[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(str(html)))) {
      try { out.push(JSON.parse(m[2])); } catch (e) { /* not JSON */ }
    }
    return out;
  }

  const api = { fileKey, collect, rank, pick, fileName, result, listAll, parseLink, pageData, pageDataFromHtml, safeUrl };
  globalThis.QISTT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();


// ===== iphone/core.js =====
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

// Scriptable: run with the shortcut's input, hand the list back to the shortcut.
async function main(args) {
  const core = makeCore(Request);
  const input = (args && (args.shortcutParameter || args.urls?.length && args.urls || args.plainTexts?.length && args.plainTexts)) || Pasteboard.pasteString();
  let items;
  try {
    items = await core.find(input);
  } catch (e) {
    items = [{ error: String((e && e.message) || e) }];
  }
  Script.setShortcutOutput(items);
  // Tapped in the Scriptable app (not run by the shortcut): show what it found.
  // (the shortcut runs scripts "with Siri"; anything else is a tap in Scriptable)
  if (typeof config === 'undefined' || !config.runsWithSiri) {
    const a = new Alert();
    if (items[0] && items[0].error) {
      a.title = 'Crave Saver';
      a.message = items[0].error;
    } else {
      const count = (k) => items.filter((i) => i.kind === k).length;
      const parts = [['photo', 'photo'], ['video', 'video'], ['gif', 'GIF']].map(([k, w]) => [count(k), w]).filter(([n]) => n)
        .map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`);
      a.title = 'Crave Saver works ✓';
      a.message = `Found ${parts.join(' and ')} at:\n${core.linkFrom(input)}\n\nRun the Crave Saver shortcut to save them to Photos.`;
    }
    a.addAction('OK');
    await a.present();
  }
  Script.complete();
}

module.exports = { main, makeCore, CRAVE_SAVER };
