import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

const dataDirectory = await mkdtemp(path.join(tmpdir(), 'video-intake-x-smoke-'));
process.env.VIDEO_INTAKE_DATA_DIR = dataDirectory;
const fixtureImage = await readFile(new URL('../assets/x-video-thumbnails/2124973518248985081.webp', import.meta.url));
const sourceFetch = globalThis.fetch;
const listen = http.Server.prototype.listen;
let requestHandler;
let thumbnailRequests = 0;

// Exercise the real HTTP handler without reserving a local port.
http.Server.prototype.listen = function () {
  requestHandler = this.listeners('request')[0];
  return this;
};
globalThis.fetch = async (url) => {
  assert.match(String(url), /^https:\/\/pbs\.twimg\.com\/ext_tw_video_thumb\//);
  thumbnailRequests += 1;
  return new Response(fixtureImage, { headers: { 'content-type': 'image/webp' } });
};

async function request(url, { method = 'GET', body = {}, origin } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { url, method, headers: { 'content-type': 'application/json', ...(origin && { origin }) } });
  const responseChunks = [];
  const res = new Writable({
    write(chunk, encoding, done) {
      responseChunks.push(Buffer.from(chunk));
      done();
    },
  });
  res.writeHead = (status, headers) => Object.assign(res, { status, headers });
  await Promise.all([
    requestHandler(req, res),
    new Promise((resolve, reject) => {
      res.once('finish', resolve);
      res.once('error', reject);
    }),
  ]);
  const bytes = Buffer.concat(responseChunks);
  const json = res.headers['content-type'].includes('json') ? JSON.parse(bytes.toString()) : undefined;
  return { status: res.status, headers: res.headers, json, bytes };
}

const capture = {
  sourceUrl: 'https://twitter.com/Example/status/2124973518248985082?tracking=1',
  postId: '2124973518248985082',
  author: { name: 'Example author' },
  caption: 'A video caption: with a longer explanation.',
  thumbnail: { url: 'https://pbs.twimg.com/ext_tw_video_thumb/123/img/example.jpg', localPath: '/untrusted' },
  media: { durationSeconds: 42, width: 1280, height: 720 },
  engagement: { views: 1500 },
};
const extensionOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

try {
  await import('../server.mjs');
  const rejected = await request('/api/x-videos', { method: 'POST', body: capture, origin: 'https://x.com' });
  assert.equal(rejected.status, 403);
  const mismatched = await request('/api/x-videos', { method: 'POST', body: { ...capture, postId: '42' } });
  assert.equal(mismatched.status, 400);
  const submissions = await Promise.all([
    request('/api/x-videos', { method: 'POST', body: capture, origin: extensionOrigin }),
    request('/api/x-videos', { method: 'POST', body: capture, origin: extensionOrigin }),
  ]);
  assert.deepEqual(submissions.map((result) => result.status).sort(), [200, 201]);
  assert.equal(thumbnailRequests, 1);
  const saved = submissions.find((result) => result.status === 201).json.video;
  assert.equal(saved.sourceUrl, 'https://x.com/Example/status/2124973518248985082');
  assert.equal(saved.title, 'A video caption');
  assert.equal(saved.author.handle, '@Example');
  assert.match(saved.publishedAt, /^2026-11-23T21:09:01/);
  assert.equal(saved.engagement.views, 1500);
  const cached = await request(saved.thumbnail.localPath);
  assert.equal(cached.headers['content-type'], 'image/webp');
  assert.deepEqual(cached.bytes, fixtureImage);

  const missing = { sourceUrl: 'https://x.com/Another/status/2124973518248985083', thumbnail: { url: 'http://127.0.0.1:4177/secret' } };
  const noMetadata = await request('/api/x-videos', { method: 'POST', body: missing, origin: extensionOrigin });
  assert.equal(noMetadata.status, 201);
  assert.equal(noMetadata.json.video.thumbnail, undefined);
  assert.equal(thumbnailRequests, 1);

  await import('../server.mjs?restart');
  const persisted = (await request('/api/x-videos')).json.videos;
  assert.equal(persisted.filter((video) => video.postId === saved.postId).length, 1);
  assert.equal(persisted.find((video) => video.postId === saved.postId).thumbnail.localPath, saved.thumbnail.localPath);
  assert.equal(persisted.filter((video) => video.postId === '2124973518248985083').length, 1);
  assert.equal(persisted.length, 3);
  console.log('X save smoke passed: extension origin, validation, concurrent duplicate saves, cache, optional metadata, restart.');
} finally {
  globalThis.fetch = sourceFetch;
  http.Server.prototype.listen = listen;
  await rm(dataDirectory, { recursive: true, force: true });
}
