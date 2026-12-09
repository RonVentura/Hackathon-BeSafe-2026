// ChatGPT Adapter
// Extracts messages and reports response lifecycle events.

function startChatGPTAdapter(controller) {

    const CHECK_INTERVAL = 300;
    const HISTORY_LIMIT = 6;
    const EXTRACTION_TIMEOUT = 15000;
    const SETTLE_TIME = 1000;

    const USER_SELECTOR =
        '[data-user-message-bubble="true"]';

    const ASSISTANT_SELECTOR =
        '[data-dil-source-message-id][data-markdown-copy="contents"]';

    let wasStreaming = false;
    let wasCancelled = false;
    let responseId = null;

    let conversationPath = location.pathname;
    let creatingConversation =
        conversationPath === "/" ||
        isTemporaryPath(conversationPath);

    let previousResponse = null;
    let previousText = "";
    let responseChanged = false;

    let pendingSince = null;
    let stableSince = null;
    let candidateText = "";

    let excludedElements = new WeakSet();

    function isTemporaryPath(path) {
        return path.startsWith("/c/local-chatgpt");
    }

    function getStopButton() {
        const buttons = document.querySelectorAll(
            'button[data-composer-submit], button[aria-label="Stop"]'
        );

        return Array.from(buttons).find(button => {
            const label = button.getAttribute("aria-label");
            const stopLabel = button.getAttribute("data-stop-label");

            return button.getClientRects().length > 0 &&
                (
                    label === "Stop" ||
                    (stopLabel && label === stopLabel)
                );
        });
    }

    function getConversationRoot() {
        const conversationId = decodeURIComponent(
            location.pathname.split("/c/")[1] || ""
        );

        if (!conversationId) {
            return null;
        }

        return Array.from(
            document.querySelectorAll(
                '[data-chatgpt-conversation-selection-target]'
            )
        ).find(element =>
            element.getAttribute(
                "data-chatgpt-conversation-selection-target"
            ) === conversationId &&
            !element.closest('[hidden], [inert]')
        ) || null;
    }

    function getAllMessages() {
        const root = getConversationRoot();

        if (!root) {
            return [];
        }

        return Array.from(
            root.querySelectorAll(
                `${USER_SELECTOR}, ${ASSISTANT_SELECTOR}`
            )
        );
    }

    function getMessages() {
        return getAllMessages().filter(element =>
            !excludedElements.has(element)
        );
    }

    function getLatestQuestion() {
        const questions = getMessages().filter(element =>
            element.matches(USER_SELECTOR)
        );

        return questions[questions.length - 1] || null;
    }

    function getLatestResponse() {
        const responses = getMessages().filter(element =>
            element.matches(ASSISTANT_SELECTOR)
        );

        return responses[responses.length - 1] || null;
    }

    function getThinkingElements() {
        const root = getConversationRoot();

        if (!root) {
            return [];
        }

        return Array.from(
            root.querySelectorAll('[data-spacing="activity"]')
        );
    }

    function isLatestTurnCancelled() {
        const root = getConversationRoot();

        if (!root) {
            return false;
        }

        const turns = root.querySelectorAll(
            '[data-talvt-turn-state]'
        );

        const latestTurn = turns[turns.length - 1];
        const question = getLatestQuestion();

        return Boolean(
            latestTurn &&
            question &&
            (
                question.compareDocumentPosition(latestTurn) &
                Node.DOCUMENT_POSITION_FOLLOWING
            ) &&
            latestTurn.getAttribute(
                "data-talvt-turn-state"
            ) === "cancelled"
        );
    }

    function getText(element) {
        return element?.textContent.trim() || "";
    }

    function getHistory(question) {
        const messages = getMessages();
        const index = messages.indexOf(question);

        if (index < 0) {
            return [];
        }

        return messages
            .slice(0, index)
            .map(element => ({
                role: element.matches(USER_SELECTOR)
                    ? "user"
                    : "assistant",
                content: getText(element)
            }))
            .filter(message => message.content)
            .slice(-HISTORY_LIMIT);
    }

    function resetState() {
        wasStreaming = false;
        wasCancelled = false;
        responseId = null;

        previousResponse = null;
        previousText = "";
        responseChanged = false;

        pendingSince = null;
        stableSince = null;
        candidateText = "";
    }

    function handleConversationChange(currentPath) {

        if (currentPath === conversationPath) {
            return;
        }

        const previousPath = conversationPath;
        conversationPath = currentPath;

        if (currentPath === "/") {

            controller.onConversationChange();
            resetState();

            creatingConversation = true;

            excludedElements = new WeakSet(
                document.querySelectorAll(
                    `${USER_SELECTOR}, ${ASSISTANT_SELECTOR}`
                )
            );

            return;
        }

        if (
            creatingConversation &&
            (
                previousPath === "/" ||
                isTemporaryPath(previousPath)
            ) &&
            currentPath.startsWith("/c/")
        ) {

            if (!isTemporaryPath(currentPath)) {
                creatingConversation = false;
            }

            return;
        }

        controller.onConversationChange();
        resetState();

        creatingConversation = false;
        excludedElements = new WeakSet();
    }

    function handleClick(event) {
        const stopButton = getStopButton();

        if (
            responseId &&
            stopButton &&
            stopButton.contains(event.target)
        ) {
            wasCancelled = true;
        }
    }

    function finishResponse() {

        const completedId = responseId;
        const now = Date.now();

        if (
            wasCancelled ||
            isLatestTurnCancelled()
        ) {
            resetState();
            controller.onResponseCancelled(completedId);
            return;
        }

        const question = getLatestQuestion();
        const response = getLatestResponse();

        const questionText = getText(question);
        const responseText = getText(response);

        const hasNewResponse =
            responseChanged ||
            response !== previousResponse ||
            responseText !== previousText;

        const validOrder =
            question &&
            response &&
            Boolean(
                question.compareDocumentPosition(response) &
                Node.DOCUMENT_POSITION_FOLLOWING
            );

        const validInput =
            questionText &&
            responseText &&
            hasNewResponse &&
            validOrder;

        if (validInput) {

            if (candidateText !== responseText) {
                candidateText = responseText;
                stableSince = now;
            }

            if (
                stableSince !== null &&
                now - stableSince >= SETTLE_TIME
            ) {

                const input = {
                    question: questionText,
                    response: responseText,
                    history: getHistory(question)
                };

                resetState();

                Promise.resolve()
                    .then(() =>
                        controller.onResponseComplete(
                            completedId,
                            input
                        )
                    )
                    .catch(() =>
                        controller.onResponseError(completedId)
                    );

                return;
            }

        } else {
            stableSince = null;
            candidateText = "";
        }

        if (now - pendingSince >= EXTRACTION_TIMEOUT) {

            resetState();
            controller.onResponseError(completedId);
        }
    }

    function monitorStreaming() {

        handleConversationChange(location.pathname);

        const streaming = Boolean(getStopButton());

        if (streaming) {

            if (!responseId) {

                responseId = crypto.randomUUID();
                wasCancelled = false;

                previousResponse = getLatestResponse();
                previousText = getText(previousResponse);
                responseChanged = false;

                controller.onResponseStart(responseId);
            }

            wasStreaming = true;

            pendingSince = null;
            stableSince = null;
            candidateText = "";

            const response = getLatestResponse();

            if (
                response !== previousResponse ||
                getText(response) !== previousText
            ) {
                responseChanged = true;
            }

            return;
        }

        if (wasStreaming && responseId) {

            wasStreaming = false;
            pendingSince = Date.now();
        }

        if (
            responseId &&
            pendingSince !== null
        ) {
            finishResponse();
        }
    }

    document.addEventListener(
        "click",
        handleClick,
        true
    );

    const timer = setInterval(
        monitorStreaming,
        CHECK_INTERVAL
    );

    function stopAdapter() {

        clearInterval(timer);

        document.removeEventListener(
            "click",
            handleClick,
            true
        );

        resetState();
        excludedElements = new WeakSet();
    }

    stopAdapter.getThinkingElements =
        getThinkingElements;

    return stopAdapter;
}