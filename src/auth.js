import { cookie, err, getCookie, json, readJson, rememberOrigin, safeEqual, sign, verify } from './util.js';

const DAY = 86400;
const SESSION_DAYS = 30;

async function createSession(env) {
  const exp = Date.now() + SESSION_DAYS * DAY * 1000;
  const payload = `owner.${exp}`;
  return `${payload}.${await sign(env.SESSION_SECRET, payload)}`;
}

export async function isAuthed(request, env) {
  if (!env.SESSION_SECRET) return false;
  const value = getCookie(request, 'sid');
  if (!value) return false;
  const i = value.lastIndexOf('.');
  if (i < 0) return false;
  const payload = value.slice(0, i);
  if (!(await verify(env.SESSION_SECRET, payload, value.slice(i + 1)))) return false;
  return Number(payload.split('.')[1]) > Date.now();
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
  return json({ ok: true }, 200, { 'set-cookie': cookie('sid', await createSession(env), { maxAge: SESSION_DAYS * DAY }) });
}

export function handleLogout() {
  return json({ ok: true }, 200, { 'set-cookie': cookie('sid', '', { maxAge: 0 }) });
}
