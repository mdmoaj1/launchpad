// "Check access": what a connected login can actually do, with the platforms' own error messages.
import { getAccount } from './db.js';
import { googleAccessToken, graphBase } from './oauth.js';
import { err, json } from './util.js';

const NEED = {
  facebook: ['pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'pages_manage_posts', 'read_insights'],
  instagram: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
  youtube: ['youtube.upload', 'youtube.readonly', 'youtube.force-ssl', 'yt-analytics.readonly', 'yt-analytics-monetary.readonly', 'drive.file'],
};
const clean = (e) => String(e?.message || e).replace(/^\d{3} /, '').slice(0, 300);

async function test(name, fn) {
  try { await fn(); return { name, ok: true }; } catch (e) { return { name, ok: false, error: clean(e) }; }
}
async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error?.message || data.error_description || res.statusText);
  return data;
}

export async function checkAccess(env, id) {
  const acc = await getAccount(env, id);
  if (!acc) return err('Account not found', 404);
  const out = { account: acc.name, platform: acc.platform, scopes: null, missing: [], tests: [], note: null };

  if (acc.platform === 'youtube') {
    let token;
    try { token = await googleAccessToken(env, acc); } catch (e) { return json({ ...out, tests: [{ name: 'Sign-in', ok: false, error: clean(e) }] }); }
    try {
      const info = await getJson(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`);
      out.scopes = String(info.scope || '').split(' ').map((s) => s.replace('https://www.googleapis.com/auth/', ''));
    } catch {}
    const auth = { authorization: `Bearer ${token}` };
    const day = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
    out.tests.push(await test('Read channel (YouTube Data API)', () => getJson('https://www.googleapis.com/youtube/v3/channels?part=id&mine=true', auth)));
    out.tests.push(await test('Read analytics (YouTube Analytics API)', () => getJson(`https://youtubeanalytics.googleapis.com/v2/reports?ids=channel%3D%3DMINE&startDate=${day}&endDate=${day}&metrics=views`, auth)));
  } else {
    const g = graphBase(env);
    const t = encodeURIComponent(acc.access_token || '');
    if (env.META_APP_ID && env.META_APP_SECRET) {
      try {
        const d = (await getJson(`${g}/debug_token?input_token=${t}&access_token=${encodeURIComponent(`${env.META_APP_ID}|${env.META_APP_SECRET}`)}`)).data || {};
        out.scopes = d.scopes || [];
        out.valid = d.is_valid;
        out.expires = d.expires_at ? (d.expires_at === 0 ? 'never' : new Date(d.expires_at * 1000).toISOString().slice(0, 10)) : 'never';
        if (d.app_id && String(d.app_id) !== String(env.META_APP_ID)) out.note = `This token was made with a different Meta app (${d.app_id}) than META_APP_ID (${env.META_APP_ID}).`;
      } catch (e) { out.note = `Couldn't inspect the token: ${clean(e)}`; }
    } else out.note = 'Add META_APP_ID and META_APP_SECRET secrets to see exactly which permissions this login has.';
    const since = Math.floor(Date.now() / 1000) - 3 * 86400, until = Math.floor(Date.now() / 1000);
    if (acc.platform === 'facebook') {
      out.tests.push(await test('Read Page', () => getJson(`${g}/${acc.external_id}?fields=followers_count&access_token=${t}`)));
      out.tests.push(await test('Page insights: views (page_media_view)', () => getJson(`${g}/${acc.external_id}/insights?metric=page_media_view&period=day&since=${since}&until=${until}&access_token=${t}`)));
      out.tests.push(await test('Page insights: engagement (page_post_engagements)', () => getJson(`${g}/${acc.external_id}/insights?metric=page_post_engagements&period=day&since=${since}&until=${until}&access_token=${t}`)));
      out.tests.push(await test('Page insights: new follows (page_daily_follows_unique)', () => getJson(`${g}/${acc.external_id}/insights?metric=page_daily_follows_unique&period=day&since=${since}&until=${until}&access_token=${t}`)));
      out.tests.push(await test('Top posts (pages_read_user_content)', () => getJson(`${g}/${acc.external_id}/posts?fields=id&limit=1&access_token=${t}`)));
    } else {
      out.tests.push(await test('Read account', () => getJson(`${g}/${acc.external_id}?fields=followers_count&access_token=${t}`)));
      out.tests.push(await test('Account insights: reach', () => getJson(`${g}/${acc.external_id}/insights?metric=reach&period=day&since=${since}&until=${until}&access_token=${t}`)));
      out.tests.push(await test('Account insights: views', () => getJson(`${g}/${acc.external_id}/insights?metric=views&metric_type=total_value&period=day&since=${since}&until=${until}&access_token=${t}`)));
    }
  }
  if (out.scopes) out.missing = NEED[acc.platform].filter((n) => !out.scopes.some((s) => s === n || s.endsWith(n)));
  return json(out);
}
