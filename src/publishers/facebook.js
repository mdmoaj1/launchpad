import { graphBase } from '../oauth.js';
import { formPost, parseApi, permanent } from '../util.js';

/**
 * Facebook Page publishing.
 * format: 'reel' | 'video' | 'post'
 * Meta fetches the file itself from our signed media URL.
 */
export async function publish(ctx) {
  const { env, account, post, media, mediaUrl, target, state } = ctx;
  const g = graphBase(env);
  const page = account.external_id;
  const token = account.access_token;
  const caption = post.caption || '';

  if (target.format === 'reel') {
    if (!media || media.kind !== 'video') throw permanent('Facebook Reels need a video.');

    // Second+ run: wait for Facebook to finish processing
    if (state.phase === 'check') return checkReel(ctx, g, token);

    const start = await formPost(`${g}/${page}/video_reels`, { upload_phase: 'start', access_token: token });
    const videoId = start.video_id;
    const up = await fetch(`https://rupload.facebook.com/video-upload/${env.META_GRAPH_VERSION || 'v26.0'}/${videoId}`, {
      method: 'POST',
      headers: { authorization: `OAuth ${token}`, file_url: mediaUrl },
    });
    await parseApi(up);
    await formPost(`${g}/${page}/video_reels`, {
      upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: caption, access_token: token,
    });
    Object.assign(state, { phase: 'check', videoId, checks: 0 });
    return { status: 'processing', retryInMs: 45_000 };
  }

  if (target.format === 'video' || (target.format === 'post' && media?.kind === 'video')) {
    if (!media || media.kind !== 'video') throw permanent('Facebook video posts need a video.');
    const r = await formPost(`${g}/${page}/videos`, {
      file_url: mediaUrl, title: (post.title || '').slice(0, 255), description: caption, access_token: token,
    });
    return { status: 'published', remote_id: r.id, remote_url: `https://www.facebook.com/${page}/videos/${r.id}` };
  }

  // Image or text post
  if (media?.kind === 'image') {
    const r = await formPost(`${g}/${page}/photos`, { url: mediaUrl, caption, access_token: token });
    const id = r.post_id || r.id;
    return { status: 'published', remote_id: id, remote_url: `https://www.facebook.com/${id}` };
  }
  if (!caption && !post.link) throw permanent('A text post needs a caption or a link.');
  const r = await formPost(`${g}/${page}/feed`, { message: caption, link: post.link, access_token: token });
  return { status: 'published', remote_id: r.id, remote_url: `https://www.facebook.com/${r.id}` };
}

async function checkReel({ state }, g, token) {
  const v = await fetch(`${g}/${state.videoId}?fields=status&access_token=${encodeURIComponent(token)}`).then(parseApi);
  const s = v.status || {};
  const url = `https://www.facebook.com/reel/${state.videoId}`;
  if (s.video_status === 'error' || s.processing_phase?.status === 'error' || s.publishing_phase?.status === 'error') {
    const msg = s.processing_phase?.error?.message || s.publishing_phase?.error?.message || 'processing failed';
    const e = permanent(`Facebook Reel ${msg}`);
    e.resetState = true;
    throw e;
  }
  if (s.video_status === 'ready' || s.publishing_phase?.status === 'complete') {
    return { status: 'published', remote_id: state.videoId, remote_url: url };
  }
  state.checks = (state.checks || 0) + 1;
  if (state.checks > 30) return { status: 'published', remote_id: state.videoId, remote_url: url }; // still processing on FB's side
  return { status: 'processing', retryInMs: 60_000 };
}
