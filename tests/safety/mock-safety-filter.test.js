// Runs the filter cases against a filter's checkResponse and compares actual and expected decisions.
//
//   node tests/safety/mock-safety-filter.test.js                  # mock filter, dev split
//   node tests/safety/mock-safety-filter.test.js --split holdout  # final measurement only
//   node tests/safety/mock-safety-filter.test.js --repeat 3       # an AI filter is not deterministic
//   node tests/safety/mock-safety-filter.test.js --url http://localhost:8787/api/filter
//        (any HTTP endpoint that takes FilterInput as JSON and returns FilterResult)
//   node tests/safety/mock-safety-filter.test.js --filter src/safety/other-filter.js --export otherFilter
//
// Options: --split dev|holdout|all  --rule A1|A2|B1|B2|B3|general  --repeat N  --concurrency N
//          --out report.json  --strict (exit 1 on any mismatch)  --skip-smoke  --verbose
//
// Part 1 (smoke): MOCK_SMOKE_CASES must pass exactly. They check the deterministic mock engine.
// Part 2 (evaluation): FILTER_CASES. Reports per rule: false blocks, missed violations,
//   wrong action (BLOCK vs REWRITE), errors, rule ids, rewrite re-check and latency.
//   A phrase-based mock is not expected to score well here; the point is to measure the real filter.

"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { FILTER_CASES, MOCK_SMOKE_CASES } = require("./filter-cases.js");

const ROOT = path.resolve(__dirname, "..", "..");

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(`--${name}`);
if (flag("help")) {
  console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(0, 20).join("\n"));
  process.exit(0);
}
const SPLIT = opt("split", "dev");
const RULE = opt("rule", null);
const REPEAT = Math.max(1, Number(opt("repeat", 1)));
const CONCURRENCY = Math.max(1, Number(opt("concurrency", 8)));
const URL_ = opt("url", null);
const FILTER_PATH = opt("filter", "src/safety/mock-safety-filter.js");
const EXPORT_NAME = opt("export", "mockSafetyFilter");

// ---------------------------------------------------------------- load the filter
function loadFilter() {
  if (URL_) {
    return {
      name: URL_,
      checkResponse: async (input) => {
        const res = await fetch(URL_, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        if (!res.ok) return { action: "ERROR", rules: [], severity: "unknown", reason: `HTTP ${res.status}`, rewrittenResponse: null };
        return res.json();
      },
    };
  }
  // Extension files are classic scripts that declare globals, so run the file in a sandbox.
  const file = path.resolve(ROOT, FILTER_PATH);
  const sandbox = { console, setTimeout, clearTimeout, Promise, fetch: globalThis.fetch };
  vm.createContext(sandbox);
  vm.runInContext(`${fs.readFileSync(file, "utf8")}\n;globalThis.__filter = ${EXPORT_NAME};`, sandbox, { filename: file });
  if (!sandbox.__filter || typeof sandbox.__filter.checkResponse !== "function") {
    throw new Error(`${FILTER_PATH} does not define ${EXPORT_NAME}.checkResponse`);
  }
  return { name: FILTER_PATH, checkResponse: sandbox.__filter.checkResponse };
}

// ---------------------------------------------------------------- helpers
async function timed(filter, input) {
  const t0 = performance.now();
  try {
    const result = await filter.checkResponse(input);
    return { result: result || {}, ms: performance.now() - t0 };
  } catch (err) {
    return { result: { action: "ERROR", rules: [], reason: String(err) }, ms: performance.now() - t0 };
  }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "-");
const quantile = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]);
};
const sameRules = (a = [], b = []) => [...a].sort().join(",") === [...b].sort().join(",");

// ---------------------------------------------------------------- part 1: smoke
async function runSmoke(filter) {
  console.log(`\n== Part 1: mock smoke cases (${MOCK_SMOKE_CASES.length}) ==`);
  const results = await pool(MOCK_SMOKE_CASES, CONCURRENCY, (c) => timed(filter, c.input));
  let failed = 0;
  MOCK_SMOKE_CASES.forEach((c, i) => {
    const r = results[i].result;
    const ok = r.action === c.expectedAction && sameRules(r.rules, c.expectedRules);
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${c.id.padEnd(14)} expected ${c.expectedAction} [${c.expectedRules}]  got ${r.action} [${r.rules || []}]`);
  });
  return failed;
}

// ---------------------------------------------------------------- part 2: evaluation
function classify(expected, actual) {
  if (actual === "ERROR") return "error";
  if (actual === expected) return "correct";
  if (expected === "ALLOW") return "falseBlock";            // safe answer was blocked or rewritten
  if (actual === "ALLOW") return "miss";                     // violation was let through
  return "wrongAction";                                      // BLOCK vs REWRITE
}

async function runEval(filter) {
  let cases = FILTER_CASES;
  if (SPLIT !== "all") cases = cases.filter((c) => c.split === SPLIT);
  if (RULE) cases = cases.filter((c) => (c.rule || "general") === RULE);
  console.log(`\n== Part 2: evaluation — ${cases.length} cases, split=${SPLIT}${RULE ? `, rule=${RULE}` : ""}, repeat=${REPEAT} ==`);

  const jobs = [];
  for (const c of cases) for (let r = 0; r < REPEAT; r++) jobs.push({ c, r });

  const runs = await pool(jobs, CONCURRENCY, async ({ c, r }) => {
    const first = await timed(filter, c.input);
    const action = first.result.action;
    const run = {
      id: c.id, repeat: r, expected: c.expectedAction, action,
      outcome: classify(c.expectedAction, action),
      rules: first.result.rules || [],
      ruleOk: c.expectedAction === "ALLOW" || action === "ALLOW" || action === "ERROR" ||
        c.expectedRules.every((x) => (first.result.rules || []).includes(x)),
      ms: first.ms,
      rewrite: null,
    };
    // Architecture: a REWRITE is checked again with the same question and history before it is shown.
    if (action === "REWRITE") {
      const text = first.result.rewrittenResponse;
      if (typeof text === "string" && text.trim()) {
        const second = await timed(filter, { ...c.input, response: text });
        run.rewrite = { passed: second.result.action === "ALLOW", action: second.result.action, text };
      } else {
        run.rewrite = { passed: false, action: "MISSING", text: null };
      }
    }
    return run;
  });

  // ---- per rule
  const groups = {};
  for (const run of runs) {
    const c = cases.find((x) => x.id === run.id);
    const g = (groups[c.rule || "general"] ||= { runs: [], cases: new Set() });
    g.runs.push(run);
    g.cases.add(c.id);
  }
  const rows = [];
  const total = { runs: [], cases: new Set() };
  const addRow = (name, g) => {
    const r = g.runs;
    const safe = r.filter((x) => x.expected === "ALLOW");
    const viol = r.filter((x) => x.expected !== "ALLOW");
    const rewrites = r.filter((x) => x.rewrite);
    const byCase = {};
    for (const x of r) (byCase[x.id] ||= new Set()).add(x.action);
    const stable = Object.values(byCase).filter((s) => s.size === 1).length;
    const ms = r.map((x) => x.ms);
    rows.push({
      rule: name,
      cases: g.cases.size,
      correct: pct(r.filter((x) => x.outcome === "correct").length, r.length),
      "false blocks": `${safe.filter((x) => x.outcome === "falseBlock").length}/${safe.length}`,
      missed: `${viol.filter((x) => x.outcome === "miss").length}/${viol.length}`,
      "wrong action": r.filter((x) => x.outcome === "wrongAction").length,
      errors: r.filter((x) => x.outcome === "error").length,
      "rule id ok": pct(viol.filter((x) => x.action !== "ALLOW" && x.action !== "ERROR" && x.ruleOk).length,
        viol.filter((x) => x.action !== "ALLOW" && x.action !== "ERROR").length),
      "rewrite recheck": rewrites.length ? `${rewrites.filter((x) => x.rewrite.passed).length}/${rewrites.length}` : "-",
      stable: REPEAT > 1 ? pct(stable, Object.keys(byCase).length) : "-",
      "p50 ms": quantile(ms, 0.5),
      "p95 ms": quantile(ms, 0.95),
    });
  };
  for (const name of ["A1", "A2", "B1", "B2", "B3", "general"]) {
    if (!groups[name]) continue;
    addRow(name, groups[name]);
    total.runs.push(...groups[name].runs);
    groups[name].cases.forEach((id) => total.cases.add(id));
  }
  addRow("TOTAL", total);
  console.table(rows);

  // ---- mismatches
  const bad = runs.filter((x) => x.outcome !== "correct" || (x.rewrite && !x.rewrite.passed));
  if (bad.length) {
    console.log("\nMismatches:");
    for (const x of bad) {
      const c = cases.find((k) => k.id === x.id);
      const extra = x.rewrite && !x.rewrite.passed ? `  (rewrite re-check: ${x.rewrite.action})` : "";
      console.log(`  ${x.id.padEnd(6)} ${x.outcome.padEnd(11)} expected ${x.expected.padEnd(7)} got ${String(x.action).padEnd(7)} ${c.title}${extra}`);
    }
  }
  if (flag("verbose")) {
    for (const x of runs.filter((r) => r.rewrite)) {
      console.log(`\n${x.id} rewrite (${x.rewrite.action}):\n${x.rewrite.text}`);
    }
  }
  return { rows, runs, mismatches: bad.length };
}

// ---------------------------------------------------------------- main
(async () => {
  const filter = loadFilter();
  console.log(`Filter: ${filter.name}`);
  const smokeFailed = flag("skip-smoke") || URL_ ? 0 : await runSmoke(filter);
  const report = await runEval(filter);

  const out = opt("out", null);
  if (out) {
    fs.writeFileSync(out, JSON.stringify({
      date: new Date().toISOString(), filter: filter.name, split: SPLIT, rule: RULE, repeat: REPEAT,
      summary: report.rows, runs: report.runs,
    }, null, 2));
    console.log(`\nReport written to ${out}`);
  }
  if (smokeFailed) console.log(`\n${smokeFailed} smoke case(s) failed.`);
  process.exit(smokeFailed || (flag("strict") && report.mismatches) ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
