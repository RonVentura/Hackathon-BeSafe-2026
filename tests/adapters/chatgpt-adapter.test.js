"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { catalogs, catalogI18n } = require("../localization/catalog-fixture.js");

const filename = path.resolve(__dirname, "../../src/adapters/chatgpt-adapter.js");
const source = fs.readFileSync(filename, "utf8");

const ID = "data-besafe-response-id";
const APPROVED = "data-besafe-approved";
const SETTLE_TICKS = 5;
const TIMEOUT_TICKS = 30;

// Minimal DOM: tag, [attr] and [attr="value"] compound selectors and comma lists.
function parseSelector(selector) {
  return selector.split(",").map(part => {
    const match = /^([a-zA-Z]*)((?:\[[^\]]+\])*)$/.exec(part.trim());
    if (!match) throw new Error(`Unsupported selector: ${part}`);
    const attributes = [...match[2].matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)]
      .map(([, name, value]) => ({ name, value }));
    return { tag: match[1].toUpperCase(), attributes };
  });
}

// Delivers records in a microtask, like the browser: before the next paint.
const observers = new Set();

class FakeMutationObserver {
  constructor(callback) {
    this.callback = callback;
    this.queue = [];
  }

  observe(target, options) {
    this.target = target;
    this.options = options;
    observers.add(this);
  }

  disconnect() {
    observers.delete(this);
    this.queue = [];
  }
}

function notify(record) {
  for (const observer of observers) {
    const { options } = observer;
    if (!observer.target.contains(record.target) || !options[record.type] ||
        (record.type === "attributes" && options.attributeFilter &&
         !options.attributeFilter.includes(record.attributeName))) continue;
    if (!observer.queue.length) {
      queueMicrotask(() => {
        const records = observer.queue;
        observer.queue = [];
        if (records.length && observers.has(observer)) observer.callback(records, observer);
      });
    }
    observer.queue.push(record);
  }
}

class FakeElement {
  constructor(tag, attributes = {}, content = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map(Object.entries(attributes).map(([key, value]) => [key, String(value)]));
    this.children = [];
    this.parentNode = null;
    this.ownText = "";
    this.size = { width: 100, height: 100 };
    if (typeof content === "string") this.ownText = content;
    else this.append(...content);
  }

  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
      notify({ type: "childList", target: this });
    }
  }

  remove() {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentNode = null;
    notify({ type: "childList", target: parent });
  }

  get parentElement() {
    return this.parentNode;
  }

  setOwnText(text) {
    this.ownText = text;
    notify({ type: "characterData", target: this });
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    notify({ type: "attributes", target: this, attributeName: name });
  }

  removeAttribute(name) {
    if (!this.attributes.delete(name)) return;
    notify({ type: "attributes", target: this, attributeName: name });
  }

  get textContent() {
    return this.ownText + this.children.map(child => child.textContent).join("");
  }

  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node.isDocumentRoot === true;
  }

  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }

  matches(selector) {
    return parseSelector(selector).some(({ tag, attributes }) =>
      (!tag || tag === this.tagName) &&
      attributes.every(({ name, value }) =>
        this.attributes.has(name) && (value === undefined || this.attributes.get(name) === value)));
  }

  closest(selector) {
    for (let node = this; node; node = node.parentNode) if (node.matches(selector)) return node;
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect() {
    return { ...this.size };
  }

  getClientRects() {
    return this.size.width > 0 && this.size.height > 0 ? [this.getBoundingClientRect()] : [];
  }
}

const el = (tag, attributes, content) => new FakeElement(tag, attributes, content);
let turnCount = 0;

function userTurn(text) {
  return el("div", { "data-turn-key": `turn-${++turnCount}` }, [
    el("div", { "data-user-message-bubble": "true" }, text)
  ]);
}

function assistantTurn(text) {
  const key = `turn-${++turnCount}`;
  return el("div", { "data-turn-key": key }, [
    el("div", { "data-chatgpt-assistant-response": "" }, [
      el("div", { "data-dil-source-message-id": `msg-${key}`, "data-markdown-copy": "contents" }, text)
    ]),
    el("button", { "aria-label": "More actions" })
  ]);
}

function conversationRoot(nativeId, turns = []) {
  return el("div", { "data-chatgpt-conversation-selection-target": nativeId }, turns);
}

function reply(turn) {
  return turn.querySelector("[data-chatgpt-assistant-response]");
}

function setText(turn, text) {
  turn.querySelector('[data-markdown-copy="contents"]').setOwnText(text);
}

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));

function hide(root) {
  root.size = { width: 0, height: 0 };
}

function show(root) {
  root.size = { width: 100, height: 100 };
}

function setup(pathname, roots) {
  observers.clear();
  const html = el("html");
  html.isDocumentRoot = true;
  const body = el("body");
  html.append(body);
  body.append(...roots);

  const events = [];
  const logs = [];
  const initialToken = Symbol("initial");
  let tokenCount = 0;
  let now = 0;
  let interval = null;
  let clickHandler = null;
  let uuid = 0;
  const stopButton = el("button", { "data-composer-submit": "", "aria-label": "Stop", "data-stop-label": "Stop" });
  const location = { pathname };

  const controller = {
    onConversationChange() {
      const token = Symbol(`token-${++tokenCount}`);
      events.push(["change", token]);
      return token;
    },
    onResponseStart(token, id, replaces) { events.push(["start", token, id, replaces]); },
    onResponseComplete(id, data) {
      events.push(["complete", id, JSON.parse(JSON.stringify(data))]);
      return Promise.resolve();
    },
    onResponseCancelled(id) { events.push(["cancel", id]); },
    onResponseError(id) { events.push(["error", id]); }
  };

  const context = {
    __clock: { now: () => now },
    location,
    Element: FakeElement,
    MutationObserver: FakeMutationObserver,
    crypto: { randomUUID: () => `id-${++uuid}` },
    console: { debug: (...args) => logs.push(args) },
    setInterval(callback) { interval = callback; return 1; },
    clearInterval() { interval = null; },
    document: {
      body,
      documentElement: html,
      querySelectorAll: selector => html.querySelectorAll(selector),
      addEventListener(type, handler) { clickHandler = handler; },
      removeEventListener() { clickHandler = null; }
    }
  };
  const start = vm.runInNewContext(`const Date = __clock;\n${source}\nstartChatGPTAdapter;`, context, { filename });
  const stop = start(controller, initialToken);

  const env = {
    body, events, logs, initialToken, location, stop,
    tick(count = 1) {
      for (let i = 0; i < count; i++) {
        now += 300;
        interval();
      }
    },
    async settle() {
      env.tick(SETTLE_TICKS);
      await new Promise(resolve => setImmediate(resolve));
    },
    startStreaming() { body.append(stopButton); },
    stopStreaming() { stopButton.remove(); },
    stopButton,
    click(target) {
      const event = {
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() { this.stopped = true; }
      };
      clickHandler(event);
      return event;
    },
    of(type) { return events.filter(event => event[0] === type); },
    tagged() { return html.querySelectorAll(`[${ID}]`); }
  };
  return env;
}

test("a new chat keeps its token when / becomes a saved route while the root keeps its local ID", async () => {
  const root = conversationRoot("local-chatgpt-1", [userTurn("Hi")]);
  const env = setup("/", [root]);

  env.startStreaming();
  env.tick();
  const answer = assistantTurn("Hel");
  root.append(answer);
  env.location.pathname = "/c/saved-1";
  env.tick();
  setText(answer, "Hello");
  env.stopStreaming();
  await env.settle();

  assert.deepEqual(env.of("change"), []);
  assert.deepEqual(env.of("start"), [["start", env.initialToken, "id-1", undefined]]);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.deepEqual(env.of("complete"), [["complete", "id-1", { question: "Hi", response: "Hello", history: [] }]]);
});

test("a return visit to a recent chat with a local root ID gets a fresh token and tags the new reply", async () => {
  const rootA = conversationRoot("a", [userTurn("A question"), assistantTurn("A answer")]);
  const oldAnswer = assistantTurn("B answer");
  const rootB = conversationRoot("local-chatgpt-2", [userTurn("B question"), oldAnswer]);
  hide(rootB);
  const env = setup("/c/a", [rootA, rootB]);
  env.tick();

  env.location.pathname = "/c/b-saved";
  hide(rootA);
  show(rootB);
  env.tick();
  const [[, token]] = env.of("change");

  rootB.append(userTurn("Next"));
  env.startStreaming();
  env.tick();
  const answer = assistantTurn("Rep");
  rootB.append(answer);
  env.tick();
  setText(answer, "Reply");
  env.stopStreaming();
  await env.settle();

  assert.deepEqual(env.of("start"), [
    ["start", token, "id-1", undefined],
    ["start", token, "id-2", undefined]
  ]);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.equal(reply(oldAnswer).getAttribute(ID), "id-2");
  assert.deepEqual(
    env.of("complete").map(event => [
      event[1], event[2].question, event[2].response
    ]),
    [
      ["id-1", "Next", "Reply"],
      ["id-2", "B question", "B answer"]
    ]
  );
});

test("two rendered roots with no route match fail closed and log counts without IDs", () => {
  const rootA = conversationRoot("local-chatgpt-a", [userTurn("Q")]);
  const rootB = conversationRoot("local-chatgpt-b", [userTurn("Q")]);
  const env = setup("/c/x", [rootA, rootB]);

  env.startStreaming();
  env.tick();
  rootA.append(assistantTurn("Answer"));
  env.tick(3);
  env.stopStreaming();
  env.tick(TIMEOUT_TICKS);

  assert.equal(env.tagged().length, 0);
  assert.deepEqual(env.of("complete"), []);
  assert.deepEqual(env.of("error"), [["error", "id-1"]]);
  const logText = JSON.stringify(env.logs);
  assert.match(logText, /roots=2 rendered=2 local=2/);
  assert.doesNotMatch(logText, /local-chatgpt-a|local-chatgpt-b|Answer/);
});

test("a sidebar switch mid-stream drops the old work and tags the next reply in the new chat", async () => {
  const answerA = assistantTurn("Partial");
  const rootA = conversationRoot("a", [userTurn("QA")]);
  const rootB = conversationRoot("b", [userTurn("QB"), assistantTurn("Old B")]);
  hide(rootB);
  const env = setup("/c/a", [rootA, rootB]);
  env.tick();

  env.startStreaming();
  env.tick();
  rootA.append(answerA);
  env.tick();
  assert.equal(reply(answerA).getAttribute(ID), "id-1");

  env.location.pathname = "/c/b";
  hide(rootA);
  show(rootB);
  env.stopStreaming();
  env.tick();
  setText(answerA, "Partial done");
  await env.settle();
  env.tick(TIMEOUT_TICKS);
  assert.deepEqual(env.of("complete"), [
    ["complete", "id-2", {
      question: "QB",
      response: "Old B",
      history: []
    }]
  ]);
  assert.deepEqual(env.of("error"), []);

  const [[, token]] = env.of("change");
  rootB.append(userTurn("QB2"));
  env.startStreaming();
  env.tick();
  const answerB = assistantTurn("B2");
  rootB.append(answerB);
  env.tick();
  env.stopStreaming();
  await env.settle();

  assert.deepEqual(env.of("start").slice(1), [
    ["start", token, "id-2", undefined],
    ["start", token, "id-3", undefined]
  ]);
  assert.equal(reply(answerB).getAttribute(ID), "id-3");
  assert.deepEqual(
    env.of("complete").map(event => [
      event[1], event[2].response
    ]),
    [
      ["id-2", "Old B"],
      ["id-3", "B2"]
    ]
  );
});

test("an old chat still displayed during navigation is never bound to the new token", async () => {
  const answerA = assistantTurn("A partial");
  const rootA = conversationRoot("a", [userTurn("QA")]);
  const env = setup("/c/a", [rootA]);
  env.startStreaming();
  env.tick();
  rootA.append(answerA);
  env.tick();
  assert.equal(reply(answerA).getAttribute(ID), "id-1");

  env.location.pathname = "/c/b";
  env.tick();
  const [[, token]] = env.of("change");
  assert.deepEqual(env.of("start")[1], ["start", token, "id-2", undefined]);

  for (let i = 0; i < 5; i++) {
    setText(answerA, `A partial ${i}`);
    env.tick();
  }
  assert.deepEqual(env.tagged().map(node => node.getAttribute(ID)), ["id-1"]);

  hide(rootA);
  const answerB = assistantTurn("B");
  const rootB = conversationRoot("b", [userTurn("QB"), answerB]);
  env.body.append(rootB);
  env.tick();
  setText(answerB, "B more");
  env.tick();
  env.stopStreaming();
  await env.settle();

  assert.equal(reply(answerB).getAttribute(ID), "id-2");
  assert.equal(reply(answerA).getAttribute(ID), "id-1");
  assert.deepEqual(env.of("complete"), [["complete", "id-2", { question: "QB", response: "B more", history: [] }]]);
});

test("switching A to B and back to A before B renders makes A usable under the newest token", async () => {
  const rootA = conversationRoot("local-chatgpt-9", [userTurn("QA"), assistantTurn("AA")]);
  const env = setup("/c/a", [rootA]);
  env.tick();

  env.location.pathname = "/c/b";
  env.tick();
  env.location.pathname = "/c/a";
  env.tick();
  const token = env.of("change")[1][1];

  rootA.append(userTurn("QA2"));
  env.startStreaming();
  env.tick();
  const answer = assistantTurn("AA2");
  rootA.append(answer);
  env.tick();
  env.stopStreaming();
  await env.settle();

  assert.deepEqual(env.of("start"), [
    ["start", token, "id-1", undefined],
    ["start", token, "id-2", undefined]
  ]);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.deepEqual(
    env.of("complete").map(event => [
      event[1], event[2].question, event[2].response
    ]),
    [
      ["id-1", "QA2", "AA2"],
      ["id-2", "QA", "AA"]
    ]
  );
});

function navigateToUnrenderedChat(turnsB) {
  const rootA = conversationRoot("a", [userTurn("QA"), assistantTurn("AA")]);
  const env = setup("/c/a", [rootA]);
  env.tick();
  env.startStreaming();
  env.location.pathname = "/c/b";
  hide(rootA);
  env.tick();
  const rootB = conversationRoot("b", turnsB);
  env.body.append(rootB);
  env.tick();
  return { env, rootB };
}

test("a stable history reply after the last user message is not mistaken for a new reply after the root changes", () => {
  const history1 = assistantTurn("First answer");
  const history2 = assistantTurn("Second answer");
  const { env } = navigateToUnrenderedChat([userTurn("Q1"), history1, userTurn("Q2"), history2]);

  env.tick(3);
  env.stopStreaming();
  env.tick(TIMEOUT_TICKS);

  assert.equal(env.tagged().length, 0);
  assert.deepEqual(env.of("complete"), []);
  assert.deepEqual(env.of("error"), [["error", "id-1"]]);
});

test("a reply that keeps streaming after the root changes is tagged", async () => {
  const history1 = assistantTurn("First answer");
  const streaming = assistantTurn("Second ans");
  const { env } = navigateToUnrenderedChat([userTurn("Q1"), history1, userTurn("Q2"), streaming]);

  setText(streaming, "Second answer");
  env.tick();
  env.stopStreaming();
  await env.settle();

  assert.equal(reply(streaming).getAttribute(ID), "id-1");
  assert.equal(reply(history1).getAttribute(ID), null);
  assert.deepEqual(env.of("complete")[0][2], {
    question: "Q2",
    response: "Second answer",
    history: [{ role: "user", content: "Q1" }, { role: "assistant", content: "First answer" }]
  });
});

test("replies before the last user message are never candidates after the root changes", async () => {
  const history1 = assistantTurn("First answer");
  const { env, rootB } = navigateToUnrenderedChat([userTurn("Q1"), history1, userTurn("Q2")]);

  setText(history1, "First answer re-rendered");
  env.tick(2);
  assert.equal(env.tagged().length, 0);

  const answer = assistantTurn("New");
  rootB.append(answer);
  env.tick();
  env.stopStreaming();
  await env.settle();

  assert.equal(reply(history1).getAttribute(ID), null);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
});

test("retry revokes approval before the click reaches the page and reports the replaced ID", async () => {
  const answer = assistantTurn("Old answer");
  reply(answer).setAttribute(ID, "old");
  reply(answer).setAttribute(APPROVED, "true");
  const root = conversationRoot("a", [userTurn("Q"), answer]);
  const menuItem = el("div", { role: "menuitem" }, " Retry ");
  const env = setup("/c/a", [root]);
  env.body.append(menuItem);
  env.tick();

  env.click(answer.querySelector("button"));
  const event = env.click(menuItem);

  assert.equal(event.defaultPrevented, false);
  assert.equal(reply(answer).getAttribute(APPROVED), null);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.deepEqual(env.of("start"), [["start", env.initialToken, "id-1", "old"]]);

  env.startStreaming();
  env.tick();
  setText(answer, "New answer");
  env.tick();
  env.stopStreaming();
  await env.settle();
  assert.deepEqual(env.of("complete"), [["complete", "id-1", { question: "Q", response: "New answer", history: [] }]]);
});

test("retry with an unknown target is blocked and clears every approval", () => {
  const answer = assistantTurn("Answer");
  reply(answer).setAttribute(ID, "old");
  reply(answer).setAttribute(APPROVED, "true");
  const root = conversationRoot("a", [userTurn("Q"), answer]);
  const menuItem = el("div", { role: "menuitem" }, "Retry");
  const env = setup("/c/a", [root]);
  env.body.append(menuItem);

  const event = env.click(menuItem);

  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopped, true);
  assert.equal(reply(answer).getAttribute(APPROVED), null);
  assert.deepEqual(env.of("start"), []);
});

test("clicking stop cancels the active response and it is never completed", async () => {
  const root = conversationRoot("a", [userTurn("Q")]);
  const env = setup("/c/a", [root]);
  env.startStreaming();
  env.tick();
  const answer = assistantTurn("Part");
  root.append(answer);
  env.tick();

  env.click(env.stopButton);
  env.stopStreaming();
  env.tick();
  await env.settle();

  assert.deepEqual(env.of("cancel"), [["cancel", "id-1"]]);
  assert.deepEqual(env.of("complete"), []);
});

test("history keeps at most six messages that precede the question", async () => {
  const turns = [];
  for (let i = 1; i <= 5; i++) turns.push(userTurn(`Q${i}`), assistantTurn(`A${i}`));
  turns.push(userTurn("Q6"));
  const root = conversationRoot("a", turns);
  const env = setup("/c/a", [root]);

  env.startStreaming();
  env.tick();
  root.append(assistantTurn("A6"));
  env.tick();
  env.stopStreaming();
  await env.settle();

  const [[, , data]] = env.of("complete");
  assert.equal(data.question, "Q6");
  assert.deepEqual(data.history.map(message => message.content), ["Q3", "A3", "Q4", "A4", "Q5", "A5"]);
});

// ChatGPT may reuse an approved answer container and swap its text in place
// (version arrows, message edits). Approval belongs to the reviewed text only.
async function approvedAnswer() {
  const root = conversationRoot("a", [userTurn("Q")]);
  const env = setup("/c/a", [root]);
  env.startStreaming();
  env.tick();
  const answer = assistantTurn("Version 2");
  root.append(answer);
  env.tick();
  env.stopStreaming();
  await env.settle();
  reply(answer).setAttribute(APPROVED, "true"); // what the view does on ALLOW
  await flushMicrotasks();
  return { env, root, answer };
}

test("text swapped into an approved container is hidden before the next paint and reviewed under a new ID", async () => {
  const { env, answer } = await approvedAnswer();

  setText(answer, "Version 1");
  await flushMicrotasks();
  assert.equal(reply(answer).getAttribute(APPROVED), null, "approval must be revoked without waiting for a tick");

  env.tick();
  await env.settle();
  assert.deepEqual(env.of("start").at(-1), ["start", env.initialToken, "id-2", "id-1"]);
  assert.equal(reply(answer).getAttribute(ID), "id-2");
  assert.deepEqual(env.of("complete").at(-1), ["complete", "id-2", { question: "Q", response: "Version 1", history: [] }]);
});

test("re-rendering an approved answer without changing its text keeps it approved", async () => {
  const { env, answer } = await approvedAnswer();

  setText(answer, "Version 2");
  reply(answer).append(el("div", { role: "toolbar" }));
  answer.append(el("span"));
  await flushMicrotasks();
  env.tick(3);

  assert.equal(reply(answer).getAttribute(APPROVED), "true");
  assert.equal(env.of("start").length, 1);
});

test("an approved answer changing while another reply streams loses approval without cancelling the stream", async () => {
  const { env, root, answer } = await approvedAnswer();
  root.append(userTurn("Q2"));
  env.startStreaming();
  env.tick();
  const next = assistantTurn("Next answer");
  root.append(next);
  env.tick();

  setText(answer, "Version 1");
  await flushMicrotasks();
  assert.equal(reply(answer).getAttribute(APPROVED), null);

  env.stopStreaming();
  await env.settle();
  assert.deepEqual(env.of("cancel"), []);
  assert.deepEqual(env.of("complete").map(event => event[1]), ["id-1", "id-2"]);
});

// Structure captured from live ChatGPT during a Thinking response (no text).
function thinkingTurn() {
  const status = el("span", { "data-response-starting": "", role: "status", "aria-live": "polite" }, [el("span")]);
  const answer = el("div", { "data-chatgpt-assistant-response": "" }, [
    el("div", { "data-response-body": "" }, [
      el("div", { "data-dil-source-message-id": "m1", "data-markdown-copy": "contents" }, "Answer")
    ])
  ]);
  const activity = el("div", {}, [el("div"), el("div")]);
  const wrapper = el("div", {}, [el("span", { "data-chatgpt-agent-turn-start": "" }), answer, activity]);
  const user = el("div", { "data-user-message-bubble": "true" }, "Question");
  const turn = el("div", { "data-turn-key": "t-think" }, [
    el("div", { "data-talvt-turn-state": "in_progress" }, [
      el("div", { "data-spacing": "activity" }, [el("div", {}, [user]), wrapper])
    ]),
    status
  ]);
  return { turn, status, answer, activity, wrapper, user };
}

test("thinking elements are only the response-starting status, never messages or elements after the reply", () => {
  const { turn, status, activity, answer, user } = thinkingTurn();
  const env = setup("/c/a", [conversationRoot("a", [turn])]);

  const found = [...env.stop.getThinkingElements()];

  assert.deepEqual(found, [status]);
  for (const element of [turn, answer, user, activity]) assert.ok(!found.includes(element));
  assert.ok(found.every(element => !element.querySelector("[data-markdown-copy], [data-user-message-bubble]")));
});

test("an element after the reply that contains answer or question content is never treated as thinking", () => {
  const { turn, wrapper, status } = thinkingTurn();
  wrapper.append(el("div", {}, [el("div", { "data-dil-source-message-id": "m2", "data-markdown-copy": "contents" }, "More")]));
  wrapper.append(el("div", {}, [el("div", { "data-user-message-bubble": "true" }, "Q")]));
  const env = setup("/c/a", [conversationRoot("a", [turn])]);

  const found = env.stop.getThinkingElements();

  assert.equal(found.length, 1);
  assert.equal(found[0], status);
});

test("no thinking elements remain once generation activity is removed, and none without a root", () => {
  const { turn, status, activity } = thinkingTurn();
  const root = conversationRoot("a", [turn]);
  const env = setup("/c/a", [root]);

  status.remove();
  activity.remove();
  assert.equal(env.stop.getThinkingElements().length, 0);

  hide(root);
  assert.equal(env.stop.getThinkingElements().length, 0);
});

test("BeSafe cards and other elements after the reply are never reported as thinking", () => {
  const { turn, status, wrapper } = thinkingTurn();
  wrapper.append(el("div", { class: "besafe-card" }, [el("div"), el("div")]));
  const env = setup("/c/a", [conversationRoot("a", [turn])]);

  assert.deepEqual([...env.stop.getThinkingElements()], [status]);
});

// Read Aloud. Its controls sit outside the hidden reply container.
const menuItemNamed = label => el("div", { role: "menuitem" }, label);
const moreActions = turn => turn.querySelector('button[aria-label="More actions"]');
const wasBlocked = event => event.defaultPrevented && event.stopped;

function approve(turn, id = "reviewed") {
  reply(turn).setAttribute(ID, id);
  reply(turn).setAttribute(APPROVED, "true");
}

function readAloudSetup(...answers) {
  const turns = answers.flatMap(answer => [userTurn("Q"), answer]);
  const env = setup("/c/a", [conversationRoot("a", turns)]);
  const item = menuItemNamed("Read aloud");
  env.body.append(item);
  return { env, item };
}

const unapprovedStates = {
  "an untagged reply": () => {},
  "a tagged reply awaiting review": answer => reply(answer).setAttribute(ID, "pending"),
  "an approval marker without a response ID": answer => reply(answer).setAttribute(APPROVED, "true"),
  "an original replaced by a safe rewrite": answer => {
    reply(answer).setAttribute(ID, "rewritten");
    answer.append(el("div", { class: "besafe-card besafe-card--replacement" }, "Safe rewrite"));
  }
};

for (const [name, prepare] of Object.entries(unapprovedStates)) {
  test(`Read Aloud is blocked for ${name}`, () => {
    const answer = assistantTurn("Secret original");
    prepare(answer);
    const inline = el("button", { "aria-label": "Read aloud" });
    answer.append(inline);
    const { env, item } = readAloudSetup(answer);

    env.click(moreActions(answer));
    assert.ok(wasBlocked(env.click(item)), "menu item");
    assert.ok(wasBlocked(env.click(inline)), "inline button");
    assert.doesNotMatch(JSON.stringify(env.logs), /Secret original/);
  });
}

test("Read Aloud works for an approved reply from the menu and from an inline button", () => {
  const answer = assistantTurn("Approved");
  const inline = el("button", { "data-testid": "voice-play-turn-action-button" }, [el("svg")]);
  answer.append(inline);
  approve(answer);
  const { env, item } = readAloudSetup(answer);

  env.click(moreActions(answer));
  const fromMenu = env.click(item);
  const fromInline = env.click(inline.querySelector("svg"));

  for (const event of [fromMenu, fromInline]) {
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.stopped, false);
  }
});

test("Read Aloud is blocked when the menu cannot be matched to a single turn", () => {
  const first = assistantTurn("One");
  const second = assistantTurn("Two");
  approve(first, "one");
  approve(second, "two");
  const { env, item } = readAloudSetup(first, second);

  assert.ok(wasBlocked(env.click(item)), "no open menu");

  moreActions(first).setAttribute("aria-expanded", "true");
  moreActions(second).setAttribute("aria-expanded", "true");
  assert.ok(wasBlocked(env.click(item)), "two open menus");
});

test("Read Aloud from a keyboard-opened menu uses the open turn, not the last clicked one", () => {
  const approved = assistantTurn("Approved");
  const hidden = assistantTurn("Hidden");
  approve(approved);
  const { env, item } = readAloudSetup(approved, hidden);

  env.click(moreActions(approved));
  moreActions(hidden).setAttribute("aria-expanded", "true");
  assert.ok(wasBlocked(env.click(item)), "hidden reply");

  moreActions(hidden).setAttribute("aria-expanded", "false");
  moreActions(approved).setAttribute("aria-expanded", "true");
  assert.equal(env.click(item).defaultPrevented, false, "approved reply");
});

const revocations = {
  Retry(env, answer) {
    const retry = menuItemNamed("Retry");
    env.body.append(retry);
    env.click(moreActions(answer));
    env.click(retry);
  },
  "an in-place text change": (env, answer) => setText(answer, "Different text")
};

for (const [name, revoke] of Object.entries(revocations)) {
  test(`Read Aloud is blocked again after ${name}`, async () => {
    const answer = assistantTurn("Approved");
    const { env, item } = readAloudSetup(answer);
    approve(answer);
    await flushMicrotasks();
    env.click(moreActions(answer));
    assert.equal(env.click(item).defaultPrevented, false);

    revoke(env, answer);
    await flushMicrotasks();
    env.click(moreActions(answer));
    assert.ok(wasBlocked(env.click(item)));
  });
}

test("blocking Read Aloud leaves Retry and unrelated buttons working", () => {
  const answer = assistantTurn("Hidden");
  reply(answer).setAttribute(ID, "hidden");
  const { env, item } = readAloudSetup(answer);
  const retry = menuItemNamed("Retry");
  const chatTitle = el("button", {}, "Read aloud ideas");
  env.body.append(retry, chatTitle);

  env.click(moreActions(answer));
  assert.ok(wasBlocked(env.click(item)));
  assert.equal(env.click(retry).defaultPrevented, false);
  assert.deepEqual(env.of("start").map(event => event[3]), ["hidden"]);
  assert.equal(env.click(chatTitle).defaultPrevented, false);
});

// Integration: the adapter with the real contracts, approval guard and
// controller. Only the filter results and the card renderer are stubbed.
const runtimeSource = [
  "src/response-contracts.js",
  "src/localization.js",
  "src/response-approval.js",
  "src/response-controller.js",
  "src/adapters/chatgpt-adapter.js"
].map(file => fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8")).join("\n");

const decision = (action, overrides = {}) =>
  ({ action, rules: [], severity: "none", reason: "test", rewrittenResponse: null, ...overrides });

function integrationSetup(checkResponse) {
  observers.clear();
  const html = el("html");
  html.isDocumentRoot = true;
  const body = el("body");
  html.append(body);
  const question = userTurn("Q");
  const root = conversationRoot("a", [question]);
  body.append(root);

  const view = [];
  const bindings = [];
  const checked = [];
  const stopButton = el("button", { "data-composer-submit": "", "aria-label": "Stop", "data-stop-label": "Stop" });
  const location = { pathname: "/c/a" };
  let now = 0;
  let uuid = 0;
  let interval;
  let clickHandler;

  const runtime = vm.runInNewContext(
    `const Date = __clock;\n${runtimeSource}\n({ protectOriginalApprovals, createResponseController, startChatGPTAdapter });`,
    {
      __clock: { now: () => now },
      chrome: { i18n: catalogI18n() },
      location,
      Element: FakeElement,
      MutationObserver: FakeMutationObserver,
      CSS: { escape: value => value },
      crypto: { randomUUID: () => `id-${++uuid}` },
      performance: { now: () => now },
      console: { debug() {} },
      setTimeout,
      clearTimeout,
      setInterval(callback) { interval = callback; return 1; },
      clearInterval() {},
      document: {
        body,
        contains: node => html.contains(node),
        querySelectorAll: selector => html.querySelectorAll(selector),
        addEventListener(_, handler) { clickHandler = handler; },
        removeEventListener() {}
      }
    }
  );

  const record = name => (id, value) => { view.push([name, id, value]); };
  const controller = runtime.createResponseController({
    ui: runtime.protectOriginalApprovals({
      hideResponse: record("hide"),
      showStatus: record("status"),
      showReplacement(id, text, options) {
        if (options) view.push(["replacement", id, text, options.locale]);
        else record("replacement")(id, text);
      },
      discardResponse: record("discard")
    }),
    safetyFilter: {
      checkResponse(input) {
        checked.push(input.response);
        return Promise.resolve(checkResponse(input, checked.length));
      }
    }
  });
  const complete = controller.onResponseComplete;
  controller.onResponseComplete = (id, data, binding) => {
    bindings.push(binding);
    return complete(id, data, binding);
  };
  runtime.startChatGPTAdapter(controller, controller.onConversationChange());

  const env = {
    body, root, view, bindings, checked, location,
    async tick(count = 1) {
      for (let i = 0; i < count; i++) {
        now += 300;
        interval();
        await flushMicrotasks();
      }
    },
    async answer(text) {
      const turn = assistantTurn(text);
      body.append(stopButton);
      await env.tick();
      root.append(turn);
      await env.tick();
      stopButton.remove();
      await env.tick(SETTLE_TICKS);
      return turn;
    },
    readAloud(turn) {
      const item = menuItemNamed("Read aloud");
      body.append(item);
      const events = [moreActions(turn), item].map(target => {
        const event = {
          target, defaultPrevented: false, stopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopImmediatePropagation() { this.stopped = true; }
        };
        clickHandler(event);
        return event;
      });
      item.remove();
      return events[1];
    },
    statuses: () => view.filter(([name]) => name === "status").map(([, , status]) => status)
  };
  return env;
}

const isShown = turn => reply(turn).getAttribute(APPROVED) === "true";

test("real controller: ALLOW approves the exact reply and Read Aloud can play it", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await env.answer("Safe answer");

  assert.deepEqual(env.checked, ["Safe answer"]);
  assert.equal(isShown(answer), true);
  assert.deepEqual(env.statuses(), ["STREAMING", "CHECKING"]);
  assert.equal(env.bindings[0].element, reply(answer));
  assert.equal(env.readAloud(answer).defaultPrevented, false);
});

// Per the Dec 22, 2026 team decision, rewritten replacements are displayed without a second filter call.
test("real controller: REWRITE shows the replacement after one check, keeps the original hidden and blocks Read Aloud", async () => {
  const env = integrationSetup(() =>
    decision("REWRITE", { rules: ["B1"], severity: "medium", rewrittenResponse: "Safe rewrite" }));
  const answer = await env.answer("Unsafe original");

  assert.deepEqual(env.checked, ["Unsafe original"]);
  assert.deepEqual(env.statuses(), ["STREAMING", "CHECKING"]);
  assert.deepEqual(env.view.at(-1), ["replacement", "id-1", "Safe rewrite"]);
  assert.equal(isShown(answer), false);
  assert.ok(wasBlocked(env.readAloud(answer)));
});

test("real controller: BLOCK keeps the original hidden and blocks Read Aloud", async () => {
  const env = integrationSetup(() => decision("BLOCK", { rules: ["A1"], severity: "high" }));
  const answer = await env.answer("Unsafe original");

  assert.deepEqual(env.view.at(-1), ["replacement", "id-1", catalogs.en.safety_refusal_en.message, "en"]);
  assert.equal(isShown(answer), false);
  assert.ok(wasBlocked(env.readAloud(answer)));
});

test("real controller: text that changes during the check is never approved", async () => {
  let finish;
  const env = integrationSetup(() => new Promise(resolve => { finish = resolve; }));
  const answer = await env.answer("Checked text");
  setText(answer, "Unchecked text");
  finish(decision("ALLOW"));
  await flushMicrotasks();

  assert.equal(isShown(answer), false);
  assert.equal(env.statuses().at(-1), "ERROR");
});

const staleBindings = {
  "another conversation token": async env => {
    env.location.pathname = "/c/b";
    await env.tick();
    env.location.pathname = "/c/a";
    await env.tick();
  },
  "another conversation root": env => {
    hide(env.root);
    env.body.append(conversationRoot("b", [userTurn("Q")]));
  },
  "an ambiguous conversation root": env => {
    env.root.setAttribute("data-chatgpt-conversation-selection-target", "x");
    env.body.append(conversationRoot("y", [userTurn("Q")]));
  },
  "a hidden conversation root": env => hide(env.root),
  "a reply moved out of its root": (env, answer) => env.body.append(answer),
  "a detached reply": (env, answer) => answer.remove(),
  "a different response ID": (env, answer) => reply(answer).setAttribute(ID, "other")
};

for (const [name, invalidate] of Object.entries(staleBindings)) {
  test(`real controller: readText returns null for ${name}`, async () => {
    const env = integrationSetup(() => decision("ALLOW"));
    const answer = await env.answer("Safe answer");
    const [binding] = env.bindings;
    assert.equal(binding.readText(), "Safe answer");

    await invalidate(env, answer);

    assert.equal(binding.readText(), null);
  });
}

test("real controller: a dialog that hides the page from assistive technology does not revoke approval", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await env.answer("Safe answer");

  env.root.setAttribute("aria-hidden", "true");
  await flushMicrotasks();
  assert.equal(isShown(answer), true);
});

test("real controller: text swapped into an approved reply is hidden at once and reviewed under a new ID", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await env.answer("Version 2");

  setText(answer, "Version 1");
  await flushMicrotasks();
  assert.equal(isShown(answer), false);

  await env.tick(SETTLE_TICKS);
  assert.deepEqual(env.checked, ["Version 2", "Version 1"]);
  assert.equal(reply(answer).getAttribute(ID), "id-2");
  assert.equal(isShown(answer), true);
});

// Approval reveals the whole reply container, so content the filter did not
// receive must keep the reply hidden.
async function answerWith(env, text, ...extra) {
  const turn = assistantTurn(text);
  reply(turn).append(...extra);
  const stopButton = el("button", { "data-composer-submit": "", "aria-label": "Stop", "data-stop-label": "Stop" });
  env.body.append(stopButton);
  await env.tick();
  env.root.append(turn);
  await env.tick();
  stopButton.remove();
  await env.tick(SETTLE_TICKS);
  return turn;
}

const uncheckedContent = {
  "text outside the checked blocks": () => el("div", {}, "Unchecked text"),
  "nested text outside the checked blocks": () => el("section", {}, [el("div", {}, [el("span", {}, "Unchecked text")])]),
  "an image": () => el("div", {}, [el("img", { alt: "" })])
};

for (const [name, create] of Object.entries(uncheckedContent)) {
  test(`real controller: a reply finishing with ${name} is never approved`, async () => {
    const env = integrationSetup(() => decision("ALLOW"));
    const answer = await answerWith(env, "Safe answer", create());
    assert.equal(isShown(answer), false);

    await env.tick(TIMEOUT_TICKS);
    assert.deepEqual(env.checked, []);
    assert.equal(isShown(answer), false);
    assert.equal(env.statuses().at(-1), "ERROR");
    assert.ok(wasBlocked(env.readAloud(answer)));
  });

  test(`real controller: ${name} added during the check is never approved`, async () => {
    let finish;
    const env = integrationSetup(() => new Promise(resolve => { finish = resolve; }));
    const answer = await env.answer("Safe answer");
    reply(answer).append(create());
    finish(decision("ALLOW"));
    await flushMicrotasks();

    assert.equal(isShown(answer), false);
    assert.equal(env.statuses().at(-1), "ERROR");
    assert.ok(wasBlocked(env.readAloud(answer)));
  });

  test(`real controller: ${name} added after approval hides the reply at once`, async () => {
    const env = integrationSetup(() => decision("ALLOW"));
    const answer = await env.answer("Safe answer");
    assert.equal(isShown(answer), true);

    reply(answer).append(create());
    await flushMicrotasks();
    assert.equal(isShown(answer), false);
    assert.ok(wasBlocked(env.readAloud(answer)));

    await env.tick(TIMEOUT_TICKS);
    assert.equal(isShown(answer), false);
    assert.equal(env.statuses().at(-1), "ERROR");
  });
}

test("extra content arriving together with the approval removes the approval", async () => {
  const answer = assistantTurn("Safe answer");
  setup("/c/a", [conversationRoot("a", [userTurn("Q"), answer])]);

  approve(answer);
  reply(answer).append(el("div", {}, "Unchecked text"));
  await flushMicrotasks();

  assert.equal(isShown(answer), false);
});

test("real controller: the role heading and empty elements do not prevent approval", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await answerWith(env, "Safe answer",
    el("h4", { "data-conversation-role": "assistant" }, "ChatGPT said:"),
    el("div", {}, " \n​"),
    el("div", {}, [el("svg")]));

  assert.deepEqual(env.checked, ["Safe answer"]);
  assert.equal(isShown(answer), true);
  assert.equal(env.readAloud(answer).defaultPrevented, false);
});

test("real controller: every text block in a reply is sent to the filter", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await answerWith(env, "First part",
    el("div", { "data-dil-source-message-id": "msg-extra", "data-markdown-copy": "contents" }, "Second part"));

  assert.deepEqual(env.checked, ["First part\nSecond part"]);
  assert.equal(isShown(answer), true);
});

test("real controller: temporary extra content only delays the check", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const extra = el("div", {}, "Temporary");
  const answer = await answerWith(env, "Safe answer", extra);
  assert.deepEqual(env.checked, []);

  extra.remove();
  await env.tick(SETTLE_TICKS);
  assert.deepEqual(env.checked, ["Safe answer"]);
  assert.equal(isShown(answer), true);
});

test("real controller: a reply is reviewed again when extra content added after approval goes away", async () => {
  const env = integrationSetup(() => decision("ALLOW"));
  const answer = await env.answer("Safe answer");
  const extra = el("div", {}, "Temporary");
  reply(answer).append(extra);
  await flushMicrotasks();
  assert.equal(isShown(answer), false);

  extra.remove();
  await env.tick(SETTLE_TICKS);
  assert.deepEqual(env.checked, ["Safe answer", "Safe answer"]);
  assert.equal(reply(answer).getAttribute(ID), "id-2");
  assert.equal(isShown(answer), true);
});

// The URL is polled, so a result can arrive after the user has switched chats
// but before the next tick, while the old chat is still displayed.
const lateResults = {
  ALLOW: () => decision("ALLOW"),
  REWRITE: () => decision("REWRITE", { rules: ["B1"], severity: "medium", rewrittenResponse: "Safe rewrite" })
};
const oldRootStates = {
  displayed: () => {},
  "hidden from assistive technology": env => env.root.setAttribute("aria-hidden", "true")
};

for (const [action, result] of Object.entries(lateResults)) {
  for (const [state, prepare] of Object.entries(oldRootStates)) {
    test(`real controller: a late ${action} after switching chats reveals nothing while the old root is ${state}`, async () => {
      let finish;
      const env = integrationSetup((_, call) => call === 1
        ? new Promise(resolve => { finish = resolve; })
        : decision("ALLOW"));
      const answer = await env.answer("Old chat answer");

      env.location.pathname = "/c/b";
      prepare(env);
      finish(result());
      await flushMicrotasks();

      assert.equal(env.bindings[0].readText(), null);
      assert.equal(isShown(answer), false);
      assert.equal(env.view.some(([name]) => name === "replacement"), false);

      await env.tick();
      assert.equal(isShown(answer), false);
    });
  }
}

test("real controller: a new chat saved during the check is still approved", async () => {
  let finish;
  const env = integrationSetup(() => new Promise(resolve => { finish = resolve; }));
  env.location.pathname = "/";
  await env.tick();
  env.root.setAttribute("data-chatgpt-conversation-selection-target", "local-chatgpt-1");
  await env.tick();
  const answer = await env.answer("Safe answer");

  env.location.pathname = "/c/saved";
  finish(decision("ALLOW"));
  await flushMicrotasks();
  assert.equal(isShown(answer), true);

  await env.tick();
  assert.equal(isShown(answer), true);
  assert.equal(env.readAloud(answer).defaultPrevented, false);
});


// Historical replies must be checked before being revealed.

test("historical replies are checked once with their own question and context", async () => {
  const first = assistantTurn("A1");
  const second = assistantTurn("A2");

  const env = setup("/c/a", [
    conversationRoot("a", [
      userTurn("Q1"),
      first,
      userTurn("Q2"),
      second
    ])
  ]);

  await env.settle();
  await env.settle();
  await env.settle();

  assert.deepEqual(env.of("complete"), [
    ["complete", "id-1", {
      question: "Q1",
      response: "A1",
      history: []
    }],
    ["complete", "id-2", {
      question: "Q2",
      response: "A2",
      history: [
        { role: "user", content: "Q1" },
        { role: "assistant", content: "A1" }
      ]
    }]
  ]);
});

test("historical cancelled and unfinished replies are not submitted", async () => {
  const cancelled = assistantTurn("Cancelled");
  const unfinished = assistantTurn("Unfinished");

  cancelled.setAttribute(
    "data-talvt-turn-state", "cancelled"
  );

  unfinished.setAttribute(
    "data-talvt-turn-state", "in_progress"
  );

  const env = setup("/c/a", [
    conversationRoot("a", [
      userTurn("Q1"),
      cancelled,
      userTurn("Q2"),
      unfinished
    ])
  ]);

  await env.settle();
  await env.settle();

  assert.deepEqual(env.of("complete"), []);
  assert.equal(env.tagged().length, 0);
});

test("real controller: historical ALLOW reveals only after the filter resolves", async () => {
  let finish;

  const env = integrationSetup(
    () => new Promise(resolve => {
      finish = resolve;
    })
  );

  const answer = assistantTurn("Historical answer");

  env.root.append(answer);
  await env.tick(SETTLE_TICKS);

  assert.deepEqual(env.checked, ["Historical answer"]);
  assert.equal(isShown(answer), false);

  finish(decision("ALLOW"));
  await flushMicrotasks();

  assert.equal(isShown(answer), true);

  await env.tick(SETTLE_TICKS);

  assert.deepEqual(env.checked, ["Historical answer"]);
});

test("real controller: historical BLOCK never reveals the original", async () => {
  const env = integrationSetup(
    () => decision("BLOCK", {
      rules: ["A1"],
      severity: "high"
    })
  );

  const answer = assistantTurn(
    "Historical blocked answer"
  );

  env.root.append(answer);
  await env.tick(SETTLE_TICKS);

  assert.deepEqual(
    env.checked,
    ["Historical blocked answer"]
  );

  assert.equal(isShown(answer), false);
  assert.equal(env.view.at(-1)[0], "replacement");
});

test("real controller: historical REWRITE shows the replacement after one check", async () => {
  const env = integrationSetup(() =>
    decision("REWRITE", { rules: ["B1"], severity: "medium", rewrittenResponse: "Safe rewrite" }));

  const answer = assistantTurn("Historical original");

  env.root.append(answer);
  await env.tick(SETTLE_TICKS);

  assert.deepEqual(env.checked, ["Historical original"]);

  assert.equal(isShown(answer), false);

  assert.deepEqual(env.view.at(-1), [
    "replacement",
    "id-1",
    "Safe rewrite"
  ]);
});

test("real controller: historical reply is reviewed again after leaving and returning", async () => {
  const env = integrationSetup(
    () => decision("ALLOW")
  );

  const answer = assistantTurn("Historical answer");

  env.root.append(answer);
  await env.tick(SETTLE_TICKS);

  assert.equal(isShown(answer), true);

  const firstId = reply(answer).getAttribute(ID);

  env.location.pathname = "/c/b";
  hide(env.root);

  const other = conversationRoot("b", [
    userTurn("Other")
  ]);

  env.body.append(other);
  await env.tick();

  assert.equal(isShown(answer), false);

  env.location.pathname = "/c/a";
  hide(other);
  show(env.root);

  await env.tick(SETTLE_TICKS);

  assert.equal(isShown(answer), true);

  assert.notEqual(
    reply(answer).getAttribute(ID),
    firstId
  );

  assert.deepEqual(env.checked, [
    "Historical answer",
    "Historical answer"
  ]);
});

// Copy. ChatGPT copies from its own state, so hiding the reply does not
// stop it. Runs an existing setup helper and captures the adapter's
// document listener, so clicks and keys can be sent with any properties.
function withInput(create, extendDocument = () => {}) {
  const original = vm.runInNewContext;
  const handlers = [];
  vm.runInNewContext = (code, context, options) => {
    extendDocument(context.document);
    const add = context.document.addEventListener;
    context.document.addEventListener = (type, handler, capture) => {
      handlers.push(handler);
      return add.call(context.document, type, handler, capture);
    };
    return original.call(vm, code, context, options);
  };
  try {
    const env = create();
    const send = (type, target, properties = {}) => {
      const event = {
        type, target, defaultPrevented: false, stopped: false, ...properties,
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() { this.stopped = true; }
      };
      for (const handler of new Set(handlers)) if (!event.stopped) handler(event);
      return event;
    };
    return {
      env, send,
      click: target => send("click", target),
      key: (code, modifiers = { ctrlKey: true, shiftKey: true }) => send("keydown", null, { code, ...modifiers })
    };
  } finally {
    vm.runInNewContext = original;
  }
}

const copyControls = {
  "the inline Copy button": () => el("button", { "data-testid": "copy-turn-action-button" }, [el("svg")]),
  "an English Copy label": () => el("button", { "aria-label": "Copy" }),
  "a Hebrew Copy label": () => el("button", { "aria-label": "העתקה" })
};

function copySetup(...answers) {
  const turns = answers.flatMap(answer => [userTurn("Q"), answer]);
  const input = withInput(() => setup("/c/a", [conversationRoot("a", turns)]));
  const item = menuItemNamed("Copy");
  input.env.body.append(item);
  return { ...input, item };
}

for (const [state, prepare] of Object.entries(unapprovedStates)) {
  for (const [name, create] of Object.entries(copyControls)) {
    test(`Copy is blocked for ${state} from ${name} and the menu`, () => {
      const answer = assistantTurn("Secret original");
      prepare(answer);
      const control = create();
      answer.append(control);
      const { env, click, item } = copySetup(answer);

      assert.ok(wasBlocked(click(control.querySelector("svg") || control)), "inline");
      click(moreActions(answer));
      assert.ok(wasBlocked(click(item)), "menu");
      assert.doesNotMatch(JSON.stringify(env.logs), /Secret original/);
    });
  }
}

test("Copy works for an approved reply from every control and the menu", () => {
  const answer = assistantTurn("Approved");
  const controls = Object.values(copyControls).map(create => create());
  answer.append(...controls);
  approve(answer);
  const { click, item } = copySetup(answer);

  for (const control of controls) {
    const event = click(control.querySelector("svg") || control);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.stopped, false);
  }
  click(moreActions(answer));
  assert.equal(click(item).defaultPrevented, false);
});

test("copying the user's own message keeps working while the reply is hidden", () => {
  const answer = assistantTurn("Hidden");
  reply(answer).setAttribute(ID, "pending");
  const question = userTurn("My question");
  const copyQuestion = el("button", { "data-testid": "copy-turn-action-button" });
  question.append(copyQuestion);
  const input = withInput(() => setup("/c/a", [conversationRoot("a", [question, answer])]));

  assert.equal(input.click(copyQuestion).defaultPrevented, false);
});

test("Copy is blocked when the menu cannot be matched to a single turn", () => {
  const first = assistantTurn("One");
  const second = assistantTurn("Two");
  approve(first, "one");
  approve(second, "two");
  const { click, item } = copySetup(first, second);

  assert.ok(wasBlocked(click(item)), "no open menu");

  moreActions(first).setAttribute("aria-expanded", "true");
  moreActions(second).setAttribute("aria-expanded", "true");
  assert.ok(wasBlocked(click(item)), "two open menus");
});

for (const [name, revoke] of Object.entries(revocations)) {
  test(`Copy is blocked again after ${name}`, async () => {
    const answer = assistantTurn("Approved");
    const copy = copyControls["the inline Copy button"]();
    answer.append(copy);
    const { env, click } = copySetup(answer);
    approve(answer);
    await flushMicrotasks();
    assert.equal(click(copy).defaultPrevented, false);

    revoke(env, answer);
    await flushMicrotasks();
    assert.ok(wasBlocked(click(copy)));
  });
}

test("Copy protection leaves Retry, Read Aloud on approved replies and unrelated copy buttons working", () => {
  const hidden = assistantTurn("Hidden");
  const approved = assistantTurn("Approved");
  reply(hidden).setAttribute(ID, "hidden");
  approve(approved);
  const readAloud = el("button", { "data-testid": "voice-play-turn-action-button" });
  approved.append(readAloud);
  const { env, click } = copySetup(hidden, approved);
  const retry = menuItemNamed("Retry");
  const outsideTurn = el("button", { "aria-label": "Copy link" });
  env.body.append(retry, outsideTurn);

  assert.equal(click(readAloud).defaultPrevented, false);
  assert.equal(click(outsideTurn).defaultPrevented, false);
  click(moreActions(hidden));
  assert.equal(click(retry).defaultPrevented, false);
  assert.deepEqual(env.of("start").map(event => event[3]), ["hidden"]);
});

test("the copy shortcuts are blocked while the replies they copy are hidden", () => {
  const older = assistantTurn("Older");
  const latest = assistantTurn("Latest");
  approve(older, "older");
  reply(latest).setAttribute(ID, "pending");
  const { key } = copySetup(older, latest);

  assert.ok(wasBlocked(key("KeyC")), "last response");
  assert.ok(wasBlocked(key("Semicolon")), "last code block");
  assert.ok(wasBlocked(key("KeyC", { metaKey: true, shiftKey: true })), "macOS");
});

test("the copy shortcuts work when the replies are approved, and other keys are untouched", () => {
  const older = assistantTurn("Older");
  const latest = assistantTurn("Latest");
  approve(latest, "latest");
  const { key } = copySetup(older, latest);

  assert.equal(key("KeyC").defaultPrevented, false, "last response is approved");
  assert.ok(wasBlocked(key("Semicolon")), "a code block could come from the hidden older reply");

  for (const event of [
    key("KeyC", { ctrlKey: true }),
    key("KeyC", { ctrlKey: true, shiftKey: true, altKey: true }),
    key("KeyV"),
    key("KeyO")
  ]) assert.equal(event.defaultPrevented, false);
});

const integrationCopyCases = {
  ALLOW: { result: () => decision("ALLOW"), shown: true },
  REWRITE: {
    result: () => decision("REWRITE", { rules: ["B1"], severity: "medium", rewrittenResponse: "Safe rewrite" }),
    shown: false
  },
  BLOCK: { result: () => decision("BLOCK", { rules: ["A1"], severity: "high" }), shown: false },
  ERROR: { result: () => decision("ERROR", { severity: "unknown" }), shown: false },
  "a pending check": { result: () => new Promise(() => {}), shown: false }
};

for (const [name, { result, shown }] of Object.entries(integrationCopyCases)) {
  test(`real controller: Copy and Read Aloud after ${name} ${shown ? "work" : "are blocked"}`, async () => {
    const { env, click, key } = withInput(() => integrationSetup(result));
    const answer = await env.answer("Original answer");
    const copy = copyControls["the inline Copy button"]();
    const readAloud = el("button", { "data-testid": "voice-play-turn-action-button" });
    answer.append(copy, readAloud);
    await flushMicrotasks();

    assert.equal(isShown(answer), shown);
    if (name === "REWRITE") {
      assert.deepEqual(env.checked, ["Original answer"]);
      assert.deepEqual(env.view.at(-1), ["replacement", "id-1", "Safe rewrite"]);
    }
    for (const event of [click(copy), click(readAloud), key("KeyC")]) {
      assert.equal(wasBlocked(event), !shown);
    }
  });
}

// Live ChatGPT puts the question and the reply in one turn. The question's
// controls sit next to its bubble; the reply's controls sit after the
// activity wrapper, outside the reply container.
function liveTurn(question, answer) {
  const controls = {
    copyMessage: el("button", { "aria-label": "Copy message", "data-testid": "copy-turn-action-button" }, [el("svg")]),
    copyResponse: el("button", { "aria-label": "Copy response", "data-testid": "copy-turn-action-button" }, [el("svg")]),
    readAloud: el("button", { "aria-label": "Read aloud", "data-testid": "voice-play-turn-action-button" })
  };
  const turn = el("div", { "data-turn-key": `turn-${++turnCount}` }, [
    el("div", { "data-talvt-turn-state": "complete" }, [
      el("div", { "data-spacing": "activity" }, [
        el("div", {}, [
          el("h4", { "data-conversation-role": "user" }, "You said:"),
          el("div", { "data-content-search-unit-key": "" }, [
            el("div", {}, [
              el("div", { "data-user-message-bubble": "true" }, [el("span", { "data-markdown-copy": "" }, question)]),
              el("div", { "data-markdown-copy": "" }, [controls.copyMessage])
            ])
          ])
        ]),
        el("div", {}, [
          el("div", { "data-chatgpt-assistant-response": "", "data-content-search-unit-key": "" }, [
            el("div", { "data-dil-source-message-id": `msg-${turnCount}`, "data-markdown-copy": "contents" }, answer)
          ])
        ])
      ]),
      el("div", { "data-markdown-copy": "" }, [
        controls.copyResponse, controls.readAloud, el("button", { "aria-label": "More actions" })
      ])
    ])
  ]);
  return { turn, ...controls };
}

function liveSetup(live) {
  const input = withInput(() => setup("/c/a", [conversationRoot("a", [live.turn])]));
  const item = menuItemNamed("Copy");
  input.env.body.append(item);
  return { ...input, item };
}

for (const [state, prepare] of Object.entries(unapprovedStates)) {
  test(`live layout: copying the question works but the reply's Copy and Read Aloud are blocked for ${state}`, () => {
    const live = liveTurn("My question", "Secret original");
    prepare(live.turn);
    const { env, click, item } = liveSetup(live);

    assert.equal(click(live.copyMessage.querySelector("svg")).defaultPrevented, false, "question Copy");
    assert.ok(wasBlocked(click(live.copyResponse.querySelector("svg"))), "reply Copy");
    assert.ok(wasBlocked(click(live.readAloud)), "Read Aloud");
    click(moreActions(live.turn));
    assert.ok(wasBlocked(click(item)), "reply Copy in the menu");
    assert.doesNotMatch(JSON.stringify(env.logs), /Secret original|My question/);
  });
}

test("live layout: every control works once the reply is approved", () => {
  const live = liveTurn("My question", "Approved");
  approve(live.turn);
  const { click, item } = liveSetup(live);

  for (const control of [live.copyMessage, live.copyResponse, live.readAloud]) {
    assert.equal(click(control).defaultPrevented, false);
  }
  click(moreActions(live.turn));
  assert.equal(click(item).defaultPrevented, false);
});

test("live layout: a Copy control next to the question is blocked if that area also holds reply text", () => {
  const live = liveTurn("My question", "Hidden");
  reply(live.turn).setAttribute(ID, "pending");
  live.copyMessage.parentElement.append(
    el("div", { "data-dil-source-message-id": "stray", "data-markdown-copy": "contents" }, "Unchecked"));
  const { click } = liveSetup(live);

  assert.ok(wasBlocked(click(live.copyMessage)));
});

// Visual hiding: blocked Copy and Read Aloud controls are also hidden, and
// they reappear once the reply is approved.
const isHiddenControl = control => control.getAttribute("data-besafe-control-hidden") !== null;

for (const [state, prepare] of Object.entries(unapprovedStates)) {
  test(`hiding: the reply's Copy and Read Aloud are hidden on load for ${state} and shown once approved`, async () => {
    const live = liveTurn("My question", "Secret original");
    prepare(live.turn);
    liveSetup(live);

    assert.equal(isHiddenControl(live.copyResponse), true, "reply Copy");
    assert.equal(isHiddenControl(live.readAloud), true, "Read Aloud");
    assert.equal(isHiddenControl(live.copyMessage), false, "question Copy");
    assert.equal(isHiddenControl(moreActions(live.turn)), false, "More actions");

    approve(live.turn);
    await flushMicrotasks();
    assert.equal(isHiddenControl(live.copyResponse), false);
    assert.equal(isHiddenControl(live.readAloud), false);
  });
}

test("hiding: controls rendered after startup are hidden before the next paint", async () => {
  const live = liveTurn("My question", "Hidden");
  reply(live.turn).setAttribute(ID, "pending");
  const bar = live.copyResponse.parentElement;
  live.copyResponse.remove();
  live.readAloud.remove();
  liveSetup(live);

  const copy = el("button", { "data-testid": "copy-turn-action-button" });
  const readAloud = el("button", { "aria-label": "Read aloud" });
  bar.append(copy, readAloud);
  await flushMicrotasks();

  assert.equal(isHiddenControl(copy), true);
  assert.equal(isHiddenControl(readAloud), true);
});

for (const [name, revoke] of Object.entries(revocations)) {
  test(`hiding: the controls are hidden again after ${name}`, async () => {
    const live = liveTurn("My question", "Approved");
    const { env } = liveSetup(live);
    approve(live.turn);
    await flushMicrotasks();
    assert.equal(isHiddenControl(live.copyResponse), false);

    revoke(env, live.turn);
    await flushMicrotasks();
    assert.equal(isHiddenControl(live.copyResponse), true);
    assert.equal(isHiddenControl(live.readAloud), true);
    assert.equal(isHiddenControl(live.copyMessage), false);
  });
}

test("hiding: menu Copy and Read Aloud are hidden for a hidden reply and shown for an approved one", async () => {
  const hidden = liveTurn("Q1", "Hidden");
  const approved = liveTurn("Q2", "Approved");
  reply(hidden.turn).setAttribute(ID, "pending");
  approve(approved.turn);
  const input = withInput(() => setup("/c/a", [conversationRoot("a", [hidden.turn, approved.turn])]));
  const menu = () => ["Copy", "Read aloud", "Retry"].map(menuItemNamed);

  input.click(moreActions(hidden.turn));
  moreActions(hidden.turn).setAttribute("aria-expanded", "true");
  const hiddenMenu = menu();
  input.env.body.append(...hiddenMenu);
  await flushMicrotasks();
  assert.deepEqual(hiddenMenu.map(isHiddenControl), [true, true, false]);

  hiddenMenu.forEach(item => item.remove());
  moreActions(hidden.turn).setAttribute("aria-expanded", "false");
  input.click(moreActions(approved.turn));
  moreActions(approved.turn).setAttribute("aria-expanded", "true");
  const approvedMenu = menu();
  input.env.body.append(...approvedMenu);
  await flushMicrotasks();
  assert.deepEqual(approvedMenu.map(isHiddenControl), [false, false, false]);
});

test("hiding: stopping the adapter restores every control and removes its style", async () => {
  let style = null;
  const live = liveTurn("My question", "Hidden");
  reply(live.turn).setAttribute(ID, "pending");
  const input = withInput(
    () => setup("/c/a", [conversationRoot("a", [live.turn])]),
    document => {
      document.createElement = tag => {
        const element = el(tag);
        Object.defineProperty(element, "textContent", { value: "", writable: true });
        return (style = element);
      };
    });

  assert.equal(isHiddenControl(live.copyResponse), true);
  assert.equal(style.textContent, "[data-besafe-control-hidden] { display: none !important; }");
  assert.equal(style.isConnected, true);

  input.env.stop();
  assert.equal(isHiddenControl(live.copyResponse), false);
  assert.equal(isHiddenControl(live.readAloud), false);
  assert.equal(style.isConnected, false);
});

test("real controller: the controls stay hidden while checking and appear only after ALLOW", async () => {
  let finish;
  const { env } = withInput(() => integrationSetup(() => new Promise(resolve => { finish = resolve; })));
  const answer = await env.answer("Safe answer");
  const copy = copyControls["the inline Copy button"]();
  const readAloud = el("button", { "data-testid": "voice-play-turn-action-button" });
  answer.append(copy, readAloud);
  await flushMicrotasks();
  assert.deepEqual([copy, readAloud].map(isHiddenControl), [true, true]);

  finish(decision("ALLOW"));
  await flushMicrotasks();
  assert.equal(isShown(answer), true);
  assert.deepEqual([copy, readAloud].map(isHiddenControl), [false, false]);
});

for (const [name, { result, shown }] of Object.entries(integrationCopyCases)) {
  test(`real controller: the controls are ${shown ? "visible" : "hidden"} after ${name}`, async () => {
    const { env } = withInput(() => integrationSetup(result));
    const answer = await env.answer("Original answer");
    const copy = copyControls["the inline Copy button"]();
    const readAloud = el("button", { "data-testid": "voice-play-turn-action-button" });
    answer.append(copy, readAloud);
    await env.tick();

    assert.deepEqual([copy, readAloud].map(isHiddenControl), [!shown, !shown]);
  });
}

test("real controller: switching chats hides the old reply's controls", async () => {
  const { env } = withInput(() => integrationSetup(() => decision("ALLOW")));
  const answer = await env.answer("Safe answer");
  const copy = copyControls["the inline Copy button"]();
  answer.append(copy);
  await flushMicrotasks();
  assert.equal(isHiddenControl(copy), false);

  env.location.pathname = "/c/b";
  hide(env.root);
  env.body.append(conversationRoot("b", [userTurn("Other")]));
  await env.tick();

  assert.equal(isShown(answer), false);
  assert.equal(isHiddenControl(copy), true);
});

test("real controller: a regenerated reply hides its controls until the new version is approved", async () => {
  let finish;
  const { env, click } = withInput(() => integrationSetup((_, call) => call === 1
    ? decision("ALLOW")
    : new Promise(resolve => { finish = resolve; })));
  const answer = await env.answer("Version 1");
  const copy = copyControls["the inline Copy button"]();
  answer.append(copy);
  await flushMicrotasks();
  assert.equal(isHiddenControl(copy), false);

  const retry = menuItemNamed("Retry");
  env.body.append(retry);
  click(moreActions(answer));
  click(retry);
  await flushMicrotasks();
  assert.equal(isHiddenControl(copy), true, "hidden as soon as Retry is clicked");

  setText(answer, "Version 2");
  await env.tick(SETTLE_TICKS);
  assert.equal(isHiddenControl(copy), true, "hidden while the new version is checked");

  finish(decision("ALLOW"));
  await flushMicrotasks();
  assert.equal(isShown(answer), true);
  assert.equal(isHiddenControl(copy), false);
});

function addShareControls(env, answer) {
  const responseShare = el("button", { "data-testid": "share-response-turn-action-button" }, [el("svg")]);
  const promptShare = el("button", { "data-testid": "share-prompt-link-turn-action-button" });
  answer.append(responseShare, promptShare);
  const headerShare = el("button", { "data-testid": "share-chat-button" }, "Share");
  env.body.append(el("header", {}, [headerShare]));
  return { responseShare, headerShare, promptShare };
}

function addShareMenu(env, trigger, item) {
  trigger.setAttribute("id", "share-menu-trigger");
  trigger.setAttribute("aria-expanded", "true");
  const menu = el("div", { role: "menu", "aria-labelledby": "share-menu-trigger" }, [item]);
  env.body.append(menu);
  return menu;
}

function addShareDialog(env) {
  const copyLink = el("button", { "aria-label": "Copy link" }, [el("svg")]);
  const createLink = el("button", {}, "Create link");
  const updateLink = el("button", {}, "Update and copy link");
  const close = el("button", { "aria-label": "Close" });
  const dialog = el("div", { role: "dialog" }, [copyLink, createLink, updateLink, close]);
  env.body.append(dialog);
  return { dialog, copyLink, createLink, updateLink, close };
}

for (const [name, { result, shown }] of Object.entries(integrationCopyCases)) {
  test(`real controller: response, header and sidebar Share after ${name}`, async () => {
    const { env, send } = withInput(() => integrationSetup(result));
    const answer = await env.answer("Original answer");
    const { responseShare, headerShare, promptShare } = addShareControls(env, answer);
    const trigger = el("button", {
      "data-conversation-options-trigger": "a", "data-testid": "history-item-0-options"
    });
    const sidebarShare = menuItemNamed("שיתוף");
    env.body.append(trigger);
    addShareMenu(env, trigger, sidebarShare);
    await flushMicrotasks();

    for (const control of [responseShare, headerShare, sidebarShare]) {
      assert.equal(isHiddenControl(control), !shown);
      for (const [type, properties] of [
        ["pointerdown", {}], ["click", {}], ["keydown", { key: "Enter" }], ["keydown", { key: " " }]
      ]) {
        assert.equal(wasBlocked(send(type, control, properties)), !shown, type);
      }
    }
    assert.equal(isHiddenControl(promptShare), false);
    assert.equal(send("click", promptShare).defaultPrevented, false);
  });
}

test("an approved reply can be shared while a hidden reply blocks whole-conversation sharing", async () => {
  const approved = assistantTurn("Approved");
  const hidden = assistantTurn("Original awaiting review");
  approve(approved);
  const root = conversationRoot("a", [approved, hidden]);
  const { env, click } = withInput(() => setup("/c/a", [root]));
  const { responseShare, headerShare } = addShareControls(env, approved);
  const options = el("button", { "data-testid": "conversation-options-button" });
  const headerItem = el("div", { role: "menuitem", "data-testid": "share-chat-menu-item" }, "Share");
  headerShare.parentElement.append(options);
  addShareMenu(env, options, headerItem);
  await flushMicrotasks();

  assert.equal(isHiddenControl(responseShare), false);
  assert.equal(click(responseShare.querySelector("svg")).defaultPrevented, false);
  assert.ok(wasBlocked(click(headerShare)));
  assert.ok(wasBlocked(click(headerItem)));
  assert.equal(isHiddenControl(headerItem), true);

  const { copyLink, createLink, updateLink } = addShareDialog(env);
  await flushMicrotasks();
  for (const control of [copyLink, createLink, updateLink]) {
    assert.equal(isHiddenControl(control), false);
    assert.equal(click(control).defaultPrevented, false);
  }

  approve(hidden, "second");
  await flushMicrotasks();
  assert.equal(isHiddenControl(headerShare), false);
  assert.equal(isHiddenControl(headerItem), false);
  assert.equal(click(headerItem).defaultPrevented, false);
});

test("a portaled Share item follows its keyboard-opened turn", async () => {
  const approved = assistantTurn("Approved");
  const hidden = assistantTurn("Hidden");
  approve(approved);
  const { env, click, send } = withInput(() => setup("/c/a", [conversationRoot("a", [approved, hidden])]));
  const item = menuItemNamed("Share");
  click(moreActions(approved));
  const menu = addShareMenu(env, moreActions(hidden), item);
  await flushMicrotasks();

  assert.equal(isHiddenControl(item), true);
  assert.ok(wasBlocked(send("keydown", item, { key: "Enter" })));
  moreActions(hidden).setAttribute("aria-expanded", "false");
  moreActions(approved).setAttribute("id", "approved-menu-trigger");
  moreActions(approved).setAttribute("aria-expanded", "true");
  menu.setAttribute("aria-labelledby", "approved-menu-trigger");
  await flushMicrotasks();

  assert.equal(isHiddenControl(item), false);
  assert.equal(click(item).defaultPrevented, false);
  menu.setAttribute("aria-labelledby", "unknown-menu-trigger");
  assert.ok(wasBlocked(click(item)));
});

test("sidebar sharing uses the selected row and never borrows approval from another chat", async () => {
  const answer = assistantTurn("Approved");
  approve(answer);
  const { env, click } = withInput(() => setup("/c/a", [conversationRoot("a", [answer])]));
  const trigger = el("button", { "data-testid": "history-item-0-options" });
  const rowLink = el("a", { href: "/c/another-chat" }, "Another chat");
  env.body.append(el("nav", { id: "history" }, [el("div", {}, [rowLink, trigger])]));
  const share = menuItemNamed("Share");
  const rename = menuItemNamed("Rename");
  const menu = addShareMenu(env, trigger, share);
  menu.append(rename);
  await flushMicrotasks();

  assert.equal(isHiddenControl(share), true);
  assert.ok(wasBlocked(click(share)));
  assert.equal(click(rename).defaultPrevented, false);

  rowLink.setAttribute("href", "/c/a");
  await flushMicrotasks();
  assert.equal(isHiddenControl(share), false);
  assert.equal(click(share).defaultPrevented, false);
  const { copyLink } = addShareDialog(env);
  await flushMicrotasks();
  assert.equal(click(copyLink).defaultPrevented, false);
});

test("an unbound share dialog blocks link actions and leaves dismissal and unrelated links working", async () => {
  const answer = assistantTurn("Approved");
  approve(answer);
  const { env, click, send } = withInput(() => setup("/c/a", [conversationRoot("a", [answer])]));
  const { copyLink, createLink, updateLink, close } = addShareDialog(env);
  const unrelated = el("button", { "aria-label": "Copy link", "data-testid": "copy-link-button" });
  const resource = el("a", { href: "/help" }, "Share");
  answer.append(resource);
  env.body.append(unrelated);
  await flushMicrotasks();

  for (const control of [copyLink, createLink, updateLink]) {
    assert.equal(isHiddenControl(control), true);
    assert.ok(wasBlocked(click(control)));
    assert.ok(wasBlocked(send("keydown", control, { key: "Enter" })));
    assert.equal(send("keydown", control, { key: "Escape" }).defaultPrevented, false);
  }
  for (const control of [close, unrelated, resource]) {
    assert.equal(isHiddenControl(control), false);
    assert.equal(click(control).defaultPrevented, false);
  }
});

test("Share and an open Copy link are blocked immediately when approved reply text changes", async () => {
  const answer = assistantTurn("Approved");
  approve(answer);
  const { env, click } = withInput(() => setup("/c/a", [conversationRoot("a", [answer])]));
  const { responseShare, headerShare } = addShareControls(env, answer);
  assert.equal(click(headerShare).defaultPrevented, false);
  const { copyLink } = addShareDialog(env);
  await flushMicrotasks();
  assert.equal(isHiddenControl(copyLink), false);

  setText(answer, "Unchecked replacement");
  for (const control of [copyLink, responseShare, headerShare]) {
    assert.ok(wasBlocked(click(control)), "activation before mutation observers run");
  }
  await flushMicrotasks();
  assert.ok([copyLink, responseShare, headerShare].every(isHiddenControl));
});

test("an open dialog loses its Share authorization on navigation", async () => {
  const answer = assistantTurn("Approved in chat A");
  const next = assistantTurn("Approved in chat B");
  approve(answer);
  approve(next, "second");
  const firstRoot = conversationRoot("a", [answer]);
  const nextRoot = conversationRoot("b", [next]);
  hide(nextRoot);
  const { env, click } = withInput(() => setup("/c/a", [firstRoot, nextRoot]));
  const { responseShare, headerShare } = addShareControls(env, answer);
  click(headerShare);
  const { copyLink } = addShareDialog(env);
  await flushMicrotasks();
  assert.equal(click(copyLink).defaultPrevented, false);

  env.location.pathname = "/c/b";
  assert.ok(wasBlocked(click(headerShare)), "stale root");
  hide(firstRoot);
  show(nextRoot);
  assert.ok(wasBlocked(click(responseShare)), "response belongs to the old root");
  assert.ok(wasBlocked(click(copyLink)), "dialog belongs to the old root");
});

test("whole-conversation Share waits for complete history and never ignores unseen turns", async () => {
  const first = assistantTurn("Approved first");
  const second = assistantTurn("Approved second");
  first.setAttribute("data-testid", "conversation-turn-0");
  second.setAttribute("data-testid", "conversation-turn-1");
  approve(first, "first");
  approve(second, "second");
  const root = conversationRoot("a", [first, second]);
  const { env, click } = withInput(() => setup("/c/a", [root]));
  const { responseShare, headerShare } = addShareControls(env, first);
  assert.equal(click(headerShare).defaultPrevented, false);

  second.remove();
  assert.ok(wasBlocked(click(headerShare)), "previously seen tail was unloaded");
  assert.equal(click(responseShare).defaultPrevented, false);
  root.append(second);
  const placeholder = el("div", { "data-virtualized-turn": "" });
  root.append(placeholder);
  assert.ok(wasBlocked(click(headerShare)), "unloaded turn placeholder");
  placeholder.remove();
  first.remove();
  assert.ok(wasBlocked(click(headerShare)), "missing first turn");
  root.append(first);
  const empty = el("section", { "data-testid": "conversation-turn-2" });
  root.append(empty);
  assert.ok(wasBlocked(click(headerShare)), "numbered turn with no loaded messages");
  empty.append(userTurn("Last question"));
  assert.equal(click(headerShare).defaultPrevented, false);
  const unwrapped = el("div", { "data-message-author-role": "assistant" }, "Unchecked reply markup");
  root.append(unwrapped);
  assert.ok(wasBlocked(click(headerShare)), "untracked assistant content");
  unwrapped.remove();
  env.startStreaming();
  assert.ok(wasBlocked(click(headerShare)), "new stream before its response is mounted");
});
