// Earn page: Money (YouTube Partner Program tracker + earnings), Media kit, Smart links.
import { fmtCompact, lineChart } from './charts.js';
import { getScope, onScopeChange, scopeLabel } from './scope.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (n == null ? '–' : fmtCompact(Math.round(n)));
const fdate = (ts) => (ts ? new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '–');
const money = (n, cur) => (n == null ? '–' : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: n < 10 ? 2 : 0 }).format(n));
const scopeKey = (s = getScope()) => (s.type === 'brand' ? `brand:${s.id}` : s.type === 'account' ? `account:${s.id}` : 'all');
const TABS = [['money', 'Money'], ['kit', 'Media kit'], ['links', 'Smart links']];
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

export function mountEarn({ api, toast }) {
  const root = $('#tab-earn');
  let tab = store.get('lp.earnTab', 'money');
  let days = 28, currency = store.get('lp.currency', 'USD');
  const q = () => `scope=${encodeURIComponent(scopeKey())}`;
  const loading = (m = 'Loading…') => `<div class="grow-loading"><div class="skeleton" style="height:140px"></div><p class="small muted">${esc(m)}</p></div>`;

  function shell() {
    root.innerHTML = `
      <div class="grow-head"><div><h1>Earn</h1><p class="small muted">Money for ${esc(scopeLabel())}: monetization progress, earnings, sponsorships and links.</p></div></div>
      <nav class="gtabs" aria-label="Earn sections">${TABS.map(([k, l]) => `<button type="button" data-etab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</nav>
      <div id="earnPanel" class="gpanel"></div>`;
    const el = $('#earnPanel', root);
    ({ money: moneyTab, kit: kitTab, links: linksTab })[tab](el);
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-etab]');
    if (b) { tab = b.dataset.etab; store.set('lp.earnTab', tab); shell(); }
  });

  // ---------------- Money ----------------
  async function moneyTab(el, fresh = false) {
    el.innerHTML = loading('Reading YouTube monetization and earnings…');
    const [y, e] = await Promise.all([api(`/api/earn/ypp?${q()}${fresh ? '&fresh=1' : ''}`).catch((x) => ({ error: x.message })), api(`/api/earn/earnings?${q()}&days=${days}&currency=${currency}${fresh ? '&fresh=1' : ''}`).catch((x) => ({ error: x.message }))]);
    const reconnect = [...(y.channels || []), ...(e.channels || [])].some((c) => c.error?.code === 'reconnect');
    el.innerHTML = `
      <div class="row-end tight" style="justify-content:flex-end;margin-bottom:8px"><button class="btn sm" data-act="recheck" type="button">Check again</button></div>
      ${reconnect ? '<p class="notice">Reconnect YouTube in <a href="#accounts" data-goto="accounts">Accounts</a> and tick every permission on Google’s screen, including “View monetary and non-monetary YouTube Analytics reports”. Then tap Check again.</p>' : ''}
      ${y.note ? `<p class="notice">${esc(y.note)}</p>` : ''}
      ${(y.channels || []).map(yppCard).join('')}
      <section class="panel">
        <div class="panel-head"><div><h2>Earnings</h2><p class="small muted">YouTube estimated revenue (ads and Premium), through ${esc(e.dataThrough || '–')}. YouTube data runs 2–3 days behind.</p></div>
          <div class="row-end tight">
            <div class="seg" role="tablist">${[7, 28, 90, 365].map((d) => `<button type="button" data-days="${d}" class="${d === days ? 'active' : ''}">${d === 365 ? '12 mo' : d + 'd'}</button>`).join('')}</div>
            <select id="earnCur" aria-label="Currency">${['USD', 'INR', 'EUR', 'GBP', 'BDT'].map((c) => `<option ${c === currency ? 'selected' : ''}>${c}</option>`).join('')}</select>
          </div></div>
        ${e.error ? `<p class="notice">${esc(e.error)}</p>` : e.note ? `<p class="notice">${esc(e.note)}</p>` : earningsHtml(e)}
      </section>`;
    (e.channels || []).forEach((c, i) => {
      const box = $(`#earnChart${i}`, el);
      if (box && c.daily?.length) lineChart(box, { dates: c.daily.map((d) => d.day), height: 180, caption: 'Daily revenue', series: [{ name: 'Revenue', values: c.daily.map((d) => d.revenue), color: getComputedStyle(document.documentElement).getPropertyValue('--c-youtube').trim() || '#E0452B' }], tickFormat: (v) => money(v, currency), format: (v) => money(v, currency) });
    });
    el.onclick = (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.days) { days = +b.dataset.days; moneyTab(el); }
      if (b.dataset.act === 'recheck') moneyTab(el, true);
    };
    el.onchange = (ev) => { if (ev.target.id === 'earnCur') { currency = ev.target.value; store.set('lp.currency', currency); moneyTab(el); } };
  }
  function yppCard(c) {
    if (c.error) return `<section class="panel"><h2>${esc(c.account)}</h2><p class="notice">${esc(c.error.message)}</p></section>`;
    const m = c.monetization || {};
    if (m.status === 'monetized') return `
      <section class="panel ypp monetized">
        <div class="panel-head"><div><h2>${esc(c.account)}</h2><p class="small muted">In the YouTube Partner Program: YouTube reports revenue for this channel.</p></div><span class="goal-badge ok">Monetized</span></div>
        <div class="rtiles"><div class="rtile"><span>Last 28 days</span><b>${money(m.revenue28, 'USD')}</b><small class="muted">estimated revenue</small></div><div class="rtile"><span>Last 12 months</span><b>${money(m.revenue12m, 'USD')}</b><small class="muted">${num(m.monetizedPlaybacks)} monetized playbacks</small></div></div>
        <p class="small muted">Full numbers, RPM and top-earning videos are in Earnings below.</p>
      </section>`;
    const note = m.status === 'needs-permission' ? '<p class="notice">LaunchPad can’t tell yet whether this channel is monetized. Reconnect YouTube in Accounts and tick every permission, including “View monetary and non-monetary YouTube Analytics reports”.</p>'
      : m.status === 'no-revenue' ? '<p class="small muted">YouTube shows no revenue for this channel in the last 12 months.</p>' : '';
    return `
      <section class="panel ypp">
        <div class="panel-head"><div><h2>${esc(c.account)}: YouTube Partner Program</h2><p class="small muted">Live progress toward YouTube’s requirements. Watch hours count public long videos over the last 12 months; Shorts views count the last 90 days.</p></div></div>
        ${note}
        <div class="ypp-tiers">${c.tiers.map((t) => `
          <div class="tier ${t.eligible ? 'done' : ''}">
            <div class="tier-head"><b>${esc(t.name)}</b><span class="goal-badge ${t.eligible ? 'ok' : ''}">${t.eligible ? 'Eligible: apply in YouTube Studio' : t.eta ? `Around ${fdate(t.eta)}` : 'Not in sight yet'}</span></div>
            <small class="muted">${esc(t.note)}</small>
            ${t.checks.map((k, i) => `${k.or && i > 0 && t.checks[i - 1].or ? '<div class="or">or</div>' : ''}
              <div class="req ${k.ok ? 'ok' : ''}"><span>${esc(k.label)}</span><b>${num(k.have)} / ${num(k.need)}</b>
                <span class="req-bar"><i style="width:${k.have == null ? 0 : Math.min(100, (k.have / k.need) * 100)}%"></i></span></div>`).join('')}
            ${!t.eligible && t.etaDays != null ? `<small class="muted">Fastest path: ${t.faster === 'shorts' ? 'Shorts views' : 'watch hours'} at your current pace.</small>` : ''}
          </div>`).join('')}</div>
        <p class="small muted">Your pace: ${c.perDay.subs >= 0 ? '+' : ''}${c.perDay.subs} subscribers, ${num(c.perDay.shortsViews)} Shorts views and ${c.perDay.watchHours} long-video watch hours a day (last 28 days). Rough dates: YouTube decides eligibility.</p>
      </section>`;
  }
  function earningsHtml(e) {
    const ch = e.channels || [];
    const change = e.prevTotal ? (e.total - e.prevTotal) / e.prevTotal : null;
    return `
      <div class="rtiles">
        <div class="rtile"><span>Estimated revenue</span><b>${money(e.total, e.currency)}</b>${change != null ? `<small class="${change >= 0 ? 'ok-text' : 'bad-text'}">${change >= 0 ? '↑' : '↓'} ${Math.abs(change * 100).toFixed(0)}% vs previous ${e.days} days</small>` : '<small class="muted">–</small>'}</div>
        ${ch.filter((c) => !c.error).map((c) => `<div class="rtile"><span>${esc(c.account)}: RPM</span><b>${money(c.rpm, e.currency)}</b><small class="muted">per 1,000 views · CPM ${money(c.cpm, e.currency)}</small></div>`).join('')}
      </div>
      ${ch.map((c, i) => c.error ? `<p class="small notice">${esc(c.account)}: ${esc(c.error.message)}</p>` : `
        <h3 class="sub">${esc(c.account)} · ${money(c.revenue, e.currency)} from ${num(c.views)} views</h3>
        <div class="chart-box" id="earnChart${i}" style="height:180px"></div>
        ${c.videos?.length ? `<table class="dtable"><thead><tr><th>Video</th><th>Revenue</th><th>Views</th><th>RPM</th></tr></thead><tbody>
          ${c.videos.slice(0, 12).map((v) => `<tr><td data-l="Video"><a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.title)}</a>${v.format ? ` <small class="muted">${esc(v.format)}</small>` : ''}</td><td data-l="Revenue">${money(v.revenue, e.currency)}</td><td data-l="Views">${num(v.views)}</td><td data-l="RPM">${money(v.rpm, e.currency)}</td></tr>`).join('')}</tbody></table>` : '<p class="small muted">No earning videos in this period.</p>'}`).join('')}
      ${e.byTopic?.length ? `<h3 class="sub">Earnings by topic</h3><p class="small muted">Make more of the topics that pay best per view (grouped in Grow → Lab).</p>
        <table class="dtable"><thead><tr><th>Topic</th><th>Videos</th><th>Revenue</th><th>RPM</th></tr></thead><tbody>${e.byTopic.map((t) => `<tr><td data-l="Topic">${esc(t.name)}</td><td data-l="Videos">${t.videos}</td><td data-l="Revenue">${money(t.revenue, e.currency)}</td><td data-l="RPM">${money(t.rpm, e.currency)}</td></tr>`).join('')}</tbody></table>` : '<p class="small muted">Tip: run Analyse in Grow → Lab to see which topics earn the most per view.</p>'}`;
  }

  // ---------------- Media kit ----------------
  async function kitTab(el) {
    el.innerHTML = loading('Building your media kit…');
    let r;
    try { r = await api(`/api/earn/kit?${q()}`); } catch (e) { el.innerHTML = `<p class="notice">${esc(e.message)}</p>`; return; }
    const k = r.kit || {}, p = r.preview;
    el.innerHTML = `
      <div class="grow-cols">
        <section class="panel">
          <h2>${r.url ? 'Your media kit' : 'Create a media kit'}</h2>
          <p class="small muted">A public page with live numbers you can send to brands. It shows totals only, never anything private. ${r.url ? '' : 'Nothing is public until you save.'}</p>
          ${r.url ? `<div class="add-row"><input readonly value="${esc(r.url)}" id="kitUrl" aria-label="Media kit link"><button class="btn" data-act="copy" type="button">Copy</button><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">Open</a></div>` : ''}
          <label class="field"><span>Name</span><input id="kName" value="${esc(k.name || p.name)}"></label>
          <label class="field"><span>Niche line</span><input id="kNiche" value="${esc(k.niche || '')}" placeholder="Space mysteries and science, in Bengali"></label>
          <label class="field"><span>About</span><textarea id="kAbout" rows="3" placeholder="What you make and who watches it">${esc(k.about || '')}</textarea></label>
          <label class="field"><span>Contact for brands</span><input id="kContact" value="${esc(k.contact || '')}" placeholder="email or WhatsApp"></label>
          <div class="niche-row">
            <label class="field"><span>Price per 1,000 views (low–high)</span><div class="add-row" style="margin:0"><input id="kLow" type="number" min="0" value="${k.rates?.perThousandViewsLow ?? 8}"><input id="kHigh" type="number" min="0" value="${k.rates?.perThousandViewsHigh ?? 20}"></div></label>
            <label class="field"><span>Currency</span><select id="kCur">${['USD', 'INR', 'EUR', 'GBP', 'BDT'].map((c) => `<option ${c === (k.currency || 'USD') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
          </div>
          <label class="check"><input type="checkbox" id="kShowPrice" ${k.showPrice ? 'checked' : ''}> Show the price range on the public page</label>
          <p class="small muted">Hide a platform: ${['youtube', 'instagram', 'facebook'].map((pl) => `<label class="check inline"><input type="checkbox" data-hide="${pl}" ${k.hide?.includes(pl) ? 'checked' : ''}> ${pl[0].toUpperCase() + pl.slice(1)}</label>`).join(' ')}</p>
          <p class="error-text" id="kErr" role="alert"></p>
          <div class="row-end">${r.url ? '<button class="linkbtn danger" data-act="unpublish" type="button">Take it down</button>' : ''}<button class="btn primary" data-act="save" type="button">${r.url ? 'Save changes' : 'Publish media kit'}</button></div>
        </section>
        <section class="panel kit-preview">
          <h2>Preview</h2>
          <div class="kp-big"><div><b>${num(p.followers)}</b><span>followers</span></div><div><b>${num(p.views28)}</b><span>views, 28 days</span></div><div><b>${p.engagementRate ?? '–'}%</b><span>engagement</span></div><div><b>${num(p.avgViews)}</b><span>avg views, top posts</span></div></div>
          ${p.platforms.map((pl) => `<div class="fn-row"><span class="fn-name"><span class="pchip ${pl.platform}">${pl.platform[0].toUpperCase() + pl.platform.slice(1)}</span></span><span class="fn-bar"><i class="${pl.platform}" style="width:${Math.max(3, (pl.followers / Math.max(1, p.platforms[0].followers)) * 100)}%"></i></span><span class="fn-num"><b>${num(pl.followers)}</b></span></div>`).join('')}
          ${p.price ? `<div class="kp-price"><span>Suggested price for one sponsored short video</span><b>${money(p.price.low, p.price.currency)}–${money(p.price.high, p.price.currency)}</b><small>From your average ${num(p.avgViews)} views × your price per 1,000 views. A starting point: adjust for your niche and audience.</small></div>` : ''}
        </section>
      </div>`;
    el.onclick = async (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'copy') { try { await navigator.clipboard.writeText($('#kitUrl', el).value); toast('Link copied'); } catch { toast('Copy failed', 'bad'); } return; }
      if (b.dataset.act === 'unpublish') { if (!confirm('Take the media kit down? The link stops working.')) return; await api('/api/earn/kit', { method: 'DELETE', body: { scope: scopeKey() } }); return kitTab(el); }
      if (b.dataset.act === 'save') {
        b.disabled = true;
        try {
          await api('/api/earn/kit', { method: 'POST', body: { scope: scopeKey(), name: $('#kName', el).value, niche: $('#kNiche', el).value, about: $('#kAbout', el).value, contact: $('#kContact', el).value, perThousandViewsLow: +$('#kLow', el).value, perThousandViewsHigh: +$('#kHigh', el).value, currency: $('#kCur', el).value, showPrice: $('#kShowPrice', el).checked, hide: $$('[data-hide]:checked', el).map((x) => x.dataset.hide) } });
          toast('Media kit saved'); kitTab(el);
        } catch (err) { $('#kErr', el).textContent = err.message; b.disabled = false; }
      }
    };
  }

  // ---------------- Smart links ----------------
  async function linksTab(el) {
    el.innerHTML = loading();
    let r;
    try { r = await api(`/api/links?${q()}`); } catch (e) { el.innerHTML = `<p class="notice">${esc(e.message)}</p>`; return; }
    el.innerHTML = `
      <section class="panel">
        <h2>Smart links</h2>
        <p class="small muted">Short links for affiliate products, sponsors, your other channels or a part 2. Put them in captions, bios and first comments; LaunchPad counts the clicks and where they came from.</p>
        <div class="link-new">
          <label class="field"><span>Link to</span><input id="lTarget" placeholder="https://amzn.to/... or https://youtube.com/@yourchannel"></label>
          <label class="field"><span>Label</span><input id="lLabel" placeholder="Telescope affiliate"></label>
          <label class="field"><span>Short name <em class="muted">(optional)</em></span><input id="lCode" placeholder="telescope"></label>
          <button class="btn primary" data-act="create" type="button">Create</button>
        </div>
        <p class="error-text" id="lErr" role="alert"></p>
      </section>
      ${r.links.length ? `<section class="panel"><div class="links">${r.links.map((l) => {
        const max = Math.max(1, ...l.daily);
        return `<div class="lk">
          <div class="lk-main"><b>${esc(l.label || l.code)}</b><button class="linkbtn" data-copy="${esc(r.base + l.code)}" type="button">${esc((r.base + l.code).replace(/^https?:\/\//, ''))}</button><small class="muted">→ ${esc(l.target)}</small></div>
          <div class="lk-stats"><b>${num(l.last28)}</b><small>clicks, 28 days · ${num(l.clicks)} total</small>
            <span class="spark" aria-hidden="true">${l.daily.map((v) => `<i style="height:${Math.max(2, (v / max) * 24)}px"></i>`).join('')}</span>
            <small class="muted">${l.sources.map(([s2, n]) => `${esc(s2)} ${n}`).join(' · ') || 'no clicks yet'}${l.countries.length ? ' · ' + l.countries.map(([c, n]) => `${esc(c)} ${n}`).join(' · ') : ''}</small></div>
          <button class="linkbtn danger" data-del="${esc(l.code)}" type="button">Delete</button>
        </div>`;
      }).join('')}</div></section>` : ''}`;
    el.onclick = async (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.copy) { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Link copied'); } catch { toast('Copy failed', 'bad'); } return; }
      if (b.dataset.del) { if (!confirm('Delete this link? Anyone who taps it will see “link doesn’t exist”.')) return; await api(`/api/links/${b.dataset.del}`, { method: 'DELETE' }); return linksTab(el); }
      if (b.dataset.act === 'create') {
        b.disabled = true;
        try { const x = await api('/api/links', { method: 'POST', body: { target: $('#lTarget', el).value, label: $('#lLabel', el).value, code: $('#lCode', el).value, scope: scopeKey() } }); try { await navigator.clipboard.writeText(x.url); toast('Created and copied'); } catch { toast('Created'); } linksTab(el); }
        catch (err) { $('#lErr', el).textContent = err.message; b.disabled = false; }
      }
    };
  }

  let last = null;
  onScopeChange(() => { if (!root.classList.contains('hidden')) shell(); else last = null; });
  return { load() { const k = scopeKey(); if (k !== last || !root.innerHTML) { last = k; shell(); } } };
}
