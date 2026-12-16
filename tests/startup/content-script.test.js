"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const entryPoint = "src/content-script.js";
const startup = fs.readFileSync(path.join(root, entryPoint), "utf8");
const configSource = fs.readFileSync(path.join(root, "src/config.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

test("Hidden Mode is enabled by the shared default configuration", () => {
  const context = {};
  vm.runInNewContext(`${configSource}\nglobalThis.config = BESAFE_CONFIG;`, context);
  assert.equal(context.config.hiddenMode, true);
  assert.equal(Object.isFrozen(context.config), false);
});

test("manifest registers the toolbar popup and its storage permission", () => {
  assert.deepEqual(manifest.action, {
    default_popup: "src/popup/popup.html",
    default_title: "BeSafe Mode"
  });
  assert.ok(manifest.permissions.includes("storage"));
  assert.ok(fs.existsSync(path.join(root, manifest.action.default_popup)));
});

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
      "src/config.js",
      "src/response-contracts.js",
      "src/ui/safety-banner.js",
      "src/ui/response-view.js",
      "src/response-approval.js",
      "src/safety/mock-safety-filter.js",
      "src/response-controller.js",
      `src/adapters/${platform}-adapter.js`,
      entryPoint
    ]);
    assert.equal(entry.js.indexOf("src/config.js") < entry.js.indexOf("src/ui/safety-banner.js"), true);
    assert.equal(entry.js.indexOf("src/config.js") < entry.js.indexOf("src/ui/response-view.js"), true);
    for (const file of [...entry.css, ...entry.js]) assert.ok(fs.existsSync(path.join(root, file)), file);
  });
}

function setup(hostname, overrides = {}) {
  const events = [];
  const logs = [];
  const ui = overrides.ui ?? {};
  const config = { hiddenMode: true };
  const mockSafetyFilter = { checkResponse() {} };
  const tokens = [];
  const controller = {
    retryCheck(id) {
      events.push(["retry", id]);
      return Promise.resolve();
    },
    onConversationChange() {
      const token = Symbol();
      tokens.push(token);
      events.push(["invalidate"]);
      return token;
    }
  };
  let retry;
  const context = {
    location: { hostname },
    console: { debug: (...args) => logs.push(args) },
    BESAFE_CONFIG: config,
    mockSafetyFilter,
    protectOriginalApprovals(view) { return view; },
    createResponseView(callbacks, config) {
      events.push(["view", config]);
      retry = callbacks.retryCheck;
      return ui;
    },
    createResponseController(dependencies) {
      events.push(["controller", dependencies.ui, dependencies.safetyFilter]);
      return controller;
    },
    startChatGPTAdapter(callbacks, token) {
      events.push(["chatgpt", callbacks, token]);
    },
    startGeminiAdapter(callbacks, token) {
      events.push(["gemini", callbacks, token]);
    }
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete context[name];
    else context[name] = value;
  }
  vm.runInNewContext(startup, context, { filename: entryPoint });
  return { events, logs, ui, mockSafetyFilter, controller, retry, tokens, config };
}

for (const [hostname, platform, adapter] of platforms) {
  test(`startup passes the initial token to the ${platform} adapter and routes retries`, async () => {
    const otherAdapter = platforms.find(([otherHost]) => otherHost !== hostname)[2];
    const { events, logs, ui, mockSafetyFilter, controller, retry, tokens, config } = setup(hostname, { [otherAdapter]: undefined });
    await retry("synthetic-response");

    assert.deepEqual(events, [
      ["view", config], ["controller", ui, mockSafetyFilter], ["invalidate"], [platform, controller, tokens[0]],
      ["retry", "synthetic-response"]
    ]);
    assert.equal(tokens.length, 1);
    assert.equal(typeof tokens[0], "symbol");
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
  { protectOriginalApprovals: undefined },
  { createResponseController: undefined },
  { BESAFE_CONFIG: undefined },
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

test("startup skips view initialization when the demo page guard rejects the page", () => {
  const { events, logs } = setup("127.0.0.1", {
    startSyntheticAdapter() { assert.fail("unexpected synthetic startup"); },
    isSyntheticDemoPage: () => false
  });
  assert.deepEqual(events, []);
  assert.deepEqual(logs, []);
});

test("startup initializes the synthetic adapter when the demo page guard accepts the page", () => {
  const started = [];
  const { events, ui, mockSafetyFilter, controller, tokens, config } = setup("127.0.0.1", {
    startSyntheticAdapter: (...args) => started.push(args),
    isSyntheticDemoPage: () => true
  });
  assert.deepEqual(events, [["view", config], ["controller", ui, mockSafetyFilter], ["invalidate"]]);
  assert.deepEqual(started, [[controller, tokens[0]]]);
});

test("stored, changed, and messaged modes update the live response view", () => {
  const appliedModes = [];
  let onChanged;
  let onMessage;
  let response;
  const chrome = {
    storage: {
      local: {
        get(defaults, callback) {
          assert.equal(defaults.hiddenMode, true);
          callback({ hiddenMode: false });
        }
      },
      onChanged: {
        addListener(listener) { onChanged = listener; }
      }
    },
    runtime: {
      lastError: null,
      onMessage: {
        addListener(listener) { onMessage = listener; }
      }
    }
  };
  const ui = { setHiddenMode: enabled => appliedModes.push(enabled) };
  const { config } = setup("chatgpt.com", { chrome, ui });

  assert.equal(config.hiddenMode, false);
  assert.deepEqual(appliedModes, [false]);

  onChanged({ hiddenMode: { newValue: true } }, "local");
  assert.equal(config.hiddenMode, true);
  assert.deepEqual(appliedModes, [false, true]);

  onMessage({ type: "BESAFE_SET_HIDDEN_MODE", hiddenMode: false }, {}, value => {
    response = value;
  });
  assert.equal(config.hiddenMode, false);
  assert.deepEqual(appliedModes, [false, true, false]);
  assert.deepEqual(response, { ok: true });
});

test("startup invalidates pending work if adapter initialization throws", () => {
  const { events, logs, ui, mockSafetyFilter, tokens, config } = setup("chatgpt.com", {
    startChatGPTAdapter() { throw new Error("private startup exception"); }
  });
  assert.deepEqual(events, [["view", config], ["controller", ui, mockSafetyFilter], ["invalidate"], ["invalidate"]]);
  assert.equal(tokens.length, 2);
  assert.notEqual(tokens[1], tokens[0]);
  assert.deepEqual(logs, [["BeSafe startup", "initialization failed"]]);
});
