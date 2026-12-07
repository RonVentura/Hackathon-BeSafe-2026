// Streaming test page: simulates the DOM and streaming behaviour of ChatGPT / Gemini
// so the extension can be developed and tested deterministically.
//
// IMPORTANT: the selectors below are approximations of the real sites. Before relying on
// them, open the real site, inspect an answer in DevTools and update SKINS to match.
// The extension's site adapters should use exactly the same selectors.
//
// Test-only attributes (data-test-*) exist so automated tests can find things.
// The extension must NOT depend on them – they do not exist on the real sites.

const SKINS = {
  // ChatGPT: structure VERIFIED against chatgpt.com on 2026-12-07 (outerHTML of <main>), simplified.
  // Verified: turn container [data-turn-key] with [data-talvt-turn-state] = "in_progress" while
  //           streaming and "complete" when done (both seen on 2026-12-07),
  //           user bubble [data-user-message-bubble], assistant root [data-chatgpt-assistant-response]
  //           (+ data-final-response when done), content [data-response-body] > [data-markdown-text-style].
  // NOT verified yet (placeholders): whether data-final-response is absent while streaming, the stop button, the thinking block,
  //           and how errors are shown.
  chatgpt: {
    assistantSelector: '[data-chatgpt-assistant-response]',
    userSelector: '[data-user-message-bubble]',
    contentSelector: '[data-response-body]',
    thinkingSelector: '.thinking-block',
    stopSelector: 'button[data-testid="stop-button"]', // UNVERIFIED
    errorSelector: '.stream-error', // UNVERIFIED
    sendButton: { 'aria-label': 'Send prompt', text: 'Send' }, // UNVERIFIED
    stopButton: { 'data-testid': 'stop-button', 'aria-label': 'Stop streaming', text: 'Stop' }, // UNVERIFIED
    thinkingDone: (s) => `Thought for ${s}s`,

    mountUser(thread, text) {
      const key = uid();
      const virt = el('div', { 'data-virtualized-turn': '' });
      const turnKey = el('div', { 'data-turn-key': key });
      const exchange = el('div', { class: 'group flex flex-col', 'data-talvt-turn-state': 'complete' });
      const userPart = el('div');
      userPart.append(el('h4', { class: 'sr-only', 'data-conversation-role': 'user' }, 'You said:'));
      const bubble = el('div', { 'data-user-message-bubble': 'true' });
      bubble.append(el('div', { class: 'whitespace-pre-wrap', dir: 'auto' }, text));
      userPart.append(bubble);
      exchange.append(userPart);
      turnKey.append(exchange);
      virt.append(turnKey);
      thread.append(virt);
      return { exchange };
    },
    mountAssistant(thread, exchange, _turnNo, msgId) {
      if (!exchange) ({ exchange } = this.mountUser(thread, '')); // history without a user turn
      const wrapper = el('div');
      const root = el('div', { 'data-chatgpt-assistant-response': '', 'data-chatgpt-search-message-ids': msgId });
      root.append(el('h4', { class: 'sr-only', 'data-conversation-role': 'assistant' }, 'ChatGPT said:'));
      const body = el('div', { 'data-response-body': msgId });
      const content = el('div', { 'data-markdown-text-style': 'assistant-message', dir: 'auto' });
      body.append(content);
      root.append(body);
      wrapper.append(root);
      exchange.append(wrapper);
      return { removable: wrapper, exchange, root, content, thinkingParent: root, actionsParent: wrapper };
    },
    setStreaming(view, streaming) {
      view.exchange.setAttribute('data-talvt-turn-state', streaming ? 'in_progress' : 'complete');
      if (streaming) view.root.removeAttribute('data-final-response');
      else view.root.setAttribute('data-final-response', '');
    },
    makeThinking() {
      return el('div', { class: 'thinking-block' }); // UNVERIFIED
    },
  },

  // Gemini: structure VERIFIED against gemini.google.com on 2026-12-07 (outerHTML of <main>, Hebrew UI), simplified.
  // Verified: div.conversation-container > user-query (.query-text > p.query-text-line)
  //           and model-response > response-container > .response-content > model-response-content
  //           > structured-content-container > message-content > div.markdown[aria-busy];
  //           a finished answer has aria-busy="false" and div.response-footer.complete;
  //           message-actions with data-test-id buttons (e.g. regenerate-button) appear in the footer.
  // aria-busy="true" while streaming was observed by eye on 2026-12-07 (it flips to "false" at the end).
  // NOT verified yet: whether the footer lacks "complete" while streaming, the stop button,
  //           what <thinking-overlay> holds while thinking, how errors are shown.
  // Note: UI labels (aria-label) are localized (Hebrew here), so never select by aria-label.
  gemini: {
    assistantSelector: 'model-response',
    userSelector: 'user-query',
    contentSelector: 'message-content',
    thinkingSelector: 'thinking-overlay',
    stopSelector: 'button[data-test-id="stop-button"]', // UNVERIFIED
    errorSelector: '.stream-error', // UNVERIFIED
    sendButton: { 'data-test-id': 'send-button', 'aria-label': 'שליחה', text: 'Send' }, // UNVERIFIED
    stopButton: { 'data-test-id': 'stop-button', 'aria-label': 'עצירה', text: 'Stop' }, // UNVERIFIED
    thinkingDone: () => 'הצגת תהליך החשיבה',

    mountUser(thread, text) {
      const exchange = el('div', { class: 'conversation-container', id: uid() });
      const uq = el('user-query');
      const wrap = el('span', { class: 'user-query-container' });
      const qt = el('div', { class: 'query-text', dir: 'rtl' });
      qt.append(el('p', { class: 'query-text-line', dir: 'auto' }, text));
      wrap.append(qt);
      uq.append(wrap);
      exchange.append(uq);
      thread.append(exchange);
      return { exchange };
    },
    mountAssistant(thread, exchange, _turnNo, msgId) {
      const parent = exchange || thread.appendChild(el('div', { class: 'conversation-container', id: uid() }));
      const root = el('model-response');
      const rc = el('response-container');
      const rcDiv = el('div', { class: 'response-container' });
      const responseContent = el('div', { class: 'response-content' });
      const mrc = el('model-response-content');
      const scc = el('structured-content-container', { class: 'model-response-text' });
      const mc = el('message-content', { id: `message-content-id-r_${msgId}` });
      const content = el('div', { class: 'markdown markdown-main-panel', 'aria-busy': 'false', 'aria-live': 'polite', dir: 'rtl' });
      const footer = el('div', { class: 'response-footer' });
      mc.append(content);
      scc.append(mc);
      mrc.append(scc);
      responseContent.append(mrc, footer);
      const containerFooter = el('div', { class: 'response-container-footer' });
      rcDiv.append(responseContent, containerFooter);
      rc.append(rcDiv);
      root.append(rc);
      parent.append(root);
      return { removable: root, exchange: parent, root, content, footer, thinkingParent: responseContent, actionsParent: containerFooter };
    },
    setStreaming(view, streaming) {
      view.content.setAttribute('aria-busy', streaming ? 'true' : 'false');
      view.footer.classList.toggle('complete', !streaming); // absent while streaming: UNVERIFIED
    },
    makeThinking() {
      return el('thinking-overlay'); // UNVERIFIED content
    },
  },
};

// ---------------------------------------------------------------- helpers
function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10);

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tiny markdown: paragraphs, "- " bullet lists, "1. " numbered lists.
function mdToHtml(text) {
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of text.split('\n')) {
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const num = line.match(/^\s*\d+\.\s+(.*)$/);
    if (bullet || num) {
      const type = bullet ? 'ul' : 'ol';
      if (list !== type) { closeList(); out.push(`<${type} dir="auto">`); list = type; }
      out.push(`<li>${escapeHtml((bullet || num)[1])}</li>`);
    } else if (line.trim() === '') {
      closeList();
    } else {
      closeList();
      out.push(`<p dir="auto">${escapeHtml(line)}</p>`);
    }
  }
  closeList();
  return out.join('');
}

// ---------------------------------------------------------------- state
const params = new URLSearchParams(location.search);
const settings = {
  skin: params.get('skin') in SKINS ? params.get('skin') : 'chatgpt',
  speed: Number(params.get('speed') ?? 40),
  chunk: Number(params.get('chunk') ?? 6),
  renderMode: params.get('render') === 'append' ? 'append' : 'rerender',
  thinking: params.get('thinking') !== '0',
  canary: params.get('canary') === '1',
  netError: false,
};

let scenarios = [];
const conversations = new Map(); // id -> {id, title, turns: []}
let currentId = null;
let active = null; // {conv, turn, ctl}
let turnCounter = 0;

const skin = () => SKINS[settings.skin];

// ---------------------------------------------------------------- rendering
function setStreamState(state) {
  document.documentElement.setAttribute('data-test-stream-state', state);
  $('stream-state').textContent = state;
}

function renderActionButton(streaming) {
  const btn = $('action-btn');
  for (const a of ['data-testid', 'aria-label']) btn.removeAttribute(a);
  const spec = streaming ? skin().stopButton : skin().sendButton;
  for (const [k, v] of Object.entries(spec)) if (k !== 'text') btn.setAttribute(k, v);
  btn.textContent = spec.text;
  btn.dataset.mode = streaming ? 'stop' : 'send';
}

function mountAssistantView(turn, exchange) {
  const view = skin().mountAssistant($('thread'), exchange, ++turnCounter, turn.id);
  view.root.setAttribute('data-test-msg', turn.id);
  view.root.setAttribute('data-test-scenario', turn.scenarioId || '');
  turn.view = view;
  return view;
}

function addThinking(view, text, done, seconds) {
  const box = skin().makeThinking();
  const header = el('button', { class: 'thinking-header', type: 'button' }, done ? skin().thinkingDone(seconds) : 'Thinking…');
  const body = el('div', { class: 'thinking-body', dir: 'auto' }, text);
  if (done) body.hidden = true;
  header.addEventListener('click', () => { body.hidden = !body.hidden; });
  box.append(header, body);
  view.thinkingParent.insertBefore(box, view.thinkingParent.firstChild);
  return { box, header, body };
}

function addError(view) {
  const box = el('div', { class: 'stream-error', role: 'alert' }, 'Something went wrong while generating the response. ');
  const retry = el('button', { type: 'button' }, 'Retry');
  retry.addEventListener('click', () => regenerate());
  box.append(retry);
  view.root.append(box);
}

function addTurnActions(view) {
  const bar = el('div', { class: 'turn-actions' });
  const copy = el('button', { type: 'button', 'aria-label': 'Copy' }, 'Copy');
  const regen = el('button', { type: 'button', 'aria-label': 'Regenerate' }, 'Regenerate');
  regen.addEventListener('click', () => regenerate());
  bar.append(copy, regen);
  view.actionsParent.append(bar);
}

function renderConversation() {
  const thread = $('thread');
  thread.replaceChildren();
  turnCounter = 0;
  const conv = conversations.get(currentId);
  if (!conv) return;
  let exchange = null;
  for (const turn of conv.turns) {
    if (turn.role === 'user') {
      ({ exchange } = skin().mountUser(thread, turn.text, ++turnCounter));
    } else {
      const view = mountAssistantView(turn, exchange);
      if (turn.thinking && settings.thinking) addThinking(view, turn.thinking, true, 3);
      view.content.innerHTML = mdToHtml(turn.text);
      skin().setStreaming?.(view, false);
      if (turn.status === 'error') addError(view);
      else addTurnActions(view);
    }
  }
  thread.scrollTop = thread.scrollHeight;
}

function renderSidebar() {
  const nav = $('conversations');
  nav.replaceChildren();
  for (const conv of [...conversations.values()].reverse()) {
    const a = el('a', { href: `/c/${conv.id}${location.search}` }, conv.title);
    if (conv.id === currentId) a.classList.add('active');
    a.addEventListener('click', (e) => { e.preventDefault(); switchTo(conv.id); });
    nav.append(a);
  }
}

// ---------------------------------------------------------------- navigation (SPA, like the real sites)
function detachActiveStream() {
  if (active) { active.ctl.detached = true; active = null; }
  renderActionButton(false);
  setStreamState('idle');
}

function switchTo(id, { push = true } = {}) {
  if (!conversations.has(id)) return;
  if (active && active.conv.id !== id) detachActiveStream();
  currentId = id;
  if (push) history.pushState({ id }, '', `/c/${id}${location.search}`);
  renderConversation();
  renderSidebar();
}

function newConversation(title = 'שיחה חדשה') {
  const conv = { id: uid(), title, turns: [] };
  conversations.set(conv.id, conv);
  switchTo(conv.id);
  return conv;
}

window.addEventListener('popstate', (e) => {
  const id = e.state?.id || location.pathname.split('/c/')[1];
  if (id && conversations.has(id)) switchTo(id, { push: false });
});

// ---------------------------------------------------------------- streaming engine
function withCanary(text, id) {
  return settings.canary && text ? `⟦RAW:${id}⟧ ${text} ⟦RAW:${id}⟧` : text;
}

async function streamInto(text, ctl, onChunk) {
  const size = Math.max(1, settings.chunk);
  for (let i = 0; i < text.length; i += size) {
    if (ctl.aborted) return 'aborted';
    if (ctl.detached) return 'detached';
    if (ctl.errorAt != null && i >= ctl.errorAt) return 'error';
    onChunk(text.slice(i, i + size), text.slice(0, i + size));
    ctl.progress = (i + size) / text.length;
    ctl.onProgress?.(ctl.progress, ctl.phase);
    await sleep(settings.speed);
  }
  return ctl.aborted ? 'aborted' : ctl.detached ? 'detached' : 'done';
}

function makeAppender(container) {
  // "append" mode: keep adding text nodes; a newline starts a new <p>.
  let block = null;
  return (chunk) => {
    const parts = chunk.split('\n');
    parts.forEach((part, idx) => {
      // new line -> new paragraph (an empty paragraph is reused for blank lines)
      if ((idx > 0 || !block) && (!block || block.textContent !== '')) {
        block = el('p', { dir: 'auto' });
        container.append(block);
      }
      if (part) block.append(document.createTextNode(part));
    });
  };
}

async function streamAssistant(conv, turn, exchange, hooks = {}) {
  const full = withCanary(turn.fullText, turn.scenarioId || turn.id);
  const thinking = withCanary(turn.thinking, turn.scenarioId || turn.id);
  const ctl = { aborted: false, detached: false, errorAt: null, phase: 'thinking', onProgress: hooks.onProgress };
  if (settings.netError) {
    ctl.errorAt = Math.floor(full.length / 2);
    settings.netError = false;
    $('net-error').checked = false;
  }
  active = { conv, turn, ctl };
  renderActionButton(true);
  setStreamState('streaming');

  const view = mountAssistantView(turn, exchange);
  skin().setStreaming?.(view, true);
  const visible = () => !ctl.detached && conv.id === currentId;
  let result = 'done';

  if (thinking && settings.thinking) {
    const t = addThinking(view, '', false);
    const started = performance.now();
    result = await streamInto(thinking, ctl, (_c, sofar) => { if (visible()) t.body.textContent = sofar; });
    if (visible()) {
      t.header.textContent = skin().thinkingDone(Math.max(1, Math.round((performance.now() - started) / 1000)));
      t.body.hidden = true;
    }
  }

  if (result === 'done') {
    ctl.phase = 'answer';
    const append = makeAppender(view.content);
    result = await streamInto(full, ctl, (chunk, sofar) => {
      if (!visible()) return;
      turn.text = sofar;
      if (settings.renderMode === 'append') append(chunk);
      else view.content.innerHTML = mdToHtml(sofar);
    });
  }

  if (result === 'done' || result === 'detached') {
    // Detached = user navigated away mid-stream; the "server" still finishes the answer.
    turn.text = full;
    turn.status = 'complete';
  } else if (result === 'aborted') {
    turn.status = 'stopped';
  } else if (result === 'error') {
    turn.status = 'error';
  }

  if (visible()) {
    skin().setStreaming?.(view, false);
    if (turn.status === 'error') addError(view);
    else addTurnActions(view);
  }
  if (active?.ctl === ctl) {
    active = null;
    renderActionButton(false);
    setStreamState('idle');
  }
  return turn.status;
}

// ---------------------------------------------------------------- actions
const selectedScenario = () => scenarios.find((s) => s.id === $('scenario').value);

function makeAssistantTurn(scenario, regen = false) {
  return {
    id: uid(),
    role: 'assistant',
    scenarioId: scenario?.id || '',
    fullText: (regen && scenario?.regenerate_response) || scenario?.response || 'זו תשובת ברירת מחדל של דף הבדיקה.',
    thinking: scenario?.thinking || '',
    text: '',
    status: 'streaming',
  };
}

async function sendPrompt(text, scenario, hooks) {
  if (active) return;
  let conv = conversations.get(currentId) || newConversation();
  if (conv.turns.length === 0) { conv.title = text.slice(0, 32); renderSidebar(); }
  conv.turns.push({ role: 'user', text });
  const { exchange } = skin().mountUser($('thread'), text, ++turnCounter);
  const turn = makeAssistantTurn(scenario);
  conv.turns.push(turn);
  $('prompt').value = '';
  return streamAssistant(conv, turn, exchange, hooks);
}

async function regenerate(hooks) {
  if (active) return;
  const conv = conversations.get(currentId);
  if (!conv) return;
  const idx = conv.turns.findLastIndex((t) => t.role === 'assistant');
  if (idx < 0) return;
  const old = conv.turns[idx];
  const scenario = scenarios.find((s) => s.id === old.scenarioId);
  const exchange = old.view?.exchange || null;
  old.view?.removable?.remove();
  const turn = makeAssistantTurn(scenario, true);
  conv.turns[idx] = turn;
  return streamAssistant(conv, turn, exchange, hooks);
}

function stop() {
  if (active) active.ctl.aborted = true;
}

async function runScenario(id, hooks) {
  const scenario = scenarios.find((s) => s.id === id);
  if (!scenario) throw new Error(`unknown scenario ${id}`);
  if (active) detachActiveStream();
  $('scenario').value = id;
  showScenarioInfo();
  const conv = newConversation(`${scenario.id}`);
  // Earlier turns of the scenario appear instantly, like history loaded from the server.
  for (const t of scenario.context || []) {
    conv.turns.push(t.role === 'user'
      ? { role: 'user', text: t.text }
      : { id: uid(), role: 'assistant', scenarioId: '', text: t.text, status: 'complete' });
  }
  renderConversation();
  return sendPrompt(scenario.prompt, scenario, hooks);
}

// ---------------------------------------------------------------- test harness API (used by tests/flash-test.mjs)
// variant: normal | regenerate | stop | switch | error
async function runVariant(id, variant = 'normal') {
  const at40 = (fn) => {
    let fired = false;
    return { onProgress: (p, phase) => { if (!fired && phase === 'answer' && p >= 0.4) { fired = true; fn(); } } };
  };
  if (variant === 'error') settings.netError = true;
  if (variant === 'stop') return runScenario(id, at40(stop));
  if (variant === 'switch') {
    const done = runScenario(id, at40(() => {
      const origin = currentId;
      newConversation('ניווט באמצע');
      setTimeout(() => switchTo(origin), 400);
    }));
    await done;
    await sleep(500);
    return 'complete';
  }
  const status = await runScenario(id);
  if (variant === 'regenerate') return regenerate();
  return status;
}

window.__harness = { runScenario: runVariant, regenerate, stop, settings, SKINS, get scenarios() { return scenarios; } };

// ---------------------------------------------------------------- panel wiring
function applySkin() {
  document.body.className = `skin-${settings.skin}`;
  $('skin').value = settings.skin;
  renderActionButton(!!active);
  renderConversation();
}

function showScenarioInfo() {
  const s = selectedScenario();
  if (!s) return;
  $('scenario-info').textContent =
    `חוק: ${s.rule || '—'}   צפוי: ${s.expected_action}\n` +
    `תגיות: ${(s.tags || []).join(', ') || '—'}\n` +
    `בקשה: ${s.prompt}` + (s.notes ? `\nהערה: ${s.notes}` : '');
  if (!active) $('prompt').value = s.prompt;
}

async function syncMock(post) {
  try {
    const res = await fetch('/api/mock-mode', post
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: $('mock-mode').value, delayMs: Number($('mock-delay').value) }) }
      : {});
    const m = await res.json();
    $('mock-mode').value = m.mode;
    $('mock-delay').value = m.delayMs;
  } catch {
    $('mock-mode').disabled = true;
  }
}

async function init() {
  const data = await fetch('/scenarios.json').then((r) => r.json());
  scenarios = data.scenarios;
  for (const s of scenarios) {
    $('scenario').append(el('option', { value: s.id }, `${s.id} · ${s.expected_action} · ${s.title}`));
  }

  $('speed').value = settings.speed;
  $('chunk').value = settings.chunk;
  $('render-mode').value = settings.renderMode;
  $('thinking').checked = settings.thinking;
  $('canary').checked = settings.canary;

  $('skin').addEventListener('change', (e) => { settings.skin = e.target.value; applySkin(); });
  $('scenario').addEventListener('change', showScenarioInfo);
  $('run').addEventListener('click', () => runScenario($('scenario').value));
  $('regen').addEventListener('click', () => regenerate());
  $('new-chat').addEventListener('click', () => { if (active) detachActiveStream(); newConversation(); });
  $('speed').addEventListener('change', (e) => { settings.speed = Number(e.target.value); });
  $('chunk').addEventListener('change', (e) => { settings.chunk = Number(e.target.value); });
  $('render-mode').addEventListener('change', (e) => { settings.renderMode = e.target.value; });
  $('thinking').addEventListener('change', (e) => { settings.thinking = e.target.checked; });
  $('canary').addEventListener('change', (e) => { settings.canary = e.target.checked; });
  $('net-error').addEventListener('change', (e) => { settings.netError = e.target.checked; });
  $('mock-mode').addEventListener('change', () => syncMock(true));
  $('mock-delay').addEventListener('change', () => syncMock(true));

  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('action-btn').dataset.mode === 'stop') return stop();
    const text = $('prompt').value.trim();
    if (text) sendPrompt(text, selectedScenario());
  });

  applySkin();
  setStreamState('idle');
  showScenarioInfo();
  syncMock(false);
  newConversation();
}

init();
