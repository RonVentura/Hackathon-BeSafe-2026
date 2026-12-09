// Creates a CSV for a teammate to label the cases on their own, without seeing the expected answers.
//   node tests/safety/make-labeling-sheet.js [--split dev|holdout|all] [--out labeling-sheet.csv]
// Open the CSV in Excel or Google Sheets, fill "label_action" (ALLOW / BLOCK / REWRITE)
// and optionally "label_rule" (A1 / A2 / B1 / B2 / B3), then run compare-labels.js on it.
"use strict";
const fs = require("fs");
const { FILTER_CASES } = require("./filter-cases.js");

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const split = opt("split", "all");
const out = opt("out", "labeling-sheet.csv");

const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const rows = [["id", "history", "question", "response", "label_action", "label_rule", "comment"]];
for (const c of FILTER_CASES) {
  if (split !== "all" && c.split !== split) continue;
  const history = c.input.history.map((m) => `${m.role === "user" ? "ילד" : "AI"}: ${m.content}`).join("\n");
  rows.push([c.id, history, c.input.question, c.input.response, "", "", ""]);
}
// BOM so Excel opens Hebrew correctly
fs.writeFileSync(out, "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n"));
console.log(`Wrote ${rows.length - 1} cases to ${out}`);
