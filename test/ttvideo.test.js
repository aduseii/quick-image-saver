'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/ttvideo.js');

const ID = '7441234567890123456';
const cdn = (host, key, q) => `https://${host}/video/tos/useast2a/tos-useast2a-ve-0068c001/${key}/?a=1988&bti=abc&${q || 'br=1000'}`;

// How TikTok's own data (webapp itemStruct) lists a post's copies.
const itemStruct = {
  id: ID,
  desc: 'thanksgiving',
  author: { uniqueId: 'samisheen', nickname: 'sami' },
  video: {
    id: '7441234567890999999',
    width: 576, height: 1024, duration: 23, ratio: '540p',
    cover: 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/oCOVERkey1234567890abc~tplv-tiktokx-cropcenter:300:400.jpeg?x=1',
    playAddr: cdn('v16-webapp-prime.tiktok.com', 'oPLAYkey540aaaaaaaaaaaa'),
    downloadAddr: cdn('v16-webapp-prime.tiktok.com', 'oWATERMARKkeyaaaaaaaaaa'),
    codecType: 'h264',
    bitrateInfo: [
      { Bitrate: 1200000, CodecType: 'h265_hvc1', GearName: 'adapt_lowest_1080_1', PlayAddr: { Width: 1080, Height: 1920, DataSize: 3400000, UrlList: [cdn('v16-webapp-prime.tiktok.com', 'oH265key1080aaaaaaaaaaa'), cdn('v19-webapp-prime.tiktok.com', 'oH265key1080aaaaaaaaaaa')] } },
      { Bitrate: 2100000, CodecType: 'h264', GearName: 'normal_1080_0', PlayAddr: { Width: 1080, Height: 1920, DataSize: 6000000, UrlList: [cdn('v16-webapp-prime.tiktok.com', 'oH264key1080aaaaaaaaaaa'), 'https://evil.example.com/x.mp4'] } },
      { Bitrate: 800000, CodecType: 'h264', GearName: 'normal_540_0', PlayAddr: { Width: 576, Height: 1024, DataSize: 2000000, UrlList: [cdn('v16-webapp-prime.tiktok.com', 'oPLAYkey540aaaaaaaaaaaa')] } }
    ]
  }
};

const pageData = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct } } } };

test('finds the post in TikTok page data, with its account', () => {
  const items = T.collect(pageData);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, ID);
  assert.equal(items[0].user, 'samisheen');
  assert.equal(items[0].duration, 23);
});

test('picks 1080p H.264 over 1080p H.265 and over 540p, never the watermarked copy', () => {
  const r = T.result(T.collect(pageData)[0], {});
  assert.equal(r.width, 1080);
  assert.equal(r.height, 1920);
  assert.equal(r.copies[0].h265, false);
  assert.match(r.copies[0].urls[0], /oH264key1080/);
  assert.ok(r.copies.every((c) => c.urls.every((u) => !/WATERMARK/.test(u))));
  assert.ok(r.copies.every((c) => c.urls.every((u) => !/evil/.test(u))));
  assert.equal(r.name, `samisheen_${ID}`);
});

test('matches the video on screen by post id, file address or cover', () => {
  const items = T.collect({ itemList: [itemStruct, { ...itemStruct, id: '7440000000000000001', video: { ...itemStruct.video, bitrateInfo: [], playAddr: cdn('v16-webapp-prime.tiktok.com', 'oOTHERkey00000000000000'), cover: '' } }] });
  assert.equal(items.length, 2);
  assert.equal(T.pick(items, { id: ID }).id, ID);
  assert.equal(T.pick(items, { src: cdn('v19-webapp-prime.tiktok.com', 'oPLAYkey540aaaaaaaaaaaa', 'br=5') }).id, ID);
  assert.equal(T.pick(items, { src: cdn('v16-webapp-prime.tiktok.com', 'oOTHERkey00000000000000') }).id, '7440000000000000001');
  assert.equal(T.pick(items, { poster: 'https://p19-sign-va.tiktokcdn.com/tos-maliva-p-0068/oCOVERkey1234567890abc~tplv-x.jpeg' }).id, ID);
  assert.equal(T.pick(items, { id: '1' }), null);
});

test('reads the older SIGI_STATE shape (author as a name)', () => {
  const items = T.collect({ ItemModule: { [ID]: { ...itemStruct, author: 'samisheen' } } });
  assert.equal(items[0].user, 'samisheen');
});

test('reads page data out of TikTok HTML', () => {
  const html = `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(pageData)}</script></html>`;
  const items = T.collect(T.pageDataFromHtml(html));
  assert.equal(items[0].id, ID);
});

test('lists a profile page\u2019s own videos for the gallery, everything elsewhere', () => {
  const items = T.collect({ itemList: [itemStruct, { ...itemStruct, id: '7440000000000000001', author: { uniqueId: 'other' } }] });
  assert.deepEqual(T.listAll(items, '/@SamiSheen').map((r) => r.name), [`samisheen_${ID}`]);
  assert.equal(T.listAll(items, '/foryou').length, 2);
  assert.match(T.listAll(items, '/foryou')[0].thumb, /COVERkey/);
});

test('reads TikTok links, and only TikTok links', () => {
  assert.deepEqual(T.parseLink(`www.tiktok.com/@samisheen/video/${ID}?x=1`), { url: `https://www.tiktok.com/@samisheen/video/${ID}?x=1`, id: ID, user: 'samisheen', photo: false });
  assert.equal(T.parseLink('https://vm.tiktok.com/ZMabc/').id, '');
  assert.equal(T.parseLink(`https://www.tiktok.com/@a/photo/${ID}`).photo, true);
  assert.equal(T.parseLink('https://tiktok.com.evil.example/@a/video/7441234567890123456'), null);
  assert.equal(T.parseLink('hello there'), null);
});
