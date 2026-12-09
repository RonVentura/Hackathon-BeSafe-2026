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
    if (response?.status !== "STREAMING" && response?.status !== "CHECKING" &&
        response?.status !== "RECHECKING") return;

    response.status = status;
    response.stopCheck?.();
    ui.discardResponse(responseId);
    ui.hideResponse(responseId);
    ui.showStatus(responseId, status);
  }

  function validateResult(result) {
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;

    const { action, rules, severity, reason, rewrittenResponse } = result;
    if (!["ALLOW", "BLOCK", "REWRITE", "ERROR"].includes(action) ||
        !Array.isArray(rules) || !Array.from(rules).every(rule => typeof rule === "string") ||
        !["none", "low", "medium", "high", "unknown"].includes(severity) ||
        typeof reason !== "string" ||
        (rewrittenResponse !== null && typeof rewrittenResponse !== "string")) return null;

    if (action === "REWRITE" && !rewrittenResponse?.trim()) return null;
    return { action, rewrittenResponse };
  }

  async function runCheck(response, data) {
    const deadline = performance.now() + checkTimeoutMs;
    let timeout;
    const deadlineOrInvalidation = new Promise(resolve => {
      response.stopCheck = () => resolve(interrupted);
      timeout = setTimeout(response.stopCheck, checkTimeoutMs);
    });

    let result;
    let decision;
    let error = "invalid result";
    try {
      result = await Promise.race([safetyFilter.checkResponse(data), deadlineOrInvalidation]);
      if (result !== interrupted) decision = validateResult(result);
    } catch {
      error = "filter failed";
    } finally {
      clearTimeout(timeout);
      delete response.stopCheck;
    }

    if (result === interrupted || performance.now() >= deadline) return { error: "timed out" };
    return decision ?? { error };
  }

  function canApplyCheck(responseId, response, status, result) {
    if (conversationResponses.get(responseId) !== response || response.status !== status) return false;

    if (result.error || result.action === "ERROR") {
      console.debug("BeSafe safety check", result.error ?? "filter returned ERROR");
      finishResponse(responseId, "ERROR");
      return false;
    }
    return true;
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
      const firstCheck = await runCheck(response, data);
      if (!canApplyCheck(responseId, response, "CHECKING", firstCheck)) return;

      if (firstCheck.action === "ALLOW") {
        response.status = "ALLOW";
        ui.showOriginalResponse(responseId);
        return;
      }
      if (firstCheck.action === "BLOCK") {
        response.status = "BLOCK";
        ui.showReplacement(responseId, refusal);
        return;
      }

      response.status = "RECHECKING";
      ui.showStatus(responseId, "RECHECKING");
      const rewrite = firstCheck.rewrittenResponse;
      const secondCheck = await runCheck(response, {
        question: data.question,
        response: rewrite,
        history: data.history
      });
      if (!canApplyCheck(responseId, response, "RECHECKING", secondCheck)) return;

      const rewriteApproved = secondCheck.action === "ALLOW";
      response.status = rewriteApproved ? "REPLACED" : "BLOCK";
      ui.showReplacement(responseId, rewriteApproved ? rewrite : refusal);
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
