// Gemini Adapter

function startGeminiAdapter(controller) {

    const CHECK_INTERVAL = 300;
    const HISTORY_LIMIT = 6;
    const EXTRACTION_TIMEOUT = 5000;
    const SETTLE_TIME = 900;

    const USER_SELECTOR =
        "user-query, user-query-content, .query-text";

    const ASSISTANT_SELECTOR =
        "model-response, message-content, .model-response-text, .markdown";

    const ROOT_SELECTOR =
        "infinite-scroller.chat-history, chat-window, main";

    let path = location.pathname;
    let active = null;
    let temporaryRoot = null;

    function isTemporary(value) {
        return /^\/(?:u\/\d+\/)?app\/?$/.test(value);
    }

    function isGeminiChat(value) {
        return /^\/(?:u\/\d+\/)?app\/[^/]+\/?$/.test(value);
    }

    function isVisible(element) {
        return Boolean(element &&
            element.isConnected &&
            element.getClientRects().length > 0 &&
            !element.closest('[hidden], [inert], [aria-hidden="true"]'));
    }

    function getStopButton() {
        const selectors =
            'button[aria-label*="Stop" i], ' +
            'button[mattooltip*="Stop" i], ' +
            'button.stop-button, ' +
            '.send-button.stop';

        const candidates = Array.from(document.querySelectorAll(selectors));

        candidates.push(...Array.from(document.querySelectorAll("button"))
            .filter(button =>
                button.querySelector('mat-icon[fonticon="stop"]') ||
                /(?:^|\s)(stop|cancel)(?:\s|$)/i.test(
                    (button.getAttribute("aria-label") || "") +
                    " " +
                    (button.getAttribute("title") || "") +
                    " " +
                    (button.textContent || "")
                )
            ));

        return candidates.find(button => isVisible(button));
    }

    function getConversationRoot() {

        const roots = Array.from(document.querySelectorAll(ROOT_SELECTOR))
            .filter(root =>
                isVisible(root) &&
                !root.closest('[hidden], [inert], [aria-hidden="true"]')
            );

        const chatHistory = roots.find(root =>
            root.matches("infinite-scroller.chat-history")
        );

        if (chatHistory) {
            temporaryRoot = chatHistory;
            return chatHistory;
        }

        const chatWindow = roots.find(root =>
            root.matches("chat-window")
        );

        if (chatWindow) {
            temporaryRoot = chatWindow;
            return chatWindow;
        }

        if (active && temporaryRoot?.isConnected && roots.includes(temporaryRoot)) {
            return temporaryRoot;
        }

        if (roots.length) {
            temporaryRoot = roots.find(root => root.matches("main")) || roots[0];
            return temporaryRoot;
        }

        return null;
    }

    function cleanText(element) {
        if (!element) return "";

        const clone = element.cloneNode(true);

        clone.querySelectorAll(
            'model-thoughts, ' +
            '.thoughts-container, ' +
            '[data-test-id*="thought" i], ' +
            'button, [role="button"], ' +
            '.action-bar, .response-actions, ' +
            '[aria-label*="Copy" i], [aria-label*="Share" i], ' +
            '[mattooltip*="Copy" i], [mattooltip*="Share" i]'
        ).forEach(node => node.remove());

        return (clone.textContent || "")
            .replace(/\u00a0/g, " ")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .replace(/[ \t]{2,}/g, " ")
            .trim();
    }

    function getUserElements(root) {
        let elements = Array.from(root.querySelectorAll("user-query"));

        if (!elements.length) {
            elements = Array.from(root.querySelectorAll("user-query-content"));
        }

        if (!elements.length) {
            elements = Array.from(root.querySelectorAll(".query-text"));
        }

        return elements;
    }

    function getAssistantElements(root) {
        let elements = Array.from(root.querySelectorAll("model-response"));

        if (!elements.length) {
            elements = Array.from(root.querySelectorAll("message-content"));
        }

        if (!elements.length) {
            elements = Array.from(root.querySelectorAll(".model-response-text"));
        }

        if (!elements.length) {
            elements = Array.from(root.querySelectorAll(".markdown"));
        }

        return elements;
    }

    function getMessages() {

        const root = getConversationRoot();

        if (!root) return [];

        const userElements = getUserElements(root);
        const assistantElements = getAssistantElements(root);
        const selected = [];

        for (const element of userElements) {
            selected.push({ role: "user", element });
        }

        for (const element of assistantElements) {
            selected.push({ role: "assistant", element });
        }

        selected.sort((left, right) =>
            left.element.compareDocumentPosition(right.element) &
            Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );

        const messages = [];

        for (const selectedMessage of selected) {

            const { role, element } = selectedMessage;

            if (messages.some(message =>
                message.element.contains(element) ||
                element.contains(message.element)
            )) {
                continue;
            }

            const content = cleanText(element);

            if (!content) continue;

            if (role === "assistant") {

                const id =
                    element.getAttribute("data-message-id") ||
                    element.getAttribute("id") ||
                    null;

                const previous = messages[messages.length - 1];

                if (previous?.role === "assistant" &&
                    id && previous.id === id) {

                    if (previous.element.contains(element)) continue;

                    if (previous.content !== content) {
                        previous.content += "\n" + content;
                    }

                    continue;
                }

                messages.push({
                    role, content, element, id
                });

            } else {

                messages.push({
                    role, content, element
                });
            }
        }

        return messages;
    }

    function getInput() {

        const messages = getMessages();

        const questionIndex = messages.findLastIndex(
            message => message.role === "user"
        );

        if (questionIndex < 0) return null;

        const question = messages[questionIndex];

        const answers = messages
            .slice(questionIndex + 1)
            .filter(message => message.role === "assistant");

        if (!answers.length) return null;

        return {
            question: question.content,
            response: answers.map(
                message => message.content
            ).join("\n"),
            history: messages
                .slice(0, questionIndex)
                .slice(-HISTORY_LIMIT)
                .map(({ role, content }) => ({
                    role, content
                }))
        };
    }

    function getThinkingElements() {

        const root = getConversationRoot();

        if (!root) return [];

        const responses = root.querySelectorAll("model-response");
        const latest = responses[responses.length - 1];

        if (!latest) return [];

        const candidates = Array.from(latest.querySelectorAll(
            'model-thoughts, ' +
            '.thoughts-container, ' +
            '[data-test-id*="thought" i], ' +
            'mat-spinner, mat-progress-bar, ' +
            '[role="progressbar"], .loading-indicator'
        ));

        return candidates.filter(element => {

            if (!isVisible(element)) return false;

            const containsMainMessage =
                element.matches("message-content, .model-response-text, .markdown") ||
                element.querySelector("message-content, .model-response-text, .markdown");

            if (containsMainMessage) return false;

            return !element.closest(
                'button, [role="button"], [aria-label*="Copy" i], [aria-label*="Share" i]'
            );
        });
    }

    function isStreamingIndicator() {
        const root = getConversationRoot();
        if (!root) return false;

        const responses = root.querySelectorAll("model-response");
        const latest = responses[responses.length - 1];
        if (!latest) return false;

        const indicators = latest.querySelectorAll(
            'mat-spinner, mat-progress-bar, [role="progressbar"], ' +
            '.loading-indicator, [aria-busy="true"], ' +
            '[aria-label*="Generating" i], [aria-label*="Loading" i]'
        );

        return Array.from(indicators).some(isVisible);
    }

    function isCancelled() {

        if (active?.cancelled) return true;

        const root = getConversationRoot();

        if (!root) return false;

        const responses = root.querySelectorAll("model-response");
        const latest = responses[responses.length - 1];

        return Boolean(latest?.querySelector(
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
            temporaryRoot = null;
            controller.onConversationChange();
        }
    }

    function handleClick(event) {

        const button = getStopButton();

        if (active && button?.contains(event.target)) {
            active.cancelled = true;
        }
    }

    function monitor() {

        handleNavigation();

        const streaming =
            Boolean(getStopButton()) || isStreamingIndicator();
        const now = Date.now();

        if (streaming) {

            if (!active) {

                active = {
                    id: crypto.randomUUID(),
                    cancelled: false,
                    endedAt: null,
                    stableAt: null,
                    candidate: null
                };

                controller.onResponseStart(active.id);
            }

            active.endedAt = null;
            active.stableAt = null;
            active.candidate = null;

            getConversationRoot();

            return;
        }

        if (!active) return;

        if (active.endedAt === null) {
            active.endedAt = now;
        }

        if (isCancelled()) {

            const id = active.id;
            active = null;

            controller.onResponseCancelled(id);

            return;
        }

        const input = getInput();

        if (input?.question && input?.response) {

            const candidate = JSON.stringify(input);

            if (candidate !== active.candidate) {

                active.candidate = candidate;
                active.stableAt = now;
            }

            if (now - active.stableAt >= SETTLE_TIME) {

                const id = active.id;
                active = null;

                Promise.resolve()
                    .then(() =>
                        controller.onResponseComplete(id, input)
                    )
                    .catch(() =>
                        controller.onResponseError(id)
                    );

                return;
            }

        } else {

            active.candidate = null;
            active.stableAt = null;
        }

        if (now - active.endedAt >= EXTRACTION_TIMEOUT) {

            const id = active.id;
            active = null;

            controller.onResponseError(id);
        }
    }

    document.addEventListener("click", handleClick, true);

    const timer = setInterval(monitor, CHECK_INTERVAL);

    function stopAdapter() {

        clearInterval(timer);

        document.removeEventListener(
            "click", handleClick, true
        );

        active = null;
        temporaryRoot = null;
    }

    stopAdapter.getThinkingElements = getThinkingElements;

    return stopAdapter;
}
