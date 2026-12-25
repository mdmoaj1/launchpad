// Earn: YouTube Partner Program tracker, earnings dashboard (revenue, RPM, CPM per video and topic),
// public media kit pages, and tracked smart links.
import { ensureAnalyticsTables, overview } from './analytics.js';
import { now } from './db.js';
import { cacheGet, cacheSet, saveSetting, scopeInfo, setting } from './grow.js';
import { googleAccessToken } from './oauth.js';
import { tenantEnv } from './tenant.js';
import { err, json, parseApi, randomId, readJson } from './util.js';

const DAY = 86400_000;
const ymd = (ts) => new Date(ts).toISOString().slice(0, 10);
const scopeOf = (request) => new URL(request.url).searchParams.get('scope');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '–' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n));

async function ytFull(env, id) { return env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first(); }
async function ytReport(env, acc, params) {
  const token = await googleAccessToken(env, acc);
  const q = new URLSearchParams({ ids: 'channel==MINE', ...params });
  const r = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
  const cols = (r.columnHeaders || []).map((c) => c.name);
  return (r.rows || []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}
/** Does this login include YouTube's revenue permission? (Google's tokeninfo lists the granted scopes.) */
async function hasMonetaryScope(env, acc) {
  try {
    const token = await googleAccessToken(env, acc);
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`).then((x) => x.json());
    return String(r.scope || '').includes('yt-analytics-monetary.readonly');
  } catch { return null; }
}
const friendly = (e, scopeOk = null) => {
  const m = String(e?.message || e).replace(/^\d{3} /, '');
  if (/insufficient|scope|forbidden|permission/i.test(m)) {
    // With the permission granted, YouTube still refuses revenue for channels outside the Partner Program
    if (scopeOk) return { code: 'not-monetized', message: 'YouTube says this channel has no revenue data: it isn’t in the YouTube Partner Program yet.' };
    return { code: 'reconnect', message: 'Reconnect YouTube in Accounts and tick every permission, including “View monetary and non-monetary YouTube Analytics reports”.' };
  }
  return { code: 'error', message: m.slice(0, 200) };
};

/** Is the channel actually monetized? Asks YouTube for revenue and monetized playbacks over the last 12 months. */
async function monetizationStatus(env, full) {
  const scopeOk = await hasMonetaryScope(env, full);
  if (scopeOk === false) return { status: 'needs-permission' };
  try {
    const rows = await ytReport(env, full, { startDate: ymd(now() - 367 * DAY), endDate: ymd(now() - 2 * DAY), metrics: 'estimatedRevenue,monetizedPlaybacks' });
    const r = rows[0] || {};
    const rev28 = (await ytReport(env, full, { startDate: ymd(now() - 30 * DAY), endDate: ymd(now() - 2 * DAY), metrics: 'estimatedRevenue' }))[0]?.estimatedRevenue || 0;
    if ((r.estimatedRevenue || 0) > 0 || (r.monetizedPlaybacks || 0) > 0) return { status: 'monetized', revenue12m: r.estimatedRevenue || 0, revenue28: rev28, monetizedPlaybacks: r.monetizedPlaybacks || 0 };
    return { status: 'no-revenue' }; // revenue access works but nothing earned in 12 months
  } catch (e) {
    const f = friendly(e, scopeOk);
    return { status: f.code === 'not-monetized' ? 'not-monetized' : f.code === 'reconnect' ? 'needs-permission' : 'unknown', message: f.message };
  }
}

// ---------- YouTube Partner Program tracker ----------
const TIERS = [
  { name: 'Fan funding', note: 'Memberships, Super Thanks, Shopping', subs: 500, uploads: 3, watchHours: 3000, shortsViews: 3_000_000 },
  { name: 'Full monetization', note: 'Ad revenue and YouTube Premium revenue', subs: 1000, uploads: 0, watchHours: 4000, shortsViews: 10_000_000 },
];
async function yppFor(env, acc) {
  const key = `ypp:${acc.id}`;
  const c = await cacheGet(env, key);
  if (c?.fresh) return c.value;
  const full = await ytFull(env, acc.id);
  const end = ymd(now() - 2 * DAY); // YouTube data lags 1-3 days
  const [y365, d90, d28] = await Promise.all([
    ytReport(env, full, { startDate: ymd(now() - 367 * DAY), endDate: end, metrics: 'estimatedMinutesWatched,views', dimensions: 'creatorContentType' }),
    ytReport(env, full, { startDate: ymd(now() - 92 * DAY), endDate: end, metrics: 'views,estimatedMinutesWatched', dimensions: 'creatorContentType' }),
    ytReport(env, full, { startDate: ymd(now() - 30 * DAY), endDate: end, metrics: 'estimatedMinutesWatched,views,subscribersGained,subscribersLost', dimensions: 'creatorContentType' }),
  ]);
  const pick = (rows, types, m) => rows.filter((r) => types.includes(String(r.creatorContentType).toUpperCase())).reduce((s, r) => s + (r[m] || 0), 0);
  const LONG = ['VIDEO_ON_DEMAND', 'LIVE_STREAM'];
  const watchHours = pick(y365, LONG, 'estimatedMinutesWatched') / 60;
  const shortsViews90 = pick(d90, ['SHORTS'], 'views');
  const watchHoursPerDay = pick(d28, LONG, 'estimatedMinutesWatched') / 60 / 28;
  const shortsPerDay = pick(d28, ['SHORTS'], 'views') / 28;
  const subsPerDay = d28.reduce((s, r) => s + (r.subscribersGained || 0) - (r.subscribersLost || 0), 0) / 28;
  // Subscribers and recent uploads from what LaunchPad already stores
  const rep = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(`rep:${acc.id}:28`).first();
  const subs = rep ? JSON.parse(rep.value).followers ?? null : null;
  const content = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(`yts:${acc.id}:content:28`).first();
  const uploads90 = content ? (JSON.parse(content.value).videos || []).filter((v) => v.published && now() - Date.parse(v.published) < 90 * DAY && v.privacy !== 'private').length : null;
  const eta = (have, need, perDay) => (have >= need ? 0 : perDay > 0 ? Math.ceil((need - have) / perDay) : null);
  const tiers = TIERS.map((t) => {
    const subsOk = subs != null && subs >= t.subs, upOk = !t.uploads || (uploads90 != null && uploads90 >= t.uploads);
    const whOk = watchHours >= t.watchHours, svOk = shortsViews90 >= t.shortsViews;
    // The Shorts path is a rolling 90 days and the watch-time path a rolling year, so these dates are rough
    // Rolling windows: what comes in at today's rate minus what drops out of the window
    const viaWatch = eta(watchHours, t.watchHours, watchHoursPerDay - watchHours / 365);
    const s90 = eta(shortsViews90, t.shortsViews, shortsPerDay - shortsViews90 / 90);
    const viaShorts = s90 != null && s90 <= 90 ? s90 : shortsViews90 >= t.shortsViews ? 0 : null;
    const subsDays = eta(subs ?? 0, t.subs, subsPerDay);
    const viewDays = [viaWatch, viaShorts].filter((d) => d != null);
    const days = subsDays == null || !viewDays.length ? null : Math.max(subsDays, Math.min(...viewDays));
    return {
      ...t, eligible: subsOk && upOk && (whOk || svOk),
      checks: [
        { label: 'Subscribers', have: subs, need: t.subs, ok: subsOk },
        ...(t.uploads ? [{ label: 'Public uploads in 90 days', have: uploads90, need: t.uploads, ok: upOk }] : []),
        { label: 'Public watch hours (12 months, long videos)', have: Math.round(watchHours), need: t.watchHours, ok: whOk, or: true },
        { label: 'Shorts views (90 days)', have: Math.round(shortsViews90), need: t.shortsViews, ok: svOk, or: true },
      ],
      etaDays: days, eta: days != null && days < 3650 ? now() + days * DAY : null,
      faster: viaShorts != null && (viaWatch == null || viaShorts < viaWatch) ? 'shorts' : 'watch',
    };
  });
  const monetization = await monetizationStatus(env, full);
  if (monetization.status === 'monetized') for (const t of tiers) { t.eligible = true; t.monetized = true; }
  const value = { account: acc.name, accountId: acc.id, monetization, subs, uploads90, watchHours: Math.round(watchHours), shortsViews90: Math.round(shortsViews90), perDay: { watchHours: +watchHoursPerDay.toFixed(1), shortsViews: Math.round(shortsPerDay), subs: +subsPerDay.toFixed(1) }, tiers, dataThrough: end };
  await cacheSet(env, key, value, 12 * 3600_000);
  return value;
}
export async function yppApi(request, env) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, scopeOf(request));
  const yts = info.accounts.filter((a) => a.platform === 'youtube').slice(0, 4);
  if (!yts.length) return json({ channels: [], note: 'Connect a YouTube channel to track monetization.' });
  if (new URL(request.url).searchParams.get('fresh') === '1') for (const a of yts) await env.DB.prepare('DELETE FROM cache WHERE key = ?').bind(`ypp:${a.id}`).run();
  const channels = await Promise.all(yts.map((a) => yppFor(env, a).catch((e) => ({ account: a.name, accountId: a.id, error: friendly(e) }))));
  return json({ channels });
}

// ---------- earnings dashboard ----------
export async function earningsApi(request, env) {
  await ensureAnalyticsTables(env);
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const days = [7, 28, 90, 365].includes(+url.searchParams.get('days')) ? +url.searchParams.get('days') : 28;
  const currency = /^[A-Z]{3}$/.test(url.searchParams.get('currency') || '') ? url.searchParams.get('currency') : 'USD';
  const yts = info.accounts.filter((a) => a.platform === 'youtube').slice(0, 4);
  if (!yts.length) return json({ channels: [], note: 'Connect a YouTube channel to see earnings.' });
  const key = `earn:${info.key}:${days}:${currency}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && url.searchParams.get('fresh') !== '1') return json(c.value);
  const end = ymd(now() - 2 * DAY), start = ymd(now() - (days + 1) * DAY), pstart = ymd(now() - (2 * days + 1) * DAY), pend = ymd(now() - (days + 2) * DAY);
  const channels = [];
  for (const a of yts) {
    try {
      const full = await ytFull(env, a.id);
      const [tot, prev, daily, vids] = await Promise.all([
        ytReport(env, full, { startDate: start, endDate: end, metrics: 'estimatedRevenue,estimatedAdRevenue,estimatedRedPartnerRevenue,cpm,playbackBasedCpm,monetizedPlaybacks,views', currency }),
        ytReport(env, full, { startDate: pstart, endDate: pend, metrics: 'estimatedRevenue,views', currency }),
        ytReport(env, full, { startDate: start, endDate: end, metrics: 'estimatedRevenue,views', dimensions: 'day', sort: 'day', currency }),
        ytReport(env, full, { startDate: start, endDate: end, metrics: 'estimatedRevenue,views,cpm', dimensions: 'video', sort: '-estimatedRevenue', maxResults: '25', currency }),
      ]);
      const t = tot[0] || {}, p = prev[0] || {};
      // Video titles from stored uploads
      const content = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(`yts:${a.id}:content:28`).first();
      const titles = Object.fromEntries((content ? JSON.parse(content.value).videos || [] : []).map((v) => [v.id, v]));
      channels.push({
        account: a.name, accountId: a.id,
        revenue: t.estimatedRevenue ?? 0, prevRevenue: p.estimatedRevenue ?? 0, adRevenue: t.estimatedAdRevenue ?? 0, premiumRevenue: t.estimatedRedPartnerRevenue ?? 0,
        views: t.views ?? 0, rpm: t.views ? +(((t.estimatedRevenue || 0) / t.views) * 1000).toFixed(2) : null, cpm: t.cpm ?? null, playbackCpm: t.playbackBasedCpm ?? null, monetizedPlaybacks: t.monetizedPlaybacks ?? null,
        daily: daily.map((d) => ({ day: d.day, revenue: d.estimatedRevenue || 0, views: d.views || 0 })),
        videos: vids.filter((v) => v.estimatedRevenue > 0 || v.views > 0).map((v) => ({ id: v.video, title: titles[v.video]?.title || v.video, format: titles[v.video]?.format || null, revenue: v.estimatedRevenue || 0, views: v.views || 0, rpm: v.views ? +(((v.estimatedRevenue || 0) / v.views) * 1000).toFixed(2) : null, url: titles[v.video]?.url || `https://youtu.be/${v.video}` })),
      });
    } catch (e) { channels.push({ account: a.name, accountId: a.id, error: friendly(e, await hasMonetaryScope(env, await ytFull(env, a.id))) }); }
  }
  // Earnings per topic, when Lab has grouped the videos
  const topics = await cacheGet(env, `topics:${info.key}`);
  let byTopic = null;
  if (topics?.value?.topics?.some((t) => t.ids)) {
    const rev = {};
    for (const ch of channels) for (const v of ch.videos || []) rev[v.id] = v;
    byTopic = topics.value.topics.map((t) => {
      const vs = (t.ids || []).map((id) => rev[id]).filter(Boolean);
      const r = vs.reduce((s, v) => s + v.revenue, 0), vw = vs.reduce((s, v) => s + v.views, 0);
      return { name: t.name, videos: vs.length, revenue: r, rpm: vw ? +((r / vw) * 1000).toFixed(2) : null };
    }).filter((t) => t.videos).sort((a, b) => (b.rpm ?? 0) - (a.rpm ?? 0));
  }
  const value = { days, currency, channels, byTopic, total: channels.reduce((s, c) => s + (c.revenue || 0), 0), prevTotal: channels.reduce((s, c) => s + (c.prevRevenue || 0), 0), fetchedAt: now(), dataThrough: end };
  await cacheSet(env, key, value, 6 * 3600_000);
  return json(value);
}

// ---------- smart links (global tables in the owner's database) ----------
let linksReady = false;
async function ensureLinks(root) {
  if (linksReady) return;
  await root.batch([
    root.prepare('CREATE TABLE IF NOT EXISTS links (code TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope TEXT, label TEXT, target TEXT NOT NULL, created INTEGER NOT NULL, clicks INTEGER NOT NULL DEFAULT 0)'),
    root.prepare('CREATE TABLE IF NOT EXISTS link_clicks (code TEXT NOT NULL, day TEXT NOT NULL, country TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (code, day, country, source))'),
    root.prepare('CREATE TABLE IF NOT EXISTS kits (slug TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope TEXT NOT NULL)'),
  ]);
  linksReady = true;
}
const rootOf = (env) => env.ROOT_DB || env.DB;
const SOURCES = [[/youtube|youtu\.be/, 'YouTube'], [/instagram/, 'Instagram'], [/facebook|fb\.|messenger/, 'Facebook'], [/t\.co|twitter|x\.com/, 'X'], [/whatsapp/, 'WhatsApp'], [/google/, 'Google']];

export async function linksApi(request, env, code) {
  const root = rootOf(env);
  await ensureLinks(root);
  const tenant = env.TENANT || '';
  const m = request.method;
  if (m === 'GET' && !code) {
    const scope = scopeOf(request);
    const { results } = await root.prepare('SELECT * FROM links WHERE tenant = ? ORDER BY created DESC LIMIT 100').bind(tenant).all();
    const list = scope && scope !== 'all' ? results.filter((l) => l.scope === scope || !l.scope) : results;
    const since = ymd(now() - 27 * DAY);
    for (const l of list) {
      const { results: rows } = await root.prepare('SELECT day, country, source, n FROM link_clicks WHERE code = ? AND day >= ?').bind(l.code, since).all();
      const byDay = {}, byCountry = {}, bySource = {};
      for (const r of rows) { byDay[r.day] = (byDay[r.day] || 0) + r.n; byCountry[r.country] = (byCountry[r.country] || 0) + r.n; bySource[r.source] = (bySource[r.source] || 0) + r.n; }
      l.last28 = rows.reduce((s, r) => s + r.n, 0);
      l.daily = Array.from({ length: 28 }, (_, i) => byDay[ymd(now() - (27 - i) * DAY)] || 0);
      l.countries = Object.entries(byCountry).sort((a, b) => b[1] - a[1]).slice(0, 4);
      l.sources = Object.entries(bySource).sort((a, b) => b[1] - a[1]).slice(0, 4);
    }
    return json({ links: list, base: new URL(request.url).origin + '/l/' });
  }
  if (m === 'POST' && !code) {
    const b = await readJson(request);
    let target;
    try { target = new URL(String(b.target || '').trim()); } catch { return err('Paste a full link starting with https://'); }
    if (!/^https?:$/.test(target.protocol)) return err('Only http and https links can be shortened.');
    const want = String(b.code || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
    const c = want || randomId(6).toLowerCase().replace(/[^a-z0-9]/g, 'x');
    if (want && want.length < 3) return err('Custom names need at least 3 letters or numbers.');
    if (await root.prepare('SELECT code FROM links WHERE code = ?').bind(c).first()) return err('That short name is taken. Try another.');
    await root.prepare('INSERT INTO links (code, tenant, scope, label, target, created) VALUES (?, ?, ?, ?, ?, ?)').bind(c, tenant, String(b.scope || '') || null, String(b.label || '').slice(0, 80) || null, target.toString(), now()).run();
    return json({ code: c, url: new URL(request.url).origin + '/l/' + c });
  }
  const link = await root.prepare('SELECT * FROM links WHERE code = ? AND tenant = ?').bind(code || '', tenant).first();
  if (!link) return err('Link not found', 404);
  if (m === 'DELETE') {
    await root.batch([root.prepare('DELETE FROM links WHERE code = ?').bind(link.code), root.prepare('DELETE FROM link_clicks WHERE code = ?').bind(link.code)]);
    return json({ ok: true });
  }
  return err('Not found', 404);
}

/** Public: /l/<code> → counts the click, then redirects. */
export async function followLink(request, env, ctx) {
  await ensureLinks(env.DB);
  const code = new URL(request.url).pathname.split('/')[2]?.toLowerCase() || '';
  const link = await env.DB.prepare('SELECT code, target FROM links WHERE code = ?').bind(code).first();
  if (!link) return new Response('This link doesn’t exist.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const ref = (request.headers.get('referer') || '').toLowerCase();
  const ua = (request.headers.get('user-agent') || '').toLowerCase();
  const hay = ref + ' ' + ua; // in-app browsers say where the tap came from
  const source = SOURCES.find(([re]) => re.test(hay))?.[1] || (ref ? 'Other sites' : 'Direct');
  const bot = /bot|crawl|spider|preview|facebookexternalhit|whatsapp\/|slackbot|discordbot|telegrambot/.test(ua) && !/instagram|fban|fbav/.test(ua);
  if (!bot) {
    const country = String(request.cf?.country || '??');
    const count = env.DB.batch([
      env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE code = ?').bind(link.code),
      env.DB.prepare('INSERT INTO link_clicks (code, day, country, source, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT(code, day, country, source) DO UPDATE SET n = n + 1').bind(link.code, ymd(now()), country, source),
    ]).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(count); else await count;
  }
  return new Response(null, { status: 302, headers: { location: link.target, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer-when-downgrade' } });
}

// ---------- media kit ----------
const kitKey = (info) => `kit:${info.key}`;
const DEFAULT_RATES = { perThousandViewsLow: 8, perThousandViewsHigh: 20 }; // USD per 1,000 expected views, a common starting range for sponsored short-form posts
async function kitData(env, info, kit) {
  const ids = info.accounts.filter((a) => a.meta?.analytics !== false).map((a) => a.id);
  const o = await overview(env, { days: 28, accountIds: ids, liveLimit: 0 });
  const by = {};
  for (const a of o.accounts) {
    const p = (by[a.platform] ||= { platform: a.platform, followers: 0, views: 0, engagements: 0, accounts: [] });
    p.followers += a.followers || 0; p.views += a.totals?.views || 0; p.engagements += a.totals?.engagements || 0; p.accounts.push(a.name);
  }
  const platforms = Object.values(by).filter((p) => !kit.hide?.includes(p.platform)).sort((a, b) => b.followers - a.followers);
  const followers = platforms.reduce((s, p) => s + p.followers, 0), views = platforms.reduce((s, p) => s + p.views, 0), eng = platforms.reduce((s, p) => s + p.engagements, 0);
  const posts = o.top.length ? o.top : [];
  const avgViews = posts.length ? Math.round(posts.reduce((s, t) => s + (t.views || 0), 0) / posts.length) : null;
  const rates = { ...DEFAULT_RATES, ...(kit.rates || {}) };
  return {
    name: kit.name || info.label, about: kit.about || '', contact: kit.contact || '', niche: kit.niche || '',
    followers, views28: views, engagementRate: views ? +((eng / views) * 100).toFixed(1) : null, avgViews, platforms,
    countries: (o.audience?.countries || []).slice(0, 5), top: posts.slice(0, 3).map((t) => ({ title: t.title, views: t.views, platform: t.platform, url: t.url, thumb: t.thumb })),
    price: avgViews ? { low: Math.round((avgViews / 1000) * rates.perThousandViewsLow), high: Math.round((avgViews / 1000) * rates.perThousandViewsHigh), currency: kit.currency || 'USD' } : null,
    rates, updated: now(),
  };
}
export async function kitApi(request, env) {
  await ensureAnalyticsTables(env);
  const root = rootOf(env);
  await ensureLinks(root);
  const m = request.method;
  const b = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? scopeOf(request) : b.scope);
  let kit = await setting(env, kitKey(info), null);
  if (m === 'GET') return json({ kit, preview: await kitData(env, info, kit || {}), url: kit?.slug ? `${new URL(request.url).origin}/kit/${kit.slug}` : null });
  if (m === 'DELETE') {
    if (kit?.slug) await root.prepare('DELETE FROM kits WHERE slug = ?').bind(kit.slug).run();
    await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(kitKey(info)).run();
    return json({ ok: true });
  }
  const slug = kit?.slug || `${String(b.name || info.label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'kit'}-${randomId(4).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
  const low = Math.max(0, Math.min(500, +b.perThousandViewsLow || DEFAULT_RATES.perThousandViewsLow)), high = Math.max(low, Math.min(1000, +b.perThousandViewsHigh || DEFAULT_RATES.perThousandViewsHigh));
  kit = {
    slug, name: String(b.name || info.label).slice(0, 60), about: String(b.about || '').slice(0, 500), contact: String(b.contact || '').slice(0, 120), niche: String(b.niche || '').slice(0, 80),
    currency: /^[A-Z]{3}$/.test(b.currency || '') ? b.currency : 'USD', rates: { perThousandViewsLow: low, perThousandViewsHigh: high },
    hide: (b.hide || []).filter((p) => ['youtube', 'facebook', 'instagram'].includes(p)), showPrice: !!b.showPrice,
  };
  await saveSetting(env, kitKey(info), kit);
  await root.prepare('INSERT INTO kits (slug, tenant, scope) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET tenant = excluded.tenant, scope = excluded.scope').bind(slug, env.TENANT || '', info.key).run();
  return json({ kit, url: `${new URL(request.url).origin}/kit/${slug}` });
}

/** Public: /kit/<slug> — a shareable media kit page with live numbers. */
export async function serveKit(request, env) {
  await ensureLinks(env.DB);
  const slug = new URL(request.url).pathname.split('/')[2] || '';
  const row = await env.DB.prepare('SELECT * FROM kits WHERE slug = ?').bind(slug).first();
  if (!row) return new Response('Media kit not found', { status: 404 });
  let tenv = tenantEnv(env, row.tenant ? { id: row.tenant, role: 'user' } : null);
  if (row.tenant) {
    const u = await env.DB.prepare('SELECT status FROM users WHERE id = ?').bind(row.tenant).first().catch(() => null);
    if (!u || u.status !== 'approved') return new Response('Media kit not available', { status: 404 });
  }
  await ensureAnalyticsTables(tenv);
  const info = await scopeInfo(tenv, row.scope);
  const kit = await setting(tenv, `kit:${info.key}`, null);
  if (!kit) return new Response('Media kit not found', { status: 404 });
  const cacheKey = `kitpage:${info.key}`;
  const c = await cacheGet(tenv, cacheKey);
  const d = c?.fresh ? c.value : await kitData(tenv, info, kit);
  if (!c?.fresh) await cacheSet(tenv, cacheKey, d, 6 * 3600_000);
  const P = { youtube: ['YouTube', '#E0452B', 'subscribers'], instagram: ['Instagram', '#C0399F', 'followers'], facebook: ['Facebook', '#1877F2', 'followers'] };
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.name)} · Media kit</title><meta name="description" content="${esc(d.about || `${d.name}: ${fmt(d.followers)} followers`)}">
<meta property="og:title" content="${esc(d.name)} · Media kit"><meta property="og:description" content="${esc(fmt(d.followers))} followers · ${esc(fmt(d.views28))} views in 28 days">
<style>
:root{--ink:#16181d;--muted:#6b7079;--line:#e6e4df;--paper:#f6f5f2;--card:#fff}
@media (prefers-color-scheme:dark){:root{--ink:#eceef1;--muted:#9aa0a8;--line:#2a2e35;--paper:#0f1114;--card:#16191e}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--paper);color:var(--ink)}
main{max-width:860px;margin:0 auto;padding:48px 22px 64px}h1{font-size:44px;line-height:1.05;letter-spacing:-.03em;margin:0 0 10px}
.niche{color:var(--muted);font-weight:600;margin:0 0 6px}.about{max-width:60ch;margin:0 0 28px;font-size:17px}
.big{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:28px}
.big div{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}.big b{display:block;font-size:34px;letter-spacing:-.03em;font-variant-numeric:tabular-nums}.big span{color:var(--muted);font-size:14px}
h2{font-size:15px;color:var(--muted);margin:30px 0 10px;font-weight:700}
.plat{display:grid;grid-template-columns:130px 1fr 110px;gap:12px;align-items:center;padding:12px 0;border-top:1px solid var(--line)}
.plat i{display:block;height:10px;border-radius:5px}.plat b{font-variant-numeric:tabular-nums;text-align:right}.plat small{display:block;color:var(--muted);font-size:12.5px}
.top{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}.top a{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;color:inherit;text-decoration:none}.top a small{color:var(--muted)}
.cty{display:flex;flex-wrap:wrap;gap:8px}.cty span{background:var(--card);border:1px solid var(--line);border-radius:99px;padding:5px 12px;font-size:14px}
.price{background:var(--ink);color:var(--paper);border-radius:16px;padding:20px 22px;margin-top:28px}.price b{font-size:30px}
.contact{margin-top:28px;font-size:18px}.contact a{color:inherit;font-weight:700}footer{margin-top:40px;color:var(--muted);font-size:12.5px}
@media(max-width:560px){h1{font-size:34px}.plat{grid-template-columns:100px 1fr 80px}}
</style></head><body><main>
${d.niche ? `<p class="niche">${esc(d.niche)}</p>` : ''}<h1>${esc(d.name)}</h1>${d.about ? `<p class="about">${esc(d.about)}</p>` : ''}
<div class="big"><div><b>${fmt(d.followers)}</b><span>followers across platforms</span></div><div><b>${fmt(d.views28)}</b><span>views in the last 28 days</span></div>${d.avgViews ? `<div><b>${fmt(d.avgViews)}</b><span>average views on top posts</span></div>` : ''}${d.engagementRate != null ? `<div><b>${d.engagementRate}%</b><span>engagement rate</span></div>` : ''}</div>
<h2>Platforms</h2>${d.platforms.map((p) => `<div class="plat"><span><b style="text-align:left">${P[p.platform][0]}</b><small>${esc(p.accounts.join(', '))}</small></span><i style="background:${P[p.platform][1]};width:${Math.max(3, (p.followers / Math.max(1, d.platforms[0].followers)) * 100)}%"></i><b>${fmt(p.followers)}<small>${P[p.platform][2]}</small></b></div>`).join('')}
${d.countries.length ? `<h2>Top audience countries</h2><div class="cty">${d.countries.map((c) => `<span>${esc(c.code)}</span>`).join('')}</div>` : ''}
${d.top.length ? `<h2>Recent top content</h2><div class="top">${d.top.map((t) => `<a href="${esc(t.url || '#')}" target="_blank" rel="noopener"><b>${esc(t.title)}</b><br><small>${fmt(t.views)} views · ${P[t.platform]?.[0] || ''}</small></a>`).join('')}</div>` : ''}
${kit.showPrice && d.price ? `<div class="price"><span>Sponsored short video from</span><br><b>${esc(d.price.currency)} ${fmt(d.price.low)}–${fmt(d.price.high)}</b></div>` : ''}
${d.contact ? `<p class="contact">Work with us: ${/@/.test(d.contact) ? `<a href="mailto:${esc(d.contact)}">${esc(d.contact)}</a>` : esc(d.contact)}</p>` : ''}
<footer>Live numbers from the platforms, updated ${new Date(d.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.</footer>
</main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=600' } });
}
