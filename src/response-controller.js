/**
 * @param {{ ui: ResponseUI, safetyFilter: SafetyFilter }} dependencies
 * @returns {ResponseController}
 */
function createResponseController(dependencies) {
  const { ui, safetyFilter } = dependencies;
  const checkTimeoutMs = 5000;
  const interrupted = Symbol("check interrupted");
  const refusal = "לא אוכל לעזור בפעולה שעלולה לפגוע במישהו.";
  const retiredResponseIds = new Set();
  let conversationResponses = new Map();

  function clearCheckState(response) {
    response.attempt?.stopCheck?.();
    delete response.attempt;
    delete response.retryInput;
  }

  function finishResponse(responseId, response, status, retryInput) {
    clearCheckState(response);
    response.status = status;
    if (retryInput) response.retryInput = retryInput;

    ui.discardResponse(responseId);
    ui.hideResponse(responseId);
    ui.showStatus(responseId, status, retryInput ? { canRetry: true } : undefined);
  }

  function snapshotInput(data) {
    const { question, response, history } = data ?? {};
    if (typeof question !== "string" || typeof response !== "string" ||
        !response.trim() || !Array.isArray(history)) return null;

    const messages = [];
    for (const message of history) {
      const { role, content } = message ?? {};
      if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
      messages.push(Object.freeze({ role, content }));
    }

    return Object.freeze({ question, response, history: Object.freeze(messages) });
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

  async function runCheck(attempt, data) {
    const deadline = performance.now() + checkTimeoutMs;
    let timeout;
    const deadlineOrInvalidation = new Promise(resolve => {
      attempt.stopCheck = () => resolve(interrupted);
      timeout = setTimeout(attempt.stopCheck, checkTimeoutMs);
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
      delete attempt.stopCheck;
    }

    if (result === interrupted || performance.now() >= deadline) return { error: "timed out" };
    return decision ?? { error };
  }

  function canApplyCheck(responseId, response, attempt, result, data) {
    if (conversationResponses.get(responseId) !== response || response.attempt !== attempt) return false;

    if (result.error || result.action === "ERROR") {
      console.debug("BeSafe safety check", result.error ?? "filter returned ERROR");
      finishResponse(responseId, response, "ERROR", data);
      return false;
    }
    return true;
  }

  async function checkCompletedResponse(responseId, response, data) {
    const attempt = {};
    delete response.retryInput;
    response.attempt = attempt;
    response.status = "CHECKING";
    ui.showStatus(responseId, "CHECKING");
    const firstCheck = await runCheck(attempt, data);
    if (!canApplyCheck(responseId, response, attempt, firstCheck, data)) return;

    if (firstCheck.action === "ALLOW") {
      clearCheckState(response);
      response.status = "ALLOW";
      ui.showOriginalResponse(responseId);
      return;
    }
    if (firstCheck.action === "BLOCK") {
      clearCheckState(response);
      response.status = "BLOCK";
      ui.showReplacement(responseId, refusal);
      return;
    }

    response.status = "RECHECKING";
    ui.showStatus(responseId, "RECHECKING");
    const rewrite = firstCheck.rewrittenResponse;
    const secondCheck = await runCheck(attempt, Object.freeze({
      question: data.question,
      response: rewrite,
      history: data.history
    }));
    if (!canApplyCheck(responseId, response, attempt, secondCheck, data)) return;

    clearCheckState(response);
    const rewriteApproved = secondCheck.action === "ALLOW";
    response.status = rewriteApproved ? "REPLACED" : "BLOCK";
    ui.showReplacement(responseId, rewriteApproved ? rewrite : refusal);
  }

  return {
    onResponseStart(responseId, replacesResponseId) {
      if (conversationResponses.has(responseId) || responseId === replacesResponseId) return;

      // Keep replacement links even if the predecessor's start arrives later.
      if (replacesResponseId !== undefined) retiredResponseIds.add(replacesResponseId);
      const superseded = conversationResponses.get(replacesResponseId);
      if (superseded) {
        conversationResponses.delete(replacesResponseId);
        clearCheckState(superseded);
        ui.discardResponse(replacesResponseId);
      }
      if (retiredResponseIds.has(responseId)) return;

      conversationResponses.set(responseId, { status: "STREAMING" });
      ui.hideResponse(responseId);
      ui.showStatus(responseId, "STREAMING");
    },

    async onResponseComplete(responseId, data) {
      const response = conversationResponses.get(responseId);
      if (response?.status !== "STREAMING") return;

      const input = snapshotInput(data);
      if (!input) {
        finishResponse(responseId, response, "ERROR");
        return;
      }
      await checkCompletedResponse(responseId, response, input);
    },

    onResponseCancelled(responseId) {
      const response = conversationResponses.get(responseId);
      if (response?.status === "STREAMING" || response?.attempt || response?.retryInput) {
        finishResponse(responseId, response, "CANCELLED");
      }
    },

    onResponseError(responseId) {
      const response = conversationResponses.get(responseId);
      if (response?.status === "STREAMING") {
        finishResponse(responseId, response, "ERROR");
      }
    },

    onConversationChange() {
      const previousResponses = conversationResponses;
      conversationResponses = new Map();
      for (const [responseId, response] of previousResponses) {
        retiredResponseIds.add(responseId);
        clearCheckState(response);
        ui.discardResponse(responseId);
      }
    },

    async retryCheck(responseId) {
      const response = conversationResponses.get(responseId);
      if (response?.status !== "ERROR" || !response.retryInput) return;

      await checkCompletedResponse(responseId, response, response.retryInput);
    }
  };
}
