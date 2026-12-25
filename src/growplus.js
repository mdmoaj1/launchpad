// Grow, part 2: winners and repurposing, best time to post, posting streak and goals, content calendar,
// script writer, competitor watch, keyword and hashtag finder, weekly report.
import { groqJson } from './ai.js';
import { ensureAnalyticsTables, overview } from './analytics.js';
import { listAccounts, now } from './db.js';
import { breakouts, cacheGet, cacheSet, getNiche, LANGUAGES, saveSetting, scopeInfo, setting } from './grow.js';
import { googleAccessToken } from './oauth.js';
import { createPost } from './posts.js';
import { ytSection } from './ytstudio.js';
import { err, json, parseApi, randomId, readJson } from './util.js';

const HOUR = 3600_000, DAY = 24 * HOUR;
const PLATFORMS = ['youtube', 'facebook', 'instagram'];
const median = (arr) => { const a = arr.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const ymdIn = (ts, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
export const TZ = { US: 'America/New_York', IN: 'Asia/Kolkata', GB: 'Europe/London', CA: 'America/Toronto', AU: 'Australia/Sydney', DE: 'Europe/Berlin', BD: 'Asia/Dhaka', PH: 'Asia/Manila', NG: 'Africa/Lagos', PK: 'Asia/Karachi', AE: 'Asia/Dubai', SG: 'Asia/Singapore' };
const scopeParam = (request) => new URL(request.url).searchParams.get('scope');

// ---------- shared data: what each account has published, with views ----------
async function storedValue(env, key) {
  const row = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
/** YouTube uploads with lifetime views. Uses the stored copy when there is one. */
async function ytContent(env, acc, cachedOnly = false) {
  const s = await storedValue(env, `yts:${acc.id}:content:28`);
  if (s?.videos) return s.videos;
  if (cachedOnly) return [];
  const r = await ytSection(env, acc.id, 'content', 28).catch(() => null);
  return r?.videos || [];
}
/** Everything published in scope: [{account, platform, id, title, published, views, metric, format, url, thumb}] */
export async function publishedItems(env, info, { cachedOnly = false, maxYt = 3 } = {}) {
  const items = [];
  let ytLeft = maxYt;
  for (const acc of info.accounts) {
    if (acc.meta?.analytics === false) continue;
    if (acc.platform === 'youtube') {
      if (ytLeft-- <= 0) continue;
      for (const v of await ytContent(env, acc, cachedOnly)) {
        if (!v.published || v.privacy === 'private') continue;
        items.push({ account: acc, platform: 'youtube', id: v.id, title: v.title, published: Date.parse(v.published), views: v.lifetime?.views ?? null, metric: 'views', format: v.format, url: v.url, thumb: v.thumb, avgViewPct: v.period?.avgViewPct ?? null });
      }
    } else {
      const rep = await storedValue(env, `rep:${acc.id}:28`);
      for (const t of rep?.top || []) {
        const views = t.views ?? null;
        items.push({ account: acc, platform: acc.platform, id: t.id, title: t.title, published: Date.parse(t.published), views: views ?? t.engagements, metric: views != null ? 'views' : 'engagements', format: t.format, url: t.url, thumb: t.thumb });
      }
    }
  }
  return items.filter((i) => Number.isFinite(i.published));
}

// ---------- winners + repurposing ----------
export async function winners(env, info, { cachedOnly = false } = {}) {
  const key = `gw:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh) return c.value;
  const items = await publishedItems(env, info, { cachedOnly });
  const out = [];
  const groups = {};
  for (const i of items) (groups[`${i.account.id}|${i.format}`] ||= []).push(i);
  for (const list of Object.values(groups)) {
    list.sort((a, b) => b.published - a.published);
    const settled = list.filter((i) => now() - i.published > 3 * DAY).slice(0, 30);
    const base = median(settled.map((i) => i.views));
    if (!base || settled.length < 3) continue;
    for (const i of list) {
      const age = now() - i.published;
      if (age > 21 * DAY || i.views == null) continue;
      const ratio = i.views / base;
      out.push({
        id: i.id, platform: i.platform, accountId: i.account.id, account: i.account.name, title: i.title, url: i.url, thumb: i.thumb, format: i.format,
        published: i.published, ageHours: Math.round(age / HOUR), views: i.views, metric: i.metric, typical: Math.round(base), ratio: +ratio.toFixed(2),
        checkpoint: age < 26 * HOUR ? '24h' : age < 74 * HOUR ? '72h' : null,
      });
    }
  }
  // Which winners went out through LaunchPad (so the same file can be re-posted elsewhere)
  const ids = out.map((w) => w.id);
  const lp = {};
  if (ids.length) {
    const { results } = await env.DB.prepare(`SELECT t.remote_id, t.post_id, p.media_key, p.type FROM targets t JOIN posts p ON p.id = t.post_id WHERE t.remote_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    for (const r of results) lp[r.remote_id] = r;
    const postIds = [...new Set(results.map((r) => r.post_id))];
    const used = {};
    if (postIds.length) {
      const { results: ts } = await env.DB.prepare(`SELECT post_id, account_id FROM targets WHERE post_id IN (${postIds.map(() => '?').join(',')})`).bind(...postIds).all();
      for (const t of ts) (used[t.post_id] ||= new Set()).add(t.account_id);
    }
    for (const w of out) {
      const r = lp[w.id];
      if (!r?.media_key) continue;
      w.repost = {
        postId: r.post_id, type: r.type,
        accounts: info.accounts.filter((a) => !used[r.post_id]?.has(a.id) && a.id !== w.accountId && !(r.type === 'post' && a.platform === 'youtube')).map((a) => ({ id: a.id, name: a.name, platform: a.platform })),
      };
    }
  }
  const sorted = out.sort((a, b) => b.ratio - a.ratio);
  const value = {
    winners: sorted.filter((w) => w.ratio >= 1.5).slice(0, 12),
    fresh: sorted.filter((w) => w.checkpoint).sort((a, b) => a.ageHours - b.ageHours).slice(0, 10),
    checked: items.length, generatedAt: now(),
  };
  await cacheSet(env, key, value, 3 * HOUR);
  return value;
}

export async function winnersApi(request, env) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, scopeParam(request));
  if (new URL(request.url).searchParams.get('fresh') === '1') await env.DB.prepare('DELETE FROM cache WHERE key = ?').bind(`gw:${info.key}`).run();
  return json(await winners(env, info));
}

/** Re-post a LaunchPad post's original file to more accounts. */
export async function repostApi(request, env) {
  const b = await readJson(request);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(String(b.postId || '')).first();
  if (!post?.media_key) return err('That post has no stored file to re-post. Upload it again in Publish.');
  const body = { type: post.type, title: post.title, caption: b.caption ?? post.caption, mediaKey: post.media_key, accounts: b.accounts || [], scheduledAt: b.scheduledAt || now() };
  return createPost(new Request('https://x/api/posts', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), env);
}

// ---------- best time to post ----------
const GENERAL_HOURS = [12, 15, 19]; // widely reported good slots for short-form, used until there is enough of your own data
export async function bestTimes(env, info, niche, { cachedOnly = true } = {}) {
  const tz = TZ[niche.countries?.[0]] || 'America/New_York';
  const items = (await publishedItems(env, info, { cachedOnly })).filter((i) => now() - i.published > 2 * DAY && now() - i.published < 120 * DAY && i.views != null);
  // Normalise per account so a big account doesn't drown a small one
  const byAcc = {};
  for (const i of items) (byAcc[i.account.id] ||= []).push(i);
  const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23', weekday: 'short' });
  const hours = Array.from({ length: 24 }, () => []), days = {};
  for (const list of Object.values(byAcc)) {
    const m = median(list.map((i) => i.views));
    if (!m) continue;
    for (const i of list) {
      const parts = Object.fromEntries(hourFmt.formatToParts(new Date(i.published)).map((p) => [p.type, p.value]));
      const rel = Math.log2((i.views + 1) / (m + 1)); // >0 better than usual
      hours[+parts.hour % 24].push(rel);
      (days[parts.weekday] ||= []).push(rel);
    }
  }
  const scored = hours.map((v, h) => ({ hour: h, n: v.length, score: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }))
    .filter((x) => x.n >= 2).sort((a, b) => b.score - a.score);
  const enough = items.length >= 12 && scored.length >= 3;
  return {
    tz, samples: items.length, source: enough ? 'your-posts' : 'general',
    hours: enough ? scored.slice(0, 3).map((x) => ({ hour: x.hour, lift: +(2 ** x.score).toFixed(2), n: x.n })) : GENERAL_HOURS.map((h) => ({ hour: h, lift: null, n: 0 })),
    worst: enough ? scored.slice(-2).map((x) => ({ hour: x.hour, lift: +(2 ** x.score).toFixed(2), n: x.n })) : [],
    days: Object.entries(days).filter(([, v]) => v.length >= 2).map(([d, v]) => ({ day: d, lift: +(2 ** (v.reduce((a, b) => a + b, 0) / v.length)).toFixed(2), n: v.length })).sort((a, b) => b.lift - a.lift),
  };
}

// ---------- posting streak and goals ----------
const DEFAULT_GOALS = { youtube: 7, instagram: 7, facebook: 5 };
async function getGoals(env, info) {
  const g = await setting(env, `goals:${info.key}`, null);
  const plats = [...new Set(info.accounts.map((a) => a.platform))];
  return Object.fromEntries(plats.map((p) => [p, Math.max(0, Math.min(35, +(g?.[p] ?? DEFAULT_GOALS[p] ?? 3)))]));
}
export async function streak(env, info, niche) {
  const tz = TZ[niche.countries?.[0]] || 'America/New_York';
  const ids = info.accounts.map((a) => a.id);
  const days = {}; // ymd -> {platform: count}
  const add = (ts, p) => { const d = ymdIn(ts, tz); days[d] ||= {}; days[d][p] = (days[d][p] || 0) + 1; };
  const seen = new Set();
  if (ids.length) {
    const { results } = await env.DB.prepare(`SELECT t.platform, t.remote_id, t.updated_at FROM targets t WHERE t.status = 'published' AND t.updated_at > ? AND t.account_id IN (${ids.map(() => '?').join(',')})`)
      .bind(now() - 60 * DAY, ...ids).all();
    for (const r of results) { add(r.updated_at, r.platform); if (r.remote_id) seen.add(r.remote_id); }
  }
  for (const i of await publishedItems(env, info, { cachedOnly: true })) if (now() - i.published < 60 * DAY && !seen.has(i.id)) { add(i.published, i.platform); seen.add(i.id); }
  const today = ymdIn(now(), tz);
  let run = 0;
  for (let k = 0; k < 60; k++) {
    const d = ymdIn(now() - k * DAY, tz);
    if (days[d]) run++;
    else if (k === 0) continue; // today isn't over yet
    else break;
  }
  const goals = await getGoals(env, info);
  const week = {};
  for (let k = 0; k < 7; k++) for (const [p, n] of Object.entries(days[ymdIn(now() - k * DAY, tz)] || {})) week[p] = (week[p] || 0) + n;
  const last28 = Array.from({ length: 28 }, (_, k) => { const d = ymdIn(now() - (27 - k) * DAY, tz); return { date: d, posts: Object.values(days[d] || {}).reduce((a, b) => a + b, 0) }; });
  return { tz, today, streak: run, postedToday: !!days[today], goals, last7: week, last28 };
}
export async function goalsApi(request, env) {
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope);
  const goals = Object.fromEntries(PLATFORMS.filter((p) => b.goals?.[p] != null).map((p) => [p, Math.max(0, Math.min(35, Math.round(+b.goals[p] || 0)))]));
  await saveSetting(env, `goals:${info.key}`, goals);
  await env.DB.prepare('DELETE FROM cache WHERE key = ?').bind(`gs:${info.key}`).run();
  return json({ goals });
}
export async function rhythmApi(request, env) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, scopeParam(request));
  const niche = await getNiche(env, info.key);
  const [s, t] = await Promise.all([streak(env, info, niche), bestTimes(env, info, niche)]);
  return json({ streak: s, bestTimes: t });
}

// ---------- content calendar autopilot ----------
const calKey = (info) => `cal:${info.key}`;
async function calendar(env, info) {
  const cal = await setting(env, calKey(info), { slots: [] });
  cal.slots = (cal.slots || []).filter((s) => s.at > now() - 6 * HOUR).sort((a, b) => a.at - b.at);
  return cal;
}
/** Epoch ms for local wall-clock time `hour:00` on the date `d` days from today in `tz`. */
export function atLocal(tz, dayOffset, hour) {
  const base = now() + dayOffset * DAY;
  const ymd = ymdIn(base, tz);
  // Find the UTC instant whose local time in tz is ymd hour:00 (two passes handle DST)
  let guess = Date.parse(`${ymd}T${String(hour).padStart(2, '0')}:00:00Z`);
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    const local = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
    guess += Date.parse(`${ymd}T${String(hour).padStart(2, '0')}:00:00Z`) - local;
  }
  return guess;
}
export async function calendarApi(request, env, slotId) {
  await ensureAnalyticsTables(env);
  const m = request.method;
  const b = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? scopeParam(request) : b.scope);
  const cal = await calendar(env, info);
  if (m === 'GET') return json({ ...cal, scope: info.key });
  if (m === 'POST' && !slotId) {
    // Autopilot: build next 7 days of slots from your goals + best times, fill empty ones with your best saved ideas
    const niche = await getNiche(env, info.key);
    const [goals, times] = await Promise.all([getGoals(env, info), bestTimes(env, info, niche)]);
    const hours = times.hours.map((h) => h.hour);
    const tz = times.tz;
    const existing = new Set(cal.slots.map((s) => `${s.platform}|${ymdIn(s.at, tz)}`));
    let n = 0;
    for (const [platform, perWeek] of Object.entries(goals)) {
      if (!perWeek) continue;
      for (let k = 0; k < perWeek; k++) {
        const dayOff = Math.min(7, 1 + Math.floor((k * 7) / perWeek));
        const hour = hours[(k + PLATFORMS.indexOf(platform)) % hours.length];
        const at = atLocal(tz, dayOff, hour);
        if ((perWeek <= 7 && existing.has(`${platform}|${ymdIn(at, tz)}`)) || cal.slots.some((x) => x.platform === platform && x.at === at)) continue;
        cal.slots.push({ id: randomId(6), at, platform, ideaId: null, title: null });
        existing.add(`${platform}|${ymdIn(at, tz)}`);
        n++;
      }
    }
    // Fill empty slots with saved ideas (best potential first), matching the idea's platforms when it lists them
    const ideas = (await setting(env, 'ideas', [])).filter((i) => i.status === 'saved').sort((a, b) => (b.potential || 0) - (a.potential || 0));
    const usedIdeas = new Set(cal.slots.map((s) => s.ideaId).filter(Boolean));
    for (const s of cal.slots.sort((a, b) => a.at - b.at)) {
      if (s.ideaId) continue;
      const idea = ideas.find((i) => !usedIdeas.has(i.id) && (!i.platforms?.length || i.platforms.includes(s.platform)));
      if (!idea) continue;
      s.ideaId = idea.id; s.title = idea.title; usedIdeas.add(idea.id);
    }
    await saveSetting(env, calKey(info), cal);
    return json({ ...cal, added: n, tz, ideasLeft: ideas.length - usedIdeas.size });
  }
  const slot = cal.slots.find((s) => s.id === slotId);
  if (!slot) return err('Slot not found', 404);
  if (m === 'PATCH') {
    if (b.ideaId === null) { slot.ideaId = null; slot.title = null; }
    else if (b.ideaId) { const i = (await setting(env, 'ideas', [])).find((x) => x.id === b.ideaId); if (i) { slot.ideaId = i.id; slot.title = i.title; } }
    if (b.done != null) slot.done = !!b.done;
    await saveSetting(env, calKey(info), cal);
    return json({ slot });
  }
  if (m === 'DELETE') {
    cal.slots = cal.slots.filter((s) => s.id !== slotId);
    await saveSetting(env, calKey(info), cal);
    return json({ ok: true });
  }
  return err('Not found', 404);
}

// ---------- script writer ----------
export async function scriptApi(request, env) {
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope);
  const niche = await getNiche(env, info.key);
  const lang = LANGUAGES[b.language] || LANGUAGES[niche.language] || 'English';
  const long = b.format === 'long';
  const secs = Math.max(15, Math.min(long ? 1200 : 170, +b.seconds || (long ? 480 : 45)));
  const topic = [b.title && `Title: ${b.title}`, b.hook && `Planned hook: ${b.hook}`, b.angle && `Angle: ${b.angle}`, b.topic && `Topic: ${b.topic}`].filter(Boolean).join('\n').slice(0, 1500);
  if (!topic) return err('Give the script a title or topic');
  try {
    const out = await groqJson(env,
      'You write retention-first scripts for faceless narrated videos. Every line earns the next second. You answer with valid JSON only.',
      `${topic}\nChannel niche: ${niche.keywords.join(', ') || 'general'}${niche.about ? ` (${niche.about})` : ''}\n` +
      `Format: ${long ? 'long horizontal YouTube video' : 'vertical Short / Reel'}, about ${secs} seconds of narration (about ${Math.round(secs * 2.5)} words).\n` +
      `Write the narration in ${lang}; write visual and sound notes in English.\n` +
      `Rules: the first 10 seconds are an extremely strong hook (shocking fact, question or visual tease; no greeting, no "in this video"). ` +
      `${long ? 'Re-hook every 30-45 seconds with an open loop.' : 'A new beat every 2-4 seconds; plant an open loop early and pay it off near the end.'} ` +
      `End with a loop back to the start or a one-line comment prompt, never "like and subscribe". Facts must be accurate; mark speculation as speculation. ` +
      `Each beat has narration (voice), what is on screen (visual) and a sound note (music or SFX hit, e.g. whoosh, bass drop, riser, silence).\n` +
      `Reply as {"title":"","hook":"","beats":[{"time":"0:00-0:03","voice":"","visual":"","sound":""}],"ending":"","voiceover":"full narration as one block, exactly the voice lines in order","music":"one line on the background music mood and tempo","retentionTips":["",""],"hashtags":["#"]}`,
      { maxTokens: long ? 3500 : 2200, temperature: 0.75 });
    const script = {
      title: String(out.title || b.title || '').slice(0, 100), hook: String(out.hook || '').slice(0, 400),
      beats: (out.beats || []).slice(0, 60).map((x) => ({ time: String(x.time || ''), voice: String(x.voice || ''), visual: String(x.visual || ''), sound: String(x.sound || '') })),
      ending: String(out.ending || ''), voiceover: String(out.voiceover || (out.beats || []).map((x) => x.voice).join(' ')),
      music: String(out.music || ''), retentionTips: (out.retentionTips || []).slice(0, 5).map(String),
      hashtags: (out.hashtags || []).map((h) => '#' + String(h).replace(/^#+/, '').replace(/\s+/g, '')).filter((h) => h.length > 1).slice(0, 10),
      format: long ? 'long' : 'short', seconds: secs, language: lang, createdAt: now(),
    };
    if (b.ideaId) {
      const ideas = await setting(env, 'ideas', []);
      const i = ideas.find((x) => x.id === b.ideaId);
      if (i) { i.script = script; if (i.status === 'saved') i.status = 'making'; await saveSetting(env, 'ideas', ideas); }
    }
    return json({ script });
  } catch (e) {
    return err(e.status === 400 ? e.message : `The script writer failed: ${e.message}`, e.status === 400 ? 400 : 502);
  }
}

// ---------- competitor watch ----------
const compKey = (info) => `comp:${info.key}`;
async function ytAuth(env, info) {
  const yt = info.accounts.find((a) => a.platform === 'youtube') || (await listAccounts(env)).find((a) => a.platform === 'youtube');
  if (!yt) throw Object.assign(new Error('Connect a YouTube channel first: competitor watch reads YouTube with it.'), { status: 400 });
  const full = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(yt.id).first();
  const token = await googleAccessToken(env, full);
  return (path, params) => fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
}
function parseChannelInput(q) {
  const s = String(q || '').trim();
  const id = s.match(/(UC[\w-]{22})/);
  if (id) return { id: id[1] };
  const h = s.match(/@([\w.\-·]+)/) || s.match(/^([\w.\-]{3,30})$/);
  return h ? { forHandle: '@' + h[1] } : null;
}
export async function competitorsApi(request, env, channelId) {
  await ensureAnalyticsTables(env);
  const m = request.method;
  const b = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? scopeParam(request) : b.scope ?? scopeParam(request));
  let list = await setting(env, compKey(info), []);
  if (m === 'GET') return json(await competitorWatch(env, info, list, new URL(request.url).searchParams.get('fresh') === '1'));
  if (m === 'POST') {
    const q = parseChannelInput(b.channel);
    if (!q) return err('Paste a YouTube channel link, @handle or channel ID');
    if (list.length >= 10) return err('You can watch up to 10 channels per brand. Remove one first.');
    try {
      const yt = await ytAuth(env, info);
      const r = await yt('channels', { part: 'snippet,statistics,contentDetails', ...q });
      const ch = r.items?.[0];
      if (!ch) return err('YouTube found no channel for that. Check the link or @handle.');
      if (list.some((x) => x.id === ch.id)) return err('Already watching that channel');
      list.push({ id: ch.id, title: ch.snippet.title, thumb: ch.snippet.thumbnails?.default?.url, subs: ch.statistics.hiddenSubscriberCount ? null : +ch.statistics.subscriberCount, uploads: ch.contentDetails.relatedPlaylists.uploads, handle: ch.snippet.customUrl || null });
      await saveSetting(env, compKey(info), list);
      await env.DB.prepare('DELETE FROM cache WHERE key = ?').bind(`gc:${info.key}`).run();
      return json({ channel: list.at(-1) });
    } catch (e) { return err(String(e.message).replace(/^\d{3} /, ''), e.status === 400 ? 400 : 502); }
  }
  if (m === 'DELETE' && channelId) {
    list = list.filter((x) => x.id !== channelId);
    await saveSetting(env, compKey(info), list);
    await env.DB.prepare('DELETE FROM cache WHERE key = ?').bind(`gc:${info.key}`).run();
    return json({ ok: true });
  }
  return err('Not found', 404);
}
export async function competitorWatch(env, info, list, fresh = false) {
  if (!list?.length) return { channels: [], alerts: [] };
  const key = `gc:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && !fresh) return c.value;
  try {
    const yt = await ytAuth(env, info);
    const channels = [], alerts = [];
    for (const ch of list.slice(0, 10)) {
      try {
        const pl = await yt('playlistItems', { part: 'contentDetails', playlistId: ch.uploads, maxResults: '15' });
        const ids = (pl.items || []).map((x) => x.contentDetails.videoId);
        if (!ids.length) { channels.push({ ...ch, recent: [] }); continue; }
        const vids = ((await yt('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') })).items || []).map((v) => {
          const d = String(v.contentDetails.duration).match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
          const secs = (+d[1] || 0) * 3600 + (+d[2] || 0) * 60 + (+d[3] || 0);
          return { id: v.id, title: v.snippet.title, published: v.snippet.publishedAt, views: +v.statistics.viewCount || 0, thumb: v.snippet.thumbnails?.medium?.url, format: secs <= 180 ? 'Short' : 'Video', url: secs <= 180 ? `https://youtube.com/shorts/${v.id}` : `https://youtu.be/${v.id}` };
        });
        const base = median(vids.filter((v) => now() - Date.parse(v.published) > 2 * DAY).map((v) => v.views)) || median(vids.map((v) => v.views)) || 1;
        for (const v of vids) {
          v.ratio = +(v.views / base).toFixed(1);
          const age = now() - Date.parse(v.published);
          if (age < 10 * DAY && v.ratio >= 2) alerts.push({ ...v, channel: ch.title, channelId: ch.id, typical: Math.round(base), ageHours: Math.round(age / HOUR) });
        }
        channels.push({ ...ch, typical: Math.round(base), recent: vids.slice(0, 5), lastUpload: vids[0]?.published || null, perWeek: +(vids.filter((v) => now() - Date.parse(v.published) < 28 * DAY).length / 4).toFixed(1) });
      } catch (e) { channels.push({ ...ch, recent: [], error: String(e.message).replace(/^\d{3} /, '').slice(0, 160) }); }
    }
    const value = { channels, alerts: alerts.sort((a, b) => b.ratio - a.ratio).slice(0, 15), fetchedAt: now() };
    await cacheSet(env, key, value, 6 * HOUR);
    return value;
  } catch (e) {
    if (c) return { ...c.value, stale: true, note: e.message };
    return { channels: list.map((x) => ({ ...x, recent: [] })), alerts: [], note: String(e.message).replace(/^\d{3} /, '') };
  }
}

// ---------- keyword + hashtag finder ----------
const MODIFIERS = ['', 'why ', 'how ', 'what ', 'the ', ' facts', ' explained', ' theory'];
export async function keywordsApi(request, env) {
  await ensureAnalyticsTables(env);
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const niche = await getNiche(env, info.key);
  const q = String(url.searchParams.get('q') || niche.keywords[0] || '').trim().slice(0, 60);
  if (!q) return err('Type a topic, or set your niche in Grow first');
  const lang = niche.language || 'en';
  const key = `gk:${lang}:${q.toLowerCase()}`;
  const c = await cacheGet(env, key);
  let suggestions = c?.fresh ? c.value : null;
  if (!suggestions) {
    const seen = new Map();
    await Promise.all(MODIFIERS.map(async (mod, rank) => {
      const query = mod.startsWith(' ') ? q + mod : mod + q;
      try {
        const res = await fetch(`https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=${lang}&q=${encodeURIComponent(query)}`);
        const data = await res.json();
        (data[1] || []).forEach((s, i) => { const k = String(s).toLowerCase(); if (!seen.has(k)) seen.set(k, { phrase: String(s), rank: rank * 10 + i, via: mod.trim() || 'direct' }); });
      } catch {}
    }));
    suggestions = [...seen.values()].sort((a, b) => a.rank - b.rank).slice(0, 60);
    if (suggestions.length) await cacheSet(env, key, suggestions, DAY);
  }
  // Tags and hashtags that breakout videos in this niche actually use
  const br = await breakouts(env, info, niche);
  const count = (arr) => { const m = new Map(); for (const t of arr) { const k = t.toLowerCase(); m.set(k, { tag: t, n: (m.get(k)?.n || 0) + 1 }); } return [...m.values()].sort((a, b) => b.n - a.n); };
  const vids = br.videos || [];
  return json({
    q, suggestions,
    questions: suggestions.filter((s) => /^(why|how|what|who|when|where|is|are|can|did|does)\b/i.test(s.phrase)).slice(0, 15),
    tags: count(vids.flatMap((v) => v.tags || [])).slice(0, 25),
    hashtags: count(vids.flatMap((v) => v.hashtags || [])).slice(0, 20),
    fromVideos: vids.length,
  });
}

// ---------- weekly report ----------
export async function weeklyReport(env, scope = 'all', { store = true } = {}) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, scope);
  const niche = await getNiche(env, info.key);
  const ids = info.key === 'all' ? null : info.accounts.map((a) => a.id);
  const [o, w, s, comp, plan] = await Promise.all([
    overview(env, { days: 7, accountIds: ids, liveLimit: 0 }),
    winners(env, info, { cachedOnly: true }).catch(() => ({ winners: [] })),
    streak(env, info, niche),
    cacheGet(env, `gc:${info.key}`),
    cacheGet(env, `gp:${info.key}`),
  ]);
  const k = o.kpis;
  const rep = {
    scope: info.key, label: info.label, generatedAt: now(), period: `${o.dates[0]} to ${o.dates.at(-1)}`,
    kpis: { views: k.views, newFollowers: k.newFollowers, engagements: k.engagements, watchMinutes: k.watchMinutes },
    followers: o.road?.total ?? null, perDay: o.road?.perDay ?? null, needed12: o.road?.targets?.find((t) => t.months === 12)?.perDay ?? null,
    accounts: o.accounts.map((a) => ({ name: a.name, platform: a.platform, followers: a.followers, views: a.totals?.views ?? null, prevViews: a.prevTotals?.views ?? null, newFollowers: a.totals?.newFollowers ?? null })),
    winners: (w.winners || []).slice(0, 3).map((x) => ({ title: x.title, account: x.account, ratio: x.ratio, views: x.views, url: x.url })),
    streak: { days: s.streak, last7: s.last7, goals: s.goals },
    competitorAlerts: (comp?.value?.alerts || []).slice(0, 3).map((a) => ({ title: a.title, channel: a.channel, ratio: a.ratio, url: a.url })),
    moves: (plan?.value?.moves || []).slice(0, 3),
  };
  try {
    const out = await groqJson(env, 'You write a short weekly growth note for a creator. Only use the numbers given. Valid JSON only.',
      `Week data JSON:\n${JSON.stringify(rep).slice(0, 9000)}\n\nWrite {"headline": one sentence on how the week went with the key number, "summary": 2-3 sentences: what worked, what slipped, the single focus for next week}.`,
      { maxTokens: 400, temperature: 0.5 });
    rep.headline = String(out.headline || ''); rep.summary = String(out.summary || '');
  } catch {}
  if (store) await saveSetting(env, `report:${info.key}`, rep);
  return rep;
}
export async function reportApi(request, env) {
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const existing = await setting(env, `report:${info.key}`, null);
  if (existing && url.searchParams.get('fresh') !== '1') return json(existing);
  return json(await weeklyReport(env, url.searchParams.get('scope') || 'all'));
}
/** Monday morning job: one report for all accounts and one per brand; optional Telegram delivery. */
export async function mondayReports(env) {
  const { getBrands } = await import('./brands.js');
  const scopes = ['all', ...(await getBrands(env)).map((b) => `brand:${b.id}`)].slice(0, 6);
  const reports = [];
  for (const s of scopes) { try { reports.push(await weeklyReport(env, s)); } catch (e) { console.error('weekly report', s, e); } }
  // The Telegram secrets belong to the owner: other users' alerts never go there
  if (!env.TENANT && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const fmt = (n) => (n == null ? '–' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
    const text = reports.map((r) => `*${r.label}*\n${r.headline || ''}\nViews ${fmt(r.kpis.views?.value)} · New followers ${fmt(r.kpis.newFollowers?.value)} · Streak ${r.streak.days} days\n${r.summary || ''}`).join('\n\n');
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `LaunchPad weekly report\n\n${text}`.slice(0, 4000), parse_mode: 'Markdown', disable_web_page_preview: true }),
    }).catch(() => {});
  }
}
