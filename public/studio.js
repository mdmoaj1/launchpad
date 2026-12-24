// YouTube Studio-style analytics for one channel: Overview, Content, Audience, Reach.
import { barList, fmtCompact, fmtFull, lineChart } from './charts.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const YT = 'var(--c-youtube)';

const dur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const hours = (h) => (h == null ? '–' : h < 10 ? h.toFixed(1) : fmtCompact(Math.round(h)));
const pct = (v, d = 1) => (v == null ? '–' : `${(+v).toFixed(d)}%`);
const signed = (n) => (n == null ? '–' : `${n > 0 ? '+' : ''}${fmtCompact(n)}`);
const date = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
let dn = null; try { dn = new Intl.DisplayNames(['en'], { type: 'region' }); } catch {}
const country = (c) => { try { return dn?.of(c) || c; } catch { return c; } };
const US = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'Washington, D.C.', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico' };

function delta(cur, prev) {
  if (cur == null || prev == null || !prev) return '<span class="delta flat">No comparison</span>';
  const ch = (cur - prev) / Math.abs(prev);
  const cls = ch > 0.005 ? 'up' : ch < -0.005 ? 'down' : 'flat';
  return `<span class="delta ${cls}">${cls === 'up' ? '↑' : cls === 'down' ? '↓' : ''} ${Math.abs(ch * 100).toFixed(Math.abs(ch) < 0.1 ? 1 : 0)}% vs previous</span>`;
}
const errBox = (errors) => (errors?.length ? `<div class="notice warn">${errors.map(esc).join('<br>')}</div>` : '');
const panel = (title, body, extra = '') => `<section class="panel"><div class="panel-head"><h2>${title}</h2>${extra}</div>${body}</section>`;

/** Simple sortable data table. cols: [{ key, label, num, fmt, html }] */
function table(cols, rows, { sortKey, desc = true, id } = {}) {
  return `<div class="dtable-wrap"><table class="dtable" ${id ? `id="${id}"` : ''}>
    <thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''} ${c.key === sortKey ? 'sorted' : ''}" ${c.sort === false ? '' : `data-sort="${c.key}"`}>${c.label}${c.key === sortKey ? (desc ? ' ↓' : ' ↑') : ''}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr ${r._attrs || ''}>${cols.map((c) => `<td class="${c.num ? 'num' : ''}" data-l="${esc(c.label)}">${c.html ? c.html(r) : esc(c.fmt ? c.fmt(r[c.key], r) : r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

export function mountStudio(root, { api, toast }) {
  const st = { acc: null, tab: 'overview', days: 28, metric: 'views', content: { q: '', type: 'all', sort: 'views', desc: true, page: 0 } };
  const cache = {};

  root.innerHTML = `
    <div class="studio-head" id="stHead"></div>
    <div class="studio-bar">
      <nav class="stabs" id="stTabs" role="tablist">
        <button data-t="overview" class="active">Overview</button><button data-t="content">Content</button><button data-t="audience">Audience</button><button data-t="reach">Reach</button>
      </nav>
      <div class="studio-tools">
        <select id="stDays" aria-label="Period"><option value="7">Last 7 days</option><option value="28" selected>Last 28 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option></select>
        <button class="btn ghost sm" id="stRefresh">Refresh now</button>
      </div>
    </div>
    <p class="small muted" id="stMeta"></p>
    <div id="stBody"></div>
    <div class="drawer hidden" id="vDrawer" role="dialog" aria-modal="true" aria-label="Video analytics"><div class="drawer-card" id="vCard"></div></div>`;

  $('#stTabs', root).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; st.tab = b.dataset.t; root.querySelectorAll('#stTabs button').forEach((x) => x.classList.toggle('active', x === b)); load(); });
  $('#stDays', root).addEventListener('change', (e) => { st.days = +e.target.value; load(); });
  $('#stRefresh', root).addEventListener('click', () => load(true));
  $('#vDrawer', root).addEventListener('click', (e) => { if (e.target.id === 'vDrawer' || e.target.closest('[data-close]')) closeVideo(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#vDrawer', root).classList.contains('hidden')) closeVideo(); });

  async function get(section, fresh = false) {
    const key = `${st.acc.id}:${section}:${st.days}`;
    if (!fresh && cache[key]) return cache[key];
    const d = await api(`/api/yt/${encodeURIComponent(st.acc.id)}/${section}?days=${st.days}${fresh ? '&fresh=1' : ''}`);
    cache[key] = d;
    return d;
  }

  async function load(fresh = false) {
    const body = $('#stBody', root);
    body.innerHTML = '<div class="skeleton kpi-sk"></div><div class="skeleton chart-sk"></div>';
    $('#stRefresh', root).disabled = true;
    try {
      const d = await get(st.tab, fresh);
      const mins = Math.round((Date.now() - d.generatedAt) / 60000);
      $('#stMeta', root).textContent = `${date(d.range?.start)} to ${date(d.range?.end)}. Updated ${mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`}, refreshes every 6 hours. YouTube's numbers run 1 to 3 days behind.${d.refreshError ? ` Couldn't refresh: ${d.refreshError}` : ''}`;
      ({ overview, content, audience, reach })[st.tab](d, body);
    } catch (e) {
      body.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`;
    } finally { $('#stRefresh', root).disabled = false; }
  }

  // ---------------- Overview ----------------
  function overview(d, body) {
    const ch = d.channel;
    if (ch) $('#stHead', root).innerHTML = `
      <span class="avatar lg" style="${ch.thumb ? `background-image:url('${esc(ch.thumb)}')` : ''}"><span class="pbadge youtube">YT</span></span>
      <div><h1>${esc(ch.title || st.acc.name)}</h1><p class="muted small">${ch.subscribers != null ? `${fmtFull(ch.subscribers)} subscribers` : 'Subscriber count hidden'}, ${fmtCompact(ch.views)} lifetime views, ${fmtFull(ch.videos)} videos</p></div>`;
    const t = d.totals || {}, p = d.prev || {};
    const tiles = [
      ['views', 'Views', fmtCompact(t.views), delta(t.views, p.views)],
      ['watchHours', 'Watch time (hours)', hours(t.watchHours), delta(t.watchHours, p.watchHours)],
      ['subscribers', 'Subscribers', signed(t.subscribers), delta(t.subscribers, p.subscribers)],
      ['engagements', 'Likes, comments, shares', fmtCompact((t.likes || 0) + (t.comments || 0) + (t.shares || 0)), delta((t.likes || 0) + (t.comments || 0) + (t.shares || 0), (p.likes || 0) + (p.comments || 0) + (p.shares || 0))],
    ];
    body.innerHTML = `${errBox(d.errors)}
      <section class="panel studio-main">
        <div class="mtabs">${tiles.map(([k, l, v, dl]) => `<button class="mtab ${st.metric === k ? 'active' : ''}" data-m="${k}"><span class="mt-l">${l}</span><span class="mt-v">${v}</span>${dl}</button>`).join('')}</div>
        <div id="ovChart"></div>
      </section>
      <div class="stat-strip">
        <div><span>Average view duration</span><b>${dur(t.avgViewDuration)}</b>${delta(t.avgViewDuration, p.avgViewDuration)}</div>
        <div><span>Average percentage viewed</span><b>${pct(t.avgViewPct)}</b>${delta(t.avgViewPct, p.avgViewPct)}</div>
        <div><span>Subscribers gained</span><b>+${fmtFull(t.subscribersGained)}</b><small class="muted">${fmtFull(t.subscribersLost)} lost</small></div>
        <div><span>Likes</span><b>${fmtCompact(t.likes)}</b><small class="muted">${fmtCompact(t.comments)} comments, ${fmtCompact(t.shares)} shares</small></div>
      </div>
      <div class="ins-grid">
        ${panel('Shorts vs videos', '<div id="ovType"></div>', '<span class="small muted">Views</span>')}
        ${panel('Top content', `<ol class="top">${(d.top || []).slice(0, 8).map((v, i) => `
          <li data-video="${esc(v.id)}" class="clickable"><span class="rank">${i + 1}</span>
            <span class="tthumb ${v.format === 'Short' ? 'v' : ''}">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ''}</span>
            <span class="tmain"><span class="ttitle">${esc(v.title)}</span><span class="tmeta">${v.format || ''}${v.published ? `, ${date(v.published)}` : ''}</span></span>
            <span class="tnums"><span><b>${fmtCompact(v.views)}</b><small>views</small></span><span><b>${pct(v.avgViewPct, 0)}</b><small>viewed</small></span></span>
          </li>`).join('') || '<div class="chart-empty">No views in this period.</div>'}</ol>`, '<span class="small muted">By views</span>')}
      </div>`;
    const draw = () => {
      const metric = st.metric;
      lineChart($('#ovChart', body), {
        dates: d.daily.map((x) => x.date),
        series: [{ name: { views: 'Views', watchHours: 'Watch hours', subscribers: 'Net subscribers', engagements: 'Engagements' }[metric], color: YT, values: d.daily.map((x) => x[metric]) }],
        format: metric === 'watchHours' ? (v) => `${v.toFixed(1)} h` : metric === 'subscribers' ? (v) => `${v > 0 ? '+' : ''}${fmtFull(v)}` : fmtFull,
        height: 280, caption: `${metric} per day`, empty: 'No data for this period.',
      });
    };
    draw();
    body.querySelectorAll('.mtab').forEach((b) => b.addEventListener('click', () => { st.metric = b.dataset.m; body.querySelectorAll('.mtab').forEach((x) => x.classList.toggle('active', x === b)); draw(); }));
    barList($('#ovType', body), (d.byType || []).map((x) => ({ label: x.type, value: x.views })), { color: YT, empty: 'No views in this period.' });
    bindVideoClicks(body);
  }

  // ---------------- Content ----------------
  function content(d, body) {
    const c = st.content;
    const all = d.videos || [];
    const filtered = all
      .filter((v) => c.type === 'all' || (c.type === 'shorts' ? v.format === 'Short' : v.format === 'Video'))
      .filter((v) => !c.q || (v.title || '').toLowerCase().includes(c.q.toLowerCase()));
    const val = (v, k) => (k === 'published' ? new Date(v.published || 0).getTime() : k === 'lifetimeViews' ? v.lifetime?.views : v.period?.[k]) ?? -1;
    filtered.sort((a, b) => (c.desc ? val(b, c.sort) - val(a, c.sort) : val(a, c.sort) - val(b, c.sort)));
    const per = 25, pages = Math.max(1, Math.ceil(filtered.length / per));
    c.page = Math.min(c.page, pages - 1);
    const rows = filtered.slice(c.page * per, c.page * per + per).map((v) => ({ ...v, _attrs: `data-video="${esc(v.id)}" class="clickable"` }));
    const cols = [
      { key: 'title', label: 'Video', sort: false, html: (v) => `<span class="vcell"><span class="tthumb ${v.format === 'Short' ? 'v' : ''}">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ''}</span><span><b>${esc(v.title)}</b><small>${v.format}, ${date(v.published)}${v.privacy && v.privacy !== 'public' ? `, ${v.privacy}` : ''}</small></span></span>` },
      { key: 'views', label: 'Views', num: true, html: (v) => fmtFull(v.period.views) },
      { key: 'watchHours', label: 'Watch time (h)', num: true, html: (v) => hours(v.period.watchHours) },
      { key: 'avgViewDuration', label: 'Avg view duration', num: true, html: (v) => (v.period.views ? dur(v.period.avgViewDuration) : '–') },
      { key: 'avgViewPct', label: 'Avg % viewed', num: true, html: (v) => (v.period.views ? pct(v.period.avgViewPct) : '–') },
      { key: 'subscribers', label: 'Subscribers', num: true, html: (v) => signed(v.period.subscribers) },
      { key: 'likes', label: 'Likes', num: true, html: (v) => fmtFull(v.period.likes) },
      { key: 'lifetimeViews', label: 'Lifetime views', num: true, html: (v) => fmtFull(v.lifetime?.views) },
      { key: 'published', label: 'Published', num: true, html: (v) => date(v.published) },
    ];
    body.innerHTML = `${errBox(d.errors)}
      <div class="content-tools">
        <div class="seg" id="ctType"><button data-ty="all" class="${c.type === 'all' ? 'active' : ''}">All</button><button data-ty="shorts" class="${c.type === 'shorts' ? 'active' : ''}">Shorts</button><button data-ty="videos" class="${c.type === 'videos' ? 'active' : ''}">Videos</button></div>
        <input type="search" id="ctSearch" placeholder="Search titles" value="${esc(c.q)}">
        <span class="small muted">${filtered.length} of ${d.totalUploads} uploads. Numbers are for the selected period; tap a video for its full analytics.</span>
      </div>
      <section class="panel flush">${table(cols, rows, { sortKey: c.sort, desc: c.desc, id: 'ctTable' })}</section>
      ${pages > 1 ? `<div class="pager"><button class="btn sm" data-pg="-1" ${c.page === 0 ? 'disabled' : ''}>Previous</button><span class="small muted">Page ${c.page + 1} of ${pages}</span><button class="btn sm" data-pg="1" ${c.page >= pages - 1 ? 'disabled' : ''}>Next</button></div>` : ''}`;
    $('#ctType', body).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { c.type = b.dataset.ty; c.page = 0; content(d, body); } });
    $('#ctSearch', body).addEventListener('input', (e) => { c.q = e.target.value; c.page = 0; const pos = e.target.selectionStart; content(d, body); const i = $('#ctSearch', body); i.focus(); i.setSelectionRange(pos, pos); });
    body.querySelectorAll('[data-sort]').forEach((th) => th.addEventListener('click', () => { const k = th.dataset.sort; if (c.sort === k) c.desc = !c.desc; else { c.sort = k; c.desc = true; } content(d, body); }));
    body.querySelectorAll('[data-pg]').forEach((b) => b.addEventListener('click', () => { c.page += +b.dataset.pg; content(d, body); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
    bindVideoClicks(body);
  }

  // ---------------- Audience ----------------
  function audience(d, body) {
    const g = d.genders || {};
    const sub = d.subscribed || [];
    const subTotal = sub.reduce((s, x) => s + x.views, 0) || 1;
    body.innerHTML = `${errBox(d.errors)}
      <div class="ins-grid">
        ${panel('Age and gender', `<div class="gender-row"><span><i style="background:var(--s1)"></i>Female <b>${pct(g.female)}</b></span><span><i style="background:var(--s2)"></i>Male <b>${pct(g.male)}</b></span><span><i style="background:var(--s3)"></i>User-specified <b>${pct(g.other)}</b></span></div><div id="auAge"></div>`, '<span class="small muted">Share of views</span>')}
        ${panel('Subscribed vs not subscribed', `<div class="split">${sub.map((x, i) => `<div><span class="small muted">${x.name}</span><b>${pct((x.views / subTotal) * 100)}</b><small class="muted">${fmtCompact(x.views)} views, ${hours(x.watchHours)} h, avg ${dur(x.avgViewDuration)}</small><span class="split-bar"><span style="width:${(x.views / subTotal) * 100}%;background:${SERIES[i]}"></span></span></div>`).join('') || '<div class="chart-empty">No data.</div>'}</div>`)}
      </div>
      ${panel('Countries', table([
        { key: 'code', label: 'Country', sort: false, html: (r) => esc(country(r.code)) },
        { key: 'views', label: 'Views', num: true, html: (r) => fmtFull(r.views) },
        { key: 'share', label: 'Share', num: true, html: (r) => pct(r.share * 100) },
        { key: 'watchHours', label: 'Watch time (h)', num: true, html: (r) => hours(r.watchHours) },
        { key: 'avgViewDuration', label: 'Avg view duration', num: true, html: (r) => dur(r.avgViewDuration) },
        { key: 'subscribers', label: 'Subscribers', num: true, html: (r) => signed(r.subscribers) },
      ], (d.countries || []).slice(0, 50)), `<span class="small muted">${(d.countries || []).length} countries</span>`)}
      <div class="ins-grid">
        ${panel('United States by state', '<div id="auUS"></div>', '<span class="small muted">Views</span>')}
        ${panel('Devices', '<div id="auDev"></div><h3 class="sub-h">Operating systems</h3><div id="auOS"></div>', '<span class="small muted">Views</span>')}
      </div>
      ${panel('Where people watch', '<div id="auPlay"></div>', '<span class="small muted">Views</span>')}`;
    barList($('#auAge', body), (d.ages || []).map((a) => ({ label: a.age, value: +(a.female + a.male + a.other).toFixed(1) })), { color: YT, format: (v) => `${v}%`, empty: 'YouTube shows age and gender once enough people have watched.' });
    barList($('#auUS', body), (d.usStates || []).slice(0, 15).map((s) => ({ label: US[s.code] || s.code, value: s.views })), { color: YT, empty: 'No US views in this period.' });
    barList($('#auDev', body), (d.devices || []).map((x) => ({ label: x.name, value: x.views })), { color: YT });
    barList($('#auOS', body), (d.os || []).map((x) => ({ label: x.name, value: x.views })), { color: YT });
    barList($('#auPlay', body), (d.playback || []).map((x) => ({ label: x.name, value: x.views })), { color: YT });
  }

  // ---------------- Reach ----------------
  function reach(d, body) {
    const topSources = (d.sources || []).slice(0, 4).map((s) => s.name);
    const days = [...new Set(Object.values(d.sourcesDaily || {}).flatMap((m) => Object.keys(m)))].sort();
    body.innerHTML = `${errBox(d.errors)}
      ${panel('Traffic sources over time', '<div id="rcChart"></div>', '<span class="small muted">Top 4 sources, views per day</span>')}
      ${panel('Traffic sources', table([
        { key: 'name', label: 'Source', sort: false },
        { key: 'views', label: 'Views', num: true, html: (r) => fmtFull(r.views) },
        { key: 'share', label: 'Share', num: true, html: (r) => pct(r.share * 100) },
        { key: 'watchHours', label: 'Watch time (h)', num: true, html: (r) => hours(r.watchHours) },
        { key: 'avgViewDuration', label: 'Avg view duration', num: true, html: (r) => dur(r.avgViewDuration) },
      ], d.sources || []))}
      <div class="ins-grid">
        ${panel('YouTube search terms', (d.search || []).length ? table([
          { key: 'term', label: 'Search term', sort: false },
          { key: 'views', label: 'Views', num: true, html: (r) => fmtFull(r.views) },
          { key: 'watchHours', label: 'Watch (h)', num: true, html: (r) => hours(r.watchHours) },
        ], d.search) : '<div class="chart-empty">No search views in this period.</div>')}
        ${panel('Videos that brought subscribers', `<ol class="top">${(d.subsByVideo || []).map((v, i) => `<li data-video="${esc(v.id)}" class="clickable"><span class="rank">${i + 1}</span><span class="tthumb">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ''}</span><span class="tmain"><span class="ttitle">${esc(v.title)}</span><span class="tmeta">${fmtFull(v.lost)} lost</span></span><span class="tnums"><span><b>+${fmtFull(v.gained)}</b><small>gained</small></span></span></li>`).join('') || '<div class="chart-empty">No new subscribers in this period.</div>'}</ol>`)}
      </div>
      <div class="ins-grid">
        ${panel('Suggested next to these videos', `<ol class="top">${(d.suggested || []).map((v, i) => `<li><span class="rank">${i + 1}</span><span class="tthumb">${v.thumb ? `<img src="${esc(v.thumb)}" alt="" loading="lazy">` : ''}</span><span class="tmain"><a class="ttitle" href="https://youtu.be/${esc(v.id)}" target="_blank" rel="noopener">${esc(v.title)}</a></span><span class="tnums"><span><b>${fmtCompact(v.views)}</b><small>views</small></span></span></li>`).join('') || '<div class="chart-empty">No suggested-video views in this period.</div>'}</ol>`)}
        ${panel('External sites and sharing', `<div id="rcExt"></div><h3 class="sub-h">Shared to</h3><div id="rcShare"></div>`)}
      </div>`;
    lineChart($('#rcChart', body), {
      dates: days,
      series: topSources.map((n, i) => ({ name: n, short: n.split(' ')[0], color: SERIES[i], values: days.map((dt) => d.sourcesDaily[n]?.[dt] ?? 0) })),
      format: fmtFull, height: 260, caption: 'Views per day by traffic source', empty: 'No traffic data for this period.',
    });
    barList($('#rcExt', body), (d.external || []).map((x) => ({ label: x.site, value: x.views })), { color: YT, empty: 'No views from other sites.' });
    barList($('#rcShare', body), (d.sharing || []).map((x) => ({ label: x.name, value: x.shares })), { color: YT, empty: 'No shares in this period.' });
    bindVideoClicks(body);
  }

  // ---------------- Video drawer ----------------
  function bindVideoClicks(scopeEl) {
    scopeEl.querySelectorAll('[data-video]').forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('a')) return; openVideo(el.dataset.video); }));
  }
  async function openVideo(id) {
    const dr = $('#vDrawer', root), card = $('#vCard', root);
    dr.classList.remove('hidden');
    document.body.classList.add('noscroll');
    card.innerHTML = '<div class="skeleton chart-sk"></div>';
    try {
      const d = await api(`/api/yt/${encodeURIComponent(st.acc.id)}/video/${encodeURIComponent(id)}`);
      const v = d.video, t = d.totals;
      const avgRel = d.retention.length ? d.retention.reduce((s, r) => s + r.relative, 0) / d.retention.length : null;
      const relText = avgRel == null ? '' : avgRel >= 0.6 ? 'Above average retention compared with similar YouTube videos.' : avgRel <= 0.4 ? 'Below average retention compared with similar YouTube videos.' : 'About average retention compared with similar YouTube videos.';
      card.innerHTML = `
        <div class="dr-head">
          <span class="tthumb lg ${v.format === 'Short' ? 'v' : ''}">${v.thumb ? `<img src="${esc(v.thumb)}" alt="">` : ''}</span>
          <div class="dr-title"><h2>${esc(v.title)}</h2><p class="small muted">${v.format}, published ${date(v.published)}, ${dur(v.durationSec)} long. Analytics since ${date(d.since)}.</p><a class="small" href="${esc(v.url)}" target="_blank" rel="noopener">Open on YouTube</a></div>
          <button class="btn ghost sm" data-close>Close</button>
        </div>
        ${errBox(d.errors)}
        <div class="stat-strip">
          <div><span>Views</span><b>${fmtFull(t.views)}</b></div>
          <div><span>Watch time</span><b>${hours(t.watchHours)} h</b></div>
          <div><span>Avg view duration</span><b>${dur(t.avgViewDuration)}</b></div>
          <div><span>Avg % viewed</span><b>${pct(t.avgViewPct)}</b></div>
          <div><span>Subscribers</span><b>${signed(t.subscribers)}</b></div>
          <div><span>Likes</span><b>${fmtFull(t.likes)}</b><small class="muted">${fmtFull(t.comments)} comments, ${fmtFull(t.shares)} shares</small></div>
        </div>
        <section class="panel"><div class="panel-head"><div><h2>Audience retention</h2><p class="small muted">${esc(relText)} Over 100% means people rewatched that part.</p></div></div><div id="vRet"></div></section>
        <section class="panel"><div class="panel-head"><h2>Views per day</h2></div><div id="vDaily"></div></section>
        <div class="ins-grid">
          <section class="panel"><div class="panel-head"><h2>Traffic sources</h2></div><div id="vSrc"></div></section>
          <section class="panel"><div class="panel-head"><h2>Top countries</h2></div><div id="vCty"></div></section>
        </div>`;
      const len = v.durationSec || 0;
      lineChart($('#vRet', card), {
        dates: d.retention.map((r) => r.at),
        xFormat: (x) => (len ? dur(x * len) : `${Math.round(x * 100)}%`), xLabel: 'Moment', keepOrder: true,
        series: [{ name: 'Still watching', color: YT, values: d.retention.map((r) => +(r.watching * 100).toFixed(1)) }],
        format: (x) => `${x.toFixed(1)}%`, tickFormat: (x) => `${x}%`, yMax: Math.max(100, ...d.retention.map((r) => r.watching * 100)), height: 240,
        caption: 'Audience retention', empty: 'YouTube shows retention once a video has enough views.',
      });
      lineChart($('#vDaily', card), { dates: d.daily.map((x) => x.date), series: [{ name: 'Views', color: YT, values: d.daily.map((x) => x.views) }], format: fmtFull, height: 220, caption: 'Views per day' });
      barList($('#vSrc', card), d.sources.map((x) => ({ label: x.name, value: x.views })), { color: YT });
      barList($('#vCty', card), d.countries.map((x) => ({ label: country(x.code), value: x.views })), { color: YT });
    } catch (e) {
      card.innerHTML = `<div class="dr-head"><h2>Video analytics</h2><button class="btn ghost sm" data-close>Close</button></div><div class="notice warn">${esc(e.message)}</div>`;
    }
  }
  function closeVideo() { $('#vDrawer', root).classList.add('hidden'); document.body.classList.remove('noscroll'); }

  return {
    show(acc) {
      if (st.acc?.id !== acc.id) { st.acc = acc; st.content.page = 0; }
      $('#stHead', root).innerHTML = `<span class="avatar lg" style="${acc.avatar ? `background-image:url('${esc(acc.avatar)}')` : ''}"><span class="pbadge youtube">YT</span></span><div><h1>${esc(acc.name)}</h1><p class="muted small">YouTube channel analytics</p></div>`;
      load();
    },
  };
}
