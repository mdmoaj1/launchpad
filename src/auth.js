import { cookie, err, getCookie, json, readJson, rememberOrigin, safeEqual, sign, verify } from './util.js';
import { getUser, OWNER } from './tenant.js';
import { now } from './db.js';

const DAY = 86400;
const SESSION_DAYS = 30;

/** Session cookie: "owner.<exp>" for the password login, "u.<userId>.<exp>" for Google sign-ins. */
export async function createSession(env, userId = null) {
  const exp = Date.now() + SESSION_DAYS * DAY * 1000;
  const payload = userId ? `u.${userId}.${exp}` : `owner.${exp}`;
  return `${payload}.${await sign(env.SESSION_SECRET, payload)}`;
}
export const sessionCookie = async (env, userId) => cookie('sid', await createSession(env, userId), { maxAge: SESSION_DAYS * DAY });

/** Who is signed in: the owner, a user record (any status), or null. */
export async function sessionUser(request, env) {
  if (!env.SESSION_SECRET) return null;
  const value = getCookie(request, 'sid');
  if (!value) return null;
  const i = value.lastIndexOf('.');
  if (i < 0) return null;
  const payload = value.slice(0, i);
  if (!(await verify(env.SESSION_SECRET, payload, value.slice(i + 1)))) return null;
  const parts = payload.split('.');
  if (parts[0] === 'owner') return Number(parts[1]) > Date.now() ? OWNER : null;
  if (parts[0] !== 'u' || !(Number(parts[2]) > Date.now())) return null;
  const u = await getUser(env, parts[1]);
  if (!u) return null;
  // Remember when people were last active (at most once an hour)
  if (!u.last_seen || now() - u.last_seen > 3600_000) await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(now(), u.id).run().catch(() => {});
  return { ...u, role: 'user' };
}

export async function handleLogin(request, env) {
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
    return err('Server not set up yet: add the ADMIN_PASSWORD and SESSION_SECRET secrets.', 500);
  }
  const { password } = await readJson(request);
  // Compare HMACs so the check takes the same time whatever the input length
  const given = await sign(env.SESSION_SECRET, `pw:${password || ''}`);
  const real = await sign(env.SESSION_SECRET, `pw:${env.ADMIN_PASSWORD}`);
  if (!safeEqual(given, real)) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    return err('Wrong password', 401);
  }
  await rememberOrigin(env, request).catch(() => {});
  return json({ ok: true }, 200, { 'set-cookie': await sessionCookie(env) });
}

export function handleLogout() {
  return json({ ok: true }, 200, { 'set-cookie': cookie('sid', '', { maxAge: 0 }) });
}
