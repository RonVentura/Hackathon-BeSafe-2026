"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const entryPoint = "src/content-script.js";
const startup = fs.readFileSync(path.join(root, entryPoint), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

const platforms = [
  ["chatgpt.com", "chatgpt", "startChatGPTAdapter"],
  ["gemini.google.com", "gemini", "startGeminiAdapter"]
];

for (const [hostname, platform] of platforms) {
  test(`manifest loads protection and the matching ${platform} scripts before startup`, () => {
    const entry = manifest.content_scripts.find(script => script.matches.includes(`https://${hostname}/*`));
    assert.ok(entry);
    assert.ok(entry.css.includes("src/ui/response-protection.css"));
    assert.notEqual(entry.run_at, "document_start", "the view needs an initialized document body");
    assert.deepEqual(entry.js, [
      "src/response-contracts.js",
      "src/ui/safety-banner.js",
      "src/ui/response-view.js",
      "src/safety/mock-safety-filter.js",
      "src/response-controller.js",
      `src/adapters/${platform}-adapter.js`,
      entryPoint
    ]);
    for (const file of [...entry.css, ...entry.js]) assert.ok(fs.existsSync(path.join(root, file)), file);
  });
}

function setup(hostname, overrides = {}) {
  const events = [];
  const logs = [];
  const ui = {};
  const mockSafetyFilter = { checkResponse() {} };
  const controller = {
    retryCheck(id) {
      events.push(["retry", id]);
      return Promise.resolve();
    },
    onConversationChange() {
      events.push(["invalidate"]);
    }
  };
  let retry;
  const context = {
    location: { hostname },
    console: { debug: (...args) => logs.push(args) },
    mockSafetyFilter,
    createResponseView(callbacks) {
      events.push(["view"]);
      retry = callbacks.retryCheck;
      return ui;
    },
    createResponseController(dependencies) {
      events.push(["controller", dependencies.ui, dependencies.safetyFilter]);
      return controller;
    },
    startChatGPTAdapter(callbacks) {
      events.push(["chatgpt", callbacks]);
    },
    startGeminiAdapter(callbacks) {
      events.push(["gemini", callbacks]);
    }
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete context[name];
    else context[name] = value;
  }
  vm.runInNewContext(startup, context, { filename: entryPoint });
  return { events, logs, ui, mockSafetyFilter, controller, retry };
}

for (const [hostname, platform, adapter] of platforms) {
  test(`startup wires only the ${platform} adapter and passes retries to the controller`, async () => {
    const otherAdapter = platforms.find(([otherHost]) => otherHost !== hostname)[2];
    const { events, logs, ui, mockSafetyFilter, controller, retry } = setup(hostname, { [otherAdapter]: undefined });
    await retry("synthetic-response");

    assert.deepEqual(events, [
      ["view"], ["controller", ui, mockSafetyFilter], [platform, controller], ["retry", "synthetic-response"]
    ]);
    assert.deepEqual(logs, []);
  });
  test(`startup leaves protection in place when the ${platform} adapter is unavailable`, () => {
    const { events, logs } = setup(hostname, { [adapter]: undefined });
    assert.deepEqual(events, []);
    assert.deepEqual(logs, [["BeSafe startup", "platform adapter unavailable"]]);
  });
}

for (const overrides of [
  { createResponseView: undefined },
  { createResponseController: undefined },
  { mockSafetyFilter: undefined },
  { mockSafetyFilter: {} }
]) {
  test(`startup skips the adapter when ${Object.keys(overrides).join()} is incomplete`, () => {
    const { events, logs } = setup("chatgpt.com", overrides);
    assert.deepEqual(events, []);
    assert.deepEqual(logs, [["BeSafe startup", "shared dependency unavailable"]]);
  });
}

test("startup ignores unregistered hosts", () => {
  const { events, logs } = setup("example.test");
  assert.deepEqual(events, []);
  assert.deepEqual(logs, []);
});

test("startup invalidates pending work if adapter initialization throws", () => {
  const { events, logs, ui, mockSafetyFilter } = setup("chatgpt.com", {
    startChatGPTAdapter() { throw new Error("private startup exception"); }
  });
  assert.deepEqual(events, [["view"], ["controller", ui, mockSafetyFilter], ["invalidate"]]);
  assert.deepEqual(logs, [["BeSafe startup", "initialization failed"]]);
});
