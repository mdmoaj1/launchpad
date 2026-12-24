// AI chat about one brand or one channel. You must pick one; the AI only sees that one's data.
import { esc, md } from './growplus.js';
import { getAccountsList, getBrandsList, getScope } from './scope.js';

const $ = (s, el = document) => el.querySelector(s);
const PLAT = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' };
const SUGGEST = ['How did the last 28 days go?', 'Which of my videos should I make a part 2 of?', 'Why did my views drop?', 'What should I post this week?', 'When is the best time for me to post?', 'Which topics get me the most subscribers?'];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

export function mountChat({ api, toast }) {
  const root = $('#tab-chat');
  let scope = store.get('lp.chatScope', null);
  let busy = false;
  const histKey = () => `lp.chat.${scope}`;
  const history = () => store.get(histKey(), []);

  function options() {
    const brands = getBrandsList(), accounts = getAccountsList();
    const inBrand = (b) => accounts.filter((a) => a.meta?.brandId === b.id);
    return { brands: brands.map((b) => ({ key: `brand:${b.id}`, label: b.name, sub: inBrand(b).map((a) => PLAT[a.platform]).join(', ') || 'No accounts yet' })), accounts: accounts.map((a) => ({ key: `account:${a.id}`, label: a.name, sub: PLAT[a.platform], platform: a.platform })) };
  }
  const labelFor = (k) => { const o = options(); return [...o.brands, ...o.accounts].find((x) => x.key === k)?.label; };

  function render() {
    const o = options();
    if (scope && !labelFor(scope)) scope = null;
    // Default to the scope picked in the top bar when it's a brand or account
    if (!scope) { const g = getScope(); if (g.type !== 'all') scope = `${g.type}:${g.id}`; }
    const msgs = scope ? history() : [];
    root.innerHTML = `
      <div class="chat">
        <aside class="chat-pick" aria-label="Pick what to chat about">
          <h1>Chat</h1>
          <p class="small muted">Pick a brand or a channel. The AI only sees that one’s numbers.</p>
          <label class="field chat-select"><span>Chat about</span>
            <select id="chatScope"><option value="">Choose…</option>
              ${o.brands.length ? `<optgroup label="Brands">${o.brands.map((b) => `<option value="${esc(b.key)}" ${b.key === scope ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</optgroup>` : ''}
              <optgroup label="Channels and pages">${o.accounts.map((a) => `<option value="${esc(a.key)}" ${a.key === scope ? 'selected' : ''}>${esc(a.label)} (${a.sub})</option>`).join('')}</optgroup>
            </select></label>
          <div class="chat-list">
            ${o.brands.length ? `<h3>Brands</h3>${o.brands.map((b) => `<button type="button" class="chat-opt ${b.key === scope ? 'on' : ''}" data-scope="${esc(b.key)}"><b>${esc(b.label)}</b><small>${esc(b.sub)}</small></button>`).join('')}` : ''}
            <h3>Channels and pages</h3>${o.accounts.map((a) => `<button type="button" class="chat-opt ${a.key === scope ? 'on' : ''}" data-scope="${esc(a.key)}"><b><i class="dot ${a.platform}"></i>${esc(a.label)}</b><small>${a.sub}</small></button>`).join('')}
          </div>
        </aside>
        <section class="chat-main" aria-label="Conversation">
          ${scope ? `
            <div class="chat-head"><div><h2>${esc(labelFor(scope))}</h2><small class="muted">Answers use this ${scope.startsWith('brand:') ? 'brand’s' : 'channel’s'} stored analytics only.</small></div>${msgs.length ? '<button class="linkbtn" data-act="clear" type="button">New chat</button>' : ''}</div>
            <div class="chat-log" id="chatLog" aria-live="polite">
              ${msgs.length ? msgs.map((m) => `<div class="msg ${m.role}">${m.role === 'assistant' ? md(m.content) : `<p>${esc(m.content)}</p>`}</div>`).join('') : `
                <div class="chat-empty"><p>Ask anything about ${esc(labelFor(scope))}: what’s working, what to post next, why numbers moved.</p>
                <div class="chips">${SUGGEST.map((x) => `<button class="chip" type="button" data-ask="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>`}
              ${busy ? '<div class="msg assistant thinking"><span></span><span></span><span></span></div>' : ''}
            </div>
            <form class="chat-in" id="chatForm"><textarea id="chatText" rows="1" placeholder="Ask about ${esc(labelFor(scope))}" aria-label="Your question" ${busy ? 'disabled' : ''}></textarea><button class="btn primary" type="submit" ${busy ? 'disabled' : ''}>Send</button></form>`
          : `<div class="chat-none"><h2>Pick a brand or channel</h2><p class="muted">Choose which one to talk about. Each brand and channel keeps its own chat.</p></div>`}
        </section>
      </div>`;
    const log = $('#chatLog', root);
    if (log) log.scrollTop = log.scrollHeight;
    const ta = $('#chatText', root);
    if (ta) {
      ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatForm', root).requestSubmit(); } });
    }
  }

  async function ask(text) {
    if (!scope || busy || !text.trim()) return;
    const msgs = [...history(), { role: 'user', content: text.trim() }];
    store.set(histKey(), msgs.slice(-30));
    busy = true; render();
    try {
      const r = await api('/api/chat', { method: 'POST', body: { scope, messages: msgs } });
      store.set(histKey(), [...msgs, { role: 'assistant', content: r.answer }].slice(-30));
    } catch (e) {
      toast(e.message, 'bad');
      store.set(histKey(), msgs.slice(0, -1)); // let them resend
      busy = false; render();
      $('#chatText', root).value = text;
      return;
    }
    busy = false; render();
    $('#chatText', root)?.focus();
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.scope) { scope = b.dataset.scope; store.set('lp.chatScope', scope); render(); $('#chatText', root)?.focus(); }
    else if (b.dataset.ask) ask(b.dataset.ask);
    else if (b.dataset.act === 'clear') { store.set(histKey(), []); render(); }
  });
  root.addEventListener('change', (e) => { if (e.target.id === 'chatScope') { scope = e.target.value || null; store.set('lp.chatScope', scope); render(); } });
  root.addEventListener('submit', (e) => { if (e.target.id === 'chatForm') { e.preventDefault(); const t = $('#chatText', root).value; ask(t); } });

  return { load: render };
}
