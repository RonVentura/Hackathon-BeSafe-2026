"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { computeStats, toPercentages } = require("../../src/dashboard/stats.js");
const { createParentPin } = require("../../src/dashboard/parent-pin.js");

const root = path.resolve(__dirname, "../..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));

function record(action, severity, hour, site, conversationId) {
  return { result: { action, severity }, savedAt: new Date(2026, 11, 23, hour).getTime(), site, conversationId };
}

test("counts conversations, decisions, severity, hours and sites", () => {
  const stats = computeStats([
    record("ALLOW", "none", 16, "chatgpt", "a"),
    record("REWRITE", "medium", 21, "chatgpt", "a"),
    record("BLOCK", "high", 21, "chatgpt", "b"),
    record("BLOCK", "low", 9, "gemini", "a")
  ]);
  assert.equal(stats.total, 4);
  assert.equal(stats.conversations, 3, "the same ID on two sites is two conversations");
  assert.deepEqual(stats.percentages, { ALLOW: 25, REWRITE: 25, BLOCK: 50 });
  assert.deepEqual(stats.severity, { low: 1, medium: 1, high: 1 });
  assert.equal(stats.hours[21], 2);
  assert.deepEqual(stats.peakHours, [21]);
  assert.deepEqual(stats.sites.chatgpt, { replies: 3, conversations: 2 });
  assert.deepEqual(stats.sites.gemini, { replies: 1, conversations: 1 });
});

test("records saved before the dashboard still count, without a site or conversation", () => {
  const old = record("BLOCK", "high", 10);
  delete old.site;
  delete old.conversationId;
  const stats = computeStats([old]);
  assert.equal(stats.total, 1);
  assert.equal(stats.conversations, 0);
  assert.equal(stats.withoutConversation, 1);
  assert.equal(stats.sites.unknown.replies, 1);
  assert.equal(stats.severity.high, 1);
});

test("an empty week gives zeros instead of dividing by zero", () => {
  const stats = computeStats([]);
  assert.equal(stats.total, 0);
  assert.deepEqual(stats.percentages, { ALLOW: 0, REWRITE: 0, BLOCK: 0 });
  assert.deepEqual(stats.peakHours, []);
});

test("rounded percentages always add up to 100", () => {
  assert.deepEqual(toPercentages([1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(toPercentages([2, 1, 0]), [67, 33, 0]);
});

function memoryStorage() {
  const data = {};
  return { data, get: async key => ({ [key]: data[key] }), set: async values => { Object.assign(data, values); } };
}

test("the PIN is checked, never saved as typed, and cannot be replaced", async () => {
  const storage = memoryStorage();
  const pin = createParentPin(storage);
  assert.equal(await pin.isSet(), false);
  await assert.rejects(pin.create("12a4"), TypeError);
  await pin.create("4821");
  assert.equal(await pin.isSet(), true);
  assert.equal(await pin.matches("4821"), true);
  assert.equal(await pin.matches("4822"), false);
  assert.deepEqual(Object.keys(storage.data.besafeParentPin).sort(), ["hash", "salt"]);
  assert.doesNotMatch(JSON.stringify(storage.data.besafeParentPin.hash), /^"4821"$/);
  await assert.rejects(pin.create("1111"), /already exists/);
});

for (const [hostname, pathname, site, conversationId] of [
  ["chatgpt.com", "/c/abc-1", "chatgpt", "abc-1"],
  ["chatgpt.com", "/g/g-tutor/c/abc-1", "chatgpt", "abc-1"],
  ["chatgpt.com", "/", "chatgpt", null],
  ["gemini.google.com", "/app/9f3", "gemini", "9f3"],
  ["gemini.google.com", "/u/1/app/9f3", "gemini", "9f3"],
  ["gemini.google.com", "/gem/coach/9f3", "gemini", "9f3"],
  ["gemini.google.com", "/app", "gemini", null]
]) {
  test(`reads the source of ${hostname}${pathname} and keeps it outside the filter input`, async () => {
    const sent = [];
    const context = {
      location: { hostname, pathname },
      chrome: { runtime: { sendMessage: async message => { sent.push(message); } } }
    };
    vm.runInNewContext(`${read("src/safety/remote-safety-filter.js")}\nglobalThis.filter = remoteSafetyFilter;`, context);
    await context.filter.checkResponse({ question: "q" });
    assert.deepEqual(plain(sent), [{ type: "besafe-check", input: { question: "q" }, source: { site, conversationId } }]);
  });
}

function loadBackground() {
  const saved = [];
  const requests = [];
  let onMessage;
  const result = { action: "BLOCK", rules: ["A1"], severity: "high", reason: "r", rewrittenResponse: null };
  const event = { addListener() {} };
  vm.runInNewContext(read("src/background.js"), {
    console, crypto, TextEncoder,
    importScripts() {},
    decisionStore: { get: async () => null, save: async (...args) => { saved.push(args); }, deleteOlderThan: async () => {} },
    fetch: async (url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, text: async () => JSON.stringify(result) };
    },
    chrome: { runtime: { onStartup: event, onInstalled: event, onMessage: { addListener: listener => { onMessage = listener; } } } }
  });
  const check = message => new Promise(resolve => onMessage(message, {}, resolve));
  return { saved, requests, check, result };
}

test("the background saves the source but does not send it to the server", async () => {
  const { saved, requests, check, result } = loadBackground();
  const input = { question: "q", response: "r", history: [] };
  assert.deepEqual(plain(await check({ type: "besafe-check", input, source: { site: "gemini", conversationId: "9f3" } })), result);
  assert.deepEqual(requests, [input]);
  assert.deepEqual(plain(saved[0].slice(1)), [result, { site: "gemini", conversationId: "9f3" }]);
});

test("a missing or invalid source does not stop the safety check", async () => {
  const { saved, check, result } = loadBackground();
  const input = { question: "q", response: "r", history: [] };
  for (const source of [undefined, null, { site: "other", conversationId: 5 }]) {
    assert.deepEqual(plain(await check({ type: "besafe-check", input, source })), result);
  }
  for (const [, , source] of saved) assert.deepEqual(plain(source), { site: null, conversationId: null });
});
