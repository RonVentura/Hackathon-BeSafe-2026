function showBeSafeBanner(active) {
  if (document.getElementById("besafe-banner")) return;

  const statusText = active ? "פעיל" : "לא זמין";
  const banner = document.createElement("div");
  banner.id = "besafe-banner";
  banner.dataset.besafeStatus = active ? "active" : "unavailable";
  banner.lang = "he";
  banner.setAttribute("role", "status");
  banner.tabIndex = 0;
  banner.setAttribute("aria-label", "BeSafe " + statusText);

  const dot = document.createElement("span");
  dot.className = "besafe-banner-dot";
  dot.setAttribute("aria-hidden", "true");

  const icon = document.createElement("span");
  icon.className = "besafe-banner-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "🛡️";

  const label = document.createElement("span");
  label.className = "besafe-banner-label";
  label.textContent = "BeSafe";

  const details = document.createElement("span");
  details.className = "besafe-banner-details";
  details.textContent = "• " + statusText;

  banner.append(dot, icon, label, details);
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
