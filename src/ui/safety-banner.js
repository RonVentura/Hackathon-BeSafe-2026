function showBeSafeBanner() {
  if (globalThis.BESAFE_CONFIG.hiddenMode) {
    document.getElementById("besafe-banner")?.remove();
    return;
  }
  if (document.getElementById("besafe-banner")) return;

  const colors = ["#1e3a8a", "#6d28d9", "#047857", "#0891b2", "#be185d"];
  const storageKey = "besafe-color-index";
  let currentIndex = 0;
  try {
    const savedIndex = Number(localStorage.getItem(storageKey));
    if (colors[savedIndex]) currentIndex = savedIndex;
  } catch {
    // The banner can still change color when storage is unavailable.
  }

  const banner = document.createElement("button");
  banner.type = "button";
  banner.id = "besafe-banner";
  banner.textContent = "🛡️ BeSafe פעיל – מצב בטוח לילדים";
  banner.title = "לחצו כדי להחליף צבע";
  banner.style.backgroundColor = colors[currentIndex];
  banner.addEventListener("click", () => {
    currentIndex = (currentIndex + 1) % colors.length;
    banner.style.backgroundColor = colors[currentIndex];
    try {
      localStorage.setItem(storageKey, currentIndex);
    } catch {
      // Keep the selected color for this page.
    }
  });

  document.body.appendChild(banner);
}

const BESAFE_STATUS_CARDS = {
  STREAMING: {
    title: "🛡️ BeSafe ממתין לסיום התשובה..."
  },
  CHECKING: {
    title: "🛡️ BeSafe בודק את התשובה...",
    body: "רק רגע, מוודאים שהתשובה בטוחה ומתאימה עבורך."
  },
  RECHECKING: {
    title: "🛡️ BeSafe בודק את התשובה החלופית..."
  },
  ERROR: {
    title: "🛡️ לא הצלחנו לבדוק את התשובה כרגע",
    body: "מטעמי בטיחות התשובה לא הוצגה.",
    theme: "error"
  },
  CANCELLED: {
    title: "🛡️ יצירת התשובה הופסקה"
  }
};

function createBeSafeStatusCard(status, onRetry, customBody) {
  const config = BESAFE_STATUS_CARDS[status];
  const body = customBody ?? (onRetry ? `${config.body} אפשר לנסות שוב בעוד רגע.` : config.body);
  return createBeSafeCard({ ...config, body }, onRetry);
}

function createBeSafeReplacementCard(text) {
  return createBeSafeCard({
    title: "🛡️ הודעה זו הוסתרה על ידי BeSafe",
    body: text,
    theme: "replacement"
  });
}

function createBeSafeCard({ title, body, theme }, onRetry) {
  const card = document.createElement("div");
  card.className = "besafe-card";
  if (theme) card.classList.add(`besafe-card--${theme}`);

  const titleEl = document.createElement("div");
  titleEl.className = "besafe-card-title";
  titleEl.textContent = title;
  card.appendChild(titleEl);

  if (body) {
    const bodyEl = document.createElement("div");
    bodyEl.className = "besafe-card-body";
    bodyEl.textContent = body;
    card.appendChild(bodyEl);
  }

  if (onRetry) {
    const retryButton = document.createElement("button");
    retryButton.type = "button";
    retryButton.className = "besafe-card-retry";
    retryButton.textContent = "ניסיון חוזר";
    retryButton.addEventListener("click", async () => {
      retryButton.disabled = true;
      try {
        await onRetry();
      } finally {
        retryButton.disabled = false;
      }
    });
    card.appendChild(retryButton);
  }

  return card;
}
