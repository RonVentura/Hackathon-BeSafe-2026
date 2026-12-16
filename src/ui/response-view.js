/**
 * The controller discards responses when they leave the active conversation.
 * @param {Pick<ResponseController, "retryCheck">} controller
 * @returns {ResponseUI}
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

    if (presentation.status && !isHiddenMode()) {
      const onRetry = presentation.canRetry ? () => retry(responseId, card) : undefined;
      const card = createBeSafeStatusCard(presentation.status, onRetry, presentation.body);
      state.card = card;
    } else if ((presentation.status && isHiddenMode() &&
        presentation.status === "ERROR" && presentation.canRetry) ||
        (!presentation.status && isHiddenMode() && presentation.retry)) {
      const retryText = presentation.status
        ? presentation.text ?? presentation.body
        : presentation.text;
      const container = retryText
        ? document.createElement("div")
        : document.createElement("button");
      if (retryText) {
        container.className = "hidden-response-replacement";
        container.setAttribute("dir", "auto");
        container.textContent = retryText;
        container.appendChild(document.createElement("br"));
      } else {
        container.type = "button";
      }
      const retryButton = retryText ? document.createElement("button") : container;
      retryButton.type = "button";
      retryButton.className = "hidden-response-retry";
      retryButton.textContent = "ניסיון חוזר";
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
    } else if (presentation.status && isHiddenMode()) {
      return;
    } else if (isHiddenMode()) {
      const replacement = document.createElement("div");
      replacement.className = "hidden-response-replacement";
      replacement.setAttribute("dir", "auto");
      replacement.textContent = presentation.text;
      state.card = replacement;
    } else {
      state.card = createBeSafeReplacementCard(presentation.text);
    }
    reply.insertAdjacentElement("afterend", state.card);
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
    showBeSafeBanner();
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
  showBeSafeBanner();

  return {
    setHiddenMode,
    hideResponse(responseId) {
      update(responseId, { approved: false });
    },
    showStatus(responseId, status, options) {
      const hiddenMode = isHiddenMode();
      const canRetry = status === "ERROR" && options?.canRetry === true;
      update(responseId, {
        approved: false,
        presentation: hiddenMode && canRetry
          ? { status, canRetry, body: options?.body, text: options?.body }
          : { status, canRetry, body: options?.body }
      });
    },
    showOriginalResponse(responseId) {
      update(responseId, { approved: true, presentation: null });
    },
    showReplacement(responseId, text) {
      update(responseId, { approved: false, presentation: { text } });
    },
    discardResponse(responseId) {
      const state = responses.get(responseId);
      responses.delete(responseId);
      state?.card?.remove();
    }
  };
}
