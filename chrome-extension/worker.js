const collectionUrls = [
  'http://video-intake-console.server.localhost:7313/api/x-videos',
  'http://127.0.0.1:4177/api/x-videos',
];

async function collectionRequest(options) {
  for (const url of collectionUrls) {
    let response;
    try {
      response = await fetch(url, {
        ...options,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 404) throw new Error('Restart the local console to enable X video saving.');
    if (!response.ok) throw new Error(data.error || 'The local console couldn’t save this video.');
    return data;
  }
  throw new Error('Video Intake Console is unreachable. Start it and click to retry.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!sender.url || !/^https:\/\/(?:x|twitter)\.com\//.test(sender.url)) return;
  if (message?.type === 'x-video-ids') {
    collectionRequest().then(
      ({ videos }) => respond({ postIds: (videos || []).map((video) => video.postId) }),
      () => respond({ postIds: [] }),
    );
    return true;
  }
  if (message?.type !== 'save-x-video') return;
  collectionRequest({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message.video),
  }).then(
    ({ video, alreadySaved }) => {
      if (!video?.postId) respond({ error: 'The local console returned an unexpected response.' });
      else respond({ postId: video.postId, alreadySaved });
    },
    (error) => respond({ error: error.message }),
  );
  return true;
});
