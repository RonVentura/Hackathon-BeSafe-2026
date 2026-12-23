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
      typeof BESAFE_CONFIG === "undefined" ||
      typeof remoteSafetyFilter === "undefined" || typeof remoteSafetyFilter?.checkResponse !== "function") {
    console.debug("BeSafe startup", "shared dependency unavailable");
    showBanner(false);
    return;
  }

  let controller;
  try {
    let ui;
    function setHiddenMode(enabled) {
      const nextMode = enabled === true;
      if (BESAFE_CONFIG.hiddenMode === nextMode) return;
      BESAFE_CONFIG.hiddenMode = nextMode;
      ui?.setHiddenMode?.(BESAFE_CONFIG.hiddenMode);
    }

    ui = protectOriginalApprovals(createResponseView({
      retryCheck(responseId) {
        return controller.retryCheck(responseId);
      }
    }, BESAFE_CONFIG));
    controller = createResponseController({ ui, safetyFilter: remoteSafetyFilter });
    const initialConversationToken = controller.onConversationChange();
    startAdapter(controller, initialConversationToken);

    const extensionApi = globalThis.chrome;
    if (extensionApi?.storage?.local) {
      extensionApi.storage.local.get({ hiddenMode: true }, settings => {
        if (extensionApi.runtime?.lastError) {
          console.debug("BeSafe settings", "could not load mode");
          return;
        }
        setHiddenMode(typeof settings.hiddenMode === "boolean" ? settings.hiddenMode : true);
      });
      extensionApi.storage.onChanged?.addListener((changes, areaName) => {
        if (areaName === "local" && changes.hiddenMode) {
          const value = changes.hiddenMode.newValue;
          setHiddenMode(typeof value === "boolean" ? value : true);
        }
      });
    }

    extensionApi?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
      if (message?.type !== "BESAFE_SET_HIDDEN_MODE") return false;
      setHiddenMode(message.hiddenMode);
      sendResponse({ ok: true });
      return false;
    });
  } catch {
    controller?.onConversationChange();
    console.debug("BeSafe startup", "initialization failed");
    showBanner(false);
    return;
  }
  showBanner(true);
})();