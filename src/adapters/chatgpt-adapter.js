
// ChatGPT Adapter - Shared Controller Integration

function startChatGPTAdapter(controller, initialToken) {

    const CHECK_INTERVAL = 300;
    const HISTORY_LIMIT = 6;
    const EXTRACTION_TIMEOUT = 8000;
    const SETTLE_TIME = 900;

    const USER_SELECTOR =
        '[data-user-message-bubble="true"]';

    const ASSISTANT_SELECTOR =
        '[data-dil-source-message-id][data-markdown-copy="contents"]';

    const ROOT_SELECTOR =
        '[data-chatgpt-conversation-selection-target]';

    const REPLY_SELECTOR =
        '[data-chatgpt-assistant-response]';

    const ID_ATTRIBUTE = "data-besafe-response-id";
    const APPROVED_ATTRIBUTE = "data-besafe-approved";

    let currentToken = initialToken;
    let path = location.pathname;
    let active = null;
    let temporaryRoot = null;
    let temporaryRootPath = null;

    const conversationRoots = new Map();

    let menuTarget = null;
    let previousReplies = new Map();
    let wasStreaming = false;

    function isTemporary(value) {
        return value === "/" ||
            value.startsWith("/c/local-chatgpt");
    }

    function rememberRoot(route, root) {
        if (!root || isTemporary(route)) return;

        conversationRoots.set(route, {
            element: root,
            nativeId: root.getAttribute(
                "data-chatgpt-conversation-selection-target"
            )
        });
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
            !root.closest('[hidden], [inert], [aria-hidden="true"]') && root.getBoundingClientRect().width > 0 && root.getBoundingClientRect().height > 0
        );

        const exact = roots.find(root =>
            id && root.getAttribute(
                "data-chatgpt-conversation-selection-target"
            ) === id
        );

        if (exact) {
            temporaryRoot = exact;
            temporaryRootPath = location.pathname;

            rememberRoot(location.pathname, exact);

            return exact;
        }

        const remembered = conversationRoots.get(
            location.pathname
        );

        if (remembered) {
            const rememberedRoot = remembered.element;

            if (
                rememberedRoot.isConnected &&
                roots.includes(rememberedRoot) &&
                rememberedRoot.getAttribute(
                    "data-chatgpt-conversation-selection-target"
                ) === remembered.nativeId
            ) {
                temporaryRoot = rememberedRoot;
                temporaryRootPath = location.pathname;

                return rememberedRoot;
            }

            conversationRoots.delete(location.pathname);
        }

        if (isTemporary(location.pathname)) {
            const localRoots = roots.filter(root =>
                root.getAttribute(
                    "data-chatgpt-conversation-selection-target"
                )?.startsWith("local-chatgpt")
            );

            if (localRoots.length === 1) {
                temporaryRoot = localRoots[0];
                temporaryRootPath = location.pathname;

                return temporaryRoot;
            }
        }

        return null;
    }

    function getReplies(root = getConversationRoot()) {
        return root
            ? [...root.querySelectorAll(REPLY_SELECTOR)]
            : [];
    }

    function getReplyText(reply) {
        const elements = [
            ...reply.querySelectorAll(ASSISTANT_SELECTOR)
        ];

        return elements
            .filter(element =>
                !elements.some(other =>
                    other !== element && other.contains(element)
                )
            )
            .map(element => element.textContent.trim())
            .filter(Boolean)
            .join("\n");
    }

    function snapshotReplies() {
        return new Map(
            getReplies().map(reply => [
                reply,
                getReplyText(reply)
            ])
        );
    }

    function getMessages(root) {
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
            work.reply.contains(message.element)
        );

        if (answerIndex < 0) return null;

        let questionIndex = -1;

        for (let i = answerIndex - 1; i >= 0; i--) {
            if (messages[i].role === "user") {
                questionIndex = i;
                break;
            }
        }

        if (questionIndex < 0) return null;

        const response = getReplyText(work.reply);

        if (!response) return null;

        return {
            question: messages[questionIndex].content,
            response,
            history: messages
                .slice(0, questionIndex)
                .slice(-HISTORY_LIMIT)
                .map(({ role, content }) => ({
                    role, content
                }))
        };
    }

    function tagReply(work, reply) {
        const root = getConversationRoot();

        if (!root ||
            work.token !== currentToken ||
            !root.contains(reply)) {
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

        work.reply = reply;

        return true;
    }

    function startResponse(retryTarget = null) {
        const replacesResponseId =
            retryTarget?.getAttribute(ID_ATTRIBUTE) || undefined;

        if (active) {
            controller.onResponseCancelled(active.id);
        }

        active = {
            id: crypto.randomUUID(),
            token: currentToken,
            root: getConversationRoot(),
            reply: null,
            retryTarget,
            baseline: retryTarget
                ? snapshotReplies()
                : new Map(previousReplies),
            startedAt: Date.now(),
            sawStreaming: false,
            freshContent: false,
            cancelled: false,
            endedAt: null,
            stableAt: null,
            candidate: null
        };

        if (retryTarget) {
            retryTarget.removeAttribute(APPROVED_ATTRIBUTE);
        }

        controller.onResponseStart(
            active.token,
            active.id,
            replacesResponseId
        );

        if (retryTarget) {
            tagReply(active, retryTarget);
        }
    }

    function findActiveReply(work) {
        const root = getConversationRoot();

        if (!root || work.token !== currentToken) {
            return null;
        }

        if (work.root && work.root !== root) {
            return null;
        }

        work.root = root;

        if (work.reply && root.contains(work.reply)) {
            return work.reply;
        }

        const replies = getReplies(root);

        const newReplies = replies.filter(reply =>
            !work.baseline.has(reply)
        );

        if (newReplies.length === 1) {
            return newReplies[0];
        }

        if (newReplies.length > 1) {
            return null;
        }

        const changedReplies = replies.filter(reply =>
            work.baseline.has(reply) &&
            getReplyText(reply) !== work.baseline.get(reply)
        );

        return changedReplies.length === 1
            ? changedReplies[0]
            : null;
    }

    function handleNavigation() {
        const nextPath = location.pathname;

        if (nextPath === path) return;

        const previousRoot = active?.root || temporaryRoot;

        const roots = [...document.querySelectorAll(ROOT_SELECTOR)]
            .filter(root =>
                !root.closest('[hidden], [inert], [aria-hidden="true"]') && root.getBoundingClientRect().width > 0 && root.getBoundingClientRect().height > 0
            );

        const nextId = decodeURIComponent(
            nextPath.split("/c/")[1] || ""
        );

        const exact = roots.find(root =>
            root.getAttribute(
                "data-chatgpt-conversation-selection-target"
            ) === nextId
        );

        const remembered = conversationRoots.get(nextPath);

        const sameNewConversation =
            isTemporary(path) &&
            nextPath.startsWith("/c/") &&
            previousRoot &&
            previousRoot.isConnected &&
            roots.length === 1 &&
            roots[0] === previousRoot &&
            (!exact || exact === previousRoot) &&
            (!remembered || remembered.element === previousRoot);

        path = nextPath;

        if (sameNewConversation) {
            temporaryRoot = previousRoot;
            temporaryRootPath = nextPath;

            rememberRoot(nextPath, previousRoot);

            return;
        }

        active = null;
        menuTarget = null;
        temporaryRoot = null;
        temporaryRootPath = null;

        currentToken = controller.onConversationChange();

        previousReplies = snapshotReplies();

        wasStreaming = false;
    }

    function isCancelled(work) {
        if (work.cancelled) return true;

        const turn = work.reply?.closest("[data-turn-key]");

        return Boolean(
            turn?.matches('[data-talvt-turn-state="cancelled"]') ||
            turn?.querySelector(
                '[data-talvt-turn-state="cancelled"]'
            )
        );
    }

    function handleClick(event) {
        handleNavigation();

        if (!(event.target instanceof Element)) return;

        const target = event.target;
        const button = target.closest("button");
        const menuItem = target.closest('[role="menuitem"]');

        if (button?.getAttribute("aria-label") === "More actions") {
            const turn = button.closest("[data-turn-key]");
            const replies = turn
                ? [...turn.querySelectorAll(REPLY_SELECTOR)]
                : [];

            menuTarget = replies.length === 1
                ? replies[0]
                : null;

            return;
        }

        if (menuItem &&
            /^(retry|regenerate|try again)$/i.test(
                menuItem.textContent.trim()
            )) {

            const root = getConversationRoot();
            const reply = menuTarget;

            menuTarget = null;

            if (!reply || !root?.contains(reply)) {

                // Fail closed if the target cannot be identified.
                for (const item of getReplies(root)) {
                    item.removeAttribute(APPROVED_ATTRIBUTE);
                }

                event.preventDefault();
                event.stopImmediatePropagation();

                console.debug(
                    "BeSafe: Retry target could not be identified"
                );

                return;
            }

            startResponse(reply);
            return;
        }

        const stopButton = getStopButton();

        if (active && stopButton?.contains(target)) {
            active.cancelled = true;
        }

        menuTarget = null;
    }

    function monitor() {
        handleNavigation();

        const streaming = Boolean(getStopButton());
        const now = Date.now();

        if (streaming && !wasStreaming && !active) {
            startResponse();
        }

        wasStreaming = streaming;

        if (!active) {
            previousReplies = snapshotReplies();
            return;
        }

        const work = active;

        if (work.token !== currentToken) {
            active = null;
            return;
        }

        const reply = findActiveReply(work);

        if (reply && tagReply(work, reply)) {
            const text = getReplyText(reply);

            if (text &&
                (!work.baseline.has(reply) ||
                text !== work.baseline.get(reply))) {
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
            previousReplies = snapshotReplies();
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
                previousReplies = snapshotReplies();

                Promise.resolve()
                    .then(() => {
                        if (work.token === currentToken) {
                            return controller.onResponseComplete(
                                work.id,
                                input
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
            previousReplies = snapshotReplies();
        }
    }

    // Thinking selectors still require browser verification.
    // Do not hide broad activity containers.
    function getThinkingElements() {
        return [];
    }

    previousReplies = snapshotReplies();

    document.addEventListener("click", handleClick, true);

    const timer = setInterval(monitor, CHECK_INTERVAL);

    function stopAdapter() {
        clearInterval(timer);

        document.removeEventListener(
            "click", handleClick, true
        );

        active = null;
        temporaryRoot = null;
        temporaryRootPath = null;
        menuTarget = null;

        previousReplies.clear();
        conversationRoots.clear();
    }

    stopAdapter.getThinkingElements = getThinkingElements;

    return stopAdapter;
}

