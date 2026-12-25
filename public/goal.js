// Grow → Goal (target, what it takes, missions, milestones, what-if, alerts) and Grow → Lab (topics, funnel, experiments).
import { fmtCompact } from './charts.js';
import { esc } from './growplus.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const PLAT = { all: 'All platforms', youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };
const fdate = (ts) => (ts ? new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '–');
const num = (n) => (n == null ? '–' : fmtCompact(Math.round(n)));
const pchip = (p) => `<span class="pchip ${p}">${PLAT[p] || esc(p)}</span>`;
const STATUS = { 'on-track': ['On track', 'ok'], behind: ['Behind', 'bad'], new: ['Just started', ''], done: ['Goal reached', 'ok'] };

export function makeGoalPanels({ api, toast, scopeKey, gotoTab }) {
  const q = () => `scope=${encodeURIComponent(scopeKey())}`;
  const loading = (msg = 'Loading…') => `<div class="grow-loading"><div class="skeleton" style="height:140px"></div><p class="small muted">${esc(msg)}</p></div>`;
  const fail = (e) => `<p class="notice">${esc(e.message || e)}</p>`;

  // ---------------- Goal ----------------
  async function goal(el, opts = {}) {
    el.innerHTML = loading('Working out what your goal takes…');
    let st, ms, al;
    try { [st, ms, al] = await Promise.all([api(`/api/goal?${q()}`), api(`/api/goal/missions?${q()}`).catch(() => null), api(`/api/alerts?${q()}`).catch(() => null)]); }
    catch (e) { el.innerHTML = fail(e); return; }
    if (!st.baseline) { el.innerHTML = `<p class="notice">${esc(st.note || 'No data yet for this scope.')}</p>`; return; }
    if (!st.goal || opts.edit) { setupForm(el, st); return; }
    const g = st.goal, b = st.baseline, n = st.need, [stLabel, stCls] = STATUS[st.status] || ['', ''];
    const year = new Date(g.deadline).getFullYear();
    el.innerHTML = `
      <section class="goal-hero">
        <div class="goal-top">
          <div><span class="goal-kicker">${pchip(g.platform)} goal by ${fdate(g.deadline)}</span>
            <h2><b>${num(b.followers)}</b> of ${num(g.target)} followers</h2></div>
          <span class="goal-badge ${stCls}">${stLabel}</span>
        </div>
        <div class="goal-bar" role="progressbar" aria-valuenow="${Math.round(st.progress * 100)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.max(1, st.progress * 100)}%"></i>${st.status !== 'done' ? `<em style="left:${Math.min(100, Math.max(0, ((st.expectedNow - g.startFollowers) / Math.max(1, g.target - g.startFollowers)) * 100))}%" title="Where the goal line says you should be today"></em>` : ''}</div>
        <div class="goal-facts">
          <span><b>${num(st.left)}</b> to go</span>
          <span><b>${st.daysLeft}</b> days left</span>
          <span>Need <b>${num(n.perDay)}</b>/day · you’re at <b>${b.perDay < 10 ? b.perDay.toFixed(1) : num(b.perDay)}</b>/day${n.multiple ? ` (${n.multiple}× more)` : ''}</span>
          <span>${st.status === 'done' ? 'Done!' : st.etaAtCurrentPace ? `At this pace: ${fdate(st.etaAtCurrentPace)}` : 'At this pace: not in sight yet'}</span>
        </div>
        ${st.status === 'behind' ? `<p class="goal-note">${num(-st.gap)} followers behind where the goal line says you should be today.</p>` : st.status === 'on-track' ? `<p class="goal-note">${st.gap > 0 ? `${num(st.gap)} ahead of the goal line. Keep going.` : 'Right on the goal line.'}</p>` : ''}
        <div class="goal-links"><button class="linkbtn" data-act="edit" type="button">Change goal</button><button class="linkbtn" data-act="delete" type="button">Remove goal</button></div>
      </section>

      <section class="panel">
        <h2>What it takes</h2>
        <p class="small muted">From your last 28 days: ${num(b.views28)} views, ${num(b.gained28)} new followers (${b.followersPer1kViews ?? '–'} per 1,000 views), ${b.posts28} posts averaging ${num(b.viewsPerPost)} views.</p>
        <div class="takes">
          ${take('Followers a day', n.perDay, b.perDay)}
          ${take('Views a day', n.viewsPerDay, b.viewsPerDay)}
          ${take('Posts a week', n.postsPerWeek, b.postsPerWeek, 'at your current views per post')}
          ${take('Views per post', n.viewsPerPost, b.viewsPerPost, 'at your current posting rate')}
        </div>
        ${n.followersPer1kViews ? `<p class="small muted">Or keep views where they are and turn more viewers into followers: ${n.followersPer1kViews} per 1,000 views instead of ${b.followersPer1kViews ?? '–'}.</p>` : ''}
      </section>

      ${ms ? `<section class="panel">
        <div class="panel-head"><div><h2>Today’s missions</h2><p class="small muted">${ms.doneCount} of ${ms.missions.length} done · streak ${ms.streak} days. Posting missions tick themselves off when your post goes live.</p></div></div>
        <ul class="missions">${ms.missions.map((m) => `
          <li class="${m.done ? 'done' : ''}">
            <label><input type="checkbox" data-mission="${esc(m.id)}" ${m.done ? 'checked' : ''} ${m.auto ? 'disabled' : ''}>
              <span><b>${esc(m.title)}</b>${m.auto ? ` <small class="muted">${m.progress}/${m.of}</small>` : ''}<small>${esc(m.detail)}</small></span></label>
            ${m.tab ? `<button class="linkbtn" data-goto-tab="${m.tab}" type="button">Open</button>` : ''}
          </li>`).join('')}</ul>
      </section>` : ''}

      <div class="grow-cols">
        <section class="panel">
          <h2>Milestones</h2>
          <ol class="ladder">${(st.ladder || []).map((m) => `
            <li class="${m.reached ? 'reached' : ''}">
              <b>${num(m.followers)}</b>
              <span>${m.reached ? 'Reached' : `Goal line: ${fdate(m.plannedDate)}`}<small>${m.reached ? '' : m.projectedDate ? `At your pace: ${fdate(m.projectedDate)}` : 'At your pace: not in sight'}</small></span>
            </li>`).join('')}</ol>
        </section>
        <section class="panel">
          <h2>What if…</h2>
          <p class="small muted">Move the sliders to see when you’d reach ${num(g.target)}. Starts from your real numbers.</p>
          <div class="sim" id="sim"></div>
        </section>
      </div>

      ${st.levers?.length ? `<section class="panel"><h2>Easiest levers for you</h2><p class="small muted">Each one, improved by 25%, gets you to your goal sooner${st.levers[0].daysSaved ? ` (about ${st.levers[0].daysSaved} days sooner at your pace)` : ''}. Ordered by what should be easiest for you to move.</p>
        <ol class="levers">${st.levers.map((l) => `<li><b>${esc(l.lever)}</b> <small class="muted">${esc(l.change)}</small></li>`).join('')}</ol></section>` : ''}

      <section class="panel">
        <div class="panel-head"><div><h2>Alerts</h2><p class="small muted">Checked every morning (from 9:30 India time): falling behind (Mondays), milestones, new winners and niche trends. Add <code>TELEGRAM_BOT_TOKEN</code> and <code>TELEGRAM_CHAT_ID</code> secrets to get them on Telegram.</p></div>
          ${al?.unread ? '<button class="btn sm" data-act="read" type="button">Mark all read</button>' : ''}</div>
        ${al?.alerts?.length ? `<ul class="alerts">${al.alerts.map((a) => `<li class="${a.read ? '' : 'unread'} ${a.kind}"><span>${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.text)}</a>` : esc(a.text)}</span><small class="muted">${fdate(a.at)}</small></li>`).join('')}</ul>` : '<p class="small muted">No alerts yet. The first check runs tomorrow morning.</p>'}
      </section>`;
    simulator($('#sim', el), st);
    el.onclick = async (e) => {
      const btn = e.target.closest('button'); if (!btn) return;
      if (btn.dataset.gotoTab) return gotoTab(btn.dataset.gotoTab);
      if (btn.dataset.act === 'edit') return goal(el, { edit: true });
      if (btn.dataset.act === 'delete') { if (!confirm('Remove this goal? Your progress line starts over if you set a new one.')) return; await api(`/api/goal?${q()}`, { method: 'DELETE', body: { scope: scopeKey() } }); return goal(el); }
      if (btn.dataset.act === 'read') { await api('/api/alerts', { method: 'POST', body: {} }); return goal(el); }
    };
    el.onchange = async (e) => {
      const c = e.target.closest('[data-mission]'); if (!c) return;
      try { await api('/api/goal/missions', { method: 'POST', body: { scope: scopeKey(), id: c.dataset.mission, done: c.checked } }); c.closest('li').classList.toggle('done', c.checked); }
      catch (err) { toast(err.message, 'bad'); c.checked = !c.checked; }
    };
  }
  function take(label, need, now, sub = '') {
    const ok = need != null && now != null && now >= need;
    return `<div class="take ${ok ? 'ok' : ''}"><span>${label}</span><b>${need == null ? '–' : need < 10 && need % 1 ? need.toFixed(1) : num(need)}</b><small>you: ${now == null ? '–' : now < 10 && now % 1 ? now.toFixed(1) : num(now)}${sub ? ` · ${sub}` : ''}</small></div>`;
  }

  function setupForm(el, st) {
    const b = st.baseline, g = st.goal;
    const def = new Date(Date.now() + 365 * 86400_000).toISOString().slice(0, 10);
    el.innerHTML = `
      <section class="panel goal-setup">
        <h2>${g ? 'Change your goal' : 'Set a goal'}</h2>
        <p class="small muted">You have <b>${b.followers.toLocaleString('en-US')}</b> followers and gain about <b>${b.perDay < 10 ? b.perDay.toFixed(1) : Math.round(b.perDay)}</b> a day. Pick a target and a date; LaunchPad works out what it takes and tracks you every day.</p>
        ${st.suggestions?.length ? `<div class="sugg">${st.suggestions.map((s) => `<button type="button" class="sugg-card" data-target="${s.target}"><b>${num(s.target)}</b><span>${esc(s.name)}</span><small>${esc(s.note)}</small></button>`).join('')}</div>` : ''}
        <div class="niche-row">
          <label class="field"><span>Target followers</span><input id="gTarget" type="number" min="${b.followers + 1}" step="1" value="${g?.target || st.suggestions?.[0]?.target || ''}"></label>
          <label class="field"><span>By</span><input id="gDate" type="date" value="${g ? new Date(g.deadline).toISOString().slice(0, 10) : def}" min="${new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10)}"></label>
        </div>
        <label class="field"><span>Count followers on</span><select id="gPlat">${Object.entries(PLAT).map(([k, v]) => `<option value="${k}" ${(g?.platform || 'all') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <p class="error-text" id="gErr" role="alert"></p>
        <div class="row-end">${g ? '<button class="btn ghost" data-act="cancel" type="button">Cancel</button>' : ''}<button class="btn primary" data-act="save" type="button">Save goal</button></div>
      </section>`;
    el.onclick = async (e) => {
      const btn = e.target.closest('button'); if (!btn) return;
      if (btn.dataset.target) { $('#gTarget', el).value = btn.dataset.target; $$('.sugg-card', el).forEach((x) => x.classList.toggle('on', x === btn)); return; }
      if (btn.dataset.act === 'cancel') return goal(el);
      if (btn.dataset.act === 'save') {
        btn.disabled = true;
        try { await api('/api/goal', { method: 'POST', body: { scope: scopeKey(), target: +$('#gTarget', el).value, deadline: $('#gDate', el).value, platform: $('#gPlat', el).value } }); toast('Goal saved'); goal(el); }
        catch (err) { $('#gErr', el).textContent = err.message; btn.disabled = false; }
      }
    };
  }

  function simulator(box, st) {
    const m = st.model;
    if (!m.postsPerWeek || !m.viewsPerPost || !m.followersPer1kViews) {
      box.innerHTML = '<p class="small muted">Needs a few weeks of posts with views and follower numbers first.</p>';
      return;
    }
    const s = { posts: m.postsPerWeek, views: m.viewsPerPost, conv: m.followersPer1kViews };
    const maxV = Math.max(10000, m.viewsPerPost * 10), maxC = Math.max(10, m.followersPer1kViews * 5);
    box.innerHTML = `
      ${slider('posts', 'Posts a week', 0, 35, 0.5, s.posts)}
      ${slider('views', 'Views per post', 0, maxV, Math.max(10, Math.round(maxV / 200)), s.views)}
      ${slider('conv', 'Followers per 1,000 views', 0, maxC, 0.1, s.conv)}
      <div class="sim-out" id="simOut" aria-live="polite"></div>
      <button class="linkbtn" type="button" id="simReset">Back to my real numbers</button>`;
    const out = () => {
      const perDay = (s.posts / 7) * s.views * (s.conv / 1000) * (m.k || 1);
      const left = Math.max(0, m.target - m.followers);
      const days = perDay > 0 ? left / perDay : Infinity;
      const date = Number.isFinite(days) && days < 50 * 365 ? Date.now() + days * 86400_000 : null;
      const hits = date && date <= m.deadline;
      $('#simOut', box).innerHTML = `<b>${perDay < 10 ? perDay.toFixed(1) : num(perDay)}</b> followers a day → ${num(m.target)} ${date ? `on <b>${fdate(date)}</b>` : '<b>not in sight</b>'} <span class="goal-badge ${hits ? 'ok' : 'bad'}">${hits ? 'Hits your goal' : 'Misses your date'}</span>`;
      for (const k of ['posts', 'views', 'conv']) $(`[data-val="${k}"]`, box).textContent = k === 'views' ? num(s[k]) : (+s[k]).toFixed(1);
    };
    box.oninput = (e) => { const r = e.target.closest('[data-sim]'); if (!r) return; s[r.dataset.sim] = +r.value; out(); };
    $('#simReset', box).onclick = () => { Object.assign(s, { posts: m.postsPerWeek, views: m.viewsPerPost, conv: m.followersPer1kViews }); $$('[data-sim]', box).forEach((r) => (r.value = s[r.dataset.sim])); out(); };
    out();
  }
  const slider = (k, label, min, max, step, v) => `<label class="sim-row"><span>${label} <b data-val="${k}"></b></span><input type="range" data-sim="${k}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${label}"></label>`;

  // ---------------- Lab ----------------
  async function lab(el) {
    el.innerHTML = `
      <section class="panel"><div class="panel-head"><div><h2>Topics that grow you</h2><p class="small muted">AI groups your recent videos by topic. Ranked by followers per 1,000 views (YouTube), so you see what builds an audience, not just what gets views.</p></div>
        <button class="btn sm" data-act="topics" type="button">Analyse</button></div><div id="labTopics"></div></section>
      <section class="panel"><h2>Cross-platform funnel</h2><div id="labFunnel">${loading()}</div></section>
      <section class="panel"><h2>Experiments</h2><p class="small muted">Test one change at a time. Tag your posts A or B; LaunchPad compares each post with that account’s usual for the same format, so different accounts and formats stay fair.</p>
        <div class="exp-new">
          <label class="field"><span>What are you testing?</span><select id="exVar"><option value="hook">Hook style</option><option value="length">Video length</option><option value="time">Posting time</option><option value="title">Title style</option><option value="topic">Topic</option><option value="other">Something else</option></select></label>
          <label class="field"><span>Version A</span><input id="exA" placeholder="Question hook"></label>
          <label class="field"><span>Version B</span><input id="exB" placeholder="Shocking fact hook"></label>
          <button class="btn primary" data-act="newExp" type="button">Start test</button>
        </div><p class="error-text" id="exErr" role="alert"></p>
        <div id="labExps">${loading()}</div></section>`;
    loadTopics(el, false);
    loadFunnel(el);
    loadExps(el);
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'topics') return loadTopics(el, true);
      if (b.dataset.act === 'newExp') {
        try { await api('/api/lab/experiments', { method: 'POST', body: { scope: scopeKey(), variable: $('#exVar', el).value, a: $('#exA', el).value, b: $('#exB', el).value } }); $('#exA', el).value = ''; $('#exB', el).value = ''; $('#exErr', el).textContent = ''; loadExps(el); }
        catch (err) { $('#exErr', el).textContent = err.message; }
        return;
      }
      if (b.dataset.expDone) { await api(`/api/lab/experiments/${b.dataset.expDone}`, { method: 'PATCH', body: { scope: scopeKey(), status: 'done' } }); return loadExps(el); }
      if (b.dataset.expDel) { if (!confirm('Delete this test?')) return; await api(`/api/lab/experiments/${b.dataset.expDel}`, { method: 'DELETE', body: { scope: scopeKey() } }); return loadExps(el); }
    };
    el.onchange = async (e) => {
      const s = e.target.closest('[data-tag]'); if (!s) return;
      const [expId, postId] = s.dataset.tag.split('|');
      try { await api(`/api/lab/experiments/${expId}`, { method: 'PATCH', body: { scope: scopeKey(), postId, tag: s.value } }); loadExps(el, expId); } catch (err) { toast(err.message, 'bad'); }
    };
  }
  async function loadTopics(el, fresh) {
    const box = $('#labTopics', el);
    box.innerHTML = fresh ? loading('Grouping your videos…') : '';
    try {
      const r = await api(`/api/lab/topics?${q()}${fresh ? '&fresh=1' : ''}`);
      if (!r.topics?.length) { box.innerHTML = r.note ? `<p class="small muted">${esc(r.note)}</p>` : '<p class="small muted">Tap Analyse to group your videos by topic.</p>'; return; }
      box.innerHTML = `<table class="dtable topics"><thead><tr><th>Topic</th><th>Videos</th><th>Avg views</th><th>Followers / 1K views</th><th>Watched</th></tr></thead><tbody>
        ${r.topics.map((t, i) => `<tr><td data-l="Topic"><b>${esc(t.name)}</b>${t.series ? ' <span class="tagl">Series</span>' : ''}${i === 0 && t.per1k ? ' <span class="ok-text small">Best for growth</span>' : ''}<small class="muted">${t.examples.map(esc).join(' · ')}</small></td><td data-l="Videos">${t.videos}</td><td data-l="Avg views">${num(t.avgViews)}</td><td data-l="Followers / 1K">${t.per1k ?? '–'}</td><td data-l="Watched">${t.avgViewPct != null ? t.avgViewPct + '%' : '–'}</td></tr>`).join('')}</tbody></table>
        <p class="small muted">From ${r.videos} videos. Make more of the top rows, especially series: viewers who like one episode follow for the next.</p>`;
    } catch (e) { box.innerHTML = fail(e); }
  }
  async function loadFunnel(el) {
    const box = $('#labFunnel', el);
    try {
      const f = await api(`/api/lab/funnel?${q()}`);
      if (!f.platforms.length) { box.innerHTML = '<p class="small muted">No accounts here yet.</p>'; return; }
      box.innerHTML = `
        <div class="funnel">${f.platforms.map((p) => `<div class="fn-row"><span class="fn-name">${pchip(p.platform)}<small class="muted">${p.accounts.map(esc).join(', ')}</small></span>
          <span class="fn-bar"><i class="${p.platform}" style="width:${Math.max(2, p.share)}%"></i></span>
          <span class="fn-num"><b>${num(p.followers)}</b><small>${p.share}% · +${num(p.gained28)} in 28 days${p.per1k != null ? ` · ${p.per1k}/1K views` : ''}</small></span></div>`).join('')}</div>
        ${f.tips.length ? `<ul class="tips">${f.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}`;
    } catch (e) { box.innerHTML = fail(e); }
  }
  async function loadExps(el, openId) {
    const box = $('#labExps', el);
    try {
      const r = await api(`/api/lab/experiments?${q()}`);
      if (!r.experiments.length) { box.innerHTML = '<p class="small muted">No tests yet. Start one above, then tag your next posts.</p>'; return; }
      box.innerHTML = r.experiments.map((x) => `
        <details class="exp" ${x.id === openId || (!openId && x === r.experiments[0]) ? 'open' : ''}>
          <summary><b>${esc(x.a)}</b> vs <b>${esc(x.b)}</b> <span class="muted small">${esc(x.variable)}</span>${x.winner ? ` <span class="goal-badge ok">${x.winner} wins</span>` : x.status === 'done' ? ' <span class="goal-badge">Closed</span>' : ''}</summary>
          <p class="small">${esc(x.verdict)}</p>
          <div class="exp-sides"><div><span>A · ${esc(x.a)}</span><b>${x.A.medianRatio != null ? x.A.medianRatio.toFixed(2) + '×' : '–'}</b><small>${x.A.posts} post${x.A.posts === 1 ? '' : 's'} · your usual = 1.0×</small></div><div><span>B · ${esc(x.b)}</span><b>${x.B.medianRatio != null ? x.B.medianRatio.toFixed(2) + '×' : '–'}</b><small>${x.B.posts} post${x.B.posts === 1 ? '' : 's'}</small></div></div>
          <h3 class="sub">Tag recent posts</h3>
          <div class="exp-posts">${r.posts.slice(0, 20).map((p) => `<div class="exp-post"><span><b>${esc(p.title)}</b><small class="muted">${pchip(p.platform)} ${esc(p.account)} · ${num(p.views)} views${p.ratio != null ? ` · ${p.ratio}× usual` : ''}</small></span>
            <select data-tag="${x.id}|${esc(p.id)}" aria-label="Tag"><option value="none">–</option><option value="A" ${x.tags[p.id] === 'A' ? 'selected' : ''}>A</option><option value="B" ${x.tags[p.id] === 'B' ? 'selected' : ''}>B</option></select></div>`).join('')}</div>
          <div class="row-end">${x.status !== 'done' ? `<button class="btn sm" data-exp-done="${x.id}" type="button">Close test</button>` : ''}<button class="linkbtn danger" data-exp-del="${x.id}" type="button">Delete</button></div>
        </details>`).join('');
    } catch (e) { box.innerHTML = fail(e); }
  }

  return { goal, lab };
}
