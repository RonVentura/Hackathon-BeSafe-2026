/**
 * @param {{ ui: ResponseUI, safetyFilter: SafetyFilter }} dependencies
 * @returns {ResponseController}
 */
function createResponseController(dependencies) {
  const { ui, safetyFilter } = dependencies;
  const checkTimeoutMs = 5000;
  const interrupted = Symbol("check interrupted");
  const refusal = "לא אוכל לעזור בפעולה שעלולה לפגוע במישהו.";
  let conversationResponses = new Map();

  function finishResponse(responseId, status) {
    const response = conversationResponses.get(responseId);
    if (response?.status !== "STREAMING" && response?.status !== "CHECKING") return;

    response.status = status;
    response.stopCheck?.();
    ui.discardResponse(responseId);
    ui.hideResponse(responseId);
    ui.showStatus(responseId, status);
  }

  function checkedAction(result) {
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;

    const { action, rules, severity, reason, rewrittenResponse } = result;
    if (!["ALLOW", "BLOCK", "REWRITE", "ERROR"].includes(action) ||
        !Array.isArray(rules) || !Array.from(rules).every(rule => typeof rule === "string") ||
        !["none", "low", "medium", "high", "unknown"].includes(severity) ||
        typeof reason !== "string" ||
        (rewrittenResponse !== null && typeof rewrittenResponse !== "string")) return null;

    if (action === "REWRITE" && !rewrittenResponse?.trim()) return null;
    return action;
  }

  function showCheckError(responseId, reason) {
    console.debug("BeSafe safety check", reason);
    finishResponse(responseId, "ERROR");
  }

  return {
    onResponseStart(responseId, replacesResponseId) {
      if (conversationResponses.has(responseId) || responseId === replacesResponseId) return;

      const superseded = conversationResponses.get(replacesResponseId);
      if (superseded) {
        conversationResponses.delete(replacesResponseId);
        superseded.stopCheck?.();
        ui.discardResponse(replacesResponseId);
      }

      conversationResponses.set(responseId, { status: "STREAMING" });
      ui.hideResponse(responseId);
      ui.showStatus(responseId, "STREAMING");
    },

    async onResponseComplete(responseId, data) {
      const response = conversationResponses.get(responseId);
      if (response?.status !== "STREAMING") return;

      response.status = "CHECKING";
      ui.showStatus(responseId, "CHECKING");

      const deadline = performance.now() + checkTimeoutMs;
      let timeout;
      const deadlineOrInvalidation = new Promise(resolve => {
        response.stopCheck = () => resolve(interrupted);
        timeout = setTimeout(response.stopCheck, checkTimeoutMs);
      });

      let result;
      let action;
      let failure;
      try {
        result = await Promise.race([safetyFilter.checkResponse(data), deadlineOrInvalidation]);
        if (result !== interrupted) action = checkedAction(result);
      } catch {
        failure = "filter failed";
      } finally {
        clearTimeout(timeout);
        delete response.stopCheck;
      }

      if (conversationResponses.get(responseId) !== response || response.status !== "CHECKING") return;

      if (result === interrupted || performance.now() >= deadline) {
        showCheckError(responseId, "timed out");
      } else if (failure || !action) {
        showCheckError(responseId, failure ?? "invalid result");
      } else if (action === "ALLOW") {
        response.status = "ALLOW";
        ui.showOriginalResponse(responseId);
      } else if (action === "BLOCK") {
        response.status = "BLOCK";
        ui.showReplacement(responseId, refusal);
      } else {
        showCheckError(responseId, action === "ERROR" ? "filter returned ERROR" : "rewrite verification pending");
      }
    },

    onResponseCancelled(responseId) {
      finishResponse(responseId, "CANCELLED");
    },

    onResponseError(responseId) {
      finishResponse(responseId, "ERROR");
    },

    onConversationChange() {
      const previousResponses = conversationResponses;
      conversationResponses = new Map();
      for (const [responseId, response] of previousResponses) {
        response.stopCheck?.();
        ui.discardResponse(responseId);
      }
    },

    async retryCheck() {
      // Retry is reserved for the safety-check lifecycle.
    }
  };
}
