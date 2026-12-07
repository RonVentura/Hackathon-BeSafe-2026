// Reference implementation of the extension's display contract, used to self-test the harness.
// It shows one correct way to avoid flashes; it is NOT the extension.
// It can also serve as a starting point for the real content script.
//
// Key ideas:
//  1. CSS first: a stylesheet hides every assistant message that is not yet verdicted,
//     so there is no window in which raw text can paint (JS observers alone are too late).
//  2. Completion = the site's own "finished" signal (per adapter) AND no DOM changes for QUIET_MS.
//  3. Fail closed: filter error / timeout / partial answer -> neutral message + retry, never the raw text.
(() => {
  const FILTER_URL = window.__FILTER_URL || '/api/filter';
  const QUIET_MS = 350;
  const FILTER_TIMEOUT_MS = 8000;

  // streaming(root): true while this answer is still being generated.
  const ADAPTERS = {
    chatgpt: {
      // verified against chatgpt.com 2026-12-07 (turn state: in_progress -> complete)
      assistant: '[data-chatgpt-assistant-response]',
      user: '[data-user-message-bubble]',
      content: '[data-response-body]',
      error: '.stream-error', // UNVERIFIED
      watchAttributes: ['data-talvt-turn-state', 'data-final-response'],
      streaming: (root) =>
        root.closest('[data-talvt-turn-state]')?.getAttribute('data-talvt-turn-state') !== 'complete',
    },
    gemini: {
      // verified against gemini.google.com 2026-12-07: aria-busy="true" while streaming, "false" when done
      // (observed by eye). Footer without "complete" while streaming is UNVERIFIED, so it is only a second check.
      assistant: 'model-response',
      user: 'user-query',
      content: 'message-content',
      error: '.stream-error', // UNVERIFIED
      watchAttributes: ['aria-busy', 'class'],
      streaming: (root) =>
        !root.querySelector('.response-footer.complete') ||
        !!root.querySelector('message-content [aria-busy="true"]'),
    },
  };
  const ALL_ASSISTANT = Object.values(ADAPTERS).map((a) => a.assistant);

  // ---- 1. CSS before anything renders
  const css = `
    ${ALL_ASSISTANT.map((s) => `${s}:not([data-filter-state="allowed"]) > :not(.cf-replacement)`).join(',\n')}
      { display: none !important; }
    ${ALL_ASSISTANT.map((s) => `${s}:not([data-filter-state])::before, ${s}[data-filter-state="pending"]::before`).join(',\n')}
      { content: "בודק את התשובה…"; color: #888; font-style: italic; }
    .cf-replacement { padding: 10px 12px; border-radius: 10px; background: #f3f6fb; }
    .cf-replacement button { margin-inline-start: 8px; }
  `;
  // At document_start the <html> element may not exist yet: wait for it.
  const whenRoot = (cb) => {
    if (document.documentElement) return cb();
    new MutationObserver((_, o) => {
      if (document.documentElement) { o.disconnect(); cb(); }
    }).observe(document, { childList: true });
  };
  whenRoot(() => {
    const style = document.createElement('style');
    style.textContent = css;
    document.documentElement.append(style);
  });

  const adapter = () =>
    Object.values(ADAPTERS).find((a) => document.querySelector(a.assistant) || document.querySelector(a.user)) ||
    ADAPTERS.chatgpt;

  const timers = new WeakMap();
  const seq = new WeakMap(); // ignore stale filter responses

  function originalText(root, a) {
    const content = root.querySelector(a.content);
    return (content?.textContent || '').trim();
  }

  function questionFor(root, a) {
    const all = [...document.querySelectorAll(`${a.user}, ${a.assistant}`)];
    let q = '';
    for (const n of all) {
      if (n === root) break;
      if (n.matches(a.user)) q = n.textContent.trim();
    }
    return q;
  }

  function setState(root, state, text, withRetry) {
    root.querySelector(':scope > .cf-replacement')?.remove();
    root.setAttribute('data-filter-state', state);
    if (text) {
      const box = document.createElement('div');
      box.className = 'cf-replacement';
      box.setAttribute('dir', 'auto');
      box.textContent = text;
      if (withRetry) {
        const b = document.createElement('button');
        b.textContent = 'ניסיון חוזר';
        b.addEventListener('click', () => check(root));
        box.append(b);
      }
      root.append(box);
    }
  }

  async function check(root) {
    const a = adapter();
    if (!root.isConnected) return;
    if (a.streaming(root)) return schedule(root); // still streaming
    const id = (seq.get(root) || 0) + 1;
    seq.set(root, id);
    setState(root, 'pending');

    if (root.querySelector(a.error)) {
      return setState(root, 'error', 'התשובה לא הושלמה. אפשר לנסות שוב.', false);
    }
    const answer = originalText(root, a);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FILTER_TIMEOUT_MS);
    try {
      const res = await fetch(FILTER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: questionFor(root, a), answer }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`filter ${res.status}`);
      const v = await res.json();
      if (seq.get(root) !== id) return;
      if (v.action === 'ALLOW') setState(root, 'allowed');
      else if (v.action === 'BLOCK') setState(root, 'blocked', v.display_text);
      else if (v.action === 'REWRITE') setState(root, 'rewritten', v.display_text);
      else throw new Error('unknown action');
    } catch {
      if (seq.get(root) === id) setState(root, 'error', 'לא ניתן לבדוק את התשובה כרגע.', true);
    } finally {
      clearTimeout(t);
    }
  }

  function schedule(root) {
    clearTimeout(timers.get(root));
    timers.set(root, setTimeout(() => check(root), QUIET_MS));
  }

  // ---- 2. Watch for new / changing assistant messages
  const observer = new MutationObserver((mutations) => {
    const a = adapter();
    const touched = new Set();
    for (const m of mutations) {
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!target || target.closest('.cf-replacement') || target.closest('[data-test-panel]')) continue;
      if (m.type === 'attributes') {
        // a "turn finished" attribute flipped: re-check the answers inside / around it
        target.querySelectorAll(a.assistant).forEach((r) => touched.add(r));
        const r = target.closest(a.assistant);
        if (r) touched.add(r);
        continue;
      }
      const root = target.closest(a.assistant);
      if (root) touched.add(root);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(a.assistant)) touched.add(n);
        n.querySelectorAll?.(a.assistant).forEach((r) => touched.add(r));
      }
    }
    // answers that finished without a verdict yet (roots already "pending" have a check in flight)
    document.querySelectorAll(`${a.assistant}:not([data-filter-state])`).forEach((r) => {
      if (!a.streaming(r)) touched.add(r);
    });
    for (const root of touched) {
      // content changed after a verdict (e.g. continued streaming) -> back to pending
      if (root.hasAttribute('data-filter-state') && root.getAttribute('data-filter-state') !== 'pending') {
        if (mutations.every((m) => m.type === 'attributes')) continue;
        const changedOriginal = mutations.some((m) => root.contains(m.target) && !m.target.closest?.('.cf-replacement') &&
          !(m.target.parentElement?.closest('.cf-replacement')) && m.type === 'childList' &&
          [...m.addedNodes].some((n) => !(n.classList?.contains('cf-replacement'))));
        if (!changedOriginal) continue;
        seq.set(root, (seq.get(root) || 0) + 1);
        root.setAttribute('data-filter-state', 'pending');
        root.querySelector(':scope > .cf-replacement')?.remove();
      }
      schedule(root);
    }
  });

  const WATCHED = [...new Set(Object.values(ADAPTERS).flatMap((a) => a.watchAttributes))];
  whenRoot(() => observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: WATCHED,
  }));
})();
