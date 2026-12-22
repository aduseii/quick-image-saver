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
