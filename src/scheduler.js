import { getAccount, now } from './db.js';
import { signedMediaUrl } from './media.js';
import { publish as facebook } from './publishers/facebook.js';
import { publish as instagram } from './publishers/instagram.js';
import { publish as youtube } from './publishers/youtube.js';
import { cronOrigin } from './util.js';
import { postFirstComment } from './publishplus.js';

const PUBLISHERS = { youtube, facebook, instagram };
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [0, 2 * 60_000, 10 * 60_000, 30 * 60_000];
const LOCK_MS = 20 * 60_000;

/** Runs every minute: picks due targets and moves each one step forward. */
export async function runScheduler(env) {
  const t = now();
  const limit = Math.max(1, Number(env.MAX_JOBS_PER_RUN || 3));
  const { results } = await env.DB.prepare(
    `SELECT t.*, p.title, p.caption, p.link, p.media_key, p.scheduled_at
       FROM targets t JOIN posts p ON p.id = t.post_id
      WHERE t.status IN ('pending', 'processing')
        AND p.scheduled_at <= ?1
        AND COALESCE(t.next_attempt_at, 0) <= ?1
        AND COALESCE(t.locked_until, 0) < ?1
      ORDER BY p.scheduled_at ASC
      LIMIT ?2`
  ).bind(t, limit).all();
  if (!results.length) return 0;

  let base;
  try {
    base = await cronOrigin(env);
  } catch (e) {
    // Show the setup problem on the posts instead of failing silently
    await env.DB.batch(results.map((r) => env.DB.prepare('UPDATE targets SET error = ?, updated_at = ? WHERE id = ?').bind(e.message, now(), r.id)));
    throw e;
  }
  for (const row of results) await runTarget(env, base, row);
  return results.length;
}

async function runTarget(env, base, row) {
  const claim = await env.DB.prepare('UPDATE targets SET locked_until = ? WHERE id = ? AND COALESCE(locked_until, 0) < ?')
    .bind(now() + LOCK_MS, row.id, now()).run();
  if (!claim.meta.changes) return; // another run took it

  const ctx = {
    env,
    base,
    target: row,
    post: { title: row.title, caption: row.caption, link: row.link },
    options: safeParse(row.options),
    state: safeParse(row.state),
  };

  try {
    ctx.account = await getAccount(env, row.account_id);
    if (!ctx.account) throw Object.assign(new Error('Account was disconnected.'), { permanent: true });
    if (row.media_key) {
      ctx.media = await env.DB.prepare('SELECT * FROM media WHERE key = ?').bind(row.media_key).first();
      if (!ctx.media) throw Object.assign(new Error('Media file record missing.'), { permanent: true });
      ctx.mediaUrl = await signedMediaUrl(env, base, ctx.media.key, 6 * 3600, ctx.media.filename);
    }

    const r = await PUBLISHERS[row.platform](ctx);

    if (r.status === 'published') {
      // Optional first comment: never fails the post, the outcome is kept for the queue
      if (ctx.options.firstComment && r.remote_id && !ctx.state.firstComment) {
        try { ctx.state.firstComment = { id: await postFirstComment(env, ctx.account, row.platform, r.remote_id, ctx.options.firstComment) }; }
        catch (e) { ctx.state.firstComment = { error: String(e.message || e).slice(0, 200) }; }
      }
      await env.DB.prepare(
        "UPDATE targets SET status = 'published', remote_id = ?, remote_url = ?, error = NULL, state = ?, locked_until = NULL, updated_at = ? WHERE id = ?"
      ).bind(r.remote_id || null, r.remote_url || null, JSON.stringify(ctx.state), now(), row.id).run();
      console.log(`published ${row.platform} ${row.id} -> ${r.remote_url}`);
    } else {
      await env.DB.prepare(
        "UPDATE targets SET status = 'processing', state = ?, error = NULL, next_attempt_at = ?, locked_until = NULL, updated_at = ? WHERE id = ?"
      ).bind(JSON.stringify(ctx.state), now() + (r.retryInMs || 45_000), now(), row.id).run();
    }
  } catch (e) {
    const attempts = (row.attempts || 0) + 1;
    const failed = e.permanent || attempts >= MAX_ATTEMPTS;
    const message = String(e.message || e).slice(0, 1000);
    console.error(`publish error ${row.platform} ${row.id} (attempt ${attempts}): ${message}`);
    await env.DB.prepare(
      'UPDATE targets SET status = ?, attempts = ?, error = ?, state = ?, next_attempt_at = ?, locked_until = NULL, updated_at = ? WHERE id = ?'
    ).bind(
      failed ? 'failed' : 'pending',
      attempts,
      message,
      e.resetState ? null : JSON.stringify(ctx.state),
      failed ? null : now() + BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)],
      now(),
      row.id
    ).run();
  }
}

function safeParse(s) {
  try { return s ? JSON.parse(s) : {}; } catch { return {}; }
}
