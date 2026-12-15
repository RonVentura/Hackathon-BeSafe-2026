"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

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

  assert.deepEqual(env.of("start"), [["start", token, "id-1", undefined]]);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.equal(reply(oldAnswer).getAttribute(ID), null);
  assert.equal(env.of("complete")[0][2].question, "Next");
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
  assert.deepEqual(env.of("complete"), []);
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

  assert.deepEqual(env.of("start")[1], ["start", token, "id-2", undefined]);
  assert.equal(reply(answerB).getAttribute(ID), "id-2");
  assert.deepEqual(env.of("complete").map(event => event[1]), ["id-2"]);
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

  assert.deepEqual(env.of("start"), [["start", token, "id-1", undefined]]);
  assert.equal(reply(answer).getAttribute(ID), "id-1");
  assert.equal(env.of("complete").length, 1);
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

test("thinking elements are the response-starting status and the activity after the reply, never messages", () => {
  const { turn, status, activity, answer, user } = thinkingTurn();
  const env = setup("/c/a", [conversationRoot("a", [turn])]);

  const found = [...env.stop.getThinkingElements()];

  assert.deepEqual(found, [status, activity]);
  for (const element of [turn, answer, user]) assert.ok(!found.includes(element));
  assert.ok(found.every(element => !element.querySelector("[data-markdown-copy], [data-user-message-bubble]")));
});

test("an element after the reply that contains answer or question content is never treated as thinking", () => {
  const { turn, wrapper, status } = thinkingTurn();
  wrapper.append(el("div", {}, [el("div", { "data-dil-source-message-id": "m2", "data-markdown-copy": "contents" }, "More")]));
  wrapper.append(el("div", {}, [el("div", { "data-user-message-bubble": "true" }, "Q")]));
  const env = setup("/c/a", [conversationRoot("a", [turn])]);

  const found = env.stop.getThinkingElements();

  assert.equal(found.length, 2);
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
