'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/xvideo.js');

const MEDIA_ID = '1858000000000000001';
const variants = [
  { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/ext_tw_video/${MEDIA_ID}/pu/pl/abc.m3u8?tag=12` },
  { bitrate: 632000, content_type: 'video/mp4', url: `https://video.twimg.com/ext_tw_video/${MEDIA_ID}/pu/vid/avc1/320x568/a.mp4?tag=12` },
  { bitrate: 2176000, content_type: 'video/mp4', url: `https://video.twimg.com/ext_tw_video/${MEDIA_ID}/pu/vid/avc1/720x1280/c.mp4?tag=12` },
  { bitrate: 950000, content_type: 'video/mp4', url: `https://video.twimg.com/ext_tw_video/${MEDIA_ID}/pu/vid/avc1/480x852/b.mp4?tag=12` }
];
const video = {
  id_str: MEDIA_ID,
  media_key: `7_${MEDIA_ID}`,
  media_url_https: `https://pbs.twimg.com/ext_tw_video_thumb/${MEDIA_ID}/pu/img/thumb.jpg`,
  type: 'video',
  original_info: { width: 720, height: 1280 },
  video_info: { aspect_ratio: [9, 16], duration_millis: 14500, variants }
};
const photo = { id_str: '1', media_url_https: 'https://pbs.twimg.com/media/Gabc.jpg', type: 'photo' };

// How X's own timeline data (GraphQL) looks.
const graphql = {
  data: { home: { home_timeline_urt: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: {
    __typename: 'Tweet',
    rest_id: '1858000000000000999',
    core: { user_results: { result: { core: { screen_name: 'sitcomcrave' }, legacy: {} } } },
    legacy: {
      id_str: '1858000000000000999',
      full_text: 'look',
      entities: { media: [photo, { ...video, video_info: undefined }] },
      extended_entities: { media: [photo, video] }
    }
  } } } } }] }] } } }
};

test('finds the video in X timeline data, with its tweet and account', () => {
  const items = X.collect(graphql);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.tweetId, '1858000000000000999');
  assert.equal(it.user, 'sitcomcrave');
  assert.equal(it.key, MEDIA_ID);
  assert.equal(it.index, 1);
  assert.equal(it.count, 2);
  assert.equal(it.duration, 14.5);
  assert.equal(it.variants.length, 3); // the streaming playlist is left out
});

test('picks the sharpest MP4 and names the file after the account and post', () => {
  const [it] = X.collect(graphql);
  const r = X.result(it, {});
  assert.match(r.url, /720x1280\/c\.mp4/);
  assert.equal(r.width, 720);
  assert.equal(r.height, 1280);
  assert.equal(r.name, 'sitcomcrave_1858000000000000999_2');
});

test('the poster on the page matches the video in the data', () => {
  const items = X.collect(graphql);
  const key = X.mediaKey(`https://pbs.twimg.com/ext_tw_video_thumb/${MEDIA_ID}/pu/img/thumb.jpg?name=small`);
  assert.equal(key, MEDIA_ID);
  assert.equal(X.pick(items, { key }), items[0]);
  assert.equal(X.pick(items, { tweetId: '1858000000000000999' }), items[0]);
  assert.equal(X.pick(items, { tweetId: '42' }), null);
  assert.equal(X.mediaKey('https://pbs.twimg.com/amplify_video_thumb/123456/img/x.jpg'), '123456');
  assert.equal(X.mediaKey('https://pbs.twimg.com/tweet_video_thumb/GaBc_12.jpg'), 'gif:GaBc_12');
  assert.equal(X.mediaKey('https://pbs.twimg.com/media/GaBc.jpg'), '');
});

test('a retweeted or quoted video keeps the original post', () => {
  const quoted = {
    rest_id: '200000',
    core: { user_results: { result: { legacy: { screen_name: 'outer' } } } },
    legacy: { id_str: '200000', full_text: 'quoting' },
    quoted_status_result: { result: {
      rest_id: '100000',
      core: { user_results: { result: { legacy: { screen_name: 'inner' } } } },
      legacy: { id_str: '100000', full_text: 'v', extended_entities: { media: [video] } }
    } }
  };
  const [it] = X.collect(quoted);
  assert.equal(it.tweetId, '100000');
  assert.equal(it.user, 'inner');
  assert.equal(X.result(it, {}).name, 'inner_100000');
});

test('reads X embed data (the background fallback)', () => {
  const embed = {
    __typename: 'Tweet',
    id_str: '300000',
    text: 'hi',
    user: { screen_name: 'someone' },
    mediaDetails: [video]
  };
  const items = X.collect(embed);
  assert.equal(items.length, 1);
  assert.equal(X.result(items[0], {}).name, 'someone_300000');
  assert.match(X.embedUrl('300000'), /^https:\/\/cdn\.syndication\.twimg\.com\/tweet-result\?id=300000&lang=en&token=\w+$/);
});

test('several videos in one post: the one whose length matches', () => {
  const second = { ...video, id_str: '9', media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/9/pu/img/t.jpg', video_info: { duration_millis: 60000, variants } };
  const tweet = { id_str: '400', full_text: '', user: { screen_name: 'a' }, extended_entities: { media: [video, second] } };
  const items = X.collect(tweet);
  assert.equal(items.length, 2);
  assert.equal(X.pick(items, { tweetId: '400', duration: 59.9 }).key, '9');
  assert.equal(X.pick(items, { tweetId: '400', key: MEDIA_ID }).key, MEDIA_ID);
});

test('only X video hosts are trusted', () => {
  const bad = { id_str: '5', full_text: '', extended_entities: { media: [{ id_str: '6', type: 'video', video_info: { variants: [{ bitrate: 1, content_type: 'video/mp4', url: 'https://evil.example/x.mp4' }] } }] } };
  const [it] = X.collect(bad);
  assert.equal(X.result(it, {}), null);
});
