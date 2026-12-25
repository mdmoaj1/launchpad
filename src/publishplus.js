// Smart publishing: best time for the chosen accounts, AI fixes before posting,
// an automatic first comment, and a YouTube title tester.
import { groqJson } from './ai.js';
import { ensureAnalyticsTables } from './analytics.js';
import { listAccounts, now } from './db.js';
import { getNiche, LANGUAGES, scopeInfo } from './grow.js';
import { atLocal, bestTimes } from './growplus.js';
import { googleAccessToken, graphBase } from './oauth.js';
import { err, json, parseApi, readJson } from './util.js';

const HOUR = 3600_000;

// ---------- best time ----------
export async function bestTimeApi(request, env) {
  await ensureAnalyticsTables(env);
  const ids = (new URL(request.url).searchParams.get('accounts') || '').split(',').filter(Boolean);
  const all = await listAccounts(env);
  const accounts = ids.length ? all.filter((a) => ids.includes(a.id)) : all;
  // Use the brand's niche (for its audience time zone) when every chosen account shares one brand
  const brands = [...new Set(accounts.map((a) => a.meta?.brandId).filter(Boolean))];
  const nicheInfo = await scopeInfo(env, brands.length === 1 ? `brand:${brands[0]}` : 'all');
  const niche = await getNiche(env, nicheInfo.key);
  const t = await bestTimes(env, { key: 'adhoc', label: 'Selected', accounts }, niche, { cachedOnly: true });
  const slots = [];
  for (let d = 0; d < 3 && slots.length < 3; d++) {
    for (const h of [...t.hours].sort((a, b) => a.hour - b.hour)) {
      const at = atLocal(t.tz, d, h.hour);
      if (at > now() + 20 * 60_000 && slots.length < 3) slots.push({ at, hour: h.hour, lift: h.lift });
    }
  }
  return json({ tz: t.tz, source: t.source, samples: t.samples, slots: slots.sort((a, b) => a.at - b.at) });
}

// ---------- AI fixes before publishing ----------
export async function improveApi(request, env) {
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope || 'all');
  const niche = await getNiche(env, info.key);
  const lang = LANGUAGES[niche.language] || 'English';
  const title = String(b.title || '').slice(0, 200), caption = String(b.caption || '').slice(0, 2000);
  if (!title && !caption) return err('Write a title or caption first');
  try {
    const out = await groqJson(env, 'You are a growth editor for short-form social video. Valid JSON only.',
      `Format: ${b.type === 'long' ? 'long YouTube video' : b.type === 'post' ? 'image post' : 'vertical Short / Reel'} for ${(b.platforms || []).join(', ') || 'YouTube, Instagram, Facebook'}.\n` +
      `Niche: ${niche.keywords.join(', ') || 'general'}. Write in ${lang} (match the title's language if it differs).\n` +
      `Current title: ${title || '(none)'}\nCurrent caption: ${caption || '(none)'}\n\n` +
      `Return: 3 stronger titles (max 70 characters, curiosity or a concrete number, no clickbait lies, keep the topic), ` +
      `a first line for the caption that hooks in under 10 words, 5 to 8 hashtags mixing broad and niche, ` +
      `a first comment that starts a conversation (a question, or "part 2" teaser), and a punchier alternate title for an A/B test. ` +
      `Reply as {"titles":["","",""],"hookLine":"","hashtags":["#"],"firstComment":"","titleB":"","why":"one sentence"}`,
      { maxTokens: 700, temperature: 0.8 });
    return json({
      titles: (out.titles || []).map((x) => String(x).slice(0, 100)).filter(Boolean).slice(0, 3),
      hookLine: String(out.hookLine || '').slice(0, 150),
      hashtags: (out.hashtags || []).map((h) => '#' + String(h).replace(/^#+/, '').replace(/\s+/g, '')).filter((h) => h.length > 1).slice(0, 10),
      firstComment: String(out.firstComment || '').slice(0, 300), titleB: String(out.titleB || '').slice(0, 100), why: String(out.why || '').slice(0, 200),
    });
  } catch (e) { return err(e.status === 400 ? e.message : `AI suggestions failed: ${e.message}`, e.status === 400 ? 400 : 502); }
}

// ---------- first comment (called by the scheduler right after a post goes live) ----------
export async function postFirstComment(env, account, platform, remoteId, text) {
  const message = String(text || '').trim().slice(0, 2000);
  if (!message || !remoteId) return null;
  if (platform === 'youtube') {
    const token = await googleAccessToken(env, account);
    const r = await fetch('https://www.googleapis.com/youtube/v3/commentThreads?part=snippet', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ snippet: { videoId: remoteId, topLevelComment: { snippet: { textOriginal: message } } } }),
    }).then(parseApi);
    return r.id;
  }
  const r = await fetch(`${graphBase(env)}/${encodeURIComponent(remoteId)}/comments`, {
    method: 'POST', body: new URLSearchParams({ message, access_token: account.access_token }),
  }).then(parseApi);
  return r.id;
}

// ---------- YouTube title tester ----------
// If a video is well below the channel's usual views 24 hours in, switch to title B.
// 48 hours later compare views per hour under B with the hours before the switch; keep the better title.
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
async function ytApi(token, path, params, init) {
  return fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init?.headers || {}) } }).then(parseApi);
}
async function setTitle(token, videoId, title) {
  const v = (await ytApi(token, 'videos', { part: 'snippet', id: videoId })).items?.[0];
  if (!v) throw new Error('Video not found');
  const sn = v.snippet;
  if (sn.title === title.slice(0, 100)) return sn.title;
  await ytApi(token, 'videos', { part: 'snippet' }, { method: 'PUT', body: JSON.stringify({ id: videoId, snippet: { title: title.slice(0, 100), description: sn.description, tags: sn.tags, categoryId: sn.categoryId, defaultLanguage: sn.defaultLanguage } }) });
  return sn.title; // the title it replaced
}
const withShorts = (t, short) => (short && !/#shorts/i.test(t) && (t + ' #Shorts').length <= 100 ? t + ' #Shorts' : t);
export async function runTitleTests(env) {
  const { results } = await env.DB.prepare(
    `SELECT t.*, p.title AS post_title FROM targets t JOIN posts p ON p.id = t.post_id
      WHERE t.platform = 'youtube' AND t.status = 'published' AND t.remote_id IS NOT NULL AND t.options LIKE '%"titleB"%'
        AND (t.state IS NULL OR t.state NOT LIKE '%"ttDone":true%') LIMIT 5`).all();
  let changed = 0;
  for (const row of results) {
    const options = JSON.parse(row.options || '{}'), state = JSON.parse(row.state || '{}');
    if (!options.titleB) continue;
    const tt = (state.tt ||= { start: row.updated_at, phase: 'watch' });
    const age = now() - tt.start;
    if (age > 7 * 24 * HOUR) { state.ttDone = true; tt.result = tt.result || 'expired'; }
    else {
      try {
        const acc = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(row.account_id).first();
        if (!acc) { state.ttDone = true; tt.result = 'account removed'; }
        else {
          const token = await googleAccessToken(env, acc);
          const views = +((await ytApi(token, 'videos', { part: 'statistics', id: row.remote_id })).items?.[0]?.statistics?.viewCount || 0);
          if (tt.phase === 'watch' && age >= 12 * HOUR && tt.v12 == null) tt.v12 = views;
          if (tt.phase === 'watch' && age >= 24 * HOUR) {
            // The channel's usual: median lifetime views of its recent settled videos of the same format, scaled to 24 hours
            const c = await env.DB.prepare('SELECT value FROM cache WHERE key = ?').bind(`yts:${acc.id}:content:28`).first();
            const vids = c ? JSON.parse(c.value).videos || [] : [];
            const fmt = row.format === 'short' ? 'Short' : 'Video';
            const usual = median(vids.filter((v) => v.format === fmt && v.published && now() - Date.parse(v.published) > 3 * 24 * HOUR).slice(0, 25).map((v) => v.lifetime?.views));
            const usual24 = usual ? usual * 0.5 : null; // roughly half of a video's views come in its first day
            tt.v24 = views; tt.usual24 = usual24;
            if (usual24 && views < usual24 * 0.6) {
              tt.rateA = tt.v12 != null ? (views - tt.v12) / 12 : views / 24;
              tt.titleA = await setTitle(token, row.remote_id, withShorts(options.titleB, row.format === 'short'));
              tt.phase = 'testingB'; tt.switchedAt = now(); tt.vSwitch = views; changed++;
            } else { state.ttDone = true; tt.result = usual24 ? 'kept A: doing fine' : 'kept A: not enough channel history'; }
          } else if (tt.phase === 'testingB' && now() - tt.switchedAt >= 48 * HOUR) {
            tt.rateB = (views - tt.vSwitch) / ((now() - tt.switchedAt) / HOUR);
            // Views slow down as a video ages, so B wins if it holds at least 80% of A's earlier pace
            if (tt.rateB >= (tt.rateA || 0) * 0.8) tt.result = 'kept B';
            else { await setTitle(token, row.remote_id, tt.titleA || withShorts(row.post_title || '', row.format === 'short')); tt.result = 'switched back to A'; changed++; }
            state.ttDone = true;
          }
        }
      } catch (e) { tt.error = String(e.message).slice(0, 200); tt.errors = (tt.errors || 0) + 1; if (tt.errors > 5) state.ttDone = true; }
    }
    // updated_at is left alone: it marks when the post went live
    await env.DB.prepare('UPDATE targets SET state = ? WHERE id = ?').bind(JSON.stringify(state), row.id).run();
  }
  return changed;
}
