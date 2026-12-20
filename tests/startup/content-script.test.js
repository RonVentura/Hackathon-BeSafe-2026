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

test("the banner can persist position and exposes only the Guardian SVG to the supported sites", () => {
  assert.ok(manifest.permissions.includes("storage"));
  assert.deepEqual(manifest.web_accessible_resources, [{
    resources: ["assets/brand/besafe-mascot.svg"],
    matches: platforms.map(([hostname]) => `https://${hostname}/*`)
  }]);
  assert.ok(fs.existsSync(path.join(root, manifest.web_accessible_resources[0].resources[0])));
});

test("the manifest points to the four BeSafe PNG sizes and uses the two small icons in the toolbar", () => {
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
  for (const [size, file] of Object.entries(manifest.icons)) {
    const png = fs.readFileSync(path.join(root, file));
    assert.ok(png.subarray(0, 8).equals(pngSignature), file);
    assert.equal(png.toString("ascii", 12, 16), "IHDR", file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(size), Number(size)], file);
    assert.equal(png.readUInt8(25), 6, `${file} should have an alpha channel`);
  }
  assert.deepEqual(manifest.action.default_icon, { 16: manifest.icons[16], 32: manifest.icons[32] });
});

for (const [hostname, platform] of platforms) {
  test(`manifest loads protection and the matching ${platform} scripts before startup`, () => {
    const entry = manifest.content_scripts.find(script => script.matches.includes(`https://${hostname}/*`));
    assert.ok(entry);
    assert.ok(entry.css.includes("src/ui/response-protection.css"));
    assert.ok(entry.css.includes("src/ui/brand-tokens.css"));
    assert.notEqual(entry.run_at, "document_start", "the view needs an initialized document body");
    assert.deepEqual(entry.js, [
      "src/response-contracts.js",
      "src/localization.js",
      "src/ui/safety-banner.js",
      "src/ui/response-view.js",
      "src/response-approval.js",
      "src/safety/remote-safety-filter.js",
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
  const remoteSafetyFilter = { checkResponse() {} };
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
    remoteSafetyFilter,
    showBeSafeBanner(active) {
      events.push(["banner", active]);
    },
    protectOriginalApprovals(view) { return view; },
    createResponseView(callbacks) {
      events.push(["view"]);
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
  return { events, logs, ui, remoteSafetyFilter, controller, retry, tokens };
}

for (const [hostname, platform, adapter] of platforms) {
  test(`startup passes the initial token to the ${platform} adapter and routes retries`, async () => {
    const otherAdapter = platforms.find(([otherHost]) => otherHost !== hostname)[2];
    const { events, logs, ui, remoteSafetyFilter, controller, retry, tokens } = setup(hostname, { [otherAdapter]: undefined });
    await retry("synthetic-response");

    assert.deepEqual(events, [
      ["view"], ["controller", ui, remoteSafetyFilter], ["invalidate"], [platform, controller, tokens[0]],
      ["banner", true], ["retry", "synthetic-response"]
    ]);
    assert.equal(tokens.length, 1);
    assert.equal(typeof tokens[0], "symbol");
    assert.deepEqual(logs, []);
  });
  test(`startup leaves protection in place when the ${platform} adapter is unavailable`, () => {
    const { events, logs } = setup(hostname, { [adapter]: undefined });
    assert.deepEqual(events, [["banner", false]]);
    assert.deepEqual(logs, [["BeSafe startup", "platform adapter unavailable"]]);
  });
}

for (const overrides of [
  { createResponseView: undefined },
  { protectOriginalApprovals: undefined },
  { createResponseController: undefined },
  { remoteSafetyFilter: undefined },
  { remoteSafetyFilter: {} }
]) {
  test(`startup skips the adapter when ${Object.keys(overrides).join()} is incomplete`, () => {
    const { events, logs } = setup("chatgpt.com", overrides);
    assert.deepEqual(events, [["banner", false]]);
    assert.deepEqual(logs, [["BeSafe startup", "shared dependency unavailable"]]);
  });
}

test("startup leaves protection in place when the banner script is unavailable", () => {
  const { events, logs } = setup("chatgpt.com", { showBeSafeBanner: undefined });
  assert.deepEqual(events, []);
  assert.deepEqual(logs, [["BeSafe startup", "shared dependency unavailable"]]);
});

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
  const { events, ui, remoteSafetyFilter, controller, tokens } = setup("127.0.0.1", {
    startSyntheticAdapter: (...args) => started.push(args),
    isSyntheticDemoPage: () => true
  });
  assert.deepEqual(events, [["view"], ["controller", ui, remoteSafetyFilter], ["invalidate"], ["banner", true]]);
  assert.deepEqual(started, [[controller, tokens[0]]]);
});

test("startup invalidates pending work if adapter initialization throws", () => {
  const { events, logs, ui, remoteSafetyFilter, tokens } = setup("chatgpt.com", {
    startChatGPTAdapter() { throw new Error("private startup exception"); }
  });
  assert.deepEqual(events, [
    ["view"], ["controller", ui, remoteSafetyFilter], ["invalidate"], ["invalidate"], ["banner", false]
  ]);
  assert.equal(tokens.length, 2);
  assert.notEqual(tokens[1], tokens[0]);
  assert.deepEqual(logs, [["BeSafe startup", "initialization failed"]]);
});
