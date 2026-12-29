'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const load = () => {
  const m = { exports: {} };
  new Function('module', 'exports', fs.readFileSync(path.join(root, 'iphone/crave-saver.js'), 'utf8'))(m, m.exports);
  return m.exports;
};

test('the phone file is built from the current sources', () => {
  const before = fs.readFileSync(path.join(root, 'iphone/crave-saver.js'), 'utf8');
  execFileSync('node', [path.join(root, 'iphone/build.js')]);
  assert.equal(fs.readFileSync(path.join(root, 'iphone/crave-saver.js'), 'utf8'), before, 'run node iphone/build.js and commit');
});

test('finds the link in whatever was shared', () => {
  const core = load().makeCore(class {});
  assert.equal(core.linkFrom('Check this out https://www.instagram.com/reel/AbC123/?igsh=xyz.'), 'https://www.instagram.com/reel/AbC123/?igsh=xyz');
  assert.equal(core.linkFrom([{ url: 'https://x.com/a/status/123456789' }]), 'https://x.com/a/status/123456789');
  assert.equal(core.linkFrom('no link here'), '');
});

test('reads a TikTok page and picks the sharpest copy, with its cookies', async () => {
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: {
    id: '7255379108241198378', author: { uniqueId: 'nba' }, video: { width: 576, height: 1024, playAddr: 'https://v16-webapp-prime.tiktok.com/video/tos/x/small111111111111111/',
      bitrateInfo: [
        { Bitrate: 900000, CodecType: 'h264', PlayAddr: { Width: 576, Height: 1024, UrlList: ['https://v16-webapp-prime.tiktok.com/video/tos/x/small222222222222222/'] } },
        { Bitrate: 1200000, CodecType: 'h265_hvc1', PlayAddr: { Width: 1080, Height: 1920, UrlList: ['https://v16-webapp-prime.tiktok.com/video/tos/x/big3333333333333333/'] } }] } } } } } })}</script>`;
  class Req { constructor(url) { this.url = url; } async loadString() { this.response = { statusCode: 200, url: this.url, cookies: [{ name: 'tt_chain_token', value: 'abc' }] }; return html; } }
  const items = await load().makeCore(Req).find('https://www.tiktok.com/@nba/video/7255379108241198378');
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'video');
  assert.match(items[0].url, /big333/);
  assert.equal(items[0].cookie, 'tt_chain_token=abc');
  assert.equal(items[0].referer, 'https://www.tiktok.com/');
});

test('an Instagram video is never swapped for its cover picture', async () => {
  const ctx = JSON.stringify({ context: {}, gql_data: { shortcode_media: { __typename: 'GraphVideo', is_video: true, display_url: 'https://scontent.cdninstagram.com/cover.jpg', owner: { username: 'nasa' } } } });
  const html = `<script>"contextJSON":${JSON.stringify(ctx)}</script><img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/cover.jpg">`;
  class Req { constructor(url) { this.url = url; } async loadString() { this.response = { statusCode: 200, url: this.url, cookies: [] }; return /graphql/.test(this.url) ? '{}' : html; } }
  await assert.rejects(load().makeCore(Req).find('https://www.instagram.com/reel/DhXkmilv2MU/'), /video/);
});
