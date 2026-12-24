// Grow: trend radar, niche breakout videos and an AI growth plan aimed at 1M followers.
//
// Sources (all free, no extra keys):
//  - Google Trends "Trending now" public RSS feed per country (the official Trends API is invite-only).
//  - YouTube Data API search for videos in your niche that beat their channel's size (quota-safe, cached 12 h).
//  - Your own stored analytics (top content, retention, traffic, Road to 1M).
//  - Groq turns all of it into scored ideas with hooks, today's moves and a weekly cadence.
import { groqJson } from './ai.js';
import { ensureAnalyticsTables, overview } from './analytics.js';
import { getBrands } from './brands.js';
import { listAccounts, now } from './db.js';
import { googleAccessToken } from './oauth.js';
import { err, json, parseApi, randomId, readJson } from './util.js';

const HOUR = 3600_000, DAY = 24 * HOUR;
const TREND_TTL = 2 * HOUR;
const BREAKOUT_TTL = 12 * HOUR;
const PLAN_TTL = 12 * HOUR;
const MAX_KEYWORDS = 4; // each keyword costs 100 YouTube quota units per refresh

export const COUNTRIES = { US: 'United States', IN: 'India', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia', DE: 'Germany', BD: 'Bangladesh', PH: 'Philippines', NG: 'Nigeria', PK: 'Pakistan', AE: 'UAE', SG: 'Singapore' };
export const LANGUAGES = { en: 'English', bn: 'Bengali', hi: 'Hindi', de: 'German', es: 'Spanish', fr: 'French', pt: 'Portuguese', ar: 'Arabic' };

// ---------- small storage helpers (shared D1 cache table) ----------
export async function cacheGet(env, key) {
  const row = await env.DB.prepare('SELECT value, expires FROM cache WHERE key = ?').bind(key).first();
  if (!row) return null;
  try { return { value: JSON.parse(row.value), fresh: row.expires > now() }; } catch { return null; }
}
export async function cacheSet(env, key, value, ttl) {
  await env.DB.prepare('INSERT INTO cache (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires')
    .bind(key, JSON.stringify(value), now() + ttl).run();
}
export async function setting(env, key, fallback) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  try { return row?.value ? JSON.parse(row.value) : fallback; } catch { return fallback; }
}
export async function saveSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}

// ---------- scope + niche ----------
/** scope string from the app: "all" | "brand:<id>" | "account:<id>" */
export async function scopeInfo(env, scope) {
  const accounts = await listAccounts(env);
  const s = String(scope || 'all');
  if (s.startsWith('brand:')) {
    const id = s.slice(6);
    const brand = (await getBrands(env)).find((b) => b.id === id);
    return { key: s, label: brand?.name || 'Brand', accounts: accounts.filter((a) => a.meta?.brandId === id) };
  }
  if (s.startsWith('account:')) {
    const a = accounts.find((x) => x.id === s.slice(8));
    // An account inside a brand shares the brand's niche
    if (a?.meta?.brandId) {
      const brand = (await getBrands(env)).find((b) => b.id === a.meta.brandId);
      if (brand) return { key: `brand:${brand.id}`, label: a.name, accounts: [a] };
    }
    return { key: s, label: a?.name || 'Account', accounts: a ? [a] : [] };
  }
  return { key: 'all', label: 'All accounts', accounts };
}

const DEFAULT_NICHE = { keywords: [], countries: ['US'], language: 'en', about: '' };
export async function getNiche(env, key) {
  const own = await setting(env, `niche:${key}`, null);
  if (own) return { ...DEFAULT_NICHE, ...own, inherited: false };
  const all = key !== 'all' ? await setting(env, 'niche:all', null) : null;
  return { ...DEFAULT_NICHE, ...(all || {}), inherited: !!all };
}
const cleanList = (arr, n, len = 40) => [...new Set((Array.isArray(arr) ? arr : String(arr || '').split(','))
  .map((x) => String(x).trim().replace(/\s+/g, ' ').slice(0, len)).filter(Boolean))].slice(0, n);

export async function nicheApi(request, env) {
  const url = new URL(request.url);
  if (request.method === 'GET') {
    const info = await scopeInfo(env, url.searchParams.get('scope'));
    return json({ scope: info.key, label: info.label, niche: await getNiche(env, info.key), countries: COUNTRIES, languages: LANGUAGES });
  }
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope);
  const niche = {
    keywords: cleanList(b.keywords, 8),
    countries: cleanList(b.countries, 3, 2).map((c) => c.toUpperCase()).filter((c) => COUNTRIES[c]),
    language: LANGUAGES[b.language] ? b.language : 'en',
    about: String(b.about || '').trim().slice(0, 300),
  };
  if (!niche.keywords.length) return err('Add at least one niche keyword, like "space" or "unsolved mysteries".');
  if (!niche.countries.length) niche.countries = ['US'];
  await saveSetting(env, `niche:${info.key}`, niche);
  // New niche: drop the old breakouts and plan so the next load is about the new niche
  await env.DB.prepare('DELETE FROM cache WHERE key IN (?, ?)').bind(`gb:${info.key}`, `gp:${info.key}`).run();
  return json({ ok: true, niche });
}

/** Suggest niche keywords from the scope's own best content. */
export async function nicheSuggest(request, env) {
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope);
  await ensureAnalyticsTables(env);
  const o = await overview(env, { days: 90, accountIds: info.key === 'all' ? null : info.accounts.map((a) => a.id), liveLimit: 0 });
  const titles = o.top.slice(0, 12).map((t) => t.title).filter(Boolean);
  const names = info.accounts.map((a) => a.name).join(', ');
  const countries = (o.audience?.countries || []).slice(0, 3).map((c) => c.code).filter((c) => COUNTRIES[c]);
  try {
    const out = await groqJson(env, 'You classify content channels. Answer with valid JSON only.',
      `Channel names: ${names || 'unknown'}\nTheir best recent titles:\n${titles.map((t) => '- ' + t).join('\n') || '(none yet)'}\n\n` +
      `Give 4 to 6 short English niche keywords (1 to 3 words each) that a viewer would search, the main language of the titles as an ISO 639-1 code, and a one-sentence description of the channel. ` +
      `Reply as {"keywords":["..."],"language":"en","about":"..."}`, { maxTokens: 300, temperature: 0.3 });
    return json({
      keywords: cleanList(out.keywords, 6),
      language: LANGUAGES[out.language] ? out.language : 'en',
      about: String(out.about || '').slice(0, 300),
      countries: countries.length ? countries : ['US'],
    });
  } catch (e) {
    return err(e.status === 400 ? e.message : `Couldn't suggest a niche: ${e.message}`, e.status === 400 ? 400 : 502);
  }
}

// ---------- Google Trends: trending now ----------
const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();
const tag = (xml, name) => decode((xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1]);

const trafficToNum = (t) => { const m = String(t || '').replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i); return m ? +m[1] * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1) : 0; };
export function parseTrendsRss(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const news = [...it.matchAll(/<ht:news_item>([\s\S]*?)<\/ht:news_item>/g)].map((n) => ({
      title: tag(n[1], 'ht:news_item_title'), url: tag(n[1], 'ht:news_item_url'), source: tag(n[1], 'ht:news_item_source'),
    })).filter((n) => n.title).slice(0, 3);
    const traffic = tag(it, 'ht:approx_traffic');
    items.push({
      title: tag(it, 'title'),
      traffic,
      trafficNum: trafficToNum(traffic),
      published: Date.parse(tag(it, 'pubDate')) || null,
      picture: tag(it, 'ht:picture') || null,
      news,
    });
  }
  return items.filter((i) => i.title);
}

export async function trendingNow(env, geo) {
  const key = `gt:${geo}`;
  const c = await cacheGet(env, key);
  if (c?.fresh) return c.value;
  try {
    const res = await fetch(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`, { headers: { 'user-agent': 'Mozilla/5.0 LaunchPad', accept: 'application/rss+xml,text/xml' } });
    if (!res.ok) throw new Error(`Google Trends answered ${res.status}`);
    const value = { geo, items: parseTrendsRss(await res.text()), fetchedAt: now() };
    if (!value.items.length) throw new Error('Google Trends sent an empty list');
    await cacheSet(env, key, value, TREND_TTL);
    return value;
  } catch (e) {
    if (c) return { ...c.value, stale: true };
    return { geo, items: [], error: e.message, fetchedAt: now() };
  }
}

const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
function matchScore(item, keywords) {
  const hay = new Set(words([item.title, ...item.news.map((n) => n.title)].join(' ')));
  let hits = 0;
  for (const k of keywords) {
    const kw = words(k);
    if (kw.length && kw.every((w) => hay.has(w) || [...hay].some((h) => h.startsWith(w)))) hits++;
  }
  return hits;
}

export async function trendsApi(request, env) {
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const niche = await getNiche(env, info.key);
  await ensureAnalyticsTables(env);
  const feeds = await Promise.all(niche.countries.map((g) => trendingNow(env, g)));
  return json({ niche, feeds: feeds.map((f) => ({ ...f, items: f.items.map((i) => ({ ...i, match: matchScore(i, niche.keywords) })) })) });
}

// ---------- YouTube: breakout videos in your niche ----------
const isoDur = (d) => { const m = String(d || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || []; return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0); };

export async function breakouts(env, info, niche, fresh = false) {
  const key = `gb:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && !fresh) return c.value;
  if (!niche.keywords.length) return { videos: [], note: 'Set your niche keywords to find breakout videos.' };
  const yt = info.accounts.find((a) => a.platform === 'youtube') || (await listAccounts(env)).find((a) => a.platform === 'youtube');
  if (!yt) return { videos: [], note: 'Connect a YouTube channel to find breakout videos in your niche.' };
  try {
    const full = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(yt.id).first();
    const token = await googleAccessToken(env, full);
    const api = (path, params) => fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
    const after = new Date(now() - 14 * DAY).toISOString();
    const geo = niche.countries[0] || 'US';
    const found = new Map();
    for (const q of niche.keywords.slice(0, MAX_KEYWORDS)) {
      const r = await api('search', { part: 'snippet', q, type: 'video', order: 'viewCount', publishedAfter: after, maxResults: '12', regionCode: geo, relevanceLanguage: niche.language, safeSearch: 'moderate' });
      for (const it of r.items || []) if (it.id?.videoId && !found.has(it.id.videoId)) found.set(it.id.videoId, q);
    }
    const ids = [...found.keys()].slice(0, 50);
    if (!ids.length) return { videos: [], note: 'YouTube found nothing new for these keywords in the last 14 days.' };
    const vids = (await api('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: '50' })).items || [];
    const chIds = [...new Set(vids.map((v) => v.snippet.channelId))].slice(0, 50);
    const chans = Object.fromEntries(((await api('channels', { part: 'statistics', id: chIds.join(','), maxResults: '50' })).items || [])
      .map((ch) => [ch.id, ch.statistics.hiddenSubscriberCount ? null : +ch.statistics.subscriberCount || 0]));
    const mine = new Set((await listAccounts(env)).filter((a) => a.platform === 'youtube').map((a) => a.external_id));
    const videos = vids.filter((v) => !mine.has(v.snippet.channelId)).map((v) => {
      const views = +v.statistics.viewCount || 0;
      const subs = chans[v.snippet.channelId];
      const hours = Math.max(1, (now() - Date.parse(v.snippet.publishedAt)) / HOUR);
      const dur = isoDur(v.contentDetails.duration);
      return {
        id: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, channelSubs: subs,
        thumb: v.snippet.thumbnails?.medium?.url || v.snippet.thumbnails?.default?.url,
        url: `https://www.youtube.com/${dur <= 180 ? 'shorts/' : 'watch?v='}${v.id}`,
        published: v.snippet.publishedAt, views, likes: +v.statistics.likeCount || 0, comments: +v.statistics.commentCount || 0,
        format: dur <= 180 ? 'Short' : 'Video', durationSec: dur, keyword: found.get(v.id),
        tags: (v.snippet.tags || []).slice(0, 25),
        hashtags: [...new Set((String(v.snippet.description || '') + ' ' + v.snippet.title).match(/#[\p{L}\p{N}_]+/gu) || [])].slice(0, 15),
        viewsPerHour: Math.round(views / hours),
        outlier: subs ? +(views / Math.max(subs, 500)).toFixed(1) : null,
      };
    })
      // Breakout = many views for the channel's size, and fast
      .map((v) => ({ ...v, score: Math.log10(v.views + 10) * (v.outlier != null ? Math.min(3, 1 + Math.log10(1 + v.outlier)) : 1.2) }))
      .filter((v) => v.views >= 1000)
      .sort((a, b) => b.score - a.score).slice(0, 20);
    const value = { videos, geo, keywords: niche.keywords.slice(0, MAX_KEYWORDS), fetchedAt: now() };
    await cacheSet(env, key, value, BREAKOUT_TTL);
    return value;
  } catch (e) {
    const msg = /quota/i.test(e.message) ? 'YouTube\'s daily search allowance is used up. Breakouts refresh tomorrow.' : `Couldn't search YouTube: ${String(e.message).replace(/^\d{3} /, '')}`;
    if (c) return { ...c.value, stale: true, note: msg };
    return { videos: [], note: msg };
  }
}

export async function breakoutsApi(request, env) {
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  await ensureAnalyticsTables(env);
  return json(await breakouts(env, info, await getNiche(env, info.key), url.searchParams.get('fresh') === '1'));
}

// ---------- AI growth plan ----------
const PLATFORMS = ['youtube', 'facebook', 'instagram'];
const clamp = (n, a, b) => Math.max(a, Math.min(b, Math.round(+n || 0)));

export async function buildPlan(env, scope, fresh = false) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, scope);
  const key = `gp:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && !fresh) return { ...c.value, stored: true };

  const niche = await getNiche(env, info.key);
  if (!niche.keywords.length) return { needsNiche: true, scope: info.key, label: info.label };

  const ids = info.key === 'all' ? null : info.accounts.map((a) => a.id);
  const [o, feeds, br] = await Promise.all([
    overview(env, { days: 28, accountIds: ids, liveLimit: 0 }),
    Promise.all(niche.countries.map((g) => trendingNow(env, g))),
    breakouts(env, info, niche),
  ]);

  const trends = feeds.flatMap((f) => f.items.map((i) => ({ ...i, geo: f.geo, match: matchScore(i, niche.keywords) })))
    .sort((a, b) => b.match - a.match || b.trafficNum - a.trafficNum);
  const platforms = [...new Set(info.accounts.map((a) => a.platform))];
  const road = o.road;
  const avgView = o.top.filter((t) => t.avgViewPct != null);
  const evidence = {
    niche: { keywords: niche.keywords, about: niche.about, countries: niche.countries.map((c2) => COUNTRIES[c2]), language: LANGUAGES[niche.language] },
    platforms,
    last28Days: { views: o.kpis.views?.value, newFollowers: o.kpis.newFollowers?.value, engagements: o.kpis.engagements?.value, previousViews: o.kpis.views?.prev },
    followers: road?.total, followersNeededPerDayFor1MIn12Months: road?.targets?.find((t) => t.months === 12)?.perDay, currentFollowersPerDay: road?.perDay != null ? Math.round(road.perDay) : null,
    accounts: o.accounts.map((a) => ({ name: a.name, platform: a.platform, followers: a.followers, views28d: a.totals?.views ?? null })),
    myTopContent: o.top.slice(0, 8).map((t) => ({ title: t.title, platform: t.platform, format: t.format, views: t.views, avgViewPct: t.avgViewPct ?? undefined, subsGained: t.newFollowers ?? undefined })),
    averageViewPercentOfTop: avgView.length ? Math.round(avgView.reduce((s, t) => s + t.avgViewPct, 0) / avgView.length) : null,
    trafficSources: o.audience?.traffic?.slice(0, 5), topCountries: o.audience?.countries?.slice(0, 5),
    googleTrendingNow: trends.slice(0, 25).map((t) => ({ search: t.title, traffic: t.traffic, country: t.geo, matchesNiche: t.match > 0, news: t.news[0]?.title })),
    breakoutVideosInNiche: (br.videos || []).slice(0, 12).map((v) => ({ title: v.title, channelSubs: v.channelSubs, views: v.views, timesChannelSize: v.outlier, format: v.format, viewsPerHour: v.viewsPerHour })),
  };

  const langName = LANGUAGES[niche.language] || 'English';
  const system = 'You are the head of growth for a faceless content brand trying to reach 1 million followers. You are blunt, specific and only use the evidence given. You answer with valid JSON only.';
  const prompt = `Evidence JSON:\n${JSON.stringify(evidence).slice(0, 14000)}\n\n` +
    `House rules for every video idea: the first 10 seconds must be an extremely strong hook (a shocking fact, a question or a visual tease, never a slow intro). Faceless format: narration over visuals. Stay factual; label speculation as speculation.\n` +
    `Write titles and hooks in ${langName}. Everything else in plain English.\n\n` +
    `Tasks:\n` +
    `1. "diagnosis": one sentence on the single biggest thing holding growth back, citing a number.\n` +
    `2. "moves": exactly 3 things to do today, most impactful first. Each {"title": short imperative, "detail": one or two sentences citing evidence, "platform": one of ${JSON.stringify(platforms.length ? platforms : PLATFORMS)} or "all"}.\n` +
    `3. "ideas": 8 video ideas. Mix: at least 2 riding a Google trending search that can honestly connect to the niche (skip trends that can't), at least 3 modelled on breakout videos (new angle, never a copy), at least 2 doubling down on my own best performers. Each {"title": max 70 chars, "hook": the exact first line spoken in the first 10 seconds, "format": "short" or "long", "platforms": subset of ${JSON.stringify(platforms.length ? platforms : PLATFORMS)}, "angle": what makes it different in one sentence, "why": the evidence in one sentence with a number, "source": "trend" | "breakout" | "my-hit" | "evergreen", "sourceRef": the exact trend search or video title it builds on, "potential": 1-100, "effort": "low" | "medium" | "high"}.\n` +
    `   Score potential strictly: 80+ only when a breakout or trend proves demand right now AND it fits my best format; 50-79 good evidence; below 50 speculative.\n` +
    `4. "cadence": per platform {"platform","perWeek": number,"format","bestFor": one sentence}. Base it on reaching 1M: be ambitious but sustainable for one creator using AI tools.\n` +
    `5. "watch": 3 to 6 rising topics or keywords from the evidence worth watching this week.\n` +
    `Reply exactly as {"diagnosis":"","moves":[],"ideas":[],"cadence":[],"watch":[]}`;

  let out;
  try { out = await groqJson(env, system, prompt, { maxTokens: 3500, temperature: 0.7 }); }
  catch (e) { return { error: e.status === 400 ? e.message : `The AI planner failed: ${e.message}`, scope: info.key, label: info.label, niche }; }

  const brTitles = new Map((br.videos || []).map((v) => [v.title.toLowerCase(), v]));
  const trTitles = new Map(trends.map((t) => [t.title.toLowerCase(), t]));
  const ideas = (out.ideas || []).slice(0, 10).map((i) => {
    const ref = String(i.sourceRef || '').trim();
    const linked = brTitles.get(ref.toLowerCase()) || trTitles.get(ref.toLowerCase()) || null;
    return {
      id: randomId(8),
      title: String(i.title || '').replace(/^["“]|["”]$/g, '').slice(0, 100),
      hook: String(i.hook || '').slice(0, 300),
      format: i.format === 'long' ? 'long' : 'short',
      platforms: (Array.isArray(i.platforms) ? i.platforms : []).filter((p) => PLATFORMS.includes(p)),
      angle: String(i.angle || '').slice(0, 300),
      why: String(i.why || '').slice(0, 300),
      source: ['trend', 'breakout', 'my-hit', 'evergreen'].includes(i.source) ? i.source : 'evergreen',
      sourceRef: ref.slice(0, 160),
      sourceUrl: linked?.url || linked?.news?.[0]?.url || null,
      potential: clamp(i.potential, 1, 100),
      effort: ['low', 'medium', 'high'].includes(i.effort) ? i.effort : 'medium',
    };
  }).filter((i) => i.title).sort((a, b) => b.potential - a.potential);

  const plan = {
    scope: info.key, label: info.label, niche, generatedAt: now(),
    diagnosis: String(out.diagnosis || '').slice(0, 400),
    moves: (out.moves || []).slice(0, 3).map((m) => ({ title: String(m.title || '').slice(0, 120), detail: String(m.detail || '').slice(0, 400), platform: String(m.platform || 'all') })),
    ideas,
    cadence: (out.cadence || []).filter((x) => PLATFORMS.includes(x.platform)).map((x) => ({ platform: x.platform, perWeek: clamp(x.perWeek, 1, 35), format: String(x.format || '').slice(0, 60), bestFor: String(x.bestFor || '').slice(0, 200) })),
    watch: cleanList(out.watch, 6, 60),
    road: road ? { total: road.total, perDay: road.perDay, needed12: road.targets?.find((t) => t.months === 12)?.perDay } : null,
    sources: { trends: feeds.map((f) => ({ geo: f.geo, count: f.items.length, error: f.error || null })), breakouts: (br.videos || []).length, breakoutNote: br.note || null },
  };
  await cacheSet(env, key, plan, PLAN_TTL);
  return plan;
}

export async function planApi(request, env) {
  const url = new URL(request.url);
  const plan = await buildPlan(env, url.searchParams.get('scope'), url.searchParams.get('fresh') === '1');
  if (plan.error) return err(plan.error, 502);
  return json(plan);
}

// ---------- idea bank ----------
export async function ideasApi(request, env, id) {
  let ideas = await setting(env, 'ideas', []);
  const m = request.method;
  if (!id && m === 'GET') return json({ ideas });
  if (!id && m === 'POST') {
    const b = await readJson(request);
    if (!String(b.title || '').trim()) return err('An idea needs a title');
    const idea = {
      id: randomId(8), title: String(b.title).slice(0, 100), hook: String(b.hook || '').slice(0, 300), format: b.format === 'long' ? 'long' : 'short',
      platforms: (b.platforms || []).filter((p) => PLATFORMS.includes(p)), angle: String(b.angle || '').slice(0, 300), why: String(b.why || '').slice(0, 300),
      potential: b.potential != null ? clamp(b.potential, 1, 100) : null, scope: String(b.scope || 'all'), status: 'saved', savedAt: now(),
    };
    ideas = [idea, ...ideas.filter((x) => x.title !== idea.title)].slice(0, 200);
    await saveSetting(env, 'ideas', ideas);
    return json({ idea });
  }
  const idea = ideas.find((x) => x.id === id);
  if (!idea) return err('Idea not found', 404);
  if (m === 'PATCH') {
    const b = await readJson(request);
    if (['saved', 'making', 'posted'].includes(b.status)) idea.status = b.status;
    await saveSetting(env, 'ideas', ideas);
    return json({ idea });
  }
  if (m === 'DELETE') {
    await saveSetting(env, 'ideas', ideas.filter((x) => x.id !== id));
    return json({ ok: true });
  }
  return err('Not found', 404);
}

// ---------- for MCP ----------
export async function growForMcp(env, tool, args = {}) {
  // MCP scope is a brand or account name; map it to the app's scope string
  let scope = 'all';
  if (args.scope) {
    const s = String(args.scope).toLowerCase();
    const b = (await getBrands(env)).find((x) => x.name.toLowerCase() === s || x.id === args.scope);
    const a = (await listAccounts(env)).find((x) => x.name?.toLowerCase() === s || x.id === args.scope);
    scope = b ? `brand:${b.id}` : a ? `account:${a.id}` : 'all';
  }
  if (tool === 'get_trends') {
    const info = await scopeInfo(env, scope);
    const niche = await getNiche(env, info.key);
    await ensureAnalyticsTables(env);
    const feeds = await Promise.all(niche.countries.map((g) => trendingNow(env, g)));
    const br = await breakouts(env, info, niche);
    return {
      niche,
      googleTrendingNow: feeds.map((f) => ({ country: f.geo, error: f.error, items: f.items.slice(0, 20).map((i) => ({ search: i.title, traffic: i.traffic, matchesNiche: matchScore(i, niche.keywords) > 0, news: i.news[0]?.title })) })),
      breakoutVideos: (br.videos || []).map((v) => ({ title: v.title, channel: v.channel, channelSubs: v.channelSubs, views: v.views, timesChannelSize: v.outlier, viewsPerHour: v.viewsPerHour, format: v.format, url: v.url })),
      note: br.note,
    };
  }
  const plan = await buildPlan(env, scope, !!args.fresh);
  if (plan.needsNiche) return { note: 'No niche set yet. Open Grow in LaunchPad and set niche keywords first.' };
  return plan;
}
