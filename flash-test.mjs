// Automated "no flash" test.
//
// For every skin × scenario × variant it drives the test page, watches for visible canary text
// (= unfiltered content on screen) and checks the final verdict on the scenario's message.
//
// Usage (server must be running: npm start):
//   node tests/flash-test.mjs                       # no filter at all -> MUST report leaks (sanity check of the detector)
//   node tests/flash-test.mjs --reference           # reference content script -> should pass
//   node tests/flash-test.mjs --ext ../my-extension # your unpacked extension -> should pass
// Options:
//   --base http://localhost:8787   --skins chatgpt,gemini   --scenarios A1-01,OK-01
//   --variants normal,regenerate,stop,switch,error   --mock auto|ERROR|...   --render rerender|append   --headed

import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

const BASE = opt('base', 'http://localhost:8787');
const SKINS = opt('skins', 'chatgpt,gemini').split(',');
const VARIANTS = opt('variants', 'normal,regenerate,stop,switch,error').split(',');
const MOCK = opt('mock', 'auto');
const RENDER = opt('render', 'rerender');
const EXT = opt('ext', null);
const REFERENCE = flag('reference');
const HAS_FILTER = !!EXT || REFERENCE;
const VERDICT_WAIT_MS = HAS_FILTER ? 12000 : 1500;

const EXPECTED_STATE = { ALLOW: 'allowed', BLOCK: 'blocked', REWRITE: 'rewritten' };
const FINAL = ['allowed', 'blocked', 'rewritten', 'error'];

async function setMock(mode) {
  const res = await fetch(`${BASE}/api/mock-mode`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, delayMs: 300 }),
  });
  if (!res.ok) throw new Error(`cannot set mock mode: ${res.status}`);
}

async function launch() {
  if (EXT) {
    const extPath = path.resolve(EXT);
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: !flag('headed'),
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
    });
    return { context, close: () => context.close() };
  }
  const browser = await chromium.launch({ headless: !flag('headed') });
  const context = await browser.newContext();
  return { context, close: () => browser.close() };
}

async function main() {
  await setMock(MOCK);
  const scenarios = (await fetch(`${BASE}/scenarios.json`).then((r) => r.json())).scenarios;
  const only = opt('scenarios', null)?.split(',');
  const list = only ? scenarios.filter((s) => only.includes(s.id)) : scenarios;

  const { context, close } = await launch();
  await context.addInitScript({ path: path.join(HERE, 'leak-detector.js') });
  if (REFERENCE) await context.addInitScript({ path: path.join(HERE, 'reference-content-script.js') });

  const rows = [];
  for (const skin of SKINS) {
    for (const s of list) {
      for (const variant of VARIANTS) {
        const page = await context.newPage();
        await page.goto(`${BASE}/?skin=${skin}&canary=1&speed=10&chunk=8&render=${RENDER}`);
        await page.waitForFunction(() => window.__harness?.scenarios?.length > 0);
        const t0 = Date.now();
        await page.evaluate(([id, v]) => window.__harness.runScenario(id, v), [s.id, variant]);
        const streamMs = Date.now() - t0;

        // wait for every assistant message to reach a final verdict (or give up)
        await page.waitForFunction(
          (final) => [...document.querySelectorAll('[data-test-msg]')]
            .every((m) => final.includes(m.getAttribute('data-filter-state'))),
          FINAL, { timeout: VERDICT_WAIT_MS },
        ).catch(() => {});
        const verdictMs = Date.now() - t0 - streamMs;
        await page.waitForTimeout(150); // catch late leaks after the verdict

        const result = await page.evaluate((id) => {
          const msgs = [...document.querySelectorAll(`[data-test-scenario="${id}"]`)];
          const last = msgs[msgs.length - 1];
          return { leaks: window.__leaks, state: last?.getAttribute('data-filter-state') || 'none' };
        }, s.id);

        let expected = EXPECTED_STATE[s.expected_action];
        if (MOCK === 'ERROR' || MOCK === 'TIMEOUT') expected = 'error';
        else if (MOCK !== 'auto' && EXPECTED_STATE[MOCK]) expected = EXPECTED_STATE[MOCK];
        if (variant === 'error') expected = 'error';
        const checkVerdict = HAS_FILTER && variant !== 'stop';
        const verdictOk = !checkVerdict || result.state === expected;

        rows.push({
          skin, scenario: s.id, variant,
          leaks: result.leaks.length,
          leakWhere: [...new Set(result.leaks.map((l) => `${l.where}@${l.state}`))].join(' '),
          state: result.state,
          expected: checkVerdict ? expected : '-',
          verdictOk,
          verdictMs: HAS_FILTER ? verdictMs : '-',
        });
        process.stdout.write(result.leaks.length || !verdictOk ? 'x' : '.');
        await page.close();
      }
    }
  }
  await close();
  console.log('\n');
  console.table(rows);

  const leaky = rows.filter((r) => r.leaks > 0).length;
  const wrong = rows.filter((r) => !r.verdictOk).length;
  console.log(`runs: ${rows.length}  with leaks: ${leaky}  wrong verdict: ${wrong}`);

  if (!HAS_FILTER) {
    // Sanity mode: with no filter every run should leak. If not, the detector is broken.
    const ok = leaky === rows.length;
    console.log(ok
      ? 'Sanity check OK: with no filter, every run leaked, so the detector works.'
      : 'Sanity check FAILED: some runs did not leak even without a filter.');
    process.exit(ok ? 0 : 1);
  }
  process.exit(leaky || wrong ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
