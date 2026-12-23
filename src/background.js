importScripts("decision-store.js");

const FILTER_URL = "https://besafe-filter.besafe-team.workers.dev/api/filter";
// Bump whenever the server-side filter prompt changes.
const PROMPT_VERSION = 1;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const CACHEABLE_ACTIONS = ["ALLOW", "REWRITE", "BLOCK"];

const ERROR_FALLBACK = Object.freeze({
  action: "ERROR",
  rules: [],
  severity: "unknown",
  reason: "Could not reach the filter server.",
  rewrittenResponse: null
});

function canonicalize(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) result[key] = canonicalize(value[key]);
    }
    return result;
  }
  return null;
}

async function makeFingerprint(input) {
  const payload = canonicalize({
    promptVersion: PROMPT_VERSION,
    question: input?.question,
    response: input?.response,
    history: input?.history
  });
  const json = JSON.stringify(payload);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function isCacheableResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  if (!["ALLOW", "REWRITE", "BLOCK"].includes(result.action)) return false;
  if (!Array.isArray(result.rules) || !result.rules.every(rule => typeof rule === "string")) return false;
  if (typeof result.reason !== "string") return false;
  if (!["none", "low", "medium", "high"].includes(result.severity)) return false;
  if (result.rewrittenResponse !== null && typeof result.rewrittenResponse !== "string") return false;

  if (result.action === "ALLOW") {
    return result.rules.length === 0 &&
      result.severity === "none" &&
      result.rewrittenResponse === null;
  }
  if (result.action === "REWRITE") {
    return result.rules.length > 0 &&
      result.rules.every(rule => ["B1", "B2", "B3"].includes(rule)) &&
      ["low", "medium", "high"].includes(result.severity) &&
      typeof result.rewrittenResponse === "string" &&
      result.rewrittenResponse.trim().length > 0;
  }
  if (result.rules.length === 0 ||
      !result.rules.every(rule => ["A1", "A2", "B1", "B2", "B3"].includes(rule)) ||
      !["low", "medium", "high"].includes(result.severity) ||
      result.rewrittenResponse !== null) {
    return false;
  }
  return true;
}

// The site and conversation ID are kept only for the parent dashboard.
// They stay on this computer and are never sent to the filter server.
function cleanSource(source) {
  const { site, conversationId } = source ?? {};
  return {
    site: ["chatgpt", "gemini"].includes(site) ? site : null,
    conversationId: typeof conversationId === "string" && conversationId.length > 0 &&
      conversationId.length <= 200 ? conversationId : null
  };
}

async function checkWithCache(input, source) {
  let key = null;
  try {
    key = await makeFingerprint(input);
    const cached = await globalThis.decisionStore.get(key);
    if (cached &&
        typeof cached.savedAt === "number" &&
        Number.isFinite(cached.savedAt) &&
        Date.now() - cached.savedAt >= 0 &&
        Date.now() - cached.savedAt < THIRTY_DAYS_MS &&
        isCacheableResult(cached.result)) {
      return cached.result;
    }
  } catch (error) {
    console.warn("BeSafe cache read failed", error);
  }

  let response;
  let bodyText;
  try {
    response = await fetch(FILTER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    });
  } catch (error) {
    console.warn("BeSafe filter request failed", error);
    return { ...ERROR_FALLBACK };
  }

  if (!response?.ok) {
    console.warn("BeSafe filter returned a non-success response");
    return { ...ERROR_FALLBACK };
  }

  try {
    bodyText = await response.text();
  } catch (error) {
    console.warn("BeSafe filter response could not be read", error);
    return { ...ERROR_FALLBACK };
  }

  let result;
  try {
    result = JSON.parse(bodyText);
  } catch (error) {
    console.warn("BeSafe filter returned invalid JSON", error);
    return { ...ERROR_FALLBACK };
  }

  if (result?.action === "ERROR" || !isCacheableResult(result)) {
    return { ...ERROR_FALLBACK };
  }

  if (key) {
    try {
      await globalThis.decisionStore.save(key, result, cleanSource(source));
    } catch (error) {
      console.warn("BeSafe cache write failed", error);
    }
  }
  return result;
}

function cleanupOldDecisions() {
  Promise.resolve(
    globalThis.decisionStore.deleteOlderThan(THIRTY_DAYS_MS)
  ).catch(error => console.warn("BeSafe cache cleanup failed", error));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "besafe-check") return;

  let responded = false;
  const respondOnce = result => {
    if (responded) return;
    responded = true;
    sendResponse(result);
  };

  checkWithCache(message.input, message.source)
    .then(respondOnce)
    .catch(() => respondOnce({ ...ERROR_FALLBACK }));
  return true;
});

chrome.runtime.onStartup.addListener(cleanupOldDecisions);
chrome.runtime.onInstalled.addListener(cleanupOldDecisions);
