// MCP server (Streamable HTTP, JSON responses) so Claude and other AI tools can read
// LaunchPad analytics. Read-only. Protected by a private key you create in Settings.
import { groqJson } from './ai.js';
import { overview } from './analytics.js';
import { getBrands, resolveScope } from './brands.js';
import { listAccounts } from './db.js';
import { ytSection } from './ytstudio.js';
import { growForMcp, scopeInfo } from './grow.js';
import { weeklyReport, winners } from './growplus.js';
import { goalStatus } from './goals.js';
import { err, json, randomId, readJson, requestOrigin } from './util.js';

const enc = new TextEncoder();
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------- key management (dashboard) ----------
export async function mcpStatus(request, env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'mcp_key'").first();
  const info = row?.value ? JSON.parse(row.value) : null;
  return json({ enabled: !!info, createdAt: info?.createdAt || null, hint: info?.hint || null, endpoint: `${requestOrigin(env, request)}/mcp` });
}

export async function mcpCreateKey(request, env) {
  // Keys for users say whose data they open: lpu.<userId>.<secret>. The owner's keys stay lp_<secret>.
  const key = env.TENANT ? `lpu.${env.TENANT}.${randomId(24).replace(/[^A-Za-z0-9]/g, 'x')}` : 'lp_' + randomId(24);
  const info = { hash: await sha256(key), createdAt: Date.now(), hint: key.slice(-4) };
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('mcp_key', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(info)).run();
  const endpoint = `${requestOrigin(env, request)}/mcp`;
  return json({ key, endpoint, url: `${endpoint}?key=${key}` });
}

export async function mcpRevokeKey(env) {
  await env.DB.prepare("DELETE FROM settings WHERE key = 'mcp_key'").run();
  return json({ ok: true });
}

async function mcpAuthorized(request, env) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization') || '';
  const given = url.searchParams.get('key') || (auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!given) return false;
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'mcp_key'").first();
  if (!row?.value) return false;
  return JSON.parse(row.value).hash === (await sha256(given));
}

// ---------- tools ----------
const daysProp = { type: 'integer', enum: [7, 28, 90], description: 'Length of the period in days (7, 28 or 90). Default 28.' };
const platformProp = { type: 'string', enum: ['all', 'youtube', 'facebook', 'instagram'], description: 'Which platform. Default all.' };
const scopeProp = { type: 'string', description: 'Optional: a brand name or an account name to limit the numbers to (see list_accounts). Default: all accounts.' };
const channelProp = { type: 'string', description: 'YouTube channel name or account id (see list_accounts). Default: the first connected channel.' };

const TOOLS = [
  {
    name: 'get_goal',
    description: 'The follower goal set in LaunchPad for a brand (or all accounts) and what it takes to hit it: target, deadline, progress, on-track or behind, followers/day needed vs current pace, views/day and posts/week needed from the real followers-per-1,000-views rate, milestone ladder with planned and projected dates, and suggested targets when no goal is set.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: 'Optional brand or account name. Default: all accounts.' } } },
  },
  {
    name: 'get_winners',
    description: 'Posts from the last 21 days that beat the account\'s typical views (ratio = views / median of that account\'s recent posts of the same format), plus fresh posts at their 24-hour and 72-hour check.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: 'Optional brand or account name. Default: all accounts.' } } },
  },
  {
    name: 'get_weekly_report',
    description: 'Weekly growth report for the last 7 days: views, new followers, engagement, per-account numbers, top winners, posting streak against weekly goals, competitor alerts and the moves for next week.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: 'Optional brand or account name. Default: all accounts.' } } },
  },
  {
    name: 'get_growth_plan',
    description: 'AI growth plan toward 1M followers for a brand or all accounts: a one-line diagnosis, 3 moves for today, 8 scored video ideas (title, first-10-second hook, format, platforms, evidence, potential 1-100), weekly posting cadence per platform and topics to watch. Built from Google Trends trending searches, breakout videos in the niche and the account\'s own analytics. Cached 12 hours; fresh=true makes a new one.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: 'Optional brand or account name. Default: all accounts.' }, fresh: { type: 'boolean' } } },
  },
  {
    name: 'get_trends',
    description: 'What is trending right now for the niche: Google Trends trending searches for the niche\'s countries (with traffic and whether they match the niche keywords) and breakout YouTube videos in the niche from the last 14 days (views, channel size, how many times bigger than the channel, views per hour).',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: 'Optional brand or account name. Default: all accounts.' } } },
  },
  {
    name: 'list_accounts',
    description: 'All connected YouTube channels, Facebook Pages and Instagram accounts, grouped into brands, with follower counts. Use the names as scope or channel in other tools.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'youtube_report',
    description: 'YouTube Studio-style analytics for one channel. section=overview (views, watch hours, average view duration and percentage, subscribers gained and lost, Shorts vs videos, top videos), content (every recent upload with period and lifetime stats), audience (age and gender, countries, US states, devices, operating systems, subscribed vs not, playback locations) or reach (traffic sources, YouTube search terms, suggested-video sources, external sites, sharing services, which videos bring subscribers). Not available from Google: thumbnail impressions, click-through rate, real-time views.',
    inputSchema: { type: 'object', properties: { section: { type: 'string', enum: ['overview', 'content', 'audience', 'reach'] }, channel: channelProp, days: { type: 'integer', enum: [7, 28, 90, 365], description: 'Default 28.' } }, required: ['section'] },
  },
  {
    name: 'youtube_video',
    description: 'One video\'s analytics since it was published: totals, views per day, audience retention curve (share of viewers still watching at each point, and how it compares with similar videos), traffic sources, countries, subscribed vs not.',
    inputSchema: { type: 'object', properties: { video_id: { type: 'string' }, channel: channelProp }, required: ['video_id'] },
  },
  {
    name: 'get_overview',
    description: 'Headline growth numbers across YouTube, Facebook and Instagram: total followers, views, engagements, watch time and new followers for the period with the previous period for comparison, per-account totals, the Road to 1M projection, and plain-language findings.',
    inputSchema: { type: 'object', properties: { days: daysProp, platform: platformProp, scope: scopeProp } },
  },
  {
    name: 'get_daily_metrics',
    description: 'Day-by-day series per platform for one metric: views (YouTube views, Facebook media views, Instagram reach), newFollowers (net on YouTube, gained on Facebook and Instagram), engagements, or watchMinutes (YouTube only).',
    inputSchema: {
      type: 'object',
      properties: { days: daysProp, platform: platformProp, scope: scopeProp, metric: { type: 'string', enum: ['views', 'newFollowers', 'engagements', 'watchMinutes'] } },
      required: ['metric'],
    },
  },
  {
    name: 'get_top_content',
    description: 'Best-performing videos and posts in the period with views, engagements, engagement rate, format (Short, Video, Reel, Post), and for YouTube average view percentage and subscribers gained.',
    inputSchema: { type: 'object', properties: { days: daysProp, platform: platformProp, scope: scopeProp, limit: { type: 'integer', minimum: 1, maximum: 12 } } },
  },
  {
    name: 'get_audience',
    description: 'YouTube audience: top countries by views and traffic sources (Shorts feed, search, suggested videos and so on).',
    inputSchema: { type: 'object', properties: { days: daysProp } },
  },
  {
    name: 'get_road_to_million',
    description: 'Progress toward 1,000,000 total followers: current total, followers left, current daily pace, projected dates for 10K, 100K and 1M, and daily growth needed to reach 1M in 6, 12 or 24 months.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_follower_history',
    description: 'Daily follower counts per account recorded by LaunchPad (one snapshot per day since LaunchPad was connected).',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 7, maximum: 365 } } },
  },
  {
    name: 'list_posts',
    description: 'Posts scheduled or published through LaunchPad, with their status on each platform and links to the live posts.',
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['upcoming', 'published', 'failed', 'all'] }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
  },
];

const iso = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : null);

async function youtubeAccount(env, channel) {
  const yts = (await listAccounts(env)).filter((a) => a.platform === 'youtube');
  if (!yts.length) throw new Error('No YouTube channel is connected to LaunchPad.');
  if (!channel) return yts[0];
  const c = String(channel).toLowerCase();
  return yts.find((a) => a.id.toLowerCase() === c || a.name?.toLowerCase() === c) || yts.find((a) => a.name?.toLowerCase().includes(c)) || yts[0];
}
const slimVideo = (v) => ({ id: v.id, title: v.title, format: v.format, published: v.published?.slice(0, 10), url: v.url, privacy: v.privacy, durationSec: v.durationSec, period: v.period, lifetime: v.lifetime });

async function runTool(env, name, args = {}) {
  const days = [7, 28, 90].includes(+args.days) ? +args.days : 28;
  const platform = args.platform || 'all';
  const accountIds = await resolveScope(env, args.scope);
  switch (name) {
    case 'get_goal': {
      let scope = 'all';
      if (args.scope) {
        const sname = String(args.scope).toLowerCase();
        const b = (await getBrands(env)).find((x) => x.name.toLowerCase() === sname);
        const a = (await listAccounts(env)).find((x) => x.name?.toLowerCase() === sname);
        scope = b ? `brand:${b.id}` : a ? `account:${a.id}` : 'all';
      }
      const info = await scopeInfo(env, scope);
      const { setting } = await import('./grow.js');
      const st = await goalStatus(env, info, await setting(env, `goal:${info.key}`, null));
      const d = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : null);
      return { scope: info.label, ...st, goal: st.goal ? { ...st.goal, deadline: d(st.goal.deadline), createdAt: d(st.goal.createdAt) } : null, etaAtCurrentPace: d(st.etaAtCurrentPace), ladder: st.ladder?.map((x) => ({ ...x, plannedDate: d(x.plannedDate), projectedDate: d(x.projectedDate) })) };
    }
    case 'get_winners':
    case 'get_weekly_report': {
      let scope = 'all';
      if (args.scope) {
        const sname = String(args.scope).toLowerCase();
        const b = (await getBrands(env)).find((x) => x.name.toLowerCase() === sname);
        const a = (await listAccounts(env)).find((x) => x.name?.toLowerCase() === sname);
        scope = b ? `brand:${b.id}` : a ? `account:${a.id}` : 'all';
      }
      if (name === 'get_weekly_report') return weeklyReport(env, scope, { store: false });
      const w = await winners(env, await scopeInfo(env, scope));
      const slim = (x) => ({ title: x.title, account: x.account, platform: x.platform, format: x.format, views: x.views, typical: x.typical, timesTypical: x.ratio, ageHours: x.ageHours, url: x.url });
      return { winners: w.winners.map(slim), freshChecks: w.fresh.map((x) => ({ ...slim(x), checkpoint: x.checkpoint })) };
    }
    case 'get_growth_plan':
    case 'get_trends':
      return growForMcp(env, name, args);
    case 'list_accounts': {
      const [brands, accounts] = await Promise.all([getBrands(env), listAccounts(env)]);
      const o = await overview(env, { days: 28 }).catch(() => null);
      const followers = Object.fromEntries((o?.accounts || []).map((a) => [a.id, a.followers]));
      const row = (a) => ({ id: a.id, name: a.name, platform: a.platform, followers: followers[a.id] ?? null, inAnalytics: a.meta?.analytics !== false, inPublish: !a.meta?.hidden });
      return {
        brands: brands.map((b) => ({ name: b.name, accounts: accounts.filter((a) => a.meta?.brandId === b.id).map(row) })),
        unassigned: accounts.filter((a) => !a.meta?.brandId || !brands.some((b) => b.id === a.meta.brandId)).map(row),
      };
    }
    case 'youtube_report': {
      const acc = await youtubeAccount(env, args.channel);
      const d = [7, 28, 90, 365].includes(+args.days) ? +args.days : 28;
      const r = await ytSection(env, acc.id, args.section || 'overview', d);
      if (args.section === 'content' && r.videos) r.videos = r.videos.map(slimVideo);
      return { channel: acc.name, ...r };
    }
    case 'youtube_video': {
      const acc = await youtubeAccount(env, args.channel);
      return { channel: acc.name, ...(await ytSection(env, acc.id, 'video', 28, String(args.video_id || ''))) };
    }
    case 'get_overview': {
      const o = await overview(env, { days, platform, accountIds });
      return {
        period: `${o.dates[0]} to ${o.dates.at(-1)} (${days} days)`,
        totals: o.kpis,
        accounts: o.accounts.map((a) => ({ name: a.name, platform: a.platform, followers: a.followers, dataThrough: a.dataThrough || undefined, period: a.totals, previousPeriod: a.prevTotals, problems: a.errors, notes: a.notes })),
        roadToMillion: roadText(o.road),
        findings: o.insights.map((i) => i.text),
      };
    }
    case 'get_daily_metrics': {
      const o = await overview(env, { days, platform, accountIds });
      const metric = args.metric || 'views';
      return Object.fromEntries(Object.entries(o.series).map(([p, byDay]) => [p, Object.entries(byDay).map(([date, v]) => ({ date, value: v[metric] }))]));
    }
    case 'get_top_content': {
      const o = await overview(env, { days, platform, accountIds });
      return o.top.slice(0, Math.min(12, +args.limit || 10)).map((t) => ({
        title: t.title, platform: t.platform, account: t.account, format: t.format, url: t.url, published: iso(t.published),
        views: t.views, engagements: t.engagements, engagementRate: t.engagementRate != null ? +(t.engagementRate * 100).toFixed(2) + '%' : null,
        avgViewPercent: t.avgViewPct ?? undefined, subscribersGained: t.newFollowers ?? undefined,
      }));
    }
    case 'get_audience': {
      const o = await overview(env, { days, platform: 'youtube' });
      return o.audience || { note: 'Connect YouTube to see audience data.' };
    }
    case 'get_road_to_million': {
      const o = await overview(env, { days: 28 });
      return roadText(o.road);
    }
    case 'get_follower_history': {
      const d = Math.min(365, Math.max(7, +args.days || 90));
      const since = iso(Date.now() - d * 86400_000);
      const { results } = await env.DB.prepare(
        'SELECT s.day, s.platform, a.name, s.followers FROM snapshots s LEFT JOIN accounts a ON a.id = s.account_id WHERE s.day >= ? ORDER BY s.day'
      ).bind(since).all().catch(() => ({ results: [] }));
      return results;
    }
    case 'list_posts': {
      const limit = Math.min(50, +args.limit || 20);
      const status = args.status || 'all';
      const { results: posts } = await env.DB.prepare('SELECT id, type, title, caption, scheduled_at FROM posts ORDER BY scheduled_at DESC LIMIT 100').all();
      const { results: targets } = await env.DB.prepare('SELECT t.post_id, t.platform, t.format, t.status, t.remote_url, t.error, a.name FROM targets t LEFT JOIN accounts a ON a.id = t.account_id').all();
      const byPost = {};
      for (const t of targets) (byPost[t.post_id] ||= []).push(t);
      return posts.map((p) => ({
        title: p.title || (p.caption || '').split('\n')[0], type: p.type, scheduledFor: new Date(p.scheduled_at).toISOString(),
        targets: (byPost[p.id] || []).map((t) => ({ account: t.name, platform: t.platform, format: t.format, status: t.status, url: t.remote_url, error: t.error })),
      })).filter((p) => {
        const s = p.targets.map((t) => t.status);
        if (status === 'upcoming') return s.some((x) => x === 'pending' || x === 'processing');
        if (status === 'published') return s.includes('published');
        if (status === 'failed') return s.includes('failed');
        return true;
      }).slice(0, limit);
    }
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
}

function roadText(road) {
  if (!road) return { note: 'No follower counts yet. Connect accounts in LaunchPad.' };
  return {
    totalFollowers: road.total, followersLeftTo1M: road.left, progressPercent: +(road.progress * 100).toFixed(3),
    currentPacePerDay: road.perDay != null ? Math.round(road.perDay) : null,
    projected1MDate: iso(road.eta),
    milestones: road.milestones.map((m) => ({ followers: m.at, reached: m.reached, projectedDate: iso(m.eta) })),
    neededPerDay: Object.fromEntries(road.targets.map((t) => [`in${t.months}Months`, t.perDay])),
  };
}

// ---------- JSON-RPC endpoint ----------
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, mcp-session-id, mcp-protocol-version',
  'access-control-expose-headers': 'mcp-session-id',
};
const rpc = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** Which user an MCP key belongs to ('' = owner). */
export function mcpKeyTenant(request) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization') || '';
  const given = url.searchParams.get('key') || (auth.startsWith('Bearer ') ? auth.slice(7) : '');
  const m = given.match(/^lpu\.([A-Za-z0-9]+)\./);
  return m ? m[1] : '';
}

export async function handleMcp(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method === 'GET') return new Response('This MCP server answers POST requests (Streamable HTTP).', { status: 405, headers: { ...CORS, allow: 'POST' } });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: CORS });
  if (!(await mcpAuthorized(request, env))) {
    return json(rpcErr(null, -32001, 'Missing or wrong LaunchPad key. Create one in LaunchPad, Settings, Connect AI tools.'), 401, CORS);
  }

  let body;
  try { body = await request.json(); } catch { return json(rpcErr(null, -32700, 'Parse error'), 400, CORS); }
  const batch = Array.isArray(body) ? body : [body];
  const replies = [];
  for (const msg of batch) {
    const reply = await handleMessage(env, msg);
    if (reply) replies.push(reply);
  }
  if (!replies.length) return new Response(null, { status: 202, headers: CORS });
  return json(Array.isArray(body) ? replies : replies[0], 200, CORS);
}

async function handleMessage(env, msg) {
  const { id, method, params = {} } = msg || {};
  const isNotification = id === undefined || id === null;
  try {
    switch (method) {
      case 'initialize':
        return rpc(id, {
          protocolVersion: params.protocolVersion || '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'launchpad-analytics', title: 'LaunchPad Analytics', version: '2.0.0' },
          instructions: 'Read-only growth analytics for a creator\'s YouTube channels, Facebook Pages and Instagram accounts, grouped into brands. Start with list_accounts and get_overview, then drill down with youtube_report and youtube_video. Numbers come straight from the platforms\' APIs; YouTube data lags 1 to 3 days.',
        });
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return rpc(id, {});
      case 'tools/list':
        return rpc(id, { tools: TOOLS });
      case 'tools/call': {
        const data = await runTool(env, params.name, params.arguments || {});
        return rpc(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: Array.isArray(data) ? { items: data } : data });
      }
      default:
        return isNotification ? null : rpcErr(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (isNotification) return null;
    if (e.code === -32602) return rpcErr(id, -32602, e.message);
    return rpc(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
  }
}

// ---------- AI growth advice (dashboard) ----------
export async function insightsAdvice(request, env) {
  const { days = 28, platform = 'all' } = await readJson(request);
  const o = await overview(env, { days, platform });
  const summary = {
    period_days: o.days,
    totals: o.kpis,
    accounts: o.accounts.map((a) => ({ platform: a.platform, followers: a.followers, period: a.totals, previous: a.prevTotals })),
    road_to_1M: roadText(o.road),
    top_content: o.top.slice(0, 8).map((t) => ({ title: t.title, platform: t.platform, format: t.format, views: t.views, engagements: t.engagements, avgViewPct: t.avgViewPct, subsGained: t.newFollowers })),
    traffic: o.audience?.traffic, countries: o.audience?.countries,
    findings: o.insights.map((i) => i.text),
  };
  try {
    const out = await groqJson(env,
      'You are a YouTube and short-form growth strategist. You only use the numbers given. You answer with valid JSON only.',
      `Channel: ${String((await readChannel(env)) || 'faceless channel about space, aliens, mysteries and history for a US audience')}\n` +
      `Analytics JSON:\n${JSON.stringify(summary).slice(0, 12000)}\n\n` +
      'Give the 5 highest-impact actions for the next 2 weeks to grow toward 1M followers. Each must cite a specific number from the data, be concrete (what to post, when, which format), and be one or two short sentences. ' +
      'Also write a one-sentence headline diagnosis. Reply as {"headline":"...","actions":[{"title":"short imperative","detail":"..."}]}');
    return json({ headline: String(out.headline || ''), actions: (out.actions || []).slice(0, 6) });
  } catch (e) {
    return err(e.status === 400 ? e.message : `AI advice failed: ${e.message}`, e.status === 400 ? 400 : 502);
  }
}
async function readChannel(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'channel_description'").first().catch(() => null);
  return row?.value;
}
