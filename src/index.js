import { aiWrite } from './ai.js';
import { brandsApi } from './brands.js';
import { checkAccess } from './check.js';
import { breakoutsApi, ideasApi, nicheApi, nicheSuggest, planApi, trendsApi } from './grow.js';
import { calendarApi, competitorsApi, goalsApi, keywordsApi, mondayReports, reportApi, repostApi, rhythmApi, scriptApi, winnersApi } from './growplus.js';
import { draftsApi, inboxApi, replyApi } from './comments.js';
import { chatApi } from './chat.js';
import { alertsApi, dailyAlerts, goalApi, missionsApi } from './goals.js';
import { experimentsApi, funnelApi, topicsApi } from './lab.js';
import { ytStudio } from './ytstudio.js';
import { dailySnapshots, ensureAnalyticsTables, overview, refreshStaleReports } from './analytics.js';
import { handleMcp, insightsAdvice, mcpCreateKey, mcpRevokeKey, mcpStatus } from './mcp.js';
import { handleLogin, handleLogout, isAuthed } from './auth.js';
import { deleteAccount, listAccounts, setAccountSwitches } from './db.js';
import { driveComplete, driveStart, mediaAbort, mediaComplete, mediaCreate, mediaPart, serveMedia } from './media.js';
import { storageMode } from './storage.js';
import { googleCallback, googleStart, metaCallback, metaConnectToken, metaStart } from './oauth.js';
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

async function route(request, env) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;

  // Public routes
  if (p.startsWith('/m/') && (m === 'GET' || m === 'HEAD')) return serveMedia(request, env);
  if (p === '/mcp') return handleMcp(request, env);
  if (p === '/api/login' && m === 'POST') return handleLogin(request, env);
  if (p === '/api/logout' && m === 'POST') return handleLogout();

  if (!p.startsWith('/api/') && !p.startsWith('/auth/')) return env.ASSETS.fetch(request);

  // Everything below needs a login
  if (!(await isAuthed(request, env))) {
    return p.startsWith('/auth/') ? redirect('/?error=' + encodeURIComponent('Log in first')) : err('Not logged in', 401);
  }

  if (p === '/auth/google/start') return googleStart(request, env);
  if (p === '/auth/google/callback') return googleCallback(request, env);
  if (p === '/auth/meta/start') return metaStart(request, env);
  if (p === '/auth/meta/callback') return metaCallback(request, env);

  if (p === '/api/me') return json({ ok: true });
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
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      console.error(e);
      const p = new URL(request.url).pathname;
      if (p.startsWith('/auth/')) return redirect('/?error=' + encodeURIComponent(e.message || 'Sign-in failed') + '#accounts');
      return err(e.message || 'Server error', 500);
    }
  },

  async scheduled(_event, env, ctx) {
    const minute = new Date(_event.scheduledTime).getUTCMinutes();
    ctx.waitUntil((async () => {
      let published = 0;
      try { published = await runScheduler(env); } catch (e) { console.error('scheduler:', e); }
      if (published) return; // publishing used this run's request budget
      if (minute % 15 === 5) { try { await dailySnapshots(env); } catch (e) { console.error('snapshots:', e); } return; }
      // Monday 03:30 UTC (9:00 in India, 22:30 Sunday in New York): weekly growth reports
      const t = new Date(_event.scheduledTime);
      if (t.getUTCDay() === 1 && t.getUTCHours() === 3 && minute === 30) { try { await mondayReports(env); } catch (e) { console.error('weekly report:', e); } return; }
      // Every day 03:45 UTC (9:15 in India): goal pace, winners, niche trends
      if (t.getUTCHours() === 3 && minute === 45) { try { await dailyAlerts(env); } catch (e) { console.error('alerts:', e); } return; }
      // Refresh stored analytics: one report per minute (each needs up to ~20 outside requests)
      try { await refreshStaleReports(env, 1); } catch (e) { console.error('analytics refresh:', e); }
    })());
  },
};
