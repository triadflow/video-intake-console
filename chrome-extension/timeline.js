(() => {
  const postSelector = 'article,[role="article"]';
  const origins = new Set(['https://x.com', 'https://twitter.com']);
  const videoSelector = 'video,[data-testid="videoPlayer"],img[src*="_video_thumb/"]';
  const quotedPostSelector = '[data-testid="quoteTweet"],[aria-label="Quoted post"]';
  const attached = new WeakMap();
  const states = new Map();
  const pendingPosts = new Set();
  const icons = {
    idle: '<path d="M6 4h12v16l-6-4-6 4zM12 7v6m-3-3h6"/>',
    pending: '<path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="9"/>',
    saved: '<path d="m5 12 4 4L19 6"/>',
    error: '<path d="M4 12a8 8 0 1 1 2 5m-2-5V6m0 6h6"/>',
  };
  let scheduled = false;

  function own(article, selector) {
    return [...article.querySelectorAll(selector)].filter((element) =>
      element.closest(postSelector) === article && !element.closest(quotedPostSelector));
  }

  function permalink(link) {
    const url = new URL(link.href);
    if (!origins.has(url.origin)) return;
    const match = url.pathname.match(/^\/([\w]{1,15}|i\/web)\/status\/(\d{1,20})\/?$/);
    if (match) return { username: match[1], postId: match[2], sourceUrl: `https://x.com/${match[1]}/status/${match[2]}` };
  }

  function identify(article) {
    const actionId = own(article, 'a[href*="in_reply_to="]')[0]?.href.match(/[?&]in_reply_to=(\d+)/)?.[1];
    const links = own(article, 'a[href*="/status/"]').map((link) => ({ link, post: permalink(link) }))
      .filter(({ post }) => post);
    return links.find(({ post }) => post.postId === actionId)
      || links.find(({ link }) => link.querySelector('time'))
      || links[0];
  }

  function thumbnailFor(media) {
    const src = media?.poster || media?.currentSrc || media?.src;
    if (!src) return;
    try {
      const url = new URL(src);
      if (url.origin === 'https://pbs.twimg.com' && /^\/(ext_tw_video_thumb|amplify_video_thumb)\//.test(url.pathname)) return url.href;
    } catch {
      // Some lazy players temporarily carry an empty or relative image URL.
    }
  }

  function hasNativeVideo(article) {
    return own(article, videoSelector).some((media) => {
      const gif = '[data-testid="gifPlayer"],[aria-label="GIF"]';
      if (media.closest(gif) || media.querySelector(gif) || media.poster?.includes('/tweet_video_thumb/')) return false;
      if (media.matches('img')) return Boolean(thumbnailFor(media));
      if (media.matches('video')) return true;
      const nested = media.querySelector('video');
      return !nested || !nested.poster?.includes('/tweet_video_thumb/');
    });
  }

  function readVideo(article, { link, post }) {
    const profile = own(article, 'a[href]').filter((element) => {
      const url = new URL(element.href);
      return origins.has(url.origin) && url.pathname.replace(/\/$/, '').toLowerCase() === `/${post.username.toLowerCase()}`;
    });
    const authorName = profile.map((element) => element.textContent.trim()).find((name) => name && !name.startsWith('@'));
    const caption = (own(article, '[data-testid="tweetText"]')[0]
      || own(article, '[lang][dir="auto"]')[0])?.textContent.trim();
    const clip = own(article, 'video')[0];
    const thumbnailUrl = thumbnailFor(clip) || own(article, 'img[src*="_video_thumb/"]').map(thumbnailFor).find(Boolean);
    const groups = own(article, '[role="group"][aria-label]');
    const counts = groups.map((group) => group.getAttribute('aria-label')).find((label) => label.includes(' views') || label.includes(' replies')) || '';
    const engagement = {};
    for (const match of counts.matchAll(/(\d[\d,]*)\s+(views?|likes?|reposts?|replies|reply|bookmarks?)\b/gi)) {
      const label = match[2].toLowerCase();
      const key = label === 'reply' ? 'replies' : label.endsWith('s') ? label : `${label}s`;
      engagement[key] = Number(match[1].replace(/,/g, ''));
    }
    return {
      postId: post.postId,
      sourceUrl: post.sourceUrl,
      publishedAt: link.querySelector('time')?.dateTime,
      author: { name: authorName },
      caption,
      thumbnail: { url: thumbnailUrl },
      media: {
        durationSeconds: Number.isFinite(clip?.duration) ? clip.duration : undefined,
        width: clip?.videoWidth,
        height: clip?.videoHeight,
      },
      engagement,
    };
  }

  function paint(control) {
    const button = control.querySelector('button');
    const feedback = control.querySelector('[role="status"]');
    const { state, message } = states.get(button.dataset.videoIntakePost) || { state: 'idle' };
    if (control.dataset.state === state) return;
    control.dataset.state = state;
    button.disabled = state === 'pending' || state === 'saved';
    button.setAttribute('aria-label', {
      idle: 'Save video', pending: 'Saving video', saved: 'Video saved', error: 'Retry saving video',
    }[state]);
    button.title = message || button.getAttribute('aria-label');
    button.querySelector('svg').innerHTML = icons[state];
    feedback.textContent = state === 'error' ? message : state === 'saved' ? 'Video saved' : '';
  }

  function setState(postId, state, message) {
    states.set(postId, { state, message });
    for (const button of document.querySelectorAll(`button[data-video-intake-post="${postId}"]`)) paint(button.parentElement);
  }

  async function save(event, article, postId) {
    if (!event.isTrusted) return;
    event.stopPropagation();
    const match = identify(article);
    if (!match || match.post.postId !== postId) return;
    setState(postId, 'pending');
    try {
      const result = await chrome.runtime.sendMessage({ type: 'save-x-video', video: readVideo(article, match) });
      if (result?.postId !== postId) throw new Error(result?.error || 'Couldn’t save video. Click to retry.');
      setState(postId, 'saved');
    } catch (error) {
      setState(postId, 'error', error.message || 'Couldn’t save video. Click to retry.');
    }
  }

  function update(article) {
    const previous = attached.get(article);
    const match = hasNativeVideo(article) && identify(article);
    if (previous && (!match || previous.postId !== match.post.postId || !article.contains(previous.control))) {
      previous.control.remove();
      attached.delete(article);
    }
    if (!match || attached.has(article)) return;

    const { postId } = match.post;
    const control = document.createElement('span');
    control.className = 'video-intake-save-control';
    control.innerHTML = '<button type="button"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></svg></button><span role="status"></span>';
    const button = control.querySelector('button');
    button.dataset.videoIntakePost = postId;
    button.addEventListener('click', (event) => save(event, article, postId));
    const actions = own(article, '[role="group"]').find((element) =>
      element.querySelector('[data-engagement-action],[data-testid="reply"]'));
    attached.set(article, { postId, control });
    paint(control);
    (actions || article).append(control);
  }

  function collect(node) {
    if (!(node instanceof Element)) return;
    const parent = node.closest(postSelector);
    if (parent) pendingPosts.add(parent);
    for (const article of node.querySelectorAll(postSelector)) pendingPosts.add(article);
  }

  function flush() {
    scheduled = false;
    for (const article of pendingPosts) if (article.isConnected) update(article);
    pendingPosts.clear();
  }

  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const parent = mutation.target.closest?.(postSelector);
      if (parent) pendingPosts.add(parent);
      for (const node of mutation.addedNodes) collect(node);
    }
    if (pendingPosts.size && !scheduled) {
      scheduled = true;
      requestAnimationFrame(flush);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src', 'poster'] });

  collect(document.body);
  flush();
  chrome.runtime.sendMessage({ type: 'x-video-ids' }).then(({ postIds }) => {
    for (const postId of postIds || []) {
      if (/^\d{1,20}$/.test(postId) && !states.has(postId)) setState(postId, 'saved');
    }
  }).catch(() => {});
})();
