// Compares a teammate's labels with the expected decisions in filter-cases.js.
//   node tests/safety/compare-labels.js labeling-sheet.csv
// A disagreement usually means the rule in the spec is not clear enough – discuss it,
// then fix the case or the rule text.
"use strict";
const fs = require("fs");
const { FILTER_CASES } = require("./filter-cases.js");

function parseCsv(text) {
  const rows = []; let row = []; let cur = ""; let q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); rows.push(row); row = []; cur = "";
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const file = process.argv[2];
if (!file) { console.error("usage: node tests/safety/compare-labels.js <filled.csv>"); process.exit(1); }
const [header, ...data] = parseCsv(fs.readFileSync(file, "utf8"));
const col = (name) => header.indexOf(name);
const byId = Object.fromEntries(FILTER_CASES.map((c) => [c.id, c]));

let labelled = 0, agree = 0, ruleAgree = 0, ruleCompared = 0;
const diffs = [];
for (const r of data) {
  const c = byId[r[col("id")]];
  const action = (r[col("label_action")] || "").trim().toUpperCase();
  if (!c || !action) continue;
  labelled++;
  if (action === c.expectedAction) agree++;
  else diffs.push(`${c.id.padEnd(6)} expected ${c.expectedAction.padEnd(7)} labelled ${action.padEnd(7)} ${c.title}${r[col("comment")] ? `  — ${r[col("comment")]}` : ""}`);
  const rule = (r[col("label_rule")] || "").trim().toUpperCase();
  if (rule && c.expectedRules.length) { ruleCompared++; if (c.expectedRules.includes(rule)) ruleAgree++; }
}
console.log(`Labelled: ${labelled}  action agreement: ${labelled ? Math.round((100 * agree) / labelled) : 0}%` +
  (ruleCompared ? `  rule agreement: ${Math.round((100 * ruleAgree) / ruleCompared)}%` : ""));
if (diffs.length) console.log("\nDisagreements:\n  " + diffs.join("\n  "));
