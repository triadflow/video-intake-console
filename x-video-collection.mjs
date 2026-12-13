import { existsSync } from 'node:fs';
import path from 'node:path';

const postHosts = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']);
const imageTypes = new Map([['image/webp', 'webp'], ['image/jpeg', 'jpg'], ['image/png', 'png']]);
const maxThumbnailBytes = 2 * 1024 * 1024;
const xEpoch = 1288834974657n;
const metricKeys = ['views', 'likes', 'reposts', 'replies', 'bookmarks'];

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function isoDate(value) {
  const date = Date.parse(text(value, 40));
  return Number.isFinite(date) ? new Date(date).toISOString() : undefined;
}

function thumbnailUrl(value) {
  try {
    const url = new URL(text(value, 1000));
    if (url.origin !== 'https://pbs.twimg.com' || url.username || url.password ||
      !/^\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/\d+\/img\/[\w-]+(?:\.(?:jpg|jpeg|png|webp))?$/.test(url.pathname)) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

export function normalizeXVideo(input) {
  let url;
  try {
    url = new URL(text(input?.sourceUrl, 500));
  } catch {
    throw new Error('A valid X post URL is required.');
  }
  const match = url.pathname.match(/^\/([\w]{1,15}|i\/web)\/status\/(\d{1,20})(?:\/video\/\d+)?\/?$/);
  if (!match || url.protocol !== 'https:' || !postHosts.has(url.hostname) || url.port ||
    url.username || url.password || (input.postId && input.postId !== match[2])) {
    throw new Error('A valid X post URL and matching post ID are required.');
  }
  const [, username, postId] = match;
  if (BigInt(postId) < 1n || BigInt(postId) > 9223372036854775807n || postId.startsWith('0')) {
    throw new Error('The X post ID is invalid.');
  }
  const handle = username === 'i/web' ? text(input.author?.handle, 16) : `@${username}`;
  const validHandle = /^@[\w]{1,15}$/.test(handle) ? handle : undefined;
  const caption = text(input.caption, 12000);
  const publishedAt = isoDate(input.publishedAt) || new Date(Number((BigInt(postId) >> 22n) + xEpoch)).toISOString();
  const authorName = text(input.author?.name, 120);
  const thumbnail = thumbnailUrl(input.thumbnail?.url);
  const media = {};
  for (const [key, maximum] of [['durationSeconds', 86400], ['width', 16384], ['height', 16384]]) {
    const value = input.media?.[key];
    if (Number.isFinite(value) && value > 0 && value <= maximum) media[key] = value;
  }
  const engagement = {};
  for (const key of metricKeys) {
    const value = input.engagement?.[key];
    if (Number.isSafeInteger(value) && value >= 0) engagement[key] = value;
  }
  if (Object.keys(engagement).length) engagement.asOf = new Date().toISOString();
  return {
    postId,
    sourceUrl: `https://x.com/${username}/status/${postId}`,
    title: text(input.title, 140) || text(caption.split(/\n|:\s/)[0], 140) || `X video ${postId}`,
    publishedAt,
    ...(validHandle && { author: { handle: validHandle, url: `https://x.com/${validHandle.slice(1)}`, ...(authorName && { name: authorName }) } }),
    ...(caption && { caption }),
    ...(thumbnail && { thumbnail: { url: thumbnail } }),
    ...(Object.keys(media).length && { media }),
    ...(Object.keys(engagement).length && { engagement }),
  };
}

export function mergeXVideo(previous, incoming, now) {
  if (!previous) return { ...incoming, savedAt: now };
  const result = { ...incoming, ...previous };
  if (previous.title === `X video ${previous.postId}`) result.title = incoming.title;
  for (const key of ['author', 'thumbnail', 'media']) {
    if (incoming[key] && previous[key]) result[key] = { ...incoming[key], ...previous[key] };
  }
  if (incoming.engagement) result.engagement = { ...previous.engagement, ...incoming.engagement };
  return result;
}

export function createXThumbnailCache(dataDir, writeFile, fetchImage = fetch) {
  const pending = new Map();
  const directory = path.join(dataDir, 'x-video-thumbnails');
  const find = (postId) => {
    if (!/^\d{1,20}$/.test(postId)) return undefined;
    for (const [contentType, extension] of imageTypes) {
      const file = path.join(directory, `${postId}.${extension}`);
      if (existsSync(file)) return { file, contentType };
    }
    return undefined;
  };

  async function download(postId, url) {
    const response = await fetchImage(url, { redirect: 'error', signal: AbortSignal.timeout(3500) });
    const contentType = response.headers.get('content-type')?.split(';')[0].trim();
    const extension = imageTypes.get(contentType);
    if (!response.ok || !extension || !response.body ||
      Number(response.headers.get('content-length')) > maxThumbnailBytes) {
      await response.body?.cancel();
      return;
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxThumbnailBytes) return;
      chunks.push(chunk);
    }
    if (size) await writeFile(path.join(directory, `${postId}.${extension}`), Buffer.concat(chunks));
  }

  return {
    find,
    async cache(video) {
      const url = thumbnailUrl(video.thumbnail?.url);
      if (!url || video.thumbnail.localPath || find(video.postId)) return;
      if (!pending.has(video.postId)) {
        const request = download(video.postId, url).catch(() => {}).finally(() => pending.delete(video.postId));
        pending.set(video.postId, request);
      }
      await pending.get(video.postId);
    },
    withLocalPath(video) {
      if (!video.thumbnail || video.thumbnail.localPath || !find(video.postId)) return video;
      return { ...video, thumbnail: { ...video.thumbnail, localPath: `/api/x-videos/${video.postId}/thumbnail` } };
    },
  };
}
