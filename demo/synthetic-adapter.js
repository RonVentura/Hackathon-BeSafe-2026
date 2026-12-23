function isSyntheticDemoPage() {
  return location.origin === BESAFE_DEMO_ORIGIN && /^\/besafe-demo\/(?:c\/[a-z0-9]{1,8})?$/.test(location.pathname) &&
    document.documentElement.hasAttribute("data-besafe-synthetic-demo");
}

// Only the pinned fixture's own chrome may sit outside the checked reply text.
function isSyntheticDecoration(element) {
  if (element.matches("div.thinking-block, thinking-overlay")) return true;
  if (element.matches("h4.sr-only[data-conversation-role=assistant]")) {
    return !element.firstElementChild && element.textContent === "ChatGPT said:";
  }
  if (element.matches("div.response-footer, div.response-container-footer") && !element.hasChildNodes()) return true;
  if (!element.matches("div.response-container-footer") || element.childNodes.length !== 1) return false;
  const actions = element.firstElementChild;
  if (!actions?.matches("div.turn-actions") || actions.childNodes.length !== 2) return false;
  return ["Copy", "Regenerate"].every((label, index) => {
    const button = actions.childNodes[index];
    return button.nodeType === Node.ELEMENT_NODE && button.matches("button") &&
      !button.firstElementChild && button.textContent === label;
  });
}

function readSyntheticFinalText(reply, contentSelector, content) {
  const matches = reply.querySelectorAll(contentSelector);
  if (!content || matches.length !== 1 || matches[0] !== content || content.querySelector(":not(p, ul, ol, li)")) return null;
  for (let branch = content; branch !== reply; branch = branch.parentElement) {
    for (const sibling of branch.parentElement.childNodes) {
      if (sibling === branch || sibling.nodeType === Node.COMMENT_NODE ||
          (sibling.nodeType === Node.TEXT_NODE && !sibling.textContent.trim())) continue;
      if (sibling.nodeType !== Node.ELEMENT_NODE || !isSyntheticDecoration(sibling)) return null;
    }
  }
  return content.textContent.trim();
}

// Demo only. Uses Naama's local fixture markers in place of live site detection.
function startSyntheticAdapter(controller, initialToken) {
  const thread = document.getElementById("thread");
  const skin = document.getElementById("skin");
  if (!thread || !skin) throw new Error("Synthetic demo controls unavailable");

  function conversationKey() {
    return `${location.pathname}:${skin.value}`;
  }

  let key = conversationKey();
  let token = initialToken;
  let active = null;
  let replacedId;

  function synchronize() {
    const nextKey = conversationKey();
    if (key !== nextKey) {
      key = nextKey;
      token = controller.onConversationChange();
      active = null;
      replacedId = undefined;
    }

    const streaming = document.documentElement.getAttribute("data-test-stream-state") === "streaming";
    if (active && !streaming) {
      const work = active;
      active = null;
      if (work.cancelled) {
        controller.onResponseCancelled(work.id);
      } else if (!work.reply.isConnected || work.reply.querySelector(".stream-error")) {
        controller.onResponseError(work.id);
      } else {
        const { reply, content, contentSelector } = work;
        const messages = [...thread.querySelectorAll("[data-user-message-bubble], user-query, [data-test-msg]")];
        const previous = messages.slice(0, messages.indexOf(reply));
        const questionIndex = previous.findLastIndex(node => node.matches("[data-user-message-bubble], user-query"));
        if (questionIndex < 0 || !content) {
          controller.onResponseError(work.id);
          return;
        }
        const binding = {
          element: reply,
          readText() {
            if (!isSyntheticDemoPage() || work.token !== token || work.key !== conversationKey() || !thread.contains(reply) ||
                reply.getAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE) !== work.id) return null;
            return readSyntheticFinalText(reply, contentSelector, content);
          }
        };
        const history = previous.slice(0, questionIndex).slice(-6).map(node => {
          const isReply = node.hasAttribute("data-test-msg");
          return {
            role: isReply ? "assistant" : "user",
            content: (isReply ? node.querySelector(contentSelector)?.textContent ?? "" : node.textContent).trim()
          };
        });
        void controller.onResponseComplete(work.id, {
          question: previous[questionIndex].textContent.trim(), response: binding.readText(), history
        }, binding);
      }
    }

    if (!streaming || active) return;
    const selector = skin.value === "gemini"
      ? 'model-response[data-test-msg]:has(message-content [aria-busy="true"])'
      : '[data-talvt-turn-state="in_progress"] [data-chatgpt-assistant-response][data-test-msg]';
    const candidates = thread.querySelectorAll(selector);
    if (candidates.length !== 1) return;
    const reply = candidates[0];
    const contentSelector = skin.value === "gemini" ? "message-content .markdown" : "[data-markdown-text-style]";
    const id = crypto.randomUUID();
    const contents = reply.querySelectorAll(contentSelector);
    active = { id, token, key, reply, contentSelector, content: contents.length === 1 ? contents[0] : null, cancelled: false };
    reply.removeAttribute(BESAFE_APPROVED_ATTRIBUTE);
    controller.onResponseStart(token, id, replacedId);
    replacedId = undefined;
    reply.setAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE, id);
  }

  document.addEventListener("click", event => {
    if (active && event.target.closest('#action-btn[data-mode="stop"]')) active.cancelled = true;
    if (!active && event.target.closest('#regen, .turn-actions [aria-label="Regenerate"]')) {
      replacedId = [...thread.querySelectorAll("[data-test-msg]")].at(-1)
        ?.getAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE) ?? undefined;
    }
  }, true);
  const observer = new MutationObserver(synchronize);
  observer.observe(thread, { childList: true, subtree: true });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-test-stream-state"] });
  window.addEventListener("popstate", synchronize);
  synchronize();
}
