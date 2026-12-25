import { mountInsights } from './insights.js';
import { mountGrow } from './grow.js';
import { mountChat } from './chat.js';
import { mountEarn } from './earn.js';
import { getBrandsList, getScope, mountScope, onScopeChange, scopeAccountIds, setScopeData } from './scope.js';
// LaunchPad dashboard (no build step)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CHUNK = 20 * 1024 * 1024;        // R2 parts
const DRIVE_CHUNK = 16 * 1024 * 1024;  // Drive parts (multiple of 256 KB)
const US_TZ = 'America/New_York';
const PLATFORM = {
  youtube: { name: 'YouTube', short: 'YT' },
  facebook: { name: 'Facebook', short: 'FB' },
  instagram: { name: 'Instagram', short: 'IG' },
};
// What each platform publishes for each post type (mirrors the server)
const FORMAT_FOR = {
  short: { youtube: 'short', facebook: 'reel', instagram: 'reel' },
  long: { youtube: 'video', facebook: 'video', instagram: 'reel' },
  post: { facebook: 'post', instagram: 'post' },
};
const FORMAT_LABEL = {
  'youtube:short': 'YouTube Short', 'youtube:video': 'YouTube video',
  'facebook:reel': 'Facebook Reel', 'facebook:video': 'Facebook video', 'facebook:photo': 'Facebook photo', 'facebook:text': 'Facebook post',
  'instagram:reel': 'Instagram Reel', 'instagram:photo': 'Instagram post',
};
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const shortLabel = (l) => cap1(String(l || '').replace(/^(YouTube|Facebook|Instagram) /, ''));
const DEFAULT_CHANNEL = 'A faceless channel about space, aliens, unsolved mysteries and history, made for a US audience.';

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

let insights = null;
let grow = null;
let chat = null;
let earn = null;
let brands = [];
const state = {
  accounts: [],
  posts: [],
  type: 'short',
  when: 'now',
  media: null,   // uploaded: { key, kind, size }
  local: null,   // in-browser preview: { url, kind, w, h, dur, name, size }
  uploading: false,
  selected: new Set(JSON.parse(store.get('lp.selected') || '[]')),
  filter: 'upcoming',
  storage: 'drive',
  aiOn: false,
  previewKey: null,
};

// ---------------- API ----------------
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body && typeof body === 'object' && !(body instanceof Blob)) { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
  const res = await fetch(path, { ...opts, body, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), kind === 'bad' ? 7000 : 3500);
}

// ---------------- Time ----------------
function tzOffsetMs(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
}
function zonedToTs(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi) - tzOffsetMs(Date.UTC(y, mo, d, h, mi), tz);
  return Date.UTC(y, mo, d, h, mi) - tzOffsetMs(guess, tz);
}
function partsIn(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric' })
    .formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month - 1, d: +p.day };
}
function nextEt(hour, minute = 0, dayOffset = 0) {
  const n = partsIn(Date.now(), US_TZ);
  let ts = zonedToTs(n.y, n.mo, n.d + dayOffset, hour, minute, US_TZ);
  if (dayOffset === 0 && ts < Date.now() + 5 * 60_000) ts = zonedToTs(n.y, n.mo, n.d + 1, hour, minute, US_TZ);
  return ts;
}
const fmtLocal = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const fmtEt = (ts) => new Date(ts).toLocaleString('en-US', { timeZone: US_TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB');
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function toInputValue(ts) {
  const d = new Date(ts); const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function dayLabel(ts) {
  const diff = Math.round((new Date(new Date(ts).toDateString()) - new Date(new Date().toDateString())) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return new Date(ts).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}

// ---------------- Auth / tabs ----------------
function showLogin() {
  $('#app').classList.add('hidden'); $('#pending').classList.add('hidden'); $('#login').classList.remove('hidden');
  const err = new URLSearchParams(location.search).get('error');
  if (err) { $('#loginError').textContent = err; history.replaceState(null, '', location.pathname); }
}
function showApp() { $('#login').classList.add('hidden'); $('#pending').classList.add('hidden'); $('#app').classList.remove('hidden'); }
function showPending(u) {
  $('#login').classList.add('hidden'); $('#app').classList.add('hidden'); $('#pending').classList.remove('hidden');
  const paused = u.status === 'paused';
  $('#pendingTitle').textContent = paused ? 'Access paused' : 'Waiting for approval';
  $('#pendingText').textContent = paused ? 'The owner has paused your LaunchPad access. Your data is kept; contact them to turn it back on.' : 'You’re signed in. The owner has to approve your account before you can connect your channels. Check back soon.';
  $('#pendingWho').textContent = u.email ? `Signed in as ${u.email}` : '';
}
$('#pendingRefresh').addEventListener('click', () => location.reload());
$('#pendingLogout').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); location.href = '/'; });

// ---------------- Users (owner) ----------------
function setupAccountUi() {
  const me = state.me;
  $('#signedInAs').textContent = me.role === 'owner' ? 'Signed in as owner' : `Signed in as ${me.email || me.name}`;
  if (me.role !== 'owner') return;
  $('#adminPanel').classList.remove('hidden');
  $('#adminLink').textContent = location.origin;
  loadUsers();
}
const fmtDay = (ts) => (ts ? new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '–');
async function loadUsers() {
  const box = $('#adminUsers');
  try {
    const r = await api('/api/admin/users');
    if (!r.users.length) { box.innerHTML = '<p class="small muted">No sign-ups yet. Share the link above with the people you want to invite.</p>'; return; }
    const label = { pending: 'Waiting', approved: 'Approved', paused: 'Paused', rejected: 'Rejected' };
    box.innerHTML = `<p class="small muted">${r.users.filter((u) => u.status !== 'rejected').length} of ${r.max} places used.</p>` + r.users.map((u) => `
      <div class="user-row ${u.status}">
        <span class="avatar" style="${u.avatar ? `background-image:url('${esc(u.avatar)}')` : ''}"></span>
        <span class="user-txt"><b>${esc(u.name || u.email)}</b><small class="muted">${esc(u.email)} · joined ${fmtDay(u.created_at)}${u.last_seen ? ` · active ${fmtDay(u.last_seen)}` : ''}</small>
          ${u.accounts ? `<small class="muted">${Object.entries(u.accounts).map(([p, n]) => `${n} ${p}`).join(', ') || 'no accounts yet'} · ${u.published} published</small>` : ''}</span>
        <span class="user-status ${u.status}">${label[u.status] || esc(u.status)}</span>
        <span class="user-actions">
          ${u.status === 'pending' ? `<button class="btn sm primary" data-user="${u.id}" data-act="approve" type="button">Approve</button><button class="btn sm" data-user="${u.id}" data-act="reject" type="button">Reject</button>` : ''}
          ${u.status === 'approved' ? `<button class="btn sm" data-user="${u.id}" data-act="pause" type="button">Pause</button>` : ''}
          ${u.status === 'paused' ? `<button class="btn sm primary" data-user="${u.id}" data-act="resume" type="button">Resume</button>` : ''}
          ${u.status === 'rejected' ? `<button class="btn sm" data-user="${u.id}" data-act="approve" type="button">Approve</button>` : ''}
          <button class="linkbtn danger" data-user="${u.id}" data-act="delete" type="button">Delete</button>
        </span>
      </div>`).join('');
  } catch (e) { box.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; }
}
$('#adminRefresh').addEventListener('click', loadUsers);
$('#adminUsers').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'delete' && !confirm('Delete this user and all their data (accounts, posts, analytics)? This cannot be undone.')) return;
  if (act === 'pause' && !confirm('Pause this user? They can’t use LaunchPad and their scheduled posts stop until you resume them.')) return;
  b.disabled = true;
  try { await api(`/api/admin/users/${b.dataset.user}`, { method: 'POST', body: { action: act } }); toast({ approve: 'Approved', reject: 'Rejected', pause: 'Paused', resume: 'Resumed', delete: 'Deleted' }[act]); loadUsers(); }
  catch (err) { toast(err.message, 'bad'); b.disabled = false; }
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    await boot();
  } catch (err) { $('#loginError').textContent = err.message; }
});
$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  // Shared computers: don't leave this person's chats behind for the next one
  try { Object.keys(localStorage).filter((k) => k.startsWith('lp.chat')).forEach((k) => localStorage.removeItem(k)); } catch {}
  location.href = '/';
});

function setTab(name) {
  $$('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${name}`));
  if (location.hash !== `#${name}`) history.replaceState(null, '', `${location.pathname}${location.search}#${name}`);
  if (name === 'queue') loadPosts();
  if (name === 'accounts') { loadAccounts(); loadSetup(); }
  if (name === 'settings') { loadAccounts(); loadMcp(); } else mcpCreated = null;
  if (name === 'insights' && insights) insights.load();
  if (name === 'grow' && grow) grow.load();
  if (name === 'chat' && chat) chat.load();
  if (name === 'earn' && earn) earn.load();
  window.scrollTo({ top: 0 });
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t && (t.closest('#nav') || t.closest('#bottomNav'))) return setTab(t.dataset.tab);
  const g = e.target.closest('[data-goto]');
  if (g) { e.preventDefault(); setTab(g.dataset.goto); }
});

// ---------------- Format ----------------
const ACCEPT = { short: 'video/*', long: 'video/*', post: 'image/*,video/*' };
const HINT = { short: 'MP4 or MOV, vertical 9:16', long: 'MP4 or MOV, horizontal 16:9', post: 'JPEG or PNG photo, or leave empty for a Facebook text post' };

function setType(type) {
  state.type = type;
  $$('#typeSeg button').forEach((b) => { b.classList.toggle('active', b.dataset.type === type); b.setAttribute('aria-checked', b.dataset.type === type); });
  $('#fileInput').accept = ACCEPT[type];
  $('#dropHint').textContent = HINT[type];
  $('#linkWrap').classList.toggle('hidden', type !== 'post');
  if (state.local && type !== 'post' && state.local.kind !== 'video') clearMedia();
  renderDestinations();
}
$('#typeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setType(b.dataset.type); });

// ---------------- Text fields ----------------
const hashtagCount = (s) => (s.match(/#[\p{L}\p{N}_]+/gu) || []).length;
function updateCounts() {
  const t = $('#title').value.length, c = $('#caption').value.length;
  $('#titleCount').textContent = `${t} / 100`;
  $('#captionCount').textContent = `${c.toLocaleString()} / 2,200`;
  $('#captionCount').classList.toggle('over', c > 2200);
}
['#title', '#caption', '#link'].forEach((s) => $(s).addEventListener('input', () => { updateCounts(); renderPreview(); }));

// ---------------- Upload ----------------
const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
$('#fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) handleFile(f); e.target.value = ''; });

// Instagram only accepts JPEG. JPEG files are uploaded untouched; other formats
// (PNG, WebP, HEIC) are converted once at maximum quality, full resolution.
async function toJpeg(file) {
  if (/^image\/jpe?g$/.test(file.type)) return file;
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // transparent areas become white
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 1.0));
  const out = new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  out.convertedFrom = file.type.replace('image/', '').toUpperCase();
  return out;
}

function xhrPut(url, blob, headers, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers || {})) xhr.setRequestHeader(k, v);
    if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => resolve(xhr);
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(blob);
  });
}

async function uploadToDrive(file, progress) {
  const s = await api('/api/media/drive-start', { method: 'POST', body: { contentType: file.type, size: file.size } });
  const init = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${s.accessToken}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': file.type,
      'x-upload-content-length': String(file.size),
    },
    body: JSON.stringify({ name: file.name, mimeType: file.type, parents: [s.folderId] }),
  });
  if (!init.ok) { const e = await init.json().catch(() => ({})); throw new Error('Google Drive: ' + (e.error?.message || init.statusText)); }
  const session = init.headers.get('location');
  if (!session) throw new Error('Google Drive did not start the upload');

  let offset = 0, fileId = null, fails = 0;
  while (fileId === null) {
    const end = Math.min(file.size, offset + DRIVE_CHUNK);
    let xhr = null;
    try { xhr = await xhrPut(session, file.slice(offset, end), { 'content-range': `bytes ${offset}-${end - 1}/${file.size}` }, (n) => progress(offset + n)); } catch {}
    if (xhr && (xhr.status === 200 || xhr.status === 201)) fileId = JSON.parse(xhr.responseText).id;
    else if (xhr && xhr.status === 308) { const r = xhr.getResponseHeader('range'); offset = r ? Number(r.split('-')[1]) + 1 : end; fails = 0; }
    else {
      if (++fails > 4) throw new Error(`Upload to Google Drive failed${xhr ? ` (${xhr.status})` : ''}`);
      await new Promise((r) => setTimeout(r, 1500 * fails));
      try {
        const q = await xhrPut(session, null, { 'content-range': `bytes */${file.size}` });
        if (q.status === 200 || q.status === 201) fileId = JSON.parse(q.responseText).id;
        else if (q.status === 308) { const r = q.getResponseHeader('range'); offset = r ? Number(r.split('-')[1]) + 1 : 0; }
      } catch {}
    }
  }
  return api('/api/media/drive-complete', { method: 'POST', body: { accountId: s.accountId, fileId, filename: file.name, contentType: file.type } });
}

async function uploadToR2(file, progress) {
  const created = await api('/api/media/create', { method: 'POST', body: { filename: file.name, contentType: file.type, size: file.size } });
  try {
    const parts = [];
    let done = 0;
    for (let i = 0; i < Math.max(1, Math.ceil(file.size / CHUNK)); i++) {
      const blob = file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK));
      const url = `/api/media/part?key=${encodeURIComponent(created.key)}&uploadId=${encodeURIComponent(created.uploadId)}&part=${i + 1}`;
      let xhr, tries = 0;
      while (true) {
        try { xhr = await xhrPut(url, blob, {}, (n) => progress(done + n)); if (xhr.status < 300) break; throw new Error(`Upload failed (${xhr.status})`); }
        catch (e) { if (++tries >= 3) throw e; await new Promise((r) => setTimeout(r, 1500 * tries)); }
      }
      const res = JSON.parse(xhr.responseText);
      done += blob.size;
      parts.push({ partNumber: res.partNumber, etag: res.etag });
    }
    return await api('/api/media/complete', { method: 'POST', body: { key: created.key, uploadId: created.uploadId, parts, filename: file.name, contentType: file.type } });
  } catch (e) {
    api('/api/media/abort', { method: 'POST', body: created }).catch(() => {});
    throw e;
  }
}

function readDimensions(file, url) {
  return new Promise((resolve) => {
    if (file.type.startsWith('video/')) {
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => resolve({ w: v.videoWidth, h: v.videoHeight, dur: v.duration });
      v.onerror = () => resolve({});
      v.src = url;
    } else {
      const i = new Image();
      i.onload = () => resolve({ w: i.naturalWidth, h: i.naturalHeight });
      i.onerror = () => resolve({});
      i.src = url;
    }
  });
}

async function handleFile(file) {
  if (state.uploading) return toast('Wait for the current upload to finish');
  if (!/^(video|image)\//.test(file.type)) return toast('Choose a video or image file', 'bad');
  if (state.type !== 'post' && !file.type.startsWith('video/')) return toast('Shorts and long videos need a video file', 'bad');
  if (state.storage === 'drive' && !state.accounts.some((a) => a.platform === 'youtube')) {
    toast('Connect YouTube first. Your uploads are stored in its Google Drive.', 'bad');
    return setTab('accounts');
  }
  if (file.type.startsWith('image/')) {
    try { file = await toJpeg(file); } catch { return toast('That image could not be read', 'bad'); }
  }

  clearMedia(true);
  const url = URL.createObjectURL(file);
  const kind = file.type.startsWith('video/') ? 'video' : 'image';
  state.local = { url, kind, name: file.name, size: file.size, converted: file.convertedFrom || '', ...(await readDimensions(file, url)) };
  renderFileRow();
  renderDestinations();

  state.uploading = true;
  const bar = $('#progressBar'), txt = $('#progressText');
  $('#progress').classList.remove('hidden');
  bar.style.width = '0%'; txt.textContent = 'Starting upload';
  updateSubmit();
  const progress = (sent) => {
    const pct = Math.min(100, (sent / file.size) * 100);
    bar.style.width = pct + '%';
    txt.textContent = `Uploading ${pct.toFixed(0)}%, ${fmtSize(sent)} of ${fmtSize(file.size)}`;
  };
  try {
    const fin = state.storage === 'r2' ? await uploadToR2(file, progress) : await uploadToDrive(file, progress);
    state.media = { key: fin.key, kind: fin.kind, size: fin.size };
    bar.style.width = '100%';
    txt.textContent = 'Uploaded';
    setTimeout(() => { $('#progress').classList.add('hidden'); txt.textContent = ''; }, 1500);
  } catch (e) {
    clearMedia();
    toast(e.message, 'bad');
  } finally {
    state.uploading = false;
    renderFileRow();
    renderDestinations();
  }
}

function renderFileRow() {
  const l = state.local, el = $('#dropFile');
  if (!l) { el.classList.add('hidden'); $('#dropEmpty').classList.remove('hidden'); return; }
  const dims = l.w ? `${l.w}×${l.h}` : '';
  const shape = l.w ? (l.h > l.w ? 'vertical' : l.w > l.h ? 'horizontal' : 'square') : '';
  const quality = l.converted ? `converted from ${l.converted} at full quality` : 'original quality';
  const bits = [fmtSize(l.size), dims, shape, l.dur ? fmtDur(l.dur) : '', quality].filter(Boolean).join(', ');
  el.innerHTML = `
    <span class="thumb">${l.kind === 'video' ? `<video src="${l.url}#t=0.5" muted playsinline preload="metadata"></video>` : `<img src="${l.url}" alt="">`}</span>
    <span class="meta"><b>${esc(l.name)}</b><span>${state.uploading ? 'Uploading' : state.media ? 'Ready' : ''}${state.uploading || state.media ? ', ' : ''}${esc(bits)}</span></span>
    <button type="button" class="btn ghost sm" data-remove ${state.uploading ? 'disabled' : ''}>Remove</button>`;
  el.classList.remove('hidden');
  $('#dropEmpty').classList.add('hidden');
  $('[data-remove]', el).addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); clearMedia(); });
}

function clearMedia(keepUi = false) {
  if (state.local?.url) URL.revokeObjectURL(state.local.url);
  state.media = null;
  state.local = null;
  if (!keepUi) { $('#progress').classList.add('hidden'); $('#progressText').textContent = ''; }
  renderFileRow();
  renderDestinations();
}

// ---------------- Destinations ----------------
function formatFor(acc) {
  const base = FORMAT_FOR[state.type][acc.platform];
  if (!base) return null;
  if (base !== 'post') return base;
  const k = state.local?.kind;
  if (acc.platform === 'facebook') return k === 'video' ? 'video' : k === 'image' ? 'photo' : 'text';
  return k === 'video' ? 'reel' : 'photo';
}
function compatible(acc) {
  if (!formatFor(acc)) return [false, 'Needs a video'];
  if (state.type === 'post' && acc.platform === 'instagram' && !state.local) return [false, 'Needs a photo'];
  return [true, FORMAT_LABEL[`${acc.platform}:${formatFor(acc)}`]];
}
function avatar(acc) {
  const img = acc.avatar || acc.account_avatar;
  return `<span class="avatar" style="${img ? `background-image:url('${esc(img)}')` : ''}"><span class="pbadge ${acc.platform}">${PLATFORM[acc.platform].short}</span></span>`;
}

const visibleAccounts = () => state.accounts.filter((a) => !a.meta?.hidden);

function renderDestinations() {
  const vis = visibleAccounts();
  const empty = $('#destEmpty');
  if (!state.accounts.length) { empty.innerHTML = 'No accounts connected yet. <a href="#accounts" data-goto="accounts">Connect your accounts</a>'; }
  else if (!vis.length) { empty.innerHTML = 'Every account is hidden. <a href="#settings" data-goto="settings">Choose accounts in Settings</a>'; }
  empty.classList.toggle('hidden', vis.length > 0);
  $('#destList').innerHTML = vis.map((a) => {
    const [ok, note] = compatible(a);
    const on = ok && state.selected.has(a.id);
    return `<button type="button" class="acc-chip ${on ? 'on' : ''} ${ok ? '' : 'disabled'}" data-id="${esc(a.id)}" aria-pressed="${on}" ${ok ? '' : 'aria-disabled="true"'} title="${esc(ok ? `${a.name}: posts as ${note}` : `${a.name}: ${note}`)}">
      ${avatar(a)}<span class="who"><b>${esc(a.name)}</b><span>${esc(ok ? shortLabel(note) : note)}</span></span><span class="tick"></span></button>`;
  }).join('');
  const ytOn = selectedTargets().some((t) => t.platform === 'youtube');
  $('#ytOptions').classList.toggle('hidden', !ytOn);
  $('#titleWrap').classList.toggle('hidden', state.type === 'post' && !selectedTargets().some((t) => t.format === 'video'));
  renderPreview();
  updateSubmit();
}
function toggleDest(id) {
  state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  store.set('lp.selected', JSON.stringify([...state.selected]));
  renderDestinations();
}
$('#destList').addEventListener('click', (e) => { const d = e.target.closest('.acc-chip'); if (d && !d.classList.contains('disabled')) toggleDest(d.dataset.id); });

function selectedTargets() {
  return visibleAccounts()
    .filter((a) => state.selected.has(a.id) && compatible(a)[0])
    .map((a) => ({ acc: a, platform: a.platform, format: formatFor(a), key: `${a.id}`, label: FORMAT_LABEL[`${a.platform}:${formatFor(a)}`] }));
}

// ---------------- Preview ----------------
const ICON = {
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  comment: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M14 5l6 6-6 6M20 11H9a5 5 0 0 0-5 5v2"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
};

function previewTargets() {
  const sel = selectedTargets();
  if (sel.length) return sel;
  // Nothing picked yet: show what each platform would get
  return Object.keys(FORMAT_FOR[state.type]).map((p) => {
    const acc = { id: `demo:${p}`, platform: p, name: p === 'instagram' ? 'your_account' : 'Your channel' };
    const f = formatFor(acc);
    return { acc, platform: p, format: f, key: acc.id, label: FORMAT_LABEL[`${p}:${f}`], demo: true };
  }).filter((t) => !(t.platform === 'instagram' && t.format === 'photo' && !state.local));
}

function mediaTag(fit = 'cover') {
  const l = state.local;
  if (!l) return `<div class="nomedia">${state.type === 'post' ? 'No photo' : 'Your video'}</div>`;
  return l.kind === 'video'
    ? `<video src="${l.url}" muted playsinline autoplay loop style="object-fit:${fit}"></video>`
    : `<img src="${l.url}" alt="" style="object-fit:${fit}">`;
}
const titleText = () => $('#title').value.trim() || $('#caption').value.trim().split('\n')[0] || 'Your title';
const captionText = () => $('#caption').value.trim();
function cut(s, n) { return s.length > n ? esc(s.slice(0, n).trimEnd()) + '… ' : esc(s); }
const avStyle = (acc) => (acc.avatar ? `style="background-image:url('${esc(acc.avatar)}')"` : '');

function renderTarget(t) {
  const name = esc(t.acc.name);
  const cap = captionText();
  const l = state.local;
  const dur = l?.dur ? `<span class="dur">${fmtDur(l.dur)}</span>` : '';

  if (t.format === 'short' || t.format === 'reel') {
    const ytTitle = t.platform === 'youtube';
    const top = { youtube: '<span>Shorts</span>', facebook: '<span>Reels</span>', instagram: '<span>Reels</span>' }[t.platform];
    const rail = t.platform === 'instagram' ? [ICON.heart, ICON.comment, ICON.send] : [ICON.heart, ICON.comment, ICON.share];
    const acct = t.platform === 'youtube'
      ? `<span class="av" ${avStyle(t.acc)}></span>@${name.replace(/\s+/g, '').toLowerCase()} <span class="sub">Subscribe</span>`
      : `<span class="av" ${avStyle(t.acc)}></span>${name} <span class="follow">Follow</span>`;
    const text = ytTitle
      ? `<div class="cap l2 ttl">${esc(titleText())}</div>`
      : `<div class="cap ${t.platform === 'instagram' ? 'l1' : 'l2'}">${cap ? cut(cap, t.platform === 'instagram' ? 60 : 110) : ''}${cap.length > (t.platform === 'instagram' ? 60 : 110) ? '<span class="more">more</span>' : ''}</div>`;
    return `<div class="phone">${mediaTag()}<div class="shade"></div><div class="ui-top">${top}</div>
      <div class="rail">${rail.join('')}</div><div class="bottom"><div class="acct">${acct}</div>${text}</div></div>`;
  }

  if (t.platform === 'youtube') {
    return `<div class="yt-tile"><div class="media">${mediaTag()}${dur}</div>
      <div class="row"><span class="av" ${avStyle(t.acc)}></span><div><b>${esc(titleText())}</b><small>${name}, just now</small></div></div></div>`;
  }

  if (t.platform === 'instagram') {
    const r = l?.w && l?.h ? Math.min(1.91, Math.max(0.8, l.w / l.h)) : 1;
    return `<div class="card"><div class="hd"><span class="av" ${avStyle(t.acc)}></span><b>${name.replace(/^@/, '')}</b></div>
      <div class="media" style="aspect-ratio:${r}">${mediaTag()}</div>
      <div class="ig-ft">${ICON.heart}${ICON.comment}${ICON.send}<span style="margin-left:auto">${ICON.save}</span></div>
      <div class="ig-cap"><div class="cap"><b>${name.replace(/^@/, '')}</b> ${cap ? cut(cap, 90) : ''}${cap.length > 90 ? '<span class="muted">more</span>' : ''}</div></div></div>`;
  }

  // Facebook feed post: photo, video or text
  const r = l?.w && l?.h ? Math.min(1.91, Math.max(0.8, l.w / l.h)) : 16 / 9;
  const titleLine = t.format === 'video' && $('#title').value.trim() ? `<b>${esc($('#title').value.trim())}</b>\n` : '';
  const short = !l && cap.length < 90;
  const link = t.format === 'text' && $('#link').value.trim() ? `\n<span class="more">${esc($('#link').value.trim())}</span>` : '';
  return `<div class="card"><div class="hd"><span class="av" ${avStyle(t.acc)}></span><div><b>${name}</b><small>Just now</small></div></div>
    <div class="txt ${short ? 'big' : ''}">${titleLine}${cap ? cut(cap, 180) : '<span class="more">No caption</span>'}${cap.length > 180 ? '<span class="more">See more</span>' : ''}${link}</div>
    ${l ? `<div class="media" style="aspect-ratio:${r}">${mediaTag()}${t.format === 'video' ? dur : ''}</div>` : ''}
    <div class="ft"><span>Like</span><span>Comment</span><span>Share</span></div></div>`;
}

function checksFor(t) {
  const out = [];
  const l = state.local;
  const cap = captionText();
  const vertical = l?.w && l.h > l.w;
  const horizontal = l?.w && l.w > l.h;
  const tags = hashtagCount(cap);
  const add = (lvl, txt) => out.push([lvl, txt]);

  if (state.type !== 'post' && !l) add('bad', 'Add a video.');
  if (state.type !== 'post' && l && !state.media && !state.uploading) add('bad', 'The upload did not finish. Choose the file again.');

  if (t.platform === 'youtube') {
    const ttl = $('#title').value.trim();
    if (!ttl) add('warn', 'No title yet: the first line of the caption will be used.');
    if (t.format === 'short') {
      if (horizontal) add('warn', 'This video is horizontal, so YouTube will show it as a regular video, not a Short.');
      if (l?.dur > 180) add('warn', `It runs ${fmtDur(l.dur)}. Shorts must be 3 minutes or less.`);
      add('info', '#Shorts is added to the title if there is room.');
    } else if (vertical) add('info', 'Vertical video: on desktop it shows with side bars.');
    if (cap.length > 5000) add('bad', 'YouTube descriptions are limited to 5,000 characters.');
    if ($('#ytPrivacy').value === 'public') add('info', 'Until your Google project passes the YouTube API audit, uploads stay private.');
  }

  if (t.platform === 'facebook') {
    if (t.format === 'reel') {
      if (l?.dur && (l.dur < 3 || l.dur > 90)) add('warn', `It runs ${fmtDur(l.dur)}. Facebook Reels posted this way must be 3 to 90 seconds.`);
      if (horizontal) add('warn', 'Reels should be vertical 9:16. This one will be cropped.');
    }
    if (t.format === 'text' && !cap && !$('#link').value.trim()) add('bad', 'A text post needs a caption or a link.');
    if (t.format !== 'reel' && cap.length > 180) add('info', 'People see the first 3 lines, then "See more".');
  }

  if (t.platform === 'instagram') {
    if (t.format === 'reel') {
      if (l?.dur && l.dur < 3) add('bad', 'Instagram Reels must be at least 3 seconds.');
      if (l?.dur > 900) add('bad', 'Instagram Reels must be 15 minutes or less.');
      if (horizontal) add('warn', 'Instagram crops horizontal Reels to 9:16 in the Reels tab.');
    }
    if (t.format === 'photo' && l?.w) {
      const r = l.w / l.h;
      if (r < 0.8 || r > 1.91) add('bad', `Instagram only accepts photos between 4:5 portrait and 1.91:1 landscape. This one is ${r.toFixed(2)}:1, so crop it first.`);
    }
    if (cap.length > 2200) add('bad', 'Instagram captions are limited to 2,200 characters.');
    if (tags > 30) add('bad', `${tags} hashtags. Instagram allows 30.`);
    if (cap.length > 125) add('info', 'Only the first line or so shows before "more".');
  }

  if (!out.some(([lvl]) => lvl === 'bad' || lvl === 'warn')) out.unshift(['ok', `Ready for ${t.label}.`]);
  return out;
}

function renderPreview() {
  const targets = previewTargets();
  if (!targets.find((t) => t.key === state.previewKey)) state.previewKey = targets[0]?.key || null;
  $('#previewTabs').innerHTML = targets.map((t) => {
    const warn = checksFor(t).some(([lvl]) => lvl === 'bad' || lvl === 'warn');
    return `<button class="ptab ${t.key === state.previewKey ? 'active' : ''}" data-k="${esc(t.key)}" role="tab" aria-selected="${t.key === state.previewKey}">
      <span class="pbadge ${t.platform}">${PLATFORM[t.platform].short}</span>${esc(shortLabel(t.label))}${warn ? '<span class="warn-dot" title="Has warnings"></span>' : ''}</button>`;
  }).join('');
  const t = targets.find((x) => x.key === state.previewKey);
  if (!t) {
    $('#previewStage').innerHTML = '<p class="empty-state">Pick where to publish to see how it will look.</p>';
    $('#previewChecks').innerHTML = '';
    return;
  }
  $('#previewStage').innerHTML = renderTarget(t);
  const checks = checksFor(t);
  if (t.demo) checks.push(['info', 'Example only. Connect and pick an account to preview it with your name.']);
  $('#previewChecks').innerHTML = checks.map(([lvl, txt]) => `<li class="${lvl}">${esc(txt)}</li>`).join('');
}
$('#previewTabs').addEventListener('click', (e) => { const b = e.target.closest('.ptab'); if (b) { state.previewKey = b.dataset.k; renderPreview(); } });

// ---------------- YouTube settings ----------------
function ytSummary() {
  const p = $('#ytPrivacy');
  $('#ytSummary').textContent = `${p.options[p.selectedIndex].text}, ${$('#ytCategory').options[$('#ytCategory').selectedIndex].text}`;
}
['#ytPrivacy', '#ytCategory'].forEach((s) => $(s).addEventListener('change', () => { ytSummary(); renderPreview(); }));

// ---------------- When ----------------
function setWhen(w) {
  state.when = w;
  $$('#whenSeg button').forEach((b) => b.classList.toggle('active', b.dataset.when === w));
  $('#laterWrap').classList.toggle('hidden', w !== 'later');
  if (w === 'later' && !$('#when').value) $('#when').value = toInputValue(nextEt(19));
  if (w === 'later') loadBestTimes();
  updateWhenInfo();
  updateSubmit();
}
$('#whenSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setWhen(b.dataset.when); });
$('#when').addEventListener('input', () => { updateWhenInfo(); updateSubmit(); });
function quickTimes() {
  const opts = [['In 1 hour', Date.now() + 3600_000], ['7 PM ET', nextEt(19)], ['9 PM ET', nextEt(21)], ['Tomorrow 12 PM ET', nextEt(12, 0, 1)], ['Tomorrow 7 PM ET', nextEt(19, 0, 1)]];
  $('#quickTimes').innerHTML = opts.map(([l, ts]) => `<button type="button" class="chip" data-ts="${ts}">${l}</button>`).join('');
}
$('#quickTimes').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (!c) return; $('#when').value = toInputValue(+c.dataset.ts); updateWhenInfo(); updateSubmit(); });
const scheduledTs = () => { const v = $('#when').value; return v ? new Date(v).getTime() : NaN; };
function updateWhenInfo() {
  const ts = scheduledTs();
  $('#whenInfo').textContent = Number.isFinite(ts) ? `${fmtLocal(ts)} your time, ${fmtEt(ts)} in New York.${ts < Date.now() ? ' This is in the past, so it posts right away.' : ''}` : '';
}

// ---------------- Submit ----------------
function updateSubmit() {
  boostUpdate();
  const btn = $('#submitBtn');
  const n = selectedTargets().length;
  const ts = scheduledTs();
  btn.disabled = state.uploading || n === 0 || (state.type !== 'post' && !state.media) || (state.type === 'post' && state.local && !state.media);
  if (state.uploading) btn.textContent = 'Uploading…';
  else if (state.when === 'later' && Number.isFinite(ts)) btn.textContent = `Schedule for ${fmtLocal(ts)}`;
  else btn.textContent = n ? `Publish now to ${n} account${n > 1 ? 's' : ''}` : 'Publish now';
}

$('#submitBtn').addEventListener('click', async () => {
  $('#composeError').textContent = '';
  if (state.when === 'later' && !Number.isFinite(scheduledTs())) return ($('#composeError').textContent = 'Pick a date and time.');
  const body = {
    type: state.type,
    title: $('#title').value.trim(),
    caption: $('#caption').value,
    link: state.type === 'post' ? $('#link').value.trim() : '',
    mediaKey: state.media?.key || null,
    scheduledAt: state.when === 'later' ? scheduledTs() : null,
    accounts: selectedTargets().map((t) => t.acc.id),
    youtube: {
      privacy: $('#ytPrivacy').value, categoryId: $('#ytCategory').value, tags: $('#ytTags').value,
      synthetic: $('#ytSynthetic').checked, madeForKids: $('#ytKids').checked, titleB: $('#titleB').value.trim(),
    },
    firstComment: $('#firstComment').value.trim(),
  };
  const btn = $('#submitBtn');
  btn.disabled = true;
  try {
    await api('/api/posts', { method: 'POST', body });
    toast(state.when === 'later' ? `Scheduled for ${fmtLocal(body.scheduledAt)}` : 'Publishing. It goes out within a minute.');
    resetComposer();
    setTab('queue');
  } catch (e) { $('#composeError').textContent = e.message; }
  finally { updateSubmit(); }
});

function resetComposer() {
  ['#title', '#caption', '#link', '#ytTags', '#aiTopic', '#firstComment', '#titleB'].forEach((s) => ($(s).value = ''));
  $('#boostAiOut').innerHTML = '';
  $('#ytSynthetic').checked = false; $('#ytKids').checked = false;
  $('#when').value = '';
  $('#aiResult').classList.add('hidden');
  clearMedia();
  setWhen('now');
  updateCounts();
}

// ---------------- AI writer ----------------
$('#aiChannel').value = store.get('lp.channel') || DEFAULT_CHANNEL;
$('#aiChannel').addEventListener('change', () => saveChannel($('#aiChannel').value.trim(), false));
$('#channelDesc').value = $('#aiChannel').value;
async function saveChannel(text, announce = true) {
  store.set('lp.channel', text);
  $('#aiChannel').value = text; $('#channelDesc').value = text;
  try { await api('/api/settings/channel', { method: 'POST', body: { description: text } }); if (announce) toast('Saved'); }
  catch (e) { if (announce) toast(e.message, 'bad'); }
}
$('#channelSave').addEventListener('click', () => saveChannel($('#channelDesc').value.trim()));

$('#aiToggle').addEventListener('click', () => {
  const open = $('#aiPanel').classList.toggle('hidden') === false;
  $('#aiToggle').setAttribute('aria-expanded', open);
  if (open) {
    if (!$('#aiTopic').value.trim()) $('#aiTopic').value = $('#title').value.trim() || $('#caption').value.trim().slice(0, 300);
    $('#aiError').textContent = state.aiOn ? '' : 'AI writing is off. Add a GROQ_API_KEY secret to your Worker in Cloudflare (Settings, Variables and Secrets), then reload.';
    $('#aiGo').disabled = !state.aiOn;
    $('#aiTopic').focus();
  }
});

let lastAi = null;
$('#aiGo').addEventListener('click', async () => {
  const topic = $('#aiTopic').value.trim();
  if (!topic && !$('#caption').value.trim()) return ($('#aiError').textContent = 'Describe what the post is about first.');
  $('#aiError').textContent = '';
  const btn = $('#aiGo');
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
  try {
    lastAi = await api('/api/ai/write', {
      method: 'POST',
      body: {
        topic, tone: $('#aiTone').value, channel: $('#aiChannel').value.trim(), type: state.type,
        platforms: [...new Set(selectedTargets().map((t) => t.label))],
        title: $('#title').value.trim(), caption: $('#caption').value.trim(),
      },
    });
    renderAi();
  } catch (e) { $('#aiError').textContent = e.message; }
  finally { btn.disabled = false; btn.textContent = 'Write again'; }
});

function renderAi() {
  const r = lastAi;
  if (!r) return;
  const box = $('#aiResult');
  const cap = r.caption + (r.hashtags.length ? `\n\n${r.hashtags.join(' ')}` : '');
  box.innerHTML = `
    ${r.titles.length ? `<h3>Pick a title</h3>${r.titles.map((t, i) => `<button class="title-opt" data-title="${i}"><span>${esc(t)}</span><small>${t.length} chars</small></button>`).join('')}` : ''}
    ${r.caption ? `<h3>Caption</h3><div class="ai-caption">${esc(cap)}</div>` : ''}
    <div class="ai-actions">
      <button class="btn primary sm" data-ai="all">Use all</button>
      ${r.caption ? '<button class="btn sm" data-ai="caption">Use caption</button>' : ''}
      ${r.tags.length ? `<button class="btn sm" data-ai="tags">Use ${r.tags.length} YouTube tags</button>` : ''}
    </div>`;
  box.classList.remove('hidden');
  box.dataset.caption = cap;
}
$('#aiResult').addEventListener('click', (e) => {
  const r = lastAi; if (!r) return;
  const tBtn = e.target.closest('[data-title]');
  if (tBtn) { $('#title').value = r.titles[+tBtn.dataset.title].slice(0, 100); toast('Title added'); }
  const a = e.target.closest('[data-ai]')?.dataset.ai;
  if (a === 'caption' || a === 'all') $('#caption').value = $('#aiResult').dataset.caption;
  if (a === 'tags' || a === 'all') $('#ytTags').value = r.tags.join(', ');
  if (a === 'all' && r.titles[0]) $('#title').value = r.titles[0].slice(0, 100);
  if (a) toast(a === 'all' ? 'Title, caption and tags added' : a === 'caption' ? 'Caption added' : 'Tags added');
  updateCounts(); renderPreview();
});

// ---------------- Queue ----------------
$('#queueFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.filter = b.dataset.f;
  $$('#queueFilter button').forEach((x) => x.classList.toggle('active', x === b));
  renderPosts();
});
$('#refreshBtn').addEventListener('click', () => loadPosts());

async function loadPosts() {
  try { state.posts = (await api('/api/posts')).posts; renderPosts(); }
  catch (e) { if (e.message !== 'Please log in') toast(e.message, 'bad'); }
}
function inScope(p) {
  const ids = scopeAccountIds();
  return !ids || p.targets.some((t) => ids.includes(t.account_id));
}
function filterPost(p) {
  if (!inScope(p)) return false;
  if (state.filter === 'upcoming') return p.status === 'scheduled' || p.status === 'publishing';
  if (state.filter === 'done') return p.status === 'published' || p.status === 'partial';
  if (state.filter === 'failed') return p.status === 'failed' || p.status === 'partial' || p.targets.some((t) => t.error && t.status !== 'published');
  return true;
}
const STATUS_TEXT = { scheduled: 'Scheduled', publishing: 'Publishing', published: 'Published', partial: 'Partly published', failed: 'Failed' };
const TARGET_TEXT = { pending: 'waiting', processing: 'processing', published: 'live', failed: 'failed' };

function renderPosts() {
  const active = state.posts.filter((p) => p.status === 'scheduled' || p.status === 'publishing').length;
  $$('[data-badge]').forEach((b) => { b.textContent = active; b.classList.toggle('hidden', !active); });

  let posts = state.posts.filter(filterPost);
  if (state.filter === 'upcoming') posts = posts.slice().sort((a, b) => a.scheduled_at - b.scheduled_at);
  const list = $('#queueList');
  if (!posts.length) {
    const msg = {
      upcoming: ['Nothing scheduled', '<a href="#compose" data-goto="compose">Create a post</a> and it will show up here.'],
      done: ['Nothing published yet', 'Published posts and their links appear here.'],
      failed: ['All clear', 'Posts that fail on any platform show up here.'],
      all: ['No posts yet', '<a href="#compose" data-goto="compose">Create your first post</a>.'],
    }[state.filter];
    list.innerHTML = `<div class="empty"><b>${msg[0]}</b>${msg[1]}</div>`;
    return;
  }
  let lastDay = '';
  list.innerHTML = posts.map((p) => {
    const day = dayLabel(p.scheduled_at);
    const header = day !== lastDay ? `<h3 class="day">${day}</h3>` : '';
    lastDay = day;
    const vert = p.type === 'short';
    const thumb = p.media_url
      ? p.media_kind === 'video' ? `<video src="${esc(p.media_url)}#t=0.5" preload="metadata" muted playsinline></video>` : `<img src="${esc(p.media_url)}" loading="lazy" alt="">`
      : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 6h14M5 11h14M5 16h9"/></svg>';
    const title = p.title || (p.caption || '').split('\n')[0] || 'Untitled post';
    const due = p.scheduled_at <= Date.now();
    const targets = p.targets.map((t) => {
      const fmt = shortLabel(FORMAT_LABEL[`${t.platform}:${t.format}`] || t.format);
      const inner = `<span class="pbadge ${t.platform}">${PLATFORM[t.platform].short}</span>${esc(fmt)} <span class="st">${t.progress != null && t.status !== 'published' ? `uploading ${t.progress}%` : TARGET_TEXT[t.status] || t.status}</span>`;
      return t.remote_url
        ? `<a class="qt ${t.status}" href="${esc(t.remote_url)}" target="_blank" rel="noopener" title="${esc(t.account_name || '')}">${inner}</a>`
        : `<span class="qt ${t.status} ${due ? 'due' : ''}" title="${esc(t.account_name || '')}">${inner}</span>`;
    }).join('');
    const errors = p.targets.filter((t) => t.error && t.status !== 'published')
      .map((t) => `<div class="qerr">${PLATFORM[t.platform].name}: ${esc(t.error)}${t.status === 'pending' ? ' Retrying automatically.' : ''}</div>`).join('');
    const actions = [
      p.status === 'scheduled' ? `<button class="linkbtn" data-act="now" data-id="${p.id}">Publish now</button>` : '',
      p.targets.some((t) => t.status === 'failed') ? `<button class="linkbtn" data-act="retry" data-id="${p.id}">Retry</button>` : '',
      `<button class="linkbtn danger" data-act="delete" data-id="${p.id}">Delete</button>`,
    ].join('');
    return `${header}<article class="qrow">
      <div class="qthumb ${vert ? 'vert' : ''}">${thumb}</div>
      <div class="qmain"><div class="qtitle">${esc(title)}</div>
        <div class="qtime">${fmtTime(p.scheduled_at)} your time, ${fmtEt(p.scheduled_at)}</div>
        <div class="qtargets">${targets}</div>${errors}</div>
      <div class="qside"><span class="status ${p.status}">${STATUS_TEXT[p.status] || p.status}</span><div class="qactions">${actions}</div></div>
    </article>`;
  }).join('');
}
$('#queueList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const { act, id } = b.dataset;
  try {
    if (act === 'delete') {
      const p = state.posts.find((x) => x.id === id);
      const live = p?.status === 'published' || p?.status === 'partial';
      if (!confirm(live ? 'Remove this from LaunchPad? It stays live on the platforms.' : 'Delete this post? It will not be published.')) return;
      await api(`/api/posts/${id}`, { method: 'DELETE' });
      toast('Deleted');
    } else if (act === 'retry') {
      await api(`/api/posts/${id}/retry`, { method: 'POST' });
      toast('Retrying within a minute');
    } else if (act === 'now') {
      await api(`/api/posts/${id}/reschedule`, { method: 'POST', body: { scheduledAt: Date.now() } });
      toast('Publishing within a minute');
    }
    loadPosts();
  } catch (err) { toast(err.message, 'bad'); }
});

// ---------------- Accounts ----------------
async function loadAccounts() {
  try {
    const [{ accounts }, b] = await Promise.all([api('/api/accounts'), api('/api/brands').catch(() => ({ brands: [] }))]);
    state.accounts = accounts;
    brands = b.brands || [];
    setScopeData(accounts, brands);
    for (const id of [...state.selected]) if (!accounts.some((a) => a.id === id)) state.selected.delete(id);
    if (!state.selected.size) accounts.filter((a) => !a.meta?.hidden).forEach((a) => state.selected.add(a.id));
    applyScopeToCompose();
    renderDestinations();
    renderAccounts();
    renderVisibility();
    renderBrands();
  } catch (e) { if (e.message !== 'Please log in') toast(e.message, 'bad'); }
}

// ---------------- Scope (brand / account switcher) ----------------
function applyScopeToCompose() {
  const ids = scopeAccountIds();
  if (!ids) return;
  // Pre-select only this brand's (or account's) accounts for new posts
  state.selected = new Set(state.accounts.filter((a) => ids.includes(a.id) && !a.meta?.hidden).map((a) => a.id));
}
onScopeChange(() => {
  applyScopeToCompose();
  renderDestinations();
  renderPosts();
  if (!$('#tab-insights').classList.contains('hidden') && insights) insights.load();
});

// ---------------- Brands ----------------
const PNAME = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };
function brandSuggestions() {
  // Group unassigned accounts that share a distinctive word in their names (e.g. "Sondhan Studio", "@sondhanyt")
  const free = state.accounts.filter((a) => !a.meta?.brandId || !brands.some((b) => b.id === a.meta.brandId));
  const stop = new Set(['studio', 'official', 'channel', 'page', 'tv', 'yt', 'media', 'the', 'and', 'with', 'news', 'shorts', 'clips']);
  const words = (a) => [...new Set(String(a.name).toLowerCase().replace(/^@/, '').split(/[^\p{L}\p{N}]+/u).flatMap((w) => [w, w.replace(/(yt|tv|official|studio|ig|fb)$/, '')]).filter((w) => w.length >= 4 && !stop.has(w)))];
  const groups = {};
  for (const a of free) for (const w of words(a)) (groups[w] ||= new Set()).add(a.id);
  const seen = new Set(), out = [];
  for (const [w, set] of Object.entries(groups).sort((x, y) => y[1].size - x[1].size)) {
    const ids = [...set].filter((id) => !seen.has(id));
    if (ids.length < 2) continue;
    ids.forEach((id) => seen.add(id));
    out.push({ name: w.charAt(0).toUpperCase() + w.slice(1), ids });
  }
  return out.slice(0, 4);
}
function renderBrands() {
  const el = $('#brandList');
  if (!el) return;
  const chip = (a, brandId) => `<span class="mchip">${avatar(a)}<span>${esc(a.name)}<small>${PNAME[a.platform]}</small></span>${brandId ? `<button class="x" data-unassign="${esc(a.id)}" aria-label="Remove ${esc(a.name)} from brand">×</button>` : ''}</span>`;
  const free = state.accounts.filter((a) => !a.meta?.brandId || !brands.some((b) => b.id === a.meta.brandId));
  el.innerHTML = brands.map((b) => {
    const members = state.accounts.filter((a) => a.meta?.brandId === b.id);
    const options = state.accounts.filter((a) => a.meta?.brandId !== b.id);
    return `<div class="brand-card" data-brand="${esc(b.id)}">
      <div class="bc-head">
        <input class="bc-name" value="${esc(b.name)}" aria-label="Brand name" data-rename="${esc(b.id)}">
        <button class="linkbtn danger" data-del-brand="${esc(b.id)}">Delete</button>
      </div>
      <div class="bc-members">${members.map((a) => chip(a, b.id)).join('') || '<span class="small muted">No accounts yet.</span>'}</div>
      ${options.length ? `<select class="bc-add" data-add-to="${esc(b.id)}" aria-label="Add an account to ${esc(b.name)}"><option value="">Add an account…</option>${options.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${PNAME[a.platform]})${a.meta?.brandId ? ', moves from its brand' : ''}</option>`).join('')}</select>` : ''}
    </div>`;
  }).join('') + (free.length ? `<div class="brand-card unassigned"><div class="bc-head"><b>Not in a brand</b></div><div class="bc-members">${free.map((a) => chip(a)).join('')}</div></div>` : '');
  const sug = brandSuggestions();
  $('#brandSuggest').innerHTML = sug.length ? `<div class="suggest">${sug.map((g, i) => `<div><span>Suggested brand <b>${esc(g.name)}</b>: ${g.ids.map((id) => esc(state.accounts.find((a) => a.id === id)?.name)).join(', ')}</span><button class="btn sm" data-suggest="${i}">Create</button></div>`).join('')}</div>` : '';
  $('#brandSuggest').dataset.sug = JSON.stringify(sug);
}
async function brandAction(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); await loadAccounts(); } catch (e) { toast(e.message, 'bad'); }
}
$('#brandNew').addEventListener('click', () => {
  const name = prompt('Brand name (for example Sondhan or Signal Lost)');
  if (name?.trim()) brandAction(() => api('/api/brands', { method: 'POST', body: { name } }), `Created ${name.trim()}`);
});
$('#brandSuggest').addEventListener('click', (e) => {
  const b = e.target.closest('[data-suggest]'); if (!b) return;
  const g = JSON.parse($('#brandSuggest').dataset.sug)[+b.dataset.suggest];
  brandAction(() => api('/api/brands', { method: 'POST', body: { name: g.name, accounts: g.ids } }), `Created ${g.name}`);
});
$('#brandList').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-add-to]');
  if (sel?.value) brandAction(() => api(`/api/accounts/${encodeURIComponent(sel.value)}`, { method: 'PATCH', body: { brandId: sel.dataset.addTo } }), 'Added to brand');
});
$('#brandList').addEventListener('focusout', (e) => {
  const inp = e.target.closest('[data-rename]'); if (!inp) return;
  const b = brands.find((x) => x.id === inp.dataset.rename);
  if (b && inp.value.trim() && inp.value.trim() !== b.name) brandAction(() => api(`/api/brands/${encodeURIComponent(b.id)}`, { method: 'PATCH', body: { name: inp.value } }), 'Renamed');
});
$('#brandList').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-rename]')) e.target.blur(); });
$('#brandList').addEventListener('click', (e) => {
  const un = e.target.closest('[data-unassign]');
  if (un) return brandAction(() => api(`/api/accounts/${encodeURIComponent(un.dataset.unassign)}`, { method: 'PATCH', body: { brandId: null } }), 'Removed from brand');
  const del = e.target.closest('[data-del-brand]');
  if (del && confirm('Delete this brand? Its accounts stay connected and move to "Not in a brand".')) brandAction(() => api(`/api/brands/${encodeURIComponent(del.dataset.delBrand)}`, { method: 'DELETE' }), 'Brand deleted');
});

// ---------------- Theme ----------------
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('lp.theme', t); } catch {}
  const btn = $('#themeBtn');
  btn.innerHTML = t === 'dark'
    ? '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
    : '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  btn.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#0F1114' : '#F1F2EF');
}
setTheme(document.documentElement.dataset.theme || 'light');
$('#themeBtn').addEventListener('click', () => {
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  if (insights && !$('#tab-insights').classList.contains('hidden')) insights.load(); // redraw charts in new colors
});

function renderVisibility() {
  const el = $('#visList');
  if (!state.accounts.length) { el.innerHTML = '<p class="muted">No accounts connected yet. <a href="#accounts" data-goto="accounts">Connect your accounts</a></p>'; return; }
  const sw = (a, kind, on, label) => `<button type="button" class="sw ${on ? 'on' : ''}" data-sw="${kind}" data-id="${esc(a.id)}" role="switch" aria-checked="${on}" aria-label="${label} for ${esc(a.name)}"><span class="toggle"></span><span class="sw-l">${label}</span></button>`;
  el.innerHTML = ['youtube', 'facebook', 'instagram'].map((p) => {
    const list = state.accounts.filter((a) => a.platform === p);
    if (!list.length) return '';
    const title = { youtube: 'YouTube channels', facebook: 'Facebook Pages', instagram: 'Instagram accounts' }[p];
    return `<div class="vis-group"><h3>${title}</h3>${list.map((a) => {
      const pub = !a.meta?.hidden, ana = a.meta?.analytics !== false;
      const note = pub && ana ? 'In Publish and Insights' : pub ? 'In Publish only' : ana ? 'In Insights only' : 'Hidden everywhere';
      return `<div class="vis-row">${avatar(a)}
        <span class="who"><b>${esc(a.name)}</b><span>${note}</span></span>
        <span class="sws">${sw(a, 'publish', pub, 'Publish')}${sw(a, 'analytics', ana, 'Analytics')}</span></div>`;
    }).join('')}</div>`;
  }).join('');
}
async function toggleSwitch(id, kind) {
  const a = state.accounts.find((x) => x.id === id);
  if (!a) return;
  const before = { ...(a.meta || {}) };
  const patch = kind === 'publish' ? { hidden: !a.meta?.hidden } : { analytics: a.meta?.analytics === false };
  a.meta = { ...(a.meta || {}), ...patch };
  if (patch.hidden) state.selected.delete(id);
  renderVisibility(); renderDestinations(); renderAccounts();
  try {
    await api(`/api/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
    if (kind === 'analytics') toast(patch.analytics ? `${a.name} is back in Insights` : `${a.name} is left out of Insights`);
  } catch (e) { a.meta = before; renderVisibility(); renderDestinations(); renderAccounts(); toast(e.message, 'bad'); }
}
$('#visList').addEventListener('click', (e) => { const b = e.target.closest('[data-sw]'); if (b) toggleSwitch(b.dataset.id, b.dataset.sw); });
function renderAccounts() {
  const el = $('#accountList');
  if (!state.accounts.length) { el.innerHTML = '<p class="muted">Nothing connected yet. Add your accounts to start publishing.</p>'; return; }
  el.innerHTML = state.accounts.map((a) => `<div class="acct">${avatar(a)}
    <span class="who"><b>${esc(a.name)}</b><span>${PLATFORM[a.platform].name}${a.meta?.pageName ? `, via ${esc(a.meta.pageName)}` : ''}${a.meta?.handle ? `, ${esc(a.meta.handle)}` : ''}${a.meta?.hidden ? ', hidden from Publish' : ''}${a.meta?.analytics === false ? ', not in Insights' : ''}</span></span>
    <span class="acct-actions"><button class="linkbtn" data-check="${esc(a.id)}">Check access</button><button class="linkbtn danger" data-remove="${esc(a.id)}">Disconnect</button></span></div>
    <div class="check-out hidden" id="chk-${esc(a.id.replace(/[^\w-]/g, '_'))}"></div>`).join('');
}
$('#accountList').addEventListener('click', async (e) => {
  const c = e.target.closest('[data-check]');
  if (c) {
    const box = $(`#chk-${c.dataset.check.replace(/[^\w-]/g, '_')}`);
    box.classList.remove('hidden');
    box.innerHTML = '<span class="small muted">Checking with the platform…</span>';
    try {
      const r = await api(`/api/accounts/${encodeURIComponent(c.dataset.check)}/check`);
      box.innerHTML = `
        ${r.scopes ? `<p class="small"><b>Permissions on this login:</b> ${r.scopes.map(esc).join(', ') || 'none'}</p>` : ''}
        ${r.missing?.length ? `<p class="small bad-text"><b>Missing:</b> ${r.missing.map(esc).join(', ')}. Add ${r.missing.length > 1 ? 'them' : 'it'} to your app, then reconnect or make a new token.</p>` : r.scopes ? '<p class="small ok-text">All needed permissions are there.</p>' : ''}
        ${r.expires ? `<p class="small muted">Valid: ${r.valid === false ? 'no' : 'yes'}, expires: ${esc(r.expires)}</p>` : ''}
        ${r.note ? `<p class="small muted">${esc(r.note)}</p>` : ''}
        <ul class="checklist">${r.tests.map((t) => `<li class="${t.ok ? 'ok' : 'bad'}"><b>${t.ok ? 'Works' : 'Fails'}</b> ${esc(t.name)}${t.error ? `<span>${esc(t.error)}</span>` : ''}</li>`).join('')}</ul>`;
    } catch (err) { box.innerHTML = `<p class="error-text">${esc(err.message)}</p>`; }
    return;
  }
  const b = e.target.closest('[data-remove]'); if (!b) return;
  if (!confirm('Disconnect this account? Scheduled posts to it will fail.')) return;
  try { await api(`/api/accounts/${encodeURIComponent(b.dataset.remove)}`, { method: 'DELETE' }); loadAccounts(); }
  catch (err) { toast(err.message, 'bad'); }
});
$('#metaTokenBtn').addEventListener('click', async () => {
  const btn = $('#metaTokenBtn');
  const token = $('#metaToken').value.trim();
  if (!token) return toast('Paste your token first', 'bad');
  btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    const r = await api('/api/accounts/meta-token', { method: 'POST', body: { token } });
    $('#metaToken').value = '';
    toast(`Connected ${r.fb} Facebook Page${r.fb === 1 ? '' : 's'} and ${r.ig} Instagram account${r.ig === 1 ? '' : 's'}`);
    loadAccounts();
  } catch (e) { toast(e.message, 'bad'); }
  finally { btn.disabled = false; btn.textContent = 'Connect with token'; }
});

async function loadSetup() {
  try {
    const s = await api('/api/status');
    const row = (label, ok, okText = 'Set', noText = 'Missing') => `<div class="row"><span>${label}</span><span class="${ok ? 'ok' : 'no'}">${ok ? okText : noText}</span></div>`;
    $('#setupInfo').innerHTML = `
      ${row('Public address', !!s.publicUrl, esc(s.publicUrl || ''), 'Not set')}
      ${row('Google keys (YouTube and Drive)', s.google)}
      ${row('Meta keys (Facebook and Instagram)', s.meta, 'Set', 'Optional with a token')}
      ${row('AI writing (Groq)', s.ai, 'On', 'Add GROQ_API_KEY')}
      ${row('File storage', true, s.storage === 'r2' ? 'Cloudflare R2' : 'Google Drive')}
      <p class="small muted">Redirect addresses for Google Cloud and Meta:</p>
      <p class="small">Google <code>${esc(s.redirects.google)}</code></p>
      <p class="small">Meta <code>${esc(s.redirects.meta)}</code></p>`;
  } catch {}
}

// ---------------- AI tools (MCP) ----------------
let mcpCreated = null; // shown until you leave Settings
async function loadMcp(justCreated) {
  if (justCreated) mcpCreated = justCreated;
  justCreated = mcpCreated;
  const box = $('#mcpBox');
  try {
    const m = await api('/api/mcp');
    const created = justCreated ? `
      <div class="mcp-new">
        <p class="small"><b>Your connector URL.</b> Copy it now: it won't be shown again. Anyone with it can read your analytics.</p>
        <div class="copyrow"><input readonly value="${esc(justCreated.url)}" id="mcpUrl"><button class="btn primary sm" id="mcpCopy">Copy</button></div>
      </div>` : '';
    box.innerHTML = `
      ${created}
      <div class="setup">
        <div class="row"><span>Status</span><span class="${m.enabled ? 'ok' : 'no'}">${m.enabled ? `On, key ending ${esc(m.hint)}` : 'Off'}</span></div>
        <div class="row"><span>Server address</span><code>${esc(m.endpoint)}</code></div>
      </div>
      <div class="mcp-actions">
        <button class="btn ${m.enabled ? '' : 'primary'} sm" id="mcpCreate">${m.enabled ? 'Create a new URL' : 'Create connector URL'}</button>
        ${m.enabled ? '<button class="linkbtn danger" id="mcpRevoke">Turn off</button>' : ''}
      </div>
      <details class="howto">
        <summary>How to connect</summary>
        <ol class="small">
          <li><b>Claude:</b> Settings, Connectors, Add custom connector. Name it LaunchPad and paste the URL.</li>
          <li><b>ChatGPT:</b> Settings, Apps and Connectors, Create (developer mode). Paste the URL and choose no authentication.</li>
          <li><b>Cursor, VS Code and other MCP apps:</b> add a remote MCP server with the URL.</li>
        </ol>
        <p class="small muted">Then ask things like "How did my Shorts do this month?" or "What should I post next week to grow faster?"</p>
      </details>`;
    $('#mcpCreate').addEventListener('click', async () => {
      if (m.enabled && !confirm('Create a new URL? The old one stops working right away.')) return;
      try { loadMcp(await api('/api/mcp/key', { method: 'POST' })); } catch (e) { toast(e.message, 'bad'); }
    });
    $('#mcpRevoke')?.addEventListener('click', async () => {
      if (!confirm('Turn off AI tool access? Connected tools stop working.')) return;
      try { await api('/api/mcp/key', { method: 'DELETE' }); mcpCreated = null; loadMcp(); toast('AI tool access turned off'); } catch (e) { toast(e.message, 'bad'); }
    });
    $('#mcpCopy')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#mcpUrl').value); toast('Copied'); } catch { $('#mcpUrl').select(); }
    });
  } catch (e) { box.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; }
}

// ---------------- Boost: score, AI fixes, best time ----------------
const HOOK_WORDS = /\?|\d|\b(why|how|what|secret|never|nobody|truth|real|hidden|mystery|impossible|shocking)\b|কেন|কী|কিভাবে|রহস্য|গোপন|সত্যি/i;
const CTA_WORDS = /follow|subscribe|comment|part 2|share|save|ফলো|সাবস্ক্রাইব|কমেন্ট|পর্ব/i;
function boostUpdate() {
  const box = $('#boostChecks'); if (!box) return;
  const title = $('#title').value.trim(), cap = $('#caption').value, first = cap.split('\n')[0].trim();
  const tags = (cap.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  const targets = selectedTargets(), yt = targets.some((t) => t.acc.platform === 'youtube');
  const idsKey = targets.map((t) => t.acc.id).join(',');
  if (state.when === 'later' && idsKey !== state.bestKey) { state.bestKey = idsKey; loadBestTimes(); }
  $('#titleBWrap').classList.toggle('hidden', !yt || state.type === 'post');
  const ts = state.when === 'later' ? scheduledTs() : null;
  const best = state.bestHours || [];
  const atBest = ts && best.length && best.some((h) => Math.abs(new Date(ts).getHours() - new Date(h.at).getHours()) === 0);
  const checks = [
    { ok: !!(state.media || state.type === 'post'), pts: 15, text: 'Video or image attached' },
    { ok: title.length >= 20 && title.length <= 70, pts: 15, text: title ? (title.length > 70 ? `Shorten the title (${title.length}/70 characters)` : title.length < 20 ? 'Make the title a bit longer and more specific' : 'Title length is right') : 'Add a title' },
    { ok: HOOK_WORDS.test(title), pts: 15, text: HOOK_WORDS.test(title) ? 'Title has a hook (question, number or curiosity)' : 'Add a hook to the title: a question, a number or a surprising word' },
    { ok: first.length > 0 && first.length <= 80, pts: 10, text: first ? (first.length > 80 ? 'Make the caption’s first line shorter: it’s all most people see' : 'Caption opens with a short first line') : 'Write a first line for the caption' },
    { ok: tags >= 3 && tags <= 8, pts: 15, text: tags < 3 ? `Add hashtags (${tags} now, aim for 3 to 8)` : tags > 8 ? `Too many hashtags (${tags}); keep 3 to 8` : `${tags} hashtags` },
    { ok: CTA_WORDS.test(cap), pts: 5, text: CTA_WORDS.test(cap) ? 'Caption asks viewers to act' : 'Ask viewers to follow, comment or watch part 2' },
    { ok: !!$('#firstComment').value.trim(), pts: 10, text: $('#firstComment').value.trim() ? 'First comment ready' : 'Add a first comment to start the conversation' },
    { ok: state.when !== 'later' ? null : !!atBest, pts: 10, text: state.when !== 'later' ? 'Posting now (schedule for your best time to score higher)' : atBest ? 'Scheduled at one of your best hours' : 'Pick one of your best times below' },
    ...(yt && state.type !== 'post' ? [{ ok: !!$('#titleB').value.trim(), pts: 5, text: $('#titleB').value.trim() ? 'YouTube title test is on' : 'Add a title B to test on YouTube' }] : []),
  ];
  const max = checks.reduce((s2, c) => s2 + c.pts, 0);
  const got = checks.reduce((s2, c) => s2 + (c.ok ? c.pts : c.ok === null ? c.pts / 2 : 0), 0);
  const score = Math.round((got / max) * 100);
  $('#boostScore').textContent = `${score}`;
  $('#boostScore').className = `boost-score ${score >= 80 ? 'hi' : score >= 55 ? 'mid' : 'lo'}`;
  box.innerHTML = checks.map((c) => `<li class="${c.ok ? 'ok' : c.ok === null ? 'na' : ''}">${esc(c.text)}</li>`).join('');
}
['#title', '#caption', '#firstComment', '#titleB'].forEach((sel) => $(sel)?.addEventListener('input', boostUpdate));
$('#when')?.addEventListener('change', boostUpdate);
let bestTimer = null;
function loadBestTimes() {
  clearTimeout(bestTimer);
  bestTimer = setTimeout(async () => {
    const ids = selectedTargets().map((t) => t.acc.id);
    const box = $('#bestTimes');
    if (!ids.length) { box.classList.add('hidden'); return; }
    try {
      const r = await api(`/api/publish/besttime?accounts=${encodeURIComponent(ids.join(','))}`);
      state.bestHours = r.slots;
      box.innerHTML = `<span class="small muted">${r.source === 'your-posts' ? 'Your best times' : 'Good times to post'}:</span>` + r.slots.map((s2) => `<button type="button" class="chip best" data-best="${s2.at}">${esc(fmtLocal(s2.at))}${s2.lift ? ` <small>${s2.lift}×</small>` : ''}</button>`).join('');
      box.classList.toggle('hidden', !r.slots.length);
      boostUpdate();
    } catch { box.classList.add('hidden'); }
  }, 400);
}
$('#bestTimes')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-best]'); if (!b) return;
  $('#when').value = toInputValue(+b.dataset.best); updateWhenInfo(); updateSubmit();
});
$('#boostAi')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const out = $('#boostAiOut');
  btn.disabled = true; btn.textContent = 'Thinking…';
  try {
    const g = getScope();
    const r = await api('/api/publish/improve', { method: 'POST', body: { title: $('#title').value, caption: $('#caption').value, type: state.type, platforms: [...new Set(selectedTargets().map((t) => t.acc.platform))], scope: g.type === 'all' ? 'all' : `${g.type}:${g.id}` } });
    out.innerHTML = `<div class="ai-sugg">
      ${r.titles.length ? `<span class="small muted">Tap a title to use it</span><div class="chips">${r.titles.map((t) => `<button type="button" class="chip" data-ai-title="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      ${r.hookLine ? `<button type="button" class="linkbtn" data-ai-hook="${esc(r.hookLine)}">Start the caption with: “${esc(r.hookLine)}”</button>` : ''}
      ${r.hashtags.length ? `<button type="button" class="linkbtn" data-ai-tags="${esc(r.hashtags.join(' '))}">Add hashtags: ${esc(r.hashtags.join(' '))}</button>` : ''}
      ${r.firstComment ? `<button type="button" class="linkbtn" data-ai-first="${esc(r.firstComment)}">First comment: “${esc(r.firstComment)}”</button>` : ''}
      ${r.titleB ? `<button type="button" class="linkbtn" data-ai-b="${esc(r.titleB)}">Title B: “${esc(r.titleB)}”</button>` : ''}
      ${r.why ? `<small class="muted">${esc(r.why)}</small>` : ''}</div>`;
  } catch (err) { out.innerHTML = `<p class="error-text">${esc(err.message)}</p>`; }
  btn.disabled = false; btn.textContent = 'Fix with AI';
});
$('#boostAiOut')?.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.aiTitle) $('#title').value = b.dataset.aiTitle;
  if (b.dataset.aiHook) $('#caption').value = `${b.dataset.aiHook}\n${$('#caption').value.replace(/^\s+/, '')}`;
  if (b.dataset.aiTags) $('#caption').value = `${$('#caption').value.trimEnd()}\n\n${b.dataset.aiTags}`;
  if (b.dataset.aiFirst) $('#firstComment').value = b.dataset.aiFirst;
  if (b.dataset.aiB) $('#titleB').value = b.dataset.aiB;
  b.classList.add('used'); updateCounts(); boostUpdate();
});

// ---------------- Grow → Publish ----------------
function useIdea(i) {
  setType(i.format === 'long' ? 'long' : 'short');
  if (i.scheduledAt && i.scheduledAt > Date.now()) { setWhen('later'); $('#when').value = toInputValue(i.scheduledAt); updateWhenInfo(); updateSubmit(); }
  $('#title').value = String(i.title || '').slice(0, 100);
  $('#caption').value = i.caption || i.hook || '';
  $('#aiTopic').value = [i.title, i.angle, i.hook ? `Opening line: ${i.hook}` : ''].filter(Boolean).join('\n').slice(0, 2000);
  updateCounts();
  setTab('compose');
  toast('Idea added to Publish. Upload your video, then use AI writing to polish the caption.');
}

// ---------------- Boot ----------------
async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return; }
  state.me = me.user || { role: 'owner', status: 'approved' };
  if (state.me.status !== 'approved') return showPending(state.me);
  showApp();
  setupAccountUi();
  const params = new URLSearchParams(location.search);
  if (params.get('connected')) toast(`Connected ${params.get('connected')}`);
  if (params.get('error')) toast(params.get('error'), 'bad');
  if (params.has('connected') || params.has('error')) history.replaceState(null, '', location.pathname + location.hash);

  try { const s = await api('/api/status'); state.storage = s.storage || 'drive'; state.aiOn = !!s.ai; } catch {}
  if (!insights) {
    mountScope({ goto: setTab });
    insights = mountInsights({ api, toast, setTab });
    grow = mountGrow({ api, toast, useIdea });
    chat = mountChat({ api, toast });
    earn = mountEarn({ api, toast });
  }
  quickTimes();
  ytSummary();
  setType('short');
  updateCounts();
  await loadAccounts();
  loadPosts();
  const tab = (location.hash || '#insights').slice(1);
  setTab(TABS.includes(tab) ? tab : 'insights');
}

const TABS = ['insights', 'grow', 'earn', 'chat', 'compose', 'queue', 'accounts', 'settings'];
window.addEventListener('hashchange', () => {
  const t = location.hash.slice(1);
  if (TABS.includes(t) && $(`#tab-${t}`).classList.contains('hidden') && !$('#app').classList.contains('hidden')) setTab(t);
});

setInterval(() => {
  if (document.visibilityState === 'visible' && !$('#app').classList.contains('hidden')) {
    if (!$('#tab-queue').classList.contains('hidden')) loadPosts();
    quickTimes();
  }
}, 20_000);

boot();
