/* Empyreal Data AI assistant: the chat bubble on www.empyrealdata.com.
   The AI runs in a separate Cloudflare Worker (private repo empyreal-chat), which
   holds the API key and the spending limits. Its address is data-api on #ed-chat.
   - The bubble appears only when the Worker says it is ready (key set, budget left).
     Empty data-api: no bubble and no requests at all.
   - Answers are shown as plain text; nothing from the AI is ever inserted as HTML.
   - The conversation is kept in this browser tab only (sessionStorage). */
(() => {
  'use strict';
  const root = document.getElementById('ed-chat');
  const api = root ? (root.dataset.api || '').trim().replace(/\/+$/, '') : '';
  if (!api) return;

  const MAX_CHARS = 500;          // the Worker refuses longer questions
  const MAX_SENT = 12;            // turns sent with each question
  const MAX_QUESTIONS = 20;       // per visit; the Worker also limits each visitor per day
  const STORE = 'edc-chat-v1';
  const EMAIL = 'info@empyrealdata.com';
  const PHONE = '1-800-292-0528';
  const GREETING = "Hi! I'm Empyreal Data's AI assistant. Ask me about our data engineering services, how we work, or how to get started.";
  const SUGGESTIONS = [
    'What services do you offer?',
    'Can you help us move to Snowflake or Databricks?',
    'How do we get started?',
  ];
  const NOTES = {
    paused: `The assistant is taking a break right now. Please email ${EMAIL} or call ${PHONE} and the team will help.`,
    visitor_limit: `You've reached today's question limit. For more, email ${EMAIL} or call ${PHONE}.`,
    visit_limit: `That's the limit for this visit. To keep talking, email ${EMAIL} or call ${PHONE}.`,
    rate_limited: 'Please wait a minute, then try again.',
    refusal: `I can't help with that one. For anything about Empyreal Data, email ${EMAIL}.`,
    error: `Sorry, something went wrong. Please try again, or email ${EMAIL}.`,
  };

  const ICONS = {
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7M12 19V5"/></svg>',
    mark: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M8 18L14 12L20 18L26 12" stroke="#00d4ff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 24L14 18L20 24L26 18" stroke="rgba(0,212,255,0.4)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="26" cy="12" r="3" fill="#00d4ff"/></svg>',
  };

  let history = load();
  let busy = false;
  let ui = null;

  fetch(`${api}/status`, { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => { if (s && s.ready === true) build(); })
    .catch(() => {});

  function load() {
    try {
      const h = JSON.parse(sessionStorage.getItem(STORE) || '[]');
      return Array.isArray(h) ? h.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : [];
    } catch { return []; }
  }
  function save() {
    try { sessionStorage.setItem(STORE, JSON.stringify(history.slice(-40))); } catch { /* storage full or off */ }
  }

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html) n.innerHTML = html; // fixed markup only, never AI or visitor text
    return n;
  }

  function build() {
    const launch = el('button', 'edc-launch', `${ICONS.chat}<span>Ask our AI</span>`);
    launch.type = 'button';
    launch.setAttribute('aria-expanded', 'false');
    launch.setAttribute('aria-controls', 'edc-panel');

    const panel = el('section', 'edc-panel');
    panel.id = 'edc-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', "Chat with Empyreal Data's AI assistant");

    const head = el('header', 'edc-head');
    const title = el('div', 'edc-title', `<span class="edc-avatar">${ICONS.mark}</span><div><strong>Empyreal Data assistant</strong><small>AI answers can be wrong</small></div>`);
    const btns = el('div', 'edc-head-btns');
    const reset = el('button', 'edc-icon-btn', ICONS.reset);
    reset.type = 'button';
    reset.setAttribute('aria-label', 'Start a new chat');
    reset.title = 'New chat';
    const close = el('button', 'edc-icon-btn', ICONS.close);
    close.type = 'button';
    close.setAttribute('aria-label', 'Close chat');
    close.title = 'Close';
    btns.append(reset, close);
    head.append(title, btns);

    const log = el('div', 'edc-log');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'polite');

    const chips = el('div', 'edc-chips');
    for (const q of SUGGESTIONS) {
      const c = el('button', 'edc-chip');
      c.type = 'button';
      c.textContent = q;
      c.addEventListener('click', () => ask(q));
      chips.append(c);
    }

    const form = el('form', 'edc-form');
    const label = el('label', 'edc-sr');
    label.htmlFor = 'edc-input';
    label.textContent = 'Your question';
    const input = document.createElement('textarea');
    input.id = 'edc-input';
    input.rows = 1;
    input.maxLength = MAX_CHARS;
    input.placeholder = 'Ask about our services…';
    input.setAttribute('enterkeyhint', 'send');
    const send = el('button', 'edc-send', ICONS.send);
    send.type = 'submit';
    send.setAttribute('aria-label', 'Send');
    form.append(label, input, send);

    const foot = el('p', 'edc-foot');
    foot.textContent = "Please don't share confidential information. Your messages go to our AI provider, Anthropic, to write the answers; we don't store them.";

    panel.append(head, log, chips, form, foot);
    document.body.append(launch, panel);
    ui = { launch, panel, log, chips, input, send, form };

    launch.addEventListener('click', open);
    close.addEventListener('click', shut);
    reset.addEventListener('click', () => {
      if (busy) return;
      history = [];
      save();
      renderAll();
      input.focus();
    });
    panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') shut(); });
    form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
    });
    input.addEventListener('input', () => { autosize(); updateSend(); });
    renderAll();
    updateSend();
  }

  function open() {
    ui.panel.hidden = false;
    ui.launch.setAttribute('aria-expanded', 'true');
    scrollDown();
    ui.input.focus();
  }
  function shut() {
    ui.panel.hidden = true;
    ui.launch.setAttribute('aria-expanded', 'false');
    ui.launch.focus();
  }
  function autosize() {
    ui.input.style.height = 'auto';
    ui.input.style.height = `${Math.min(ui.input.scrollHeight, 120)}px`;
  }
  function updateSend() { ui.send.disabled = busy || !ui.input.value.trim(); }
  function scrollDown() { ui.log.scrollTop = ui.log.scrollHeight; }

  function renderAll() {
    ui.log.textContent = '';
    bubble('assistant', GREETING);
    for (const m of history) bubble(m.role, m.content);
    ui.chips.hidden = history.length > 0;
    scrollDown();
  }

  function bubble(role, text, note = false) {
    const b = el('div', `edc-msg ${role === 'user' ? 'edc-user' : 'edc-bot'}${note ? ' edc-note' : ''}`);
    if (role === 'user') b.textContent = text;
    else fill(b, text);
    ui.log.append(b);
    scrollDown();
    return b;
  }

  // Plain text, with the email address, phone number and "Get in Touch" turned into links.
  function fill(node, text) {
    node.textContent = '';
    const parts = text.split(/(info@empyrealdata\.com|1-800-292-0528|Get in Touch(?: form)?)/g);
    for (const part of parts) {
      if (!part) continue;
      let a = null;
      if (part === EMAIL) { a = document.createElement('a'); a.href = `mailto:${EMAIL}`; }
      else if (part === PHONE) { a = document.createElement('a'); a.href = 'tel:+18002920528'; }
      else if (part.startsWith('Get in Touch')) {
        a = document.createElement('a');
        a.href = '#cta';
        a.addEventListener('click', () => { if (window.matchMedia('(max-width: 560px)').matches) shut(); });
      }
      if (a) { a.textContent = part; node.append(a); } else node.append(document.createTextNode(part));
    }
  }

  function typing(node) {
    node.textContent = '';
    const t = el('span', 'edc-typing', '<i></i><i></i><i></i>');
    t.setAttribute('aria-label', 'The assistant is writing');
    node.append(t);
  }

  async function ask(raw) {
    const text = String(raw || '').trim().slice(0, MAX_CHARS);
    if (!text || busy) return;
    ui.chips.hidden = true;
    if (history.filter((m) => m.role === 'user').length >= MAX_QUESTIONS) {
      bubble('assistant', NOTES.visit_limit, true);
      return;
    }
    busy = true;
    ui.log.setAttribute('aria-busy', 'true');
    ui.input.value = '';
    autosize();
    updateSend();
    history.push({ role: 'user', content: text });
    bubble('user', text);
    const reply = bubble('assistant', '');
    typing(reply);

    let answer = '';
    let stop = null;
    let failure = null;
    try {
      const res = await fetch(`${api}/chat`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.slice(-MAX_SENT) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw Object.assign(new Error('http'), { code: body.error });
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === 'text' && typeof ev.text === 'string') {
            answer += ev.text;
            fill(reply, answer);
            scrollDown();
          } else if (ev.type === 'done') {
            stop = ev.stop_reason;
          } else if (ev.type === 'error') {
            throw Object.assign(new Error('stream'), { code: 'error' });
          }
        }
      }
      if (stop === 'refusal') failure = 'refusal';
      else if (!answer.trim() || !stop) failure = 'error';
    } catch (err) {
      failure = NOTES[err && err.code] ? err.code : 'error';
    }

    if (failure) {
      history.pop(); // the question was not answered: leave it out of the conversation
      reply.classList.add('edc-note');
      fill(reply, NOTES[failure]);
      if (failure === 'error' || failure === 'rate_limited') ui.input.value = text; // ready to try again
    } else {
      if (stop === 'max_tokens') answer = `${answer.trimEnd()}…`;
      history.push({ role: 'assistant', content: answer.trim().slice(0, 2000) });
    }
    save();
    busy = false;
    ui.log.setAttribute('aria-busy', 'false');
    autosize();
    updateSend();
    scrollDown();
    if (!ui.panel.hidden) ui.input.focus();
  }
})();
