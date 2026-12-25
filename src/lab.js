// Lab: experiments (A/B by tagging posts), topic and series scores, cross-platform funnel.
import { groqJson } from './ai.js';
import { ensureAnalyticsTables, overview } from './analytics.js';
import { now } from './db.js';
import { cacheGet, cacheSet, saveSetting, scopeInfo, setting } from './grow.js';
import { publishedItems } from './growplus.js';
import { err, json, randomId, readJson } from './util.js';

const DAY = 86400_000;
const median = (arr) => { const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const PLAT = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };

/** Each recent post scored against its own account's typical post of the same format. */
async function scoredItems(env, info) {
  const items = (await publishedItems(env, info, { cachedOnly: true })).filter((i) => now() - i.published < 120 * DAY && i.views != null);
  const groups = {};
  for (const i of items) (groups[`${i.account.id}|${i.format}`] ||= []).push(i);
  const out = [];
  for (const list of Object.values(groups)) {
    const base = median(list.filter((i) => now() - i.published > 3 * DAY).map((i) => i.views)) || median(list.map((i) => i.views));
    for (const i of list) out.push({ id: i.id, title: i.title, account: i.account.name, platform: i.platform, format: i.format, published: i.published, views: i.views, url: i.url, thumb: i.thumb, ratio: base ? +(i.views / base).toFixed(2) : null });
  }
  return out.sort((a, b) => b.published - a.published);
}

// ---------- experiments ----------
const expKey = (info) => `exp:${info.key}`;
function judge(exp, scored) {
  const by = Object.fromEntries(scored.map((s) => [s.id, s]));
  const side = (v) => {
    const posts = Object.entries(exp.tags || {}).filter(([, t]) => t === v).map(([id]) => by[id]).filter(Boolean);
    const ratios = posts.map((p) => p.ratio).filter((r) => r != null);
    return { posts: posts.length, medianRatio: median(ratios), items: posts.slice(0, 12).map((p) => ({ id: p.id, title: p.title, ratio: p.ratio, views: p.views })) };
  };
  const A = side('A'), B = side('B');
  let verdict = 'Tag at least 3 posts on each side.', winner = null;
  if (A.posts >= 3 && B.posts >= 3 && A.medianRatio && B.medianRatio) {
    const lift = A.medianRatio / B.medianRatio;
    if (lift >= 1.25) { winner = 'A'; verdict = `“${exp.a}” wins: ${lift.toFixed(1)}× the views of “${exp.b}” for the same account and format.`; }
    else if (lift <= 0.8) { winner = 'B'; verdict = `“${exp.b}” wins: ${(1 / lift).toFixed(1)}× the views of “${exp.a}” for the same account and format.`; }
    else verdict = `No clear winner yet (${lift.toFixed(2)}×). Add more posts or call it a tie.`;
  } else if (A.posts + B.posts) verdict = `${A.posts} post${A.posts === 1 ? '' : 's'} on A, ${B.posts} on B. Need 3 on each side.`;
  return { ...exp, A, B, winner, verdict };
}
export async function experimentsApi(request, env, id) {
  await ensureAnalyticsTables(env);
  const m = request.method;
  const body = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? new URL(request.url).searchParams.get('scope') : body.scope);
  let list = await setting(env, expKey(info), []);
  if (m === 'GET') {
    const scored = await scoredItems(env, info);
    return json({ experiments: list.map((e) => judge(e, scored)), posts: scored.slice(0, 60) });
  }
  if (m === 'POST' && !id) {
    const a = String(body.a || '').trim().slice(0, 80), b = String(body.b || '').trim().slice(0, 80);
    if (!a || !b) return err('Describe both versions, like “question hook” and “shocking fact hook”.');
    const exp = { id: randomId(6), name: String(body.name || `${a} vs ${b}`).slice(0, 80), variable: String(body.variable || 'other').slice(0, 20), a, b, tags: {}, created: now(), status: 'running' };
    list = [exp, ...list].slice(0, 20);
    await saveSetting(env, expKey(info), list);
    return json({ experiment: exp });
  }
  const exp = list.find((e) => e.id === id);
  if (!exp) return err('Experiment not found', 404);
  if (m === 'PATCH') {
    if (body.tag && body.postId) { if (body.tag === 'none') delete exp.tags[body.postId]; else if (['A', 'B'].includes(body.tag)) exp.tags[body.postId] = body.tag; }
    if (['running', 'done'].includes(body.status)) exp.status = body.status;
    await saveSetting(env, expKey(info), list);
    return json({ ok: true });
  }
  if (m === 'DELETE') { await saveSetting(env, expKey(info), list.filter((e) => e.id !== id)); return json({ ok: true }); }
  return err('Not found', 404);
}

// ---------- topic and series scores ----------
export async function topicsApi(request, env) {
  await ensureAnalyticsTables(env);
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const key = `topics:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && url.searchParams.get('fresh') !== '1') return json(c.value);
  // YouTube uploads have per-video subscribers gained (last 28 days); other platforms have views only
  const vids = [];
  for (const a of info.accounts.filter((x) => x.platform === 'youtube')) {
    const row = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(`yts:${a.id}:content:28`).first();
    const content = row ? JSON.parse(row.value) : null;
    for (const v of content?.videos || []) if (v.period?.views > 0) vids.push({ id: v.id, title: v.title, views: v.period.views, subs: v.period.subscribers || 0, avgViewPct: v.period.avgViewPct, channel: a.name, format: v.format });
  }
  const scored = await scoredItems(env, info);
  const others = scored.filter((s) => s.platform !== 'youtube' && now() - s.published < 60 * DAY).map((s) => ({ id: s.id, title: s.title, views: s.views, subs: null, channel: s.account, format: s.format }));
  const all = [...vids.sort((a, b) => b.views - a.views).slice(0, 70), ...others.slice(0, 30)];
  if (all.length < 5) return json({ topics: [], note: 'Not enough recent videos with views yet. Open Insights for a YouTube channel first so LaunchPad stores its uploads, then try again.' });
  let groups;
  try {
    const out = await groqJson(env, 'You group video titles into content topics. Valid JSON only.',
      `Titles (index: title):\n${all.map((v, i) => `${i}: ${v.title}`).join('\n').slice(0, 9000)}\n\nGroup them into 4 to 8 topics a creator would recognise (e.g. "Black holes", "Human body facts", "Ancient mysteries"). Use short English topic names. Every index belongs to exactly one topic. Mark a topic as a series if titles share a clear recurring format. Reply as {"topics":[{"name":"","series":false,"items":[0,1]}]}`,
      { maxTokens: 1500, temperature: 0.2 });
    groups = out.topics || [];
  } catch (e) { return err(e.status === 400 ? e.message : `Couldn't group topics: ${e.message}`, e.status === 400 ? 400 : 502); }
  const topics = groups.map((g) => {
    const items = (g.items || []).map((i) => all[+i]).filter(Boolean);
    const views = items.reduce((s, v) => s + v.views, 0);
    const yt = items.filter((v) => v.subs != null);
    const ytViews = yt.reduce((s, v) => s + v.views, 0), subs = yt.reduce((s, v) => s + v.subs, 0);
    const ret = yt.map((v) => v.avgViewPct).filter(Number.isFinite);
    return {
      name: String(g.name || 'Other').slice(0, 40), series: !!g.series, videos: items.length, views, avgViews: items.length ? Math.round(views / items.length) : 0,
      subs, per1k: ytViews ? +((subs / ytViews) * 1000).toFixed(2) : null, avgViewPct: ret.length ? +(ret.reduce((a, b) => a + b, 0) / ret.length).toFixed(1) : null,
      examples: items.sort((a, b) => b.views - a.views).slice(0, 3).map((v) => v.title),
      ids: items.map((v) => v.id), // lets Earn add up revenue per topic
    };
  }).filter((t) => t.videos).sort((a, b) => (b.per1k ?? -1) - (a.per1k ?? -1) || b.avgViews - a.avgViews);
  const value = { topics, videos: all.length, fetchedAt: now() };
  await cacheSet(env, key, value, DAY);
  return json(value);
}

// ---------- cross-platform funnel ----------
export async function funnelApi(request, env) {
  await ensureAnalyticsTables(env);
  const info = await scopeInfo(env, new URL(request.url).searchParams.get('scope'));
  const ids = info.accounts.map((a) => a.id);
  if (!ids.length) return json({ platforms: [] });
  const o = await overview(env, { days: 28, accountIds: ids, liveLimit: 0 });
  const plats = Object.keys(PLAT).map((p) => {
    const a = o.accounts.filter((x) => x.platform === p);
    if (!a.length) return null;
    const followers = a.reduce((s, x) => s + (x.followers || 0), 0), gained = a.reduce((s, x) => s + Math.max(0, x.totals?.newFollowers || 0), 0), views = a.reduce((s, x) => s + (x.totals?.views || 0), 0);
    return { platform: p, name: PLAT[p], accounts: a.map((x) => x.name), followers, gained28: gained, views28: views, per1k: views ? +((gained / views) * 1000).toFixed(2) : null, growthPct: followers ? +((gained / Math.max(1, followers - gained)) * 100).toFixed(1) : null };
  }).filter(Boolean);
  const total = plats.reduce((s, p) => s + p.followers, 0);
  for (const p of plats) p.share = total ? +((p.followers / total) * 100).toFixed(0) : 0;
  const tv = (o.audience?.traffic || []).reduce((s, t) => s + (t.views || 0), 0);
  const traffic = (o.audience?.traffic || []).map((t) => ({ source: t.source, views: t.views, share: tv ? +((t.views / tv) * 100).toFixed(1) : null }));
  const ext = traffic.find((t) => /external|ext_url|other websites/i.test(String(t.source)) && t.share >= 0.5);
  const tips = [];
  const big = [...plats].sort((a, b) => b.followers - a.followers)[0];
  const best = [...plats].filter((p) => p.per1k != null).sort((a, b) => b.per1k - a.per1k)[0];
  for (const p of plats) {
    if (big && p !== big && big.followers > p.followers * 2) tips.push(`${big.name} has ${big.followers.toLocaleString('en-US')} followers but ${p.name} has ${p.followers.toLocaleString('en-US')}. End some ${big.name} posts with “part 2 on ${p.name}” and put the ${p.name} link in your ${big.name} bio.`);
  }
  if (best && best !== big) tips.push(`${best.name} turns views into followers best (${best.per1k} per 1,000 views). Post your strongest ideas there first.`);
  if (ext) tips.push(`${ext.share != null ? ext.share + '% of' : 'Some'} YouTube views come from outside links: keep sharing.`);
  else if (plats.some((p) => p.platform === 'youtube') && plats.length > 1) tips.push('Almost no YouTube views come from your other platforms yet. Cross-posting teasers that point to YouTube can open a new source.');
  return json({ platforms: plats, total, traffic: traffic.slice(0, 6), tips: tips.slice(0, 4) });
}
