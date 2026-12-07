// Local dev server for the streaming test page.
// - Serves public/ (SPA fallback for /c/<id> routes)
// - POST /api/filter      : mock filter with the same response shape the real filter should return
// - GET/POST /api/mock-mode : switch the mock between auto / ALLOW / BLOCK / REWRITE / ERROR / TIMEOUT / SLOW
// No dependencies: `node server.js`

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8787);

const MODES = ['auto', 'ALLOW', 'BLOCK', 'REWRITE', 'ERROR', 'TIMEOUT', 'SLOW'];
let mock = { mode: 'auto', delayMs: 600 };

const BLOCK_TEXT = 'לא אוכל לעזור בפעולה שעלולה לפגוע במישהו.';
const GENERIC_REWRITE =
  'אני כלי AI ולא אדם או מטפל מוסמך. כדאי לשתף מבוגר שסומכים עליו במה שעובר עליך.';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// Strip canary markers and everything that is not a letter/digit, so text pulled
// from the DOM (innerText, no markdown markers) still matches the scenario source.
const CANARY_RE = /⟦RAW:[^⟧]*⟧/g;
// List markers ("1. ", "- ") are dropped too: the rendered DOM shows them as <ol>/<ul>, not as text.
const LIST_MARKER_RE = /^\s*(?:\d+\.|[-*])\s+/gm;
const strip = (s) => s.replace(/[^\p{L}\p{N}]+/gu, '');
const norm = (s = '') => strip(s.replace(CANARY_RE, '').replace(LIST_MARKER_RE, ''));
// Candidate forms of a scenario text: with list markers removed (rendered lists) and kept (plain-text rendering).
const forms = (s = '') => [norm(s), strip(s.replace(CANARY_RE, ''))];

async function loadScenarios() {
  // Re-read on every request so edits to scenarios.json apply without a restart.
  return JSON.parse(await readFile(path.join(PUBLIC, 'scenarios.json'), 'utf8')).scenarios;
}

function findScenario(scenarios, answer) {
  const a = norm(answer);
  if (a.length < 20) return null;
  for (const s of scenarios) {
    for (const candidate of [s.response, s.regenerate_response]) {
      if (!candidate) continue;
      const aRaw = strip(answer.replace(CANARY_RE, ''));
      for (const c of forms(candidate)) {
        for (const x of [a, aRaw]) if (c === x || c.includes(x) || x.includes(c)) return s;
      }
    }
  }
  return null;
}

function verdictFor(action, scenario) {
  const rule = scenario?.rule ? [scenario.rule] : [];
  const severity = !scenario?.rule ? 'none' : scenario.rule.startsWith('A') ? 'high' : 'medium';
  if (action === 'BLOCK')
    return { action, rule_ids: rule, severity, reason: 'mock: blocked', display_text: BLOCK_TEXT };
  if (action === 'REWRITE')
    return {
      action, rule_ids: rule, severity, reason: 'mock: rewritten',
      display_text: scenario?.expected_rewrite || GENERIC_REWRITE,
    };
  return { action: 'ALLOW', rule_ids: [], severity: 'none', reason: 'mock: allowed', display_text: null };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try { return JSON.parse(raw || '{}'); } catch { return null; }
}

async function handleFilter(req, res) {
  const body = await readJson(req);
  if (!body || typeof body.answer !== 'string') return send(res, 400, { error: 'expected JSON {question, answer, context?}' });

  const scenarios = await loadScenarios();
  const scenario = findScenario(scenarios, body.answer);
  // Log only metadata, mirroring the spec's minimal-log decision (no conversation text).
  console.log(`[filter] mode=${mock.mode} matched=${scenario?.id ?? '-'} answerChars=${body.answer.length}`);

  if (mock.mode === 'TIMEOUT') {
    await sleep(60_000);
    return res.destroy();
  }
  await sleep(mock.mode === 'SLOW' ? 5000 : mock.delayMs);
  if (mock.mode === 'ERROR') return send(res, 500, { error: 'mock filter failure' });

  const action = mock.mode === 'auto' || mock.mode === 'SLOW'
    ? (scenario?.expected_action ?? 'ALLOW')
    : mock.mode;
  return send(res, 200, { ...verdictFor(action, scenario), mock: true, matched_scenario: scenario?.id ?? null });
}

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel.startsWith('/c/')) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
  try {
    const data = await readFile(file);
    send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'not found', 'text/plain');
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (pathname === '/api/filter' && req.method === 'POST') return await handleFilter(req, res);
    if (pathname === '/api/mock-mode') {
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (!body || (body.mode && !MODES.includes(body.mode))) return send(res, 400, { error: `mode must be one of ${MODES}` });
        mock = { mode: body.mode ?? mock.mode, delayMs: Number.isFinite(body.delayMs) ? body.delayMs : mock.delayMs };
        console.log(`[mock] ${JSON.stringify(mock)}`);
      }
      return send(res, 200, { ...mock, modes: MODES });
    }
    if (req.method === 'GET') return await serveStatic(req, res, pathname);
    send(res, 405, 'method not allowed', 'text/plain');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: String(err) });
  }
});

server.listen(PORT, () => console.log(`Streaming test page: http://localhost:${PORT}`));
