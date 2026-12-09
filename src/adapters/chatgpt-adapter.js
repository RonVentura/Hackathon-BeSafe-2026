
// ChatGPT Adapter

function startChatGPTAdapter(controller) {

    const CHECK_INTERVAL = 300;
    const HISTORY_LIMIT = 6;
    const EXTRACTION_TIMEOUT = 5000;
    const SETTLE_TIME = 900;

    const USER_SELECTOR =
        '[data-user-message-bubble="true"]';

    const ASSISTANT_SELECTOR =
        '[data-dil-source-message-id][data-markdown-copy="contents"]';

    const ROOT_SELECTOR =
        '[data-chatgpt-conversation-selection-target]';

    let path = location.pathname;
    let active = null;
    let temporaryRoot = null;

    function isTemporary(value) {
        return value === "/" ||
            value.startsWith("/c/local-chatgpt");
    }

    function getStopButton() {
        return Array.from(document.querySelectorAll(
            'button[data-composer-submit], button[aria-label="Stop"]'
        )).find(button => {
            const label = button.getAttribute("aria-label");
            const stopLabel = button.getAttribute("data-stop-label");

            return button.getClientRects().length > 0 &&
                (label === "Stop" ||
                (stopLabel && label === stopLabel));
        });
    }

    function getConversationRoot() {

        const id = decodeURIComponent(
            location.pathname.split("/c/")[1] || ""
        );

        const roots = Array.from(
            document.querySelectorAll(ROOT_SELECTOR)
        ).filter(root =>
            !root.closest('[hidden], [inert], [aria-hidden="true"]')
        );

        const exact = roots.find(root =>
            id && root.getAttribute(
                "data-chatgpt-conversation-selection-target"
            ) === id
        );

        if (exact) {
            temporaryRoot = exact;
            return exact;
        }

        if (
            active &&
            temporaryRoot?.isConnected &&
            roots.includes(temporaryRoot) &&
            temporaryRoot.getAttribute(
                "data-chatgpt-conversation-selection-target"
            )?.startsWith("local-chatgpt")
        ) {
            return temporaryRoot;
        }

        if (isTemporary(location.pathname)) {
            const localRoots = roots.filter(root =>
                root.getAttribute(
                    "data-chatgpt-conversation-selection-target"
                )?.startsWith("local-chatgpt")
            );

            if (localRoots.length === 1) {
                temporaryRoot = localRoots[0];
                return temporaryRoot;
            }
        }

        return null;
    }

    function getMessages() {

        const root = getConversationRoot();

        if (!root) return [];

        const elements = Array.from(root.querySelectorAll(
            `${USER_SELECTOR}, ${ASSISTANT_SELECTOR}`
        ));

        const messages = [];

        for (const element of elements) {

            const role = element.matches(USER_SELECTOR)
                ? "user"
                : "assistant";

            const content = element.textContent.trim();

            if (!content) continue;

            if (role === "assistant") {

                const id = element.getAttribute(
                    "data-dil-source-message-id"
                );

                const previous = messages[messages.length - 1];

                if (previous?.role === "assistant" &&
                    previous.id === id) {

                    if (previous.element.contains(element)) {
                        continue;
                    }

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

        const turns = root.querySelectorAll(
            '[data-turn-key]'
        );

        const latest = turns[turns.length - 1];

        if (!latest) return [];

        const activities = latest.querySelectorAll(
            '[data-spacing="activity"]'
        );

        const elements = [];

        for (const activity of activities) {

            for (const child of activity.children) {

                const containsMessage =
                    child.matches(USER_SELECTOR) ||
                    child.matches(ASSISTANT_SELECTOR) ||
                    child.querySelector(USER_SELECTOR) ||
                    child.querySelector(ASSISTANT_SELECTOR);

                if (!containsMessage) {
                    elements.push(child);
                }
            }
        }

        return elements;
    }

    function isCancelled() {

        if (active?.cancelled) return true;

        const root = getConversationRoot();

        if (!root) return false;

        const turns = root.querySelectorAll(
            '[data-turn-key]'
        );

        const latest = turns[turns.length - 1];

        return Boolean(latest?.querySelector(
            '[data-talvt-turn-state="cancelled"]'
        ));
    }

    function handleNavigation() {

        const nextPath = location.pathname;

        if (nextPath === path) return;

        const sameNewConversation =
            isTemporary(path) &&
            nextPath.startsWith("/c/") &&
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

        const streaming = Boolean(getStopButton());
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
