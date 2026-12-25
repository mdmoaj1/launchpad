import { tenantEnv } from './tenant.js';
import { now } from './db.js';
import { googleAccessToken } from './oauth.js';
import { deleteStored, driveFileInfo, ensureDriveFolder, openStored, storageAccount } from './storage.js';
import { b64urlDecodeStr, b64urlEncodeStr, err, json, randomId, readJson, requestOrigin, sign, verify } from './util.js';

const MAX_BYTES = 5 * 1024 ** 3; // 5 GB

const kindOf = (contentType) => (String(contentType).startsWith('video/') ? 'video' : 'image');

async function saveMediaRow(env, key, filename, contentType, size) {
  await env.DB.prepare('INSERT INTO media (key, filename, content_type, size, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(key, filename || null, contentType, size, kindOf(contentType), now()).run();
}

// ======================= Google Drive (default) =======================

/** Gives the browser a short-lived Google token + folder so it can upload straight to your Drive. */
export async function driveStart(request, env) {
  const { contentType = '', size = 0 } = await readJson(request);
  if (!/^(video|image)\//.test(contentType)) return err('Only video or image files are supported');
  if (size > MAX_BYTES) return err('File is larger than 5 GB');
  const acc = await storageAccount(env);
  const token = await googleAccessToken(env, acc);
  const folderId = await ensureDriveFolder(env, acc.id, token);
  return json({ accessToken: token, folderId, accountId: acc.id });
}

export async function driveComplete(request, env) {
  const { accountId, fileId, filename, contentType } = await readJson(request);
  if (!accountId || !fileId) return err('Bad complete request');
  const info = await driveFileInfo(env, accountId, fileId);
  const key = `gd|${accountId}|${info.id}`;
  const type = contentType || info.mimeType;
  const size = Number(info.size || 0);
  await saveMediaRow(env, key, filename || info.name, type, size);
  return json({ key, kind: kindOf(type), size, url: await signedMediaUrl(env, requestOrigin(env, request), key, 6 * 3600, filename) });
}

// ======================= Cloudflare R2 (optional) =======================

export async function mediaCreate(request, env) {
  if (!env.MEDIA) return err('R2 storage is not set up; uploads go to Google Drive.');
  const { filename = 'file', contentType = '', size = 0 } = await readJson(request);
  if (!/^(video|image)\//.test(contentType)) return err('Only video or image files are supported');
  if (size > MAX_BYTES) return err('File is larger than 5 GB');
  const ext = (String(filename).match(/\.([a-z0-9]{1,5})$/i)?.[1] || (contentType.startsWith('video/') ? 'mp4' : 'jpg')).toLowerCase();
  const key = `u/${new Date().toISOString().slice(0, 10)}/${randomId(9)}.${ext}`;
  const mpu = await env.MEDIA.createMultipartUpload(key, {
    httpMetadata: { contentType },
    customMetadata: { filename: String(filename).slice(0, 200) },
  });
  return json({ key, uploadId: mpu.uploadId });
}

export async function mediaPart(request, env) {
  const u = new URL(request.url);
  const key = u.searchParams.get('key');
  const uploadId = u.searchParams.get('uploadId');
  const part = Number(u.searchParams.get('part'));
  if (!env.MEDIA || !key || !uploadId || !(part >= 1 && part <= 10000)) return err('Bad part request');
  if (!request.body) return err('Empty part');
  const res = await env.MEDIA.resumeMultipartUpload(key, uploadId).uploadPart(part, request.body);
  return json({ partNumber: res.partNumber, etag: res.etag });
}

export async function mediaComplete(request, env) {
  const { key, uploadId, parts, filename, contentType } = await readJson(request);
  if (!env.MEDIA || !key || !uploadId || !Array.isArray(parts) || !parts.length) return err('Bad complete request');
  const obj = await env.MEDIA.resumeMultipartUpload(key, uploadId).complete(parts.sort((a, b) => a.partNumber - b.partNumber));
  await saveMediaRow(env, key, filename, contentType, obj.size);
  return json({ key, kind: kindOf(contentType), size: obj.size, url: await signedMediaUrl(env, requestOrigin(env, request), key, 6 * 3600, filename) });
}

export async function mediaAbort(request, env) {
  const { key, uploadId } = await readJson(request);
  if (env.MEDIA && key && uploadId) await env.MEDIA.resumeMultipartUpload(key, uploadId).abort().catch(() => {});
  return json({ ok: true });
}

// ======================= Signed public links =======================

/** Time-limited public link so Meta's servers (and your browser) can fetch a file. */
export async function signedMediaUrl(env, base, key, ttlSec = 6 * 3600, filename) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const k = b64urlEncodeStr(key);
  const t = env.TENANT || '';
  const sig = await sign(env.SESSION_SECRET, t ? `m.${k}.${exp}.${t}` : `m.${k}.${exp}`);
  const ext = (filename || '').split('.').pop() || 'bin';
  const name = (filename || `file.${ext}`).replace(/[^\w.-]+/g, '_').slice(-80);
  return `${base}/m/${t ? `${k}.${exp}.${t}.${sig}` : `${k}.${exp}.${sig}`}/${name}`;
}

export async function serveMedia(request, env) {
  // (env is replaced below when the link belongs to a user)
  const token = new URL(request.url).pathname.split('/')[2] || '';
  const parts = token.split('.');
  const [k, exp] = parts;
  const t = parts.length === 4 ? parts[2] : '';
  const sig = parts.at(-1);
  if (!k || !exp || !sig || parts.length < 3) return new Response('Not found', { status: 404 });
  if (Number(exp) * 1000 < Date.now()) return new Response('Link expired', { status: 410 });
  if (!(await verify(env.SESSION_SECRET, t ? `m.${k}.${exp}.${t}` : `m.${k}.${exp}`, sig))) return new Response('Forbidden', { status: 403 });
  if (t) env = tenantEnv(env, { id: t, role: 'user' }); // that user's media table and Drive
  const key = b64urlDecodeStr(k);

  const row = await env.DB.prepare('SELECT content_type, size FROM media WHERE key = ?').bind(key).first();
  if (!row) return new Response('Not found', { status: 404 });

  if (request.method === 'HEAD') {
    return new Response(null, {
      headers: { 'content-type': row.content_type, 'content-length': String(row.size), 'accept-ranges': 'bytes' },
    });
  }

  const range = request.headers.get('range');
  const src = await openStored(env, key, range);
  if (!src) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  headers.set('content-type', row.content_type);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=3600');
  for (const h of ['content-length', 'content-range', 'etag']) {
    const v = src.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(src.body, { status: src.status === 206 ? 206 : 200, headers });
}

/** Delete a stored file once no remaining post uses it. */
export async function deleteMediaIfUnused(env, key) {
  if (!key) return;
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM posts WHERE media_key = ?').bind(key).first();
  if (used?.n) return;
  await deleteStored(env, key).catch((e) => console.error('delete media:', e.message));
  await env.DB.prepare('DELETE FROM media WHERE key = ?').bind(key).run();
}
