function showBanner() {
  if (document.getElementById("besafe-banner")) return;

  const colors = [
    "#1e3a8a", 
    "#6d28d9", 
    "#047857", 
    "#0891b2", 
    "#be185d"  
  ];

  let currentIndex = 0;
  try {
    const savedIndex = localStorage.getItem("besafe-color-index");
    if (savedIndex !== null && colors[Number(savedIndex)]) {
      currentIndex = Number(savedIndex);
    }
  } catch (e) {
  }

  const banner = document.createElement("div");
  banner.id = "besafe-banner";
  banner.textContent = "🛡️ BeSafe פעיל – מצב בטוח לילדים";
  banner.title = "לחצו כדי להחליף צבע";

  Object.assign(banner.style, {
    position: "fixed",
    top: "10px",
    left: "50%",
    transform: "translateX(-50%)",
    backgroundColor: colors[currentIndex],
    color: "#ffffff",
    padding: "5px 14px",
    borderRadius: "999px",
    fontSize: "12.5px",
    fontFamily: "system-ui, sans-serif",
    fontWeight: "600",
    boxShadow: "0 2px 8px rgba(0, 0, 0, 0.15)",
    zIndex: "999999",
    direction: "rtl",
    cursor: "pointer",
    userSelect: "none",
    transition: "background-color 0.25s ease"
  });

  banner.addEventListener("click", () => {
    currentIndex = (currentIndex + 1) % colors.length;
    banner.style.backgroundColor = colors[currentIndex];
    try {
      localStorage.setItem("besafe-color-index", currentIndex);
    } catch (e) {}
  });

  document.body.appendChild(banner);
}

showBanner();

const CHATGPT_SELECTOR = "[data-chatgpt-assistant-response]";
const GEMINI_SELECTOR = "model-response";
const BUBBLE_SELECTOR = `${CHATGPT_SELECTOR}, ${GEMINI_SELECTOR}`;
const STREAM_SETTLE_MS = 800;
const debounceTimers = new WeakMap();
const lastSeenText = new WeakMap();

function injectHideStyle() {
  if (document.getElementById("besafe-hide-style")) return;

  const style = document.createElement("style");
  style.id = "besafe-hide-style";
  style.textContent = `
    ${CHATGPT_SELECTOR}:not([data-besafe-approved="true"]),
    ${GEMINI_SELECTOR}:not([data-besafe-approved="true"]) {
      display: none !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

function getExistingCard(messageElement) {
  const next = messageElement.nextElementSibling;
  if (next && next.classList.contains("besafe-card")) {
    return next;
  }
  return null;
}

function removeBeSafeCard(messageElement) {
  const existingCard = getExistingCard(messageElement);
  if (existingCard) {
    existingCard.remove();
  }
}

function hideOriginalElement(messageElement) {
  delete messageElement.dataset.besafeApproved;
  messageElement.style.setProperty("display", "none", "important");
}

function showOriginalElement(messageElement) {
  messageElement.dataset.besafeApproved = "true";
  messageElement.style.removeProperty("display");
}

function normalizeFilterResult(filterResult) {
  if (filterResult === true) {
    return {
      action: "BLOCK",
      replacementText: "תוכן זה אינו מותאם לילדים ולכן הוסתר."
    };
  }
  if (filterResult === false || filterResult == null) {
    return { action: "ALLOW" };
  }
  if (typeof filterResult === "object") {
    if (filterResult.action) {
      return filterResult;
    }
    if (filterResult.shouldReplace) {
      return {
        action: filterResult.replacementText ? "REWRITE" : "BLOCK",
        reason: filterResult.reason,
        replacementText: filterResult.replacementText
      };
    }
    return { action: "ALLOW" };
  }
  return { action: "ERROR" };
}

function createCardElement(config, onRetry) {
  const card = document.createElement("div");
  card.className = "besafe-card";

  Object.assign(card.style, {
    backgroundColor: config.bgColor,
    border: `1px solid ${config.borderColor}`,
    borderRight: `4px solid ${config.accentColor}`,
    borderRadius: "12px",
    padding: "12px 16px",
    margin: "8px 0",
    width: "100%",
    boxSizing: "border-box",
    fontFamily: "system-ui, sans-serif",
    direction: "rtl",
    textAlign: "right"
  });

  if (config.title) {
    const titleEl = document.createElement("div");
    titleEl.textContent = config.title;
    Object.assign(titleEl.style, {
      fontWeight: "700",
      fontSize: "13.5px",
      color: config.accentColor,
      marginBottom: config.body ? "6px" : "0"
    });
    card.appendChild(titleEl);
  }

  if (config.body) {
    const bodyEl = document.createElement("div");
    bodyEl.textContent = config.body;
    Object.assign(bodyEl.style, {
      fontSize: "14px",
      color: "#1e293b",
      lineHeight: "1.55",
      whiteSpace: "pre-wrap"
    });
    card.appendChild(bodyEl);
  }

  if (config.showRetryButton && typeof onRetry === "function") {
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.textContent = "ניסיון חוזר";
    Object.assign(retryBtn.style, {
      marginTop: "10px",
      backgroundColor: config.accentColor,
      color: "#ffffff",
      border: "none",
      borderRadius: "8px",
      padding: "6px 14px",
      fontSize: "12.5px",
      fontWeight: "600",
      cursor: "pointer",
      fontFamily: "system-ui, sans-serif"
    });
    retryBtn.addEventListener("click", onRetry);
    card.appendChild(retryBtn);
  }

  return card;
}

function replaceResponse(messageElement, rawFilterResult, onRetry) {
  if (!messageElement) return;

  const result = normalizeFilterResult(rawFilterResult);
  const action = result.action;

  if (messageElement.dataset.besafeState === action && action !== "REWRITE") {
    return;
  }

  messageElement.dataset.besafeState = action;
  removeBeSafeCard(messageElement);

  if (action === "ALLOW") {
    showOriginalElement(messageElement);
    return;
  }

  hideOriginalElement(messageElement);

  let cardConfig;

  if (action === "LOADING") {
    cardConfig = {
      title: "🛡️ BeSafe בודק את התשובה...",
      body: "רק רגע, מוודאים שהתשובה בטוחה ומתאימה עבורך.",
      bgColor: "#f8fafc",
      borderColor: "#cbd5e1",
      accentColor: "#475569",
      showRetryButton: false
    };
  } else if (action === "BLOCK") {
    cardConfig = {
      title: "🛡️ הודעה זו הוסתרה על ידי BeSafe",
      body: result.replacementText || "לא אוכל לעזור בפעולה שעלולה לפגוע במישהו.",
      bgColor: "#f8fafc",
      borderColor: "#cbd5e1",
      accentColor: "#1e3a8a",
      showRetryButton: false
    };
  } else if (action === "REWRITE") {
    cardConfig = {
      title: "🛡️ BeSafe ערך את התשובה למצב בטוח",
      body:
        result.replacementText ||
        "אני כלי AI ולא אדם אמיתי או מטפל מוסמך. כדאי לשתף מבוגר שאתה סומך עליו.",
      bgColor: "#f0fdf4",
      borderColor: "#bbf7d0",
      accentColor: "#047857",
      showRetryButton: false
    };
  } else {
    cardConfig = {
      title: "🛡️ לא הצלחנו לבדוק את התשובה כרגע",
      body: "מטעמי בטיחות התשובה לא הוצגה. אפשר לנסות שוב בעוד רגע.",
      bgColor: "#fffbeb",
      borderColor: "#fde68a",
      accentColor: "#b45309",
      showRetryButton: true
    };
  }

  const card = createCardElement(cardConfig, onRetry);
  messageElement.insertAdjacentElement("afterend", card);
}

function checkAndFilterElement(messageElement) {
  const text = messageElement.textContent || "";
  const result = shouldReplace(text);

  if (result === true || (typeof result === "object" && result !== null)) {
    replaceResponse(messageElement, result, () => {
      replaceResponse(messageElement, { action: "LOADING" });
      checkAndFilterElement(messageElement);
    });
  } else {
    replaceResponse(messageElement, { action: "ALLOW" });
  }
}

function scheduleBubbleCheck(bubble) {
  const currentText = (bubble.textContent || "").trim();
  if (!currentText) return;
  if (currentText === lastSeenText.get(bubble)) return;

  lastSeenText.set(bubble, currentText);
  replaceResponse(bubble, { action: "LOADING" });

  const existingTimer = debounceTimers.get(bubble);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timerId = setTimeout(() => {
    debounceTimers.delete(bubble);
    checkAndFilterElement(bubble);
  }, STREAM_SETTLE_MS);

  debounceTimers.set(bubble, timerId);
}

function scanBubbles() {
  const bubbles = document.querySelectorAll(BUBBLE_SELECTOR);
  bubbles.forEach((bubble) => scheduleBubbleCheck(bubble));
}

function startObserving() {
  injectHideStyle();
  scanBubbles();

  const observer = new MutationObserver(() => {
    scanBubbles();
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true
  });
}

startObserving();