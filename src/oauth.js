import { getAccount, now, upsertAccount } from './db.js';
import { sessionCookie } from './auth.js';
import { upsertGoogleUser } from './tenant.js';
import { cookie, err, formPost, getCookie, json, parseApi, randomId, readJson, redirect, requestOrigin } from './util.js';

const STATE_COOKIE = 'oauth_state';
const clearState = ['set-cookie', cookie(STATE_COOKIE, '', { maxAge: 0 })];

export const graphBase = (env) => `https://graph.facebook.com/${env.META_GRAPH_VERSION || 'v26.0'}`;

function startRedirect(url) {
  const state = randomId();
  url.searchParams.set('state', state);
  return redirect(url.toString(), [['set-cookie', cookie(STATE_COOKIE, state, { maxAge: 900 })]]);
}

function checkState(request, url) {
  const expected = getCookie(request, STATE_COOKIE);
  if (!expected || expected !== url.searchParams.get('state')) {
    throw new Error('Sign-in expired or state mismatch, please try connecting again.');
  }
}

const done = (query) => redirect(`/?${query}#accounts`, [clearState]);

// ======================= Google / YouTube =======================
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl', // read and reply to comments (comment inbox)
  'https://www.googleapis.com/auth/yt-analytics.readonly', // channel analytics
  'https://www.googleapis.com/auth/yt-analytics-monetary.readonly', // earnings (Earn page)
  'https://www.googleapis.com/auth/drive.file', // only files LaunchPad itself creates
];

/** "Sign in with Google" for LaunchPad users. Only basic profile and email; no YouTube access. */
export function googleLoginStart(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect('/?error=' + encodeURIComponent('Google sign-in is not set up on this LaunchPad.'));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  url.searchParams.set('redirect_uri', `${requestOrigin(env, request)}/auth/google/callback`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('prompt', 'select_account');
  const state = 'login.' + randomId();
  url.searchParams.set('state', state);
  return redirect(url.toString(), [['set-cookie', cookie(STATE_COOKIE, state, { maxAge: 900 })]]);
}
export const isLoginCallback = (request) => String(getCookie(request, STATE_COOKIE) || '').startsWith('login.');

export async function googleLoginCallback(request, env) {
  const url = new URL(request.url);
  const back = (q) => redirect(`/?${q}`, [clearState]);
  if (url.searchParams.get('error')) return back('error=' + encodeURIComponent('Google sign-in was cancelled.'));
  checkState(request, url);
  const tok = await formPost('https://oauth2.googleapis.com/token', {
    code: url.searchParams.get('code'), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: `${requestOrigin(env, request)}/auth/google/callback`, grant_type: 'authorization_code',
  });
  const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` } }).then(parseApi);
  const user = await upsertGoogleUser(env, info);
  if (user.status === 'rejected') return back('error=' + encodeURIComponent('This account was not approved for LaunchPad.'));
  return redirect('/', [clearState, ['set-cookie', await sessionCookie(env, user.id)]]);
}

export function googleStart(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return redirect('/?error=' + encodeURIComponent('Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets first.') + '#accounts');
  }
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  url.searchParams.set('redirect_uri', `${requestOrigin(env, request)}/auth/google/callback`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  return startRedirect(url);
}

export async function googleCallback(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get('error')) return done('error=' + encodeURIComponent('Google: ' + url.searchParams.get('error')));
  checkState(request, url);

  const tok = await formPost('https://oauth2.googleapis.com/token', {
    code: url.searchParams.get('code'),
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: `${requestOrigin(env, request)}/auth/google/callback`,
    grant_type: 'authorization_code',
  });

  const ch = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
    headers: { authorization: `Bearer ${tok.access_token}` },
  }).then(parseApi);
  const c = ch.items?.[0];
  if (!c) throw new Error('This Google account has no YouTube channel.');

  const id = `yt:${c.id}`;
  const existing = await getAccount(env, id);
  if (!tok.refresh_token && !existing?.refresh_token) {
    throw new Error('Google did not return a refresh token. Remove LaunchPad at myaccount.google.com/permissions and connect again.');
  }
  await upsertAccount(env, {
    id,
    platform: 'youtube',
    external_id: c.id,
    name: c.snippet.title,
    avatar: c.snippet.thumbnails?.default?.url,
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || null,
    token_expires_at: now() + (tok.expires_in || 3600) * 1000,
    meta: { handle: c.snippet.customUrl || null },
  });
  return done('connected=' + encodeURIComponent(c.snippet.title));
}

/** Valid Google access token for an account, refreshing it when needed. */
export async function googleAccessToken(env, acc) {
  if (acc.access_token && acc.token_expires_at > now() + 120_000) return acc.access_token;
  if (!acc.refresh_token) throw Object.assign(new Error('YouTube: no refresh token, reconnect this channel.'), { permanent: true });
  let tok;
  try {
    tok = await formPost('https://oauth2.googleapis.com/token', {
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: acc.refresh_token,
      grant_type: 'refresh_token',
    });
  } catch (e) {
    if (String(e.message).includes('invalid_grant')) {
      throw Object.assign(new Error('YouTube sign-in expired or was revoked, reconnect the channel in Accounts.'), { permanent: true });
    }
    throw e;
  }
  const exp = now() + (tok.expires_in || 3600) * 1000;
  await env.DB.prepare('UPDATE accounts SET access_token = ?, token_expires_at = ?, updated_at = ? WHERE id = ?')
    .bind(tok.access_token, exp, now(), acc.id).run();
  acc.access_token = tok.access_token;
  acc.token_expires_at = exp;
  return tok.access_token;
}

// ======================= Meta / Facebook + Instagram =======================
const META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
  'instagram_basic',
  'instagram_content_publish',
  'read_insights',
  'instagram_manage_insights',
];

export function metaStart(request, env) {
  if (!env.META_APP_ID || !env.META_APP_SECRET) {
    return redirect('/?error=' + encodeURIComponent('Add META_APP_ID and META_APP_SECRET secrets first.') + '#accounts');
  }
  const url = new URL(`https://www.facebook.com/${env.META_GRAPH_VERSION || 'v26.0'}/dialog/oauth`);
  url.searchParams.set('client_id', env.META_APP_ID);
  url.searchParams.set('redirect_uri', `${requestOrigin(env, request)}/auth/meta/callback`);
  url.searchParams.set('response_type', 'code');
  if (env.META_CONFIG_ID) url.searchParams.set('config_id', env.META_CONFIG_ID); // Facebook Login for Business
  else url.searchParams.set('scope', META_SCOPES.join(','));
  return startRedirect(url);
}

export async function metaCallback(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get('error')) {
    return done('error=' + encodeURIComponent('Facebook: ' + (url.searchParams.get('error_description') || url.searchParams.get('error'))));
  }
  checkState(request, url);
  const g = graphBase(env);
  const redirectUri = `${requestOrigin(env, request)}/auth/meta/callback`;

  const short = await fetch(`${g}/oauth/access_token?` + new URLSearchParams({
    client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: redirectUri, code: url.searchParams.get('code'),
  })).then(parseApi);

  // Long-lived user token -> Page tokens from it don't expire
  const long = await fetch(`${g}/oauth/access_token?` + new URLSearchParams({
    grant_type: 'fb_exchange_token', client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: short.access_token,
  })).then(parseApi);

  const pages = await fetch(`${g}/me/accounts?` + new URLSearchParams({
    fields: 'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
    limit: '100',
    access_token: long.access_token,
  })).then(parseApi);

  if (!pages.data?.length) throw new Error('No Facebook Pages found. Pick your Page(s) on the Facebook permission screen.');
  const { fb, ig } = await savePages(env, pages.data);
  return done('connected=' + encodeURIComponent(`${fb} Facebook Page(s), ${ig} Instagram account(s)`));
}

const PAGE_FIELDS = 'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}';

async function savePages(env, pages) {
  let fb = 0, ig = 0;
  for (const p of pages) {
    await upsertAccount(env, {
      id: `fb:${p.id}`, platform: 'facebook', external_id: p.id, name: p.name,
      avatar: p.picture?.data?.url, access_token: p.access_token, meta: {},
    });
    fb++;
    const iga = p.instagram_business_account;
    if (iga) {
      await upsertAccount(env, {
        id: `ig:${iga.id}`, platform: 'instagram', external_id: iga.id, name: iga.username ? `@${iga.username}` : iga.name,
        avatar: iga.profile_picture_url, access_token: p.access_token, meta: { pageId: p.id, pageName: p.name },
      });
      ig++;
    }
  }
  return { fb, ig };
}

/**
 * Connect Facebook Pages (+ linked Instagram) by pasting an access token from Graph API Explorer.
 * Accepts a User token (all your Pages are added) or a single Page token.
 */
export async function metaConnectToken(request, env) {
  let token = String((await readJson(request)).token || '').trim();
  if (!token) return err('Paste an access token');
  const g = graphBase(env);
  const q = (path, fields) => fetch(`${g}/${path}?` + new URLSearchParams({ ...(fields ? { fields } : {}), access_token: token })).then(parseApi);

  // Turn a short-lived user token into a 60-day one when the app keys are saved
  let extended = false;
  if (env.META_APP_ID && env.META_APP_SECRET) {
    try {
      const long = await fetch(`${g}/oauth/access_token?` + new URLSearchParams({
        grant_type: 'fb_exchange_token', client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: token,
      })).then(parseApi);
      token = long.access_token;
      extended = true;
    } catch {}
  }

  let me;
  try { me = await q('me', 'id,name'); }
  catch (e) { return err('Meta rejected that token: ' + e.message.replace(/^\d+ /, '')); }

  let pages = [];
  try { pages = (await q('me/accounts', PAGE_FIELDS)).data || []; } catch {}
  if (!pages.length) {
    // Maybe it is a Page token
    try {
      const page = await q(me.id, PAGE_FIELDS.replace('access_token,', ''));
      pages = [{ ...page, access_token: token }];
    } catch {
      return err('No Facebook Pages found for this token. In Graph API Explorer, add the pages_show_list permission and select your Page when you generate it.');
    }
  }
  const { fb, ig } = await savePages(env, pages);
  return json({ ok: true, fb, ig, extended });
}
