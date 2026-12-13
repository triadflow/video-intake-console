const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dayFormat = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit' });
const numberFormat = new Intl.NumberFormat();
const metrics = [
  ['Post views', 'views'], ['Likes', 'likes'], ['Reposts', 'reposts'],
  ['Replies', 'replies'], ['Bookmarks', 'bookmarks'],
];

let widgetRequest;

function loadWidget() {
  if (window.twttr?.widgets) return Promise.resolve(window.twttr);
  if (widgetRequest) return widgetRequest;

  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://platform.x.com/widgets.js';
  widgetRequest = new Promise((resolve, reject) => {
    script.onload = () => {
      if (window.twttr?.widgets) resolve(window.twttr);
      else reject(new Error('X widget is unavailable.'));
    };
    script.onerror = () => reject(new Error('X widget failed to load.'));
    document.head.append(script);
  }).catch((error) => {
    script.remove();
    widgetRequest = undefined;
    throw error;
  });

  return widgetRequest;
}

function dateKey(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(dayFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}

export function createXVideosView(root, { escapeHtml, formatDuration }) {
  const filters = root.querySelector('form');
  const search = root.querySelector('#xVideoSearch');
  const author = root.querySelector('#xVideoAuthor');
  const from = root.querySelector('#xVideoFrom');
  const through = root.querySelector('#xVideoThrough');
  const status = root.querySelector('#xVideoStatus');
  const list = root.querySelector('#xVideoList');
  const detail = root.querySelector('#xVideoDetail');

  let videos;
  let collectionSnapshot;
  let collectionRequest;
  let selectedId;
  let stopPlayer;

  const duration = (video) => formatDuration(Math.round(video.media?.durationSeconds || 0));
  const published = (video) => dateKey(video.publishedAt) ? dateFormat.format(new Date(video.publishedAt)) : '';
  const stat = (label, value) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const image = (video) => video.thumbnail?.localPath
    ? `<img src="${escapeHtml(video.thumbnail.localPath)}" alt="">` : '';

  function card(video) {
    const byline = [video.author?.handle, published(video)].filter(Boolean).join(' · ');
    return `<li><button class="x-video-card" type="button" data-post-id="${escapeHtml(video.postId)}"
      aria-pressed="${video.postId === selectedId}">
      <span class="x-video-thumbnail">${image(video)}
        ${video.media?.durationSeconds ? `<span>${duration(video)}</span>` : ''}
      </span>
      <span><strong>${escapeHtml(video.title)}</strong><small>${escapeHtml(byline)}</small></span>
    </button></li>`;
  }

  function mountPlayer(player, sourceUrl) {
    const embed = player.querySelector('.x-video-embed');
    const poster = player.querySelector('.x-video-poster');
    const message = player.querySelector('.x-video-loading');
    const showUnavailable = () => {
      message.textContent = 'The X player hasn’t loaded. You can open the original post below.';
    };
    const timeout = setTimeout(showUnavailable, 12000);
    let unbind = () => {};

    stopPlayer = () => {
      clearTimeout(timeout);
      unbind();
    };

    loadWidget().then((widget) => {
      if (!player.isConnected) return;

      const onRendered = (event) => {
        if (!embed.contains(event.target)) return;
        clearTimeout(timeout);
        unbind();
        player.classList.add('x-video-ready');
        embed.inert = false;
        poster.hidden = true;
      };
      widget.events.bind('rendered', onRendered);
      unbind = () => widget.events.unbind('rendered', onRendered);

      const quote = document.createElement('blockquote');
      quote.className = 'twitter-tweet';
      quote.dataset.mediaMaxWidth = '960';
      quote.dataset.conversation = 'none';
      quote.dataset.dnt = 'true';
      quote.dataset.theme = 'dark';
      const link = document.createElement('a');
      link.href = sourceUrl;
      link.textContent = 'Open original post';
      quote.append(link);
      embed.append(quote);
      widget.widgets.load(embed);
    }).catch(() => {
      clearTimeout(timeout);
      unbind();
      if (player.isConnected) showUnavailable();
    });
  }

  function selectVideo(video) {
    selectedId = video?.postId;
    if (selectedId && detail.dataset.postId === selectedId) {
      const poster = detail.querySelector('.x-video-poster');
      if (!poster.querySelector('img') && video.thumbnail?.localPath) {
        poster.insertAdjacentHTML('afterbegin', image(video));
      }
      return;
    }

    stopPlayer?.();
    stopPlayer = undefined;
    detail.dataset.postId = selectedId || '';
    detail.hidden = !video;
    if (!video) {
      detail.replaceChildren();
      return;
    }

    const sourceUrl = escapeHtml(video.sourceUrl);
    const authorName = escapeHtml(video.author?.name || video.author?.handle);
    const authorLabel = video.author?.url
      ? `<a href="${escapeHtml(video.author.url)}" target="_blank" rel="noopener noreferrer">${authorName}</a>`
      : authorName;
    const media = video.media;
    const thumbnail = video.thumbnail;
    const facts = [
      media?.width && media.height && stat('Video resolution', `${media.width} × ${media.height}`),
      thumbnail?.width && thumbnail.height && stat('Cached thumbnail', `${thumbnail.width} × ${thumbnail.height}`),
      media?.subtitleStatus === 'placeholder' && stat('Subtitles', `${media.subtitleLanguage.toUpperCase()} · placeholder only`),
    ].filter(Boolean).join('');
    const counts = metrics.filter(([, key]) => Number.isFinite(video.engagement?.[key]))
      .map(([label, key]) => stat(label, numberFormat.format(video.engagement[key]))).join('');
    const captured = video.engagement?.asOf;
    const capturedDate = captured ? dateFormat.format(new Date(captured.length === 10 ? `${captured}T12:00:00` : captured)) : '';

    detail.innerHTML = `
      <div class="x-video-heading">
        <h3 id="xVideoTitle">${escapeHtml(video.title)}</h3>
        <div class="x-video-byline">
          <span>${authorLabel} ${escapeHtml(video.author?.handle)}</span>
          ${published(video) ? `<time datetime="${escapeHtml(video.publishedAt)}">${published(video)}</time>` : ''}
          ${media?.durationSeconds ? `<span>${duration(video)}</span>` : ''}
        </div>
      </div>
      <div class="x-video-player">
        <div class="x-video-poster">${image(video)}
          <span class="x-video-loading" role="status">Loading X player…</span>
        </div>
        <div class="x-video-embed" inert></div>
      </div>
      <div class="x-video-metadata">
        <div class="x-video-links">
          <a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">Open original post</a>
          <span>Post ID ${escapeHtml(video.postId)}</span>
        </div>
        ${video.caption ? `<p class="x-video-caption">${escapeHtml(video.caption)}</p>` : ''}
        ${facts ? `<section><h4>Media details</h4><dl>${facts}</dl></section>` : ''}
        ${counts ? `<section><div class="x-video-links"><h4>Engagement snapshot</h4>
          ${capturedDate ? `<time datetime="${escapeHtml(captured)}">${capturedDate}</time>` : ''}
          </div><dl>${counts}</dl></section>` : ''}
      </div>`;

    mountPlayer(detail.querySelector('.x-video-player'), video.sourceUrl);
  }

  function render() {
    if (!videos || root.hidden) return;
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const invalidDates = from.value && through.value && from.value > through.value;
    const matches = invalidDates ? [] : videos.filter((video) => {
      const day = dateKey(video.publishedAt);
      const text = [video.title, video.caption, video.author?.name, video.author?.handle, video.postId].join(' ').toLowerCase();
      return (!author.value || video.author?.handle === author.value)
        && (!from.value || (day && day >= from.value))
        && (!through.value || (day && day <= through.value))
        && terms.every((term) => text.includes(term));
    });

    status.textContent = matches.length
      ? `${matches.length} of ${videos.length} ${videos.length === 1 ? 'video' : 'videos'}`
      : invalidDates
        ? 'Published through must be on or after Published from.'
        : videos.length ? 'No videos match these filters.' : 'No X videos saved.';
    selectVideo(matches.find((video) => video.postId === selectedId) || matches[0]);
    list.innerHTML = matches.map(card).join('');
  }

  function loadCollection() {
    if (collectionRequest) return;
    if (!videos) status.textContent = 'Loading X videos…';
    collectionRequest = fetch('/api/x-videos').then(async (response) => {
      if (response.status === 404) {
        const seed = await fetch('/x-videos.json');
        if (!seed.ok) throw new Error('X collection request failed.');
        return seed.json();
      }
      if (!response.ok) throw new Error('X collection request failed.');
      return (await response.json()).videos;
    }).then((entries) => {
      const snapshot = JSON.stringify(entries);
      if (snapshot === collectionSnapshot) return;
      videos = entries.sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt));
      collectionSnapshot = snapshot;
      const authors = new Map(videos.filter((video) => video.author?.handle)
        .map((video) => [video.author.handle, video.author.name || video.author.handle]));
      const selectedAuthor = author.value;
      author.replaceChildren(new Option('All authors', ''));
      for (const [handle, name] of [...authors].sort((left, right) => left[1].localeCompare(right[1]))) {
        author.add(new Option(`${name} (${handle})`, handle));
      }
      if (authors.has(selectedAuthor)) author.value = selectedAuthor;
      render();
    }).catch(() => {
      if (!videos) status.textContent = 'Couldn’t load the X collection.';
    }).finally(() => {
      collectionRequest = undefined;
    });
  }

  filters.addEventListener('input', render);
  filters.addEventListener('submit', (event) => event.preventDefault());
  filters.addEventListener('reset', () => requestAnimationFrame(render));

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-post-id]');
    if (!button) return;
    selectVideo(videos.find((video) => video.postId === button.dataset.postId));
    for (const entry of list.querySelectorAll('button')) {
      entry.setAttribute('aria-pressed', String(entry === button));
    }
  });

  return {
    setActive(active) {
      if (root.hidden === !active) {
        if (active) loadCollection();
        return;
      }
      root.hidden = !active;
      if (active) {
        if (videos) render();
        loadCollection();
      } else {
        const previousId = selectedId;
        selectVideo(undefined);
        selectedId = previousId;
      }
    },
  };
}
