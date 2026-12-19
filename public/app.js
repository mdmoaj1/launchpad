// LaunchPad dashboard (vanilla JS, no build step)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CHUNK = 20 * 1024 * 1024; // 20 MB upload parts
const US_TZ = 'America/New_York';
const PLATFORM = { youtube: { label: 'YouTube', letter: '▶' }, facebook: { label: 'Facebook', letter: 'f' }, instagram: { label: 'Instagram', letter: '◎' } };
const FORMAT_LABEL = { short: 'Short', video: 'Video', reel: 'Reel', post: 'Post' };

const state = {
  accounts: [],
  posts: [],
  type: 'short',
  when: 'now',
  media: null, // { key, kind, url, name }
  uploading: false,
  selected: new Set(JSON.parse(localStorageGet('lp.selected') || '[]')),
  filter: 'upcoming',
  storage: 'drive',
};

function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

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

// ---------------- Time helpers ----------------
function tzOffsetMs(ts, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ts)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}
function zonedToTs(y, mo, d, h, mi, tz) {
  let guess = Date.UTC(y, mo, d, h, mi);
  guess -= tzOffsetMs(guess, tz);
  return Date.UTC(y, mo, d, h, mi) - tzOffsetMs(guess, tz);
}
function partsIn(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric' })
    .formatToParts(new Date(ts)).map((x) => [x.type, +x.value || x.value]));
  return { y: p.year, mo: p.month - 1, d: p.day, h: p.hour };
}
/** Next occurrence of hh:mm US Eastern, `dayOffset` days from today in ET. */
function nextEt(hour, minute = 0, dayOffset = 0) {
  const n = partsIn(Date.now(), US_TZ);
  let ts = zonedToTs(n.y, n.mo, n.d + dayOffset, hour, minute, US_TZ);
  if (dayOffset === 0 && ts < Date.now() + 5 * 60_000) ts = zonedToTs(n.y, n.mo, n.d + 1, hour, minute, US_TZ);
  return ts;
}
const fmtLocal = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const fmtEt = (ts) => new Date(ts).toLocaleString('en-US', { timeZone: US_TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function toInputValue(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function dayLabel(ts) {
  const d = new Date(ts); const today = new Date();
  const diff = Math.round((new Date(d.toDateString()) - new Date(today.toDateString())) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
}
const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB');

// ---------------- Auth ----------------
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#password').focus(); }
function showApp() { $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); }

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    await boot();
  } catch (err) { $('#loginError').textContent = err.message; }
});
$('#logoutBtn').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); });

// ---------------- Tabs ----------------
function setTab(name) {
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${name}`));
  if (location.hash !== `#${name}`) history.replaceState(null, '', `${location.pathname}${location.search}#${name}`);
  if (name === 'queue') loadPosts();
  if (name === 'accounts') { loadAccounts(); loadSetup(); }
  window.scrollTo({ top: 0 });
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
document.addEventListener('click', (e) => { const a = e.target.closest('[data-goto]'); if (a) { e.preventDefault(); setTab(a.dataset.goto); } });

// ---------------- Compose: type ----------------
const ACCEPT = { short: 'video/*', long: 'video/*', post: 'image/*,video/*' };
const HINT = { short: 'Vertical 9:16 MP4, up to 3 min for Shorts', long: 'Any MP4 / MOV video', post: 'JPEG / PNG image (or leave empty for a text post on Facebook)' };

function setType(type) {
  state.type = type;
  $$('#typeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  $('#fileInput').accept = ACCEPT[type];
  $('#dropHint').textContent = HINT[type];
  $('#linkWrap').classList.toggle('hidden', type !== 'post');
  if (state.media && type !== 'post' && state.media.kind !== 'video') clearMedia();
  renderDestinations();
}
$('#typeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setType(b.dataset.type); });

// ---------------- Compose: counters ----------------
function updateCounts() {
  const t = $('#title').value.length; const c = $('#caption').value.length;
  $('#titleCount').textContent = `${t}/100`;
  $('#captionCount').textContent = `${c}/2200`;
  $('#captionCount').classList.toggle('over', c > 2200);
  const tags = ($('#caption').value.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  $('#hashtagInfo').textContent = tags ? `${tags} hashtag${tags > 1 ? 's' : ''}${tags > 30 ? ' (Instagram allows max 30)' : ''}` : '';
}
$('#title').addEventListener('input', updateCounts);
$('#caption').addEventListener('input', updateCounts);

// ---------------- Compose: upload ----------------
const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
$('#fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) handleFile(f); e.target.value = ''; });

async function toJpeg(file) {
  if (/^image\/jpe?g$/.test(file.type)) return file;
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

function uploadPart(url, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let data = {}; try { data = JSON.parse(xhr.responseText); } catch {}
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(blob);
  });
}

const DRIVE_CHUNK = 16 * 1024 * 1024; // must be a multiple of 256 KB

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

/** Upload straight from the browser to the owner's Google Drive (resumable, chunked). */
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
  if (!init.ok) {
    const e = await init.json().catch(() => ({}));
    throw new Error('Google Drive: ' + (e.error?.message || init.statusText));
  }
  const session = init.headers.get('location');
  if (!session) throw new Error('Google Drive did not start the upload');

  let offset = 0, fileId = null, fails = 0;
  while (fileId === null) {
    const end = Math.min(file.size, offset + DRIVE_CHUNK);
    const chunk = file.slice(offset, end);
    let xhr;
    try {
      xhr = await xhrPut(session, chunk, { 'content-range': `bytes ${offset}-${end - 1}/${file.size}` }, (n) => progress(offset + n));
    } catch (e) { xhr = null; }

    if (xhr && (xhr.status === 200 || xhr.status === 201)) {
      fileId = JSON.parse(xhr.responseText).id;
    } else if (xhr && xhr.status === 308) {
      const r = xhr.getResponseHeader('range');
      offset = r ? Number(r.split('-')[1]) + 1 : end;
      fails = 0;
    } else {
      if (++fails > 4) throw new Error(`Upload to Google Drive failed${xhr ? ` (${xhr.status})` : ''}`);
      await new Promise((r) => setTimeout(r, 1500 * fails));
      // Ask Drive how much it already has, then continue from there
      try {
        const q = await xhrPut(session, null, { 'content-range': `bytes */${file.size}` });
        if (q.status === 200 || q.status === 201) fileId = JSON.parse(q.responseText).id;
        else if (q.status === 308) { const r = q.getResponseHeader('range'); offset = r ? Number(r.split('-')[1]) + 1 : 0; }
      } catch {}
    }
  }
  return api('/api/media/drive-complete', { method: 'POST', body: { accountId: s.accountId, fileId, filename: file.name, contentType: file.type } });
}

/** Upload through the Worker into Cloudflare R2 (only if R2 is set up). */
async function uploadToR2(file, progress) {
  const created = await api('/api/media/create', { method: 'POST', body: { filename: file.name, contentType: file.type, size: file.size } });
  try {
    const parts = [];
    const total = Math.max(1, Math.ceil(file.size / CHUNK));
    let done = 0;
    for (let i = 0; i < total; i++) {
      const blob = file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK));
      const url = `/api/media/part?key=${encodeURIComponent(created.key)}&uploadId=${encodeURIComponent(created.uploadId)}&part=${i + 1}`;
      let res, tries = 0;
      while (true) {
        try { res = await uploadPart(url, blob, (loaded) => progress(done + loaded)); break; }
        catch (e) { if (++tries >= 3) throw e; await new Promise((r) => setTimeout(r, 1500 * tries)); }
      }
      done += blob.size;
      parts.push({ partNumber: res.partNumber, etag: res.etag });
    }
    return await api('/api/media/complete', { method: 'POST', body: { key: created.key, uploadId: created.uploadId, parts, filename: file.name, contentType: file.type } });
  } catch (e) {
    api('/api/media/abort', { method: 'POST', body: created }).catch(() => {});
    throw e;
  }
}

async function handleFile(file) {
  if (state.uploading) return toast('Wait for the current upload to finish');
  if (!/^(video|image)\//.test(file.type)) return toast('Choose a video or image file', 'bad');
  if (state.type !== 'post' && !file.type.startsWith('video/')) return toast('Shorts and long videos need a video file', 'bad');
  if (state.storage === 'drive' && !state.accounts.some((a) => a.platform === 'youtube')) {
    toast('Connect YouTube (your Google account) first. Uploads are stored in your Google Drive.', 'bad');
    return setTab('accounts');
  }

  if (file.type.startsWith('image/')) {
    try { file = await toJpeg(file); } catch { return toast('Could not read that image', 'bad'); }
  }

  clearMedia(true);
  showPreview(file);
  state.uploading = true;
  const bar = $('#progressBar'); const txt = $('#progressText');
  $('#progress').classList.remove('hidden');
  bar.style.width = '0%'; txt.textContent = 'Starting upload…';
  updateSubmit();

  const progress = (sent) => {
    const pct = Math.min(100, (sent / file.size) * 100);
    bar.style.width = pct + '%';
    txt.textContent = `Uploading ${pct.toFixed(0)}% · ${fmtSize(sent)} / ${fmtSize(file.size)}`;
  };

  try {
    const fin = state.storage === 'r2' ? await uploadToR2(file, progress) : await uploadToDrive(file, progress);
    state.media = { key: fin.key, kind: fin.kind, url: fin.url, name: file.name, size: fin.size };
    bar.style.width = '100%'; txt.textContent = `✓ Uploaded · ${fmtSize(fin.size)}`;
    setTimeout(() => $('#progress').classList.add('hidden'), 1500);
  } catch (e) {
    clearMedia();
    toast(e.message, 'bad');
  } finally {
    state.uploading = false;
    renderDestinations();
  }
}

function showPreview(file) {
  const url = URL.createObjectURL(file);
  const isVideo = file.type.startsWith('video/');
  const el = $('#dropPreview');
  el.innerHTML = `${isVideo ? `<video src="${url}" controls playsinline muted></video>` : `<img src="${url}" alt="">`}
    <button type="button" class="btn sm remove">✕ Remove</button>
    <span class="meta">${esc(file.name)} · ${fmtSize(file.size)}</span>`;
  el.classList.remove('hidden');
  $('#dropEmpty').classList.add('hidden');
  $('.remove', el).addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (!state.uploading) clearMedia(); });
  if (isVideo) {
    const v = $('video', el);
    v.addEventListener('loadedmetadata', () => {
      const vertical = v.videoHeight > v.videoWidth;
      const secs = Math.round(v.duration);
      const meta = $('.meta', el);
      meta.textContent += ` · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · ${vertical ? 'vertical' : 'horizontal'}`;
      if (state.type === 'short' && (!vertical || secs > 180)) toast(`Heads up: Shorts should be vertical and 3 min or less (this one is ${vertical ? '' : 'horizontal, '}${secs}s).`);
    });
  }
}

function clearMedia(keepUi = false) {
  state.media = null;
  if (!keepUi) {
    $('#dropPreview').innerHTML = '';
    $('#dropPreview').classList.add('hidden');
    $('#dropEmpty').classList.remove('hidden');
    $('#progress').classList.add('hidden');
  }
  renderDestinations();
}

// ---------------- Compose: destinations ----------------
function compatible(acc) {
  if (state.type === 'post') {
    if (acc.platform === 'youtube') return [false, 'YouTube needs a video'];
    if (acc.platform === 'instagram' && !state.media) return [false, 'Needs an image'];
    return [true, acc.platform === 'facebook' ? (state.media ? (state.media.kind === 'video' ? 'Video post' : 'Photo post') : 'Text post') : state.media?.kind === 'video' ? 'Reel' : 'Photo post'];
  }
  const fmt = { short: { youtube: 'Short', facebook: 'Reel', instagram: 'Reel' }, long: { youtube: 'Video', facebook: 'Video', instagram: 'Reel' } }[state.type];
  return [true, fmt[acc.platform]];
}

function avatar(acc) {
  const img = acc.avatar || acc.account_avatar;
  return `<span class="avatar" style="${img ? `background-image:url('${esc(img)}')` : ''}"><span class="pf ${acc.platform}">${PLATFORM[acc.platform].letter}</span></span>`;
}

function renderDestinations() {
  const list = $('#destList');
  $('#destEmpty').classList.toggle('hidden', state.accounts.length > 0);
  list.innerHTML = state.accounts.map((a) => {
    const [ok, note] = compatible(a);
    const on = ok && state.selected.has(a.id);
    return `<div class="dest ${on ? 'on' : ''} ${ok ? '' : 'disabled'}" data-id="${esc(a.id)}">
      ${avatar(a)}
      <div><div>${esc(a.name)}</div><div class="sub">${PLATFORM[a.platform].label} · ${esc(note)}</div></div>
      <span class="tick">${on ? '✓' : ''}</span></div>`;
  }).join('');
  const ytOn = state.accounts.some((a) => a.platform === 'youtube' && state.selected.has(a.id) && compatible(a)[0]);
  $('#titleWrap').classList.toggle('hidden', !ytOn && state.type === 'post');
  $('#ytOptions').classList.toggle('hidden', !ytOn);
  updateSubmit();
}
$('#destList').addEventListener('click', (e) => {
  const d = e.target.closest('.dest');
  if (!d || d.classList.contains('disabled')) return;
  const id = d.dataset.id;
  state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  localStorageSet('lp.selected', JSON.stringify([...state.selected]));
  renderDestinations();
});

// ---------------- Compose: when ----------------
function setWhen(w) {
  state.when = w;
  $$('#whenSeg button').forEach((b) => b.classList.toggle('active', b.dataset.when === w));
  $('#laterWrap').classList.toggle('hidden', w !== 'later');
  if (w === 'later' && !$('#when').value) $('#when').value = toInputValue(nextEt(19));
  updateWhenInfo();
  updateSubmit();
}
$('#whenSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setWhen(b.dataset.when); });
$('#when').addEventListener('input', () => { updateWhenInfo(); updateSubmit(); });

function quickTimes() {
  const opts = [
    ['In 1 hour', Date.now() + 3600_000],
    ['Next 7 PM ET', nextEt(19)],
    ['Next 9 PM ET', nextEt(21)],
    ['Tomorrow 12 PM ET', nextEt(12, 0, 1)],
    ['Tomorrow 7 PM ET', nextEt(19, 0, 1)],
  ];
  $('#quickTimes').innerHTML = opts.map(([l, ts]) => `<button type="button" class="chip" data-ts="${ts}">${l}</button>`).join('');
}
$('#quickTimes').addEventListener('click', (e) => {
  const c = e.target.closest('.chip'); if (!c) return;
  $('#when').value = toInputValue(+c.dataset.ts);
  updateWhenInfo(); updateSubmit();
});
function scheduledTs() { const v = $('#when').value; return v ? new Date(v).getTime() : NaN; }
function updateWhenInfo() {
  const ts = scheduledTs();
  $('#whenInfo').textContent = Number.isFinite(ts) ? `Your time: ${fmtLocal(ts)}  ·  US Eastern: ${fmtEt(ts)}${ts < Date.now() ? '  ·  ⚠ in the past, it will post right away' : ''}` : '';
}

// ---------------- Compose: submit ----------------
function selectedTargets() { return state.accounts.filter((a) => state.selected.has(a.id) && compatible(a)[0]); }
function updateSubmit() {
  const btn = $('#submitBtn');
  const n = selectedTargets().length;
  const ts = scheduledTs();
  btn.disabled = state.uploading || n === 0 || (state.type !== 'post' && !state.media);
  if (state.uploading) btn.textContent = '⏳ Uploading…';
  else if (state.when === 'later' && Number.isFinite(ts)) btn.textContent = `🗓️ Schedule for ${fmtLocal(ts)}`;
  else btn.textContent = `🚀 Publish now${n ? ` to ${n} account${n > 1 ? 's' : ''}` : ''}`;
}

$('#submitBtn').addEventListener('click', async () => {
  $('#composeError').textContent = '';
  const targets = selectedTargets();
  if (state.when === 'later' && !Number.isFinite(scheduledTs())) return ($('#composeError').textContent = 'Pick a date and time');
  const body = {
    type: state.type,
    title: $('#title').value.trim(),
    caption: $('#caption').value,
    link: state.type === 'post' ? $('#link').value.trim() : '',
    mediaKey: state.media?.key || null,
    scheduledAt: state.when === 'later' ? scheduledTs() : null,
    accounts: targets.map((a) => a.id),
    youtube: {
      privacy: $('#ytPrivacy').value,
      categoryId: $('#ytCategory').value,
      tags: $('#ytTags').value,
      synthetic: $('#ytSynthetic').checked,
      madeForKids: $('#ytKids').checked,
    },
  };
  const btn = $('#submitBtn');
  btn.disabled = true;
  try {
    await api('/api/posts', { method: 'POST', body });
    toast(state.when === 'later' ? `Scheduled for ${fmtLocal(body.scheduledAt)} ✓` : 'Queued! It goes out within about a minute ✓', 'good');
    resetComposer();
    setTab('queue');
  } catch (e) {
    $('#composeError').textContent = e.message;
  } finally { updateSubmit(); }
});

function resetComposer() {
  $('#title').value = ''; $('#caption').value = ''; $('#link').value = ''; $('#ytTags').value = '';
  $('#ytSynthetic').checked = false; $('#ytKids').checked = false;
  $('#when').value = '';
  clearMedia();
  setWhen('now');
  updateCounts();
}

// ---------------- Queue ----------------
$('#queueFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.filter = b.dataset.f;
  $$('#queueFilter button').forEach((x) => x.classList.toggle('active', x === b));
  renderPosts();
});
$('#refreshBtn').addEventListener('click', () => loadPosts());

async function loadPosts() {
  try {
    const { posts } = await api('/api/posts');
    state.posts = posts;
    renderPosts();
  } catch (e) { if (e.message !== 'Please log in') toast(e.message, 'bad'); }
}

function filterPost(p) {
  if (state.filter === 'upcoming') return p.status === 'scheduled' || p.status === 'publishing';
  if (state.filter === 'done') return p.status === 'published' || p.status === 'partial';
  if (state.filter === 'failed') return p.status === 'failed' || p.status === 'partial' || p.targets.some((t) => t.error);
  return true;
}

function renderPosts() {
  const active = state.posts.filter((p) => p.status === 'scheduled' || p.status === 'publishing').length;
  $('#queueBadge').textContent = active;
  $('#queueBadge').classList.toggle('hidden', !active);

  let posts = state.posts.filter(filterPost);
  if (state.filter === 'upcoming') posts = posts.slice().sort((a, b) => a.scheduled_at - b.scheduled_at);
  const list = $('#queueList');
  if (!posts.length) {
    list.innerHTML = `<div class="empty">${state.filter === 'upcoming' ? 'Nothing scheduled. <a href="#compose" data-goto="compose">Create a post →</a>' : 'Nothing here yet.'}</div>`;
    return;
  }
  let lastDay = '';
  list.innerHTML = posts.map((p) => {
    const day = dayLabel(p.scheduled_at);
    const header = day !== lastDay ? `<div class="day">${day}</div>` : '';
    lastDay = day;
    const thumb = p.media_url
      ? p.media_kind === 'video' ? `<video src="${esc(p.media_url)}#t=0.5" preload="metadata" muted playsinline></video>` : `<img src="${esc(p.media_url)}" loading="lazy" alt="">`
      : '📝';
    const title = p.title || (p.caption || '').split('\n')[0] || '(no caption)';
    const due = p.scheduled_at <= Date.now();
    const targets = p.targets.map((t) => {
      const label = `${PLATFORM[t.platform].label} ${FORMAT_LABEL[t.format] || ''}`;
      const icon = { published: '✓', failed: '✕', processing: '…', pending: due ? '…' : '' }[t.status] || '';
      const inner = `<span class="dot"></span>${esc(t.account_name || label)} · ${esc(FORMAT_LABEL[t.format] || t.format)} ${icon}`;
      return t.remote_url
        ? `<a class="tgt ${t.status}" href="${esc(t.remote_url)}" target="_blank" rel="noopener">${inner} ↗</a>`
        : `<span class="tgt ${t.status} ${due ? 'due' : ''}" title="${esc(t.error || t.status)}">${inner}</span>`;
    }).join('');
    const errors = p.targets.filter((t) => t.error && t.status !== 'published')
      .map((t) => `<div class="tgt-error">${esc(PLATFORM[t.platform].label)}: ${esc(t.error)}${t.status === 'pending' ? ' (retrying)' : ''}</div>`).join('');
    const canRetry = p.targets.some((t) => t.status === 'failed');
    const actions = [
      p.status === 'scheduled' ? `<button class="btn sm" data-act="now" data-id="${p.id}">🚀 Post now</button>` : '',
      canRetry ? `<button class="btn sm" data-act="retry" data-id="${p.id}">↻ Retry failed</button>` : '',
      `<button class="btn sm danger" data-act="delete" data-id="${p.id}">🗑 Delete</button>`,
    ].join('');
    return `${header}<div class="card"><div class="post">
      <div class="thumb">${thumb}</div>
      <div class="post-body">
        <div class="post-top"><div class="post-title">${esc(title)}</div><span class="pill ${p.status}">${p.status}</span></div>
        <div class="post-time">${fmtTime(p.scheduled_at)} · ${fmtEt(p.scheduled_at)} · ${p.type === 'short' ? 'Short/Reel' : p.type === 'long' ? 'Long video' : 'Post'}</div>
        <div class="targets">${targets}</div>
        ${errors}
        <div class="post-actions">${actions}</div>
      </div></div></div>`;
  }).join('');
}

$('#queueList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const { act, id } = b.dataset;
  try {
    if (act === 'delete') {
      const p = state.posts.find((x) => x.id === id);
      const msg = p?.status === 'published' || p?.status === 'partial'
        ? 'Remove this from LaunchPad? (It stays live on the platforms; delete it there if you want it gone.)'
        : 'Delete this scheduled post?';
      if (!confirm(msg)) return;
      await api(`/api/posts/${id}`, { method: 'DELETE' });
      toast('Deleted');
    } else if (act === 'retry') {
      await api(`/api/posts/${id}/retry`, { method: 'POST' });
      toast('Retrying within a minute');
    } else if (act === 'now') {
      await api(`/api/posts/${id}/reschedule`, { method: 'POST', body: { scheduledAt: Date.now() } });
      toast('Going out within about a minute 🚀', 'good');
    }
    loadPosts();
  } catch (err) { toast(err.message, 'bad'); }
});

// ---------------- Accounts ----------------
async function loadAccounts() {
  try {
    const { accounts } = await api('/api/accounts');
    state.accounts = accounts;
    for (const id of [...state.selected]) if (!accounts.some((a) => a.id === id)) state.selected.delete(id);
    if (!state.selected.size) accounts.forEach((a) => state.selected.add(a.id));
    renderDestinations();
    renderAccounts();
  } catch (e) { if (e.message !== 'Please log in') toast(e.message, 'bad'); }
}

function renderAccounts() {
  const el = $('#accountList');
  if (!state.accounts.length) { el.innerHTML = '<p class="muted">Nothing connected yet.</p>'; return; }
  el.innerHTML = state.accounts.map((a) => `<div class="acct">${avatar(a)}
    <div class="grow"><div>${esc(a.name)}</div><div class="muted small">${PLATFORM[a.platform].label}${a.meta?.pageName ? ` · via ${esc(a.meta.pageName)}` : ''}${a.meta?.handle ? ` · ${esc(a.meta.handle)}` : ''}</div></div>
    <button class="btn sm danger" data-remove="${esc(a.id)}">Remove</button></div>`).join('');
}
$('#accountList').addEventListener('click', async (e) => {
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
    toast(`Connected ${r.fb} Facebook Page(s), ${r.ig} Instagram account(s) ✓`, 'good');
    loadAccounts();
  } catch (e) { toast(e.message, 'bad'); }
  finally { btn.disabled = false; btn.textContent = 'Connect with token'; }
});

async function loadSetup() {
  try {
    const s = await api('/api/status');
    const row = (label, ok, extra = '') => `<div class="row"><span>${label}</span><span class="${ok ? 'ok' : 'no'}">${ok ? '✓ set' : '✕ missing'}${extra}</span></div>`;
    $('#setupInfo').innerHTML = `
      ${row('PUBLIC_URL', !!s.publicUrl, s.publicUrl ? '' : ' (using ' + esc(s.origin) + ')')}
      ${row('Google (YouTube) keys', s.google)}
      ${row('Meta (Facebook/Instagram) keys', s.meta)}
      <div class="row"><span>File storage</span><span class="ok">${s.storage === 'r2' ? 'Cloudflare R2' : 'Google Drive'}</span></div>
      <p class="small muted" style="margin-top:12px">Paste these redirect URLs into Google Cloud and Meta:</p>
      <p class="small">Google: <code>${esc(s.redirects.google)}</code></p>
      <p class="small">Meta: <code>${esc(s.redirects.meta)}</code></p>
      <p class="small muted">Graph API ${esc(s.graphVersion)}</p>`;
    if (!s.google || !s.meta) $('#setupBox').open = true;
  } catch {}
}

// ---------------- Boot ----------------
async function boot() {
  try { await api('/api/me'); } catch { return; }
  showApp();
  const params = new URLSearchParams(location.search);
  if (params.get('connected')) toast(`Connected: ${params.get('connected')} ✓`, 'good');
  if (params.get('error')) toast(params.get('error'), 'bad');
  if (params.has('connected') || params.has('error')) history.replaceState(null, '', location.pathname + location.hash);

  api('/api/status').then((st) => { state.storage = st.storage || 'drive'; }).catch(() => {});
  quickTimes();
  setType('short');
  updateCounts();
  await loadAccounts();
  loadPosts();
  const tab = (location.hash || '#compose').slice(1);
  setTab(['compose', 'queue', 'accounts'].includes(tab) ? tab : 'compose');
}

setInterval(() => {
  if (document.visibilityState === 'visible' && !$('#app').classList.contains('hidden')) {
    loadPosts();
    quickTimes();
  }
}, 20_000);

boot();
