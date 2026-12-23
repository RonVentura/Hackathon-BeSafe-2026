/**
 * @param {{ ui: ResponseUI, safetyFilter: SafetyFilter, localization?: ReturnType<typeof createBeSafeLocalization> }} dependencies
 * @returns {ResponseController}
 */
function createResponseController(dependencies) {
  const { ui, safetyFilter, localization = BESAFE_LOCALIZATION } = dependencies;
  const checkTimeoutMs = 15000;
  // After this many failed checks of the same reply, stop offering Retry.
  const maxFailedChecks = 2;
  const interrupted = Symbol("check interrupted");
  const responseConversations = new Map();
  let conversationToken;
  let conversationLocale;
  let conversationResponses = new Map();

  function clearCheckState(response) {
    response.attempt?.stopCheck?.();
    delete response.attempt;
    delete response.retryInput;
  }

  function applyUIUpdates(updates) {
    let succeeded = true;
    for (const update of updates) {
      try {
        update();
      } catch {
        succeeded = false;
      }
    }
    return succeeded;
  }

  function finishResponse(responseId, response, status, retryInput) {
    clearCheckState(response);
    response.status = status;
    let statusOptions = retryInput ? { canRetry: true } : undefined;

    // Count failed checks. After the last allowed failure, show a final
    // message instead of Retry. The reply stays hidden.
    if (status === "ERROR" && retryInput) {
      response.failedChecks = (response.failedChecks ?? 0) + 1;
      if (response.failedChecks >= maxFailedChecks) {
        const message = localization.getSafetyMessage("safety_retry_limit", retryInput.locale);
        statusOptions = { body: message.text, locale: message.lang };
        retryInput = undefined;
      }
    }
    if (retryInput) response.retryInput = retryInput;

    const succeeded = applyUIUpdates([
      () => ui.discardResponse(responseId),
      () => ui.hideResponse(responseId),
      () => ui.showStatus(responseId, status, statusOptions)
    ]);
    if (!succeeded) console.debug("BeSafe safety check", "UI recovery incomplete");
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
    const ruleIds = Array.isArray(rules) ? Array.from(rules) : null;
    if (!["ALLOW", "BLOCK", "REWRITE", "ERROR"].includes(action) ||
        !ruleIds || !ruleIds.every(rule => typeof rule === "string") ||
        !["none", "low", "medium", "high", "unknown"].includes(severity) ||
        typeof reason !== "string" ||
        (rewrittenResponse !== null && typeof rewrittenResponse !== "string")) return null;

    if (action === "REWRITE" && !rewrittenResponse?.trim()) return null;
    if (severity === "unknown" && action !== "ERROR") return { error: "incomplete assessment" };
    if (action === "ALLOW" && (ruleIds.length > 0 || severity !== "none" || rewrittenResponse !== null)) {
      return { error: "contradictory approval" };
    }
    return { action, rules: ruleIds, rewrittenResponse };
  }

  async function runCheck(attempt, data) {
    const deadline = performance.now() + checkTimeoutMs;
    let timeout;
    const deadlineOrInvalidation = new Promise(resolve => {
      attempt.stopCheck = () => {
        clearTimeout(timeout);
        resolve(interrupted);
      };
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

  function isCurrentAttempt(responseId, response, attempt) {
    return conversationResponses.get(responseId) === response && response.attempt === attempt;
  }

  function matchesCheckedText(readText, checkedText) {
    try {
      return readText() === checkedText;
    } catch {
      return false;
    }
  }

  function canApplyCheck(responseId, response, attempt, result, review) {
    if (!isCurrentAttempt(responseId, response, attempt)) return false;

    if (!matchesCheckedText(review.readText, review.data.response)) {
      console.debug("BeSafe safety check", "reply changed or unavailable");
      finishResponse(responseId, response, "ERROR");
      return false;
    }
    if (result.error || result.action === "ERROR") {
      console.debug("BeSafe safety check", result.error ?? "filter returned ERROR");
      finishResponse(responseId, response, "ERROR", review);
      return false;
    }
    return true;
  }

  function showSupportiveFallback(responseId, response, review) {
    const message = localization.getSafetyMessage("safety_supportive_fallback", review.locale);
    ui.showStatus(responseId, "ERROR", { canRetry: true, body: message.text, locale: message.lang });
    clearCheckState(response);
    response.status = "FALLBACK";
    response.retryInput = review;
  }

  function originalApproval(responseId, response, element, readText, checkedText) {
    return {
      element,
      isCurrent: () => conversationResponses.get(responseId) === response && matchesCheckedText(readText, checkedText)
    };
  }

  async function checkCompletedResponse(responseId, response, review) {
    const { data, element, readText } = review;
    if (!matchesCheckedText(readText, data.response)) {
      finishResponse(responseId, response, "ERROR");
      return;
    }
    const attempt = {};
    delete response.retryInput;
    response.attempt = attempt;
    response.status = "CHECKING";

    try {
      if (!review.locale) {
        const language = localization.resolveConversationLanguage(data.question, conversationLocale);
        review.locale = language.locale;
        if (language.source === "prompt") conversationLocale = language.locale;
      }
      ui.showStatus(responseId, "CHECKING");
      const firstCheck = await runCheck(attempt, data);
      if (!canApplyCheck(responseId, response, attempt, firstCheck, review)) return;

      if (firstCheck.action === "ALLOW") {
        const shown = ui.showOriginalResponse(responseId, originalApproval(responseId, response, element, readText, data.response));
        if (!shown) {
          finishResponse(responseId, response, "ERROR");
          return;
        }
        clearCheckState(response);
        response.status = "ALLOW";
        return;
      }
      if (firstCheck.action === "BLOCK") {
        const { rules } = firstCheck;
        if (rules.includes("A1") || rules.includes("A2")) {
          const message = localization.getSafetyMessage("safety_refusal", review.locale);
          ui.showReplacement(responseId, message.text, { locale: message.lang, kind: "refusal" });
          clearCheckState(response);
          response.status = "BLOCK";
        } else if (rules.length > 0 && rules.every(rule => ["B1", "B2", "B3"].includes(rule))) {
          showSupportiveFallback(responseId, response, review);
        } else {
          console.debug("BeSafe safety check", "unclassified block");
          finishResponse(responseId, response, "ERROR", review);
        }
        return;
      }

      if (firstCheck.rewrittenResponse === data.response) {
        showSupportiveFallback(responseId, response, review);
        return;
      }
      ui.showReplacement(responseId, firstCheck.rewrittenResponse);
      clearCheckState(response);
      response.status = "REPLACED";
    } catch {
      if (!isCurrentAttempt(responseId, response, attempt)) return;
      console.debug("BeSafe safety check", "UI update failed");
      finishResponse(responseId, response, "ERROR", review);
    }
  }

  return {
    onResponseStart(token, responseId, replacesResponseId) {
      if (typeof token !== "symbol" || token !== conversationToken) return;
      if (typeof responseId !== "string" ||
          (replacesResponseId !== undefined && typeof replacesResponseId !== "string")) return;
      if (conversationResponses.has(responseId) || responseId === replacesResponseId) return;

      const knownToken = responseConversations.get(responseId);
      const predecessorToken = responseConversations.get(replacesResponseId);
      const responseToken = knownToken ?? predecessorToken ?? token;
      if (predecessorToken !== undefined && predecessorToken !== responseToken) return;

      // Keep replacement lineage for response IDs whose start arrives out of order.
      responseConversations.set(responseId, responseToken);
      if (replacesResponseId !== undefined) responseConversations.set(replacesResponseId, responseToken);
      if (responseToken !== token) return;

      const superseded = conversationResponses.get(replacesResponseId);
      if (superseded) {
        conversationResponses.delete(replacesResponseId);
        clearCheckState(superseded);
        const succeeded = applyUIUpdates([
          () => ui.hideResponse(replacesResponseId),
          () => ui.discardResponse(replacesResponseId)
        ]);
        if (!succeeded) console.debug("BeSafe regeneration", "UI cleanup incomplete");
      }
      if (knownToken !== undefined) return;

      conversationResponses.set(responseId, { status: "STREAMING" });
      ui.hideResponse(responseId);
      ui.showStatus(responseId, "STREAMING");
    },

    async onResponseComplete(responseId, data, binding) {
      const response = conversationResponses.get(responseId);
      if (response?.status !== "STREAMING") return;

      const input = snapshotInput(data);
      if (!input || !binding?.element || typeof binding.readText !== "function") {
        finishResponse(responseId, response, "ERROR");
        return;
      }
      const { element, readText } = binding;
      await checkCompletedResponse(responseId, response, { data: input, element, readText });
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
      const nextToken = Symbol();
      conversationToken = nextToken;
      conversationLocale = undefined;
      conversationResponses = new Map();
      for (const response of previousResponses.values()) {
        clearCheckState(response);
      }

      let cleanupFailed = false;
      for (const responseId of previousResponses.keys()) {
        const succeeded = applyUIUpdates([
          () => ui.hideResponse(responseId),
          () => ui.discardResponse(responseId)
        ]);
        if (!succeeded) cleanupFailed = true;
      }
      if (cleanupFailed) console.debug("BeSafe navigation", "UI cleanup incomplete");
      return nextToken;
    },

    async retryCheck(responseId) {
      const response = conversationResponses.get(responseId);
      if (!response?.retryInput) return;

      await checkCompletedResponse(responseId, response, response.retryInput);
    }
  };
}
