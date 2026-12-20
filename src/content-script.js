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

  function showBanner(active) {
    if (typeof showBeSafeBanner === "function") showBeSafeBanner(active);
  }

  if (!startAdapter) {
    console.debug("BeSafe startup", "platform adapter unavailable");
    showBanner(false);
    return;
  }
  if (typeof showBeSafeBanner !== "function" ||
      typeof createResponseView !== "function" || typeof protectOriginalApprovals !== "function" ||
      typeof createResponseController !== "function" ||
      typeof remoteSafetyFilter === "undefined" || typeof remoteSafetyFilter?.checkResponse !== "function") {
    console.debug("BeSafe startup", "shared dependency unavailable");
    showBanner(false);
    return;
  }

  let controller;
  try {
    const ui = protectOriginalApprovals(createResponseView({
      retryCheck(responseId) {
        return controller.retryCheck(responseId);
      }
    }));
    controller = createResponseController({ ui, safetyFilter: remoteSafetyFilter });
    const initialConversationToken = controller.onConversationChange();
    startAdapter(controller, initialConversationToken);
  } catch {
    controller?.onConversationChange();
    console.debug("BeSafe startup", "initialization failed");
    showBanner(false);
    return;
  }
  showBanner(true);
})();
