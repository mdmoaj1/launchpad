// Where uploaded files live.
//  - Google Drive (default, free, no card): files go into a "LaunchPad uploads" folder in the
//    Drive of the first Google account you connect. Keys look like  gd|<accountId>|<driveFileId>
//  - Cloudflare R2 (optional): used automatically if an R2 bucket is bound as MEDIA in wrangler.toml.
import { getAccount } from './db.js';
import { googleAccessToken } from './oauth.js';
import { parseApi, permanent } from './util.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';

export const isDriveKey = (key) => key.startsWith('gd|');
export const storageMode = (env) => (env.MEDIA ? 'r2' : 'drive');

function parseDriveKey(key) {
  const [, accountId, fileId] = key.split('|');
  return { accountId, fileId };
}

/** The Google account used for storage: the first connected YouTube/Google account. */
export async function storageAccount(env) {
  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE platform = 'youtube' ORDER BY created_at LIMIT 1").first();
  if (!acc) throw new Error('Connect YouTube (your Google account) first. LaunchPad keeps your uploads in your Google Drive.');
  return acc;
}

async function tokenFor(env, accountId) {
  const acc = await getAccount(env, accountId);
  if (!acc) throw permanent('The Google account holding this file was disconnected. Reconnect it in Accounts.');
  return googleAccessToken(env, acc);
}

/** Make sure the "LaunchPad uploads" Drive folder exists; returns its id. */
export async function ensureDriveFolder(env, accountId, token) {
  const settingKey = `drive_folder:${accountId}`;
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(settingKey).first();
  if (row?.value) {
    const check = await fetch(`${DRIVE}/${row.value}?fields=id,trashed`, { headers: { authorization: `Bearer ${token}` } });
    if (check.ok && !(await check.json()).trashed) return row.value;
  }
  const folder = await fetch(DRIVE, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'LaunchPad uploads', mimeType: 'application/vnd.google-apps.folder' }),
  }).then(parseApi);
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(settingKey, folder.id).run();
  return folder.id;
}

/** Look up an uploaded Drive file (after the browser finished uploading it). */
export async function driveFileInfo(env, accountId, fileId) {
  const token = await tokenFor(env, accountId);
  return fetch(`${DRIVE}/${fileId}?fields=id,name,size,mimeType`, { headers: { authorization: `Bearer ${token}` } }).then(parseApi);
}

/**
 * Open a stored file. Returns a fetch-style Response (status 200/206 with body),
 * or null if missing. `range` is an optional Range header value.
 */
export async function openStored(env, key, range) {
  if (isDriveKey(key)) {
    const { accountId, fileId } = parseDriveKey(key);
    const token = await tokenFor(env, accountId);
    const headers = { authorization: `Bearer ${token}` };
    if (range) headers.range = range;
    const res = await fetch(`${DRIVE}/${fileId}?alt=media&acknowledgeAbuse=false`, { headers });
    if (res.status === 404) return null;
    if (!res.ok && res.status !== 206) await parseApi(res);
    return res;
  }
  // R2
  const obj = await env.MEDIA.get(key, range ? { range: new Headers({ range }) } : undefined);
  if (!obj) return null;
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag);
  let status = 200;
  if (range && obj.range) {
    let start, end;
    if ('suffix' in obj.range) { start = obj.size - obj.range.suffix; end = obj.size - 1; }
    else { start = obj.range.offset ?? 0; end = obj.range.length !== undefined ? start + obj.range.length - 1 : obj.size - 1; }
    h.set('content-range', `bytes ${start}-${end}/${obj.size}`);
    status = 206;
  }
  return new Response(obj.body, { status, headers: h });
}

export async function deleteStored(env, key) {
  if (isDriveKey(key)) {
    const { accountId, fileId } = parseDriveKey(key);
    const token = await tokenFor(env, accountId).catch(() => null);
    if (token) await fetch(`${DRIVE}/${fileId}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
    return;
  }
  if (env.MEDIA) await env.MEDIA.delete(key);
}
