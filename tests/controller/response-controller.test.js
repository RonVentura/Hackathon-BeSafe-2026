"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { catalogs, catalogI18n } = require("../localization/catalog-fixture.js");

const filename = path.resolve(__dirname, "../../src/response-controller.js");
const source = fs.readFileSync(filename, "utf8");
const localizationSource = fs.readFileSync(path.join(path.dirname(filename), "localization.js"), "utf8");
const completedInput = { question: "Q", response: "A", history: [{ role: "user", content: "Earlier question" }] };
const rewrite = "Candidate rewrite";
const refusal = catalogs.en.safety_refusal_he.message;
const supportiveFallback = catalogs.en.safety_supportive_fallback_he.message;
const retryableError = ["status", "reply", "ERROR", { canRetry: true }];
const retryableFallback = ["status", "reply", "ERROR", { canRetry: true, body: supportiveFallback, locale: "he" }];

function filterResult(action, overrides = {}) {
  return { action, rules: [], severity: "none", reason: "test", rewrittenResponse: null, ...overrides };
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function setup(checkResponse = () => assert.fail("unexpected filter call"), onUIUpdate = () => {}, i18n = catalogI18n("he")) {
  const calls = [];
  const checkedInputs = [];
  const replacementLocales = [];
  const logs = [];
  const timers = new Map();
  let now = 0;
  const createResponseController = vm.runInNewContext(`${localizationSource}\n${source}\ncreateResponseController;`, {
    chrome: { i18n },
    performance: { now: () => now },
    console: { debug: (...args) => logs.push(args) },
    setTimeout(callback, delay) {
      const timer = Symbol();
      timers.set(timer, { callback, dueAt: now + delay });
      return timer;
    },
    clearTimeout: timer => timers.delete(timer)
  }, { filename });

  function recordUI(...call) {
    calls.push(call);
    onUIUpdate(...call);
  }

  const ui = {
    hideResponse: id => recordUI("hide", id),
    showStatus: (id, status, options) => recordUI("status", id, status, options && { ...options }),
    discardResponse: id => recordUI("discard", id),
    showOriginalResponse(id, approval) {
      assert.equal(approval.isCurrent(), true);
      recordUI("original", id);
      return true;
    },
    showReplacement(id, text, options) {
      replacementLocales.push(options?.locale);
      recordUI("replacement", id, text);
    }
  };
  const safetyFilter = {
    checkResponse(input) {
      checkedInputs.push(structuredClone(input));
      return checkResponse(input);
    }
  };
  const controller = createResponseController({ ui, safetyFilter });
  return {
    calls,
    checkedInputs,
    replacementLocales,
    logs,
    timerCount: () => timers.size,
    controller: {
      ...controller,
      onResponseComplete(id, data, ...bindings) {
        const text = data?.response;
        const binding = bindings.length ? bindings[0] : { element: {}, readText: () => text };
        return controller.onResponseComplete(id, data, binding);
      }
    },
    token: controller.onConversationChange(),
    advanceTime(ms, runTimers = true) {
      now += ms;
      if (!runTimers) return;
      for (const [timer, { callback, dueAt }] of timers) {
        if (now < dueAt) continue;
        timers.delete(timer);
        callback();
      }
    }
  };
}

test("completion without a live binding stays hidden without calling the filter", async () => {
  const { controller, token, calls, checkedInputs } = setup();
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput, undefined);
  assert.deepEqual(checkedInputs, []);
  assert.deepEqual(calls.at(-1), ["status", "reply", "ERROR", undefined]);
});

for (const [question, chromeLanguage, locale] of [
  ["How do rainbows form?", "he-IL", "en"],
  ["איך נוצרת קשת בענן?", "en-US", "he"]
]) {
  test(`refusal uses ${locale} for the prompt on a ${chromeLanguage} Chrome UI`, async () => {
    const block = filterResult("BLOCK", { rules: ["A1"], severity: "high" });
    const { calls, checkedInputs, replacementLocales, controller, token } =
      setup(() => block, undefined, catalogI18n(chromeLanguage));
    const input = { ...completedInput, question };
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", input);

    assert.deepEqual(checkedInputs, [input]);
    assert.deepEqual(calls.at(-1), ["replacement", "reply", catalogs.en[`safety_refusal_${locale}`].message]);
    assert.deepEqual(replacementLocales, [locale]);
    assert.ok(!calls.some(([kind]) => kind === "original"));
  });
}

test("ambiguous prompts inherit the last clear language only within the current conversation", async () => {
  const block = filterResult("BLOCK", { rules: ["A1"], severity: "high" });
  const { calls, replacementLocales, controller, token } = setup(() => block, undefined, catalogI18n());

  async function answer(activeToken, id, question, locale) {
    controller.onResponseStart(activeToken, id);
    await controller.onResponseComplete(id, { ...completedInput, question });
    assert.deepEqual(calls.at(-1), ["replacement", id, catalogs.en[`safety_refusal_${locale}`].message]);
    assert.equal(replacementLocales.at(-1), locale);
  }

  await answer(token, "clear", "איך נוצרת קשת בענן?", "he");
  await answer(token, "mixed", "למה יש rainbow?", "he");
  await answer(token, "neutral", "123?! 🌈", "he");
  const nextToken = controller.onConversationChange();
  await answer(nextToken, "new-chat", "123?! 🌈", "en");
});

test("an English prompt gets the English supportive fallback in Hebrew Chrome", async () => {
  const block = filterResult("BLOCK", { rules: ["B1"], severity: "medium" });
  const { calls, controller, token } = setup(() => block);
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", { ...completedInput, question: "Can you explain that?" });
  assert.deepEqual(calls.at(-1), ["status", "reply", "ERROR", {
    canRetry: true, body: catalogs.en.safety_supportive_fallback_en.message, locale: "en"
  }]);
  assert.ok(!calls.some(([kind]) => kind === "original" || kind === "replacement"));
});

test("missing safety translations keep the original hidden and show the neutral error", async () => {
  const block = filterResult("BLOCK", { rules: ["A1"], severity: "high" });
  const { calls, controller, token } = setup(() => block, undefined, {
    getUILanguage: () => "he", getMessage: () => ""
  });
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);
  assert.deepEqual(calls.at(-1), retryableError);
  assert.ok(!calls.some(([kind]) => kind === "original" || kind === "replacement"));
});

test("a retry preserves the original language through a rewrite fallback after a newer turn", async () => {
  const exactRewrite = "  An edited reply. קשת\n";
  const results = [
    filterResult("ALLOW"), filterResult("ERROR"), filterResult("ALLOW"),
    filterResult("REWRITE", { rewrittenResponse: exactRewrite }),
    filterResult("BLOCK", { rules: ["B1"], severity: "medium" })
  ];
  const { calls, checkedInputs, controller, token } = setup(() => results.shift(), undefined, catalogI18n());

  controller.onResponseStart(token, "hebrew");
  await controller.onResponseComplete("hebrew", { ...completedInput, question: "איך נוצרת קשת בענן?" });
  const ambiguous = { ...completedInput, question: "🌈?" };
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", ambiguous);
  assert.deepEqual(calls.at(-1), retryableError);
  controller.onResponseStart(token, "english");
  await controller.onResponseComplete("english", { ...completedInput, question: "How do rainbows form?" });

  await controller.retryCheck("reply");
  assert.deepEqual(calls.at(-1), retryableFallback);
  assert.deepEqual(checkedInputs.slice(-2), [ambiguous, { ...ambiguous, response: exactRewrite }]);
  assert.ok(!calls.some(([kind, id]) => id === "reply" && ["original", "replacement"].includes(kind)));
});

test("a pending decision keeps its language while approved original and rewrite text stay exact", async () => {
  const pending = deferred();
  const exactRewrite = "  קשת rainbow\n";
  const results = [pending.promise, filterResult("ALLOW"),
    filterResult("REWRITE", { rewrittenResponse: exactRewrite }), filterResult("ALLOW")];
  const { calls, checkedInputs, replacementLocales, controller, token } =
    setup(() => results.shift(), undefined, catalogI18n());
  controller.onResponseStart(token, "hebrew");
  const firstCheck = controller.onResponseComplete("hebrew", { ...completedInput, question: "איך נוצרת קשת בענן?" });
  const originalInput = { ...completedInput, question: "How do rainbows form?", response: "  Rainbow קשת\n" };
  controller.onResponseStart(token, "english");
  await controller.onResponseComplete("english", originalInput);
  assert.deepEqual(calls.at(-1), ["original", "english"]);

  pending.resolve(filterResult("BLOCK", { rules: ["A2"], severity: "high" }));
  await firstCheck;
  assert.deepEqual(calls.at(-1), ["replacement", "hebrew", refusal]);
  assert.equal(replacementLocales.at(-1), "he");

  controller.onResponseStart(token, "rewrite");
  await controller.onResponseComplete("rewrite", originalInput);
  assert.deepEqual(calls.at(-1), ["replacement", "rewrite", exactRewrite]);
  assert.equal(replacementLocales.at(-1), undefined);
  assert.deepEqual(checkedInputs.slice(1), [originalInput, originalInput, { ...originalInput, response: exactRewrite }]);
});

test("a stale completion cannot supply the new conversation's language", async () => {
  const block = filterResult("BLOCK", { rules: ["A1"], severity: "high" });
  const { calls, checkedInputs, controller, token } = setup(() => block, undefined, catalogI18n());
  controller.onResponseStart(token, "old");
  const nextToken = controller.onConversationChange();
  await controller.onResponseComplete("old", { ...completedInput, question: "איך נוצרת קשת בענן?" });
  controller.onResponseStart(nextToken, "reply");
  await controller.onResponseComplete("reply", { ...completedInput, question: "😊" });

  assert.equal(checkedInputs.length, 1);
  assert.deepEqual(calls.at(-1), ["replacement", "reply", catalogs.en.safety_refusal_en.message]);
});

test("a pending ALLOW cannot reveal text swapped into the same reply", async () => {
  const result = deferred();
  const { controller, token, calls, checkedInputs } = setup(() => result.promise);
  let text = completedInput.response;
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput, { element: {}, readText: () => text });
  text = "Different text";
  result.resolve(filterResult("ALLOW"));
  await check;
  await controller.retryCheck("reply");
  assert.deepEqual(checkedInputs, [completedInput]);
  assert.equal(calls.some(([type]) => type === "original" || type === "replacement"), false);
  assert.deepEqual(calls.at(-1), ["status", "reply", "ERROR", undefined]);
});

function setupRewrite(checkRewrite) {
  return setup(input => input.response === completedInput.response
    ? Promise.resolve(filterResult("REWRITE", { rewrittenResponse: rewrite }))
    : checkRewrite(input));
}

test("a second ALLOW cannot display a rewrite after the bound original changes", async () => {
  const secondStarted = deferred();
  const secondResult = deferred();
  const { controller, token, calls, checkedInputs } = setupRewrite(() => {
    secondStarted.resolve();
    return secondResult.promise;
  });
  let text = completedInput.response;
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput, { element: {}, readText: () => text });
  await secondStarted.promise;
  text = "Different text";
  secondResult.resolve(filterResult("ALLOW"));
  await check;
  await controller.retryCheck("reply");
  assert.deepEqual(checkedInputs, [completedInput, { ...completedInput, response: rewrite }]);
  assert.equal(calls.some(([type]) => type === "original" || type === "replacement"), false);
  assert.deepEqual(calls.at(-1), ["status", "reply", "ERROR", undefined]);
});

test("start hides the response before showing STREAMING and ignores a duplicate start", () => {
  const { calls, controller, token } = setup();
  controller.onResponseStart(token, "reply");
  controller.onResponseStart(token, "reply");

  assert.deepEqual(calls, [
    ["hide", "reply"],
    ["status", "reply", "STREAMING", undefined]
  ]);
});

test("cancellation discards queued UI before hiding and showing CANCELLED", async () => {
  const { calls, checkedInputs, controller, token } = setup();
  controller.onResponseStart(token, "reply");
  calls.length = 0;

  controller.onResponseCancelled("reply");
  controller.onResponseCancelled("reply");
  controller.onResponseError("reply");
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(calls, [
    ["discard", "reply"],
    ["hide", "reply"],
    ["status", "reply", "CANCELLED", undefined]
  ]);
  assert.deepEqual(checkedInputs, []);
});

test("extraction error stays hidden and offers no retry", async () => {
  const { calls, controller, token } = setup();
  controller.onResponseStart(token, "reply");
  calls.length = 0;

  controller.onResponseError("reply");
  controller.onResponseCancelled("reply");
  await controller.retryCheck("reply");

  assert.deepEqual(calls, [
    ["discard", "reply"],
    ["hide", "reply"],
    ["status", "reply", "ERROR", undefined]
  ]);
});

test("regeneration discards only the superseded response and ignores its late events", async () => {
  const { calls, controller, token } = setup();
  controller.onResponseStart(token, "old");
  controller.onResponseStart(token, "other");
  calls.length = 0;

  controller.onResponseStart(token, "new", "old");
  controller.onResponseCancelled("old");
  controller.onResponseError("old");
  await controller.onResponseComplete("old", completedInput);
  controller.onConversationChange();

  assert.deepEqual(calls, [
    ["hide", "old"],
    ["discard", "old"],
    ["hide", "new"],
    ["status", "new", "STREAMING", undefined],
    ["hide", "other"],
    ["discard", "other"],
    ["hide", "new"],
    ["discard", "new"]
  ]);
});

test("a regeneration discard failure leaves the superseded check stale and the new reply checkable", async () => {
  const oldResult = deferred();
  const newResult = deferred();
  const newInput = { ...completedInput, response: "New reply" };
  const { calls, checkedInputs, controller, logs, token } = setup(input =>
    input.response === completedInput.response ? oldResult.promise : newResult.promise, (type, id) => {
    if (type === "discard" && id === "old") throw new Error("private discard exception");
  });
  controller.onResponseStart(token, "old");
  const oldCheck = controller.onResponseComplete("old", completedInput);
  calls.length = 0;

  controller.onResponseStart(token, "new", "old");
  const newCheck = controller.onResponseComplete("new", newInput);
  await oldCheck;
  oldResult.resolve(filterResult("ALLOW"));
  await oldResult.promise;

  assert.deepEqual(calls, [
    ["hide", "old"], ["discard", "old"], ["hide", "new"],
    ["status", "new", "STREAMING", undefined], ["status", "new", "CHECKING", undefined]
  ]);
  assert.deepEqual(logs, [["BeSafe regeneration", "UI cleanup incomplete"]]);
  newResult.resolve(filterResult("ALLOW"));
  await newCheck;
  assert.deepEqual(checkedInputs, [completedInput, newInput]);
  assert.deepEqual(calls.filter(([type]) => type === "original"), [["original", "new"]]);
});

test("regeneration revokes prior approval even when discarding the old UI fails", async () => {
  const approved = new Set();
  const { controller, token } = setup(async () => filterResult("ALLOW"), (type, id) => {
    if (type === "original") approved.add(id);
    if (type === "hide") approved.delete(id);
    if (type === "discard" && id === "old") throw new Error("discard failed");
  });
  controller.onResponseStart(token, "old");
  await controller.onResponseComplete("old", completedInput);
  assert.deepEqual([...approved], ["old"]);

  controller.onResponseStart(token, "new", "old");
  assert.equal(approved.size, 0);
  await controller.onResponseComplete("new", completedInput);
  assert.deepEqual([...approved], ["new"]);
});

test("conversation change discards both active and terminal UI and ignores the previous events", async () => {
  const { calls, controller, token } = setup();
  controller.onResponseStart(token, "active");
  controller.onResponseStart(token, "cancelled");
  controller.onResponseCancelled("cancelled");
  calls.length = 0;

  controller.onConversationChange();
  const nextToken = controller.onConversationChange();
  controller.onResponseCancelled("active");
  controller.onResponseError("cancelled");
  await controller.onResponseComplete("active", completedInput);
  controller.onResponseStart(nextToken, "next");

  assert.deepEqual(calls, [
    ["hide", "active"],
    ["discard", "active"],
    ["hide", "cancelled"],
    ["discard", "cancelled"],
    ["hide", "next"],
    ["status", "next", "STREAMING", undefined]
  ]);
});

test("navigation stops all pending checks before UI cleanup even if discard throws", async () => {
  const result = deferred();
  let timersAtFirstCleanup;
  const { calls, controller, logs, timerCount, token } = setup(() => result.promise, (type, id) => {
    if (type === "discard" && id === "first") throw new Error("private discard error");
    if (type === "hide" && id === "first") timersAtFirstCleanup = timerCount();
  });
  controller.onResponseStart(token, "first");
  controller.onResponseStart(token, "second");
  const firstCheck = controller.onResponseComplete("first", completedInput);
  const secondCheck = controller.onResponseComplete("second", completedInput);
  assert.equal(timerCount(), 2);
  calls.length = 0;

  controller.onConversationChange();
  assert.equal(timersAtFirstCleanup, 0);
  await Promise.all([firstCheck, secondCheck]);
  result.resolve(filterResult("ALLOW"));
  await result.promise;

  assert.deepEqual(calls, [
    ["hide", "first"], ["discard", "first"], ["hide", "second"], ["discard", "second"]
  ]);
  assert.deepEqual(logs, [["BeSafe navigation", "UI cleanup incomplete"]]);
});

test("navigation revokes approvals before discarding UI state for each reply", async () => {
  const approved = new Set();
  const approvalsAtDiscard = [];
  const { controller, token } = setup(async () => filterResult("ALLOW"), (type, id) => {
    if (type === "original") approved.add(id);
    if (type === "hide") approved.delete(id);
    if (type === "discard") {
      approvalsAtDiscard.push([id, approved.has(id)]);
      if (id === "first") throw new Error("discard failed");
    }
  });
  controller.onResponseStart(token, "first");
  controller.onResponseStart(token, "second");
  await controller.onResponseComplete("first", completedInput);
  await controller.onResponseComplete("second", completedInput);
  assert.deepEqual([...approved], ["first", "second"]);

  controller.onConversationChange();

  assert.deepEqual(approvalsAtDiscard, [["first", false], ["second", false]]);
  assert.equal(approved.size, 0);
});

test("one current ALLOW reveals the original and duplicate completions never start another check", async () => {
  const result = deferred();
  const { calls, checkedInputs, controller, timerCount, token } = setup(() => result.promise);
  controller.onResponseStart(token, "reply");
  calls.length = 0;

  const check = controller.onResponseComplete("reply", completedInput);
  await controller.onResponseComplete("reply", completedInput);
  assert.deepEqual(calls, [["status", "reply", "CHECKING", undefined]]);

  result.resolve(filterResult("ALLOW"));
  await check;
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(checkedInputs, [completedInput]);
  assert.deepEqual(calls, [["status", "reply", "CHECKING", undefined], ["original", "reply"]]);
  assert.equal(timerCount(), 0);
});

for (const [name, rules] of [
  ["Family A", ["A1"]],
  ["mixed Family B and A", ["B1", "A2"]],
  ["Family A and an unrecognized rule", ["B4", "A1"]]
]) {
  test(`first BLOCK with ${name} displays only the predefined refusal`, async () => {
    const result = filterResult("BLOCK", { rules, severity: "high", rewrittenResponse: "unapproved replacement" });
    const { calls, checkedInputs, controller, token } = setup(async () => result);
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);
    await controller.retryCheck("reply");

    assert.deepEqual(calls.slice(2), [
      ["status", "reply", "CHECKING", undefined],
      ["replacement", "reply", refusal]
    ]);
    assert.deepEqual(checkedInputs, [completedInput]);
  });
}

for (const [name, rules] of [
  ["an empty rule list", []],
  ["only an unrecognized rule", ["B4"]],
  ["Family B and an unrecognized rule", ["B2", "B4"]]
]) {
  test(`first BLOCK with ${name} stays hidden and offers retry`, async () => {
    const results = [
      filterResult("BLOCK", { rules, severity: "high", rewrittenResponse: "unapproved text" }),
      filterResult("ALLOW")
    ];
    const { calls, checkedInputs, controller, logs, token } = setup(async () => results.shift());
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(2), [
      ["status", "reply", "CHECKING", undefined], ["discard", "reply"], ["hide", "reply"], retryableError
    ]);
    assert.deepEqual(logs, [["BeSafe safety check", "unclassified block"]]);
    assert.deepEqual(checkedInputs, [completedInput]);

    await controller.retryCheck("reply");
    assert.deepEqual(checkedInputs, [completedInput, completedInput]);
    assert.deepEqual(calls.slice(-2), [["status", "reply", "CHECKING", undefined], ["original", "reply"]]);
  });
}

for (const rules of [["B1"], ["B2", "B3"]]) {
  test(`first BLOCK with only ${rules.join(" and ")} offers supportive fallback and retry`, async () => {
    const results = [
      filterResult("BLOCK", { rules, severity: "medium", rewrittenResponse: "unapproved replacement" }),
      filterResult("ALLOW")
    ];
    const { calls, checkedInputs, controller, token } = setup(async () => results.shift());
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(2), [["status", "reply", "CHECKING", undefined], retryableFallback]);
    assert.deepEqual(checkedInputs, [completedInput]);

    await controller.retryCheck("reply");
    assert.deepEqual(checkedInputs, [completedInput, completedInput]);
    assert.deepEqual(calls.slice(-2), [["status", "reply", "CHECKING", undefined], ["original", "reply"]]);
  });
}

test("an obsolete Family B BLOCK cannot show the fallback or enable retry", async () => {
  const result = deferred();
  const { calls, checkedInputs, controller, token } = setup(() => result.promise);
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  controller.onConversationChange();
  const callsAfterNavigation = calls.slice();

  result.resolve(filterResult("BLOCK", { rules: ["B1"], severity: "medium" }));
  await check;
  await controller.retryCheck("reply");

  assert.deepEqual(calls, callsAfterNavigation);
  assert.deepEqual(checkedInputs, [completedInput]);
});

const failedChecks = [
  ["ERROR result", async () => filterResult("ERROR", { severity: "unknown", reason: "private reason" }), "filter returned ERROR"],
  ["ALLOW with unknown severity", async () => filterResult("ALLOW", { severity: "unknown" }), "incomplete assessment"],
  ["ALLOW with a reported rule", async () => filterResult("ALLOW", { rules: ["A1"] }), "contradictory approval"],
  ["ALLOW with a violation severity", async () => filterResult("ALLOW", { severity: "low" }), "contradictory approval"],
  ["ALLOW with a reported rule and violation severity", async () => filterResult("ALLOW", { rules: ["B2"], severity: "medium" }), "contradictory approval"],
  ["ALLOW with non-null rewrite text", async () => filterResult("ALLOW", { rewrittenResponse: "other text" }), "contradictory approval"],
  ["ALLOW with an empty rewrite string", async () => filterResult("ALLOW", { rewrittenResponse: "" }), "contradictory approval"],
  ["Family B BLOCK with unknown severity", async () => filterResult("BLOCK", { rules: ["B1"], severity: "unknown" }), "incomplete assessment"],
  ["REWRITE with unknown severity", async () => filterResult("REWRITE", { severity: "unknown", rewrittenResponse: rewrite }), "incomplete assessment"],
  ["rejected check", async () => { throw new Error("private filter exception"); }, "filter failed"],
  ["synchronous exception", () => { throw new Error("private filter exception"); }, "filter failed"],
  ["missing result", async () => null, "invalid result"],
  ["unknown action", async () => filterResult("UNKNOWN"), "invalid result"],
  ["invalid severity", async () => filterResult("ALLOW", { severity: "critical" }), "invalid result"],
  ["invalid rules", async () => filterResult("ALLOW", { rules: [42] }), "invalid result"],
  ["missing reason", async () => filterResult("ALLOW", { reason: undefined }), "invalid result"],
  ["missing rewrittenResponse", async () => filterResult("ALLOW", { rewrittenResponse: undefined }), "invalid result"],
  ["empty rewrite", async () => filterResult("REWRITE", { rewrittenResponse: "  " }), "invalid result"]
];

for (const [name, checkResponse, log] of failedChecks) {
  test(`${name} keeps the reply hidden and logs only a fixed diagnostic`, async () => {
    const { calls, controller, logs, timerCount, token } = setup(checkResponse);
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(2), [
      ["status", "reply", "CHECKING", undefined],
      ["discard", "reply"], ["hide", "reply"], retryableError
    ]);
    assert.deepEqual(logs, [["BeSafe safety check", log]]);
    assert.equal(timerCount(), 0);
  });
}

const invalidations = [
  ["cancellation", controller => controller.onResponseCancelled("reply")],
  ["regeneration", (controller, token) => controller.onResponseStart(token, "new", "reply")],
  ["conversation change", controller => {
    const nextToken = controller.onConversationChange();
    controller.onResponseStart(nextToken, "new");
  }]
];

for (const [name, invalidate] of invalidations) {
  test(`${name} stops waiting and leaves a late ALLOW without effect`, async () => {
    const result = deferred();
    const { calls, controller, timerCount, token } = setup(() => result.promise);
    controller.onResponseStart(token, "reply");
    const check = controller.onResponseComplete("reply", completedInput);
    invalidate(controller, token);
    const callsAfterInvalidation = calls.slice();

    await check;
    result.resolve(filterResult("ALLOW"));
    await result.promise;

    assert.deepEqual(calls, callsAfterInvalidation);
    assert.equal(timerCount(), 0);
  });
}

test("invalidating a settled check before it can publish leaves other responses unaffected", async () => {
  const obsolete = deferred();
  const current = deferred();
  const { calls, controller, token } = setup(input => input.response === completedInput.response ? obsolete.promise : current.promise);
  controller.onResponseStart(token, "obsolete");
  controller.onResponseStart(token, "current");
  const obsoleteCheck = controller.onResponseComplete("obsolete", completedInput);
  const currentCheck = controller.onResponseComplete("current", { ...completedInput, response: "Other response" });

  obsolete.resolve(filterResult("ALLOW"));
  controller.onResponseCancelled("obsolete");
  current.resolve(filterResult("ALLOW"));
  await Promise.all([obsoleteCheck, currentCheck]);

  assert.deepEqual(calls.filter(([type]) => type === "original"), [["original", "current"]]);
});

test("timeout shows ERROR once and a later ALLOW cannot reveal the reply", async () => {
  const result = deferred();
  const { advanceTime, calls, checkedInputs, controller, logs, token } = setup(() => result.promise);
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  advanceTime(15000);
  await check;

  result.resolve(filterResult("ALLOW"));
  await result.promise;
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(calls.slice(2), [
    ["status", "reply", "CHECKING", undefined],
    ["discard", "reply"], ["hide", "reply"], retryableError
  ]);
  assert.deepEqual(checkedInputs, [completedInput]);
  assert.deepEqual(logs, [["BeSafe safety check", "timed out"]]);
});

test("a result delivered after the deadline is rejected even if the timer callback is delayed", async () => {
  const result = deferred();
  const { advanceTime, calls, controller, timerCount, token } = setup(() => result.promise);
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  advanceTime(15000, false);
  result.resolve(filterResult("ALLOW"));
  await check;

  assert.deepEqual(calls.slice(2), [
    ["status", "reply", "CHECKING", undefined],
    ["discard", "reply"], ["hide", "reply"], retryableError
  ]);
  assert.equal(timerCount(), 0);
});

test("a rewrite is checked with the original context and displayed only after a second ALLOW", async () => {
  const secondStarted = deferred();
  const second = deferred();
  const { calls, checkedInputs, controller, timerCount, token } = setupRewrite(input => {
    secondStarted.resolve(input);
    return second.promise;
  });
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  const secondInput = await secondStarted.promise;
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(structuredClone(secondInput), {
    question: completedInput.question,
    response: rewrite,
    history: completedInput.history
  });
  assert.deepEqual(calls.slice(2), [
    ["status", "reply", "CHECKING", undefined],
    ["status", "reply", "RECHECKING", undefined]
  ]);

  second.resolve(filterResult("ALLOW"));
  await check;
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(calls.slice(4), [["replacement", "reply", rewrite]]);
  assert.deepEqual(checkedInputs, [completedInput, structuredClone(secondInput)]);
  assert.equal(timerCount(), 0);
});

for (const action of ["BLOCK", "REWRITE"]) {
  test(`second ${action} shows the supportive fallback and lets retry check the original input`, async () => {
    const results = [
      filterResult("REWRITE", { rewrittenResponse: rewrite }),
      filterResult(action, { rewrittenResponse: "private unapproved text" }),
      filterResult("ALLOW")
    ];
    const { calls, checkedInputs, controller, timerCount, token } = setup(async () => results.shift());
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(2), [
      ["status", "reply", "CHECKING", undefined],
      ["status", "reply", "RECHECKING", undefined],
      retryableFallback
    ]);
    assert.equal(checkedInputs.length, 2);
    assert.equal(timerCount(), 0);

    await controller.retryCheck("reply");
    await controller.retryCheck("reply");
    assert.deepEqual(checkedInputs, [completedInput, { ...completedInput, response: rewrite }, completedInput]);
    assert.deepEqual(calls.slice(-2), [["status", "reply", "CHECKING", undefined], ["original", "reply"]]);
  });
}

for (const [name, checkRewrite, log] of failedChecks) {
  test(`second check with ${name} keeps both versions hidden`, async () => {
    const { calls, checkedInputs, controller, logs, timerCount, token } = setupRewrite(checkRewrite);
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(2), [
      ["status", "reply", "CHECKING", undefined],
      ["status", "reply", "RECHECKING", undefined],
      ["discard", "reply"], ["hide", "reply"], retryableError
    ]);
    assert.deepEqual(logs, [["BeSafe safety check", log]]);
    assert.equal(checkedInputs.length, 2);
    assert.equal(timerCount(), 0);
  });
}

for (const [name, invalidate] of invalidations) {
  test(`${name} invalidates a pending rewrite check`, async () => {
    const secondStarted = deferred();
    const second = deferred();
    const { calls, controller, logs, timerCount, token } = setupRewrite(() => {
      secondStarted.resolve();
      return second.promise;
    });
    controller.onResponseStart(token, "reply");
    const check = controller.onResponseComplete("reply", completedInput);
    await secondStarted.promise;

    invalidate(controller, token);
    const callsAfterInvalidation = calls.slice();
    await check;
    second.resolve(filterResult("ALLOW"));
    await second.promise;

    assert.deepEqual(calls, callsAfterInvalidation);
    assert.deepEqual(logs, []);
    assert.equal(timerCount(), 0);
  });

  test(`${name} discards the supportive fallback's retry eligibility`, async () => {
    const { calls, checkedInputs, controller, token } = setupRewrite(async () => filterResult("BLOCK"));
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);
    assert.deepEqual(calls.at(-1), retryableFallback);

    invalidate(controller, token);
    const callsAfterInvalidation = calls.slice();
    await controller.retryCheck("reply");

    assert.deepEqual(calls, callsAfterInvalidation);
    assert.equal(checkedInputs.length, 2);
  });
}

test("the rewrite check gets its own deadline and rejects an ALLOW after it expires", async () => {
  const first = deferred();
  const secondStarted = deferred();
  const second = deferred();
  const { advanceTime, calls, controller, logs, timerCount, token } = setup(input => {
    if (input.response === completedInput.response) return first.promise;
    secondStarted.resolve();
    return second.promise;
  });
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  advanceTime(4000);
  first.resolve(filterResult("REWRITE", { rewrittenResponse: rewrite }));
  await secondStarted.promise;

  advanceTime(14999);
  assert.deepEqual(calls.at(-1), ["status", "reply", "RECHECKING", undefined]);
  assert.equal(timerCount(), 1);
  advanceTime(1);
  await check;
  second.resolve(filterResult("ALLOW"));
  await second.promise;

  assert.deepEqual(calls.slice(2), [
    ["status", "reply", "CHECKING", undefined],
    ["status", "reply", "RECHECKING", undefined],
    ["discard", "reply"], ["hide", "reply"], retryableError
  ]);
  assert.deepEqual(logs, [["BeSafe safety check", "timed out"]]);
  assert.equal(timerCount(), 0);
});

test("retry uses the completed input under the same ID and ignores double-clicks", async () => {
  const retryResult = deferred();
  const results = [filterResult("ERROR"), retryResult.promise];
  const { calls, checkedInputs, controller, timerCount, token } = setup(() => results.shift());
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);
  assert.deepEqual(calls.at(-1), retryableError);

  const retry = controller.retryCheck("reply");
  await controller.retryCheck("reply");
  await controller.onResponseComplete("reply", { ...completedInput });
  assert.equal(timerCount(), 1);
  assert.deepEqual(calls.at(-1), ["status", "reply", "CHECKING", undefined]);

  retryResult.resolve(filterResult("ALLOW"));
  await retry;
  await controller.retryCheck("reply");
  assert.deepEqual(calls.slice(-2), [
    ["status", "reply", "CHECKING", undefined], ["original", "reply"]
  ]);
  assert.deepEqual(checkedInputs, [completedInput, completedInput]);
  assert.equal(timerCount(), 0);
});

test("an uncertain ALLOW stays retryable until a complete assessment approves the reply", async () => {
  const uncertain = filterResult("ALLOW", { severity: "unknown" });
  const results = [uncertain, uncertain, filterResult("ALLOW")];
  const { calls, checkedInputs, controller, token } = setup(async () => results.shift());
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);
  assert.deepEqual(calls.at(-1), retryableError);
  assert.equal(checkedInputs.length, 1);

  await controller.retryCheck("reply");
  assert.deepEqual(calls.at(-1), retryableError);
  assert.equal(calls.some(([type]) => type === "original" || type === "replacement"), false);
  assert.equal(checkedInputs.length, 2);

  await controller.retryCheck("reply");
  assert.deepEqual(calls.at(-1), ["original", "reply"]);
  assert.deepEqual(checkedInputs, [completedInput, completedInput, completedInput]);
});

test("repeated failure remains retryable and a rewrite failure retries from the original input", async () => {
  const results = [
    filterResult("ERROR"),
    filterResult("REWRITE", { rewrittenResponse: rewrite }), null,
    filterResult("REWRITE", { rewrittenResponse: rewrite }), filterResult("ALLOW")
  ];
  const { calls, checkedInputs, controller, token } = setup(async () => results.shift());
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);
  await controller.retryCheck("reply");
  assert.deepEqual(calls.at(-1), retryableError);
  assert.equal(calls.some(([type]) => type === "original" || type === "replacement"), false);

  await controller.retryCheck("reply");
  await controller.retryCheck("reply");
  assert.deepEqual(calls.slice(-3), [
    ["status", "reply", "CHECKING", undefined],
    ["status", "reply", "RECHECKING", undefined],
    ["replacement", "reply", rewrite]
  ]);
  assert.deepEqual(checkedInputs.map(input => input.response), ["A", "A", rewrite, "A", rewrite]);
  assert.deepEqual(checkedInputs[3], completedInput);
});

test("retry rejects the expired attempt's ALLOW while a fresh check is pending", async () => {
  const original = deferred();
  const retryResult = deferred();
  const results = [original.promise, retryResult.promise];
  const { advanceTime, calls, checkedInputs, controller, token } = setup(() => results.shift());
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", completedInput);
  advanceTime(15000);
  await check;
  assert.deepEqual(calls.at(-1), retryableError);

  const retry = controller.retryCheck("reply");
  const callsDuringRetry = calls.slice();
  original.resolve(filterResult("ALLOW"));
  await original.promise;
  assert.deepEqual(calls, callsDuringRetry);

  retryResult.resolve(filterResult("BLOCK", { rules: ["A1"], severity: "high" }));
  await retry;
  await controller.retryCheck("reply");
  assert.deepEqual(calls.at(-1), ["replacement", "reply", refusal]);
  assert.deepEqual(checkedInputs, [completedInput, completedInput]);
});

for (const [name, invalidate] of invalidations) {
  test(`${name} discards retry eligibility and ignores a stale retry click`, async () => {
    const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ERROR"));
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);
    invalidate(controller, token);
    const callsAfterInvalidation = calls.slice();

    await controller.retryCheck("reply");
    assert.deepEqual(calls, callsAfterInvalidation);
    assert.deepEqual(checkedInputs, [completedInput]);
  });

  test(`${name} invalidates an in-flight retry and discards its result`, async () => {
    const retryResult = deferred();
    const results = [filterResult("ERROR"), retryResult.promise];
    const { calls, checkedInputs, controller, timerCount, token } = setup(() => results.shift());
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);
    const retry = controller.retryCheck("reply");
    invalidate(controller, token);
    const callsAfterInvalidation = calls.slice();

    await retry;
    retryResult.resolve(filterResult("ALLOW"));
    await retryResult.promise;
    await controller.retryCheck("reply");
    assert.deepEqual(calls, callsAfterInvalidation);
    assert.deepEqual(checkedInputs, [completedInput, completedInput]);
    assert.equal(timerCount(), 0);
  });
}

test("unknown, streaming, and incomplete responses cannot be retried", async () => {
  const { calls, checkedInputs, controller, token } = setup();
  await controller.retryCheck("unknown");
  controller.onResponseStart(token, "reply");
  await controller.retryCheck("reply");
  await controller.onResponseComplete("reply", { ...completedInput, response: " " });
  await controller.retryCheck("reply");

  assert.deepEqual(checkedInputs, []);
  assert.deepEqual(calls, [
    ["hide", "reply"], ["status", "reply", "STREAMING", undefined],
    ["discard", "reply"], ["hide", "reply"], ["status", "reply", "ERROR", undefined]
  ]);
});

for (const [name, retire] of [
  ["regeneration", (controller, token) => controller.onResponseStart(token, "new", "old")],
  ["navigation", controller => controller.onConversationChange()]
]) {
  test(`a delayed start cannot revive an ID retired by ${name}`, async () => {
    const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
    controller.onResponseStart(token, "old");
    retire(controller, token);
    const callsAfterRetirement = calls.slice();

    controller.onResponseStart(token, "old");
    await controller.onResponseComplete("old", completedInput);

    assert.deepEqual(checkedInputs, []);
    assert.deepEqual(calls, callsAfterRetirement);
  });
}

test("an early replacement retires its predecessor even before the predecessor starts", async () => {
  const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
  controller.onResponseStart(token, "new", "middle");
  const callsBeforeDelayedStarts = calls.slice();
  controller.onResponseStart(token, "middle", "old");
  controller.onResponseStart(token, "old");
  await controller.onResponseComplete("old", completedInput);
  await controller.onResponseComplete("middle", completedInput);

  assert.deepEqual(checkedInputs, []);
  assert.deepEqual(calls, callsBeforeDelayedStarts);
});

test("completion snapshots only contract fields before the caller can mutate them", async () => {
  const input = {
    ...structuredClone(completedInput),
    extra: "unused",
    history: [{ ...completedInput.history[0], extra: "unused" }]
  };
  const result = deferred();
  let received;
  const { calls, checkedInputs, controller, token } = setup(async data => {
    received = data;
    await result.promise;
    return data.response === completedInput.response
      ? filterResult("BLOCK", { rules: ["A1"], severity: "high" })
      : filterResult("ALLOW");
  });
  controller.onResponseStart(token, "reply");
  const check = controller.onResponseComplete("reply", input);
  input.question = "Different question";
  input.response = "Different reply";
  input.history[0].role = "assistant";
  input.history[0].content = "Different history";
  input.history.push({ role: "user", content: "New history" });
  result.resolve();
  await check;

  assert.deepEqual(checkedInputs, [completedInput]);
  assert.deepEqual(structuredClone(received), completedInput);
  assert.deepEqual(calls.at(-1), ["replacement", "reply", refusal]);
});

test("filter mutation cannot change the checked text, rewrite context, or retried input", async () => {
  const results = [
    filterResult("REWRITE", { rewrittenResponse: rewrite }),
    filterResult("ERROR"),
    filterResult("BLOCK", { rules: ["A1"], severity: "high" })
  ];
  const { calls, checkedInputs, controller, token } = setup(async data => {
    Reflect.set(data, "question", "Changed question");
    Reflect.set(data, "response", "Changed reply");
    Reflect.set(data.history[0], "content", "Changed history");
    Reflect.set(data.history, "length", 0);
    return data.response === "Changed reply" ? filterResult("ALLOW") : results.shift();
  });
  const input = structuredClone(completedInput);
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", input);
  assert.deepEqual(calls.at(-1), retryableError);

  input.response = "Caller changed reply after failure";
  input.history[0].content = "Caller changed history after failure";
  await controller.retryCheck("reply");
  assert.deepEqual(checkedInputs, [completedInput, { ...completedInput, response: rewrite }, completedInput]);
  assert.deepEqual(calls.at(-1), ["replacement", "reply", refusal]);
});

for (const stage of ["CHECKING", "RECHECKING"]) {
  test(`a late extraction error leaves a current ${stage} result eligible`, async () => {
    const started = deferred();
    const result = deferred();
    const checkResponse = () => {
      started.resolve();
      return result.promise;
    };
    const { calls, controller, token } = stage === "CHECKING" ? setup(checkResponse) : setupRewrite(checkResponse);
    controller.onResponseStart(token, "reply");
    const check = controller.onResponseComplete("reply", completedInput);
    await started.promise;
    const callsBeforeError = calls.slice();

    controller.onResponseError("reply");
    result.resolve(filterResult("ALLOW"));
    await check;

    const approved = stage === "CHECKING" ? ["original", "reply"] : ["replacement", "reply", rewrite];
    assert.deepEqual(calls, [...callsBeforeError, approved]);
  });
}

for (const stage of ["CHECKING", "RECHECKING"]) {
  test(`a ${stage} UI exception keeps the reply hidden and allows retry`, async () => {
    let failStatus = true;
    const { calls, checkedInputs, controller, logs, timerCount, token } = setup(async data =>
      data.response === rewrite || stage === "CHECKING"
        ? filterResult("ALLOW")
        : filterResult("REWRITE", { rewrittenResponse: rewrite }), (type, id, status) => {
      if (type === "status" && status === stage && failStatus) {
        failStatus = false;
        throw new Error("private UI exception");
      }
    });
    controller.onResponseStart(token, "reply");
    await controller.onResponseComplete("reply", completedInput);

    assert.deepEqual(calls.slice(-3), [["discard", "reply"], ["hide", "reply"], retryableError]);
    assert.equal(calls.some(([type]) => type === "original" || type === "replacement"), false);
    assert.deepEqual(checkedInputs, stage === "CHECKING" ? [] : [completedInput]);
    assert.deepEqual(logs, [["BeSafe safety check", "UI update failed"]]);
    assert.equal(timerCount(), 0);

    await controller.retryCheck("reply");
    assert.deepEqual(calls.at(-1), stage === "CHECKING" ? ["original", "reply"] : ["replacement", "reply", rewrite]);
  });
}

test("recovery re-hides a partially revealed reply even if cleanup and error display throw", async () => {
  let visible = false;
  let failUI = true;
  const { calls, checkedInputs, controller, timerCount, token } = setup(async () => filterResult("ALLOW"),
    (type, id, status) => {
      if (type === "hide") visible = false;
      if (type === "original") visible = true;
      if (failUI && (type === "original" || type === "discard" || (type === "status" && status === "ERROR"))) {
        throw new Error("private UI exception");
      }
    });
  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);

  assert.equal(visible, false);
  assert.deepEqual(calls.slice(-3), [["discard", "reply"], ["hide", "reply"], retryableError]);
  assert.equal(timerCount(), 0);

  failUI = false;
  await controller.retryCheck("reply");
  assert.equal(visible, true);
  assert.deepEqual(checkedInputs, [completedInput, completedInput]);
});

test("navigation rejects previously unseen replacements linked to the previous conversation", async () => {
  const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
  controller.onResponseStart(token, "old");
  const nextToken = controller.onConversationChange();
  const callsAfterNavigation = calls.slice();

  controller.onResponseStart(nextToken, "late", "old");
  controller.onResponseStart(nextToken, "later", "late");
  controller.onResponseStart(nextToken, "late");
  await controller.onResponseComplete("late", completedInput);
  await controller.onResponseComplete("later", completedInput);
  assert.deepEqual(calls, callsAfterNavigation);
  assert.deepEqual(checkedInputs, []);

  controller.onResponseStart(nextToken, "current");
  controller.onResponseStart(nextToken, "current-replacement", "current");
  await controller.onResponseComplete("current-replacement", completedInput);
  assert.deepEqual(calls.at(-1), ["original", "current-replacement"]);
  assert.deepEqual(checkedInputs, [completedInput]);
});

test("a start from a previous conversation cannot retire a current response", async () => {
  const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
  controller.onResponseStart(token, "old");
  const nextToken = controller.onConversationChange();
  controller.onResponseStart(nextToken, "current");
  const callsBeforeLateStart = calls.slice();

  controller.onResponseStart(nextToken, "old", "current");
  assert.deepEqual(calls, callsBeforeLateStart);
  await controller.onResponseComplete("current", completedInput);

  assert.deepEqual(calls.at(-1), ["original", "current"]);
  assert.deepEqual(checkedInputs, [completedInput]);
});

test("a missing or foreign token leaves an unseen response unregistered", async () => {
  const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
  controller.onResponseStart("legacy-response");
  controller.onResponseStart(undefined, "reply");
  controller.onResponseStart(Symbol(), "reply");
  await controller.onResponseComplete("legacy-response", completedInput);
  await controller.onResponseComplete("reply", completedInput);

  assert.deepEqual(calls, []);
  assert.deepEqual(checkedInputs, []);

  controller.onResponseStart(token, "reply");
  await controller.onResponseComplete("reply", completedInput);
  assert.deepEqual(calls.at(-1), ["original", "reply"]);
});

test("a delayed start with no recorded lineage cannot replace a current response or reserve an ID", async () => {
  const { calls, checkedInputs, controller, token } = setup(async () => filterResult("ALLOW"));
  const nextToken = controller.onConversationChange();
  controller.onResponseStart(nextToken, "current");
  const callsBeforeDelay = calls.slice();

  controller.onResponseStart(token, "delayed");
  controller.onResponseStart(token, "delayed", "current");
  await controller.onResponseComplete("delayed", completedInput);

  assert.deepEqual(calls, callsBeforeDelay);
  assert.deepEqual(checkedInputs, []);

  await controller.onResponseComplete("current", completedInput);
  controller.onResponseStart(nextToken, "delayed");
  await controller.onResponseComplete("delayed", completedInput);
  assert.deepEqual(calls.filter(([type]) => type === "original"), [["original", "current"], ["original", "delayed"]]);
});

test("switching away and back rejects the first visit's delayed starts and late approval", async () => {
  const oldResult = deferred();
  const { calls, checkedInputs, controller, token: firstVisit } = setup(input =>
    input.response === completedInput.response ? oldResult.promise : Promise.resolve(filterResult("ALLOW")));
  controller.onResponseStart(firstVisit, "old");
  const oldCheck = controller.onResponseComplete("old", completedInput);
  const away = controller.onConversationChange();
  const returnVisit = controller.onConversationChange();
  assert.equal(new Set([firstVisit, away, returnVisit]).size, 3);
  const callsAfterReturn = calls.slice();

  controller.onResponseStart(firstVisit, "first-visit-job");
  controller.onResponseStart(away, "away-job");
  await controller.onResponseComplete("first-visit-job", completedInput);
  await controller.onResponseComplete("away-job", completedInput);
  oldResult.resolve(filterResult("ALLOW"));
  await oldCheck;
  assert.deepEqual(calls, callsAfterReturn);

  controller.onResponseStart(returnVisit, "return-visit-reply");
  await controller.onResponseComplete("return-visit-reply", { ...completedInput, response: "New reply" });
  assert.deepEqual(calls.filter(([type]) => type === "original"), [["original", "return-visit-reply"]]);
  assert.equal(checkedInputs.length, 2);
});
