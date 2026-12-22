"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../src/adapters/gemini-adapter.js"), "utf8");
const ID = "data-besafe-response-id";
const APPROVED = "data-besafe-approved";

function setup() {
  const messages = [];
  let streaming = true;
  let now = 0;
  let tick;
  let count = 0;
  const errors = [];
  const completed = [];

  function element(tag, textContent = "", attrs = {}) {
    const attributes = new Map(Object.entries(attrs));
    return {
      isConnected: true,
      matches: selector => selector.split(",").some(part => part.trim() === tag),
      getClientRects: () => [{}],
      getAttribute: name => attributes.get(name) ?? null,
      hasAttribute: name => attributes.has(name),
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
      querySelectorAll: () => [],
      querySelector: () => null,
      closest: () => null,
      cloneNode: () => ({ textContent, querySelectorAll: () => [] }),
      contains(other) { return other === this; },
      compareDocumentPosition(other) {
        return messages.indexOf(this) < messages.indexOf(other) ? 4 : 2;
      }
    };
  }

  function appendTurn(question, answer, attributes) {
    const reply = element("model-response", answer, attributes);
    messages.push(element("user-query", question), reply);
    return reply;
  }

  const previous = appendTurn("Name a color", "Blue.", { [ID]: "approved", [APPROVED]: "true" });
  const root = element("chat-window");
  root.querySelectorAll = selector => messages.filter(message => message.matches(selector));
  root.contains = reply => messages.includes(reply);
  const stop = element("button", "", { "aria-label": "Stop response" });
  const composer = { querySelectorAll: () => streaming ? [stop] : [] };
  const context = {
    Date: { now: () => now },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    MutationObserver: class { observe() {} },
    crypto: { randomUUID: () => `response-${++count}` },
    getComputedStyle: () => ({}),
    location: { pathname: "/app/chat" },
    setInterval(callback) { tick = callback; },
    document: {
      head: { append() {} },
      createElement: () => ({}),
      addEventListener() {},
      querySelectorAll(selector) {
        if (root.matches(selector)) return [root];
        if (selector.startsWith("input-area-v2,")) return [composer];
        return [];
      }
    }
  };

  vm.runInNewContext(`${source}\nstartGeminiAdapter`, context)({
    onResponseStart() {},
    onResponseError(id) { errors.push(id); },
    onResponseComplete(id, data) { completed.push([id, data.question, data.response]); }
  }, Symbol("conversation"));

  return {
    previous, appendTurn, errors, completed,
    stopStreaming() { streaming = false; },
    poll(elapsed = 300) { now += elapsed; tick(); }
  };
}

test("early Stop keeps the previous approval and checks a newly mounted reply", async () => {
  const { previous, appendTurn, errors, completed, stopStreaming, poll } = setup();
  poll();
  assert.equal(previous.getAttribute(ID), "approved");
  assert.equal(previous.getAttribute(APPROVED), "true");

  const fresh = appendTurn("Name a shape", "Triangle.");
  poll();
  assert.ok(fresh.getAttribute(ID));
  assert.equal(fresh.getAttribute(APPROVED), null);
  stopStreaming();
  poll();
  poll(900);
  await Promise.resolve();

  assert.deepEqual(completed, [[fresh.getAttribute(ID), "Name a shape", "Triangle."]]);
  assert.deepEqual(errors, []);
  assert.equal(previous.getAttribute(APPROVED), "true");
});

test("early Stop with no new turn cannot report an error on the previous reply", () => {
  const { previous, errors, stopStreaming, poll } = setup();
  poll();
  stopStreaming();
  poll();
  poll(5000);

  assert.ok(!errors.includes(previous.getAttribute(ID)), "An extraction error targeted the approved reply");
  assert.equal(previous.getAttribute(ID), "approved");
  assert.equal(previous.getAttribute(APPROVED), "true");
});
