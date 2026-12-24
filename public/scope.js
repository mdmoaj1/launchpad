// Brand / account switcher shown in the top bar. Everything in the app follows the selected scope.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLAT = { youtube: ['YouTube', 'YT'], facebook: ['Facebook', 'FB'], instagram: ['Instagram', 'IG'] };
const compact = (n) => (n == null ? '' : new Intl.NumberFormat('en-US', { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n));

const listeners = new Set();
let accounts = [], brands = [], followers = {};
let scope = (() => { try { return JSON.parse(localStorage.getItem('lp.scope')) || { type: 'all' }; } catch { return { type: 'all' }; } })();

export const getScope = () => scope;
export const onScopeChange = (fn) => listeners.add(fn);
export const getBrandsList = () => brands;
export const getAccountsList = () => accounts;

/** Account ids in the current scope (null = all). */
export function scopeAccountIds(s = scope) {
  if (s.type === 'brand') return accounts.filter((a) => a.meta?.brandId === s.id).map((a) => a.id);
  if (s.type === 'account') return [s.id];
  return null;
}
export function scopeLabel(s = scope) {
  if (s.type === 'brand') return brands.find((b) => b.id === s.id)?.name || 'Brand';
  if (s.type === 'account') return accounts.find((a) => a.id === s.id)?.name || 'Account';
  return 'All accounts';
}
export const scopeAccount = (s = scope) => (s.type === 'account' ? accounts.find((a) => a.id === s.id) : null);

export function setScope(next, silent = false) {
  scope = next;
  try { localStorage.setItem('lp.scope', JSON.stringify(scope)); } catch {}
  renderButton();
  if (!silent) listeners.forEach((fn) => fn(scope));
}

export function setScopeData(nextAccounts, nextBrands, nextFollowers) {
  accounts = nextAccounts || accounts;
  brands = nextBrands || brands;
  if (nextFollowers) followers = { ...followers, ...nextFollowers };
  // Drop a scope that no longer exists
  if ((scope.type === 'brand' && !brands.some((b) => b.id === scope.id)) || (scope.type === 'account' && !accounts.some((a) => a.id === scope.id))) setScope({ type: 'all' }, true);
  renderButton();
  if (!$('#scopePanel').classList.contains('hidden')) renderPanel();
}

const av = (a, size = '') => `<span class="avatar ${size}" style="${a.avatar ? `background-image:url('${esc(a.avatar)}')` : ''}"><span class="pbadge ${a.platform}">${PLAT[a.platform][1]}</span></span>`;
function stack(list) {
  if (!list.length) return '<span class="avatar"></span>';
  return `<span class="stack">${list.slice(0, 3).map((a) => `<span class="s-av" style="${a.avatar ? `background-image:url('${esc(a.avatar)}')` : ''}"><i class="dot ${a.platform}"></i></span>`).join('')}</span>`;
}

function renderButton() {
  const btn = $('#scopeBtn');
  if (!btn) return;
  const list = scope.type === 'all' ? accounts : accounts.filter((a) => (scopeAccountIds() || []).includes(a.id));
  const acc = scopeAccount();
  btn.innerHTML = `${acc ? av(acc, 'sm') : stack(list)}<span class="scope-name">${esc(scopeLabel())}</span><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
}

function renderPanel(filter = $('#scopeSearch')?.value || '') {
  const q = filter.trim().toLowerCase();
  const match = (t) => !q || t.toLowerCase().includes(q);
  const row = (s, inner, active) => `<button class="sp-row ${active ? 'active' : ''}" data-scope='${esc(JSON.stringify(s))}' role="option" aria-selected="${active}">${inner}</button>`;
  let html = '';
  if (match('all accounts')) html += row({ type: 'all' }, `${stack(accounts)}<span class="sp-main"><b>All accounts</b><small>${accounts.length} connected</small></span>`, scope.type === 'all');
  const bl = brands.filter((b) => match(b.name));
  if (bl.length) {
    html += '<div class="sp-head">Brands</div>';
    html += bl.map((b) => {
      const members = accounts.filter((a) => a.meta?.brandId === b.id);
      const total = members.reduce((s, a) => s + (followers[a.id] || 0), 0);
      return row({ type: 'brand', id: b.id }, `${stack(members)}<span class="sp-main"><b>${esc(b.name)}</b><small>${members.map((a) => PLAT[a.platform][0]).join(', ') || 'No accounts yet'}${total ? `, ${compact(total)} followers` : ''}</small></span>`, scope.type === 'brand' && scope.id === b.id);
    }).join('');
  }
  for (const p of ['youtube', 'facebook', 'instagram']) {
    const list = accounts.filter((a) => a.platform === p && (match(a.name) || match(PLAT[p][0])));
    if (!list.length) continue;
    html += `<div class="sp-head">${PLAT[p][0]}</div>`;
    html += list.map((a) => {
      const brand = brands.find((b) => b.id === a.meta?.brandId);
      return row({ type: 'account', id: a.id }, `${av(a)}<span class="sp-main"><b>${esc(a.name)}</b><small>${[brand?.name, followers[a.id] != null ? `${compact(followers[a.id])} followers` : ''].filter(Boolean).join(', ') || PLAT[p][0]}</small></span>`, scope.type === 'account' && scope.id === a.id);
    }).join('');
  }
  if (!html) html = '<p class="sp-empty">No matches</p>';
  $('#scopeList').innerHTML = html;
}

function open() {
  $('#scopePanel').classList.remove('hidden');
  $('#scopeBtn').setAttribute('aria-expanded', 'true');
  $('#scopeSearch').value = '';
  renderPanel();
  if (window.matchMedia('(min-width: 641px)').matches) $('#scopeSearch').focus();
}
function close() {
  $('#scopePanel').classList.add('hidden');
  $('#scopeBtn').setAttribute('aria-expanded', 'false');
}

export function mountScope({ goto }) {
  $('#scopeBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#scopePanel').classList.contains('hidden') ? open() : close(); });
  $('#scopeSearch').addEventListener('input', (e) => renderPanel(e.target.value));
  $('#scopeList').addEventListener('click', (e) => {
    const r = e.target.closest('[data-scope]');
    if (!r) return;
    setScope(JSON.parse(r.dataset.scope));
    close();
  });
  $('#scopeManage').addEventListener('click', () => { close(); goto('accounts'); });
  $('#scopePanel').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  renderButton();
}
