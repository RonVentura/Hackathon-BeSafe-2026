/**
- The controller discards responses when they leave the active conversation.
- @param {Pick<ResponseController, "retryCheck">} controller
- @returns {ResponseUI}
 */
function createResponseView(controller, config = BESAFE_CONFIG) {
  const responses = new Map();
  const taggedReplySelector = `[${BESAFE_RESPONSE_ID_ATTRIBUTE}]`;
  const isHiddenMode = () => config.hiddenMode === true;

  if (isHiddenMode()) {
    document.querySelectorAll(".besafe-card").forEach(card => card.remove());
  }

  function findReply(responseId) {
    const selector = `[${BESAFE_RESPONSE_ID_ATTRIBUTE}="${CSS.escape(responseId)}"]`;
    const replies = document.querySelectorAll(selector);
    if (replies.length === 1 && replies[0].getAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE) === responseId) {
      return replies[0];
    }
    return null;
  }

  function render(responseId, state, reply) {
    state.card?.remove();
    state.reply = reply;
    state.card = null;
    if (!reply) return;

    if (state.approved) {
      reply.setAttribute(BESAFE_APPROVED_ATTRIBUTE, "true");
      return;
    }

    reply.removeAttribute(BESAFE_APPROVED_ATTRIBUTE);
    const presentation = state.presentation;
    if (!presentation) return;

    if (!isHiddenMode()) {
      const onRetry = presentation.canRetry ? () => retry(responseId, card) : undefined;
      const card = createBeSafeResponseCard(presentation, onRetry);
      state.card = card;
      reply.insertAdjacentElement("afterend", card);
      return;
    }

    if (presentation.status === "ERROR" && presentation.canRetry) {
      const retryText = presentation.body;
      const container = retryText
        ? document.createElement("div")
        : document.createElement("button");
      if (retryText) {
        container.className = "hidden-response-replacement";
        if (presentation.locale) {
          const textPresentation = BESAFE_LOCALIZATION.getPresentation(presentation.locale);
          container.lang = textPresentation.lang;
          container.dir = textPresentation.dir;
        } else {
          container.setAttribute("dir", "auto");
        }
        container.textContent = retryText;
        container.appendChild(document.createElement("br"));
      } else {
        container.type = "button";
      }
      const retryButton = retryText ? document.createElement("button") : container;
      retryButton.type = "button";
      retryButton.className = "hidden-response-retry";
      retryButton.textContent = BESAFE_LOCALIZATION.getUiMessage("retry_button");
      retryButton.addEventListener("click", async () => {
        retryButton.disabled = true;
        try {
          await retry(responseId, container);
        } finally {
          retryButton.disabled = false;
        }
      });
      if (retryText) container.appendChild(retryButton);
      state.card = container;
      reply.insertAdjacentElement("afterend", container);
      return;
    }

    // A status with nothing to read stays silent in Hidden Mode. A final
    // error message (Retry no longer offered) is still shown to the child.
    if (presentation.status && !(presentation.status === "ERROR" && presentation.body)) return;

    const replacement = document.createElement("div");
    replacement.className = "hidden-response-replacement";
    if (presentation.locale) {
      const textPresentation = BESAFE_LOCALIZATION.getPresentation(presentation.locale);
      replacement.lang = textPresentation.lang;
      replacement.dir = textPresentation.dir;
    } else {
      replacement.setAttribute("dir", "auto");
    }
    replacement.textContent = presentation.body ?? "";
    state.card = replacement;
    reply.insertAdjacentElement("afterend", replacement);
  }

  async function retry(responseId, card) {
    const state = responses.get(responseId);
    if (state?.card !== card || !card.isConnected ||
        !state.reply || state.reply !== findReply(responseId)) return;

    try {
      await controller.retryCheck(responseId);
    } catch {
      // Retry failures are presented through the controller's status instructions.
    }
  }

  function update(responseId, change) {
    const state = responses.get(responseId) ?? { presentation: null };
    Object.assign(state, change);
    responses.set(responseId, state);
    render(responseId, state, findReply(responseId));
  }

  function setHiddenMode(enabled) {
    config.hiddenMode = enabled === true;
    showBeSafeBanner(true);
    for (const [responseId, state] of responses) {
      render(responseId, state, findReply(responseId));
    }
  }

  function containsTaggedReply(node) {
    return node.nodeType === Node.ELEMENT_NODE &&
      (node.matches(taggedReplySelector) || node.querySelector(taggedReplySelector));
  }

  const observer = new MutationObserver(mutations => {
    if (!mutations.some(mutation => mutation.type === "attributes" ||
      Array.from(mutation.addedNodes).some(containsTaggedReply) ||
      Array.from(mutation.removedNodes).some(containsTaggedReply))) return;

    for (const [responseId, state] of responses) {
      const reply = findReply(responseId);
      if (reply !== state.reply) render(responseId, state, reply);
    }
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [BESAFE_RESPONSE_ID_ATTRIBUTE]
  });

  return {
    setHiddenMode,
    hideResponse(responseId) {
      update(responseId, { approved: false });
    },
    showStatus(responseId, status, options) {
      update(responseId, {
        approved: false,
        presentation: {
          status,
          canRetry: status === "ERROR" && options?.canRetry === true,
          body: options?.body,
          locale: options?.locale
        }
      });
    },
    showOriginalResponse(responseId) {
      update(responseId, { approved: true, presentation: null });
    },
    showReplacement(responseId, text, options) {
      update(responseId, {
        approved: false,
        presentation: { body: text, locale: options?.locale, kind: options?.kind ?? "adapted" }
      });
    },
    discardResponse(responseId) {
      const state = responses.get(responseId);
      responses.delete(responseId);
      state?.card?.remove();
    }
  };
}

function createBeSafeResponseCard({ status, kind, body, locale }, onRetry) {
  const localization = BESAFE_LOCALIZATION;
  const { lang, dir } = localization.getPresentation();
  const message = key => localization.getUiMessage(key);
  const state = status?.toLowerCase() ?? kind;

  const card = document.createElement("div");
  card.className = `besafe-card besafe-card--${state}`;
  card.dataset.besafeBrand = "";
  card.lang = lang;
  card.dir = dir;

  if (kind !== "adapted") {
    const title = document.createElement("div");
    title.className = "besafe-card-title";
    if (status) title.setAttribute("role", "status");
    if (status === "CHECKING" || status === "RECHECKING") {
      const indicator = document.createElement("span");
      indicator.className = "besafe-card-loading";
      indicator.setAttribute("aria-hidden", "true");
      title.append(indicator);
    } else if (kind === "refusal" || status === "ERROR") {
      const symbol = kind === "refusal"
        ? "M8 1.5 13.5 4v3.2c0 3-2.2 5.5-5.5 7.3-3.3-1.8-5.5-4.3-5.5-7.3V4L8 1.5Z"
        : "M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM8 7.5v3.5M8 5h.01";
      const svg = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(svg, "svg");
      icon.classList.add("besafe-card-icon");
      icon.setAttribute("viewBox", "0 0 16 16");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("focusable", "false");
      const path = document.createElementNS(svg, "path");
      path.setAttribute("d", symbol);
      icon.append(path);
      title.append(icon);
    }
    const label = document.createElement("span");
    label.textContent = message(status ? `status_${state}_title` : "replacement_refusal_title");
    title.append(label);
    card.append(title);
  }

  const content = body ?? (status === "ERROR" ? message(onRetry ? "status_error_retry_body" : "status_error_body") : "");
  if (content) {
    const bodyEl = document.createElement("div");
    bodyEl.className = "besafe-card-body";
    if (locale) {
      const presentation = localization.getPresentation(locale);
      bodyEl.lang = presentation.lang;
      bodyEl.dir = presentation.dir;
    } else if (kind === "adapted") {
      bodyEl.lang = "";
      bodyEl.dir = "auto";
    }
    bodyEl.textContent = content;
    card.append(bodyEl);
  }

  if (kind === "adapted") {
    const attribution = document.createElement("div");
    attribution.className = "besafe-card-attribution";
    const mascot = document.createElement("img");
    mascot.src = chrome.runtime.getURL("assets/brand/besafe-mascot.svg");
    mascot.alt = "";
    mascot.draggable = false;
    attribution.append(mascot, message("replacement_adapted_title"));
    card.append(attribution);
  }

  if (onRetry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "besafe-card-retry";
    button.textContent = message("retry_button");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await onRetry();
      } finally {
        button.disabled = false;
      }
    });
    card.append(button);
  }

  return card;
}