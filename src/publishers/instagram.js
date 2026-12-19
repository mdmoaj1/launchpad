import { graphBase } from '../oauth.js';
import { formPost, parseApi, permanent } from '../util.js';

/**
 * Instagram (Business/Creator account linked to a Facebook Page).
 * Step 1 creates a media container, later runs check it and publish when ready.
 * Videos go out as Reels; images must be JPEG.
 */
export async function publish({ env, account, post, media, mediaUrl, state }) {
  const g = graphBase(env);
  const ig = account.external_id;
  const token = account.access_token;
  if (!media) throw permanent('Instagram needs an image or a video.');

  if (!state.container) {
    const caption = (post.caption || '').slice(0, 2200);
    let params;
    if (media.kind === 'video') {
      params = { media_type: 'REELS', video_url: mediaUrl, caption, share_to_feed: 'true', access_token: token };
    } else {
      if (!/^image\/jpe?g$/.test(media.content_type)) throw permanent('Instagram only accepts JPEG images through the API.');
      params = { image_url: mediaUrl, caption, access_token: token };
    }
    const c = await formPost(`${g}/${ig}/media`, params);
    Object.assign(state, { container: c.id, checks: 0 });
  }

  const s = await fetch(`${g}/${state.container}?fields=status_code,status&access_token=${encodeURIComponent(token)}`).then(parseApi);

  if (s.status_code === 'FINISHED') {
    const p = await formPost(`${g}/${ig}/media_publish`, { creation_id: state.container, access_token: token });
    let url = null;
    try {
      url = (await fetch(`${g}/${p.id}?fields=permalink&access_token=${encodeURIComponent(token)}`).then(parseApi)).permalink;
    } catch {}
    return { status: 'published', remote_id: p.id, remote_url: url };
  }
  if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
    const e = permanent(`Instagram couldn't process the file (${s.status_code}${s.status ? ': ' + s.status : ''}). Check format: MP4/H.264, 9:16, under 15 min.`);
    e.resetState = true;
    throw e;
  }
  state.checks = (state.checks || 0) + 1;
  if (state.checks > 40) {
    const e = permanent('Instagram is taking too long to process this video.');
    e.resetState = true;
    throw e;
  }
  return { status: 'processing', retryInMs: 45_000 };
}
