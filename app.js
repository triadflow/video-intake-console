import { createXVideosView } from './x-videos.js';

const builtinViews = [
  { id: 'builtin:today', name: 'Today', query: 'created:today' },
  { id: 'builtin:decision', name: 'Needs decision', query: 'status:decision' },
  { id: 'builtin:all', name: 'All', query: '' },
];

const decisionStates = new Set(['unprocessed', 'transcribed', 'needs_review', 'failed']);

let state = {
  queue: [],
  labels: [],
  filterViews: [],
  jobs: [],
  playlists: [],
  removedVideos: [],
  actions: [],
  warnings: [],
  claudeAvailable: false,
  ytDlpAvailable: false,
  activeAppView: 'queue',
  filterQuery: 'created:today',
  activeViewId: 'builtin:today',
  rewatchSearch: '',
  rewatchSort: 'saved',
  rewatchWatch: 'all',
  rewatchLabelIds: [],
  labelManagerOpen: false,
  currentId: '',
  selectedAction: 'transcribe',
};

let notesSaveTimer = null;
let notesSaveInFlight = Promise.resolve();
let timestampSaveTimer = null;
let timestampSaveInFlight = Promise.resolve();

const els = {
  topStatus: document.querySelector('.top-status span:last-child'),
  queueView: document.getElementById('queueView'),
  rewatchView: document.getElementById('rewatchView'),
  rewatchTabCount: document.getElementById('rewatchTabCount'),
  queueList: document.getElementById('queueList'),
  playlistList: document.getElementById('playlistList'),
  queueCount: document.getElementById('queueCount'),
  filterRow: document.getElementById('filterRow'),
  filterQuery: document.getElementById('filterQuery'),
  saveFilterView: document.getElementById('saveFilterView'),
  deleteFilterView: document.getElementById('deleteFilterView'),
  videoFrame: document.getElementById('videoFrame'),
  currentTitle: document.getElementById('currentTitle'),
  currentUrl: document.getElementById('currentUrl'),
  watchStatePill: document.getElementById('watchStatePill'),
  processingStatePill: document.getElementById('processingStatePill'),
  resumeStatePill: document.getElementById('resumeStatePill'),
  labelCount: document.getElementById('labelCount'),
  currentLabels: document.getElementById('currentLabels'),
  labelSuggestions: document.getElementById('labelSuggestions'),
  labelManager: document.getElementById('labelManager'),
  labelManagerList: document.getElementById('labelManagerList'),
  labelName: document.getElementById('labelName'),
  addLabel: document.getElementById('addLabel'),
  videoDescription: document.getElementById('videoDescription'),
  timestampText: document.getElementById('timestampText'),
  timestampFocus: document.getElementById('timestampFocus'),
  timestampCount: document.getElementById('timestampCount'),
  watchNotes: document.getElementById('watchNotes'),
  processingCount: document.getElementById('processingCount'),
  processingSummary: document.getElementById('processingSummary'),
  processingHistory: document.getElementById('processingHistory'),
  skillOptions: document.getElementById('skillOptions'),
  extraPrompt: document.getElementById('extraPrompt'),
  promptPreview: document.getElementById('promptPreview'),
  jobList: document.getElementById('jobList'),
  jobCount: document.getElementById('jobCount'),
  videoUrl: document.getElementById('videoUrl'),
  mockPlaylist: document.getElementById('mockPlaylist'),
  runSkill: document.getElementById('runSkill'),
  removeItem: document.getElementById('removeItem'),
  toggleRewatch: document.getElementById('toggleRewatch'),
  rewatchSavedCount: document.getElementById('rewatchSavedCount'),
  rewatchSearch: document.getElementById('rewatchSearch'),
  rewatchSort: document.getElementById('rewatchSort'),
  rewatchClearLabels: document.getElementById('rewatchClearLabels'),
  rewatchTagList: document.getElementById('rewatchTagList'),
  rewatchVisibleCount: document.getElementById('rewatchVisibleCount'),
  rewatchDurationTotal: document.getElementById('rewatchDurationTotal'),
  rewatchActiveLabelCount: document.getElementById('rewatchActiveLabelCount'),
  rewatchActiveTags: document.getElementById('rewatchActiveTags'),
  rewatchClearSearch: document.getElementById('rewatchClearSearch'),
  rewatchAddCurrent: document.getElementById('rewatchAddCurrent'),
  rewatchGridCount: document.getElementById('rewatchGridCount'),
  rewatchGrid: document.getElementById('rewatchGrid'),
  rewatchEmpty: document.getElementById('rewatchEmpty'),
};

const playbackSaveMs = 5000;
const nearEndSeconds = 10;
const nearEndRatio = 0.95;

let youtubeApiReady = false;
let youtubeApiLoading = false;
let youtubePlayer = null;
let youtubePlayerState = null;
let renderedVideoKey = '';
let playbackTimer = null;
let playbackSaveInFlight = Promise.resolve();
const descriptionFetches = new Map();
const captionDisableDelays = [0, 250, 750, 1500, 3000, 5000];
let captionDisableTimers = [];
let clientMutationVersion = 0;
let clientMutationsInFlight = 0;

async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (mutating) {
    clientMutationVersion += 1;
    clientMutationsInFlight += 1;
  }
  try {
    let res;
    try {
      res = await fetch(path, {
        ...options,
        headers: {
          'content-type': 'application/json',
          ...(options.headers || {}),
        },
      });
    } catch (err) {
      throw new Error(`Local server is not reachable at ${window.location.origin}. Restart the Video Intake Console server and try again.`);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed: ${res.status}`);
    return body;
  } finally {
    if (mutating) clientMutationsInFlight = Math.max(0, clientMutationsInFlight - 1);
  }
}

function currentItem() {
  const selected = state.queue.find((item) => item.id === state.currentId);
  return selected || filteredQueue()[0] || null;
}

function selectedAction() {
  return state.actions.find((action) => action.id === state.selectedAction) || state.actions[0] || null;
}

function filteredQueue() {
  return normalQueueItems().filter((item) => matchesFilterQuery(item, state.filterQuery));
}

function normalQueueItems() {
  return state.queue.filter((item) => !item.rewatchLater);
}

function rewatchItems() {
  return state.queue.filter((item) => item.rewatchLater);
}

function matchesRewatchSearch(item) {
  const query = String(state.rewatchSearch || '').trim().toLowerCase();
  if (!query) return true;
  const text = [
    item.title,
    item.channel,
    item.source,
    item.notes,
    labelsForItem(item).map((label) => label.name).join(' '),
  ].filter(Boolean).join(' ').toLowerCase();
  return text.includes(query);
}

function rewatchItemDone(item) {
  return item?.watchState === 'watched' || Boolean(item?.playbackPosition?.completed);
}

function matchesRewatchWatchState(item) {
  if (state.rewatchWatch === 'done') return rewatchItemDone(item);
  if (state.rewatchWatch === 'open') return !rewatchItemDone(item);
  return true;
}

function matchesRewatchLabels(item) {
  const selected = new Set(state.rewatchLabelIds || []);
  if (!selected.size) return true;
  const itemLabels = new Set(item.labelIds || []);
  return [...selected].every((labelId) => itemLabels.has(labelId));
}

function filteredRewatchItems() {
  const visible = rewatchItems().filter((item) => (
    matchesRewatchSearch(item)
    && matchesRewatchWatchState(item)
    && matchesRewatchLabels(item)
  ));
  return sortRewatchItems(visible);
}

function sortRewatchItems(items) {
  const mode = state.rewatchSort || 'saved';
  return [...items].sort((a, b) => {
    if (mode === 'progress') return playbackProgressPercent(b) - playbackProgressPercent(a);
    if (mode === 'duration') return (Number(b.duration) || 0) - (Number(a.duration) || 0);
    if (mode === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
    return Date.parse(b.rewatchSavedAt || b.updatedAt || b.createdAt || '') - Date.parse(a.rewatchSavedAt || a.updatedAt || a.createdAt || '');
  });
}

function isAddedToday(item) {
  const createdAt = Date.parse(item?.createdAt || '');
  if (!Number.isFinite(createdAt)) return false;
  const created = new Date(createdAt);
  const today = new Date();
  return created.getFullYear() === today.getFullYear()
    && created.getMonth() === today.getMonth()
    && created.getDate() === today.getDate();
}

function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function allViews() {
  return [...builtinViews, ...state.filterViews.map((view) => ({ ...view, id: `custom:${view.id}` }))];
}

function normalizeQuery(query) {
  return String(query || '').trim().replace(/\s+/g, ' ');
}

let persistFilterTimer = null;
function persistActiveFilter(query) {
  clearTimeout(persistFilterTimer);
  persistFilterTimer = setTimeout(() => {
    api('/api/active-filter', { method: 'PUT', body: JSON.stringify({ query: String(query || '') }) }).catch(() => {});
  }, 350);
}

function tokenizeFilterQuery(query) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(query))) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function matchText(value, needle) {
  return String(value || '').toLowerCase().includes(String(needle || '').toLowerCase());
}

function itemSearchText(item) {
  return [
    item.title,
    item.channel,
    item.source,
    item.watchState,
    item.processingState,
    labelsForItem(item).map((label) => label.name).join(' '),
  ].filter(Boolean).join(' ');
}

function matchesStatus(item, value) {
  const normalized = String(value || '').toLowerCase().replaceAll('-', '_');
  if (normalized === 'decision') return decisionStates.has(item.processingState);
  return item.processingState === normalized;
}

function matchesCreated(item, value) {
  const normalized = String(value || '').toLowerCase();
  if (normalized === 'today') return isAddedToday(item);
  return localDateKey(item.createdAt) === normalized;
}

function matchesCreatedComparison(item, operator, value) {
  const itemDate = localDateKey(item.createdAt);
  const target = /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim())
    ? String(value).trim()
    : localDateKey(value);
  if (!itemDate || !target) return false;
  if (operator === '>=') return itemDate >= target;
  if (operator === '<=') return itemDate <= target;
  if (operator === '>') return itemDate > target;
  if (operator === '<') return itemDate < target;
  return itemDate === target;
}

function matchesFieldTerm(item, field, value) {
  const labels = labelsForItem(item).map((label) => label.name);
  if (field === 'label' || field === 'labels') return labels.some((label) => matchText(label, value));
  if (field === 'status' || field === 'processing') return matchesStatus(item, value);
  if (field === 'watch') return matchText(item.watchState, value);
  if (field === 'created' || field === 'added') return matchesCreated(item, value);
  if (field === 'title') return matchText(item.title, value);
  if (field === 'channel') return matchText(item.channel, value);
  if (field === 'source') return matchText(item.source, value);
  return matchText(itemSearchText(item), `${field}:${value}`);
}

function matchesFilterTerm(item, token) {
  const comparison = token.match(/^(created|added)(>=|<=|>|<)(.+)$/i);
  if (comparison) return matchesCreatedComparison(item, comparison[2], comparison[3]);
  const fieldMatch = token.match(/^([a-z][a-z0-9_-]*):(.+)$/i);
  if (fieldMatch) return matchesFieldTerm(item, fieldMatch[1].toLowerCase(), fieldMatch[2]);
  return matchText(itemSearchText(item), token);
}

function matchesFilterQuery(item, query) {
  const tokens = tokenizeFilterQuery(normalizeQuery(query));
  if (!tokens.length) return true;
  const groups = [[]];
  let negateNext = false;
  for (const token of tokens) {
    if (/^or$/i.test(token)) {
      groups.push([]);
      negateNext = false;
      continue;
    }
    if (/^(and)$/i.test(token)) continue;
    if (/^not$/i.test(token)) {
      negateNext = true;
      continue;
    }
    const negated = negateNext || token.startsWith('-');
    const value = token.startsWith('-') ? token.slice(1) : token;
    if (value) groups.at(-1).push({ value, negated });
    negateNext = false;
  }
  return groups.some((group) => group.length && group.every((term) => {
    const matched = matchesFilterTerm(item, term.value);
    return term.negated ? !matched : matched;
  }));
}

function syncActiveViewToQuery() {
  const query = normalizeQuery(state.filterQuery);
  const matched = allViews().find((view) => normalizeQuery(view.query) === query);
  state.activeViewId = matched?.id || '';
}

function selectFirstVisibleIfNeeded({ preserveRewatchCurrent = false } = {}) {
  const visible = filteredQueue();
  const selected = state.queue.find((item) => item.id === state.currentId);
  if (preserveRewatchCurrent && selected?.rewatchLater) return;
  if (!visible.some((item) => item.id === state.currentId)) {
    state.currentId = visible[0]?.id || '';
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function pillClassForProcessing(value) {
  if (value === 'integrated' || value === 'transcribed') return 'green';
  if (value === 'queued' || value === 'transcribing' || value === 'running_skill') return 'amber';
  if (value === 'needs_review') return 'violet';
  if (value === 'failed') return 'red';
  return '';
}

function formatState(value) {
  return String(value || '').replaceAll('_', ' ');
}

function formatTimestamp(value) {
  return value ? new Date(value).toISOString() : '';
}

function safeLabelColor(color) {
  const value = String(color || '').trim();
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : '#66717f';
}

function labelPillStyle(label) {
  const color = safeLabelColor(label.color);
  return `style="color:${color};border-color:${color}66;background:${color}14"`;
}

function labelById(labelId) {
  return state.labels.find((label) => label.id === labelId) || null;
}

function labelByName(name) {
  const key = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return state.labels.find((label) => String(label.name || '').trim().replace(/\s+/g, ' ').toLowerCase() === key) || null;
}

function colorForLabelName(name) {
  const palette = ['#1d6fd8', '#178558', '#a86405', '#6c4ed9', '#c43d32', '#0f766e', '#7c3aed'];
  const score = [...String(name || '')].reduce((total, char) => total + char.charCodeAt(0), 0);
  return palette[score % palette.length];
}

function labelsForItem(item) {
  return (item?.labelIds || []).map(labelById).filter(Boolean);
}

function labelsText(item) {
  const labels = labelsForItem(item).map((label) => label.name);
  return labels.length ? labels.join(', ') : 'none';
}

function renderLabelPills(item, { max = 3 } = {}) {
  const labels = labelsForItem(item);
  if (!labels.length) return '';
  const shown = labels.slice(0, max).map((label) => (
    `<span class="label-pill" ${labelPillStyle(label)}>${escapeHtml(label.name)}</span>`
  ));
  if (labels.length > max) shown.push(`<span class="pill">+${labels.length - max}</span>`);
  return shown.join('');
}

function compactTagText(value, maxLength = 24) {
  const text = String(value || '').trim().replace(/\s+/g, ' ');
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 3)).trim()}...`;
}

function derivedRewatchTags(item) {
  const tags = [];
  const source = compactTagText(queueSourceLabel(item));
  if (source) tags.push({ name: source, color: '#51a7f9' });
  if (item?.duration) tags.push({ name: formatDurationCompact(item.duration), color: '#a78bfa' });
  tags.push({
    name: rewatchItemDone(item) ? 'watched' : formatState(item?.watchState || 'open'),
    color: rewatchItemDone(item) ? '#2fbf80' : '#f1a940',
  });
  if (item?.processingState) tags.push({ name: formatState(item.processingState), color: '#66717f' });
  tags.push({ name: 'rewatch', color: '#e33d3d' });
  return tags;
}

function renderRewatchCardTags(item) {
  const labels = labelsForItem(item).map((label) => ({
    name: label.name,
    color: safeLabelColor(label.color),
    title: label.name,
  }));
  const shown = labels.slice(0, labels.length > 4 ? 3 : 4);
  const seen = new Set(shown.map((tag) => String(tag.name || '').toLowerCase()));
  for (const tag of derivedRewatchTags(item)) {
    const key = String(tag.name || '').toLowerCase();
    if (!key || seen.has(key) || shown.length >= 3) continue;
    shown.push(tag);
    seen.add(key);
  }
  if (labels.length > 4 && shown.length < 4) {
    shown.push({ name: `+${labels.length - 3}`, color: '#66717f', title: `${labels.length - 3} more labels` });
  }
  return shown.slice(0, 4).map((tag) => {
    const color = safeLabelColor(tag.color);
    return `<span class="label-pill" title="${escapeHtml(tag.title || tag.name)}" style="color:${color};border-color:${color}66;background:${color}14">${escapeHtml(compactTagText(tag.name))}</span>`;
  }).join('');
}

function playbackKey(item) {
  if (!item) return '';
  if (item.videoId) return `youtube:${item.videoId}`;
  return item.canonicalUrl || item.inputUrl || item.id || '';
}

function shouldRestartFromBeginning(seconds, duration) {
  if (!duration || duration < 1) return false;
  return duration - seconds <= nearEndSeconds || seconds / duration >= nearEndRatio;
}

function playbackPosition(item) {
  return item?.playbackPosition || null;
}

function resumeSecondsFor(item) {
  const position = playbackPosition(item);
  if (!position || position.completed) return 0;
  const seconds = Number(position.seconds) || 0;
  const duration = Number(position.duration || item.duration) || 0;
  if (shouldRestartFromBeginning(seconds, duration)) return 0;
  return Math.max(0, Math.floor(seconds));
}

function playbackProgressPercent(item) {
  const position = playbackPosition(item);
  const duration = Number(position?.duration || item?.duration) || 0;
  if (position?.completed) return 100;
  if (!duration) return 0;
  const seconds = Math.max(0, Number(position?.seconds) || 0);
  return Math.max(0, Math.min(100, (seconds / duration) * 100));
}

function thumbnailCandidatesForItem(item) {
  const candidates = [];
  if (item?.thumbnail) candidates.push(item.thumbnail);
  if (item?.videoId) {
    const id = encodeURIComponent(item.videoId);
    candidates.push(
      `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
      `https://i.ytimg.com/vi/${id}/hq720.jpg`,
      `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
      `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    );
  }
  return [...new Set(candidates.filter(Boolean))];
}

function thumbnailCandidateAttr(candidates) {
  return escapeHtml(JSON.stringify(candidates));
}

function handleThumbnailError(img) {
  let candidates = [];
  try {
    candidates = JSON.parse(img.dataset.thumbCandidates || '[]');
  } catch {
    candidates = [];
  }
  const nextIndex = Number(img.dataset.thumbIndex || 0) + 1;
  if (nextIndex < candidates.length) {
    img.dataset.thumbIndex = String(nextIndex);
    img.src = candidates[nextIndex];
    return;
  }
  img.style.display = 'none';
  img.closest('.thumb, .rewatch-thumb')?.classList.add('thumb-missing');
}

window.handleThumbnailError = handleThumbnailError;

function playbackPayload(item, seconds, duration, completed = false) {
  const safeDuration = Number.isFinite(duration) && duration > 0
    ? duration
    : Number(item?.duration || item?.playbackPosition?.duration) || 0;
  const safeSeconds = Math.max(0, Number(seconds) || 0);
  const isComplete = completed || shouldRestartFromBeginning(safeSeconds, safeDuration);
  return {
    seconds: isComplete ? 0 : Math.floor(safeSeconds),
    duration: safeDuration ? Math.floor(safeDuration) : 0,
    completed: isComplete,
    updatedAt: new Date().toISOString(),
  };
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

function safePlayerSeconds() {
  try {
    return youtubePlayer?.getCurrentTime() || 0;
  } catch {
    return 0;
  }
}

function remainingPlaybackSeconds(item) {
  if (!item) return null;
  const duration = Number(safePlayerDuration() || item.duration || item.playbackPosition?.duration) || 0;
  if (!duration) return null;
  const seconds = youtubePlayer ? safePlayerSeconds() : resumeSecondsFor(item);
  return Math.max(0, duration - Math.max(0, Number(seconds) || 0));
}

function formatDurationCompact(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatShortDate(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function parseTimestampValue(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const hms = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    return (Number(hms[1] || 0) * 3600) + (Number(hms[2] || 0) * 60) + Number(hms[3] || 0);
  }
  if (/^\d{1,2}(?::\d{2}){1,2}$/.test(raw)) {
    const parts = raw.split(':').map(Number);
    if (parts.length === 2) return (parts[0] * 60) + parts[1];
    return (parts[0] * 3600) + (parts[1] * 60) + parts[2];
  }
  return null;
}

function normalizeTimestampRanges(ranges) {
  return (Array.isArray(ranges) ? ranges : [])
    .map((range) => ({
      id: range.id || `ts-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      startSeconds: Number(range.startSeconds),
      endSeconds: range.endSeconds === null || range.endSeconds === undefined || range.endSeconds === '' ? null : Number(range.endSeconds),
      label: String(range.label || '').trim(),
      source: String(range.source || 'manual').trim() || 'manual',
    }))
    .filter((range) => Number.isFinite(range.startSeconds) && range.startSeconds >= 0)
    .filter((range) => range.endSeconds === null || (Number.isFinite(range.endSeconds) && range.endSeconds >= range.startSeconds))
    .slice(0, 80);
}

function timestampRangesToText(ranges) {
  return normalizeTimestampRanges(ranges).map((range) => {
    const time = range.endSeconds === null
      ? formatDuration(range.startSeconds)
      : `${formatDuration(range.startSeconds)}-${formatDuration(range.endSeconds)}`;
    return `${time}${range.label ? ` - ${range.label}` : ''}`;
  }).join('\n');
}

function parseTimestampText(value) {
  const ranges = [];
  for (const line of String(value || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\d{1,2}(?::\d{2}){1,2}|\d+h\d*m?\d*s?|\d+m\d*s?|\d+s?|\d+)(?:\s*[-–—]\s*(\d{1,2}(?::\d{2}){1,2}|\d+h\d*m?\d*s?|\d+m\d*s?|\d+s?|\d+))?(?:\s*[-–—:|]\s*(.*))?$/i);
    if (!match) continue;
    const start = parseTimestampValue(match[1]);
    const end = match[2] ? parseTimestampValue(match[2]) : null;
    if (start === null) continue;
    ranges.push({
      startSeconds: start,
      endSeconds: end !== null && end > start ? end : null,
      label: String(match[3] || '').trim(),
      source: 'manual',
    });
  }
  return normalizeTimestampRanges(ranges);
}

function timestampSummary(item) {
  const count = normalizeTimestampRanges(item?.timestampRanges).length;
  return `${count} ${count === 1 ? 'range' : 'ranges'}`;
}

function playbackLabel(item) {
  const position = playbackPosition(item);
  if (!position) return 'resume: start';
  if (position.completed) return 'resume: watched';
  const seconds = resumeSecondsFor(item);
  return seconds > 0 ? `resume: ${formatDuration(seconds)}` : 'resume: start';
}

function queueSourceLabel(item) {
  const channel = String(item?.channel || '').trim();
  const source = String(item?.source || 'Manual').trim();
  if (channel && source && !source.includes(channel)) return `${channel} · ${source}`;
  return channel || source || 'Manual';
}

function shouldFetchDescription(item) {
  if (!item?.id || !item.videoId) return false;
  if (String(item.description || '').trim()) return false;
  if (descriptionFetches.has(item.id)) return false;
  return true;
}

function renderDescription(item, status = '') {
  const description = String(item?.description || '').trim();
  if (description) {
    els.videoDescription.textContent = description;
    els.videoDescription.className = 'description-text';
    return;
  }
  els.videoDescription.textContent = status || 'No description saved.';
  els.videoDescription.className = 'description-text empty-copy';
}

function renderLabels(item) {
  const assigned = new Set(item?.labelIds || []);
  els.labelCount.textContent = `${state.labels.length} ${state.labels.length === 1 ? 'label' : 'labels'}`;
  if (!item) {
    els.currentLabels.innerHTML = '<div class="empty-copy">Select a video to apply labels.</div>';
  } else {
    const currentLabels = labelsForItem(item);
    els.currentLabels.innerHTML = currentLabels.map((label) => `
      <span class="label-pill current-label" ${labelPillStyle(label)}>
        ${escapeHtml(label.name)}
        <button class="label-remove" type="button" data-remove-label="${escapeHtml(label.id)}" title="Remove label" aria-label="Remove ${escapeHtml(label.name)}">
          <i data-lucide="x"></i>
        </button>
      </span>
    `).join('') || '<div class="empty-copy">No labels on this video.</div>';
  }

  const available = state.labels.filter((label) => !assigned.has(label.id));
  els.labelSuggestions.innerHTML = available.map((label) => (
    `<option value="${escapeHtml(label.name)}"></option>`
  )).join('');
  els.labelName.disabled = !item;
  els.addLabel.disabled = !item;
  els.labelManager.open = state.labelManagerOpen;

  els.labelManagerList.innerHTML = state.labels.map((label) => `
    <div class="label-row" data-label-id="${escapeHtml(label.id)}">
      <input class="label-color-input" type="color" value="${escapeHtml(safeLabelColor(label.color))}" aria-label="Label color">
      <input class="label-name-input" type="text" value="${escapeHtml(label.name)}" aria-label="Label name">
      <button class="icon-btn label-save" type="button" title="Save label" aria-label="Save label">
        <i data-lucide="save"></i>
      </button>
      <button class="icon-btn label-delete" type="button" title="Delete label" aria-label="Delete label">
        <i data-lucide="trash-2"></i>
      </button>
    </div>
  `).join('') || '<div class="empty-copy">No labels created yet.</div>';

  document.querySelectorAll('[data-remove-label]').forEach((button) => {
    button.addEventListener('click', () => {
      setCurrentLabel(button.dataset.removeLabel, false).catch((err) => alert(err.message));
    });
  });
  document.querySelectorAll('.label-save').forEach((button) => {
    button.addEventListener('click', () => {
      const row = button.closest('.label-row');
      const name = row.querySelector('.label-name-input').value;
      const color = row.querySelector('.label-color-input').value;
      updateLabel(row.dataset.labelId, { name, color }).catch((err) => alert(err.message));
    });
  });
  document.querySelectorAll('.label-delete').forEach((button) => {
    button.addEventListener('click', () => {
      const row = button.closest('.label-row');
      deleteLabel(row.dataset.labelId).catch((err) => alert(err.message));
    });
  });
}

function relatedJobs(itemId) {
  return state.jobs.filter((job) => job.itemId === itemId);
}

function buildQueueItemContext(item) {
  const jobs = relatedJobs(item.id);
  const artifacts = item.artifacts || [];
  const recentHistory = (item.history || []).slice(0, 5);
  const lines = [
    'Video context:',
    `- title: ${item.title || ''}`,
    `- url: ${item.canonicalUrl || item.inputUrl || ''}`,
    `- videoId: ${item.videoId || ''}`,
    `- channel: ${item.channel || ''}`,
    `- source: ${item.source || ''}`,
    item.playlistId ? `- playlistId: ${item.playlistId}` : '',
    item.description ? `- description: ${item.description}` : '- description: none saved',
    `- watchState: ${item.watchState || ''}`,
    `- processingState: ${item.processingState || ''}`,
    `- reviewOutcome: ${item.reviewOutcome || ''}`,
    `- labels: ${labelsText(item)}`,
    `- rewatchLater: ${item.rewatchLater ? 'yes' : 'no'}`,
    item.rewatchSavedAt ? `- rewatchSavedAt: ${formatTimestamp(item.rewatchSavedAt)}` : '',
    `- playbackPosition: ${playbackLabel(item).replace('resume: ', '')}`,
    `- timestampFocus: ${item.timestampFocus ? 'yes' : 'no'}`,
    item.notes ? `- watchNotes: ${item.notes}` : '- watchNotes: none yet',
    `- queueItemId: ${item.id}`,
    `- createdAt: ${formatTimestamp(item.createdAt)}`,
    `- updatedAt: ${formatTimestamp(item.updatedAt)}`,
    '',
    'Recent jobs:',
    ...(jobs.length ? jobs.slice(0, 5).map((job) => {
      const bits = [
        `- ${job.actionLabel || job.actionId}: ${job.status}`,
        `jobId=${job.id}`,
        job.startedAt ? `started=${formatTimestamp(job.startedAt)}` : '',
        job.finishedAt ? `finished=${formatTimestamp(job.finishedAt)}` : '',
        job.durationMs ? `durationMs=${job.durationMs}` : '',
        job.error ? `error=${job.error}` : '',
        job.claudeSession?.logPath ? `claudeSession=${job.claudeSession.logPath}` : '',
      ].filter(Boolean);
      return bits.join(' | ');
    }) : ['- none']),
    '',
    'Artifacts:',
    ...(artifacts.length ? artifacts.slice(0, 5).map((artifact) => {
      const pathValue = artifact.stdoutPath || artifact.path || artifact.url || artifact.summary || artifact.id;
      return `- ${artifact.type || 'artifact'}: ${pathValue || ''}`;
    }) : ['- none']),
    '',
    'Recent history:',
    ...(recentHistory.length ? recentHistory.map((entry) => `- ${formatTimestamp(entry.time)} ${entry.title || ''}: ${entry.status || ''}${entry.detail ? ` - ${entry.detail}` : ''}`) : ['- none']),
    '',
    'Timestamp context:',
    ...(normalizeTimestampRanges(item.timestampRanges).length ? timestampRangesToText(item.timestampRanges).split('\n').map((line) => `- ${line}`) : ['- none']),
  ];
  return lines.filter((line) => line !== '').join('\n');
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

function renderFilters() {
  syncActiveViewToQuery();
  els.filterRow.innerHTML = allViews().map((view) => {
    const count = normalQueueItems().filter((item) => matchesFilterQuery(item, view.query)).length;
    const active = view.id === state.activeViewId ? ' active' : '';
    return `<button class="filter-chip${active}" data-view-id="${escapeHtml(view.id)}">${escapeHtml(view.name)} <span>${count}</span></button>`;
  }).join('');
  if (document.activeElement !== els.filterQuery) {
    els.filterQuery.value = state.filterQuery;
  }
  els.deleteFilterView.disabled = !state.activeViewId.startsWith('custom:');
  document.querySelectorAll('[data-view-id]').forEach((button) => {
    button.addEventListener('click', () => {
      saveCurrentPlaybackPosition();
      const view = allViews().find((entry) => entry.id === button.dataset.viewId);
      if (!view) return;
      state.activeViewId = view.id;
      state.filterQuery = view.query;
      persistActiveFilter(state.filterQuery);
      selectFirstVisibleIfNeeded();
      render();
    });
  });
}

function renderQueue() {
  const visible = filteredQueue();
  const feedTotal = normalQueueItems().length;
  els.queueCount.textContent = `${visible.length}/${feedTotal} shown`;
  els.queueList.innerHTML = visible.map((item) => {
    const active = item.id === state.currentId ? ' active' : '';
    const thumbCandidates = thumbnailCandidatesForItem(item);
    const thumb = thumbCandidates[0] || '';
    const durationBadge = item.duration ? `<span class="thumb-duration">${escapeHtml(formatDuration(item.duration))}</span>` : '';
    const sourceTag = String(item?.source || 'Manual').trim() || 'Manual';
    const channel = String(item?.channel || '').trim();
    const resume = resumeSecondsFor(item);
    const resumeText = item.playbackPosition
      ? (resume > 0 ? `resume ${formatDuration(resume)}` : (item.playbackPosition.completed ? 'resume watched' : 'resume start'))
      : '';
    const metaParts = [];
    if (channel) metaParts.push(escapeHtml(channel));
    metaParts.push(`<span class="meta-state">${escapeHtml(formatState(item.processingState))}</span>`);
    if (resumeText) metaParts.push(escapeHtml(resumeText));
    const metaLine = metaParts.join('<span class="meta-sep"></span>');
    const labelPills = renderLabelPills(item, { max: 2 });
    const railClass = pillClassForProcessing(item.processingState);
    const progressPct = playbackProgressPercent(item);
    const progressBar = progressPct > 0
      ? `<span class="thumb-progress"><span style="width:${progressPct.toFixed(1)}%"></span></span>`
      : '';
    return `
      <div class="queue-card${active}">
        <div class="queue-item" data-id="${item.id}" role="button" tabindex="0">
          <span class="status-rail ${railClass}"></span>
          <span class="thumb">
            ${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-thumb-index="0" data-thumb-candidates="${thumbnailCandidateAttr(thumbCandidates)}" onerror="window.handleThumbnailError(this)"><i class="thumb-fallback" data-lucide="video"></i>` : '<i class="thumb-fallback" data-lucide="video"></i>'}
            <span class="thumb-scrim"></span>
            <span class="thumb-source">${escapeHtml(sourceTag)}</span>
            ${durationBadge}
            ${progressBar}
            <span class="thumb-actions">
              <button class="icon-btn queue-rewatch${item.rewatchLater ? ' active' : ''}" data-id="${item.id}" type="button" title="${item.rewatchLater ? 'Remove from Rewatch Later' : 'Save to Rewatch Later'}" aria-label="${item.rewatchLater ? 'Remove from Rewatch Later' : 'Save to Rewatch Later'}">
                <i data-lucide="${item.rewatchLater ? 'bookmark-check' : 'bookmark'}"></i>
              </button>
              <button class="icon-btn queue-copy" data-id="${item.id}" type="button" title="Copy video context" aria-label="Copy video context">
                <i data-lucide="copy"></i>
              </button>
              <button class="icon-btn queue-delete" data-id="${item.id}" type="button" title="Remove from queue" aria-label="Remove from queue">
                <i data-lucide="trash-2"></i>
              </button>
            </span>
          </span>
          <span class="item-text">
            <span class="item-title">${escapeHtml(item.title)}</span>
            <span class="item-meta">
              ${metaLine}
              ${labelPills ? `<span class="meta-labels">${labelPills}</span>` : ''}
            </span>
          </span>
        </div>
      </div>`;
  }).join('') || `
    <div class="empty">
      <div class="empty-inner"><i data-lucide="filter"></i><div>No videos match this filter.</div></div>
    </div>`;
  document.querySelectorAll('.queue-item').forEach((button) => {
    button.addEventListener('click', (event) => {
      if (event.target.closest('.thumb-actions')) return;
      saveCurrentPlaybackPosition();
      state.currentId = button.dataset.id;
      render();
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest('.thumb-actions')) return;
      event.preventDefault();
      saveCurrentPlaybackPosition();
      state.currentId = button.dataset.id;
      render();
    });
  });
  document.querySelectorAll('.queue-copy').forEach((button) => {
    button.addEventListener('click', async () => {
      const item = state.queue.find((entry) => entry.id === button.dataset.id);
      if (!item) return;
      await copyText(buildQueueItemContext(item));
    });
  });
  document.querySelectorAll('.queue-rewatch').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const item = state.queue.find((entry) => entry.id === button.dataset.id);
      if (!item) return;
      await setRewatchLater(item.id, !item.rewatchLater);
    });
  });
  document.querySelectorAll('.queue-delete').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const id = button.dataset.id;
      if (!id) return;
      if (id === state.currentId) {
        await saveCurrentPlaybackPosition();
        await flushTimestamps();
      }
      await api(`/api/queue/${id}`, { method: 'DELETE' });
      if (id === state.currentId) {
        const visible = filteredQueue().filter((entry) => entry.id !== id);
        state.currentId = visible[0]?.id || state.queue.find((entry) => entry.id !== id)?.id || '';
      }
      await refresh();
    });
  });
}

let playlistRefreshBusyId = '';
let renderedPlaylistHtml = '';

function renderPlaylists() {
  const html = state.playlists.map((playlist) => {
    const stats = playlist.lastStats || {};
    const checked = playlist.lastCheckedAt ? new Date(playlist.lastCheckedAt).toLocaleString() : 'never';
    const busy = playlist.id === playlistRefreshBusyId;
    return `
      <div class="playlist-item">
        <div class="playlist-top">
          <div>
            <div class="playlist-title">${escapeHtml(playlist.title || playlist.playlistId)}</div>
            <div class="item-meta">Last checked: ${escapeHtml(checked)}</div>
          </div>
          <button class="icon-btn playlist-refresh${busy ? ' spinning' : ''}"${busy ? ' disabled' : ''} title="Refresh playlist" aria-label="Refresh playlist" data-playlist-id="${escapeHtml(playlist.id)}">
            <i data-lucide="refresh-cw"></i>
          </button>
        </div>
        <div class="item-meta">
          <span class="pill green">${Number(stats.added || 0)} new</span>
          <span class="pill">${Number(stats.alreadyQueued || 0)} queued</span>
          <span class="pill amber">${Number(stats.dismissed || 0)} removed</span>
          ${playlist.status === 'failed' ? `<span class="pill red">failed</span>` : ''}
        </div>
      </div>`;
  }).join('');
  // Skip the rewrite when nothing changed so the auto-refresh interval
  // doesn't replace the buttons mid-click.
  if (html === renderedPlaylistHtml) return;
  renderedPlaylistHtml = html;
  els.playlistList.innerHTML = html;
}

function renderCurrent() {
  const item = currentItem();
  if (!item) {
    els.currentTitle.textContent = 'Add a video to begin';
    els.currentUrl.textContent = '';
    els.watchNotes.value = '';
    els.timestampText.value = '';
    els.timestampFocus.checked = false;
    els.timestampCount.textContent = '0 ranges';
    els.toggleRewatch.disabled = true;
    els.toggleRewatch.classList.remove('active');
    els.toggleRewatch.title = 'Save to Rewatch Later';
    els.toggleRewatch.setAttribute('aria-label', 'Save to Rewatch Later');
    els.toggleRewatch.innerHTML = '<i data-lucide="bookmark"></i>';
    renderLabels(null);
    renderDescription(null);
    destroyYouTubePlayer();
    renderedVideoKey = '';
    els.videoFrame.innerHTML = '<div class="empty"><div class="empty-inner"><i data-lucide="video"></i><div>No playable YouTube video selected.</div></div></div>';
    return;
  }
  els.currentTitle.textContent = item.title;
  els.currentUrl.textContent = item.canonicalUrl || item.inputUrl || '';
  els.watchStatePill.textContent = `watch: ${item.watchState}`;
  els.processingStatePill.textContent = `processing: ${formatState(item.processingState)}`;
  els.processingStatePill.className = `pill ${pillClassForProcessing(item.processingState)}`;
  els.resumeStatePill.textContent = playbackLabel(item);
  els.toggleRewatch.disabled = false;
  els.toggleRewatch.classList.toggle('active', Boolean(item.rewatchLater));
  els.toggleRewatch.title = item.rewatchLater ? 'Remove from Rewatch Later' : 'Save to Rewatch Later';
  els.toggleRewatch.setAttribute('aria-label', els.toggleRewatch.title);
  els.toggleRewatch.innerHTML = `<i data-lucide="${item.rewatchLater ? 'bookmark-check' : 'bookmark'}"></i>`;
  renderLabels(item);
  renderDescription(item, shouldFetchDescription(item) ? 'Fetching description...' : '');
  if (document.activeElement !== els.timestampText) {
    els.timestampText.value = timestampRangesToText(item.timestampRanges);
  }
  els.timestampFocus.checked = Boolean(item.timestampFocus);
  els.timestampCount.textContent = timestampSummary(item);
  if (document.activeElement !== els.watchNotes) {
    els.watchNotes.value = item.notes || '';
  }
  if (item.videoId) {
    renderYouTubePlayer(item);
  } else if (!item.videoId && renderedVideoKey) {
    destroyYouTubePlayer();
    renderedVideoKey = '';
    els.videoFrame.innerHTML = '<div class="empty"><div class="empty-inner"><i data-lucide="video"></i><div>No playable YouTube video selected.</div></div></div>';
  }
  renderProcessing(item);
  ensureDescription(item);
}

function ensureDescription(item) {
  if (!shouldFetchDescription(item)) return;
  const request = api(`/api/queue/${item.id}/metadata`, { method: 'POST' })
    .then((result) => {
      const index = state.queue.findIndex((entry) => entry.id === item.id);
      if (index >= 0) state.queue[index] = result.item;
      if (state.currentId === item.id) {
        renderDescription(result.item);
        if (document.activeElement !== els.timestampText) {
          els.timestampText.value = timestampRangesToText(result.item.timestampRanges);
        }
        els.timestampCount.textContent = timestampSummary(result.item);
        renderPreview();
      }
    })
    .catch((err) => {
      console.error('[metadata] description fetch failed', err);
      if (state.currentId === item.id) renderDescription(item, 'No description saved.');
    });
  descriptionFetches.set(item.id, request);
}

function loadYouTubeApi() {
  if (youtubeApiReady || youtubeApiLoading) return;
  youtubeApiLoading = true;
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(script);
}

window.onYouTubeIframeAPIReady = () => {
  youtubeApiReady = true;
  youtubeApiLoading = false;
  const item = currentItem();
  if (item?.videoId) renderYouTubePlayer(item, true);
};

function youtubePlayerMarkup() {
  return `
    <div id="youtubePlayerHost" style="width:100%;height:100%;"></div>
    <div class="playback-time-overlay" id="playbackTimeOverlay" aria-hidden="true">
      <div class="playback-time-inner">
        <div class="playback-time-value" id="playbackTimeValue"></div>
      </div>
    </div>`;
}

function shouldShowPlaybackTimeOverlay(item) {
  if (!item?.videoId) return false;
  if (youtubePlayerState === window.YT?.PlayerState?.PLAYING) return false;
  return remainingPlaybackSeconds(item) !== null;
}

function updatePlaybackTimeOverlay() {
  const overlay = document.getElementById('playbackTimeOverlay');
  const value = document.getElementById('playbackTimeValue');
  const item = currentItem();
  const remaining = remainingPlaybackSeconds(item);
  const visible = overlay && value && shouldShowPlaybackTimeOverlay(item) && remaining !== null;
  els.videoFrame.classList.toggle('show-playback-overlay', Boolean(visible));
  if (visible) value.textContent = formatDuration(remaining);
}

function renderYouTubePlayer(item, force = false) {
  const key = playbackKey(item);
  if (!force && youtubePlayer && renderedVideoKey === key) {
    updatePlaybackTimeOverlay();
    return;
  }
  destroyYouTubePlayer();
  renderedVideoKey = key;
  youtubePlayerState = null;
  els.videoFrame.innerHTML = youtubePlayerMarkup();
  updatePlaybackTimeOverlay();
  if (!youtubeApiReady || !window.YT?.Player) {
    loadYouTubeApi();
    return;
  }
  const start = resumeSecondsFor(item);
  youtubePlayer = new YT.Player('youtubePlayerHost', {
    host: 'https://www.youtube-nocookie.com',
    videoId: item.videoId,
    playerVars: {
      playsinline: 1,
      rel: 0,
      cc_load_policy: 0,
      iv_load_policy: 3,
      start,
    },
    events: {
      onReady: (event) => {
        scheduleYouTubeCaptionsDisabled(event.target);
        if (start > 0) event.target.seekTo(start, true);
        youtubePlayerState = event.target.getPlayerState?.() ?? null;
        updatePlaybackTimeOverlay();
      },
      onStateChange: (event) => {
        scheduleYouTubeCaptionsDisabled(event.target);
        handlePlayerStateChange(event);
      },
      onApiChange: (event) => {
        scheduleYouTubeCaptionsDisabled(event.target);
      },
    },
  });
}

function clearCaptionDisableTimers() {
  for (const timer of captionDisableTimers) window.clearTimeout(timer);
  captionDisableTimers = [];
}

function scheduleYouTubeCaptionsDisabled(player = youtubePlayer) {
  clearCaptionDisableTimers();
  for (const delay of captionDisableDelays) {
    captionDisableTimers.push(window.setTimeout(() => disableYouTubeCaptions(player), delay));
  }
}

function disableYouTubeCaptions(player = youtubePlayer) {
  if (!player) return;
  try {
    if (typeof player.setOption === 'function') {
      player.setOption('captions', 'track', {});
    }
    player.unloadModule('captions');
    player.unloadModule('cc');
  } catch {
    // The captions module may not be initialized for every embed.
  }
}

function destroyYouTubePlayer() {
  stopPlaybackTimer();
  saveCurrentPlaybackPosition();
  clearCaptionDisableTimers();
  youtubePlayerState = null;
  els.videoFrame.classList.remove('show-playback-overlay');
  if (!youtubePlayer) return;
  try {
    youtubePlayer.destroy();
  } catch {
    // Ignore teardown failures from partially initialized embeds.
  }
  youtubePlayer = null;
}

function handlePlayerStateChange(event) {
  const item = currentItem();
  if (!item) return;
  youtubePlayerState = event.data;
  updatePlaybackTimeOverlay();
  if (event.data === YT.PlayerState.PLAYING) {
    if (item.watchState === 'new') {
      item.watchState = 'watching';
      patchCurrent({ watchState: 'watching' }).catch((err) => console.error('[playback] watch-state save failed', err));
    }
    startPlaybackTimer();
    renderQueue();
    renderPreview();
    updatePlaybackTimeOverlay();
    if (window.lucide) lucide.createIcons();
  }
  if (event.data === YT.PlayerState.PAUSED) {
    saveCurrentPlaybackPosition();
    stopPlaybackTimer();
    renderPlaybackState();
  }
  if (event.data === YT.PlayerState.ENDED) {
    item.watchState = 'watched';
    savePlaybackPosition(item, playbackPayload(item, 0, safePlayerDuration(), true));
    stopPlaybackTimer();
    patchCurrent({ watchState: 'watched', playbackPosition: item.playbackPosition }).catch((err) => console.error('[playback] completion save failed', err));
    render();
    updatePlaybackTimeOverlay();
  }
}

function startPlaybackTimer() {
  if (playbackTimer) return;
  playbackTimer = window.setInterval(() => {
    saveCurrentPlaybackPosition();
    renderPlaybackState();
  }, playbackSaveMs);
}

function stopPlaybackTimer() {
  if (!playbackTimer) return;
  window.clearInterval(playbackTimer);
  playbackTimer = null;
}

function safePlayerDuration() {
  try {
    return youtubePlayer?.getDuration() || 0;
  } catch {
    return 0;
  }
}

function savePlaybackPosition(item, position) {
  if (!item || !position) return Promise.resolve();
  item.playbackPosition = position;
  playbackSaveInFlight = playbackSaveInFlight
    .catch(() => {})
    .then(() => api(`/api/queue/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ playbackPosition: position }),
    }).catch((err) => {
      console.error('[playback] save failed', err);
    }));
  return playbackSaveInFlight;
}

function saveCurrentPlaybackPosition() {
  const item = currentItem();
  if (!item || !youtubePlayer || playbackKey(item) !== renderedVideoKey) return Promise.resolve();
  if (item.watchState === 'watched' && item.playbackPosition?.completed) return Promise.resolve();
  try {
    const seconds = youtubePlayer.getCurrentTime();
    const duration = youtubePlayer.getDuration();
    if (Number.isFinite(seconds) && seconds >= 0) {
      return savePlaybackPosition(item, playbackPayload(item, seconds, duration, false));
    }
  } catch {
    // The YouTube player can throw before it has fully initialized.
  }
  return Promise.resolve();
}

function renderPlaybackState() {
  const item = currentItem();
  if (!item) return;
  els.resumeStatePill.textContent = playbackLabel(item);
  updatePlaybackTimeOverlay();
  renderQueue();
  renderPreview();
  if (window.lucide) lucide.createIcons();
}

function renderProcessing(item) {
  const history = item.history || [];
  els.processingCount.textContent = `${history.length} ${history.length === 1 ? 'run' : 'runs'}`;
  const artifacts = (item.artifacts || []).length;
  els.processingSummary.innerHTML = `
    <div>Watch state: <strong>${escapeHtml(item.watchState)}</strong></div>
    <div>Processing state: <strong>${escapeHtml(formatState(item.processingState))}</strong></div>
    <div>Saved playback: <strong>${escapeHtml(playbackLabel(item).replace('resume: ', ''))}</strong></div>
    <div>Review outcome: <strong>${escapeHtml(item.reviewOutcome || 'not set')}</strong></div>
    <div>Artifacts: <strong>${artifacts}</strong></div>`;
  els.processingHistory.innerHTML = history.map((entry) => `
    <div class="timeline-item">
      <div class="timeline-time">${escapeHtml(new Date(entry.time).toLocaleString())}</div>
      <div class="timeline-body">
        <div class="timeline-title">${escapeHtml(entry.title)}</div>
        <div class="timeline-detail">${escapeHtml(entry.detail || '')}</div>
      </div>
    </div>`).join('') || `
    <div class="timeline-item">
      <div class="timeline-time">Now</div>
      <div class="timeline-body">
        <div class="timeline-title">No processing yet</div>
        <div class="timeline-detail">Choose a skill action when this video is worth transcribing, scanning, or integrating.</div>
      </div>
    </div>`;
}

function renderActions() {
  const shortDescriptions = {
    'integrate-source': 'Dossier/source assessment',
    transcribe: 'Transcript only',
    custom: 'Use your prompt',
  };
  els.skillOptions.innerHTML = state.actions.map((action) => `
    <label class="skill-option">
      <input type="radio" name="skill" value="${escapeHtml(action.id)}" ${action.id === state.selectedAction ? 'checked' : ''} ${action.available ? '' : 'disabled'}>
      <span>
        <span class="skill-name">${escapeHtml(action.label)}${action.available ? '' : ' unavailable'}</span>
        <span class="skill-desc">${escapeHtml(shortDescriptions[action.id] || action.description || '')}</span>
      </span>
    </label>`).join('');
  document.querySelectorAll('input[name="skill"]').forEach((input) => {
    input.addEventListener('change', () => {
      state.selectedAction = input.value;
      renderPreview();
    });
  });
}

function buildInvocation() {
  const item = currentItem();
  const action = selectedAction();
  if (!item || !action) return 'No video or action selected.';
  const videoUrl = item.canonicalUrl || item.inputUrl;
  const base = action.template.replaceAll('{{videoUrl}}', videoUrl);
  return [
    `cwd: ${action.cwd}`,
    '',
    "claude -p <<'PROMPT'",
    base,
    '',
    'Video context:',
    `- title: ${item.title}`,
    `- url: ${videoUrl}`,
    `- videoId: ${item.videoId || ''}`,
    `- channel: ${item.channel || ''}`,
    item.description ? `- description: ${item.description}` : '- description: none saved',
    `- watchState: ${item.watchState}`,
    `- processingState: ${item.processingState}`,
    `- labels: ${labelsText(item)}`,
    `- playbackPosition: ${playbackLabel(item).replace('resume: ', '')}`,
    `- timestampFocus: ${item.timestampFocus ? 'yes' : 'no'}`,
    item.notes ? `- watchNotes: ${item.notes}` : '- watchNotes: none yet',
    '',
    'Timestamp context:',
    ...(normalizeTimestampRanges(item.timestampRanges).length ? timestampRangesToText(item.timestampRanges).split('\n').map((line) => `- ${line}`) : ['- none']),
    item.timestampFocus && normalizeTimestampRanges(item.timestampRanges).length
      ? 'Instruction: prioritize analysis around the timestamp context above before scanning the rest of the source.'
      : 'Instruction: use timestamp context when relevant; no timestamp-only focus requested.',
    '',
    'Extra user direction:',
    els.extraPrompt.value.trim() || 'none',
    'PROMPT',
  ].join('\n');
}

function renderPreview() {
  els.promptPreview.textContent = buildInvocation();
}

function renderJobs() {
  els.jobCount.textContent = `${state.jobs.length} ${state.jobs.length === 1 ? 'job' : 'jobs'}`;
  const waitingOrder = [...state.jobs].reverse().filter((job) => job.status === 'waiting' || job.status === 'queued');
  els.jobList.innerHTML = state.jobs.map((job) => `
    <div class="job">
      <div class="job-top">
        <div class="job-title">${escapeHtml(job.actionLabel || job.actionId)}${job.status === 'waiting' || job.status === 'queued' ? ` · #${waitingOrder.findIndex((entry) => entry.id === job.id) + 1} waiting` : ''}</div>
        <span class="pill ${job.status === 'failed' ? 'red' : job.status === 'succeeded' ? 'green' : 'amber'}">${escapeHtml(job.status)}</span>
      </div>
      ${renderClaudeSession(job)}
      <div class="log">${escapeHtml((job.stdout || job.stderr || job.error || 'No output yet.').slice(-1200))}</div>
    </div>`).join('');
}

function renderClaudeSession(job) {
  const session = job.claudeSession;
  if (!session) return '';
  const pathLabel = session.logPath ? session.logPath.split('/').pop() : 'locating session log';
  const tools = session.toolNames?.length ? ` · tools: ${session.toolNames.join(', ')}` : '';
  const counts = session.logPath
    ? `${session.eventCount || 0} events · ${session.toolUseCount || 0} tool calls · ${session.toolResultCount || 0} results · ${session.thinkingBlockCount || 0} thinking blocks`
    : 'waiting for Claude JSONL';
  return `
    <div class="job-meta" title="${escapeHtml(session.logPath || session.projectDir || '')}">
      Claude session: ${escapeHtml(pathLabel)} · ${escapeHtml(counts)}${escapeHtml(tools)}
    </div>`;
}

function renderAppViews() {
  els.queueView.hidden = state.activeAppView !== 'queue';
  els.rewatchView.hidden = state.activeAppView !== 'rewatch';
  xVideosView.setActive(state.activeAppView === 'x-videos');
  document.querySelectorAll('[data-app-view]').forEach((button) => {
    const active = button.dataset.appView === state.activeAppView;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function rewatchTotalDuration(items) {
  const total = items.reduce((sum, item) => sum + (Number(item.duration) || 0), 0);
  return `${formatDurationCompact(total)} queued`;
}

function renderRewatchLabels() {
  const saved = rewatchItems();
  const counts = new Map();
  for (const item of saved) {
    for (const labelId of item.labelIds || []) counts.set(labelId, (counts.get(labelId) || 0) + 1);
  }
  els.rewatchTagList.innerHTML = state.labels.map((label) => {
    const active = state.rewatchLabelIds.includes(label.id) ? ' active' : '';
    const count = counts.get(label.id) || 0;
    return `
      <button class="rewatch-tag${active}" type="button" data-rewatch-label="${escapeHtml(label.id)}">
        <span class="rewatch-tag-dot" style="color:${escapeHtml(safeLabelColor(label.color))}"></span>
        <span class="rewatch-tag-name">${escapeHtml(label.name)}</span>
        <span class="counter">${count}</span>
      </button>`;
  }).join('') || '<div class="empty-copy">Create labels on queue items to filter this shelf.</div>';
  document.querySelectorAll('[data-rewatch-label]').forEach((button) => {
    button.addEventListener('click', () => {
      const labelId = button.dataset.rewatchLabel;
      const selected = new Set(state.rewatchLabelIds);
      if (selected.has(labelId)) selected.delete(labelId);
      else selected.add(labelId);
      state.rewatchLabelIds = [...selected];
      renderRewatch();
    });
  });
}

function renderRewatchActiveLabels() {
  if (!state.rewatchLabelIds.length) {
    els.rewatchActiveTags.innerHTML = '<span class="counter">All saved videos</span>';
    return;
  }
  els.rewatchActiveTags.innerHTML = state.rewatchLabelIds.map((labelId) => {
    const label = labelById(labelId);
    return `
      <span class="label-pill" ${label ? labelPillStyle(label) : ''}>
        ${escapeHtml(label?.name || labelId)}
        <button class="label-remove" type="button" data-remove-rewatch-label="${escapeHtml(labelId)}" title="Remove label filter" aria-label="Remove ${escapeHtml(label?.name || labelId)} filter">
          <i data-lucide="x"></i>
        </button>
      </span>`;
  }).join('');
  document.querySelectorAll('[data-remove-rewatch-label]').forEach((button) => {
    button.addEventListener('click', () => {
      state.rewatchLabelIds = state.rewatchLabelIds.filter((id) => id !== button.dataset.removeRewatchLabel);
      renderRewatch();
    });
  });
}

function renderRewatchGrid() {
  const saved = rewatchItems();
  const visible = filteredRewatchItems();
  els.rewatchSavedCount.textContent = `${saved.length} saved`;
  els.rewatchTabCount.textContent = String(saved.length);
  els.rewatchVisibleCount.textContent = `${visible.length} shown`;
  els.rewatchGridCount.textContent = `${visible.length} cards`;
  els.rewatchDurationTotal.textContent = rewatchTotalDuration(saved);
  els.rewatchActiveLabelCount.textContent = state.rewatchLabelIds.length ? `${state.rewatchLabelIds.length} active` : 'All labels';
  els.rewatchAddCurrent.disabled = !currentItem();
  if (document.activeElement !== els.rewatchSearch) els.rewatchSearch.value = state.rewatchSearch;
  if (els.rewatchSort.value !== state.rewatchSort) els.rewatchSort.value = state.rewatchSort;

  els.rewatchGrid.innerHTML = visible.map((item) => {
    const thumbCandidates = thumbnailCandidatesForItem(item);
    const thumb = thumbCandidates[0] || '';
    const progress = playbackProgressPercent(item);
    const note = String(item.notes || item.description || 'Saved for a second pass. Add watch notes to capture why this video matters.').trim();
    const date = formatShortDate(item.rewatchSavedAt || item.updatedAt || item.createdAt);
    const source = queueSourceLabel(item);
    const tags = renderRewatchCardTags(item);
    return `
      <article class="rewatch-card" data-id="${escapeHtml(item.id)}">
        <div class="rewatch-thumb">
          ${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-thumb-index="0" data-thumb-candidates="${thumbnailCandidateAttr(thumbCandidates)}" onerror="window.handleThumbnailError(this)"><i class="thumb-fallback" data-lucide="video"></i>` : '<i class="thumb-fallback" data-lucide="video"></i>'}
          <span class="rewatch-scrim"></span>
          <div class="rewatch-thumb-actions">
            <button class="icon-btn rewatch-copy" data-id="${escapeHtml(item.id)}" type="button" title="Copy video context" aria-label="Copy video context">
              <i data-lucide="copy"></i>
            </button>
            <button class="icon-btn rewatch-remove" data-id="${escapeHtml(item.id)}" type="button" title="Remove from Rewatch Later" aria-label="Remove from Rewatch Later">
              <i data-lucide="bookmark-minus"></i>
            </button>
          </div>
          <div class="rewatch-thumb-meta">
            <div class="rewatch-title-row">
              <h3 class="rewatch-title">${escapeHtml(item.title)}</h3>
              ${item.duration ? `<span class="rewatch-duration">${escapeHtml(formatDuration(item.duration))}</span>` : ''}
            </div>
            <div class="rewatch-progress" style="--progress:${progress.toFixed(1)}%"><span></span></div>
          </div>
        </div>
        <div class="rewatch-body">
          <div class="rewatch-meta">
            <span>${escapeHtml(source)}</span>
            <span class="meta-sep"></span>
            ${date ? `<span>saved ${escapeHtml(date)}</span><span class="meta-sep"></span>` : ''}
            <span>${escapeHtml(playbackLabel(item).replace('resume: ', ''))}</span>
          </div>
          <div class="rewatch-note">${escapeHtml(note)}</div>
          <div class="rewatch-labels">${tags}</div>
          <div class="rewatch-card-actions">
            <button class="primary-btn rewatch-resume" data-id="${escapeHtml(item.id)}" type="button">
              <i data-lucide="${rewatchItemDone(item) ? 'rotate-ccw' : 'play'}"></i>
              ${rewatchItemDone(item) ? 'Replay' : 'Resume'}
            </button>
            <button class="icon-btn rewatch-skill" data-id="${escapeHtml(item.id)}" type="button" title="Select for skill action" aria-label="Select for skill action">
              <i data-lucide="send"></i>
            </button>
            <button class="icon-btn rewatch-open" data-id="${escapeHtml(item.id)}" type="button" title="Open player" aria-label="Open player">
              <i data-lucide="panel-left-open"></i>
            </button>
          </div>
        </div>
      </article>`;
  }).join('');
  els.rewatchEmpty.classList.toggle('visible', visible.length === 0);

  document.querySelectorAll('.rewatch-copy').forEach((button) => {
    button.addEventListener('click', async () => {
      const item = state.queue.find((entry) => entry.id === button.dataset.id);
      if (!item) return;
      await copyText(buildQueueItemContext(item));
    });
  });
  document.querySelectorAll('.rewatch-remove').forEach((button) => {
    button.addEventListener('click', () => setRewatchLater(button.dataset.id, false).catch((err) => alert(err.message)));
  });
  document.querySelectorAll('.rewatch-resume, .rewatch-skill, .rewatch-open').forEach((button) => {
    button.addEventListener('click', () => selectQueueItemFromRewatch(button.dataset.id));
  });
}

function renderRewatch() {
  renderRewatchLabels();
  renderRewatchActiveLabels();
  renderRewatchGrid();
  document.querySelectorAll('[data-rewatch-watch]').forEach((button) => {
    button.classList.toggle('active', button.dataset.rewatchWatch === state.rewatchWatch);
  });
  if (window.lucide) lucide.createIcons();
}

function renderStatus() {
  const warnings = state.warnings.length ? ` · ${state.warnings.length} warning${state.warnings.length === 1 ? '' : 's'}` : '';
  els.topStatus.textContent = `Claude ${state.claudeAvailable ? 'available' : 'missing'} · yt-dlp ${state.ytDlpAvailable ? 'available' : 'missing'}${warnings}`;
  els.runSkill.disabled = !state.claudeAvailable || !currentItem();
  els.removeItem.disabled = !currentItem();
}

function render() {
  renderAppViews();
  renderStatus();
  renderPlaylists();
  renderFilters();
  renderQueue();
  renderCurrent();
  renderActions();
  renderPreview();
  renderJobs();
  renderRewatch();
  if (window.lucide) lucide.createIcons();
}

let initialFilterApplied = false;

async function refresh() {
  if (clientMutationsInFlight > 0) return;
  const mutationVersionAtStart = clientMutationVersion;
  const [health, queue] = await Promise.all([api('/api/health'), api('/api/queue')]);
  if (clientMutationsInFlight > 0 || mutationVersionAtStart !== clientMutationVersion) return;
  state = {
    ...state,
    ...health,
    queue: (queue.queue || []).map((item) => ({
      ...item,
      rewatchLater: Boolean(item.rewatchLater),
      rewatchSavedAt: item.rewatchLater ? String(item.rewatchSavedAt || item.updatedAt || item.createdAt || '') : '',
    })),
    labels: queue.labels || [],
    filterViews: queue.filterViews || [],
    jobs: queue.jobs,
    playlists: queue.playlistSubscriptions || [],
    removedVideos: queue.removedVideos || [],
  };
  if (!initialFilterApplied && typeof queue.activeFilterQuery === 'string') {
    state.filterQuery = queue.activeFilterQuery;
    if (els.filterQuery) els.filterQuery.value = state.filterQuery;
    initialFilterApplied = true;
  }
  const validLabelIds = new Set(state.labels.map((label) => label.id));
  state.rewatchLabelIds = state.rewatchLabelIds.filter((labelId) => validLabelIds.has(labelId));
  syncActiveViewToQuery();
  selectFirstVisibleIfNeeded({ preserveRewatchCurrent: true });
  if (!state.actions.some((action) => action.id === state.selectedAction)) {
    state.selectedAction = state.actions[0]?.id || '';
  }
  render();
}

async function addVideo() {
  const url = els.videoUrl.value.trim();
  if (!url) return;
  const result = await api('/api/queue/video', {
    method: 'POST',
    body: JSON.stringify({ url, source: 'Manual' }),
  });
  state.currentId = result.item.id;
  els.videoUrl.value = '';
  await refresh();
}

async function importPlaylist() {
  const url = els.videoUrl.value.trim();
  if (!url) {
    alert('Paste a public YouTube playlist URL first.');
    return;
  }
  els.mockPlaylist.disabled = true;
  try {
    const result = await api('/api/queue/playlist', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    state.currentId = result.added[0]?.id || state.currentId;
    await refresh();
    alert(`Imported ${result.stats.added}; already queued ${result.stats.alreadyQueued}; previously removed ${result.stats.dismissed}.`);
  } finally {
    els.mockPlaylist.disabled = false;
  }
}

async function refreshPlaylist(playlistId) {
  const result = await api(`/api/playlists/${encodeURIComponent(playlistId)}/refresh`, { method: 'POST' });
  await refresh();
  return result;
}

function showToast(message, kind = 'info', duration = 4000) {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const toast = document.createElement('div');
  toast.className = `toast ${kind}`;
  toast.textContent = message;
  stack.appendChild(toast);
  window.setTimeout(() => {
    toast.classList.add('out');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  }, duration);
}

function summarizeErrorMessage(err, fallback = 'Request failed') {
  const message = String(err?.message || fallback);
  if (/Failed to resolve 'www\.youtube\.com'|Could not resolve host: www\.youtube\.com/i.test(message)) {
    return 'YouTube is unreachable from this machine right now: DNS cannot resolve www.youtube.com.';
  }
  if (/Local server is not reachable/i.test(message)) return message;
  return message.split('\n')[0].slice(0, 200);
}

async function saveCurrentFilterView() {
  const query = normalizeQuery(state.filterQuery);
  if (!query) {
    alert('Set a filter query before saving a view.');
    return;
  }
  const existing = state.activeViewId.startsWith('custom:')
    ? state.filterViews.find((view) => `custom:${view.id}` === state.activeViewId)
    : null;
  const name = window.prompt('View name', existing?.name || '');
  if (!name?.trim()) return;
  if (existing) {
    await api(`/api/filter-views/${encodeURIComponent(existing.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, query }),
    });
  } else {
    const result = await api('/api/filter-views', {
      method: 'POST',
      body: JSON.stringify({ name, query }),
    });
    state.activeViewId = `custom:${result.view.id}`;
  }
  await refresh();
}

async function deleteCurrentFilterView() {
  if (!state.activeViewId.startsWith('custom:')) return;
  const viewId = state.activeViewId.replace(/^custom:/, '');
  const view = state.filterViews.find((entry) => entry.id === viewId);
  if (!view) return;
  const confirmed = window.confirm(`Delete saved view "${view.name}"?`);
  if (!confirmed) return;
  await api(`/api/filter-views/${encodeURIComponent(view.id)}`, { method: 'DELETE' });
  state.activeViewId = 'builtin:today';
  state.filterQuery = 'created:today';
  persistActiveFilter(state.filterQuery);
  await refresh();
}

async function patchCurrent(patch) {
  const item = currentItem();
  if (!item) return;
  await api(`/api/queue/${item.id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  await refresh();
}

async function setRewatchLater(itemId, enabled) {
  const item = state.queue.find((entry) => entry.id === itemId);
  if (!item) return;
  if (itemId === state.currentId) await saveCurrentPlaybackPosition();
  const patch = {
    rewatchLater: Boolean(enabled),
    rewatchSavedAt: enabled ? (item.rewatchSavedAt || new Date().toISOString()) : '',
  };
  const result = await api(`/api/queue/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  const index = state.queue.findIndex((entry) => entry.id === itemId);
  if (index >= 0 && result.item) state.queue[index] = result.item;
  render();
}

function selectQueueItemFromRewatch(itemId) {
  if (!itemId) return;
  saveCurrentPlaybackPosition();
  state.currentId = itemId;
  state.activeAppView = 'queue';
  render();
}

async function createLabel() {
  const name = els.labelName.value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  const existing = labelByName(name);
  if (existing) {
    els.labelName.value = '';
    await setCurrentLabel(existing.id, true);
    return;
  }
  const result = await api('/api/labels', {
    method: 'POST',
    body: JSON.stringify({ name, color: colorForLabelName(name) }),
  });
  els.labelName.value = '';
  const item = currentItem();
  if (item && result.label?.id) {
    const next = new Set(item.labelIds || []);
    next.add(result.label.id);
    await api(`/api/queue/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ labelIds: [...next] }),
    });
  }
  await refresh();
}

async function updateLabel(labelId, patch) {
  await api(`/api/labels/${encodeURIComponent(labelId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  await refresh();
}

async function deleteLabel(labelId) {
  const label = labelById(labelId);
  if (!label) return;
  const confirmed = window.confirm(`Delete label "${label.name}"?\n\nIt will be removed from every video.`);
  if (!confirmed) return;
  await api(`/api/labels/${encodeURIComponent(labelId)}`, { method: 'DELETE' });
  await refresh();
}

async function setCurrentLabel(labelId, enabled) {
  const item = currentItem();
  if (!item) return;
  const next = new Set(item.labelIds || []);
  if (enabled) next.add(labelId);
  else next.delete(labelId);
  item.labelIds = [...next];
  await patchCurrent({ labelIds: item.labelIds });
}

function saveWatchNotes(itemId, notes) {
  notesSaveInFlight = notesSaveInFlight
    .catch(() => {})
    .then(() => api(`/api/queue/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ notes }),
    }).catch((err) => {
      console.error('[notes] autosave failed', err);
    }));
  return notesSaveInFlight;
}

function scheduleWatchNotesSave() {
  const item = currentItem();
  if (!item) return;
  window.clearTimeout(notesSaveTimer);
  notesSaveTimer = window.setTimeout(() => {
    saveWatchNotes(item.id, els.watchNotes.value);
  }, 700);
}

async function flushWatchNotes() {
  const item = currentItem();
  window.clearTimeout(notesSaveTimer);
  notesSaveTimer = null;
  if (!item) return notesSaveInFlight;
  await notesSaveInFlight;
  return saveWatchNotes(item.id, els.watchNotes.value);
}

function saveTimestamps(itemId, timestampRanges, timestampFocus) {
  timestampSaveInFlight = timestampSaveInFlight
    .catch(() => {})
    .then(() => api(`/api/queue/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ timestampRanges, timestampFocus }),
    }).catch((err) => {
      console.error('[timestamps] autosave failed', err);
    }));
  return timestampSaveInFlight;
}

function scheduleTimestampSave() {
  const item = currentItem();
  if (!item) return;
  window.clearTimeout(timestampSaveTimer);
  timestampSaveTimer = window.setTimeout(() => {
    saveTimestamps(item.id, normalizeTimestampRanges(item.timestampRanges), Boolean(item.timestampFocus));
  }, 700);
}

async function flushTimestamps() {
  const item = currentItem();
  window.clearTimeout(timestampSaveTimer);
  timestampSaveTimer = null;
  if (!item) return timestampSaveInFlight;
  await timestampSaveInFlight;
  return saveTimestamps(item.id, normalizeTimestampRanges(item.timestampRanges), Boolean(item.timestampFocus));
}

async function removeCurrent() {
  const item = currentItem();
  if (!item) return;
  await saveCurrentPlaybackPosition();
  await flushTimestamps();
  await api(`/api/queue/${item.id}`, { method: 'DELETE' });
  const visible = filteredQueue().filter((entry) => entry.id !== item.id);
  state.currentId = visible[0]?.id || state.queue.find((entry) => entry.id !== item.id)?.id || '';
  await refresh();
}

async function runSkill() {
  const item = currentItem();
  const action = selectedAction();
  if (!item || !action) return;
  await saveCurrentPlaybackPosition();
  await flushWatchNotes();
  await flushTimestamps();
  await api('/api/jobs', {
    method: 'POST',
    body: JSON.stringify({
      itemId: item.id,
      actionId: action.id,
      extraPrompt: els.extraPrompt.value.trim(),
    }),
  });
  await refresh();
}

const xVideosView = createXVideosView(document.getElementById('xVideosView'), { escapeHtml, formatDuration });

document.querySelectorAll('[data-app-view]').forEach((button) => {
  button.addEventListener('click', () => {
    saveCurrentPlaybackPosition();
    state.activeAppView = button.dataset.appView || 'queue';
    render();
  });
});
document.getElementById('addVideo').addEventListener('click', () => addVideo().catch((err) => alert(err.message)));
els.videoUrl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') addVideo().catch((err) => alert(err.message));
});
els.mockPlaylist.addEventListener('click', () => importPlaylist().catch((err) => alert(err.message)));
els.playlistList.addEventListener('click', async (event) => {
  const button = event.target.closest('.playlist-refresh');
  if (!button || button.disabled || playlistRefreshBusyId) return;
  playlistRefreshBusyId = button.dataset.playlistId;
  renderedPlaylistHtml = '';
  renderPlaylists();
  if (window.lucide) lucide.createIcons();
  try {
    const result = await refreshPlaylist(playlistRefreshBusyId);
    const title = result?.subscription?.title || 'Playlist';
    const stats = result?.subscription?.lastStats || {};
    showToast(
      `${title} refreshed: ${Number(stats.added || 0)} new, ${Number(stats.alreadyQueued || 0)} already queued`,
      'success'
    );
  } catch (err) {
    showToast(`Playlist refresh failed: ${summarizeErrorMessage(err, 'Playlist refresh failed')}`, 'error', 7000);
  } finally {
    playlistRefreshBusyId = '';
    renderedPlaylistHtml = '';
    renderPlaylists();
    if (window.lucide) lucide.createIcons();
  }
});
els.filterQuery.addEventListener('input', () => {
  state.filterQuery = els.filterQuery.value;
  syncActiveViewToQuery();
  selectFirstVisibleIfNeeded();
  render();
  persistActiveFilter(state.filterQuery);
});
els.filterQuery.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 's') {
    event.preventDefault();
    saveCurrentFilterView().catch((err) => alert(err.message));
  }
});
els.saveFilterView.addEventListener('click', () => saveCurrentFilterView().catch((err) => alert(err.message)));
els.deleteFilterView.addEventListener('click', () => deleteCurrentFilterView().catch((err) => alert(err.message)));
els.addLabel.addEventListener('click', () => createLabel().catch((err) => alert(err.message)));
els.labelName.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') createLabel().catch((err) => alert(err.message));
});
els.labelManager.addEventListener('toggle', () => {
  state.labelManagerOpen = els.labelManager.open;
});
els.toggleRewatch.addEventListener('click', () => {
  const item = currentItem();
  if (!item) return;
  setRewatchLater(item.id, !item.rewatchLater).catch((err) => alert(err.message));
});
document.getElementById('markWatched').addEventListener('click', () => {
  const item = currentItem();
  if (!item) return;
  stopPlaybackTimer();
  const playbackPosition = playbackPayload(item, 0, safePlayerDuration(), true);
  item.watchState = 'watched';
  item.playbackPosition = playbackPosition;
  patchCurrent({ watchState: 'watched', playbackPosition });
});
document.getElementById('skipItem').addEventListener('click', () => {
  saveCurrentPlaybackPosition();
  patchCurrent({ watchState: 'skipped' });
});
els.removeItem.addEventListener('click', () => removeCurrent().catch((err) => alert(err.message)));
els.watchNotes.addEventListener('input', () => {
  const item = currentItem();
  if (item) item.notes = els.watchNotes.value;
  renderPreview();
  scheduleWatchNotesSave();
});
els.watchNotes.addEventListener('blur', () => flushWatchNotes());
els.timestampText.addEventListener('input', () => {
  const item = currentItem();
  if (!item) return;
  item.timestampRanges = parseTimestampText(els.timestampText.value);
  els.timestampCount.textContent = timestampSummary(item);
  renderPreview();
  scheduleTimestampSave();
});
els.timestampText.addEventListener('blur', () => flushTimestamps());
els.timestampFocus.addEventListener('change', () => {
  const item = currentItem();
  if (!item) return;
  item.timestampFocus = els.timestampFocus.checked;
  renderPreview();
  scheduleTimestampSave();
});
els.extraPrompt.addEventListener('input', renderPreview);
els.runSkill.addEventListener('click', () => runSkill().catch((err) => alert(err.message)));
document.getElementById('copyPreview').addEventListener('click', () => navigator.clipboard?.writeText(buildInvocation()));
els.rewatchSearch.addEventListener('input', () => {
  state.rewatchSearch = els.rewatchSearch.value;
  renderRewatch();
});
els.rewatchSort.addEventListener('change', () => {
  state.rewatchSort = els.rewatchSort.value;
  renderRewatch();
});
document.querySelectorAll('[data-rewatch-watch]').forEach((button) => {
  button.addEventListener('click', () => {
    state.rewatchWatch = button.dataset.rewatchWatch || 'all';
    renderRewatch();
  });
});
els.rewatchClearLabels.addEventListener('click', () => {
  state.rewatchLabelIds = [];
  renderRewatch();
});
els.rewatchClearSearch.addEventListener('click', () => {
  state.rewatchSearch = '';
  els.rewatchSearch.value = '';
  renderRewatch();
});
els.rewatchAddCurrent.addEventListener('click', () => {
  const item = currentItem();
  if (!item) return;
  setRewatchLater(item.id, true).catch((err) => alert(err.message));
});
window.addEventListener('beforeunload', () => {
  saveCurrentPlaybackPosition();
  flushTimestamps();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveCurrentPlaybackPosition();
    flushTimestamps();
  }
});

await refresh();
setInterval(refresh, 2500);
