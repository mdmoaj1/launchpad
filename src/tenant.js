// Multi-user support (invite-only).
//
// The owner (password login) keeps the original tables, so nothing moves.
// Every approved user gets a private copy of the tables with a prefix (t_<userId>_accounts, ...).
// Each request runs with an `env` whose DB rewrites table names to that user's tables,
// so the rest of the app needs no changes and one user can never read another's rows.
import { now } from './db.js';
import { err, json, randomId, readJson } from './util.js';

const TABLES = ['accounts', 'media', 'posts', 'targets', 'settings', 'snapshots', 'cache'];
const TABLE_RE = new RegExp(`\\b(${TABLES.join('|')})\\b`, 'g');
export const OWNER = { id: 'owner', role: 'owner', status: 'approved', name: 'Owner', email: null };

const prefixFor = (userId) => `t_${String(userId).replace(/[^A-Za-z0-9]/g, '')}_`;

/** D1 lookalike that points every query at one user's tables. */
export function scopedDB(db, prefix) {
  const rw = (sql) => sql.replace(TABLE_RE, `${prefix}$1`).replace(/\bidx_/g, `${prefix}idx_`);
  return {
    prepare: (sql) => db.prepare(rw(sql)),
    batch: (stmts) => db.batch(stmts), // statements were already rewritten by prepare()
    exec: (sql) => db.exec(rw(sql)),
    dump: () => { throw new Error('Not available'); },
  };
}

/** The env a request (or a cron job) runs with for one user. */
export function tenantEnv(env, user) {
  if (!user || user.role === 'owner') return { ...env, TENANT: '', USER: user || OWNER, ROOT_DB: env.DB };
  return { ...env, DB: scopedDB(env.DB, prefixFor(user.id)), TENANT: user.id, USER: user, ROOT_DB: env.DB };
}

// ---------- users table (in the owner's database) ----------
let usersReady = false;
export async function ensureUsers(env) {
  if (usersReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, avatar TEXT, google_sub TEXT,
    status TEXT NOT NULL, created_at INTEGER NOT NULL, approved_at INTEGER, last_seen INTEGER, note TEXT)`).run();
  usersReady = true;
}
export async function getUser(env, id) {
  await ensureUsers(env);
  return env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
}
export async function approvedUsers(env) {
  await ensureUsers(env);
  const { results } = await env.DB.prepare("SELECT * FROM users WHERE status = 'approved' ORDER BY approved_at").all();
  return results;
}

/** Called after Google sign-in. New people start as "pending" until the owner approves them. */
export async function upsertGoogleUser(env, info) {
  await ensureUsers(env);
  const email = String(info.email || '').toLowerCase();
  if (!email || info.email_verified === false) throw new Error('Google did not share a verified email address.');
  let u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (u) {
    await env.DB.prepare('UPDATE users SET name = ?, avatar = ?, google_sub = ?, last_seen = ? WHERE id = ?').bind(info.name || u.name, info.picture || u.avatar, info.sub || u.google_sub, now(), u.id).run();
    return { ...u, name: info.name || u.name, avatar: info.picture || u.avatar };
  }
  const max = Math.max(1, Number(env.MAX_USERS || 30));
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE status IN ('pending','approved','paused')").first();
  if (n >= max) throw new Error('LaunchPad is not taking new sign-ups right now.');
  u = { id: randomId(10).replace(/[^A-Za-z0-9]/g, 'x'), email, name: info.name || email.split('@')[0], avatar: info.picture || null, google_sub: info.sub || null, status: 'pending', created_at: now() };
  await env.DB.prepare('INSERT INTO users (id, email, name, avatar, google_sub, status, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(u.id, u.email, u.name, u.avatar, u.google_sub, u.status, u.created_at, now()).run();
  return u;
}

// ---------- per-user tables ----------
const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, platform TEXT NOT NULL, external_id TEXT NOT NULL, name TEXT, avatar TEXT, access_token TEXT, refresh_token TEXT, token_expires_at INTEGER, meta TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS media (key TEXT PRIMARY KEY, filename TEXT, content_type TEXT NOT NULL, size INTEGER, kind TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT, caption TEXT, link TEXT, media_key TEXT, scheduled_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS targets (id TEXT PRIMARY KEY, post_id TEXT NOT NULL, account_id TEXT NOT NULL, platform TEXT NOT NULL, format TEXT NOT NULL, options TEXT, status TEXT NOT NULL, state TEXT, remote_id TEXT, remote_url TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER, locked_until INTEGER, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_targets_due ON targets (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_targets_post ON targets (post_id);
CREATE INDEX IF NOT EXISTS idx_posts_time ON posts (scheduled_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS snapshots (account_id TEXT NOT NULL, day TEXT NOT NULL, platform TEXT NOT NULL, followers INTEGER, total_views INTEGER, media_count INTEGER, PRIMARY KEY (account_id, day));
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL);`;

export async function provisionTables(env, userId) {
  const db = scopedDB(env.DB, prefixFor(userId));
  await db.batch(SCHEMA.trim().split(';').map((s) => s.trim()).filter(Boolean).map((s) => db.prepare(s)));
}
async function dropTables(env, userId) {
  const p = prefixFor(userId);
  await env.DB.batch([...['idx_targets_due', 'idx_targets_post', 'idx_posts_time'].map((i) => env.DB.prepare(`DROP INDEX IF EXISTS ${p}${i}`)),
    ...TABLES.map((t) => env.DB.prepare(`DROP TABLE IF EXISTS ${p}${t}`))]);
}

// ---------- admin (owner only) ----------
export async function adminUsersApi(request, env, id) {
  if (env.USER?.role !== 'owner') return err('Only the owner can manage users', 403);
  const db = env.ROOT_DB || env.DB;
  const root = { ...env, DB: db };
  await ensureUsers(root);
  if (request.method === 'GET') {
    const { results } = await db.prepare('SELECT id, email, name, avatar, status, created_at, approved_at, last_seen, note FROM users ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, created_at DESC').all();
    // Accounts and posts per approved user, so you can see who is using what
    for (const u of results) {
      if (u.status !== 'approved' && u.status !== 'paused') continue;
      try {
        const udb = scopedDB(db, prefixFor(u.id));
        const a = await udb.prepare('SELECT platform, COUNT(*) AS n FROM accounts GROUP BY platform').all();
        const p = await udb.prepare("SELECT COUNT(*) AS n FROM targets WHERE status = 'published'").first();
        u.accounts = Object.fromEntries(a.results.map((r) => [r.platform, r.n]));
        u.published = p?.n || 0;
      } catch { u.accounts = {}; u.published = 0; }
    }
    return json({ users: results, max: Math.max(1, Number(env.MAX_USERS || 30)) });
  }
  const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id || '').first();
  if (!u) return err('User not found', 404);
  const { action, note } = await readJson(request);
  if (action === 'approve' || action === 'resume') {
    await provisionTables(root, u.id);
    await db.prepare("UPDATE users SET status = 'approved', approved_at = COALESCE(approved_at, ?) WHERE id = ?").bind(now(), u.id).run();
  } else if (action === 'reject') {
    await db.prepare("UPDATE users SET status = 'rejected' WHERE id = ?").bind(u.id).run();
  } else if (action === 'pause') {
    await db.prepare("UPDATE users SET status = 'paused' WHERE id = ?").bind(u.id).run();
  } else if (action === 'delete') {
    await dropTables(root, u.id);
    await db.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run();
  } else if (action === 'note') {
    await db.prepare('UPDATE users SET note = ? WHERE id = ?').bind(String(note || '').slice(0, 200), u.id).run();
  } else return err('Unknown action');
  return json({ ok: true });
}
