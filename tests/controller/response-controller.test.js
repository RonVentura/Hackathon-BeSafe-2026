"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const filename = path.resolve(__dirname, "../../src/response-controller.js");
const source = fs.readFileSync(filename, "utf8");
const createResponseController = vm.runInNewContext(`${source}\ncreateResponseController;`, { filename });

function setup() {
  const calls = [];
  const ui = {
    hideResponse: id => calls.push(["hide", id]),
    showStatus: (id, status, options) => calls.push(["status", id, status, options]),
    discardResponse: id => calls.push(["discard", id]),
    showOriginalResponse: () => assert.fail("lifecycle must keep the original hidden"),
    showReplacement: () => assert.fail("lifecycle must keep replacements hidden")
  };
  const safetyFilter = {
    checkResponse: () => assert.fail("lifecycle must leave filter calls to the check stage")
  };
  return { calls, controller: createResponseController({ ui, safetyFilter }) };
}

test("start hides the response before showing STREAMING and ignores a duplicate start", () => {
  const { calls, controller } = setup();
  controller.onResponseStart("reply");
  controller.onResponseStart("reply");

  assert.deepEqual(calls, [
    ["hide", "reply"],
    ["status", "reply", "STREAMING", undefined]
  ]);
});

test("cancellation discards queued UI before hiding and showing CANCELLED", async () => {
  const { calls, controller } = setup();
  controller.onResponseStart("reply");
  calls.length = 0;

  controller.onResponseCancelled("reply");
  controller.onResponseCancelled("reply");
  controller.onResponseError("reply");
  await controller.onResponseComplete("reply", { question: "Q", response: "A", history: [] });

  assert.deepEqual(calls, [
    ["discard", "reply"],
    ["hide", "reply"],
    ["status", "reply", "CANCELLED", undefined]
  ]);
});

test("extraction error stays hidden and offers no retry", async () => {
  const { calls, controller } = setup();
  controller.onResponseStart("reply");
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
  const { calls, controller } = setup();
  controller.onResponseStart("old");
  controller.onResponseStart("other");
  calls.length = 0;

  controller.onResponseStart("new", "old");
  controller.onResponseCancelled("old");
  controller.onResponseError("old");
  await controller.onResponseComplete("old", { question: "Q", response: "A", history: [] });
  controller.onConversationChange();

  assert.deepEqual(calls, [
    ["discard", "old"],
    ["hide", "new"],
    ["status", "new", "STREAMING", undefined],
    ["discard", "other"],
    ["discard", "new"]
  ]);
});

test("conversation change discards both active and terminal UI and ignores the previous events", async () => {
  const { calls, controller } = setup();
  controller.onResponseStart("active");
  controller.onResponseStart("cancelled");
  controller.onResponseCancelled("cancelled");
  calls.length = 0;

  controller.onConversationChange();
  controller.onConversationChange();
  controller.onResponseCancelled("active");
  controller.onResponseError("cancelled");
  await controller.onResponseComplete("active", { question: "Q", response: "A", history: [] });
  controller.onResponseStart("next");

  assert.deepEqual(calls, [
    ["discard", "active"],
    ["discard", "cancelled"],
    ["hide", "next"],
    ["status", "next", "STREAMING", undefined]
  ]);
});

test("completion keeps the response hidden and leaves its UI eligible for cleanup", async () => {
  const { calls, controller } = setup();
  controller.onResponseStart("reply");
  calls.length = 0;

  const input = { question: "Q", response: "A", history: [] };
  await controller.onResponseComplete("reply", input);
  await controller.onResponseComplete("reply", input);
  controller.onConversationChange();

  assert.deepEqual(calls, [["discard", "reply"]]);
});
