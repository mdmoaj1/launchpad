export const now = () => Date.now();

export function getAccount(env, id) {
  return env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
}

export async function upsertAccount(env, a) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO accounts (id, platform, external_id, name, avatar, access_token, refresh_token, token_expires_at, meta, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       avatar = excluded.avatar,
       access_token = excluded.access_token,
       refresh_token = COALESCE(excluded.refresh_token, accounts.refresh_token),
       token_expires_at = excluded.token_expires_at,
       meta = CASE WHEN json_valid(accounts.meta) AND json_extract(accounts.meta, '$.hidden') = 1 THEN json_set(excluded.meta, '$.hidden', json('true')) ELSE excluded.meta END,
       updated_at = excluded.updated_at`
  ).bind(
    a.id, a.platform, a.external_id, a.name ?? null, a.avatar ?? null,
    a.access_token ?? null, a.refresh_token ?? null, a.token_expires_at ?? null,
    JSON.stringify(a.meta || {}), t, t
  ).run();
}

export async function listAccounts(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, platform, external_id, name, avatar, token_expires_at, meta, refresh_token IS NOT NULL AS has_refresh, updated_at FROM accounts ORDER BY platform, name'
  ).all();
  return results.map((r) => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : {} }));
}

export async function deleteAccount(env, id) {
  await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id).run();
}

/** Show or hide an account in Compose (stored in the account's meta). */
export async function setAccountHidden(env, id, hidden) {
  const row = await env.DB.prepare('SELECT meta FROM accounts WHERE id = ?').bind(id).first();
  if (!row) return false;
  let meta = {};
  try { meta = row.meta ? JSON.parse(row.meta) : {}; } catch {}
  meta.hidden = !!hidden;
  await env.DB.prepare('UPDATE accounts SET meta = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(meta), now(), id).run();
  return true;
}
