/**
 * @param {{ ui: ResponseUI, safetyFilter: SafetyFilter }} dependencies
 * @returns {ResponseController}
 */
function createResponseController(dependencies) {
  const { ui } = dependencies;
  let conversationResponses = new Map();

  function finishResponse(responseId, status) {
    const previousStatus = conversationResponses.get(responseId);
    if (previousStatus !== "STREAMING" && previousStatus !== "COMPLETED") return;

    conversationResponses.set(responseId, status);
    ui.discardResponse(responseId);
    ui.hideResponse(responseId);
    ui.showStatus(responseId, status);
  }

  return {
    onResponseStart(responseId, replacesResponseId) {
      if (conversationResponses.has(responseId) || responseId === replacesResponseId) return;

      if (conversationResponses.delete(replacesResponseId)) {
        ui.discardResponse(replacesResponseId);
      }

      conversationResponses.set(responseId, "STREAMING");
      ui.hideResponse(responseId);
      ui.showStatus(responseId, "STREAMING");
    },

    async onResponseComplete(responseId) {
      if (conversationResponses.get(responseId) === "STREAMING") {
        // Keep only lifecycle state until safety checks are wired.
        conversationResponses.set(responseId, "COMPLETED");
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
      for (const responseId of previousResponses.keys()) {
        ui.discardResponse(responseId);
      }
    },

    async retryCheck() {
      // Retry is reserved for the safety-check lifecycle.
    }
  };
}
