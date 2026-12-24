// AI chat about one brand or one channel. It only sees that scope's own data.
import { groqChat } from './ai.js';
import { ensureAnalyticsTables, overview } from './analytics.js';
import { cacheGet, cacheSet, getNiche, scopeInfo, setting } from './grow.js';
import { bestTimes, streak, winners } from './growplus.js';
import { err, json, readJson } from './util.js';

const CONTEXT_TTL = 10 * 60_000;
const round = (n, d = 0) => (n == null ? null : +(+n).toFixed(d));

async function storedValue(env, key) {
  const row = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}

/** Everything LaunchPad knows about this scope, compacted for the model. Only stored data: no extra API calls. */
async function buildContext(env, info) {
  const key = `chatctx:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh) return c.value;
  await ensureAnalyticsTables(env);
  const ids = info.accounts.map((a) => a.id);
  const niche = await getNiche(env, info.key);
  const [o28, o90, w, s, t] = await Promise.all([
    overview(env, { days: 28, accountIds: ids, liveLimit: 0 }),
    overview(env, { days: 90, accountIds: ids, liveLimit: 0 }),
    winners(env, info, { cachedOnly: true }).catch(() => null),
    streak(env, info, niche).catch(() => null),
    bestTimes(env, info, niche).catch(() => null),
  ]);
  const kp = (o) => Object.fromEntries(Object.entries(o.kpis || {}).map(([k, v]) => [k, { value: round(v?.value), previous: round(v?.prev) }]));
  const ytVideos = [];
  for (const a of info.accounts.filter((x) => x.platform === 'youtube')) {
    const content = await storedValue(env, `yts:${a.id}:content:28`);
    for (const v of (content?.videos || []).slice(0, 60)) {
      ytVideos.push({ channel: a.name, title: v.title, published: v.published?.slice(0, 10), format: v.format, seconds: v.durationSec, lifetimeViews: v.lifetime?.views, likes: v.lifetime?.likes, comments: v.lifetime?.comments, views28d: v.period?.views, avgViewPct: round(v.period?.avgViewPct, 1), subsGained28d: v.period?.subscribers });
    }
    const ov = await storedValue(env, `yts:${a.id}:overview:28`);
    if (ov?.totals) ytVideos.push({ channel: a.name, channelTotals28d: { ...ov.totals, watchHours: round(ov.totals.watchHours, 1) }, byType: ov.byType });
  }
  const plan = await cacheGet(env, `gp:${info.key}`);
  const comp = await cacheGet(env, `gc:${info.key}`);
  const ideas = (await setting(env, 'ideas', [])).filter((i) => i.scope === info.key).slice(0, 15).map((i) => ({ title: i.title, status: i.status, potential: i.potential }));
  const { results: posts } = ids.length ? await env.DB.prepare(
    `SELECT p.title, p.type, p.scheduled_at, t.platform, t.status, a.name FROM targets t JOIN posts p ON p.id = t.post_id LEFT JOIN accounts a ON a.id = t.account_id WHERE t.account_id IN (${ids.map(() => '?').join(',')}) ORDER BY p.scheduled_at DESC LIMIT 25`
  ).bind(...ids).all() : { results: [] };

  const ctx = {
    scope: info.label,
    accounts: info.accounts.map((a) => a.name + ' (' + a.platform + ')'),
    niche: { keywords: niche.keywords, countries: niche.countries, about: niche.about },
    last28Days: kp(o28), last90Days: kp(o90),
    perAccount28d: o28.accounts.map((a) => ({ name: a.name, platform: a.platform, followers: a.followers, totals: a.totals, previous: a.prevTotals, problems: a.errors?.length ? a.errors : undefined })),
    roadTo1M: o28.road ? { followers: o28.road.total, perDay: round(o28.road.perDay, 1), neededPerDay12Months: o28.road.targets?.find((x) => x.months === 12)?.perDay } : null,
    topContent28d: o28.top.slice(0, 12).map((x) => ({ title: x.title, account: x.account, platform: x.platform, format: x.format, published: String(x.published || '').slice(0, 10), views: x.views, engagements: x.engagements, avgViewPct: x.avgViewPct, subsGained: x.newFollowers })),
    audience: o90.audience,
    findings: o28.insights.map((i) => i.text).slice(0, 10),
    youtube: ytVideos.slice(0, 90),
    winners: w?.winners?.slice(0, 8).map((x) => ({ title: x.title, account: x.account, timesTypical: x.ratio, views: x.views, ageHours: x.ageHours })),
    postingStreak: s ? { days: s.streak, last7: s.last7, weeklyGoals: s.goals } : null,
    bestTimes: t ? { timezone: t.tz, from: t.source, hours: t.hours, bestDays: t.days?.slice(0, 3) } : null,
    growthPlan: plan?.value ? { diagnosis: plan.value.diagnosis, moves: plan.value.moves, ideas: plan.value.ideas?.slice(0, 8).map((i) => ({ title: i.title, potential: i.potential, why: i.why })) } : null,
    competitorAlerts: comp?.value?.alerts?.slice(0, 6).map((a) => ({ title: a.title, channel: a.channel, timesTypical: a.ratio, views: a.views })),
    savedIdeas: ideas,
    launchpadPosts: posts.map((p) => ({ title: p.title, type: p.type, when: new Date(p.scheduled_at).toISOString().slice(0, 16), platform: p.platform, account: p.name, status: p.status })),
    today: new Date().toISOString().slice(0, 10),
  };
  await cacheSet(env, key, ctx, CONTEXT_TTL);
  return ctx;
}

export async function chatApi(request, env) {
  const b = await readJson(request);
  const scope = String(b.scope || '');
  if (!scope.startsWith('brand:') && !scope.startsWith('account:')) return err('Pick a brand or a channel to chat about.');
  const info = await scopeInfo(env, scope);
  if (!info.accounts.length) return err('That brand has no accounts yet. Add accounts to it in Accounts.');
  const history = (Array.isArray(b.messages) ? b.messages : []).filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
    .slice(-8).map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  if (!history.length || history.at(-1).role !== 'user') return err('Type a question');

  const ctx = await buildContext(env, info);
  // Groq's free plan allows roughly 6-8k tokens a minute, so keep the data to about 4k tokens
  const LIMIT = 15000;
  let data = JSON.stringify(ctx);
  for (const n of [40, 25, 12, 0]) { if (data.length <= LIMIT) break; ctx.youtube = ctx.youtube.slice(0, n); data = JSON.stringify(ctx); }
  if (data.length > LIMIT) { delete ctx.audience; delete ctx.launchpadPosts; data = JSON.stringify(ctx).slice(0, LIMIT); }
  const system = [
    `You are LaunchPad's growth analyst for "${info.label}" (${ctx.accounts.join(', ')}).`,
    'Answer ONLY from the DATA below, which is this brand\'s or channel\'s own analytics stored in LaunchPad. Never use or guess numbers for any other channel or page.',
    'If the answer is not in the data, say so plainly and say what would provide it (for example connecting an account or waiting for the next refresh).',
    'Cite the actual numbers. Be direct and practical: what to do next and why. Keep answers short (under 180 words) unless asked for detail. Use short lists when comparing.',
    'For ideas and scripts: the first 10 seconds must be an extremely strong hook. YouTube data can lag 1-2 days.',
    `DATA:\n${data}`,
  ].join('\n');
  try {
    const answer = await groqChat(env, [{ role: 'system', content: system }, ...history], { maxTokens: 1200, temperature: 0.4 });
    return json({ answer, scope: info.key, label: info.label, dataAsOf: Date.now() });
  } catch (e) {
    if (e.status === 429 || /rate limit|tokens per minute/i.test(e.message)) return err('The AI is at its free-plan limit for this minute. Wait about a minute and ask again.', 429);
    return err(e.status === 400 ? e.message : `The AI chat failed: ${e.message}`, e.status === 400 ? 400 : 502);
  }
}
