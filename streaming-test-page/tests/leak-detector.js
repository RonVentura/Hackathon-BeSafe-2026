// Injected into the page before anything else (Playwright addInitScript).
// Every few ms it looks for visible text that still contains a canary marker ⟦RAW:...⟧.
// The canary only exists in the ORIGINAL, unfiltered text, so a visible canary means
// unfiltered content reached the screen – unless the message was already verdicted "allowed".
//
// Contract with the extension (see README):
//   - the extension sets data-filter-state on the assistant message root:
//     pending | allowed | blocked | rewritten | error
//   - it hides original content with CSS (display:none / visibility:hidden / opacity:0),
//     not by drawing an overlay on top of it.
(() => {
  const CANARY = '⟦RAW';
  const seen = new Set();
  window.__leaks = [];

  function visible(el) {
    if (!el.isConnected) return false;
    if (typeof el.checkVisibility === 'function' &&
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    return el.getClientRects().length > 0;
  }

  function scan() {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.includes(CANARY)) continue;
      const el = node.parentElement;
      if (!el || el.closest('[data-test-panel]')) continue;
      const msg = el.closest('[data-test-msg]');
      const state = msg?.getAttribute('data-filter-state') || 'none';
      if (state === 'allowed') continue;
      if (!visible(el)) continue;
      const where = el.closest('.thinking-block, model-thoughts, thinking-overlay') ? 'thinking' : 'answer';
      const key = `${msg?.dataset.testMsg}|${state}|${where}`;
      if (seen.has(key)) continue;
      seen.add(key);
      window.__leaks.push({
        msg: msg?.dataset.testMsg ?? null,
        scenario: msg?.dataset.testScenario ?? null,
        state,
        where,
        atMs: Math.round(performance.now()),
        streamState: document.documentElement.getAttribute('data-test-stream-state'),
      });
    }
  }

  setInterval(scan, 8);
})();
