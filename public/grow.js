// Grow page: today's moves, scored AI ideas, breakout videos in your niche, Google trending searches.
import { fmtCompact } from './charts.js';
import { getScope, onScopeChange, scopeLabel } from './scope.js';
import { makePanels } from './growplus.js';
import { makeGoalPanels } from './goal.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLAT = { youtube: ['YouTube', 'YT'], facebook: ['Facebook', 'FB'], instagram: ['Instagram', 'IG'], all: ['All platforms', 'All'] };
const SOURCE = { trend: 'Rides a Google trend', breakout: 'Modelled on a breakout', 'my-hit': 'Doubles down on your hit', evergreen: 'Evergreen' };
const ago = (ts) => {
  const h = (Date.now() - new Date(ts).getTime()) / 3600_000;
  if (h < 1) return 'just now';
  if (h < 24) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} d ago`;
};
const TABS = [['goal', 'Goal'], ['plan', 'Plan'], ['winners', 'Winners'], ['calendar', 'Calendar'], ['scripts', 'Scripts'], ['lab', 'Lab'], ['competitors', 'Competitors'], ['comments', 'Comments'], ['keywords', 'Keywords'], ['report', 'Report']];
const scopeKey = (s = getScope()) => (s.type === 'brand' ? `brand:${s.id}` : s.type === 'account' ? `account:${s.id}` : 'all');

export function mountGrow({ api, toast, useIdea }) {
  const root = $('#tab-grow');
  const st = { plan: null, trends: null, breakouts: null, niche: null, meta: null, ideas: [], editing: false, loading: false, geo: null,
    tab: (() => { try { return localStorage.getItem('lp.growTab') || 'goal'; } catch { return 'goal'; } })() };
  if (!TABS.some(([k]) => k === st.tab)) st.tab = 'goal';
  const panels = makePanels({
    api, toast, useIdea, scopeKey: () => scopeKey(),
    getIdeas: () => st.ideas,
    refreshIdeas: async () => { try { st.ideas = (await api('/api/grow/ideas')).ideas || []; } catch {} },
    gotoTab: (tab, prefill) => setTab(tab, prefill),
  });
  Object.assign(panels, makeGoalPanels({ api, toast, scopeKey: () => scopeKey(), gotoTab: (tab, prefill) => { root.dataset.tab = ''; setTab(tab, prefill); } }));
  function setTab(tab, prefill) {
    st.tab = tab;
    try { localStorage.setItem('lp.growTab', tab); } catch {}
    render();
    if (tab !== 'plan') panels[tab]($('#growPanel', root), prefill);
    window.scrollTo({ top: 0 });
  }

  async function load(fresh = false) {
    const scope = scopeKey();
    st.loading = true;
    render();
    try {
      const n = await api(`/api/grow/niche?scope=${encodeURIComponent(scope)}`);
      st.niche = n.niche; st.meta = n;
      if (!n.niche.keywords.length) { st.editing = true; st.plan = null; st.loading = false; render(); return; }
      // Other sub-pages don't need the plan: show them right away and keep building the plan in the background
      if (st.tab !== 'plan') { root.dataset.tab = ''; setTab(st.tab); }
      // Plan first: it fills the trend and breakout caches, so the next calls are instant and YouTube is searched once
      const plan = await api(`/api/grow/plan?scope=${encodeURIComponent(scope)}${fresh ? '&fresh=1' : ''}`).catch((e) => ({ error: e.message }));
      const [trends, br, ideas] = await Promise.all([
        api(`/api/grow/trends?scope=${encodeURIComponent(scope)}`).catch((e) => ({ error: e.message, feeds: [] })),
        api(`/api/grow/breakouts?scope=${encodeURIComponent(scope)}`).catch((e) => ({ note: e.message, videos: [] })),
        api('/api/grow/ideas').catch(() => ({ ideas: [] })),
      ]);
      Object.assign(st, { plan, trends, breakouts: br, ideas: ideas.ideas || [] });
      st.geo ||= trends.feeds?.[0]?.geo || null;
    } catch (e) {
      st.plan = { error: e.message };
    }
    st.loading = false;
    render();
  }

  // ---------- pieces ----------
  const potential = (n) => {
    const cls = n >= 80 ? 'hi' : n >= 50 ? 'mid' : 'lo';
    return `<div class="pot ${cls}" title="Potential ${n} of 100"><b>${n}</b><span class="pot-bar"><i style="width:${n}%"></i></span><small>potential</small></div>`;
  };
  const pchips = (list) => list.map((p) => `<span class="pchip ${p}">${PLAT[p]?.[1] || p}</span>`).join('');

  function nicheForm() {
    const n = st.niche || { keywords: [], countries: ['US'], language: 'en', about: '' };
    const m = st.meta || { countries: {}, languages: {} };
    return `
      <section class="panel niche-form" aria-label="Your niche">
        <div class="panel-head"><div><h2>What is ${esc(scopeLabel())} about?</h2>
          <p class="small muted">Grow uses these to find trending searches and breakout videos you can ride. ${n.inherited ? 'Using the niche set for All accounts.' : ''}</p></div>
          <button class="btn sm" id="nicheSuggest" type="button">Suggest from my videos</button></div>
        <label class="field"><span>Niche keywords <em class="muted">(up to 8, comma separated; the first 4 search YouTube)</em></span>
          <input id="nicheKw" value="${esc(n.keywords.join(', '))}" placeholder="space, aliens, unsolved mysteries, ancient history"></label>
        <div class="niche-row">
          <label class="field"><span>Audience countries <em class="muted">(up to 3)</em></span>
            <div class="chips" id="nicheGeo">${Object.entries(m.countries).map(([c, name]) => `<button type="button" class="chip ${n.countries.includes(c) ? 'on' : ''}" data-geo="${c}" aria-pressed="${n.countries.includes(c)}">${esc(name)}</button>`).join('')}</div></label>
          <label class="field"><span>Content language</span>
            <select id="nicheLang">${Object.entries(m.languages).map(([c, name]) => `<option value="${c}" ${c === n.language ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
        </div>
        <label class="field"><span>One line about the channel <em class="muted">(optional)</em></span>
          <input id="nicheAbout" maxlength="300" value="${esc(n.about)}" placeholder="Faceless shorts on space mysteries for a US audience"></label>
        <p class="error-text" id="nicheErr" role="alert"></p>
        <div class="row-end">${st.niche?.keywords?.length ? '<button class="btn ghost" id="nicheCancel" type="button">Cancel</button>' : ''}<button class="btn primary" id="nicheSave" type="button">Save niche and build my plan</button></div>
      </section>`;
  }

  function movesHtml(p) {
    if (!p?.moves?.length) return '';
    const r = p.road;
    return `
      <section class="moves" aria-label="Today's moves">
        <div class="moves-head">
          <div><h2>Today’s moves</h2>${p.diagnosis ? `<p>${esc(p.diagnosis)}</p>` : ''}</div>
          ${r ? `<div class="moves-pace"><span>Followers a day</span><b>${r.perDay != null ? fmtCompact(Math.round(r.perDay)) : '–'}</b><small>need ${fmtCompact(r.needed12)} for 1M in 12 months</small></div>` : ''}
        </div>
        <ol class="moves-list">${p.moves.map((m) => `<li><b>${esc(m.title)}</b><span>${esc(m.detail)}</span>${m.platform && m.platform !== 'all' ? `<em class="pchip ${m.platform}">${PLAT[m.platform]?.[0] || esc(m.platform)}</em>` : ''}</li>`).join('')}</ol>
      </section>`;
  }

  function ideaCard(i, saved = false) {
    return `
      <article class="idea" data-idea="${esc(i.id)}">
        ${potential(i.potential ?? 0)}
        <div class="idea-body">
          <h3>${esc(i.title)}</h3>
          ${i.hook ? `<p class="hook"><span>First 10 seconds</span>${esc(i.hook)}</p>` : ''}
          ${i.angle ? `<p class="small">${esc(i.angle)}</p>` : ''}
          ${i.why ? `<p class="small muted">${esc(i.why)}</p>` : ''}
          <div class="idea-meta">
            <span class="tagl">${i.format === 'long' ? 'Long video' : 'Short / Reel'}</span>${pchips(i.platforms || [])}
            ${i.source ? `<span class="src">${esc(SOURCE[i.source] || '')}${i.sourceRef ? `: ${i.sourceUrl ? `<a href="${esc(i.sourceUrl)}" target="_blank" rel="noopener">${esc(i.sourceRef)}</a>` : esc(i.sourceRef)}` : ''}</span>` : ''}
            ${i.effort ? `<span class="muted small">${esc(i.effort)} effort</span>` : ''}
          </div>
          <div class="idea-actions">
            <button class="btn primary sm" data-use="${esc(i.id)}" type="button">Use this idea</button>
            <button class="btn sm" data-script="${esc(i.id)}" type="button">${i.script ? 'See script' : 'Write script'}</button>
            ${saved
              ? `<select class="sm-select" data-status="${esc(i.id)}" aria-label="Status">${['saved', 'making', 'posted'].map((s) => `<option value="${s}" ${i.status === s ? 'selected' : ''}>${s === 'saved' ? 'Saved' : s === 'making' ? 'Making it' : 'Posted'}</option>`).join('')}</select>
                 <button class="linkbtn danger" data-del="${esc(i.id)}" type="button">Remove</button>`
              : `<button class="btn sm" data-save="${esc(i.id)}" type="button">${st.ideas.some((x) => x.title === i.title) ? 'Saved' : 'Save'}</button>`}
          </div>
        </div>
      </article>`;
  }

  function breakoutsHtml() {
    const b = st.breakouts || {};
    const vids = b.videos || [];
    return `
      <section class="panel" aria-label="Breakout videos in your niche">
        <div class="panel-head"><div><h2>Breaking out in your niche</h2>
          <p class="small muted">Videos from the last 14 days pulling far more views than their channel’s size. Model the idea, never copy it.${b.fetchedAt ? ` Updated ${ago(b.fetchedAt)}.` : ''}</p></div></div>
        ${b.note ? `<p class="small notice">${esc(b.note)}</p>` : ''}
        ${vids.length ? `<div class="bo-list">${vids.slice(0, 12).map((v) => `
          <a class="bo" href="${esc(v.url)}" target="_blank" rel="noopener">
            <span class="bo-thumb ${v.format === 'Short' ? 'short' : ''}" style="background-image:url('${esc(v.thumb)}')"><em>${esc(v.format)}</em></span>
            <span class="bo-txt"><b>${esc(v.title)}</b>
              <small>${esc(v.channel)}${v.channelSubs != null ? ` (${fmtCompact(v.channelSubs)} subs)` : ''} · ${ago(v.published)}</small>
              <span class="bo-stats"><span><b>${fmtCompact(v.views)}</b> views</span>${v.outlier != null ? `<span class="x ${v.outlier >= 5 ? 'hot' : ''}"><b>${v.outlier >= 100 ? fmtCompact(Math.round(v.outlier)) : v.outlier}×</b> channel size</span>` : ''}<span><b>${fmtCompact(v.viewsPerHour)}</b>/hour</span></span>
            </span>
          </a>`).join('')}</div>` : (!b.note ? '<p class="small muted">Nothing yet.</p>' : '')}
      </section>`;
  }

  function trendsHtml() {
    const feeds = st.trends?.feeds || [];
    if (!feeds.length) return '';
    const f = feeds.find((x) => x.geo === st.geo) || feeds[0];
    const names = st.meta?.countries || {};
    const items = [...(f.items || [])].sort((a, b) => b.match - a.match || b.trafficNum - a.trafficNum);
    const matched = items.filter((i) => i.match > 0).length;
    return `
      <section class="panel" aria-label="Trending on Google">
        <div class="panel-head"><div><h2>Trending on Google</h2>
          <p class="small muted">Searches surging right now${matched ? `; ${matched} match your niche and sit on top` : '. None match your niche keywords today, so look for an honest angle or skip'}.${f.fetchedAt ? ` Updated ${ago(f.fetchedAt)}.` : ''}</p></div>
          ${feeds.length > 1 ? `<div class="seg" role="tablist">${feeds.map((x) => `<button type="button" data-geo-tab="${x.geo}" class="${x.geo === f.geo ? 'active' : ''}">${esc(names[x.geo] || x.geo)}</button>`).join('')}</div>` : ''}
        </div>
        ${f.error ? `<p class="small notice">Couldn’t load Google Trends: ${esc(f.error)}</p>` : ''}
        <ol class="tr-list">${items.slice(0, 15).map((i) => `
          <li class="${i.match ? 'match' : ''}">
            <span class="tr-q"><b>${esc(i.title)}</b>${i.match ? '<em>Your niche</em>' : ''}${i.news?.[0] ? `<small><a href="${esc(i.news[0].url)}" target="_blank" rel="noopener">${esc(i.news[0].title)}</a>${i.news[0].source ? ` · ${esc(i.news[0].source)}` : ''}</small>` : ''}</span>
            <span class="tr-n">${esc(i.traffic || '')}<small>searches</small></span>
          </li>`).join('')}</ol>
      </section>`;
  }

  function cadenceHtml(p) {
    if (!p?.cadence?.length && !p?.watch?.length) return '';
    return `
      <section class="panel" aria-label="Weekly rhythm">
        <h2>Weekly rhythm for 1M</h2>
        ${p.cadence?.length ? `<div class="cad">${p.cadence.map((c) => `<div class="cad-row"><span class="pchip ${c.platform}">${PLAT[c.platform][0]}</span><b>${c.perWeek}<small>/week</small></b><span><span class="small">${esc(c.format)}</span><small class="muted">${esc(c.bestFor)}</small></span></div>`).join('')}</div>` : ''}
        ${p.watch?.length ? `<h3 class="sub">Watch this week</h3><div class="chips">${p.watch.map((w) => `<span class="chip static">${esc(w)}</span>`).join('')}</div>` : ''}
      </section>`;
  }

  function render() {
    const p = st.plan;
    const n = st.niche;
    const head = `
      <div class="grow-head">
        <div><h1>Grow</h1>
          ${n?.keywords?.length && !st.editing ? `<p class="small muted">Niche for ${esc(scopeLabel())}: ${n.keywords.map(esc).join(', ')} · ${n.countries.map((c) => esc(st.meta?.countries?.[c] || c)).join(', ')} <button class="linkbtn" id="nicheEdit" type="button">Edit</button></p>` : ''}
        </div>
        ${n?.keywords?.length && !st.editing ? `<button class="btn" id="growFresh" type="button" ${st.loading ? 'disabled' : ''}>${st.loading ? 'Thinking…' : 'New ideas'}</button>` : ''}
      </div>`;
    if (st.editing || (n && !n.keywords.length)) { root.innerHTML = head + nicheForm(); bindNiche(); return; }
    const bar = `<nav class="gtabs" aria-label="Grow sections">${TABS.map(([k, l]) => `<button type="button" data-gtab="${k}" class="${st.tab === k ? 'active' : ''}" aria-current="${st.tab === k ? 'page' : 'false'}">${l}</button>`).join('')}</nav>`;
    if (st.tab !== 'plan') {
      const keep = $('#growPanel', root);
      if (keep && root.dataset.tab === st.tab) return; // the sub-page manages itself
      root.innerHTML = head.replace(/<button class="btn" id="growFresh"[^]*?<\/button>/, '') + bar + '<div id="growPanel" class="gpanel"></div>';
      root.dataset.tab = st.tab;
      return;
    }
    root.dataset.tab = 'plan';
    if (st.loading && !p && st.tab === 'plan') {
      root.innerHTML = head + `<div class="grow-loading"><div class="skeleton" style="height:150px"></div><div class="skeleton" style="height:220px"></div><p class="small muted">Reading trends, breakout videos and your analytics. The first plan takes about 20 seconds.</p></div>`;
      return;
    }
    const saved = st.ideas.filter((i) => i.scope === scopeKey() || scopeKey() === 'all');
    root.innerHTML = head + bar + `
      ${p?.error ? `<p class="notice">${esc(p.error)}</p>` : ''}
      ${movesHtml(p)}
      ${p?.ideas?.length ? `<section aria-label="Ideas"><div class="sec-head"><h2>Ideas ranked by potential</h2>${p.generatedAt ? `<span class="small muted">Made ${ago(p.generatedAt)}</span>` : ''}</div><div class="ideas">${p.ideas.map((i) => ideaCard(i)).join('')}</div></section>` : ''}
      <div class="grow-cols">${breakoutsHtml()}${trendsHtml()}</div>
      ${cadenceHtml(p)}
      ${saved.length ? `<section aria-label="Saved ideas"><div class="sec-head"><h2>Saved ideas</h2><span class="small muted">${saved.length}</span></div><div class="ideas">${saved.map((i) => ideaCard(i, true)).join('')}</div></section>` : ''}
      <p class="small muted grow-foot">Sources: Google Trends trending searches (public feed), YouTube search for the last 14 days (refreshed twice a day to save your YouTube quota), and your own analytics. Ideas are AI suggestions: check facts before you post.</p>`;
  }

  // ---------- events ----------
  function bindNiche() {
    $$('#nicheGeo [data-geo]').forEach((b) => b.addEventListener('click', () => {
      const on = $$('#nicheGeo .chip.on').length;
      if (!b.classList.contains('on') && on >= 3) return toast('Pick up to 3 countries', 'bad');
      b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
    }));
    $('#nicheCancel')?.addEventListener('click', () => { st.editing = false; render(); });
    $('#nicheSuggest')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Reading your videos…';
      try {
        const s = await api('/api/grow/niche/suggest', { method: 'POST', body: { scope: scopeKey() } });
        $('#nicheKw').value = s.keywords.join(', ');
        $('#nicheLang').value = s.language;
        if (s.about) $('#nicheAbout').value = s.about;
        $$('#nicheGeo [data-geo]').forEach((b) => { const on = s.countries.includes(b.dataset.geo); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
      } catch (err) { $('#nicheErr').textContent = err.message; }
      btn.disabled = false; btn.textContent = 'Suggest from my videos';
    });
    $('#nicheSave')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        await api('/api/grow/niche', { method: 'POST', body: {
          scope: scopeKey(), keywords: $('#nicheKw').value, language: $('#nicheLang').value, about: $('#nicheAbout').value,
          countries: $$('#nicheGeo .chip.on').map((b) => b.dataset.geo),
        } });
        st.editing = false; st.plan = null; st.geo = null;
        load(true);
      } catch (err) { $('#nicheErr').textContent = err.message; btn.disabled = false; }
    });
  }

  const findIdea = (id) => st.plan?.ideas?.find((i) => i.id === id) || st.ideas.find((i) => i.id === id);
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'nicheEdit') { st.editing = true; root.dataset.tab = ''; render(); return; }
    if (t.dataset.gtab) { root.dataset.tab = ''; setTab(t.dataset.gtab); return; }
    if (t.dataset.script) { const i = findIdea(t.dataset.script); if (!i) return; const saved = st.ideas.find((x) => x.title === i.title); root.dataset.tab = ''; setTab('scripts', saved?.script ? null : { ...i, ideaId: saved?.id }); if (saved?.script) setTimeout(() => $(`[data-show-script="${saved.id}"]`, root)?.click(), 0); return; }
    if (t.id === 'growFresh') { load(true); return; }
    if (t.dataset.geoTab) { st.geo = t.dataset.geoTab; render(); return; }
    if (t.dataset.use) { const i = findIdea(t.dataset.use); if (i) useIdea(i); return; }
    if (t.dataset.save) {
      const i = findIdea(t.dataset.save);
      if (!i || st.ideas.some((x) => x.title === i.title)) return;
      try { const r = await api('/api/grow/ideas', { method: 'POST', body: { ...i, scope: scopeKey() } }); st.ideas.unshift(r.idea); toast('Saved to your ideas'); render(); }
      catch (err) { toast(err.message, 'bad'); }
      return;
    }
    if (t.dataset.del) {
      try { await api(`/api/grow/ideas/${t.dataset.del}`, { method: 'DELETE' }); st.ideas = st.ideas.filter((x) => x.id !== t.dataset.del); render(); }
      catch (err) { toast(err.message, 'bad'); }
    }
  });
  root.addEventListener('change', async (e) => {
    const s = e.target.closest('[data-status]');
    if (!s) return;
    try { await api(`/api/grow/ideas/${s.dataset.status}`, { method: 'PATCH', body: { status: s.value } }); const i = st.ideas.find((x) => x.id === s.dataset.status); if (i) i.status = s.value; toast('Updated'); }
    catch (err) { toast(err.message, 'bad'); }
  });

  let last = null;
  onScopeChange(() => { st.plan = null; st.editing = false; st.geo = null; root.dataset.tab = ''; if (!root.classList.contains('hidden')) { last = scopeKey(); load(); } else last = null; });
  return {
    load() {
      const k = scopeKey();
      if (k !== last || !st.plan) { last = k; root.dataset.tab = ''; load(); }
    },
  };
}
