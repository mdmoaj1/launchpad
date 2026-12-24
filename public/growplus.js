// Grow sub-pages: Winners, Calendar (streak, goals, best times, autopilot), Scripts, Competitors, Comments, Keywords, Report.
import { fmtCompact } from './charts.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLAT = { youtube: ['YouTube', 'YT'], facebook: ['Facebook', 'FB'], instagram: ['Instagram', 'IG'] };
const pchip = (p) => `<span class="pchip ${p}">${PLAT[p]?.[0] || esc(p)}</span>`;
const ago = (ts) => {
  const h = (Date.now() - new Date(ts).getTime()) / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
  if (h < 48) return `${Math.round(h)} h ago`;
  return `${Math.round(h / 24)} d ago`;
};
const hourLabel = (h) => new Date(2000, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' });
const fmtSlot = (ts, tz) => new Date(ts).toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtLocal = (ts) => new Date(ts).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const ratioBadge = (r) => `<span class="ratio ${r >= 1.5 ? 'up' : r < 0.7 ? 'down' : ''}">${r >= 10 ? Math.round(r) : r.toFixed(1)}× typical</span>`;
const copy = async (text, toast) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy failed: select the text and copy it', 'bad'); } };
function md(s) {
  // Tiny, safe markdown: escape first, then bold, lists and line breaks
  const lines = esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s.,;:!?)]|$)/g, '$1<i>$2</i>').split('\n');
  let html = '', list = null;
  for (const l of lines) {
    const ul = l.match(/^\s*[-*•]\s+(.*)/), ol = l.match(/^\s*\d+[.)]\s+(.*)/);
    const kind = ul ? 'ul' : ol ? 'ol' : null;
    if (kind !== list) { if (list) html += `</${list}>`; if (kind) html += `<${kind}>`; list = kind; }
    if (kind) html += `<li>${(ul || ol)[1]}</li>`;
    else if (l.trim()) html += `<p>${l}</p>`;
  }
  if (list) html += `</${list}>`;
  return html;
}
export { md, esc };

export function makePanels({ api, toast, useIdea, scopeKey, getIdeas, refreshIdeas, gotoTab }) {
  const P = {};
  const q = () => `scope=${encodeURIComponent(scopeKey())}`;
  const loading = (msg = 'Loading…') => `<div class="grow-loading"><div class="skeleton" style="height:120px"></div><p class="small muted">${esc(msg)}</p></div>`;
  const fail = (e) => `<p class="notice">${esc(e.message || e)}</p>`;

  // ---------- Winners ----------
  P.winners = async (el, fresh = false) => {
    el.innerHTML = loading('Comparing every recent post with your usual numbers…');
    let w;
    try { w = await api(`/api/grow/winners?${q()}${fresh ? '&fresh=1' : ''}`); } catch (e) { el.innerHTML = fail(e); return; }
    const row = (x, big = false) => `
      <article class="win ${big ? 'big' : ''}">
        <a class="bo-thumb ${x.format === 'Short' || x.format === 'Reel' ? 'short' : ''}" href="${esc(x.url)}" target="_blank" rel="noopener" style="background-image:url('${esc(x.thumb || '')}')"><em>${esc(x.format || '')}</em></a>
        <div class="win-body">
          <b class="win-title">${esc(x.title)}</b>
          <small class="muted">${pchip(x.platform)} ${esc(x.account)} · ${ago(x.published)}${x.checkpoint ? ` · <b>${x.checkpoint} check</b>` : ''}</small>
          <div class="win-stats">${ratioBadge(x.ratio)}<span><b>${fmtCompact(x.views)}</b> ${x.metric === 'views' ? 'views' : 'interactions'}</span><span class="muted">typical ${fmtCompact(x.typical)}</span></div>
          ${big ? `<div class="win-actions">
            <button class="btn primary sm" data-followup="${esc(x.id)}" type="button">Write a follow-up</button>
            ${x.repost?.accounts?.length ? `<button class="btn sm" data-repost="${esc(x.id)}" type="button">Re-post to other accounts</button>` : `<button class="btn sm" data-republish="${esc(x.id)}" type="button">Re-post via Publish</button>`}
          </div><div class="repost-box hidden" id="rp-${esc(x.id)}"></div>` : ''}
        </div>
      </article>`;
    el.innerHTML = `
      <div class="sec-head"><div><h2>Winners</h2><p class="small muted">Posts from the last 21 days compared with that account’s typical post of the same format. Double down on anything 1.5× or more.</p></div>
        <button class="btn sm" data-act="wfresh" type="button">Check again</button></div>
      ${w.winners.length ? `<div class="wins">${w.winners.map((x) => row(x, true)).join('')}</div>` : `<p class="notice">No clear winners yet among ${w.checked} recent posts. Keep posting: a winner shows up here as soon as one beats your usual by 1.5×.</p>`}
      ${w.fresh.length ? `<h3 class="sub">24-hour and 72-hour checks</h3><p class="small muted">How your newest posts are doing so far. Below 0.7× after 72 hours usually means the hook or topic missed.</p><div class="wins compact">${w.fresh.map((x) => row(x)).join('')}</div>` : ''}`;
    const byId = Object.fromEntries([...w.fresh, ...w.winners].map((x) => [x.id, x])); // winners (with re-post info) win
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'wfresh') return P.winners(el, true);
      const x = byId[b.dataset.followup || b.dataset.repost || b.dataset.republish || b.dataset.sendRepost];
      if (b.dataset.followup && x) return gotoTab('scripts', { title: `Follow-up to: ${x.title}`, angle: `Our post "${x.title}" did ${x.ratio}× our usual. Make a part 2 or a closely related story that hooks the same audience.`, format: x.format === 'Video' ? 'long' : 'short' });
      if (b.dataset.republish && x) return useIdea({ title: x.title, format: x.format === 'Video' ? 'long' : 'short' });
      if (b.dataset.repost && x) {
        const box = $(`#rp-${CSS.escape(x.id)}`, el);
        box.classList.toggle('hidden');
        box.innerHTML = `<p class="small">Re-post the same file to:</p><div class="chips">${x.repost.accounts.map((a) => `<label class="chip"><input type="checkbox" value="${esc(a.id)}" checked> ${pchip(a.platform)} ${esc(a.name)}</label>`).join('')}</div>
          <div class="row-end"><button class="btn primary sm" data-send-repost="${esc(x.id)}" type="button">Post now</button></div>`;
        return;
      }
      if (b.dataset.sendRepost && x) {
        const ids = $$(`#rp-${CSS.escape(x.id)} input:checked`, el).map((i) => i.value);
        if (!ids.length) return toast('Pick at least one account', 'bad');
        b.disabled = true;
        try { await api('/api/grow/repost', { method: 'POST', body: { postId: x.repost.postId, accounts: ids } }); toast('Queued. It goes out within a minute: see Queue.'); $(`#rp-${CSS.escape(x.id)}`, el).classList.add('hidden'); }
        catch (err) { toast(err.message, 'bad'); b.disabled = false; }
      }
    };
  };

  // ---------- Calendar: streak, goals, best times, autopilot ----------
  P.calendar = async (el) => {
    el.innerHTML = loading();
    let r, cal;
    try { [r, cal] = await Promise.all([api(`/api/grow/rhythm?${q()}`), api(`/api/grow/calendar?${q()}`)]); } catch (e) { el.innerHTML = fail(e); return; }
    const s = r.streak, t = r.bestTimes, tz = t.tz;
    const ideas = getIdeas().filter((i) => i.status !== 'posted');
    const days = {};
    for (const slot of cal.slots) (days[new Date(slot.at).toLocaleDateString('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' })] ||= []).push(slot);
    const maxHeat = Math.max(1, ...s.last28.map((d) => d.posts));
    el.innerHTML = `
      <section class="rhythm">
        <div class="streak"><b>${s.streak}</b><span>day posting streak${s.postedToday ? '' : '<small>Post today to keep it going</small>'}</span></div>
        <div class="goals">
          ${Object.entries(s.goals).map(([p, goal]) => { const done = s.last7[p] || 0; return `
            <div class="goal"><div class="goal-top">${pchip(p)}<span><b>${done}</b> / <input type="number" min="0" max="35" value="${goal}" data-goal="${p}" aria-label="${PLAT[p][0]} posts per week"> this week</span></div>
            <span class="goal-bar"><i style="width:${Math.min(100, goal ? (done / goal) * 100 : 0)}%" class="${done >= goal ? 'done' : ''}"></i></span></div>`; }).join('')}
          <button class="linkbtn" data-act="saveGoals" type="button">Save goals</button>
        </div>
        <div class="heat" aria-label="Posts per day, last 28 days">${s.last28.map((d) => `<i title="${d.date}: ${d.posts} post${d.posts === 1 ? '' : 's'}" style="opacity:${d.posts ? 0.35 + 0.65 * (d.posts / maxHeat) : 1}" class="${d.posts ? 'on' : ''}"></i>`).join('')}</div>
      </section>
      <section class="panel">
        <h2>Best time to post</h2>
        <p class="small muted">${t.source === 'your-posts' ? `From ${t.samples} of your own posts, in ${esc(tz.replace('_', ' '))} time (your audience’s first country).` : `Not enough of your own posts yet (${t.samples}), so these are widely used short-form slots in ${esc(tz.replace('_', ' '))} time. They switch to your own data automatically.`}</p>
        <div class="times">${t.hours.map((h) => `<div class="time"><b>${hourLabel(h.hour)}</b>${h.lift ? `<small>${h.lift}× your usual views</small>` : '<small>general guidance</small>'}</div>`).join('')}</div>
        ${t.days?.length ? `<p class="small muted">Best days: ${t.days.slice(0, 3).map((d) => `${esc(d.day)} (${d.lift}×)`).join(', ')}${t.worst?.length ? ` · Weakest hours: ${t.worst.map((h) => hourLabel(h.hour)).join(', ')}` : ''}</p>` : ''}
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>Next 7 days</h2><p class="small muted">Autopilot adds posting slots from your weekly goals at your best times and fills them with your saved ideas, best potential first. Times are ${esc(tz.replace('_', ' '))}; your own time is shown under each.</p></div>
          <button class="btn primary sm" data-act="autopilot" type="button">Autopilot: fill my week</button></div>
        ${cal.slots.length ? Object.entries(days).map(([day, list]) => `
          <div class="cal-day"><h3>${esc(day)}</h3>${list.map((slot) => `
            <div class="slot ${slot.ideaId ? 'filled' : ''} ${slot.done ? 'done' : ''}">
              <span class="slot-time"><b>${new Date(slot.at).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}</b><small>${fmtLocal(slot.at)} yours</small></span>
              ${pchip(slot.platform)}
              <span class="slot-idea">${slot.ideaId ? esc(slot.title) : `<select data-assign="${slot.id}" aria-label="Pick an idea"><option value="">Empty: pick a saved idea</option>${ideas.map((i) => `<option value="${esc(i.id)}">${esc(i.title)}</option>`).join('')}</select>`}</span>
              <span class="slot-actions">${slot.ideaId ? `<button class="btn sm primary" data-make="${slot.id}" type="button">Make it</button><button class="linkbtn" data-clear="${slot.id}" type="button">Clear</button>` : ''}<button class="linkbtn danger" data-remove-slot="${slot.id}" type="button" aria-label="Remove slot">Remove</button></span>
            </div>`).join('')}</div>`).join('') : '<p class="notice">No slots yet. Tap Autopilot to plan your week, then save ideas on the Plan tab to fill it.</p>'}
        ${cal.slots.length && !ideas.length ? '<p class="small muted">Save ideas from the Plan tab and run Autopilot again to fill empty slots.</p>' : ''}
      </section>`;
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      try {
        if (b.dataset.act === 'saveGoals') {
          const goals = Object.fromEntries($$('[data-goal]', el).map((i) => [i.dataset.goal, +i.value]));
          await api('/api/grow/goals', { method: 'POST', body: { scope: scopeKey(), goals } }); toast('Goals saved'); return P.calendar(el);
        }
        if (b.dataset.act === 'autopilot') {
          b.disabled = true; b.textContent = 'Planning…';
          const res = await api('/api/grow/calendar', { method: 'POST', body: { scope: scopeKey() } });
          toast(res.added ? `Added ${res.added} slots${res.ideasLeft >= 0 ? '' : ''}` : 'Your week is already planned'); return P.calendar(el);
        }
        if (b.dataset.make) {
          const slot = cal.slots.find((x) => x.id === b.dataset.make);
          const idea = getIdeas().find((i) => i.id === slot?.ideaId) || { title: slot?.title };
          await api(`/api/grow/calendar/${slot.id}`, { method: 'PATCH', body: { scope: scopeKey(), done: true } });
          return useIdea({ ...idea, scheduledAt: slot.at, caption: idea.script?.hook || idea.hook });
        }
        if (b.dataset.clear) { await api(`/api/grow/calendar/${b.dataset.clear}`, { method: 'PATCH', body: { scope: scopeKey(), ideaId: null } }); return P.calendar(el); }
        if (b.dataset.removeSlot) { await api(`/api/grow/calendar/${b.dataset.removeSlot}`, { method: 'DELETE', body: { scope: scopeKey() } }); return P.calendar(el); }
      } catch (err) { toast(err.message, 'bad'); b.disabled = false; }
    };
    el.onchange = async (e) => {
      const s2 = e.target.closest('[data-assign]'); if (!s2 || !s2.value) return;
      try { await api(`/api/grow/calendar/${s2.dataset.assign}`, { method: 'PATCH', body: { scope: scopeKey(), ideaId: s2.value } }); P.calendar(el); } catch (err) { toast(err.message, 'bad'); }
    };
  };

  // ---------- Scripts ----------
  let scriptDraft = null, lastScript = null;
  P.scripts = async (el, prefill) => {
    if (prefill) scriptDraft = prefill;
    const d = scriptDraft || {};
    const saved = getIdeas().filter((i) => i.script);
    el.innerHTML = `
      <section class="panel">
        <h2>Script writer</h2>
        <p class="small muted">Turns an idea into a narration script with a 10-second hook, a beat every few seconds, visuals and sound cues. The voiceover block is ready to paste into your voice tool.</p>
        <label class="field"><span>Title or topic</span><textarea id="scTopic" rows="3" placeholder="The comet from another star that's passing us right now">${esc([d.title, d.angle].filter(Boolean).join('\n'))}</textarea></label>
        ${d.hook ? `<input type="hidden" id="scHook" value="${esc(d.hook)}">` : ''}
        <div class="niche-row">
          <label class="field"><span>Format</span><div class="seg" id="scFormat"><button type="button" data-f="short" class="${d.format !== 'long' ? 'active' : ''}">Short / Reel</button><button type="button" data-f="long" class="${d.format === 'long' ? 'active' : ''}">Long video</button></div></label>
          <label class="field"><span>Length in seconds</span><input id="scSecs" type="number" min="15" max="1200" value="${d.format === 'long' ? 480 : 45}"></label>
        </div>
        <p class="error-text" id="scErr" role="alert"></p>
        <div class="row-end"><button class="btn primary" data-act="write" type="button">Write script</button></div>
      </section>
      <div id="scOut">${lastScript ? scriptHtml(lastScript) : ''}</div>
      ${saved.length ? `<h3 class="sub">Scripts on your saved ideas</h3><div class="saved-scripts">${saved.map((i) => `<button class="chip" data-show-script="${esc(i.id)}" type="button">${esc(i.title)}</button>`).join('')}</div>` : ''}`;
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.f) { $$('#scFormat button', el).forEach((x) => x.classList.toggle('active', x === b)); $('#scSecs', el).value = b.dataset.f === 'long' ? 480 : 45; return; }
      if (b.dataset.showScript) { const i = getIdeas().find((x) => x.id === b.dataset.showScript); lastScript = i.script; $('#scOut', el).innerHTML = scriptHtml(i.script); return; }
      if (b.dataset.act === 'copyVo') return copy(lastScript.voiceover, toast);
      if (b.dataset.act === 'copyAll') return copy(scriptText(lastScript), toast);
      if (b.dataset.act === 'publish') return useIdea({ title: lastScript.title, format: lastScript.format, caption: `${lastScript.hook}\n\n${lastScript.hashtags.join(' ')}`.trim() });
      if (b.dataset.act === 'write') {
        const topic = $('#scTopic', el).value.trim();
        if (!topic) return ($('#scErr', el).textContent = 'Give the script a title or topic.');
        const format = $('#scFormat .active', el)?.dataset.f || 'short';
        b.disabled = true; b.textContent = 'Writing…'; $('#scErr', el).textContent = '';
        try {
          const [title, ...rest] = topic.split('\n');
          const r = await api('/api/grow/script', { method: 'POST', body: { scope: scopeKey(), title, angle: rest.join(' '), hook: $('#scHook', el)?.value, format, seconds: +$('#scSecs', el).value, ideaId: d.ideaId } });
          lastScript = r.script; scriptDraft = null;
          if (d.ideaId) refreshIdeas();
          $('#scOut', el).innerHTML = scriptHtml(r.script);
          $('#scOut', el).scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (err) { $('#scErr', el).textContent = err.message; }
        b.disabled = false; b.textContent = 'Write script';
      }
    };
  };
  const scriptText = (s) => [s.title, '', `HOOK: ${s.hook}`, '', ...s.beats.map((x) => `[${x.time}] ${x.voice}\n  Visual: ${x.visual}\n  Sound: ${x.sound}`), '', `Ending: ${s.ending}`, `Music: ${s.music}`, '', s.hashtags.join(' ')].join('\n');
  function scriptHtml(s) {
    return `
      <section class="panel script">
        <div class="panel-head"><div><h2>${esc(s.title)}</h2><p class="small muted">${s.format === 'long' ? 'Long video' : 'Short / Reel'} · about ${s.seconds} seconds · ${esc(s.language)}</p></div>
          <div class="row-end tight"><button class="btn sm" data-act="copyVo" type="button">Copy voiceover</button><button class="btn sm" data-act="copyAll" type="button">Copy all</button><button class="btn sm primary" data-act="publish" type="button">Use in Publish</button></div></div>
        <p class="hook"><span>First 10 seconds</span>${esc(s.hook)}</p>
        <table class="beats"><thead><tr><th>Time</th><th>Voice</th><th>On screen</th><th>Sound</th></tr></thead><tbody>
          ${s.beats.map((x) => `<tr><td data-l="Time">${esc(x.time)}</td><td data-l="Voice">${esc(x.voice)}</td><td data-l="On screen" class="muted">${esc(x.visual)}</td><td data-l="Sound" class="muted">${esc(x.sound)}</td></tr>`).join('')}
        </tbody></table>
        ${s.ending ? `<p class="small"><b>Ending:</b> ${esc(s.ending)}</p>` : ''}
        ${s.music ? `<p class="small"><b>Music:</b> ${esc(s.music)}</p>` : ''}
        ${s.retentionTips?.length ? `<ul class="tips">${s.retentionTips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${s.hashtags?.length ? `<p class="small muted">${s.hashtags.map(esc).join(' ')}</p>` : ''}
        <details class="vo"><summary>Voiceover text only</summary><p>${esc(s.voiceover)}</p></details>
      </section>`;
  }

  // ---------- Competitors ----------
  P.competitors = async (el, fresh = false) => {
    el.innerHTML = loading('Checking the channels you watch…');
    let c;
    try { c = await api(`/api/grow/competitors?${q()}${fresh ? '&fresh=1' : ''}`); } catch (e) { el.innerHTML = fail(e); return; }
    el.innerHTML = `
      <section class="panel">
        <h2>Competitor watch</h2>
        <p class="small muted">Add up to 10 YouTube channels in your niche. When one of their videos does 2× their usual or more, it shows up here so you can make your own take fast.</p>
        <div class="add-row"><input id="compIn" placeholder="youtube.com/@channel, @handle or channel ID" aria-label="Channel to watch"><button class="btn primary" data-act="add" type="button">Watch</button></div>
        <p class="error-text" id="compErr" role="alert"></p>
        ${c.note ? `<p class="small notice">${esc(c.note)}</p>` : ''}
      </section>
      ${c.alerts?.length ? `<section class="panel"><div class="panel-head"><div><h2>Taking off right now</h2><p class="small muted">${c.fetchedAt ? `Checked ${ago(c.fetchedAt)}. ` : ''}Model the idea, never copy it.</p></div><button class="btn sm" data-act="fresh" type="button">Check now</button></div>
        <div class="bo-list">${c.alerts.map((v) => `
          <div class="bo"><a class="bo-thumb ${v.format === 'Short' ? 'short' : ''}" href="${esc(v.url)}" target="_blank" rel="noopener" style="background-image:url('${esc(v.thumb || '')}')"><em>${esc(v.format)}</em></a>
            <span class="bo-txt"><b>${esc(v.title)}</b><small>${esc(v.channel)} · ${ago(v.published)}</small>
              <span class="bo-stats">${ratioBadge(v.ratio)}<span><b>${fmtCompact(v.views)}</b> views</span><span>typical ${fmtCompact(v.typical)}</span></span>
              <span><button class="linkbtn" data-take="${esc(v.id)}" type="button">Write my take</button></span></span></div>`).join('')}</div></section>` : ''}
      ${c.channels.length ? `<section class="panel"><h2>Channels you watch</h2><div class="comp-list">${c.channels.map((ch) => `
        <div class="comp"><span class="avatar" style="background-image:url('${esc(ch.thumb || '')}')"></span>
          <span class="comp-txt"><b>${esc(ch.title)}</b><small class="muted">${ch.subs != null ? `${fmtCompact(ch.subs)} subscribers` : 'Subscribers hidden'}${ch.typical ? ` · typical ${fmtCompact(ch.typical)} views` : ''}${ch.perWeek != null ? ` · ${ch.perWeek} uploads a week` : ''}${ch.lastUpload ? ` · last ${ago(ch.lastUpload)}` : ''}</small>${ch.error ? `<small class="bad-text">${esc(ch.error)}</small>` : ''}</span>
          <button class="linkbtn danger" data-unwatch="${esc(ch.id)}" type="button">Remove</button></div>`).join('')}</div></section>` : ''}`;
    const alerts = Object.fromEntries((c.alerts || []).map((v) => [v.id, v]));
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'fresh') return P.competitors(el, true);
      if (b.dataset.take) { const v = alerts[b.dataset.take]; return gotoTab('scripts', { title: `My take on: ${v.title}`, angle: `${v.channel}'s video got ${v.ratio}× their usual views. Make an original video on the same topic with a stronger hook and a new angle; don't copy their structure.`, format: v.format === 'Short' ? 'short' : 'long' }); }
      if (b.dataset.unwatch) { try { await api(`/api/grow/competitors/${b.dataset.unwatch}?${q()}`, { method: 'DELETE', body: { scope: scopeKey() } }); P.competitors(el); } catch (err) { toast(err.message, 'bad'); } return; }
      if (b.dataset.act === 'add') {
        const v = $('#compIn', el).value.trim(); if (!v) return;
        b.disabled = true;
        try { await api('/api/grow/competitors', { method: 'POST', body: { scope: scopeKey(), channel: v } }); toast('Watching'); P.competitors(el, true); }
        catch (err) { $('#compErr', el).textContent = err.message; b.disabled = false; }
      }
    };
    $('#compIn', el)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('[data-act="add"]', el).click(); });
  };

  // ---------- Comments ----------
  const drafts = {};
  P.comments = async (el, fresh = false) => {
    el.innerHTML = loading('Collecting unanswered comments…');
    let box;
    try { box = await api(`/api/inbox?${q()}${fresh ? '&fresh=1' : ''}`); } catch (e) { el.innerHTML = fail(e); return; }
    el.innerHTML = `
      <div class="sec-head"><div><h2>Comments</h2><p class="small muted">Newest comments you haven’t answered yet. Replying in the first hours lifts a post’s reach. Nothing is sent until you press Send.</p></div>
        <div class="row-end tight"><button class="btn sm" data-act="refresh" type="button">Refresh</button><button class="btn sm primary" data-act="draft" type="button" ${box.items.length ? '' : 'disabled'}>Draft replies with AI</button></div></div>
      ${box.notes?.length ? `<details class="notice"><summary>${box.notes.length > 1 ? `${box.notes.length} accounts need` : '1 account needs'} a permission to show comments</summary><ul class="small">${box.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}
      ${box.items.length ? `<div class="inbox">${box.items.map((c) => `
        <article class="cmt" data-c="${esc(c.id)}">
          <div class="cmt-top"><b>${esc(c.author)}</b>${pchip(c.platform)}<small class="muted">${esc(c.account)} · ${ago(c.published)}${c.likes ? ` · ${c.likes} likes` : ''}</small><a class="linkbtn" href="${esc(c.url)}" target="_blank" rel="noopener">Open</a></div>
          <p>${esc(c.text)}</p>
          ${c.on && c.platform !== 'youtube' ? `<small class="muted">On: ${esc(c.on)}</small>` : ''}
          <div class="cmt-reply"><textarea rows="2" aria-label="Reply to ${esc(c.author)}" placeholder="Write a reply">${esc(drafts[c.id] || '')}</textarea><button class="btn primary sm" data-send="${esc(c.id)}" type="button">Send</button></div>
        </article>`).join('')}</div>` : '<p class="notice">You’re all caught up: no unanswered comments.</p>'}`;
    const byId = Object.fromEntries(box.items.map((c) => [c.id, c]));
    el.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'refresh') return P.comments(el, true);
      if (b.dataset.act === 'draft') {
        const todo = box.items.filter((c) => !drafts[c.id]).slice(0, 12);
        if (!todo.length) return toast('Every comment here already has a draft');
        b.disabled = true; b.textContent = 'Drafting…';
        try {
          const r = await api('/api/inbox/drafts', { method: 'POST', body: { scope: scopeKey(), items: todo } });
          for (const x of r.replies) { drafts[x.id] = x.reply; const ta = $(`[data-c="${CSS.escape(x.id)}"] textarea`, el); if (ta && !ta.value) ta.value = x.reply; }
          toast('Drafts added: read and edit before sending');
        } catch (err) { toast(err.message, 'bad'); }
        b.disabled = false; b.textContent = 'Draft replies with AI';
        return;
      }
      if (b.dataset.send) {
        const c = byId[b.dataset.send];
        const card = $(`[data-c="${CSS.escape(c.id)}"]`, el);
        const text = $('textarea', card).value.trim();
        if (!text) return toast('Write a reply first', 'bad');
        b.disabled = true; b.textContent = 'Sending…';
        try { await api('/api/inbox/reply', { method: 'POST', body: { scope: scopeKey(), accountId: c.accountId, commentId: c.id, platform: c.platform, text } }); card.classList.add('sent'); card.innerHTML = `<p class="small ok-text">Replied to ${esc(c.author)}.</p>`; delete drafts[c.id]; }
        catch (err) { toast(err.message, 'bad'); b.disabled = false; b.textContent = 'Send'; }
      }
    };
  };

  // ---------- Keywords ----------
  let kwQuery = '';
  P.keywords = async (el, qq) => {
    if (qq != null) kwQuery = qq;
    el.innerHTML = `
      <section class="panel"><h2>Keywords and hashtags</h2>
        <p class="small muted">What people type into YouTube search around your topic, plus the tags and hashtags that breakout videos in your niche actually use. Tap any chip to copy it.</p>
        <div class="add-row"><input id="kwIn" value="${esc(kwQuery)}" placeholder="Topic (your first niche keyword if empty)" aria-label="Topic"><button class="btn primary" data-act="find" type="button">Find</button></div></section>
      <div id="kwOut">${loading('Asking YouTube search…')}</div>`;
    const run = async () => {
      try {
        const r = await api(`/api/grow/keywords?${q()}&q=${encodeURIComponent(kwQuery)}`);
        if (!kwQuery) $('#kwIn', el).value = r.q;
        const chips = (list, key, count) => list.length ? `<div class="chips">${list.map((x) => `<button class="chip" data-copy="${esc(x[key])}" type="button">${esc(x[key])}${count && x.n > 1 ? ` <small class="muted">${x.n}</small>` : ''}</button>`).join('')}</div>` : '<p class="small muted">Nothing found.</p>';
        $('#kwOut', el).innerHTML = `
          <section class="panel"><h2>Questions people search</h2><p class="small muted">Answer these in titles and hooks.</p>${chips(r.questions, 'phrase')}</section>
          <div class="grow-cols">
            <section class="panel"><h2>Search suggestions for “${esc(r.q)}”</h2>${chips(r.suggestions.slice(0, 40), 'phrase')}</section>
            <section class="panel"><h2>Tags breakout videos use</h2><p class="small muted">From ${r.fromVideos} breakout videos in your niche. Number = how many use it.</p>${chips(r.tags, 'tag', true)}
              <h3 class="sub">Hashtags</h3>${chips(r.hashtags, 'tag', true)}</section>
          </div>`;
      } catch (e) { $('#kwOut', el).innerHTML = fail(e); }
    };
    el.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.copy) return copy(b.dataset.copy, toast);
      if (b.dataset.act === 'find') { kwQuery = $('#kwIn', el).value.trim(); $('#kwOut', el).innerHTML = loading('Asking YouTube search…'); run(); }
    };
    $('#kwIn', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('[data-act="find"]', el).click(); });
    run();
  };

  // ---------- Weekly report ----------
  P.report = async (el, fresh = false) => {
    el.innerHTML = loading(fresh ? 'Building this week’s report…' : 'Loading your weekly report…');
    let r;
    try { r = await api(`/api/grow/report?${q()}${fresh ? '&fresh=1' : ''}`); } catch (e) { el.innerHTML = fail(e); return; }
    const k = r.kpis || {};
    const tile = (label, v) => {
      const cur = v?.value, prev = v?.prev;
      const ch = cur != null && prev ? (cur - prev) / prev : null;
      return `<div class="rtile"><span>${label}</span><b>${fmtCompact(cur)}</b>${ch != null ? `<small class="${ch >= 0 ? 'ok-text' : 'bad-text'}">${ch >= 0 ? '↑' : '↓'} ${Math.abs(ch * 100).toFixed(0)}% vs last week</small>` : '<small class="muted">–</small>'}</div>`;
    };
    el.innerHTML = `
      <section class="report">
        <div class="panel-head"><div><h2>Weekly report</h2><p class="small muted">${esc(r.period || '')} · made ${ago(r.generatedAt)}. A new one is made every Monday at 9:00 India time.</p></div><button class="btn sm" data-act="rebuild" type="button">Rebuild now</button></div>
        ${r.headline ? `<p class="report-head">${esc(r.headline)}</p>` : ''}
        ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
        <div class="rtiles">${tile('Views', k.views)}${tile('New followers', k.newFollowers)}${tile('Engagements', k.engagements)}${k.watchMinutes?.value != null ? tile('Watch minutes', k.watchMinutes) : ''}</div>
        <div class="grow-cols">
          <section class="panel"><h2>Accounts this week</h2><table class="dtable"><thead><tr><th>Account</th><th>Views</th><th>Last week</th><th>New followers</th></tr></thead><tbody>
            ${(r.accounts || []).map((a) => `<tr><td data-l="Account">${pchip(a.platform)} ${esc(a.name)}</td><td data-l="Views">${fmtCompact(a.views)}</td><td data-l="Last week">${fmtCompact(a.prevViews)}</td><td data-l="New followers">${fmtCompact(a.newFollowers)}</td></tr>`).join('')}</tbody></table></section>
          <section class="panel"><h2>Highlights</h2>
            <p class="small"><b>Posting streak:</b> ${r.streak?.days ?? 0} days · this week ${Object.entries(r.streak?.last7 || {}).map(([p, n]) => `${PLAT[p][0]} ${n}/${r.streak.goals?.[p] ?? '–'}`).join(', ') || 'no posts'}</p>
            ${r.winners?.length ? `<p class="small"><b>Winners:</b></p><ul class="small">${r.winners.map((w) => `<li><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.title)}</a> (${esc(w.account)}, ${w.ratio}× typical)</li>`).join('')}</ul>` : ''}
            ${r.competitorAlerts?.length ? `<p class="small"><b>Competitors taking off:</b></p><ul class="small">${r.competitorAlerts.map((w) => `<li><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.title)}</a> (${esc(w.channel)}, ${w.ratio}×)</li>`).join('')}</ul>` : ''}
            ${r.moves?.length ? `<p class="small"><b>Focus next week:</b></p><ol class="small">${r.moves.map((m) => `<li>${esc(m.title)}</li>`).join('')}</ol>` : ''}
          </section>
        </div>
      </section>`;
    el.onclick = (e) => { if (e.target.closest('[data-act="rebuild"]')) P.report(el, true); };
  };

  return P;
}
