import { aiWrite } from './ai.js';
import { brandsApi } from './brands.js';
import { checkAccess } from './check.js';
import { breakoutsApi, ideasApi, nicheApi, nicheSuggest, planApi, trendsApi } from './grow.js';
import { calendarApi, competitorsApi, goalsApi, keywordsApi, mondayReports, reportApi, repostApi, rhythmApi, scriptApi, winnersApi } from './growplus.js';
import { draftsApi, inboxApi, replyApi } from './comments.js';
import { chatApi } from './chat.js';
import { alertsApi, dailyAlerts, goalApi, missionsApi } from './goals.js';
import { experimentsApi, funnelApi, topicsApi } from './lab.js';
import { earningsApi, followLink, kitApi, linksApi, serveKit, yppApi } from './earn.js';
import { bestTimeApi, improveApi, runTitleTests } from './publishplus.js';
import { ytStudio } from './ytstudio.js';
import { dailySnapshots, ensureAnalyticsTables, overview, refreshStaleReports } from './analytics.js';
import { handleMcp, insightsAdvice, mcpCreateKey, mcpKeyTenant, mcpRevokeKey, mcpStatus } from './mcp.js';
import { handleLogin, handleLogout, sessionUser } from './auth.js';
import { adminUsersApi, approvedUsers, getUser, OWNER, tenantEnv } from './tenant.js';
import { deleteAccount, listAccounts, setAccountSwitches } from './db.js';
import { driveComplete, driveStart, mediaAbort, mediaComplete, mediaCreate, mediaPart, serveMedia } from './media.js';
import { storageMode } from './storage.js';
import { googleCallback, googleLoginCallback, googleLoginStart, googleStart, isLoginCallback, metaCallback, metaConnectToken, metaStart } from './oauth.js';
import { createPost, deletePost, listPosts, reschedulePost, retryPost } from './posts.js';
import { runScheduler } from './scheduler.js';
import { err, json, readJson, redirect, requestOrigin } from './util.js';

function status(request, env) {
  const base = requestOrigin(env, request);
  return json({
    publicUrl: env.PUBLIC_URL || null,
    origin: base,
    google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    meta: !!(env.META_APP_ID && env.META_APP_SECRET),
    redirects: {
      google: `${base}/auth/google/callback`,
      meta: `${base}/auth/meta/callback`,
    },
    graphVersion: env.META_GRAPH_VERSION || 'v26.0',
    storage: storageMode(env),
    ai: !!env.GROQ_API_KEY,
  });
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;

  // Public routes
  if (p.startsWith('/m/') && (m === 'GET' || m === 'HEAD')) return serveMedia(request, env);
  if (p.startsWith('/l/') && m === 'GET') return followLink(request, env, ctx);
  if (p.startsWith('/kit/') && m === 'GET') return serveKit(request, env);
  if (p === '/mcp') {
    // The key says whose data it opens
    const t = mcpKeyTenant(request);
    if (!t) return handleMcp(request, tenantEnv(env, OWNER));
    const u = await getUser(env, t);
    if (!u || u.status !== 'approved') return handleMcp(request, { ...env, DB: { prepare: () => ({ first: async () => null }) } });
    return handleMcp(request, tenantEnv(env, { ...u, role: 'user' }));
  }
  if (p === '/api/login' && m === 'POST') return handleLogin(request, env);
  if (p === '/api/logout' && m === 'POST') return handleLogout();
  if (p === '/auth/login/google') return googleLoginStart(request, env);
  if (p === '/auth/google/callback' && isLoginCallback(request)) return googleLoginCallback(request, env);

  if (!p.startsWith('/api/') && !p.startsWith('/auth/')) return env.ASSETS.fetch(request);

  // Everything below needs a login
  const user = await sessionUser(request, env);
  if (!user) {
    return p.startsWith('/auth/') ? redirect('/?error=' + encodeURIComponent('Log in first')) : err('Not logged in', 401);
  }
  const who = { id: user.id, role: user.role, status: user.status, name: user.name, email: user.email, avatar: user.avatar || null, signups: !!(env.GOOGLE_CLIENT_ID) };
  if (user.status !== 'approved') {
    // Signed in but not approved yet (or paused): only "who am I" works
    if (p === '/api/me') return json({ ok: true, user: who });
    return err(user.status === 'paused' ? 'Your LaunchPad access is paused. Contact the owner.' : 'Waiting for the owner to approve your account.', 403);
  }
  env = tenantEnv(env, user);
  if (p === '/api/admin/users' && (m === 'GET')) return adminUsersApi(request, env);
  const au = p.match(/^\/api\/admin\/users\/([\w-]+)$/);
  if (au && m === 'POST') return adminUsersApi(request, env, au[1]);

  if (p === '/auth/google/start') return googleStart(request, env);
  if (p === '/auth/google/callback') return googleCallback(request, env);
  if (p === '/auth/meta/start') return metaStart(request, env);
  if (p === '/auth/meta/callback') return metaCallback(request, env);

  if (p === '/api/me') return json({ ok: true, user: who });
  if (p === '/api/ai/write' && m === 'POST') return aiWrite(request, env);
  if (p === '/api/insights' && m === 'GET') {
    const q = url.searchParams;
    const accountIds = q.get('accounts') ? q.get('accounts').split(',').filter(Boolean) : null;
    return json(await overview(env, { days: +q.get('days') || 28, platform: q.get('platform') || 'all', fresh: q.get('fresh') === '1', accountIds }));
  }
  if (p === '/api/insights/advice' && m === 'POST') return insightsAdvice(request, env);
  if (p === '/api/brands') return brandsApi(request, env);
  if (p === '/api/grow/niche' && (m === 'GET' || m === 'POST')) return nicheApi(request, env);
  if (p === '/api/grow/niche/suggest' && m === 'POST') return nicheSuggest(request, env);
  if (p === '/api/grow/trends' && m === 'GET') return trendsApi(request, env);
  if (p === '/api/grow/breakouts' && m === 'GET') return breakoutsApi(request, env);
  if (p === '/api/grow/plan' && m === 'GET') return planApi(request, env);
  if (p === '/api/grow/ideas') return ideasApi(request, env);
  if (p === '/api/grow/winners' && m === 'GET') return winnersApi(request, env);
  if (p === '/api/grow/repost' && m === 'POST') return repostApi(request, env);
  if (p === '/api/grow/rhythm' && m === 'GET') return rhythmApi(request, env);
  if (p === '/api/grow/goals' && m === 'POST') return goalsApi(request, env);
  if (p === '/api/grow/calendar' && (m === 'GET' || m === 'POST')) return calendarApi(request, env);
  const gcal = p.match(/^\/api\/grow\/calendar\/([\w-]+)$/);
  if (gcal) return calendarApi(request, env, gcal[1]);
  if (p === '/api/grow/script' && m === 'POST') return scriptApi(request, env);
  if (p === '/api/grow/competitors' && (m === 'GET' || m === 'POST')) return competitorsApi(request, env);
  const gcomp = p.match(/^\/api\/grow\/competitors\/([\w-]+)$/);
  if (gcomp && m === 'DELETE') return competitorsApi(request, env, gcomp[1]);
  if (p === '/api/grow/keywords' && m === 'GET') return keywordsApi(request, env);
  if (p === '/api/grow/report' && m === 'GET') return reportApi(request, env);
  if (p === '/api/inbox' && m === 'GET') return inboxApi(request, env);
  if (p === '/api/inbox/drafts' && m === 'POST') return draftsApi(request, env);
  if (p === '/api/inbox/reply' && m === 'POST') return replyApi(request, env);
  if (p === '/api/chat' && m === 'POST') return chatApi(request, env);
  if (p === '/api/goal' && ['GET', 'POST', 'DELETE'].includes(m)) return goalApi(request, env);
  if (p === '/api/earn/ypp' && m === 'GET') return yppApi(request, env);
  if (p === '/api/earn/earnings' && m === 'GET') return earningsApi(request, env);
  if (p === '/api/earn/kit' && ['GET', 'POST', 'DELETE'].includes(m)) return kitApi(request, env);
  if (p === '/api/links' && (m === 'GET' || m === 'POST')) return linksApi(request, env);
  const lk = p.match(/^\/api\/links\/([\w-]+)$/);
  if (lk && m === 'DELETE') return linksApi(request, env, lk[1]);
  if (p === '/api/publish/besttime' && m === 'GET') return bestTimeApi(request, env);
  if (p === '/api/publish/improve' && m === 'POST') return improveApi(request, env);
  if (p === '/api/goal/missions' && (m === 'GET' || m === 'POST')) return missionsApi(request, env);
  if (p === '/api/alerts' && (m === 'GET' || m === 'POST')) return alertsApi(request, env);
  if (p === '/api/lab/experiments' && (m === 'GET' || m === 'POST')) return experimentsApi(request, env);
  const lx = p.match(/^\/api\/lab\/experiments\/([\w-]+)$/);
  if (lx) return experimentsApi(request, env, lx[1]);
  if (p === '/api/lab/topics' && m === 'GET') return topicsApi(request, env);
  if (p === '/api/lab/funnel' && m === 'GET') return funnelApi(request, env);
  const gi = p.match(/^\/api\/grow\/ideas\/([\w-]+)$/);
  if (gi) return ideasApi(request, env, gi[1]);
  const ck = p.match(/^\/api\/accounts\/([^/]+)\/check$/);
  if (ck && m === 'GET') return checkAccess(env, decodeURIComponent(ck[1]));
  const bm = p.match(/^\/api\/brands\/([^/]+)$/);
  if (bm) return brandsApi(request, env, decodeURIComponent(bm[1]));
  const ys = p.match(/^\/api\/yt\/([^/]+)\/(overview|content|audience|reach)$/);
  if (ys && m === 'GET') { await ensureAnalyticsTables(env); return ytStudio(request, env, decodeURIComponent(ys[1]), ys[2]); }
  const yv = p.match(/^\/api\/yt\/([^/]+)\/video\/([\w-]{6,20})$/);
  if (yv && m === 'GET') { await ensureAnalyticsTables(env); return ytStudio(request, env, decodeURIComponent(yv[1]), 'video', yv[2]); }
  if (p === '/api/mcp' && m === 'GET') return mcpStatus(request, env);
  if (p === '/api/mcp/key' && m === 'POST') return mcpCreateKey(request, env);
  if (p === '/api/mcp/key' && m === 'DELETE') return mcpRevokeKey(env);
  if (p === '/api/settings/channel' && m === 'POST') {
    const { description } = await readJson(request);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('channel_description', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(description || '').slice(0, 500)).run();
    return json({ ok: true });
  }
  if (p === '/api/status') return status(request, env);

  if (p === '/api/accounts/meta-token' && m === 'POST') return metaConnectToken(request, env);
  if (p === '/api/accounts' && m === 'GET') return json({ accounts: await listAccounts(env) });
  let match = p.match(/^\/api\/accounts\/([^/]+)$/);
  if (match && m === 'DELETE') {
    await deleteAccount(env, decodeURIComponent(match[1]));
    return json({ ok: true });
  }
  if (match && m === 'PATCH') {
    const body = await readJson(request);
    const patch = {};
    if ('hidden' in body) patch.hidden = body.hidden;
    if ('analytics' in body) patch.analytics = body.analytics;
    if ('brandId' in body) patch.brandId = body.brandId;
    if (!(await setAccountSwitches(env, decodeURIComponent(match[1]), patch))) return err('Account not found', 404);
    return json({ ok: true });
  }

  if (p === '/api/media/drive-start' && m === 'POST') return driveStart(request, env);
  if (p === '/api/media/drive-complete' && m === 'POST') return driveComplete(request, env);
  if (p === '/api/media/create' && m === 'POST') return mediaCreate(request, env);
  if (p === '/api/media/part' && m === 'PUT') return mediaPart(request, env);
  if (p === '/api/media/complete' && m === 'POST') return mediaComplete(request, env);
  if (p === '/api/media/abort' && m === 'POST') return mediaAbort(request, env);

  if (p === '/api/posts' && m === 'GET') return listPosts(request, env);
  if (p === '/api/posts' && m === 'POST') return createPost(request, env);
  match = p.match(/^\/api\/posts\/([^/]+)(?:\/(retry|reschedule))?$/);
  if (match) {
    const [, id, action] = match;
    if (!action && m === 'DELETE') return deletePost(env, id);
    if (action === 'retry' && m === 'POST') return retryPost(env, id);
    if (action === 'reschedule' && m === 'POST') return reschedulePost(request, env, id);
  }

  return err('Not found', 404);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      console.error(e);
      const p = new URL(request.url).pathname;
      if (p.startsWith('/auth/')) return redirect('/?error=' + encodeURIComponent(e.message || 'Sign-in failed') + '#accounts');
      return err(e.message || 'Server error', 500);
    }
  },

  async scheduled(_event, rootEnv, ctx) {
    const t = new Date(_event.scheduledTime);
    const minute = t.getUTCMinutes();
    ctx.waitUntil((async () => {
      // The owner first, then every approved user, each with their own tables
      let users = [];
      try { users = await approvedUsers(rootEnv); } catch (e) { console.error('users:', e); }
      const tenants = [tenantEnv(rootEnv, OWNER), ...users.map((u) => tenantEnv(rootEnv, { ...u, role: 'user' }))];
      let published = 0;
      for (const env of tenants) { try { published += await runScheduler(env); } catch (e) { console.error('scheduler', env.TENANT, e); } }
      if (published) return; // publishing used this run's request budget
      // YouTube title tests: every 10 minutes, for everyone (cheap when there's nothing to check)
      if (minute % 10 === 7) { for (const env of tenants) { try { await runTitleTests(env); } catch (e) { console.error('title tests', env.TENANT, e); } } return; }
      // Background jobs: one user per minute, taking turns, so each run stays inside the free plan's limits
      const slot = Math.floor(_event.scheduledTime / 60000);
      const pick = (n) => tenants[n % tenants.length];
      if (minute % 15 === 5) { try { await dailySnapshots(pick(Math.floor(slot / 15))); } catch (e) { console.error('snapshots:', e); } return; }
      // Monday from 03:30 UTC (9:00 India): weekly reports, one user per minute
      if (t.getUTCDay() === 1 && t.getUTCHours() === 3 && minute >= 30 && minute - 30 < tenants.length) { try { await mondayReports(tenants[minute - 30]); } catch (e) { console.error('weekly report:', e); } return; }
      // Every day from 04:00 UTC (9:30 India): goal pace, winners and trend alerts, one user per minute
      if (t.getUTCHours() === 4 && minute < tenants.length) { try { await dailyAlerts(tenants[minute]); } catch (e) { console.error('alerts:', e); } return; }
      // Refresh stored analytics: one report per minute (each needs up to ~20 outside requests)
      try { await refreshStaleReports(pick(slot), 1); } catch (e) { console.error('analytics refresh:', e); }
    })());
  },
};
