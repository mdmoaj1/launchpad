import { now } from './db.js';
import { b64urlDecodeStr, b64urlEncodeStr, err, json, randomId, readJson, requestOrigin, sign, verify } from './util.js';

const MAX_BYTES = 5 * 1024 ** 3; // 5 GB

export async function mediaCreate(request, env) {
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
  if (!key || !uploadId || !(part >= 1 && part <= 10000)) return err('Bad part request');
  if (!request.body) return err('Empty part');
  const mpu = env.MEDIA.resumeMultipartUpload(key, uploadId);
  const res = await mpu.uploadPart(part, request.body);
  return json({ partNumber: res.partNumber, etag: res.etag });
}

export async function mediaComplete(request, env) {
  const { key, uploadId, parts, filename, contentType } = await readJson(request);
  if (!key || !uploadId || !Array.isArray(parts) || !parts.length) return err('Bad complete request');
  const mpu = env.MEDIA.resumeMultipartUpload(key, uploadId);
  const obj = await mpu.complete(parts.sort((a, b) => a.partNumber - b.partNumber));
  const kind = String(contentType).startsWith('video/') ? 'video' : 'image';
  await env.DB.prepare('INSERT INTO media (key, filename, content_type, size, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(key, filename || null, contentType, obj.size, kind, now()).run();
  return json({ key, kind, size: obj.size, url: await signedMediaUrl(env, requestOrigin(env, request), key, 6 * 3600, filename) });
}

export async function mediaAbort(request, env) {
  const { key, uploadId } = await readJson(request);
  if (key && uploadId) await env.MEDIA.resumeMultipartUpload(key, uploadId).abort().catch(() => {});
  return json({ ok: true });
}

/** Time-limited public link so Meta's servers (and your browser) can fetch a file. */
export async function signedMediaUrl(env, base, key, ttlSec = 6 * 3600, filename) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const k = b64urlEncodeStr(key);
  const sig = await sign(env.SESSION_SECRET, `m.${k}.${exp}`);
  const ext = key.split('.').pop();
  const name = (filename || `file.${ext}`).replace(/[^\w.-]+/g, '_').slice(-80);
  return `${base}/m/${k}.${exp}.${sig}/${name}`;
}

export async function serveMedia(request, env) {
  const token = new URL(request.url).pathname.split('/')[2] || '';
  const [k, exp, sig] = token.split('.');
  if (!k || !exp || !sig) return new Response('Not found', { status: 404 });
  if (Number(exp) * 1000 < Date.now()) return new Response('Link expired', { status: 410 });
  if (!(await verify(env.SESSION_SECRET, `m.${k}.${exp}`, sig))) return new Response('Forbidden', { status: 403 });
  const key = b64urlDecodeStr(k);

  if (request.method === 'HEAD') {
    const head = await env.MEDIA.head(key);
    if (!head) return new Response(null, { status: 404 });
    const h = new Headers();
    head.writeHttpMetadata(h);
    h.set('content-length', String(head.size));
    h.set('accept-ranges', 'bytes');
    h.set('etag', head.httpEtag);
    return new Response(null, { headers: h });
  }

  const hasRange = request.headers.has('range');
  const obj = await env.MEDIA.get(key, hasRange ? { range: request.headers } : undefined);
  if (!obj) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=3600');

  let status = 200;
  if (hasRange && obj.range) {
    let start, end;
    if ('suffix' in obj.range) {
      start = obj.size - obj.range.suffix;
      end = obj.size - 1;
    } else {
      start = obj.range.offset ?? 0;
      end = obj.range.length !== undefined ? start + obj.range.length - 1 : obj.size - 1;
    }
    headers.set('content-range', `bytes ${start}-${end}/${obj.size}`);
    status = 206;
  }
  return new Response(obj.body, { status, headers });
}

/** Delete a media file once no remaining post uses it. */
export async function deleteMediaIfUnused(env, key) {
  if (!key) return;
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM posts WHERE media_key = ?').bind(key).first();
  if (used?.n) return;
  await env.MEDIA.delete(key);
  await env.DB.prepare('DELETE FROM media WHERE key = ?').bind(key).run();
}
