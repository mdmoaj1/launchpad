// Comment inbox: newest unanswered comments from YouTube, Facebook Pages and Instagram in one list,
// AI reply drafts, and replies sent only when you press Send.
import { groqJson } from './ai.js';
import { ensureAnalyticsTables } from './analytics.js';
import { getAccount } from './db.js';
import { cacheGet, cacheSet, getNiche, LANGUAGES, scopeInfo } from './grow.js';
import { googleAccessToken, graphBase } from './oauth.js';
import { err, json, parseApi, readJson } from './util.js';

const TTL = 10 * 60_000;
const clean = (e) => String(e?.message || e).replace(/^\d{3} /, '').slice(0, 220);
function permissionNote(platform, name, e) {
  const m = clean(e);
  if (platform === 'youtube' && /insufficient|scope|permission/i.test(m)) return `${name}: reconnect YouTube in Accounts to allow reading and replying to comments.`;
  if (platform === 'facebook' && /pages_read_user_content|pages_manage_engagement|Public Content|permission|\(#10\)|\(#200\)/i.test(m)) return `${name}: add pages_read_user_content and pages_manage_engagement to your Meta app and a new token to see and answer Page comments.`;
  if (platform === 'instagram' && /instagram_manage_comments|permission|\(#10\)|\(#200\)/i.test(m)) return `${name}: add instagram_manage_comments to your Meta app and a new token to see and answer Instagram comments.`;
  return `${name}: ${m}`;
}

async function youtubeComments(env, acc) {
  const full = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(acc.id).first();
  const token = await googleAccessToken(env, full);
  const r = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?${new URLSearchParams({ part: 'snippet', allThreadsRelatedToChannelId: acc.external_id, maxResults: '40', order: 'time', textFormat: 'plainText' })}`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
  return (r.items || []).filter((t) => !t.snippet.totalReplyCount && t.snippet.topLevelComment.snippet.authorChannelId?.value !== acc.external_id).map((t) => {
    const c = t.snippet.topLevelComment.snippet;
    return { id: t.snippet.topLevelComment.id, platform: 'youtube', accountId: acc.id, account: acc.name, author: c.authorDisplayName, avatar: c.authorProfileImageUrl, text: c.textDisplay, published: c.publishedAt, likes: c.likeCount || 0, url: `https://www.youtube.com/watch?v=${t.snippet.videoId}&lc=${t.snippet.topLevelComment.id}`, on: t.snippet.videoId };
  });
}
async function facebookComments(env, acc) {
  const full = await getAccount(env, acc.id);
  const r = await fetch(`${graphBase(env)}/${acc.external_id}/posts?${new URLSearchParams({ fields: 'message,permalink_url,comments.limit(15).order(reverse_chronological).filter(toplevel){id,message,from,created_time,comment_count,like_count,permalink_url}', limit: '8', access_token: full.access_token })}`).then(parseApi);
  const out = [];
  for (const p of r.data || []) for (const c of p.comments?.data || []) {
    if (c.comment_count || c.from?.id === acc.external_id) continue;
    out.push({ id: c.id, platform: 'facebook', accountId: acc.id, account: acc.name, author: c.from?.name || 'Facebook user', text: c.message, published: c.created_time, likes: c.like_count || 0, url: c.permalink_url || p.permalink_url, on: (p.message || '').split('\n')[0].slice(0, 80) });
  }
  return out;
}
async function instagramComments(env, acc) {
  const full = await getAccount(env, acc.id);
  const r = await fetch(`${graphBase(env)}/${acc.external_id}/media?${new URLSearchParams({ fields: 'caption,permalink,comments.limit(15){id,text,username,timestamp,like_count,replies.limit(5){username}}', limit: '8', access_token: full.access_token })}`).then(parseApi);
  const me = String(acc.name || '').replace(/^@/, '').toLowerCase();
  const out = [];
  for (const m of r.data || []) for (const c of m.comments?.data || []) {
    if (String(c.username).toLowerCase() === me || (c.replies?.data || []).some((x) => String(x.username).toLowerCase() === me)) continue;
    out.push({ id: c.id, platform: 'instagram', accountId: acc.id, account: acc.name, author: '@' + c.username, text: c.text, published: c.timestamp, likes: c.like_count || 0, url: m.permalink, on: (m.caption || '').split('\n')[0].slice(0, 80) });
  }
  return out;
}

export async function inboxApi(request, env) {
  await ensureAnalyticsTables(env);
  const url = new URL(request.url);
  const info = await scopeInfo(env, url.searchParams.get('scope'));
  const key = `inbox:${info.key}`;
  const c = await cacheGet(env, key);
  if (c?.fresh && url.searchParams.get('fresh') !== '1') return json(c.value);
  const accs = info.accounts.slice(0, 15);
  const results = await Promise.all(accs.map(async (a) => {
    try {
      const items = a.platform === 'youtube' ? await youtubeComments(env, a) : a.platform === 'facebook' ? await facebookComments(env, a) : await instagramComments(env, a);
      return { items };
    } catch (e) { return { items: [], note: permissionNote(a.platform, a.name, e) }; }
  }));
  const sent = new Set((c?.value?.answered || []));
  const value = {
    items: results.flatMap((r) => r.items).filter((i) => !sent.has(i.id)).sort((a, b) => Date.parse(b.published) - Date.parse(a.published)).slice(0, 80),
    notes: results.map((r) => r.note).filter(Boolean),
    answered: [...sent].slice(-300),
    fetchedAt: Date.now(),
  };
  await cacheSet(env, key, value, TTL);
  return json(value);
}

export async function draftsApi(request, env) {
  const b = await readJson(request);
  const info = await scopeInfo(env, b.scope);
  const niche = await getNiche(env, info.key);
  const items = (b.items || []).slice(0, 12).map((i) => ({ id: String(i.id), platform: i.platform, comment: String(i.text || '').slice(0, 500), on: String(i.on || '').slice(0, 100) }));
  if (!items.length) return err('No comments to draft replies for');
  try {
    const out = await groqJson(env,
      'You reply to comments for a faceless content channel. Warm, short, human, never salesy. Valid JSON only.',
      `Channel: ${niche.about || niche.keywords.join(', ') || 'content channel'}.\nComments JSON:\n${JSON.stringify(items)}\n\n` +
      `For each comment write one reply in the same language as the comment (default ${LANGUAGES[niche.language] || 'English'}). ` +
      `Max 2 short sentences. Answer questions with a fact if you are sure, otherwise say you'll look into it. Invite a follow-up question or suggest what to watch next when natural. ` +
      `No links, no hashtags, no promises, no "thanks for watching" clichés. For spam, hate or scams reply with an empty string.\n` +
      `Reply as {"replies":[{"id":"","reply":""}]}`, { maxTokens: 1500, temperature: 0.7 });
    return json({ replies: (out.replies || []).map((r) => ({ id: String(r.id), reply: String(r.reply || '').slice(0, 1000) })) });
  } catch (e) {
    return err(e.status === 400 ? e.message : `Couldn't draft replies: ${e.message}`, e.status === 400 ? 400 : 502);
  }
}

/** Sends one reply. Only called when you press Send in the inbox. */
export async function replyApi(request, env) {
  const b = await readJson(request);
  const text = String(b.text || '').trim();
  if (!text) return err('Write a reply first');
  const acc = await getAccount(env, String(b.accountId || ''));
  if (!acc) return err('Account not found', 404);
  try {
    let id;
    if (acc.platform === 'youtube') {
      const token = await googleAccessToken(env, acc);
      const res = await fetch('https://www.googleapis.com/youtube/v3/comments?part=snippet', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ snippet: { parentId: String(b.commentId), textOriginal: text.slice(0, 9000) } }),
      }).then(parseApi);
      id = res.id;
    } else {
      const edge = acc.platform === 'instagram' ? 'replies' : 'comments';
      const res = await fetch(`${graphBase(env)}/${encodeURIComponent(String(b.commentId))}/${edge}`, {
        method: 'POST', body: new URLSearchParams({ message: text.slice(0, 2000), access_token: acc.access_token }),
      }).then(parseApi);
      id = res.id;
    }
    // Hide it from the inbox right away
    for (const k of [b.scope ? `inbox:${b.scope}` : null, 'inbox:all'].filter(Boolean)) {
      const c = await cacheGet(env, k);
      if (c) { c.value.items = c.value.items.filter((i) => i.id !== b.commentId); c.value.answered = [...(c.value.answered || []), String(b.commentId)]; await cacheSet(env, k, c.value, TTL); }
    }
    return json({ ok: true, id });
  } catch (e) {
    const m = clean(e);
    if (acc.platform === 'youtube' && /insufficient|scope|permission|forbidden/i.test(m)) return err('YouTube needs permission to reply. Reconnect YouTube in Accounts (LaunchPad now asks for it), then try again.', 403);
    if (/\(#10\)|\(#200\)|permission/i.test(m)) return err(acc.platform === 'instagram' ? 'Add instagram_manage_comments to your Meta app and a new token, then try again.' : 'Add pages_manage_engagement to your Meta app and a new token, then try again.', 403);
    return err(`Couldn't send: ${m}`, 502);
  }
}
