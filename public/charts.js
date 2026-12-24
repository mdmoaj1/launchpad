// Small, dependency-free SVG charts: line (with crosshair tooltip + table view), horizontal bars, sparkline.
const NS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fmtCompact = (n) => (n == null ? '–' : new Intl.NumberFormat('en-US', { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: n >= 10000 ? 1 : 0 }).format(n));
export const fmtFull = (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));
const fmtDay = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function niceTicks(max, count = 4) {
  if (!max || max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}
function niceTicksSigned(min, max, count = 4) {
  if (min >= 0) return niceTicks(max, count);
  const span = max - min || 1;
  const raw = span / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}

/**
 * Line chart. opts: { dates: [...], series: [{ key, name, color, values: [num|null] }], format, height, caption }
 */
export function lineChart(host, opts) {
  host.innerHTML = '';
  const xf = opts.xFormat || fmtDay, tf = opts.tickFormat || fmtCompact;
  host.classList.add('lc');
  const fmt = opts.format || fmtCompact;
  const series = opts.series.filter((s) => s.values.some((v) => v != null));
  if (!series.length) {
    host.innerHTML = `<div class="chart-empty">${esc(opts.empty || 'No data for this period yet.')}</div>`;
    return;
  }

  // Legend (2+ series)
  if (series.length > 1) {
    const lg = document.createElement('div');
    lg.className = 'legend';
    lg.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('');
    host.appendChild(lg);
  }

  const wrap = document.createElement('div');
  wrap.className = 'lc-plot';
  host.appendChild(wrap);
  const tip = document.createElement('div');
  tip.className = 'lc-tip hidden';
  wrap.appendChild(tip);

  const draw = () => {
    wrap.querySelector('svg')?.remove();
    const W = Math.max(280, wrap.clientWidth), H = opts.height || 260;
    const m = { t: 12, r: series.length > 1 ? 74 : 16, b: 28, l: 46 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const all = series.flatMap((s) => s.values.filter((v) => v != null));
    const ticks = opts.yMax ? niceTicks(opts.yMax) : niceTicksSigned(Math.min(0, ...all), Math.max(...all, 1));
    const y0 = ticks[0], y1 = ticks.at(-1);
    const n = opts.dates.length;
    const x = (i) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
    const y = (v) => m.t + ih - ((v - y0) / (y1 - y0 || 1)) * ih;

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.caption || 'Line chart');
    let html = '';
    for (const t of ticks) {
      html += `<line class="grid ${t === 0 ? 'zero' : ''}" x1="${m.l}" x2="${m.l + iw}" y1="${y(t)}" y2="${y(t)}"/>`;
      html += `<text class="tick" x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${esc(tf(t))}</text>`;
    }
    // Evenly spaced date ticks: first, every `step` days, and the last one if it isn't crowded
    const want = W < 480 ? 4 : 7;
    const step = Math.max(1, Math.ceil((n - 1) / Math.max(1, want - 1)));
    const idx = [];
    for (let i = 0; i < n; i += step) idx.push(i);
    if (n > 1 && idx.at(-1) !== n - 1) { if (n - 1 - idx.at(-1) < step / 2) idx.pop(); idx.push(n - 1); }
    idx.forEach((i, k) => {
      html += `<text class="tick" x="${x(i)}" y="${H - 8}" text-anchor="${k === 0 ? 'start' : k === idx.length - 1 ? 'end' : 'middle'}">${esc(xf(opts.dates[i]))}</text>`;
    });
    const ends = [];
    for (const s of series) {
      let d = '', area = '', started = false, first = null, last = null;
      s.values.forEach((v, i) => {
        if (v == null) { started = false; return; }
        d += `${started ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        started = true;
        if (first == null) first = i;
        last = i;
      });
      if (series.length === 1 && first != null) {
        area = `M${x(first)},${y(Math.max(0, y0))}` + s.values.map((v, i) => (v == null || i < first || i > last ? '' : `L${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('') + `L${x(last)},${y(Math.max(0, y0))}Z`;
        html += `<path d="${area}" fill="${s.color}" opacity=".1"/>`;
      }
      html += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="5 4"' : ''}/>`;
      if (last != null) {
        html += `<circle cx="${x(last)}" cy="${y(s.values[last])}" r="4" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`;
        ends.push({ s, yPos: y(s.values[last]), v: s.values[last] });
      }
    }
    // End labels (de-overlapped), only for multi-series
    if (series.length > 1) {
      ends.sort((a, b) => a.yPos - b.yPos);
      for (let i = 1; i < ends.length; i++) if (ends[i].yPos - ends[i - 1].yPos < 14) ends[i].yPos = ends[i - 1].yPos + 14;
      for (const e of ends) html += `<text class="endlabel" x="${m.l + iw + 8}" y="${e.yPos + 4}">${esc(e.s.short || e.s.name)} ${esc(tf(e.v))}</text>`;
    }
    html += `<line class="cross hidden" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}"/>`;
    html += `<rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent"/>`;
    svg.innerHTML = html;
    wrap.prepend(svg);

    const cross = svg.querySelector('.cross');
    const hit = svg.querySelector('.hit');
    const move = (clientX) => {
      const r = svg.getBoundingClientRect();
      const px = ((clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.classList.remove('hidden');
      tip.innerHTML = `<b>${esc(xf(opts.dates[i]))}</b>` + series.map((s) => `<div><i style="background:${s.color}"></i>${esc(s.name)}<span>${s.values[i] == null ? '–' : esc(fmt(s.values[i]))}</span></div>`).join('');
      tip.classList.remove('hidden');
      const left = (x(i) / W) * r.width;
      tip.style.left = `${Math.min(r.width - tip.offsetWidth - 4, Math.max(4, left + 12 > r.width / 2 ? left - tip.offsetWidth - 12 : left + 12))}px`;
      tip.style.top = '8px';
    };
    hit.addEventListener('pointermove', (e) => move(e.clientX));
    hit.addEventListener('pointerdown', (e) => move(e.clientX));
    hit.addEventListener('pointerleave', () => { cross.classList.add('hidden'); tip.classList.add('hidden'); });
  };
  draw();
  const ro = new ResizeObserver(() => draw());
  ro.observe(wrap);

  // Table view
  const tbtn = document.createElement('button');
  tbtn.className = 'linkbtn table-toggle';
  tbtn.textContent = 'Show as table';
  const table = document.createElement('div');
  table.className = 'chart-table hidden';
  table.innerHTML = `<table><thead><tr><th>${esc(opts.xLabel || 'Date')}</th>${series.map((s) => `<th>${esc(s.name)}</th>`).join('')}</tr></thead><tbody>${opts.dates.map((d, i) => `<tr><td>${esc(xf(d))}</td>${series.map((s) => `<td>${s.values[i] == null ? '–' : esc(fmt(s.values[i]))}</td>`).join('')}</tr>`)[opts.keepOrder ? 'slice' : 'reverse']().join('')}</tbody></table>`;
  tbtn.addEventListener('click', () => { const open = table.classList.toggle('hidden') === false; tbtn.textContent = open ? 'Hide table' : 'Show as table'; });
  host.append(tbtn, table);
}

/** Horizontal bars with value at the tip. rows: [{ label, value }] */
export function barList(host, rows, { color = 'var(--ink)', format = fmtCompact, empty = 'No data yet.' } = {}) {
  if (!rows?.length) { host.innerHTML = `<div class="chart-empty">${esc(empty)}</div>`; return; }
  const max = Math.max(...rows.map((r) => r.value), 1);
  const total = rows.reduce((s, r) => s + r.value, 0);
  host.innerHTML = `<ul class="bars">${rows.map((r) => `
    <li title="${esc(r.label)}: ${esc(fmtFull(r.value))} (${Math.round((r.value / total) * 100)}%)">
      <span class="bl">${esc(r.label)}</span>
      <span class="bt"><span class="bf" style="width:${Math.max(2, (r.value / max) * 100)}%;background:${color}"></span><span class="bv">${esc(format(r.value))}</span></span>
    </li>`).join('')}</ul>`;
}

/** Tiny sparkline (single series, no axes). */
export function sparkline(values, color = 'var(--ink)') {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return '';
  const W = 120, H = 32, min = Math.min(...v), max = Math.max(...v);
  const pts = values.map((val, i) => (val == null ? null : [(i / (values.length - 1)) * W, H - 3 - ((val - min) / (max - min || 1)) * (H - 6)])).filter(Boolean);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}
