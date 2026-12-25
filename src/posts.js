import { now } from './db.js';
import { deleteMediaIfUnused, signedMediaUrl } from './media.js';
import { err, json, randomId, readJson, requestOrigin } from './util.js';

const FORMATS = {
  short: { youtube: 'short', facebook: 'reel', instagram: 'reel' },
  long: { youtube: 'video', facebook: 'video', instagram: 'reel' },
  post: { facebook: 'post', instagram: 'post' },
};

export async function createPost(request, env) {
  const b = await readJson(request);
  const type = b.type;
  if (!FORMATS[type]) return err('Unknown post type');
  const accountIds = [...new Set(b.accounts || [])];
  if (!accountIds.length) return err('Pick at least one account');

  let media = null;
  if (b.mediaKey) {
    media = await env.DB.prepare('SELECT * FROM media WHERE key = ?').bind(b.mediaKey).first();
    if (!media) return err('Uploaded file not found, upload it again');
  }
  if (type !== 'post' && media?.kind !== 'video') return err('Shorts and long videos need a video file');
  if (type === 'post' && !media && !String(b.caption || '').trim() && !b.link) return err('Write something or add an image');

  const placeholders = accountIds.map(() => '?').join(',');
  const { results: accounts } = await env.DB.prepare(`SELECT id, platform, name FROM accounts WHERE id IN (${placeholders})`)
    .bind(...accountIds).all();
  if (accounts.length !== accountIds.length) return err('One of the selected accounts is no longer connected');

  for (const a of accounts) {
    if (!FORMATS[type][a.platform]) return err(`${a.name}: YouTube can't take image/text posts`);
    if (a.platform === 'instagram' && !media) return err(`${a.name}: Instagram needs an image or video`);
  }

  const scheduledAt = b.scheduledAt ? Number(b.scheduledAt) : now();
  if (!Number.isFinite(scheduledAt)) return err('Bad schedule time');

  const t = now();
  const postId = randomId(9);
  const stmts = [
    env.DB.prepare('INSERT INTO posts (id, type, title, caption, link, media_key, scheduled_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(postId, type, b.title || null, b.caption || '', b.link || null, media?.key || null, scheduledAt, t, t),
  ];
  for (const a of accounts) {
    const options = a.platform === 'youtube' ? { ...(b.youtube || {}) } : {};
    if (a.platform === 'youtube') { if (options.titleB) options.titleB = String(options.titleB).trim().slice(0, 100); if (!options.titleB) delete options.titleB; }
    const fc = String(b.firstComment || '').trim().slice(0, 2000);
    if (fc) options.firstComment = fc;
    stmts.push(
      env.DB.prepare('INSERT INTO targets (id, post_id, account_id, platform, format, options, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(randomId(9), postId, a.id, a.platform, FORMATS[type][a.platform], JSON.stringify(options), 'pending', t)
    );
  }
  await env.DB.batch(stmts);
  return json({ id: postId, scheduledAt });
}

function summarize(targets, scheduledAt) {
  const s = targets.map((t) => t.status);
  if (s.every((x) => x === 'published')) return 'published';
  if (s.every((x) => x === 'published' || x === 'failed')) return s.includes('published') ? 'partial' : 'failed';
  if (scheduledAt > now()) return 'scheduled';
  return 'publishing';
}

export async function listPosts(request, env) {
  const base = requestOrigin(env, request);
  const { results: posts } = await env.DB.prepare(
    `SELECT p.*, m.kind AS media_kind, m.filename AS media_name, m.content_type AS media_type
       FROM posts p LEFT JOIN media m ON m.key = p.media_key
      ORDER BY p.scheduled_at DESC LIMIT 60`
  ).all();
  if (!posts.length) return json({ posts: [] });

  const ids = posts.map((p) => p.id);
  const { results: targets } = await env.DB.prepare(
    `SELECT t.id, t.post_id, t.account_id, t.platform, t.format, t.status, t.remote_url, t.error, t.attempts, t.updated_at, t.state,
            a.name AS account_name, a.avatar AS account_avatar
       FROM targets t LEFT JOIN accounts a ON a.id = t.account_id
      WHERE t.post_id IN (${ids.map(() => '?').join(',')})`
  ).bind(...ids).all();

  const byPost = {};
  for (const t of targets) {
    // Upload progress for pieces still being sent; the raw state stays on the server
    try { const yt = JSON.parse(t.state || '{}').yt; t.progress = yt?.size ? Math.floor((yt.offset / yt.size) * 100) : null; } catch { t.progress = null; }
    delete t.state;
    (byPost[t.post_id] ||= []).push(t);
  }

  const out = [];
  for (const p of posts) {
    const ts = byPost[p.id] || [];
    out.push({
      ...p,
      targets: ts,
      status: summarize(ts, p.scheduled_at),
      media_url: p.media_key ? await signedMediaUrl(env, base, p.media_key, 3 * 3600, p.media_name) : null,
    });
  }
  return json({ posts: out });
}

export async function deletePost(env, id) {
  const post = await env.DB.prepare('SELECT media_key FROM posts WHERE id = ?').bind(id).first();
  if (!post) return err('Post not found', 404);
  const busy = await env.DB.prepare('SELECT COUNT(*) AS n FROM targets WHERE post_id = ? AND locked_until > ?').bind(id, now()).first();
  if (busy?.n) return err('This post is uploading right now, try again in a few minutes', 409);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM targets WHERE post_id = ?').bind(id),
    env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id),
  ]);
  await deleteMediaIfUnused(env, post.media_key);
  return json({ ok: true });
}

export async function retryPost(env, id) {
  const r = await env.DB.prepare(
    "UPDATE targets SET status = 'pending', attempts = 0, error = NULL, state = NULL, next_attempt_at = NULL, updated_at = ? WHERE post_id = ? AND status = 'failed'"
  ).bind(now(), id).run();
  return json({ ok: true, retried: r.meta.changes });
}

export async function reschedulePost(request, env, id) {
  const { scheduledAt } = await readJson(request);
  const at = scheduledAt ? Number(scheduledAt) : now();
  if (!Number.isFinite(at)) return err('Bad time');
  await env.DB.prepare('UPDATE posts SET scheduled_at = ?, updated_at = ? WHERE id = ?').bind(at, now(), id).run();
  await env.DB.prepare("UPDATE targets SET next_attempt_at = NULL WHERE post_id = ? AND status = 'pending'").bind(id).run();
  return json({ ok: true, scheduledAt: at });
}
