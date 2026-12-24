import { googleAccessToken } from '../oauth.js';
import { openStored } from '../storage.js';
import { now } from '../db.js';
import { parseApi, permanent } from '../util.js';

const DAY = 86400_000;
const CHUNK = 8 * 1024 * 1024; // must be a multiple of 256 KB
const RUN_BUDGET_MS = 4 * 60_000; // keep each run short; the scheduler lock is 20 minutes

const clean = (s) => String(s || '').replace(/[<>]/g, '').trim();

/**
 * Uploads the video from storage (Drive or R2) to YouTube with a resumable upload sent in 8 MB pieces.
 * format: 'short' | 'video'
 */
export async function publish({ env, account, post, media, options, target, state }) {
  if (!media || media.kind !== 'video') throw permanent('YouTube needs a video file.');
  const isShort = target.format === 'short';

  let title = clean(post.title) || clean(post.caption).split('\n')[0] || 'Untitled';
  if (isShort && !/#shorts/i.test(title + ' ' + (post.caption || '')) && (title + ' #Shorts').length <= 100) title += ' #Shorts';
  title = title.slice(0, 100);
  const description = clean(post.caption).slice(0, 5000);
  const tags = String(options.tags || '')
    .split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 30);

  const metadata = {
    snippet: { title, description, tags, categoryId: String(options.categoryId || '28') },
    status: {
      privacyStatus: options.privacy || 'public',
      selfDeclaredMadeForKids: !!options.madeForKids,
      containsSyntheticMedia: !!options.synthetic,
      embeddable: true,
    },
  };

  const size = Number(media.size);
  if (!size) throw permanent('The media file size is unknown; upload it again.');

  const token = await googleAccessToken(env, account);
  const auth = { authorization: `Bearer ${token}` };
  const done = (video) => ({
    status: 'published',
    remote_id: video.id,
    remote_url: isShort ? `https://youtube.com/shorts/${video.id}` : `https://youtu.be/${video.id}`,
  });

  // Resumable upload in pieces, carried across scheduler runs in `state.yt`.
  // A dropped connection only repeats one piece, and a retry never starts a second video.
  let up = state.yt;
  if (up && (up.size !== size || now() - up.created > 6 * DAY)) up = null; // sessions last about a week
  if (!up) {
    const init = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=true',
      {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': media.content_type },
        body: JSON.stringify(metadata),
      }
    );
    if (!init.ok) await parseApi(init); // throws with YouTube's message
    const url = init.headers.get('location');
    if (!url) throw new Error('YouTube did not return an upload URL.');
    up = state.yt = { url, size, offset: 0, created: now(), netFails: 0 };
  } else {
    // Ask YouTube how much it already has (also catches an upload that finished before a dropped reply)
    const st = await fetch(up.url, { method: 'PUT', headers: { ...auth, 'content-range': `bytes */${size}`, 'content-length': '0' } });
    if (st.status === 200 || st.status === 201) { delete state.yt; return done(await st.json()); }
    if (st.status === 404 || st.status === 410) { delete state.yt; return { status: 'processing', retryInMs: 5_000 }; } // expired: start a new session next run
    if (st.status !== 308) await parseApi(st);
    up.offset = rangeEnd(st.headers.get('range'));
  }

  const started = Date.now();
  while (up.offset < size && Date.now() - started < RUN_BUDGET_MS) {
    const end = Math.min(size, up.offset + CHUNK) - 1;
    const len = end - up.offset + 1;
    let res;
    try {
      const src = await openStored(env, media.key, `bytes=${up.offset}-${end}`);
      if (!src) throw permanent('The media file is missing from storage.');
      const { readable, writable } = new FixedLengthStream(len);
      const pump = src.body.pipeTo(writable);
      res = await fetch(up.url, { method: 'PUT', headers: { ...auth, 'content-type': media.content_type, 'content-range': `bytes ${up.offset}-${end}/${size}` }, body: readable });
      await pump.catch(() => {});
    } catch (e) {
      if (e.permanent) throw e;
      // Network blip: keep the session and continue from YouTube's last confirmed byte next minute
      up.netFails = (up.netFails || 0) + 1;
      if (up.netFails > 12) throw new Error(`YouTube upload keeps losing its connection (${Math.round((up.offset / size) * 100)}% sent). It will retry; the video file is still in your Google Drive.`);
      return { status: 'processing', retryInMs: 30_000 };
    }
    if (res.status === 200 || res.status === 201) { delete state.yt; return done(await res.json()); }
    if (res.status === 308) { up.offset = rangeEnd(res.headers.get('range')); up.netFails = 0; continue; }
    if (res.status === 404 || res.status === 410) { delete state.yt; return { status: 'processing', retryInMs: 5_000 }; }
    if (res.status >= 500) { up.netFails = (up.netFails || 0) + 1; return { status: 'processing', retryInMs: 60_000 }; }
    await parseApi(res); // 4xx: YouTube's own error message
  }
  // More to send: carry on next minute
  return { status: 'processing', retryInMs: 5_000 };
}

/** "bytes=0-1234" -> 1235 (next byte to send); no header -> 0 */
function rangeEnd(h) {
  const m = String(h || '').match(/(\d+)-(\d+)/);
  return m ? +m[2] + 1 : 0;
}
