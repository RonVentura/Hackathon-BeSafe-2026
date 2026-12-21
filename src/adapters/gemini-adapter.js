// Gemini Adapter - Shared Controller Integration

function startGeminiAdapter(controller, initialToken) {

    const CHECK_INTERVAL = 300;
    const HISTORY_LIMIT = 6;
    const EXTRACTION_TIMEOUT = 5000;
    const SETTLE_TIME = 900;

    const USER_SELECTOR =
        "user-query";

    const RESPONSE_SELECTOR =
        "model-response";

    const ID_ATTRIBUTE =
        "data-besafe-response-id";

    const APPROVED_ATTRIBUTE =
        "data-besafe-approved";

    const ROOT_SELECTOR =
        "infinite-scroller.chat-history, chat-window, main";

    const THINKING_SELECTOR =
        'model-thoughts, .thoughts-container, [data-test-id*="thought" i]';

    const COMPOSER_SELECTOR =
        'input-area-v2, .input-area, .input-area-container, ' +
        '.input-container, bard-text-input, .text-input-field, rich-textarea';

    const RESPONSE_ACTIONS_SELECTOR =
        "message-actions, .action-bar, .response-actions, .response-footer, .response-container-footer";
    const REGENERATE_SELECTOR = 'button[data-test-id="regenerate-button"]';

    let currentToken = initialToken;
    let path = location.pathname;
    let active = null;
    let temporaryRoot = null;
    let menuTarget = null;
    let wasStreaming = false;

    const approvedText = new WeakMap();

    function isTemporary(value) {
        return /^\/(?:u\/\d+\/)?app\/?$/.test(value);
    }

    function isGeminiChat(value) {
        return /^\/(?:u\/\d+\/)?app\/[^/]+\/?$/.test(value);
    }

    function isVisible(element) {
        if (!element ||
            !element.isConnected ||
            element.getClientRects().length === 0 ||
            element.closest('[hidden], [inert], [aria-hidden="true"]')) {
            return false;
        }

        const style = getComputedStyle(element);

        return style.display !== "none" &&
            style.visibility !== "hidden" &&
            style.opacity !== "0";
    }

    function getStopButton() {
        const composers = Array.from(
            document.querySelectorAll(COMPOSER_SELECTOR)
        );

        const buttons = new Set();

        for (const composer of composers) {
            for (const element of composer.querySelectorAll(
                'button, .send-button, .stop-button'
            )) {
                const button = element.matches("button")
                    ? element
                    : element.closest("button");

                if (button) buttons.add(button);
            }
        }

        const stopLabel =
            /(?:stop|הפסק|עצור|ביטול)/i;

        return Array.from(buttons).find(button => {
            const label = [
                button.getAttribute("aria-label"),
                button.getAttribute("title"),
                button.getAttribute("mattooltip")
            ].filter(Boolean).join(" ");

            const hasStopIcon = Boolean(button.querySelector(
                'mat-icon[fonticon="stop"], .stop-icon'
            ));

            const hasStopClass = button.matches(
                "button.stop-button, .send-button.stop"
            );

            return isVisible(button) &&
                (hasStopIcon || hasStopClass || stopLabel.test(label));
        });
    }

    function getConversationRoot() {
        const roots = Array.from(
            document.querySelectorAll(ROOT_SELECTOR)
        ).filter(isVisible);

        const history = roots.filter(root =>
            root.matches("infinite-scroller.chat-history")
        );

        if (history.length) {
            temporaryRoot = history[history.length - 1];
            return temporaryRoot;
        }

        const windows = roots.filter(root =>
            root.matches("chat-window")
        );

        if (windows.length) {
            temporaryRoot = windows[windows.length - 1];
            return temporaryRoot;
        }

        if (temporaryRoot?.isConnected && roots.includes(temporaryRoot)) {
            return temporaryRoot;
        }

        const mains = roots.filter(root => root.matches("main"));

        if (mains.length) {
            temporaryRoot = mains[mains.length - 1];
            return temporaryRoot;
        }

        return null;
    }

    function cleanText(element) {
        if (!element) return "";

        const clone = element.cloneNode(true);

        clone.querySelectorAll(
            `${THINKING_SELECTOR}, ` +
            'button, [role="button"], .action-bar, .response-actions, ' +
            '[aria-label*="Copy" i], [aria-label*="Share" i], ' +
            '[mattooltip*="Copy" i], [mattooltip*="Share" i]'
        ).forEach(node => node.remove());

        return (clone.textContent || "")
            .replace(/\u00a0/g, " ")
            .replace(/^\s*(?:You said|Gemini said)\s*[:：]?\s*/i, "")
            .replace(/^\s*(?:אמרת|ג׳מיני אמר)\s*[:：]?\s*/i, "")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .replace(/[ \t]{2,}/g, " ")
            .trim();
    }

    function getUserText(element) {
        const content = element.querySelector(".query-text") ||
            element.querySelector("user-query-content") || element;

        // Gemini also puts a clipped screen-reader copy inside the query text.
        const lines = Array.from(content.querySelectorAll(".query-text-line"));
        if (lines.length) {
            return lines.map(line => line.textContent).join("\n").trim();
        }

        return cleanText(content);
    }

    function getResponseText(reply) {
        if (!reply?.isConnected) return null;

        const preferred = Array.from(reply.querySelectorAll(
            "message-content"
        ));
        const markdown = preferred.length
            ? preferred
            : Array.from(reply.querySelectorAll(".markdown"));

        const selected = markdown.filter(element =>
            !markdown.some(other =>
                other !== element && other.contains(element)
            )
        );

        if (!selected.length) {
            const ownText = cleanText(reply);
            return ownText || null;
        }

        const text = selected
            .map(cleanText)
            .filter(Boolean)
            .join("\n");

        return text || null;
    }

    function getMessages(root) {
        if (!root) return [];

        let users = Array.from(root.querySelectorAll(USER_SELECTOR));
        if (!users.length) {
            users = Array.from(root.querySelectorAll(
                "user-query-content, .query-text"
            ));
        }

        let replies = Array.from(root.querySelectorAll(RESPONSE_SELECTOR));
        if (!replies.length) {
            replies = Array.from(root.querySelectorAll(
                "message-content, .markdown"
            ));
        }

        const elements = [
            ...users.map(element => ({ role: "user", element })),
            ...replies.map(element => ({ role: "assistant", element }))
        ];

        elements.sort((left, right) => {
            const position = left.element.compareDocumentPosition(right.element);
            return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
        });

        const messages = [];

        for (const item of elements) {
            if (messages.some(message =>
                message.element.contains(item.element) ||
                item.element.contains(message.element)
            )) {
                continue;
            }

            const content = item.role === "user"
                ? getUserText(item.element)
                : getResponseText(item.element);

            if (content) {
                messages.push({
                    role: item.role,
                    content,
                    element: item.element
                });
            }
        }

        return messages;
    }

    function getLatestResponse(root, afterLatestUser = true) {
        if (!root) return null;

        const replies = Array.from(
            root.querySelectorAll(RESPONSE_SELECTOR)
        );

        if (!replies.length) return null;
        if (!afterLatestUser) return replies[replies.length - 1];

        const users = root.querySelectorAll(
            "user-query, user-query-content, .query-text"
        );
        const latestUser = users[users.length - 1];

        if (!latestUser) return null;

        const latest = replies.filter(reply =>
            latestUser.compareDocumentPosition(reply) &
            Node.DOCUMENT_POSITION_FOLLOWING
        );

        return latest[latest.length - 1] || null;

    }

    function findUncheckedReply(root) {
        if (!root) return null;
        return Array.from(root.querySelectorAll(RESPONSE_SELECTOR))
            .find(reply => !reply.hasAttribute(ID_ATTRIBUTE)) || null;
    }

    function getInput(work) {
        const root = getConversationRoot();

        if (!root ||
            work.token !== currentToken ||
            !work.reply ||
            !root.contains(work.reply) ||
            work.reply.getAttribute(ID_ATTRIBUTE) !== work.id) {
            return null;
        }

        const messages = getMessages(root);
        const answerIndex = messages.findIndex(message =>
            message.role === "assistant" &&
            message.element === work.reply
        );

        if (answerIndex < 0) return null;

        let questionIndex = -1;

        for (let index = answerIndex - 1; index >= 0; index--) {
            if (messages[index].role === "user") {
                questionIndex = index;
                break;
            }
        }

        if (questionIndex < 0) return null;

        const response = getResponseText(work.reply);
        if (!response) return null;

        return {
            question: messages[questionIndex].content,
            response,
            history: messages
                .slice(0, questionIndex)
                .slice(-HISTORY_LIMIT)
                .map(({ role, content }) => ({ role, content }))
        };
    }

    function getThinkingElements() {
        const root = getConversationRoot();
        const latest = getLatestResponse(root, false);

        if (!latest) return [];

        return Array.from(latest.querySelectorAll(
            `${THINKING_SELECTOR}, mat-spinner, mat-progress-bar, ` +
            '[role="progressbar"], .loading-indicator'
        )).filter(element =>
            !element.matches("message-content, .markdown") &&
            !element.querySelector("message-content, .markdown")
        );
    }

    function isStreamingIndicator() {
        const latest = getLatestResponse(getConversationRoot(), false);
        if (!latest) return false;

        return Array.from(latest.querySelectorAll(
            'mat-spinner, mat-progress-bar, [role="progressbar"], ' +
            '.loading-indicator, [aria-busy="true"], ' +
            '[aria-label*="Generating" i], [aria-label*="Loading" i]'
        )).some(isVisible);
    }

    function isCancelled(work) {
        if (work.cancelled) return true;

        return Boolean(work.reply?.querySelector(
            '[data-state="cancelled"], ' +
            '[aria-label*="Stopped" i], ' +
            '[aria-label*="Cancelled" i]'
        ));
    }

    function handleNavigation() {
        const nextPath = location.pathname;

        if (nextPath === path) return;

        const sameNewConversation =
            isTemporary(path) &&
            isGeminiChat(nextPath) &&
            active !== null;

        path = nextPath;

        if (!sameNewConversation) {
            active = null;
            menuTarget = null;
            temporaryRoot = null;
            wasStreaming = false;
            currentToken = controller.onConversationChange();
        }
    }

    function startResponse(reply = null, previousText = undefined) {
        const replacesResponseId =
            reply?.getAttribute(ID_ATTRIBUTE) || undefined;

        if (active) {
            controller.onResponseCancelled(active.id);
        }

        const root = reply ? getConversationRoot() : null;
        const id = crypto.randomUUID();

        active = {
            id,
            token: currentToken,
            root: null,
            reply: null,
            retryTarget: reply,
            baselineText: reply ? getResponseText(reply) : undefined,
            startedAt: Date.now(),
            sawStreaming: false,
            freshContent: false,
            cancelled: false,
            endedAt: null,
            stableAt: null,
            candidate: null
        };

        if (previousText !== undefined) {
            active.baselineText = previousText;
        }

        if (reply) {
            reply.removeAttribute(APPROVED_ATTRIBUTE);
            reply.setAttribute(ID_ATTRIBUTE, id);
            active.root = root;
            active.reply = reply;
        }

        controller.onResponseStart(
            active.token,
            active.id,
            replacesResponseId
        );
    }

    function findActiveReply(work) {
        const root = getConversationRoot();

        if (!root ||
            work.token !== currentToken ||
            (work.root && work.root !== root)) {
            return null;
        }

        if (work.retryTarget &&
            work.retryTarget.isConnected &&
            root.contains(work.retryTarget)) {
            return work.retryTarget;
        }

        return getLatestResponse(root);
    }

    function tagReply(work, reply) {
        const root = getConversationRoot();

        if (!root ||
            work.token !== currentToken ||
            !root.contains(reply) ||
            (work.root && work.root !== root)) {
            return false;
        }

        if (work.reply && work.reply !== reply) {
            if (work.reply.isConnected) return false;
            work.reply.removeAttribute(APPROVED_ATTRIBUTE);
            work.reply.removeAttribute(ID_ATTRIBUTE);
        }

        if (reply.getAttribute(ID_ATTRIBUTE) !== work.id) {
            reply.removeAttribute(APPROVED_ATTRIBUTE);
            reply.setAttribute(ID_ATTRIBUTE, work.id);
        }

        work.root = root;
        work.reply = reply;

        return true;
    }

    function getNativeActionReply(control, root) {
        if (!root || !control ||
            (!control.closest(RESPONSE_ACTIONS_SELECTOR) && !control.matches(REGENERATE_SELECTOR))) {
            return null;
        }

        const reply = control.closest(RESPONSE_SELECTOR);
        if (reply && root.contains(reply)) return reply;

        const turn = control.closest(".conversation-container");
        if (!turn || !root.contains(turn)) return null;

        const replies = turn.querySelectorAll(RESPONSE_SELECTOR);
        return replies.length === 1 ? replies[0] : null;
    }

    function handleClick(event) {
        handleNavigation();

        if (!(event.target instanceof Element)) return;

        const target = event.target;
        if (target.closest("[data-besafe-brand]")) {
            menuTarget = null;
            return;
        }

        const button = target.closest("button");
        const stopButton = getStopButton();

        if (active && stopButton?.contains(target)) {
            active.cancelled = true;
            return;
        }

        const root = getConversationRoot();
        const nativeReply = getNativeActionReply(button, root);
        if (nativeReply && /more actions|עוד פעולות/i.test(
            [
                button.getAttribute("aria-label"),
                button.getAttribute("title")
            ].filter(Boolean).join(" ")
        )) {
            menuTarget = nativeReply;
            return;
        }

        const menuItem = target.closest('[role="menuitem"]');
        const control = menuItem || button || target.closest('[role="button"]');
        const reply = menuItem?.closest('[role="menu"]') && menuTarget && root?.contains(menuTarget)
            ? menuTarget
            : getNativeActionReply(control, root);
        menuTarget = null;

        if (reply && (control.matches(REGENERATE_SELECTOR) || [
            control.getAttribute("aria-label"),
            control.getAttribute("mattooltip"),
            control.textContent
        ].some(label => /^(?:retry|regenerate|try again|נסה שוב|יצירה מחדש)$/i.test(label?.trim())))) {
            startResponse(reply);
        }
    }

    function handleApprovedMutation(mutations) {
        const replies = new Set();

        for (const mutation of mutations) {
            const element = mutation.target.nodeType === Node.ELEMENT_NODE
                ? mutation.target
                : mutation.target.parentElement;
            const reply = element?.closest(RESPONSE_SELECTOR);

            if (reply) replies.add(reply);
        }

        for (const reply of replies) {
            if (reply.getAttribute(APPROVED_ATTRIBUTE) !== "true") {
                approvedText.delete(reply);
                continue;
            }

            const id = reply.getAttribute(ID_ATTRIBUTE);
            const text = getResponseText(reply);
            const prior = approvedText.get(reply);

            if (!prior || prior.id !== id) {
                approvedText.set(reply, { id, text });
                continue;
            }

            if (prior.text === text) continue;

            reply.removeAttribute(APPROVED_ATTRIBUTE);
            approvedText.delete(reply);

            if (!active && getConversationRoot()?.contains(reply)) {
                startResponse(reply, prior.text);
            }
        }
    }

    const approvalObserver = new MutationObserver(handleApprovedMutation);
    approvalObserver.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [ID_ATTRIBUTE, APPROVED_ATTRIBUTE]
    });

    function monitor() {
        handleNavigation();

        const stopButton = getStopButton();
        const streaming = Boolean(stopButton) || isStreamingIndicator();
        const now = Date.now();

        if (streaming && !wasStreaming && !active) {
            startResponse(getLatestResponse(getConversationRoot()));
        }

        wasStreaming = streaming;

        if (!active && !streaming) {
            const unchecked = findUncheckedReply(getConversationRoot());
            if (unchecked) startResponse(unchecked, "");
        }

        if (!active) return;

        const work = active;

        if (work.token !== currentToken) {
            active = null;
            return;
        }

        const reply = findActiveReply(work);

        if (reply && tagReply(work, reply)) {
            const text = getResponseText(reply);
            if (text && text !== work.baselineText) {
                work.freshContent = true;
            }
        }

        if (streaming) {
            work.sawStreaming = true;
            work.endedAt = null;
            work.stableAt = null;
            work.candidate = null;
            return;
        }

        if (isCancelled(work)) {
            active = null;
            controller.onResponseCancelled(work.id);
            return;
        }

        if (!work.sawStreaming && !work.freshContent) {
            if (now - work.startedAt >= EXTRACTION_TIMEOUT) {
                active = null;
                controller.onResponseError(work.id);
            }
            return;
        }

        if (work.endedAt === null) {
            work.endedAt = now;
        }

        const input = work.freshContent
            ? getInput(work)
            : null;

        if (input?.question && input?.response) {
            const candidate = JSON.stringify(input);

            if (candidate !== work.candidate) {
                work.candidate = candidate;
                work.stableAt = now;
            }

            if (now - work.stableAt >= SETTLE_TIME) {
                active = null;

                const binding = {
                    element: work.reply,
                    readText() {
                        const root = getConversationRoot();

                        if (work.token !== currentToken ||
                            root !== work.root ||
                            !work.reply?.isConnected ||
                            !root.contains(work.reply) ||
                            work.reply.getAttribute(ID_ATTRIBUTE) !== work.id) {
                            return null;
                        }

                        return getResponseText(work.reply);
                    }
                };

                Promise.resolve()
                    .then(() => {
                        if (work.token === currentToken) {
                            return controller.onResponseComplete(
                                work.id,
                                input,
                                binding
                            );
                        }
                    })
                    .catch(() => {
                        if (work.token === currentToken) {
                            controller.onResponseError(work.id);
                        }
                    });

                return;
            }
        } else {
            work.candidate = null;
            work.stableAt = null;
        }

        if (now - work.endedAt >= EXTRACTION_TIMEOUT) {
            active = null;
            controller.onResponseError(work.id);
        }
    }

    document.addEventListener("click", handleClick, true);

    const timer = setInterval(monitor, CHECK_INTERVAL);

    function stopAdapter() {
        clearInterval(timer);
        approvalObserver.disconnect();
        document.removeEventListener("click", handleClick, true);
        active = null;
        temporaryRoot = null;
    }

    stopAdapter.getThinkingElements = getThinkingElements;

    return stopAdapter;
}
