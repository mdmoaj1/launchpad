const enc = new TextEncoder();
const dec = new TextDecoder();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export const err = (message, status = 400) => json({ error: message }, status);

export function redirect(location, extraHeaders = []) {
  const headers = new Headers({ location });
  for (const [k, v] of extraHeaders) headers.append(k, v);
  return new Response(null, { status: 302, headers });
}

export function permanent(message) {
  const e = new Error(message);
  e.permanent = true;
  return e;
}

// ---------- base64url ----------
export function b64urlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export const b64urlEncodeStr = (str) => b64urlEncode(enc.encode(str));
export function b64urlDecodeStr(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

// ---------- HMAC signing ----------
const keyCache = new Map();
async function hmacKey(secret) {
  if (!keyCache.has(secret)) {
    keyCache.set(secret, crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
  }
  return keyCache.get(secret);
}
export async function sign(secret, data) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data));
  return b64urlEncode(sig);
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function verify(secret, data, sig) {
  return safeEqual(await sign(secret, data), sig);
}

export function randomId(bytes = 12) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64urlEncode(a);
}

// ---------- cookies ----------
export function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
export function cookie(name, value, { maxAge, path = '/' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=Lax; Secure; HttpOnly`;
  if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
  return c;
}

// ---------- HTTP helpers ----------
export async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

/** Parse a JSON API response; throw a readable error on failure (Google + Meta formats). */
export async function parseApi(res) {
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok || data.error) {
    const e = data.error;
    let msg;
    if (typeof e === 'string') msg = data.error_description ? `${e}: ${data.error_description}` : e;
    else if (e) msg = e.error_user_msg || e.message || JSON.stringify(e);
    else msg = text.slice(0, 300) || res.statusText;
    const error = new Error(`${res.status} ${msg}`);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

export async function formPost(url, params, headers = {}) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') body.append(k, String(v));
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body,
  });
  return parseApi(res);
}

// ---------- app base URL ----------
export function requestOrigin(env, request) {
  return (env.PUBLIC_URL || new URL(request.url).origin).replace(/\/+$/, '');
}

/** Base URL for the cron job (no request available): PUBLIC_URL, else the last origin seen at login. */
export async function cronOrigin(env) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/+$/, '');
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'origin'").first();
  if (row?.value) return row.value;
  throw new Error('Set PUBLIC_URL in wrangler.toml (or log in to the dashboard once) so platforms can fetch your media.');
}

export async function rememberOrigin(env, request) {
  const origin = new URL(request.url).origin;
  if (origin.startsWith('http://localhost') || origin.startsWith('http://127.')) return;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('origin', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(origin).run();
}
