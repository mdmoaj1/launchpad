import { googleAccessToken } from '../oauth.js';
import { openStored } from '../storage.js';
import { parseApi, permanent } from '../util.js';

const clean = (s) => String(s || '').replace(/[<>]/g, '').trim();

/**
 * Uploads the video straight from R2 to YouTube (resumable upload, one PUT).
 * format: 'short' | 'video'
 */
export async function publish({ env, account, post, media, options, target }) {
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
  const init = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=true',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-length': String(size),
        'x-upload-content-type': media.content_type,
      },
      body: JSON.stringify(metadata),
    }
  );
  if (!init.ok) await parseApi(init); // throws with YouTube's message
  const uploadUrl = init.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube did not return an upload URL.');

  // Stream the file from storage (Drive or R2) to YouTube without buffering it in memory
  const src = await openStored(env, media.key);
  if (!src) throw permanent('The media file is missing from storage.');
  const { readable, writable } = new FixedLengthStream(size);
  const pump = src.body.pipeTo(writable);
  const up = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': media.content_type }, body: readable });
  await pump.catch(() => {});
  const video = await parseApi(up);

  return {
    status: 'published',
    remote_id: video.id,
    remote_url: isShort ? `https://youtube.com/shorts/${video.id}` : `https://youtu.be/${video.id}`,
  };
}
