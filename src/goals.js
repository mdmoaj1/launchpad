// Goal Engine: set a follower target and a date; LaunchPad works backwards from it.
//  - what it takes: followers/day, views/day, posts/week (or views per post) from your real conversion numbers
//  - milestone ladder with projected dates and an on-track badge
//  - what-if model (the page runs the sliders; the server sends the calibrated inputs)
//  - daily missions that tick themselves off when you post
//  - alerts (in the app, and on Telegram if you add the secrets)
import { ensureAnalyticsTables, overview } from './analytics.js';
import { now } from './db.js';
import { cacheGet, getNiche, saveSetting, scopeInfo, setting } from './grow.js';
import { publishedItems, streak, TZ, winners } from './growplus.js';
import { err, json, randomId, readJson } from './util.js';

const DAY = 86400_000;
const LADDER = [1e3, 2.5e3, 5e3, 1e4, 15e3, 2e4, 25e3, 5e4, 75e3, 1e5, 15e4, 25e4, 5e5, 75e4, 1e6, 2e6, 5e6, 1e7];
const PLATFORMS = ['youtube', 'facebook', 'instagram'];
const niceRound = (n) => { if (n <= 0) return 0; const p = 10 ** Math.floor(Math.log10(n)); const m = n / p; return (m <= 1 ? 1 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : m <= 7.5 ? 7.5 : 10) * p; };
const ymd = (ts, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
const goalKey = (info) => `goal:${info.key}`;

/** The scope's current numbers, optionally for one platform. Stored data only. */
async function baseline(env, info, platform = 'all') {
  await ensureAnalyticsTables(env);
  const accs = info.accounts.filter((a) => (platform === 'all' || a.platform === platform) && a.meta?.analytics !== false);
  const ids = accs.map((a) => a.id);
  if (!ids.length) return null;
  const o = await overview(env, { days: 28, accountIds: ids, liveLimit: 0 });
  const followers = o.accounts.reduce((s, a) => s + (a.followers || 0), 0);
  const gained28 = o.accounts.reduce((s, a) => s + Math.max(0, a.totals?.newFollowers || 0), 0);
  const views28 = o.accounts.reduce((s, a) => s + (a.totals?.views || 0), 0);
  const items = (await publishedItems(env, { ...info, accounts: accs }, { cachedOnly: true })).filter((i) => now() - i.published < 28 * DAY);
  const posts28 = items.length;
  const withViews = items.filter((i) => i.metric === 'views' && i.views != null);
  const viewsPerPost = withViews.length ? withViews.reduce((s, i) => s + i.views, 0) / withViews.length : posts28 ? views28 / posts28 : null;
  const perDay = gained28 / 28 || (o.road?.perDay ?? 0);
  const per1k = views28 ? (gained28 / views28) * 1000 : null;
  return {
    followers, perDay, gained28, views28, viewsPerDay: views28 / 28, posts28, postsPerWeek: posts28 / 4,
    viewsPerPost: viewsPerPost != null ? Math.round(viewsPerPost) : null, followersPer1kViews: per1k != null ? +per1k.toFixed(2) : null,
    byPlatform: PLATFORMS.map((p) => {
      const a = o.accounts.filter((x) => x.platform === p);
      if (!a.length) return null;
      return { platform: p, followers: a.reduce((s, x) => s + (x.followers || 0), 0), gained28: a.reduce((s, x) => s + Math.max(0, x.totals?.newFollowers || 0), 0), views28: a.reduce((s, x) => s + (x.totals?.views || 0), 0), accounts: a.map((x) => x.name) };
    }).filter(Boolean),
  };
}

/** Everything the Goal page shows. */
export async function goalStatus(env, info, goal) {
  const b = await baseline(env, info, goal?.platform || 'all');
  if (!b) return { goal, baseline: null, note: 'No accounts with analytics in this scope.' };
  const t = now();
  // Suggested targets for 12 months, from your own pace
  const yearly = Math.max(b.perDay, 1) * 365;
  const suggestions = [
    { name: 'Realistic', target: niceRound(b.followers + yearly * 3), note: '3× your current pace for a year' },
    { name: 'Stretch', target: niceRound(b.followers + yearly * 10), note: '10× your current pace' },
    { name: 'Moonshot', target: 1e6, note: 'needs a breakout hit or two' },
  ].filter((s, i, arr) => s.target > b.followers && arr.findIndex((x) => x.target === s.target) === i);
  if (!goal) return { goal: null, baseline: b, suggestions };

  const left = Math.max(0, goal.target - b.followers);
  const daysLeft = Math.max(1, (goal.deadline - t) / DAY);
  const needPerDay = left / daysLeft;
  const per1k = b.followersPer1kViews || null;
  const needViewsPerDay = per1k ? (needPerDay / per1k) * 1000 : null;
  const needPostsPerWeek = needViewsPerDay && b.viewsPerPost ? (needViewsPerDay * 7) / b.viewsPerPost : null;
  const needViewsPerPost = needViewsPerDay && b.postsPerWeek ? (needViewsPerDay * 7) / b.postsPerWeek : null;
  const needPer1kAtCurrentViews = b.viewsPerDay ? (needPerDay / b.viewsPerDay) * 1000 : null;
  const etaDays = b.perDay > 0 ? left / b.perDay : null;

  // Where you should be today on a straight line from the goal's start
  const span = Math.max(1, goal.deadline - goal.createdAt);
  const expectedNow = goal.startFollowers + (goal.target - goal.startFollowers) * Math.min(1, (t - goal.createdAt) / span);
  const gap = b.followers - expectedNow;
  const daysIn = (t - goal.createdAt) / DAY;
  const status = b.followers >= goal.target ? 'done' : daysIn < 3 ? 'new' : gap >= -Math.max(5, needPerDay) ? 'on-track' : 'behind';

  const ladder = LADDER.filter((m) => m > Math.min(b.followers, goal.startFollowers) && m < goal.target).concat(goal.target)
    .filter((m, i, a) => a.indexOf(m) === i).slice(-8).map((m) => ({
      followers: m,
      reached: b.followers >= m,
      plannedDate: goal.createdAt + span * ((m - goal.startFollowers) / Math.max(1, goal.target - goal.startFollowers)),
      projectedDate: b.followers >= m ? null : b.perDay > 0 ? t + ((m - b.followers) / b.perDay) * DAY : null,
    }));

  // Which lever moves the goal date most (+25% each)
  const levers = [
    { lever: 'Post more often', key: 'posts', change: '+25% posts' },
    { lever: 'More views per post (better hooks and topics)', key: 'views', change: '+25% views per post' },
    { lever: 'More followers per view (stronger calls to follow, series)', key: 'conv', change: '+25% followers per 1K views' },
  ].map((l) => ({ ...l, daysSaved: etaDays ? Math.round(etaDays - etaDays / 1.25) : null }));
  // All three are multiplicative in this model, so +25% on any one is the same; rank by which is cheapest for you
  const effort = { posts: b.postsPerWeek >= 14 ? 3 : b.postsPerWeek >= 7 ? 2 : 1, views: b.viewsPerPost && b.viewsPerPost < 1000 ? 1 : 2, conv: per1k && per1k < 2 ? 1 : 2 };
  levers.sort((a, c) => effort[a.key] - effort[c.key]);

  return {
    goal, baseline: b, suggestions, status, gap: Math.round(gap), expectedNow: Math.round(expectedNow),
    progress: goal.target > goal.startFollowers ? Math.max(0, Math.min(1, (b.followers - goal.startFollowers) / (goal.target - goal.startFollowers))) : 1,
    left, daysLeft: Math.ceil(daysLeft), ladder,
    need: {
      perDay: Math.ceil(needPerDay), perWeek: Math.ceil(needPerDay * 7), viewsPerDay: needViewsPerDay ? Math.ceil(needViewsPerDay) : null,
      postsPerWeek: needPostsPerWeek ? +needPostsPerWeek.toFixed(1) : null, viewsPerPost: needViewsPerPost ? Math.ceil(needViewsPerPost) : null,
      followersPer1kViews: needPer1kAtCurrentViews ? +needPer1kAtCurrentViews.toFixed(1) : null,
      multiple: b.perDay > 0 ? +(needPerDay / b.perDay).toFixed(1) : null,
    },
    etaAtCurrentPace: etaDays != null && etaDays < 50 * 365 ? t + etaDays * DAY : null,
    // For the what-if sliders: followers/day = posts/week ÷ 7 × views/post × followers per 1K ÷ 1000 × k (k calibrates to your real pace)
    model: {
      postsPerWeek: +b.postsPerWeek.toFixed(1), viewsPerPost: b.viewsPerPost, followersPer1kViews: per1k,
      k: b.postsPerWeek && b.viewsPerPost && per1k ? +(b.perDay / ((b.postsPerWeek / 7) * b.viewsPerPost * (per1k / 1000))).toFixed(3) : 1,
      followers: b.followers, target: goal.target, deadline: goal.deadline,
    },
    levers,
  };
}

export async function goalApi(request, env) {
  const m = request.method;
  const body = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? new URL(request.url).searchParams.get('scope') : body.scope);
  if (m === 'GET') return json(await goalStatus(env, info, await setting(env, goalKey(info), null)));
  if (m === 'DELETE') { await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(goalKey(info)).run(); return json({ ok: true }); }
  const target = Math.round(+body.target || 0);
  const deadline = Date.parse(body.deadline);
  const platform = ['all', ...PLATFORMS].includes(body.platform) ? body.platform : 'all';
  const b = await baseline(env, info, platform);
  if (!b) return err('This scope has no accounts with analytics turned on.');
  if (!(target > b.followers)) return err(`Pick a target above your current ${b.followers.toLocaleString('en-US')} followers.`);
  if (!Number.isFinite(deadline) || deadline < now() + 7 * DAY) return err('Pick a date at least a week from today.');
  if (deadline > now() + 5 * 365 * DAY) return err('Pick a date within 5 years.');
  const old = await setting(env, goalKey(info), null);
  const goal = {
    target, deadline, platform, name: String(body.name || '').slice(0, 60),
    // Keep the original start when only the date or target is adjusted, so progress stays honest
    createdAt: old && old.platform === platform ? old.createdAt : now(),
    startFollowers: old && old.platform === platform ? old.startFollowers : b.followers,
  };
  await saveSetting(env, goalKey(info), goal);
  return json(await goalStatus(env, info, goal));
}

// ---------- daily missions ----------
export async function missionsApi(request, env) {
  const m = request.method;
  const body = m === 'GET' ? {} : await readJson(request);
  const info = await scopeInfo(env, m === 'GET' ? new URL(request.url).searchParams.get('scope') : body.scope);
  const niche = await getNiche(env, info.key);
  const tz = TZ[niche.countries?.[0]] || 'America/New_York'; // same clock as the posting streak
  const today = ymd(now(), tz);
  const key = `missions:${info.key}:${today}`;
  const saved = await setting(env, key, { done: [] });
  if (m === 'POST') {
    const id = String(body.id || '');
    saved.done = body.done ? [...new Set([...saved.done, id])] : saved.done.filter((x) => x !== id);
    await saveSetting(env, key, saved);
    return json({ ok: true });
  }
  const goal = await setting(env, goalKey(info), null);
  const [st, s, w, inbox, plan, trends] = await Promise.all([
    goalStatus(env, info, goal), streak(env, info, niche),
    winners(env, info, { cachedOnly: true }).catch(() => null),
    cacheGet(env, `inbox:${info.key}`), cacheGet(env, `gp:${info.key}`), cacheGet(env, `gt:${niche.countries?.[0] || 'US'}`),
  ]);
  const postedToday = s.last28.at(-1)?.posts || 0;
  const goalPosts = st.need?.postsPerWeek ? Math.ceil(st.need.postsPerWeek / 7) : Math.ceil(Object.values(s.goals).reduce((a, b) => a + b, 0) / 7);
  const postTarget = Math.max(1, Math.min(st.need?.postsPerWeek ? 5 : 3, goalPosts || 1)); // without a goal, keep it sustainable
  const list = [];
  list.push({ id: 'post', title: `Post ${postTarget} video${postTarget > 1 ? 's' : ''} today`, detail: st.need?.postsPerWeek ? `Your goal needs about ${st.need.postsPerWeek} posts a week at your current views per post.` : 'Daily posting keeps your streak and the algorithm warm.', progress: Math.min(postedToday, postTarget), of: postTarget, auto: true, tab: 'calendar' });
  const top = w?.winners?.[0];
  if (top) list.push({ id: `follow:${top.id}`, title: 'Make a follow-up to your winner', detail: `“${top.title}” is at ${top.ratio}× your usual. A part 2 rides the same audience.`, tab: 'winners' });
  const unanswered = inbox?.value?.items?.length || 0;
  if (unanswered) list.push({ id: 'comments', title: `Reply to ${Math.min(10, unanswered)} comments`, detail: `${unanswered} comments are waiting. Early replies lift reach.`, tab: 'comments' });
  else list.push({ id: 'comments', title: 'Reply to new comments', detail: 'Open Comments to see what’s waiting.', tab: 'comments' });
  const idea = plan?.value?.ideas?.[0];
  if (idea) list.push({ id: `idea:${idea.id}`, title: 'Script your best idea', detail: `“${idea.title}” (potential ${idea.potential}).`, tab: 'plan' });
  const match = trends?.value?.items?.find((i) => niche.keywords.some((k) => (i.title + ' ' + (i.news?.[0]?.title || '')).toLowerCase().includes(k.toLowerCase().split(' ')[0])));
  if (match) list.push({ id: `trend:${match.title}`, title: `Ride today’s trend: ${match.title}`, detail: `${match.traffic} searches right now and it matches your niche.`, tab: 'plan' });
  const fp = st.baseline?.byPlatform || [];
  const big = [...fp].sort((a, b) => b.followers - a.followers)[0], small = [...fp].sort((a, b) => a.followers - b.followers)[0];
  if (big && small && big.platform !== small.platform && big.followers > small.followers * 2) list.push({ id: 'funnel', title: `Send ${PLAT_NAME[big.platform]} followers to ${PLAT_NAME[small.platform]}`, detail: `You have ${fmt(big.followers)} on ${PLAT_NAME[big.platform]} but ${fmt(small.followers)} on ${PLAT_NAME[small.platform]}. Add a “full story on ${PLAT_NAME[small.platform]}” line to today’s post.`, tab: 'lab' });
  const missions = list.slice(0, 5).map((x) => ({ ...x, done: x.auto ? x.progress >= x.of : saved.done.includes(x.id) }));
  return json({ date: today, tz, missions, doneCount: missions.filter((x) => x.done).length, streak: s.streak });
}
const PLAT_NAME = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };
const fmt = (n) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);

// ---------- alerts ----------
async function pushAlert(env, alerts, a) {
  if (alerts.some((x) => x.key === a.key)) return false;
  alerts.unshift({ id: randomId(6), at: now(), ...a });
  return true;
}
/** Daily job: goal pace, new winners, niche trends. Sends new alerts to Telegram when the secrets exist. */
export async function dailyAlerts(env) {
  const { getBrands } = await import('./brands.js');
  const scopes = ['all', ...(await getBrands(env)).map((b) => `brand:${b.id}`)].slice(0, 6);
  const alerts = await setting(env, 'alerts', []);
  const firstRun = !alerts.length; // don't flood Telegram with everything that already happened
  const fresh = [];
  const day = new Date().toISOString().slice(0, 10);
  for (const sc of scopes) {
    try {
      const info = await scopeInfo(env, sc);
      const goal = await setting(env, goalKey(info), null);
      if (goal) {
        const st = await goalStatus(env, info, goal);
        if (st.status === 'behind' && new Date().getUTCDay() === 1) { // weekly reminder, not daily nagging
          const a = { key: `behind:${sc}:${day}`, kind: 'behind', scope: sc, label: info.label, text: `${info.label} is ${fmt(-st.gap)} followers behind the goal of ${fmt(goal.target)}. You need ${fmt(st.need.perDay)} a day; you're at ${fmt(st.baseline.perDay)}.` };
          if (await pushAlert(env, alerts, a)) fresh.push(a);
        }
        for (const ms of st.ladder || []) if (ms.reached) {
          const a = { key: `milestone:${sc}:${ms.followers}`, kind: 'milestone', scope: sc, label: info.label, text: `${info.label} passed ${fmt(ms.followers)} followers!` };
          if (await pushAlert(env, alerts, a)) fresh.push(a);
        }
      }
      const w = await winners(env, info, { cachedOnly: true }).catch(() => null);
      for (const x of (w?.winners || []).filter((y) => y.ratio >= 2).slice(0, 3)) {
        const a = { key: `winner:${x.id}`, kind: 'winner', scope: sc, label: info.label, text: `Winner: “${x.title}” on ${x.account} is at ${x.ratio}× your usual (${fmt(x.views)} views). Make a follow-up.`, url: x.url };
        if (await pushAlert(env, alerts, a)) fresh.push(a);
      }
      const niche = await getNiche(env, info.key);
      for (const geo of niche.countries || []) {
        const tr = await cacheGet(env, `gt:${geo}`);
        const hit = tr?.value?.items?.find((i) => niche.keywords.some((k) => (i.title + ' ' + (i.news?.[0]?.title || '')).toLowerCase().includes(k.toLowerCase())));
        if (hit) {
          const a = { key: `trend:${geo}:${hit.title}`, kind: 'trend', scope: sc, label: info.label, text: `Trending in ${geo} and in your niche: “${hit.title}” (${hit.traffic} searches).`, url: hit.news?.[0]?.url };
          if (await pushAlert(env, alerts, a)) fresh.push(a);
        }
      }
    } catch (e) { console.error('alerts', sc, e); }
  }
  await saveSetting(env, 'alerts', alerts.slice(0, 80));
  // The Telegram secrets belong to the owner: other users' alerts never go there
  if (!firstRun && fresh.length && !env.TENANT && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `LaunchPad\n\n${fresh.slice(0, 8).map((a) => `• ${a.text}`).join('\n')}`.slice(0, 4000), disable_web_page_preview: true }),
    }).catch(() => {});
  }
  return fresh.length;
}
export async function alertsApi(request, env) {
  const alerts = await setting(env, 'alerts', []);
  if (request.method === 'POST') { // mark all read
    const t = now();
    await saveSetting(env, 'alerts', alerts.map((a) => ({ ...a, read: a.read || t })));
    return json({ ok: true });
  }
  const scope = new URL(request.url).searchParams.get('scope') || 'all';
  const info = await scopeInfo(env, scope);
  return json({ alerts: alerts.filter((a) => info.key === 'all' || a.scope === info.key || a.scope === 'all').slice(0, 40), unread: alerts.filter((a) => !a.read).length });
}
