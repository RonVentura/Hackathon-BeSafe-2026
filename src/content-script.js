(() => {
  let startAdapter;
  if (location.hostname === "chatgpt.com") {
    if (typeof startChatGPTAdapter === "function") startAdapter = startChatGPTAdapter;
  } else if (location.hostname === "gemini.google.com") {
    if (typeof startGeminiAdapter === "function") startAdapter = startGeminiAdapter;
  } else if (typeof startSyntheticAdapter === "function" && typeof isSyntheticDemoPage === "function" && isSyntheticDemoPage()) {
    startAdapter = startSyntheticAdapter;
  } else {
    return;
  }

  if (!startAdapter) {
    console.debug("BeSafe startup", "platform adapter unavailable");
    return;
  }
  if (typeof createResponseView !== "function" || typeof protectOriginalApprovals !== "function" ||
      typeof createResponseController !== "function" ||
      typeof mockSafetyFilter === "undefined" || typeof mockSafetyFilter?.checkResponse !== "function") {
    console.debug("BeSafe startup", "shared dependency unavailable");
    return;
  }

  let controller;
  try {
    const ui = protectOriginalApprovals(createResponseView({
      retryCheck(responseId) {
        return controller.retryCheck(responseId);
      }
    }));
    controller = createResponseController({ ui, safetyFilter: mockSafetyFilter });
    const initialConversationToken = controller.onConversationChange();
    startAdapter(controller, initialConversationToken);
  } catch {
    controller?.onConversationChange();
    console.debug("BeSafe startup", "initialization failed");
  }
})();
