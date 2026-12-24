// Insights page: Road to 1M, KPIs, trends, top content, audience, AI advice.
import { barList, fmtCompact, fmtFull, lineChart, sparkline } from './charts.js';
import { getScope, scopeAccount, scopeAccountIds, scopeLabel, setScopeData } from './scope.js';
import { mountStudio } from './studio.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const COLOR = { youtube: 'var(--c-youtube)', facebook: 'var(--c-facebook)', instagram: 'var(--c-instagram)' };
const NAME = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };
const SHORT = { youtube: 'YT', facebook: 'FB', instagram: 'IG' };
const METRICS = {
  views: { label: 'Views', help: 'YouTube views, Facebook media views and Instagram reach per day' },
  newFollowers: { label: 'New followers', help: 'Net subscribers on YouTube; new follows on Facebook and Instagram' },
  engagements: { label: 'Engagements', help: 'Likes, comments and shares (Instagram engagement shows as a period total)' },
  watchMinutes: { label: 'Watch time', help: 'YouTube minutes watched per day' },
};

const st = { days: 28, platform: 'all', metric: 'views', data: null, loading: false, poll: null };

function delta(cur, prev) {
  if (cur == null || prev == null || prev === 0) return '';
  const ch = (cur - prev) / Math.abs(prev);
  const cls = ch > 0.005 ? 'up' : ch < -0.005 ? 'down' : 'flat';
  const arrow = cls === 'up' ? '↑' : cls === 'down' ? '↓' : '';
  return `<span class="delta ${cls}" title="Previous ${st.days} days: ${fmtFull(prev)}">${arrow} ${Math.abs(ch * 100).toFixed(ch !== 0 && Math.abs(ch) < 0.1 ? 1 : 0)}%</span>`;
}
const fmtMonth = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
const fmtHours = (m) => (m == null ? '–' : fmtCompact(Math.round(m / 60)));

function combined(series, metric, dates) {
  return dates.map((d) => {
    let sum = null;
    for (const p of Object.keys(series)) { const v = series[p][d]?.[metric]; if (v != null) sum = (sum || 0) + v; }
    return sum;
  });
}

// ---------------- Road to 1M ----------------
function roadHtml(o) {
  const r = o.road;
  if (!r) return '';
  const pos = (n) => Math.max(0, Math.min(100, (Math.log10(Math.max(n, 1)) / 6) * 100)); // log scale 1 → 1M
  const ticks = [100, 1000, 10000, 100000, 1000000];
  const per = o.accounts.filter((a) => a.followers != null);
  const pace = r.perDay;
  return `
  <section class="road" aria-label="Road to one million followers">
    <div class="road-main">
      <div class="road-count">
        <span class="road-num">${fmtFull(r.total)}</span>
        <span class="road-of">of 1,000,000 followers</span>
      </div>
      <div class="rail" role="img" aria-label="${fmtFull(r.total)} followers, ${(r.progress * 100).toFixed(2)}% of one million, on a logarithmic scale">
        <div class="rail-track"><div class="rail-fill" style="width:${pos(r.total)}%"></div><div class="rail-now" style="left:${pos(r.total)}%"></div></div>
        <div class="rail-ticks">${ticks.map((t) => `<span class="${r.total >= t ? 'done' : ''}" style="left:${pos(t)}%">${t >= 1e6 ? '1M' : fmtCompact(t)}</span>`).join('')}</div>
      </div>
      <div class="road-split">${per.map((a) => `<span><i style="background:${COLOR[a.platform]}"></i>${esc(a.name)} <b>${fmtCompact(a.followers)}</b></span>`).join('')}</div>
    </div>
    <div class="road-side">
      <div class="road-stat">
        <span class="lbl">Current pace</span>
        <span class="val">${pace == null ? '–' : `${pace >= 0 ? '+' : ''}${fmtFull(pace)}`}<small> a day</small></span>
      </div>
      <div class="road-stat">
        <span class="lbl">1M at this pace</span>
        <span class="val">${r.left === 0 ? 'Reached' : r.eta ? fmtMonth(r.eta) : 'Not on track yet'}</span>
      </div>
      <div class="road-need">
        <span class="lbl">Needed a day to hit 1M in</span>
        <div>${r.targets.map((t) => `<span class="${pace != null && pace >= t.perDay ? 'ok' : ''}"><b>${fmtCompact(t.perDay)}</b> ${t.months} mo</span>`).join('')}</div>
      </div>
    </div>
  </section>`;
}

// ---------------- KPIs ----------------
function kpisHtml(o) {
  const k = o.kpis;
  const tiles = [
    ['views', 'Views', k.views.value, k.views.prev, fmtCompact(k.views.value)],
    ['newFollowers', 'New followers', k.newFollowers.value, k.newFollowers.prev, k.newFollowers.value == null ? '–' : `${k.newFollowers.value >= 0 ? '+' : ''}${fmtCompact(k.newFollowers.value)}`],
    ['engagements', 'Engagements', k.engagements.value, k.engagements.prev, fmtCompact(k.engagements.value)],
    ['watchMinutes', 'Watch hours', k.watchMinutes.value, k.watchMinutes.prev, fmtHours(k.watchMinutes.value)],
  ];
  return `<div class="kpis">${tiles.map(([key, label, cur, prev, shown]) => `
    <button class="kpi ${st.metric === key ? 'active' : ''}" data-metric="${key}" aria-pressed="${st.metric === key}">
      <span class="kpi-lbl">${label}</span>
      <span class="kpi-row"><span class="kpi-val">${shown}</span>${delta(cur, prev)}</span>
      ${sparkline(combined(o.series, key, o.dates))}
    </button>`).join('')}</div>`;
}

// ---------------- Top content ----------------
function topHtml(o) {
  if (!o.top.length) return '<div class="chart-empty">No published content in this period yet.</div>';
  return `<ol class="top">${o.top.slice(0, 10).map((t, i) => `
    <li>
      <span class="rank">${i + 1}</span>
      <a class="tthumb ${t.format === 'Short' || t.format === 'Reel' ? 'v' : ''}" href="${esc(t.url)}" target="_blank" rel="noopener">${t.thumb ? `<img src="${esc(t.thumb)}" alt="" loading="lazy">` : ''}</a>
      <span class="tmain">
        <a class="ttitle" href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.title)}</a>
        <span class="tmeta"><span class="pdot" style="background:${COLOR[t.platform]}"></span>${NAME[t.platform]} ${esc(t.format)}${t.published ? `, ${new Date(t.published).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}</span>
      </span>
      <span class="tnums">
        <span><b>${t.views == null ? '–' : fmtCompact(t.views)}</b><small>views</small></span>
        <span><b>${t.engagementRate == null ? fmtCompact(t.engagements) : (t.engagementRate * 100).toFixed(1) + '%'}</b><small>${t.engagementRate == null ? 'engagements' : 'engaged'}</small></span>
        ${t.avgViewPct != null ? `<span><b>${Math.round(t.avgViewPct)}%</b><small>watched</small></span>` : ''}
      </span>
    </li>`).join('')}</ol>`;
}

// ---------------- Findings ----------------
const KIND_LABEL = { up: 'Growing', down: 'Dropping', tip: 'Opportunity', info: 'Note', goal: 'Goal', warn: 'Needs setup' };
function findingsHtml(o) {
  if (!o.insights.length) return '<p class="muted small">Findings appear once there is enough data in this period.</p>';
  return `<ul class="findings">${o.insights.map((i) => `<li class="${i.kind}"><span class="fk">${KIND_LABEL[i.kind] || 'Note'}</span><span>${esc(i.text)}</span></li>`).join('')}</ul>`;
}

// ---------------- Page ----------------
export function mountInsights({ api, toast, setTab }) {
  const page = $('#tab-insights');
  page.innerHTML = '<div id="ovWrap"></div><div id="studioWrap" class="hidden"></div>';
  const root = $('#ovWrap', page);
  let studio = null;
  root.innerHTML = `
    <div class="ins-head">
      <div>
        <h1 id="insTitle">Insights</h1>
        <p class="small muted" id="insUpdated">Loading your numbers…</p>
      </div>
      <div class="ins-controls">
        <div class="seg" id="insPlatform" role="group" aria-label="Platform">
          <button data-p="all" class="active">All</button><button data-p="youtube">YouTube</button><button data-p="facebook">Facebook</button><button data-p="instagram">Instagram</button>
        </div>
        <div class="seg" id="insRange" role="group" aria-label="Period">
          <button data-d="7">7 days</button><button data-d="28" class="active">28 days</button><button data-d="90">90 days</button>
        </div>
        <button class="btn ghost sm" id="insRefresh" title="Fetch the latest numbers from the platforms now">Refresh now</button>
      </div>
    </div>
    <div id="insBody" aria-live="polite"><div class="skeleton road-sk"></div><div class="skeleton kpi-sk"></div><div class="skeleton chart-sk"></div></div>`;

  $('#insPlatform', root).addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    st.platform = b.dataset.p;
    root.querySelectorAll('#insPlatform button').forEach((x) => x.classList.toggle('active', x === b));
    load();
  });
  $('#insRange', root).addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    st.days = +b.dataset.d;
    root.querySelectorAll('#insRange button').forEach((x) => x.classList.toggle('active', x === b));
    load();
  });
  $('#insRefresh', root).addEventListener('click', () => load(true));

  async function load(fresh = false) {
    // A single YouTube channel gets the full Studio view
    const acc = scopeAccount();
    const isYT = acc?.platform === 'youtube';
    $('#studioWrap', page).classList.toggle('hidden', !isYT);
    root.classList.toggle('hidden', isYT);
    if (isYT) {
      studio ||= mountStudio($('#studioWrap', page), { api, toast });
      studio.show(acc);
      return;
    }
    const sc = getScope();
    $('#insTitle', root).textContent = sc.type === 'all' ? 'Insights' : scopeLabel();
    $('#insPlatform', root).classList.toggle('hidden', sc.type === 'account');
    if (sc.type === 'account') st.platform = 'all';
    if (st.loading) return;
    st.loading = true;
    $('#insRefresh', root).disabled = true;
    if (fresh || !st.data) $('#insUpdated', root).textContent = fresh ? 'Refreshing from the platforms…' : 'Loading your numbers…';
    try {
      const ids = scopeAccountIds();
      if (ids && !ids.length) {
        $('#insBody', root).innerHTML = '<div class="panel onboarding"><h2>This brand has no accounts yet</h2><p class="muted">Add accounts to it in Accounts, under Brands.</p><div class="ob-actions"><button class="btn primary" data-goto="accounts">Manage brands</button></div></div>';
        $('#insUpdated', root).textContent = '';
        return;
      }
      st.data = await api(`/api/insights?days=${st.days}&platform=${st.platform}${ids ? `&accounts=${encodeURIComponent(ids.join(','))}` : ''}${fresh ? '&fresh=1' : ''}`);
      setScopeData(null, null, Object.fromEntries(st.data.accounts.map((a) => [a.id, a.followers])));
      render();
      clearTimeout(st.poll);
      // Accounts still loading in the background: look again in a minute (stored data only, no live fetch)
      if (st.data.pending?.length) st.poll = setTimeout(() => { if (!root.classList.contains('hidden')) load(); }, 60_000);
    } catch (e) {
      if (e.message !== 'Please log in') { $('#insBody', root).innerHTML = `<div class="panel"><p class="error-text">${esc(e.message)}</p></div>`; }
    } finally {
      st.loading = false;
      $('#insRefresh', root).disabled = false;
    }
  }

  function render() {
    const o = st.data;
    const body = $('#insBody', root);
    const mins = Math.round((Date.now() - o.generatedAt) / 60000);
    const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
    const span = o.dates[0] ? `${new Date(o.dates[0]).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} to ${new Date(o.dates.at(-1)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. ` : '';
    const waiting = o.pending?.length || 0;
    const ytThrough = o.accounts.map((a) => a.dataThrough).filter(Boolean).sort()[0];
    const lagNote = ytThrough ? ` YouTube numbers are final through ${new Date(ytThrough + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}.` : '';
    $('#insUpdated', root).textContent = `${span}Updated ${ago}. Refreshes automatically every ${o.refreshEveryHours || 6} hours.${lagNote}${waiting ? ` ${waiting} account${waiting > 1 ? 's are' : ' is'} still loading in the background; this page updates by itself.` : ''}`;

    if (!o.accounts.length) {
      body.innerHTML = `<div class="panel onboarding"><h2>No accounts in Insights</h2><p class="muted">Connect your YouTube, Facebook and Instagram accounts, or turn on Analytics for them in Settings.</p><div class="ob-actions"><button class="btn primary" data-goto="accounts">Connect accounts</button><button class="btn" data-goto="settings">Open Settings</button></div></div>`;
      return;
    }
    const hasYT = o.accounts.some((a) => a.platform === 'youtube');
    body.innerHTML = `
      ${st.platform === 'all' && getScope().type !== 'account' ? roadHtml(o) : ''}
      ${kpisHtml(o)}
      <section class="panel chart-panel">
        <div class="panel-head">
          <div><h2>${METRICS[st.metric].label} per day</h2><p class="small muted">${METRICS[st.metric].help}</p></div>
        </div>
        <div id="mainChart"></div>
      </section>
      <div class="ins-grid">
        <section class="panel"><div class="panel-head"><h2>Top content</h2><span class="small muted">${st.days} days</span></div>${topHtml(o)}</section>
        <section class="panel">
          <div class="panel-head"><h2>What the numbers say</h2><button class="btn sm" id="adviceBtn">Get AI growth plan</button></div>
          <div id="advice" class="advice hidden"></div>
          ${findingsHtml(o)}
        </section>
      </div>
      ${hasYT && (st.platform === 'all' || st.platform === 'youtube') ? `
      <div class="ins-grid">
        <section class="panel"><div class="panel-head"><h2>Where YouTube views come from</h2></div><div id="trafficBars"></div></section>
        <section class="panel"><div class="panel-head"><h2>Top countries on YouTube</h2></div><div id="countryBars"></div></section>
      </div>` : ''}
      <section class="panel chart-panel">
        <div class="panel-head"><div><h2 id="followersTitle">Followers gained</h2><p class="small muted">From the follower counts LaunchPad records once a day, so the history grows from the day you connected.</p></div></div>
        <div id="followersChart"></div>
      </section>`;

    // Main trend chart: one line per platform
    const platforms = Object.keys(o.series);
    lineChart($('#mainChart', body), {
      dates: o.dates,
      caption: `${METRICS[st.metric].label} per day by platform`,
      format: st.metric === 'watchMinutes' ? (v) => `${fmtFull(v)} min` : fmtFull,
      series: platforms.map((p) => ({ key: p, name: NAME[p], short: SHORT[p], color: COLOR[p], values: o.dates.map((d) => o.series[p][d]?.[st.metric] ?? null) })),
      empty: st.metric === 'watchMinutes' ? 'Watch time is only available for YouTube.' : 'No daily data for this period yet. Check the setup notes on the right.',
    });

    // Audience bars
    if ($('#trafficBars', body)) {
      barList($('#trafficBars', body), (o.audience?.traffic || []).map((t) => ({ label: t.source, value: t.views })), { color: 'var(--c-youtube)', empty: 'No traffic data yet.' });
      const dn = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
      barList($('#countryBars', body), (o.audience?.countries || []).map((c) => ({ label: dn?.of(c.code) || c.code, value: c.views })), { color: 'var(--c-youtube)', empty: 'No country data yet.' });
    }

    // Followers gained per platform since the first snapshot (shows growth shape at any size)
    const days = Object.keys(o.history).sort();
    const accPlat = Object.fromEntries(o.accounts.map((a) => [a.id, a.platform]));
    const totals = [...new Set(o.accounts.map((a) => a.platform))].map((p) => ({
      p, values: days.map((d) => {
        let s = null;
        for (const [id, f] of Object.entries(o.history[d])) if (accPlat[id] === p) s = (s || 0) + f;
        return s;
      }),
    }));
    const fSeries = totals.map(({ p, values }) => {
      const base = values.find((v) => v != null);
      return { key: p, name: NAME[p], short: SHORT[p], color: COLOR[p], values: values.map((v) => (v == null || base == null ? null : v - base)) };
    });
    const since = days[0] ? new Date(days[0] + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
    $('#followersTitle', body).textContent = days.length > 1 ? `Followers gained since ${since}` : 'Followers gained';
    lineChart($('#followersChart', body), {
      dates: days.length > 1 ? days : [], series: days.length > 1 ? fSeries : [], format: (v) => `${v >= 0 ? '+' : ''}${fmtFull(v)}`, caption: 'Followers gained per platform',
      empty: 'LaunchPad records your follower counts once a day. Growth shows here from your second day.',
    });

    body.querySelectorAll('.kpi').forEach((k) => k.addEventListener('click', () => { st.metric = k.dataset.metric; render(); }));
    $('#adviceBtn', body).addEventListener('click', getAdvice);
  }

  async function getAdvice() {
    const btn = $('#adviceBtn', root), box = $('#advice', root);
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Thinking';
    try {
      const r = await api('/api/insights/advice', { method: 'POST', body: { days: st.days, platform: st.platform } });
      box.innerHTML = `<p class="advice-head">${esc(r.headline)}</p><ol>${r.actions.map((a) => `<li><b>${esc(a.title)}</b><span>${esc(a.detail)}</span></li>`).join('')}</ol>`;
      box.classList.remove('hidden');
    } catch (e) { toast(e.message, 'bad'); }
    finally { btn.disabled = false; btn.textContent = 'Get AI growth plan again'; }
  }

  return { load, loaded: () => !!st.data };
}
