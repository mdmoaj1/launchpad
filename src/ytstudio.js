// YouTube Studio-style analytics for one channel, split into sections that each stay well under
// Cloudflare's free-plan request cap. Every section is stored and refreshed every 6 hours.
import { getAccount, now } from './db.js';
import { googleAccessToken } from './oauth.js';
import { err, json, parseApi } from './util.js';

const DAY = 86400_000;
const REFRESH_MS = 6 * 3600_000;
const RETRY_MS = 15 * 60_000;
const ymd = (ts) => new Date(ts).toISOString().slice(0, 10);
const num = (v) => (Number.isFinite(+v) ? +v : 0);
const ALLOWED_DAYS = [7, 28, 90, 365];

const TRAFFIC = {
  SHORTS: 'Shorts feed', YT_SEARCH: 'YouTube search', SUBSCRIBER: 'Subscriptions', RELATED_VIDEO: 'Suggested videos',
  BROWSE: 'Browse features', EXT_URL: 'External', NO_LINK_OTHER: 'Direct or unknown', PLAYLIST: 'Playlists',
  YT_CHANNEL: 'Channel pages', NOTIFICATION: 'Notifications', YT_OTHER_PAGE: 'Other YouTube features', END_SCREEN: 'End screens',
  ANNOTATION: 'Cards', CAMPAIGN_CARD: 'Campaign cards', HASHTAGS: 'Hashtag pages', SOUND_PAGE: 'Sound pages',
  ADVERTISING: 'YouTube advertising', PRODUCT_PAGE: 'Product pages', SHORTS_CONTENT_LINKS: 'Shorts related links',
  LIVE_REDIRECT: 'Live redirects', YT_PLAYLIST_PAGE: 'Playlist pages', VIDEO_REMIXES: 'Remixes', IMMERSIVE_LIVE: 'Immersive live',
};
const DEVICE = { MOBILE: 'Mobile phone', DESKTOP: 'Computer', TABLET: 'Tablet', TV: 'TV', GAME_CONSOLE: 'Game console', UNKNOWN_PLATFORM: 'Unknown' };
const PLAYBACK = { WATCH: 'YouTube watch page', EMBEDDED: 'Embedded in other sites', CHANNEL: 'Channel page', BROWSE: 'Browse pages', SEARCH: 'Search page', YT_OTHER: 'Other YouTube pages', SHORTS: 'Shorts feed', MOBILE: 'YouTube mobile', EXTERNAL_APP: 'External apps' };
const CONTENT_TYPE = { SHORTS: 'Shorts', VIDEO_ON_DEMAND: 'Videos', LIVE_STREAM: 'Live', STORY: 'Stories', UNSPECIFIED: 'Other' };
const AGE = { 'age13-17': '13–17', 'age18-24': '18–24', 'age25-34': '25–34', 'age35-44': '35–44', 'age45-54': '45–54', 'age55-64': '55–64', 'age65-': '65+' };

// ---------- API helpers ----------
const report = (token, params) =>
  fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${new URLSearchParams({ ids: 'channel==MINE', ...params })}`, { headers: { authorization: `Bearer ${token}` } })
    .then(parseApi)
    .then((rep) => {
      const cols = (rep.columnHeaders || []).map((c) => c.name);
      return (rep.rows || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
    });
const data = (token, path, params) =>
  fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);

const isoDur = (s) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || '') || []; return num(m[1]) * 86400 + num(m[2]) * 3600 + num(m[3]) * 60 + num(m[4]); };

function ranges(days) {
  const end = now() - DAY; // YouTube Analytics has no data for today
  return { start: ymd(end - (days - 1) * DAY), end: ymd(end), prevStart: ymd(end - (2 * days - 1) * DAY), prevEnd: ymd(end - days * DAY) };
}

function explain(e) {
  const m = String(e?.message || e);
  if (/has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(m)) {
    const proj = /project[^\d]{0,12}(\d{6,})/i.exec(m)?.[1];
    return `Turn on "YouTube Analytics API" in Google Cloud${proj ? ` project number ${proj}` : ''} (APIs & Services → Library).`;
  }
  if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(m)) return 'Reconnect YouTube in Accounts so LaunchPad can read analytics.';
  if (/too many subrequests/i.test(m)) return 'Still loading. Try again in a minute.';
  return m.replace(/^\d{3} /, '').slice(0, 200);
}

/** Run named queries; collect results and readable errors without failing the whole section. */
async function settle(jobs) {
  const keys = Object.keys(jobs);
  const res = await Promise.allSettled(keys.map((k) => jobs[k]()));
  const out = { errors: [] };
  res.forEach((r, i) => {
    if (r.status === 'fulfilled') out[keys[i]] = r.value;
    else { out[keys[i]] = null; const msg = explain(r.reason); if (!out.errors.includes(msg)) out.errors.push(msg); }
  });
  return out;
}

const share = (rows, key) => { const t = rows.reduce((s, r) => s + num(r[key]), 0) || 1; return rows.map((r) => ({ ...r, share: num(r[key]) / t })); };

// ---------- sections ----------
const SECTIONS = {
  async overview(token, days) {
    const r = ranges(days);
    const m = 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares';
    const s = await settle({
      daily: () => report(token, { startDate: r.start, endDate: r.end, metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments,shares', dimensions: 'day', sort: 'day' }),
      totals: () => report(token, { startDate: r.start, endDate: r.end, metrics: m }),
      prev: () => report(token, { startDate: r.prevStart, endDate: r.prevEnd, metrics: m }),
      byType: () => report(token, { startDate: r.start, endDate: r.end, metrics: 'views,estimatedMinutesWatched,subscribersGained', dimensions: 'creatorContentType' }),
      top: () => report(token, { startDate: r.start, endDate: r.end, metrics: 'views,estimatedMinutesWatched,averageViewPercentage,subscribersGained', dimensions: 'video', sort: '-views', maxResults: '10' }),
      channel: () => data(token, 'channels', { part: 'statistics,snippet', mine: 'true' }),
    });
    const ch = s.channel?.items?.[0];
    const t = s.totals?.[0] || {}, p = s.prev?.[0] || {};
    const pick = (x) => ({
      views: num(x.views), watchHours: num(x.estimatedMinutesWatched) / 60, avgViewDuration: num(x.averageViewDuration),
      avgViewPct: num(x.averageViewPercentage), subscribers: num(x.subscribersGained) - num(x.subscribersLost),
      subscribersGained: num(x.subscribersGained), subscribersLost: num(x.subscribersLost),
      likes: num(x.likes), comments: num(x.comments), shares: num(x.shares),
    });
    return {
      range: r, errors: s.errors,
      channel: ch ? { title: ch.snippet?.title, thumb: ch.snippet?.thumbnails?.default?.url, subscribers: ch.statistics?.hiddenSubscriberCount ? null : num(ch.statistics?.subscriberCount), views: num(ch.statistics?.viewCount), videos: num(ch.statistics?.videoCount), created: ch.snippet?.publishedAt } : null,
      totals: s.totals ? pick(t) : null, prev: s.prev ? pick(p) : null,
      daily: (s.daily || []).map((d) => ({ date: d.day, views: num(d.views), watchHours: num(d.estimatedMinutesWatched) / 60, subscribers: num(d.subscribersGained) - num(d.subscribersLost), gained: num(d.subscribersGained), lost: num(d.subscribersLost), engagements: num(d.likes) + num(d.comments) + num(d.shares) })),
      byType: (s.byType || []).map((x) => ({ type: CONTENT_TYPE[x.creatorContentType] || x.creatorContentType, views: num(x.views), watchHours: num(x.estimatedMinutesWatched) / 60, subscribers: num(x.subscribersGained) })),
      top: await withVideoInfo(token, (s.top || []).map((x) => ({ id: x.video, views: num(x.views), watchHours: num(x.estimatedMinutesWatched) / 60, avgViewPct: num(x.averageViewPercentage), subscribers: num(x.subscribersGained) }))),
    };
  },

  async content(token, days) {
    const r = ranges(days);
    // All uploads (up to 200 newest) with lifetime stats, merged with period analytics
    const ch = await data(token, 'channels', { part: 'contentDetails', mine: 'true' });
    const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    const ids = [];
    let page = '';
    for (let i = 0; i < 4 && uploads; i++) {
      const pl = await data(token, 'playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: '50', ...(page ? { pageToken: page } : {}) });
      ids.push(...(pl.items || []).map((x) => x.contentDetails.videoId));
      page = pl.nextPageToken;
      if (!page) break;
    }
    const info = await videoInfo(token, ids);
    const s = await settle({
      period: () => report(token, { startDate: r.start, endDate: r.end, metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained', dimensions: 'video', sort: '-views', maxResults: '200' }),
    });
    const per = Object.fromEntries((s.period || []).map((x) => [x.video, x]));
    const videos = ids.map((id) => {
      const v = info[id] || {}, a = per[id] || {};
      return {
        ...v, id,
        period: { views: num(a.views), watchHours: num(a.estimatedMinutesWatched) / 60, avgViewDuration: num(a.averageViewDuration), avgViewPct: a.averageViewPercentage != null ? num(a.averageViewPercentage) : null, likes: num(a.likes), comments: num(a.comments), shares: num(a.shares), subscribers: num(a.subscribersGained) },
      };
    });
    return { range: r, errors: s.errors, videos, totalUploads: ids.length };
  },

  async audience(token, days) {
    const r = ranges(days);
    const base = { startDate: r.start, endDate: r.end };
    const s = await settle({
      ageGender: () => report(token, { ...base, metrics: 'viewerPercentage', dimensions: 'ageGroup,gender' }),
      countries: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained', dimensions: 'country', sort: '-views', maxResults: '250' }),
      usStates: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched', dimensions: 'province', filters: 'country==US', sort: '-views', maxResults: '60' }),
      devices: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched', dimensions: 'deviceType', sort: '-views' }),
      os: () => report(token, { ...base, metrics: 'views', dimensions: 'operatingSystem', sort: '-views', maxResults: '10' }),
      subscribed: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched,averageViewDuration', dimensions: 'subscribedStatus' }),
      playback: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched', dimensions: 'insightPlaybackLocationType', sort: '-views' }),
    });
    const ages = {};
    for (const x of s.ageGender || []) {
      const a = AGE[x.ageGroup] || x.ageGroup;
      ages[a] ||= { age: a, female: 0, male: 0, other: 0 };
      const g = x.gender === 'female' ? 'female' : x.gender === 'male' ? 'male' : 'other';
      ages[a][g] += num(x.viewerPercentage);
    }
    const genders = { female: 0, male: 0, other: 0 };
    for (const a of Object.values(ages)) { genders.female += a.female; genders.male += a.male; genders.other += a.other; }
    return {
      range: r, errors: s.errors,
      ages: Object.values(ages).sort((a, b) => a.age.localeCompare(b.age)), genders,
      countries: share((s.countries || []).map((c) => ({ code: c.country, views: num(c.views), watchHours: num(c.estimatedMinutesWatched) / 60, avgViewDuration: num(c.averageViewDuration), subscribers: num(c.subscribersGained) })), 'views'),
      usStates: share((s.usStates || []).map((c) => ({ code: String(c.province).replace('US-', ''), views: num(c.views), watchHours: num(c.estimatedMinutesWatched) / 60 })), 'views'),
      devices: share((s.devices || []).map((d) => ({ name: DEVICE[d.deviceType] || d.deviceType, views: num(d.views), watchHours: num(d.estimatedMinutesWatched) / 60 })), 'views'),
      os: share((s.os || []).map((d) => ({ name: d.operatingSystem.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()), views: num(d.views) })), 'views'),
      subscribed: (s.subscribed || []).map((d) => ({ name: d.subscribedStatus === 'SUBSCRIBED' ? 'Subscribed' : 'Not subscribed', views: num(d.views), watchHours: num(d.estimatedMinutesWatched) / 60, avgViewDuration: num(d.averageViewDuration) })),
      playback: share((s.playback || []).map((d) => ({ name: PLAYBACK[d.insightPlaybackLocationType] || d.insightPlaybackLocationType, views: num(d.views) })), 'views'),
    };
  },

  async reach(token, days) {
    const r = ranges(days);
    const base = { startDate: r.start, endDate: r.end };
    const detail = (type, n = 25) => () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched', dimensions: 'insightTrafficSourceDetail', filters: `insightTrafficSourceType==${type}`, sort: '-views', maxResults: String(n) });
    const s = await settle({
      sources: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched,averageViewDuration', dimensions: 'insightTrafficSourceType', sort: '-views' }),
      sourcesDaily: () => report(token, { ...base, metrics: 'views', dimensions: 'day,insightTrafficSourceType', sort: 'day' }),
      search: detail('YT_SEARCH', 25),
      suggested: detail('RELATED_VIDEO', 15),
      external: detail('EXT_URL', 15),
      sharing: () => report(token, { ...base, metrics: 'shares', dimensions: 'sharingService', sort: '-shares', maxResults: '15' }),
      subsByVideo: () => report(token, { ...base, metrics: 'subscribersGained,subscribersLost', dimensions: 'video', sort: '-subscribersGained', maxResults: '10' }),
    });
    const suggestedIds = (s.suggested || []).map((x) => x.insightTrafficSourceDetail);
    const subIds = (s.subsByVideo || []).map((x) => x.video);
    const info = await videoInfo(token, [...new Set([...suggestedIds, ...subIds])].slice(0, 50)).catch(() => ({}));
    const daily = {};
    for (const x of s.sourcesDaily || []) {
      const k = TRAFFIC[x.insightTrafficSourceType] || x.insightTrafficSourceType;
      (daily[k] ||= {})[x.day] = num(x.views);
    }
    return {
      range: r, errors: s.errors,
      sources: share((s.sources || []).map((x) => ({ name: TRAFFIC[x.insightTrafficSourceType] || x.insightTrafficSourceType, views: num(x.views), watchHours: num(x.estimatedMinutesWatched) / 60, avgViewDuration: num(x.averageViewDuration) })), 'views'),
      sourcesDaily: daily,
      search: (s.search || []).map((x) => ({ term: x.insightTrafficSourceDetail, views: num(x.views), watchHours: num(x.estimatedMinutesWatched) / 60 })),
      suggested: (s.suggested || []).map((x) => ({ id: x.insightTrafficSourceDetail, title: info[x.insightTrafficSourceDetail]?.title || x.insightTrafficSourceDetail, thumb: info[x.insightTrafficSourceDetail]?.thumb || null, views: num(x.views) })),
      external: (s.external || []).map((x) => ({ site: x.insightTrafficSourceDetail, views: num(x.views) })),
      sharing: (s.sharing || []).map((x) => ({ name: String(x.sharingService).replace(/_/g, ' ').toLowerCase().replace(/(^|\s)\w/g, (c) => c.toUpperCase()), shares: num(x.shares) })),
      subsByVideo: (s.subsByVideo || []).map((x) => ({ id: x.video, title: info[x.video]?.title || x.video, thumb: info[x.video]?.thumb || null, gained: num(x.subscribersGained), lost: num(x.subscribersLost) })),
    };
  },
};

async function videoInfo(token, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    if (!batch.length) break;
    const v = await data(token, 'videos', { part: 'snippet,contentDetails,statistics,status', id: batch.join(','), maxResults: '50' });
    for (const x of v.items || []) {
      const secs = isoDur(x.contentDetails?.duration);
      out[x.id] = {
        id: x.id, title: x.snippet?.title, published: x.snippet?.publishedAt,
        thumb: x.snippet?.thumbnails?.medium?.url || x.snippet?.thumbnails?.default?.url || null,
        durationSec: secs, format: secs && secs <= 180 ? 'Short' : 'Video', privacy: x.status?.privacyStatus,
        lifetime: { views: num(x.statistics?.viewCount), likes: num(x.statistics?.likeCount), comments: num(x.statistics?.commentCount) },
        url: secs && secs <= 180 ? `https://youtube.com/shorts/${x.id}` : `https://youtu.be/${x.id}`,
      };
    }
  }
  return out;
}
async function withVideoInfo(token, rows) {
  const info = await videoInfo(token, rows.map((r) => r.id)).catch(() => ({}));
  return rows.map((r) => ({ ...(info[r.id] || { title: r.id }), ...r }));
}

/** One video's analytics since it was published (or the last 365 days). */
async function videoDetail(token, id) {
  const info = (await videoInfo(token, [id]))[id];
  if (!info) throw Object.assign(new Error('Video not found on this channel'), { status: 404 });
  const end = ymd(now() - DAY);
  const start = ymd(Math.max(new Date(info.published).getTime(), now() - 365 * DAY));
  const base = { startDate: start, endDate: end, filters: `video==${id}` };
  const s = await settle({
    totals: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained,subscribersLost' }),
    daily: () => report(token, { ...base, metrics: 'views,estimatedMinutesWatched,subscribersGained', dimensions: 'day', sort: 'day' }),
    retention: () => report(token, { ...base, metrics: 'audienceWatchRatio,relativeRetentionPerformance', dimensions: 'elapsedVideoTimeRatio' }),
    sources: () => report(token, { ...base, metrics: 'views', dimensions: 'insightTrafficSourceType', sort: '-views' }),
    countries: () => report(token, { ...base, metrics: 'views', dimensions: 'country', sort: '-views', maxResults: '10' }),
    subscribed: () => report(token, { ...base, metrics: 'views', dimensions: 'subscribedStatus' }),
  });
  const t = s.totals?.[0] || {};
  return {
    video: info, since: start, errors: s.errors,
    totals: { views: num(t.views), watchHours: num(t.estimatedMinutesWatched) / 60, avgViewDuration: num(t.averageViewDuration), avgViewPct: num(t.averageViewPercentage), likes: num(t.likes), comments: num(t.comments), shares: num(t.shares), subscribers: num(t.subscribersGained) - num(t.subscribersLost) },
    daily: (s.daily || []).map((d) => ({ date: d.day, views: num(d.views), watchHours: num(d.estimatedMinutesWatched) / 60, subscribers: num(d.subscribersGained) })),
    retention: (s.retention || []).map((x) => ({ at: num(x.elapsedVideoTimeRatio), watching: num(x.audienceWatchRatio), relative: num(x.relativeRetentionPerformance) })),
    sources: share((s.sources || []).map((x) => ({ name: TRAFFIC[x.insightTrafficSourceType] || x.insightTrafficSourceType, views: num(x.views) })), 'views'),
    countries: share((s.countries || []).map((x) => ({ code: x.country, views: num(x.views) })), 'views'),
    subscribed: (s.subscribed || []).map((d) => ({ name: d.subscribedStatus === 'SUBSCRIBED' ? 'Subscribed' : 'Not subscribed', views: num(d.views) })),
  };
}

// ---------- storage ----------
async function stored(env, key) {
  const row = await env.DB.prepare('SELECT value, expires FROM cache WHERE key = ?').bind(key).first();
  return row ? { value: JSON.parse(row.value), expires: row.expires } : null;
}
async function store(env, key, value) {
  const ok = !value.errors?.length || (value.errors.length && Object.keys(value).length > 3);
  await env.DB.prepare('INSERT INTO cache (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires')
    .bind(key, JSON.stringify(value), now() + (value.errors?.length ? RETRY_MS : REFRESH_MS)).run();
  return ok;
}

/** GET /api/yt/:accountId/:section?days=28[&fresh=1]  and  /api/yt/:accountId/video/:videoId */
export async function ytStudio(request, env, accountId, section, videoId) {
  const acc = await getAccount(env, accountId);
  if (!acc || acc.platform !== 'youtube') return err('YouTube channel not found', 404);
  const q = new URL(request.url).searchParams;
  const days = ALLOWED_DAYS.includes(+q.get('days')) ? +q.get('days') : 28;
  const fresh = q.get('fresh') === '1';
  const key = section === 'video' ? `yts:${acc.id}:video:${videoId}` : `yts:${acc.id}:${section}:${days}`;
  if (section !== 'video' && !SECTIONS[section]) return err('Unknown section', 404);

  const cached = await stored(env, key);
  if (cached && !fresh && cached.expires > now()) return json({ ...cached.value, stored: true });

  try {
    const token = await googleAccessToken(env, acc);
    const value = section === 'video' ? await videoDetail(token, videoId) : await SECTIONS[section](token, days);
    value.generatedAt = now();
    value.days = days;
    await store(env, key, value);
    return json(value);
  } catch (e) {
    if (cached) return json({ ...cached.value, stored: true, refreshError: explain(e) }); // keep showing older data
    return err(explain(e), e.status === 404 ? 404 : 502);
  }
}

/** For the MCP tools: same data as the dashboard sections. */
export async function ytSection(env, accountId, section, days = 28, videoId) {
  const url = `https://x/?days=${days}`;
  const res = await ytStudio(new Request(url), env, accountId, section, videoId);
  return res.json();
}
