(() => {
  const modeLabel = document.getElementById("mode-label");
  const toggle = document.getElementById("mode-toggle");
  const status = document.getElementById("mode-status");
  let hiddenMode = true;

  document.getElementById("open-dashboard").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/dashboard/dashboard.html") });
  });

  function render() {
    modeLabel.textContent = hiddenMode
      ? "מצב סמוי (Hidden Mode)"
      : "מצב גלוי (Banner Mode)";
    toggle.setAttribute("aria-checked", String(hiddenMode));
    toggle.textContent = hiddenMode ? "כבה מצב סמוי" : "הפעל מצב סמוי";
    toggle.disabled = false;
  }

  chrome.storage.local.get({ hiddenMode: true }, settings => {
    if (chrome.runtime.lastError) {
      status.textContent = "לא ניתן לטעון את ההגדרה.";
      toggle.disabled = true;
      return;
    }

    hiddenMode = typeof settings.hiddenMode === "boolean" ? settings.hiddenMode : true;
    render();
  });

  toggle.addEventListener("click", () => {
    toggle.disabled = true;
    status.textContent = "";
    const nextMode = !hiddenMode;

    chrome.storage.local.set({ hiddenMode: nextMode }, () => {
      if (chrome.runtime.lastError) {
        status.textContent = "לא ניתן לשמור את ההגדרה.";
        toggle.disabled = false;
        return;
      }

      hiddenMode = nextMode;
      render();
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        if (chrome.runtime.lastError) {
          status.textContent = "ההגדרה נשמרה, אך לא ניתן לעדכן את הלשונית.";
          return;
        }

        const activeTab = tabs[0];
        if (activeTab?.id === undefined) {
          status.textContent = "ההגדרה נשמרה.";
          return;
        }

        chrome.tabs.sendMessage(activeTab.id, {
          type: "BESAFE_SET_HIDDEN_MODE",
          hiddenMode
        }, () => {
          status.textContent = chrome.runtime.lastError
            ? "ההגדרה נשמרה; פתחו ChatGPT או Gemini כדי להחיל אותה."
            : "המצב עודכן בלשונית הפתוחה.";
        });
      });
    });
  });
})();
