// Real analytics from YouTube Analytics API, Facebook Page Insights and Instagram Insights.
// Results are normalised to one shape, cached in D1 for an hour, and follower counts are
// snapshotted daily so LaunchPad builds its own growth history.
import { listAccounts, now } from './db.js';
import { googleAccessToken, graphBase } from './oauth.js';
import { parseApi } from './util.js';

const DAY = 86400_000;
const MILLION = 1_000_000;

// ---------- storage ----------
const tablesReady = new Set(); // per user: each has its own tables
export async function ensureAnalyticsTables(env) {
  if (tablesReady.has(env.TENANT || '')) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS snapshots (
      account_id TEXT NOT NULL, day TEXT NOT NULL, platform TEXT NOT NULL,
      followers INTEGER, total_views INTEGER, media_count INTEGER,
      PRIMARY KEY (account_id, day))`),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)'),
  ]);
  tablesReady.add(env.TENANT || '');
}

export const REFRESH_MS = 6 * 3600_000; // stored analytics are refreshed every 6 hours
const RETRY_MS = 15 * 60_000;            // after a failed fetch, try again in 15 minutes

const BUDGET_ERR = /too many subrequests/i;
const isBudgetFailure = (v) => (v?.errors || []).some((e) => BUDGET_ERR.test(e));

/** Stored report for `key`, or null. Reports that failed only on Cloudflare's request cap don't count. */
async function stored(env, key) {
  const row = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(key).first();
  if (!row) return null;
  const v = JSON.parse(row.value);
  return isBudgetFailure(v) ? null : v;
}

/** Fetch live and store. `expires` marks when the background job should refresh it. */
async function fetchAndStore(env, key, fn) {
  const value = await fn();
  if (isBudgetFailure(value)) {
    // Out of request budget: keep any older data and let the background job retry soon
    await env.DB.prepare('UPDATE cache SET expires = 0 WHERE key = ?').bind(key).run();
    return (await stored(env, key)) || { ...value, pending: true, errors: [] };
  }
  const next = now() + (value?.errors?.length ? RETRY_MS : REFRESH_MS);
  await env.DB.prepare('INSERT INTO cache (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires')
    .bind(key, JSON.stringify(value), next).run();
  return value;
}

async function snapshot(env, acc, followers, totalViews, mediaCount) {
  if (followers == null) return;
  await env.DB.prepare(`INSERT INTO snapshots (account_id, day, platform, followers, total_views, media_count) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, day) DO UPDATE SET followers = excluded.followers, total_views = excluded.total_views, media_count = excluded.media_count`)
    .bind(acc.id, ymd(now()), acc.platform, followers, totalViews ?? null, mediaCount ?? null).run();
}

// ---------- helpers ----------
const ymd = (ts) => new Date(ts).toISOString().slice(0, 10);
const unix = (ts) => Math.floor(ts / 1000);
const num = (v) => (Number.isFinite(+v) ? +v : 0);

function range(days) {
  const end = now();
  const start = end - days * DAY;
  return { days, start, end, prevStart: start - days * DAY, prevEnd: start };
}

function friendlyError(platform, e) {
  const m = String(e?.message || e);
  if (platform === 'youtube') {
    if (/has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(m)) {
      // Google names the project in this error; the API must be on in the SAME project as LaunchPad's OAuth client
      const proj = /project[^\d]{0,12}(\d{6,})/i.exec(m)?.[1];
      return `Turn on "YouTube Analytics API" in Google Cloud${proj ? ` project number ${proj} (the one LaunchPad signs in with)` : ''}: APIs & Services → Library. It can take a few minutes to start working.`;
    }
    if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(m)) return 'Reconnect YouTube in Accounts so LaunchPad can read analytics (Google needs your OK for the analytics permission).';
    if (/forbidden|403/i.test(m)) return `YouTube refused the analytics request: ${m.replace(/^\d{3} /, '').slice(0, 180)}`;
  } else {
    const raw = m.replace(/^\d{3} /, '').slice(0, 200);
    if (/\(#100\).*(metric|valid insights)/i.test(m)) return `Meta rejected an insights metric: "${raw}"`;
    if (/\(#10\)|\(#200\)|#10\b|#200\b|permission|not authorized|read_insights|instagram_manage_insights/i.test(m)) {
      const named = m.match(/'(pages_[a-z_]+|instagram_[a-z_]+|read_insights|business_management)'/);
      const need = named ? named[1] : platform === 'instagram' ? 'instagram_manage_insights' : 'read_insights';
      return `This login doesn't include the ${need} permission. Add it to your Meta app, then make a NEW token (or reconnect): an old token never gains new permissions. Use Check access in Accounts to see what it has. Meta says: "${raw}"`;
    }
    if (/session has expired|Error validating access token|OAuthException.*190|\(#190\)/i.test(m)) return `This login has expired or was revoked. Reconnect Facebook + Instagram. Meta says: "${raw}"`;
    if (/fewer than 100/i.test(m)) return 'Instagram only shares some insights after the account reaches 100 followers.';
  }
  return m.replace(/^\d{3} /, '').slice(0, 220);
}

function emptyReport(acc) {
  return {
    account: { id: acc.id, platform: acc.platform, name: acc.name, avatar: acc.avatar || null },
    followers: null, followersPrev: null, totals: {}, prevTotals: {}, daily: [], top: [], audience: null, traffic: null, errors: [],
  };
}

// ======================= YouTube =======================
async function yt(env, token, path, params) {
  const url = `https://${path.startsWith('v2') ? 'youtubeanalytics' : 'www'}.googleapis.com/${path.startsWith('v2') ? path : 'youtube/v3/' + path}?${new URLSearchParams(params)}`;
  return fetch(url, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
}
const rowsToObjects = (rep) => {
  const cols = (rep.columnHeaders || []).map((c) => c.name);
  return (rep.rows || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
};
const isoDur = (s) => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || '') || []; return num(m[1]) * 3600 + num(m[2]) * 60 + num(m[3]); };

async function youtubeReport(env, acc, r) {
  const out = emptyReport(acc);
  const token = await googleAccessToken(env, acc);
  const base = { ids: 'channel==MINE', startDate: ymd(r.start), endDate: ymd(r.end) };

  const ch = await yt(env, token, 'channels', { part: 'statistics,snippet', mine: 'true' });
  const st = ch.items?.[0]?.statistics || {};
  out.followers = st.hiddenSubscriberCount ? null : num(st.subscriberCount);
  out.lifetime = { views: num(st.viewCount), posts: num(st.videoCount) };
  await snapshot(env, acc, out.followers, out.lifetime.views, out.lifetime.posts);

  const created = (ch.items?.[0]?.snippet?.publishedAt || '2005-04-23').slice(0, 10);
  const jobs = await Promise.allSettled([
    yt(env, token, 'v2/reports', { ...base, metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments,shares', dimensions: 'day', sort: 'day' }),
    yt(env, token, 'v2/reports', { ids: 'channel==MINE', startDate: ymd(r.prevStart), endDate: ymd(r.prevEnd - DAY), metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments,shares' }),
    yt(env, token, 'v2/reports', { ...base, metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained', dimensions: 'video', sort: '-views', maxResults: '10' }),
    yt(env, token, 'v2/reports', { ...base, metrics: 'views', dimensions: 'country', sort: '-views', maxResults: '8' }),
    yt(env, token, 'v2/reports', { ...base, metrics: 'views', dimensions: 'insightTrafficSourceType', sort: '-views' }),
    yt(env, token, 'v2/reports', { ids: 'channel==MINE', startDate: created, endDate: ymd(r.end), metrics: 'subscribersGained,subscribersLost' }),
  ]);
  const [daily, prev, top, countries, traffic, lifetime] = jobs;
  if (lifetime.status === 'fulfilled') {
    const l = rowsToObjects(lifetime.value)[0];
    const exact = l ? num(l.subscribersGained) - num(l.subscribersLost) : null;
    // Use the exact figure when it agrees with YouTube's rounded public count (it trails by the 1-2 day data lag)
    if (exact != null && out.followers != null && Math.abs(exact - out.followers) <= Math.max(10, out.followers * 0.01)) {
      out.followersRounded = out.followers;
      out.followers = Math.max(exact, 0);
      await snapshot(env, acc, out.followers, out.lifetime.views, out.lifetime.posts);
    }
  }
  const fail = jobs.find((j) => j.status === 'rejected');
  if (fail) out.errors.push(friendlyError('youtube', fail.reason));

  if (daily.status === 'fulfilled') {
    out.daily = rowsToObjects(daily.value).map((d) => ({
      date: d.day, views: num(d.views), watchMinutes: num(d.estimatedMinutesWatched),
      newFollowers: num(d.subscribersGained) - num(d.subscribersLost),
      engagements: num(d.likes) + num(d.comments) + num(d.shares),
    }));
    out.totals = sumTotals(out.daily);
    out.dataThrough = out.daily.at(-1)?.date || null; // YouTube Analytics lags 1-3 days
  }
  if (prev.status === 'fulfilled') {
    const p = rowsToObjects(prev.value)[0] || {};
    out.prevTotals = {
      views: num(p.views), watchMinutes: num(p.estimatedMinutesWatched),
      newFollowers: num(p.subscribersGained) - num(p.subscribersLost),
      engagements: num(p.likes) + num(p.comments) + num(p.shares),
    };
  }
  if (out.followers != null && out.totals.newFollowers != null) out.followersPrev = out.followers - out.totals.newFollowers;

  if (top.status === 'fulfilled') {
    const rows = rowsToObjects(top.value);
    if (rows.length) {
      const vids = await yt(env, token, 'videos', { part: 'snippet,contentDetails', id: rows.map((x) => x.video).join(',') }).catch(() => ({ items: [] }));
      const meta = Object.fromEntries((vids.items || []).map((v) => [v.id, v]));
      out.top = rows.map((x) => {
        const v = meta[x.video] || {};
        const secs = isoDur(v.contentDetails?.duration);
        const views = num(x.views);
        const eng = num(x.likes) + num(x.comments) + num(x.shares);
        return {
          id: x.video, platform: 'youtube', title: v.snippet?.title || x.video,
          thumb: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || null,
          url: `https://youtu.be/${x.video}`, published: v.snippet?.publishedAt || null,
          format: secs && secs <= 180 ? 'Short' : 'Video', durationSec: secs || null,
          views, engagements: eng, engagementRate: views ? eng / views : null,
          avgViewPct: x.averageViewPercentage != null ? num(x.averageViewPercentage) : null,
          avgViewSec: num(x.averageViewDuration), newFollowers: num(x.subscribersGained),
        };
      });
    }
  }
  if (countries.status === 'fulfilled') {
    out.audience = { countries: rowsToObjects(countries.value).map((c) => ({ code: c.country, views: num(c.views) })) };
  }
  if (traffic.status === 'fulfilled') {
    out.traffic = rowsToObjects(traffic.value).map((t) => ({ source: TRAFFIC_NAMES[t.insightTrafficSourceType] || t.insightTrafficSourceType, views: num(t.views) }));
  }
  return out;
}

const TRAFFIC_NAMES = {
  SHORTS: 'Shorts feed', YT_SEARCH: 'YouTube search', SUBSCRIBER: 'Subscriptions', RELATED_VIDEO: 'Suggested videos',
  BROWSE: 'Home and browse', EXT_URL: 'External sites', NO_LINK_OTHER: 'Direct or unknown', PLAYLIST: 'Playlists',
  YT_CHANNEL: 'Channel pages', NOTIFICATION: 'Notifications', YT_OTHER_PAGE: 'Other YouTube pages', END_SCREEN: 'End screens',
  ANNOTATION: 'Cards', CAMPAIGN_CARD: 'Campaign cards', HASHTAGS: 'Hashtag pages', SOUND_PAGE: 'Sound pages',
  ADVERTISING: 'Ads', PRODUCT_PAGE: 'Product pages', SHORTS_CONTENT_LINKS: 'Shorts related links', LIVE_REDIRECT: 'Live redirects',
  YT_PLAYLIST_PAGE: 'Playlist pages', VIDEO_REMIXES: 'Remixes',
};

// ======================= Meta shared =======================
const g = (env, path, params) => fetch(`${graphBase(env)}/${path}?${new URLSearchParams(params)}`).then(parseApi);

/** Split [start, end) into windows of at most `max` days (Meta limits insight ranges). */
function windows(start, end, max = 30) {
  const out = [];
  for (let s = start; s < end; s += max * DAY) out.push([s, Math.min(end, s + max * DAY)]);
  return out;
}

async function metaDailySeries(env, id, token, metric, start, end, extra = {}) {
  const byDay = {};
  for (const [s, e] of windows(start, end, 30)) {
    const res = await g(env, `${id}/insights`, { metric, period: 'day', since: unix(s), until: unix(e), access_token: token, ...extra });
    for (const v of res.data?.[0]?.values || []) {
      const day = (v.end_time || '').slice(0, 10);
      if (day) byDay[day] = (byDay[day] || 0) + (typeof v.value === 'number' ? v.value : 0);
    }
  }
  return byDay;
}

function mergeDaily(r, series) {
  const days = [];
  for (let t = r.start + DAY; t <= r.end; t += DAY) days.push(ymd(t));
  return days.map((date) => {
    const row = { date };
    for (const [k, map] of Object.entries(series)) row[k] = map ? num(map[date]) : null;
    return row;
  });
}

function sumTotals(daily) {
  const t = {};
  for (const d of daily) for (const [k, v] of Object.entries(d)) if (k !== 'date' && v != null) t[k] = (t[k] || 0) + v;
  return t;
}

// ======================= Facebook Page =======================
async function facebookReport(env, acc, r) {
  const out = emptyReport(acc);
  const token = acc.access_token;
  const page = acc.external_id;

  const info = await g(env, page, { fields: 'followers_count,fan_count', access_token: token });
  out.followers = info.followers_count ?? info.fan_count ?? null;
  await snapshot(env, acc, out.followers);

  const metrics = { views: 'page_media_view', engagements: 'page_post_engagements', newFollowers: 'page_daily_follows_unique' };
  const series = {}, prevSeries = {};
  // Each metric and each period stands alone: one refused metric must not blank the others.
  const failed = [];
  for (const [k, metric] of Object.entries(metrics)) {
    try { series[k] = await metaDailySeries(env, page, token, metric, r.start, r.end); }
    catch (e) { series[k] = null; failed.push([metric, e]); }
    try { prevSeries[k] = await metaDailySeries(env, page, token, metric, r.prevStart, r.prevEnd); }
    catch { prevSeries[k] = null; }
  }
  // Only report a problem when nothing came back; name the metric Meta refused.
  if (failed.length === Object.keys(metrics).length) out.errors.push(friendlyError('facebook', failed[0][1]));
  else if (failed.length) out.notes = failed.map(([m, e]) => `${m}: ${String(e?.message || e).replace(/^\d{3} /, '').slice(0, 160)}`);
  out.daily = mergeDaily(r, series);
  out.totals = sumTotals(out.daily);
  out.prevTotals = Object.fromEntries(Object.entries(prevSeries).map(([k, m]) => [k, Object.values(m || {}).reduce((a, b) => a + b, 0)]));
  if (out.followers != null && out.totals.newFollowers != null) out.followersPrev = out.followers - out.totals.newFollowers;

  try {
    const posts = await g(env, `${page}/posts`, {
      fields: 'id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
      since: unix(r.start), limit: '25', access_token: token,
    });
    out.top = (posts.data || []).map((p) => {
      const eng = num(p.reactions?.summary?.total_count) + num(p.comments?.summary?.total_count) + num(p.shares?.count);
      return {
        id: p.id, platform: 'facebook', title: (p.message || 'Post').split('\n')[0].slice(0, 120), thumb: p.full_picture || null,
        url: p.permalink_url, published: p.created_time, format: 'Post', views: null, engagements: eng, engagementRate: null,
      };
    }).sort((a, b) => b.engagements - a.engagements).slice(0, 10);
  } catch (e) {
    // Top posts need an extra permission; the numbers above still work without it
    const m = String(e?.message || e);
    out.notes = [...(out.notes || []), /pages_read_user_content|Page Public Content Access/i.test(m)
      ? 'Top posts need the pages_read_user_content permission. Add it to your Meta app and to a new token to see your best Facebook posts.'
      : `Couldn't load top posts: ${m.replace(/^\d{3} /, '').slice(0, 160)}`];
  }
  return out;
}

// ======================= Instagram =======================
async function instagramReport(env, acc, r) {
  const out = emptyReport(acc);
  const token = acc.access_token;
  const ig = acc.external_id;

  const info = await g(env, ig, { fields: 'followers_count,media_count', access_token: token });
  out.followers = info.followers_count ?? null;
  out.lifetime = { posts: num(info.media_count) };
  await snapshot(env, acc, out.followers, null, out.lifetime.posts);

  // Daily reach and new followers (Instagram keeps ~90 days; follower_count only covers the last 30)
  const series = { reach: null, newFollowers: null };
  try { series.reach = await metaDailySeries(env, ig, token, 'reach', Math.max(r.start, now() - 89 * DAY), r.end); }
  catch (e) { out.errors.push(friendlyError('instagram', e)); }
  try { series.newFollowers = await metaDailySeries(env, ig, token, 'follower_count', Math.max(r.start, now() - 29 * DAY), r.end); }
  catch (e) { if (!out.errors.length) out.errors.push(friendlyError('instagram', e)); }
  out.daily = mergeDaily(r, series).map((d) => ({ date: d.date, views: d.reach, reach: d.reach, newFollowers: d.newFollowers }));

  // Period totals (views, interactions)
  const totals = async (s, e) => {
    const t = {};
    for (const [ws, we] of windows(s, e, 30)) {
      const res = await g(env, `${ig}/insights`, {
        metric: 'views,reach,accounts_engaged,total_interactions', metric_type: 'total_value', period: 'day',
        since: unix(ws), until: unix(we), access_token: token,
      });
      for (const m of res.data || []) t[m.name] = (t[m.name] || 0) + num(m.total_value?.value);
    }
    return t;
  };
  try {
    const [cur, prev] = await Promise.all([totals(Math.max(r.start, now() - 89 * DAY), r.end), totals(Math.max(r.prevStart, now() - 89 * DAY), r.prevEnd).catch(() => ({}))]);
    const newF = out.daily.reduce((a, d) => a + (d.newFollowers || 0), 0);
    out.totals = { views: cur.views ?? null, reach: cur.reach ?? null, engagements: cur.total_interactions ?? null, newFollowers: series.newFollowers ? newF : null };
    out.prevTotals = { views: prev.views ?? null, reach: prev.reach ?? null, engagements: prev.total_interactions ?? null };
  } catch (e) { if (!out.errors.length) out.errors.push(friendlyError('instagram', e)); }
  if (out.followers != null && out.totals.newFollowers != null) out.followersPrev = out.followers - out.totals.newFollowers;

  // Recent media with per-post views (newest 8 to stay inside request limits)
  try {
    const media = await g(env, `${ig}/media`, {
      fields: 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
      limit: '12', access_token: token,
    });
    const list = (media.data || []).filter((m) => new Date(m.timestamp).getTime() >= r.start - 30 * DAY);
    const withViews = await Promise.all(list.slice(0, 8).map(async (m) => {
      let views = null, shares = 0, saves = 0;
      try {
        const ins = await g(env, `${m.id}/insights`, { metric: 'views,shares,saved', access_token: token });
        for (const x of ins.data || []) {
          const v = num(x.values?.[0]?.value ?? x.total_value?.value);
          if (x.name === 'views') views = v; if (x.name === 'shares') shares = v; if (x.name === 'saved') saves = v;
        }
      } catch {}
      const eng = num(m.like_count) + num(m.comments_count) + shares + saves;
      return {
        id: m.id, platform: 'instagram', title: (m.caption || 'Post').split('\n')[0].slice(0, 120),
        thumb: m.thumbnail_url || (m.media_type === 'IMAGE' ? m.media_url : null), url: m.permalink, published: m.timestamp,
        format: m.media_product_type === 'REELS' ? 'Reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : 'Post',
        views, engagements: eng, engagementRate: views ? eng / views : null,
      };
    }));
    out.top = withViews.sort((a, b) => (b.views ?? b.engagements) - (a.views ?? a.engagements));
  } catch (e) { if (!out.errors.length) out.errors.push(friendlyError('instagram', e)); }
  return out;
}

// ======================= Public API =======================
const REPORTERS = { youtube: youtubeReport, facebook: facebookReport, instagram: instagramReport };

const fetchReport = async (env, acc, r) => {
  try { return { ...(await REPORTERS[acc.platform](env, acc, r)), generatedAt: now() }; }
  catch (e) { const o = emptyReport(acc); o.errors.push(friendlyError(acc.platform, e)); o.generatedAt = now(); return o; }
};

/** One account's report. live=true fetches from the platform now; otherwise the stored copy (or null). */
export async function accountReport(env, acc, days, live = false) {
  const key = `rep:${acc.id}:${days}`;
  if (!live) return stored(env, key);
  return fetchAndStore(env, key, () => fetchReport(env, acc, range(days)));
}

/** Everything the Insights page and the MCP tools need. */
export async function overview(env, { days = 28, platform = 'all', fresh = false, accountIds = null, liveLimit = 2 } = {}) {
  await ensureAnalyticsTables(env);
  days = [7, 28, 90].includes(+days) ? +days : 28;
  const accounts = (await listAccounts(env)).filter((a) => a.meta?.analytics !== false && (!accountIds || accountIds.includes(a.id)));
  const full = await Promise.all(accounts.map(async (a) => {
    const row = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(a.id).first();
    return { ...row, meta: a.meta };
  }));
  // Stored reports load instantly. At most 2 accounts are fetched live per request (Cloudflare's free plan
  // caps outside requests per request); the rest load in the background job and appear within minutes.
  let liveLeft = liveLimit, queued = 0;
  if (fresh && full.length) {
    const keys = full.map((a) => `rep:${a.id}:${days}`);
    await env.DB.prepare(`UPDATE cache SET expires = 0 WHERE key IN (${keys.map(() => '?').join(',')})`).bind(...keys).run();
  }
  const reports = [], pending = [];
  for (const acc of full) {
    let rep = fresh ? null : await accountReport(env, acc, days, false);
    if (!rep && liveLeft > 0) { liveLeft--; rep = await accountReport(env, acc, days, true); }
    if (rep && !rep.pending) { reports.push(rep); continue; }
    // Not stored yet (or refresh budget used up): show last stored copy if any, mark as loading
    const old = await stored(env, `rep:${acc.id}:${days}`);
    if (old) reports.push(old);
    pending.push({ id: acc.id, platform: acc.platform, name: acc.name });
    queued++;
  }
  const scoped = platform === 'all' ? reports : reports.filter((x) => x.account.platform === platform);

  const r = range(days);
  const dates = [];
  for (let t = r.start + DAY; t <= r.end; t += DAY) dates.push(ymd(t));

  // Daily series per platform (summed across accounts of that platform)
  const series = {};
  for (const rep of scoped) {
    const p = rep.account.platform;
    series[p] ||= Object.fromEntries(dates.map((d) => [d, { views: null, newFollowers: null, engagements: null, watchMinutes: null }]));
    for (const d of rep.daily) {
      if (!series[p][d.date]) continue;
      for (const k of ['views', 'newFollowers', 'engagements', 'watchMinutes']) {
        if (d[k] != null) series[p][d.date][k] = (series[p][d.date][k] || 0) + d[k];
      }
    }
  }

  const sum = (key, which = 'totals') => {
    const vals = scoped.map((x) => x[which]?.[key]).filter((v) => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const followersNow = scoped.map((x) => x.followers).filter((v) => v != null);
  const totalFollowers = followersNow.length ? followersNow.reduce((a, b) => a + b, 0) : null;

  const kpis = {
    followers: totalFollowers,
    newFollowers: { value: sum('newFollowers'), prev: sum('newFollowers', 'prevTotals') },
    views: { value: sum('views'), prev: sum('views', 'prevTotals') },
    engagements: { value: sum('engagements'), prev: sum('engagements', 'prevTotals') },
    watchMinutes: { value: sum('watchMinutes'), prev: sum('watchMinutes', 'prevTotals') },
  };

  // Road to 1M: pace from the last 28 days of net new followers
  const pace = await growthPace(env, scoped, kpis.newFollowers.value, days);
  const road = roadToMillion(totalFollowers, pace);

  // Follower history from LaunchPad's daily snapshots
  const { results: snaps } = await env.DB.prepare('SELECT account_id, day, platform, followers FROM snapshots WHERE day >= ? ORDER BY day').bind(ymd(r.start - 365 * DAY)).all();
  const scopedIds = new Set(scoped.map((x) => x.account.id));
  const history = {};
  for (const s of snaps) {
    if (!scopedIds.has(s.account_id) || s.followers == null) continue;
    history[s.day] ||= {};
    history[s.day][s.account_id] = s.followers;
  }

  const top = scoped.flatMap((x) => x.top.map((t) => ({ ...t, account: x.account.name })))
    .sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || b.engagements - a.engagements).slice(0, 12);

  const yt = scoped.filter((x) => x.account.platform === 'youtube');
  const audience = mergeAudience(yt);

  const result = {
    generatedAt: reports.length ? Math.min(...reports.map((x) => x.generatedAt || now())) : now(),
    refreshEveryHours: REFRESH_MS / 3600_000,
    queued,
    pending,
    days, platform, dates,
    accounts: scoped.map((x) => ({ ...x.account, followers: x.followers, followersRounded: x.followersRounded ?? null, dataThrough: x.dataThrough ?? null, followersPrev: x.followersPrev, totals: x.totals, prevTotals: x.prevTotals, errors: x.errors, notes: x.notes || undefined })),
    kpis, road, series, top, audience, history,
  };
  result.insights = buildInsights(result, scoped);
  for (const p of pending) if (platform === 'all' || p.platform === platform) result.insights.unshift({ kind: 'info', text: `${p.name}: loading in the background. It appears here within a few minutes.` });
  return result;
}

async function growthPace(env, scoped, periodNew, days) {
  // Prefer platform-reported net growth; fall back to LaunchPad snapshots
  if (periodNew != null && days) return periodNew / days;
  const ids = scoped.map((x) => x.account.id);
  if (!ids.length) return null;
  const q = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(`SELECT account_id, MIN(day) AS d0, MAX(day) AS d1 FROM snapshots WHERE account_id IN (${q}) GROUP BY account_id`).bind(...ids).all();
  let rate = 0, any = false;
  for (const row of results) {
    if (row.d0 === row.d1) continue;
    const a = await env.DB.prepare('SELECT followers FROM snapshots WHERE account_id = ? AND day = ?').bind(row.account_id, row.d0).first();
    const b = await env.DB.prepare('SELECT followers FROM snapshots WHERE account_id = ? AND day = ?').bind(row.account_id, row.d1).first();
    const span = (new Date(row.d1) - new Date(row.d0)) / DAY;
    if (a && b && span > 0) { rate += (b.followers - a.followers) / span; any = true; }
  }
  return any ? rate : null;
}

function roadToMillion(total, perDay) {
  if (total == null) return null;
  const left = Math.max(0, MILLION - total);
  const milestones = [1_000, 10_000, 100_000, MILLION].map((m) => ({
    at: m, reached: total >= m,
    eta: total >= m || !perDay || perDay <= 0 || (m - total) / perDay > 50 * 365 ? null : now() + ((m - total) / perDay) * DAY,
  }));
  const targets = [6, 12, 24].map((months) => ({ months, perDay: Math.ceil(left / (months * 30.44)) }));
  return {
    total, left, perDay, progress: total / MILLION,
    eta: perDay > 0 && left / perDay <= 50 * 365 ? now() + (left / perDay) * DAY : null,
    milestones, targets,
  };
}

function mergeAudience(yt) {
  if (!yt.length) return null;
  const countries = {}, traffic = {};
  for (const x of yt) {
    for (const c of x.audience?.countries || []) countries[c.code] = (countries[c.code] || 0) + c.views;
    for (const t of x.traffic || []) traffic[t.source] = (traffic[t.source] || 0) + t.views;
  }
  const sortObj = (o, key) => Object.entries(o).map(([k, v]) => ({ [key]: k, views: v })).sort((a, b) => b.views - a.views);
  return { countries: sortObj(countries, 'code').slice(0, 8), traffic: sortObj(traffic, 'source').slice(0, 8) };
}

/** Plain-language findings computed from the numbers (no AI needed). */
function buildInsights(o, scoped) {
  const out = [];
  const pct = (a, b) => (b ? (a - b) / b : null);
  const v = o.kpis.views;
  const ch = pct(v.value, v.prev);
  if (ch != null && Math.abs(ch) >= 0.1) out.push({ kind: ch > 0 ? 'up' : 'down', text: `Views are ${ch > 0 ? 'up' : 'down'} ${Math.round(Math.abs(ch) * 100)}% compared with the previous ${o.days} days.` });

  const f = o.kpis.newFollowers;
  const fch = pct(f.value, f.prev);
  if (fch != null && Math.abs(fch) >= 0.15) out.push({ kind: fch > 0 ? 'up' : 'down', text: `Follower growth is ${fch > 0 ? 'faster' : 'slower'} than the previous ${o.days} days (${fmtSigned(f.value)} vs ${fmtSigned(f.prev)}).` });

  // Shorts vs long videos on YouTube
  const ytTop = o.top.filter((t) => t.platform === 'youtube');
  const shorts = ytTop.filter((t) => t.format === 'Short'), longs = ytTop.filter((t) => t.format === 'Video');
  if (shorts.length >= 2 && longs.length >= 2) {
    const avg = (a) => a.reduce((s, t) => s + t.views, 0) / a.length;
    const ratio = avg(shorts) / Math.max(1, avg(longs));
    if (ratio >= 1.5) out.push({ kind: 'tip', text: `Your top Shorts average ${ratio.toFixed(1)}× the views of your long videos. Shorts are your main discovery engine right now.` });
    else if (ratio <= 0.67) out.push({ kind: 'tip', text: `Your long videos average ${(1 / ratio).toFixed(1)}× the views of your Shorts. Long-form is pulling more weight.` });
  }
  const subsPerK = ytTop.filter((t) => t.views >= 200).map((t) => ({ t, r: (t.newFollowers || 0) / t.views * 1000 })).sort((a, b) => b.r - a.r)[0];
  if (subsPerK && subsPerK.r > 0) out.push({ kind: 'tip', text: `"${subsPerK.t.title}" converts best: ${subsPerK.r.toFixed(1)} subscribers per 1,000 views. Make more on this topic.` });

  const retention = ytTop.filter((t) => t.format === 'Short' && t.avgViewPct != null);
  if (retention.length >= 3) {
    const avgPct = retention.reduce((s, t) => s + t.avgViewPct, 0) / retention.length;
    if (avgPct < 70) out.push({ kind: 'tip', text: `Shorts are watched to ${Math.round(avgPct)}% on average. Tighten the first 3 seconds and cut slow middles to push this above 80%.` });
    else out.push({ kind: 'up', text: `Strong Shorts retention: viewers watch ${Math.round(avgPct)}% on average.` });
  }
  const tr = o.audience?.traffic?.[0];
  if (tr) {
    const total = o.audience.traffic.reduce((s, t) => s + t.views, 0);
    out.push({ kind: 'info', text: `${Math.round((tr.views / total) * 100)}% of YouTube views come from ${tr.source.toLowerCase()}.` });
  }
  const c = o.audience?.countries?.[0];
  if (c) {
    const total = o.audience.countries.reduce((s, t) => s + t.views, 0);
    out.push({ kind: 'info', text: `Top country: ${countryName(c.code)} with ${Math.round((c.views / total) * 100)}% of views among your top countries.` });
  }
  if (o.road?.perDay != null && o.road.left > 0) {
    const need = o.road.targets.find((t) => t.months === 12);
    if (o.road.perDay < need.perDay) out.push({ kind: 'goal', text: `To reach 1M in a year you need about ${need.perDay.toLocaleString('en-US')} new followers a day. You're at ${Math.max(0, Math.round(o.road.perDay)).toLocaleString('en-US')}.` });
  }
  for (const s of scoped) for (const e of s.errors) out.push({ kind: 'warn', text: `${s.account.name}: ${e}` });
  for (const s of scoped) for (const n of s.notes || []) out.push({ kind: 'info', text: `${s.account.name}: ${n}` });
  return out;
}
const fmtSigned = (n) => (n == null ? 'n/a' : `${n >= 0 ? '+' : ''}${Math.round(n).toLocaleString('en-US')}`);
function countryName(code) { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return code; } }

/** Daily follower snapshot for every account (called from the cron once a day). */
export async function dailySnapshots(env) {
  await ensureAnalyticsTables(env);
  const today = ymd(now());
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'last_snapshot'").first();
  if (row?.value === today) return;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('last_snapshot', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(today).run();
  const { results } = await env.DB.prepare('SELECT * FROM accounts').all();
  for (const acc of results) {
    try {
      if (acc.platform === 'youtube') {
        const token = await googleAccessToken(env, acc);
        const ch = await yt(env, token, 'channels', { part: 'statistics', mine: 'true' });
        const st = ch.items?.[0]?.statistics || {};
        await snapshot(env, acc, st.hiddenSubscriberCount ? null : num(st.subscriberCount), num(st.viewCount), num(st.videoCount));
      } else if (acc.platform === 'facebook') {
        const i = await g(env, acc.external_id, { fields: 'followers_count,fan_count', access_token: acc.access_token });
        await snapshot(env, acc, i.followers_count ?? i.fan_count ?? null);
      } else {
        const i = await g(env, acc.external_id, { fields: 'followers_count,media_count', access_token: acc.access_token });
        await snapshot(env, acc, i.followers_count ?? null, null, i.media_count);
      }
    } catch (e) { console.error('snapshot', acc.id, e.message); }
  }
}

/** Cron: refresh the stalest stored report (older than 6 hours), or create a missing one. */
export async function refreshStaleReports(env, max = 2) {
  await ensureAnalyticsTables(env);
  const { results: accs } = await env.DB.prepare('SELECT * FROM accounts').all();
  const included = accs.filter((a) => { try { return JSON.parse(a.meta || '{}').analytics !== false; } catch { return true; } });
  if (!included.length) return 0;
  const keys = included.flatMap((a) => [28, 7, 90].map((d) => ({ acc: a, days: d, key: `rep:${a.id}:${d}` })));
  const q = keys.map(() => '?').join(',');
  const { results: rows } = await env.DB.prepare(`SELECT key, expires FROM cache WHERE key IN (${q})`).bind(...keys.map((k) => k.key)).all();
  const exp = Object.fromEntries(rows.map((r) => [r.key, r.expires]));
  const due = keys.filter((k) => !(k.key in exp) || exp[k.key] <= now())
    .sort((a, b) => (exp[a.key] ?? 0) - (exp[b.key] ?? 0) || (a.days === 28 ? -1 : 1));
  for (const k of due.slice(0, max)) await accountReport(env, k.acc, k.days, true);
  return due.length;
}
