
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

    const ROOT_ATTRIBUTE =
        "data-chatgpt-conversation-selection-target";

    const ROOT_SELECTOR = `[${ROOT_ATTRIBUTE}]`;

    const REPLY_SELECTOR =
        '[data-chatgpt-assistant-response]';

    const MEDIA_SELECTOR =
        "img, picture, video, audio, canvas, iframe, object, embed";

    const ID_ATTRIBUTE = "data-besafe-response-id";
    const APPROVED_ATTRIBUTE = "data-besafe-approved";

    let currentToken = initialToken;
    let path = location.pathname;
    let active = null;

    let lastRoot = null;
    let lastRootPath = null;
    let lastRootNativeId = null;
    let staleRoot = null;
    let lastDiagnostic = "";

    let menuTarget = null;
    let shareDialog = null;
    let historyBounds = new WeakMap();
    let previousReplies = new Map();
    let previousRepliesRoot = null;
    let wasStreaming = false;

    // Historical reply management
    let historicalReplies = new WeakMap();
    let currentResponseIds = new Set();
    let historicalPending = null;
    let historicalRoot = null;

    function isTemporary(value) {
        return value === "/" ||
            value.startsWith("/c/local-chatgpt");
    }

    function getRouteId(value) {
        return decodeURIComponent(value.split("/c/")[1] || "");
    }

    function getNativeId(root) {
        return root.getAttribute(ROOT_ATTRIBUTE);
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

    function isRendered(root) {
        if (root.closest('[hidden], [inert], [aria-hidden="true"]')) {
            return false;
        }

        const rect = root.getBoundingClientRect();

        return rect.width > 0 && rect.height > 0;
    }

    function getRenderedRoots() {
        return Array.from(
            document.querySelectorAll(ROOT_SELECTOR)
        ).filter(isRendered);
    }

    function isStale(root) {
        if (!staleRoot || root !== staleRoot.element) return false;

        const nativeId = getNativeId(root);

        return nativeId === staleRoot.nativeId &&
            nativeId !== getRouteId(location.pathname) &&
            location.pathname !== staleRoot.path;
    }

    function getConversationRoot() {
        const roots = getRenderedRoots();
        let root = null;

        if (roots.length === 1) {
            root = roots[0];
        } else if (roots.length > 1) {
            const routeId = getRouteId(location.pathname);
            const exact = roots.filter(candidate =>
                routeId && getNativeId(candidate) === routeId
            );

            if (exact.length === 1) root = exact[0];
        }

        return root && !isStale(root) ? root : null;
    }

    function reportRootState(root) {
        let summary = "";

        if (!root) {
            const ids = Array.from(
                document.querySelectorAll(ROOT_SELECTOR)
            ).map(getNativeId);

            const local = ids.filter(id =>
                id?.startsWith("local-chatgpt")
            ).length;

            const unknown = ids.filter(id => !id).length;

            summary = "conversation root unresolved: " +
                `roots=${ids.length} ` +
                `rendered=${getRenderedRoots().length} ` +
                `local=${local} ` +
                `saved=${ids.length - local - unknown} ` +
                `unknown=${unknown} ` +
                `staleGuard=${Boolean(staleRoot)}`;
        }

        if (summary !== lastDiagnostic) {
            lastDiagnostic = summary;

            if (summary) console.debug("BeSafe adapter", summary);
        }
    }

    function trackRoot() {
        const root = getConversationRoot();

        if (root) {
            staleRoot = null;
            lastRoot = root;
            lastRootPath = location.pathname;
            lastRootNativeId = getNativeId(root);
        }

        reportRootState(root);

        return root;
    }

    function getReplies(root = getConversationRoot()) {
        return root
            ? [...root.querySelectorAll(REPLY_SELECTOR)]
            : [];
    }

    function getLatestReplies(root) {
        const elements = [...root.querySelectorAll(
            `${USER_SELECTOR}, ${REPLY_SELECTOR}`
        )];

        let lastUser = -1;

        elements.forEach((element, index) => {
            if (element.matches(USER_SELECTOR)) lastUser = index;
        });

        if (lastUser < 0) return [];

        return elements
            .slice(lastUser + 1)
            .filter(element => element.matches(REPLY_SELECTOR));
    }

    function getTextBlocks(reply) {
        const elements = [
            ...reply.querySelectorAll(ASSISTANT_SELECTOR)
        ];

        return elements.filter(element =>
            !elements.some(other =>
                other !== element && other.contains(element)
            )
        );
    }

    function getReplyText(reply) {
        return getTextBlocks(reply)
            .map(element => element.textContent.trim())
            .filter(Boolean)
            .join("\n");
    }

    function hasUncheckedContent(reply) {
        if (reply.querySelector(MEDIA_SELECTOR)) return true;

        const blocks = getTextBlocks(reply);
        const headings = [
            ...reply.querySelectorAll("[data-conversation-role]")
        ].filter(heading =>
            heading.tagName === "H4" &&
            !blocks.some(block => block.contains(heading))
        );

        const size = element =>
            element.textContent.replace(/[\s\u200B]+/g, "").length;

        return size(reply) !== [...blocks, ...headings].reduce(
            (total, element) => total + size(element), 0
        );
    }

    function getFinalText(reply) {
        return hasUncheckedContent(reply)
            ? null
            : getReplyText(reply) || null;
    }

    function snapshotReplies(root = getConversationRoot()) {
        return new Map(
            getReplies(root).map(reply => [
                reply,
                getReplyText(reply)
            ])
        );
    }

    function refreshBaseline() {
        previousRepliesRoot = getConversationRoot();
        previousReplies = snapshotReplies(previousRepliesRoot);
    }

    // Do not review unfinished or cancelled historical replies.
    function isHistoricalTurnReady(reply) {
        const turn = reply.closest("[data-turn-key]");

        const unfinished =
            '[data-talvt-turn-state="cancelled"], ' +
            '[data-talvt-turn-state="in_progress"]';

        return !turn?.matches(unfinished) &&
            !turn?.querySelector(unfinished);
    }

    // Review historical replies after refresh or navigation.
    function reviewHistoricalReplies(root, now) {
        if (!root || active || getStopButton()) return;

        if (historicalRoot !== root) {
            historicalRoot = root;
            historicalReplies = new WeakMap();
        }

        for (const reply of getReplies(root)) {
            const existingId = reply.getAttribute(ID_ATTRIBUTE);

            if (currentResponseIds.has(existingId)) continue;

            if (!isHistoricalTurnReady(reply)) {
                historicalReplies.delete(reply);
                continue;
            }

            const input = getInput({
                token: currentToken,
                root,
                reply
            }, false);

            if (!input?.question || !input.response) {
                historicalReplies.delete(reply);
                continue;
            }

            const candidate = JSON.stringify(input);
            const record = historicalReplies.get(reply);

            if (!record || record.candidate !== candidate) {
                historicalReplies.set(reply, {
                    candidate,
                    stableAt: now
                });

                continue;
            }

            if (
                historicalPending ||
                now - record.stableAt < SETTLE_TIME
            ) {
                continue;
            }

            const work = {
                id: crypto.randomUUID(),
                token: currentToken,
                root,
                reply
            };

            if (!tagReply(work, reply)) continue;

            const checkedInput = getInput(work);

            if (
                !checkedInput ||
                JSON.stringify(checkedInput) !== candidate
            ) {
                reply.removeAttribute(ID_ATTRIBUTE);
                historicalReplies.delete(reply);
                continue;
            }

            currentResponseIds.add(work.id);
            historicalPending = work;
            historicalReplies.delete(reply);

            const binding = createBinding(work);

            const historicalBinding = {
                element: binding.element,

                readText() {
                    const text = binding.readText();

                    return text !== null &&
                        isHistoricalTurnReady(reply)
                        ? text
                        : null;
                }
            };

            Promise.resolve()
                .then(() => {
                    if (
                        work.token !== currentToken ||
                        !historicalBinding.readText()
                    ) {
                        return;
                    }

                    controller.onResponseStart(
                        work.token,
                        work.id
                    );

                    return controller.onResponseComplete(
                        work.id,
                        checkedInput,
                        historicalBinding
                    );
                })
                .catch(() => {
                    if (work.token === currentToken) {
                        controller.onResponseError(work.id);
                    }
                })
                .finally(() => {
                    if (historicalPending === work) {
                        historicalPending = null;
                    }
                });

            // Only one historical review at a time.
            break;
        }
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

    function getInput(work, requireTag = true) {
        const root = getConversationRoot();

        if (
            !root ||
            work.token !== currentToken ||
            !work.reply ||
            !root.contains(work.reply) ||
            (work.root && root !== work.root) ||
            (
                requireTag &&
                work.reply.getAttribute(ID_ATTRIBUTE) !== work.id
            )
        ) {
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

        const response = getFinalText(work.reply);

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

    function isBoundRootActive(work) {
        const root = getConversationRoot();

        if (root) return root === work.root;

        const rect = work.root?.getBoundingClientRect();

        return Boolean(rect) &&
            work.root.isConnected &&
            rect.width > 0 && rect.height > 0 &&
            !isStale(work.root) &&
            getRenderedRoots().length === 0;
    }

    function createBinding(work) {
        const { reply: element, id, token } = work;

        return {
            element,

            readText() {
                if (
                    token !== currentToken ||
                    (
                        location.pathname !== path &&
                        !continuesConversation(location.pathname)
                    ) ||
                    !element.isConnected ||
                    element.getAttribute(ID_ATTRIBUTE) !== id ||
                    !work.root?.contains(element) ||
                    !isBoundRootActive(work)
                ) {
                    return null;
                }

                return getFinalText(element);
            }
        };
    }

    function tagReply(work, reply) {
        const root = getConversationRoot();

        if (
            !root ||
            work.token !== currentToken ||
            !root.contains(reply)
        ) {
            return false;
        }

        if (work.root && work.root !== root) return false;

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

    function startResponse(
        retryTarget = null,
        previousText = undefined
    ) {
        const replacesResponseId =
            retryTarget?.getAttribute(ID_ATTRIBUTE) || undefined;

        if (active) {
            controller.onResponseCancelled(active.id);
        }

        const root = retryTarget ? getConversationRoot() : null;

        active = {
            id: crypto.randomUUID(),
            token: currentToken,
            root: null,
            reply: null,
            retryTarget,
            baseline: retryTarget
                ? snapshotReplies(root)
                : new Map(previousReplies),

            baselineRoot: retryTarget
                ? root
                : previousRepliesRoot,

            rebaselined: false,
            startedAt: Date.now(),
            sawStreaming: false,
            freshContent: false,
            cancelled: false,
            endedAt: null,
            stableAt: null,
            candidate: null
        };

        if (retryTarget && previousText !== undefined) {
            active.baseline.set(retryTarget, previousText);
        }

        if (retryTarget) {
            retryTarget.removeAttribute(APPROVED_ATTRIBUTE);
        }

        currentResponseIds.add(active.id);

        controller.onResponseStart(
            active.token,
            active.id,
            replacesResponseId
        );

        if (retryTarget) {
            tagReply(active, retryTarget);
        }
    }

    const approvedText = new WeakMap();

    function guardApproval(reply) {
        const approved =
            reply.getAttribute(APPROVED_ATTRIBUTE) === "true";

        const id = reply.getAttribute(ID_ATTRIBUTE);
        const text = getFinalText(reply);
        const record = approvedText.get(reply);

        const unchecked = approved && text === null;

        if (
            !unchecked &&
            (!record || record.id !== id || record.text === text)
        ) {
            if (approved) {
                approvedText.set(reply, { id, text });
            } else {
                approvedText.delete(reply);
            }

            return;
        }

        reply.removeAttribute(APPROVED_ATTRIBUTE);
        approvedText.delete(reply);

        if (!active && getConversationRoot()?.contains(reply)) {
            startResponse(
                reply,
                text === null ? null : record.text
            );
        }
    }

    const approvalObserver = new MutationObserver(mutations => {
        const replies = new Set();

        for (const mutation of mutations) {
            const node = mutation.target.nodeType === 1
                ? mutation.target
                : mutation.target.parentElement;

            const reply = node?.closest(REPLY_SELECTOR);

            if (reply) replies.add(reply);
        }

        let gainedApproval = false;
        for (const reply of replies) {
            const previous = approvedText.get(reply);
            guardApproval(reply);
            gainedApproval ||= !previous && approvedText.has(reply);
        }
        if (gainedApproval) syncControls();
    });

    function findActiveReply(work) {
        const root = getConversationRoot();

        if (!root || work.token !== currentToken) {
            return null;
        }

        if (work.root && work.root !== root) {
            return null;
        }

        if (work.reply && root.contains(work.reply)) {
            return work.reply;
        }

        if (work.baselineRoot !== root) {
            work.baseline = snapshotReplies(root);
            work.baselineRoot = root;
            work.rebaselined = true;

            return null;
        }

        let replies = getReplies(root);

        if (work.rebaselined) {
            const latest = getLatestReplies(root);

            replies = replies.filter(reply =>
                latest.includes(reply)
            );
        }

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

    function continuesConversation(nextPath) {
        if (
            !lastRoot?.isConnected ||
            lastRootPath !== path ||
            !isTemporary(path) ||
            !nextPath.startsWith("/c/") ||
            getConversationRoot() !== lastRoot
        ) {
            return false;
        }

        const nativeId = getNativeId(lastRoot);

        return nativeId === lastRootNativeId ||
            nativeId === getRouteId(nextPath);
    }

    function handleNavigation() {
        const nextPath = location.pathname;

        if (nextPath === path) return;

        const continues = continuesConversation(nextPath);

        path = nextPath;

        if (continues) {
            lastRootPath = nextPath;
            lastRootNativeId = getNativeId(lastRoot);

            return;
        }

        if (lastRoot?.isConnected) {
            staleRoot = {
                element: lastRoot,
                nativeId: getNativeId(lastRoot),
                path: lastRootPath
            };
        }

        active = null;
        menuTarget = null;
        shareDialog = null;
        historyBounds = new WeakMap();
        lastRoot = null;
        lastRootPath = null;
        lastRootNativeId = null;

        currentToken = controller.onConversationChange();

        // Reset historical review state for the new visit.
        historicalReplies = new WeakMap();
        currentResponseIds = new Set();
        historicalPending = null;
        historicalRoot = null;

        refreshBaseline();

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

    function isReadAloud(control) {
        return [
            control.getAttribute("aria-label"),
            control.getAttribute("data-testid"),
            control.textContent
        ].some(value =>
            /read[\s_-]*aloud|voice-play/i.test(value || "")
        );
    }

    // ChatGPT copies from its own state, not from the hidden DOM, so
    // hiding the reply does not stop Copy. The test ID does not depend
    // on the interface language; labels are a fallback.
    function isCopy(control) {
        return /copy-turn-action/i.test(
            control.getAttribute("data-testid") || ""
        ) || [
            control.getAttribute("aria-label"),
            control.textContent
        ].some(value =>
            /^(copy|העתק|העתקה)(\s|$)/i.test((value || "").trim())
        );
    }

    // Copying the user's own message exposes no reply. One turn holds
    // both the question and the reply, so look at the closest element
    // around the control that contains a user message. Its controls sit
    // next to the bubble; the reply's controls sit outside the question.
    // If that element also holds reply content, fail closed.
    function isUserMessageControl(control) {
        const turn = control.closest("[data-turn-key]");

        for (let node = control.parentElement;
            node && turn?.contains(node);
            node = node.parentElement) {

            if (node.querySelector(USER_SELECTOR)) {
                return !node.querySelector(
                    `${REPLY_SELECTOR}, ${ASSISTANT_SELECTOR}`
                );
            }
        }

        return false;
    }

    // Native shortcuts copy the last response (Ctrl+Shift+C) or the last
    // code block (Ctrl+Shift+;). key codes do not depend on the layout.
    function getShortcutReplies(event) {
        if (!(event.ctrlKey || event.metaKey) ||
            !event.shiftKey || event.altKey) {
            return null;
        }

        const root = getConversationRoot();
        const replies = root
            ? getReplies(root)
            : [...document.querySelectorAll(REPLY_SELECTOR)];

        if (event.code === "KeyC") return replies.slice(-1);
        if (event.code === "Semicolon") return replies;

        return null;
    }

    function handleKeydown(event) {
        const replies = getShortcutReplies(event);

        if (replies && !replies.every(isApproved)) {
            event.preventDefault();
            event.stopImmediatePropagation();

            console.debug(
                "BeSafe: Copy shortcut blocked for an unapproved reply"
            );
        }
    }

    function getControlReplies(control) {
        let turn = control.closest("[data-turn-key]");

        if (!turn) {
            const openTurns = Array.from(document.querySelectorAll(
                'button[aria-expanded="true"]'
            )).map(button =>
                button.closest("[data-turn-key]")
            ).filter(Boolean);

            if (openTurns.length > 1) return [];

            if (openTurns.length === 0) {
                return menuTarget ? [menuTarget] : [];
            }

            turn = openTurns[0];
        }

        return [...turn.querySelectorAll(REPLY_SELECTOR)];
    }

    function isApproved(reply) {
        return Boolean(reply.getAttribute(ID_ATTRIBUTE)) &&
            reply.getAttribute(APPROVED_ATTRIBUTE) === "true";
    }

    const TURN_SELECTOR = "[data-turn-key]";
    const MENU_ITEM_SELECTOR = '[role="menuitem"]';
    const MENU_SELECTOR = '[role="menu"], [data-radix-menu-content]';
    const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], dialog';
    const SHARE_HEADER_SELECTOR =
        'header, [id="conversation-header-actions"], [data-testid="thread-header-right-actions"]';
    const SIDEBAR_SELECTOR =
        '[id="history"], [data-conversation-options-trigger], [data-sidebar-chatgpt-conversation-key]';
    const CONTROL_SELECTOR =
        `button, [role="button"], ${MENU_ITEM_SELECTOR}, a[href]`;
    const ASSISTANT_CONTENT_SELECTOR =
        `${ASSISTANT_SELECTOR}, [data-conversation-role="assistant"], [data-message-author-role="assistant"]`;
    const NUMBERED_TURN_PREFIX = "conversation-turn-";

    function getShareAction(control) {
        const testId = control.getAttribute("data-testid") || "";
        const labels = [
            control.getAttribute("aria-label"),
            control.getAttribute("title"),
            control.textContent
        ].map(value => (value || "").trim().replace(/\s+/g, " "));
        const dialog = control.closest(DIALOG_SELECTOR);
        if (!dialog && control.matches("a[href]") && !testId &&
            !control.matches('[role="button"], [role="menuitem"]')) return null;

        const chatContext = control.closest(
            `${TURN_SELECTOR}, ${MENU_ITEM_SELECTOR}, ${SHARE_HEADER_SELECTOR}, ${SIDEBAR_SELECTOR}`
        );

        // Share prompt exports the user's message.
        if (/^share-prompt-link-turn-action/.test(testId) ||
            (isUserMessageControl(control) &&
                labels.some(label => /^(share prompt|שיתוף ההנחיה)$/i.test(label)))) {
            return null;
        }

        const linkId = /^(?:copy-share-link|share-link-(?:copy|button|create|update)|share-chat-link)(?:-|$)/i;
        const genericLinkId = /^(?:copy|create|update)-link(?:-|$)/i;
        const linkLabel = /^(?:(?:copy|create|update)(?: and copy)? (?:public |shared )?link|share link|העתקת? (?:ה)?קישור|יצירת קישור|עדכון קישור)$/i;
        if (linkId.test(testId) || ((dialog || chatContext) &&
            (genericLinkId.test(testId) || labels.some(label => linkLabel.test(label))))) {
            return "Share link";
        }

        if (/^(?:share-(?:chat|conversation|response|message|turn|link-turn)|(?:sidebar|history)-(?:chat-)?share)(?:-|$)/i.test(testId) ||
            labels.some(label => /^(?:share (?:this )?(?:chat|conversation|response)|שיתוף (?:השיחה|התשובה))$/i.test(label)) ||
            ((dialog || chatContext) &&
                labels.some(label => /^(share|שתף|שתפי|שיתוף)$/i.test(label)))) {
            return dialog ? "Share link" : "Share";
        }

        return null;
    }

    function getShareMenuTrigger(control) {
        const menu = control.closest(MENU_SELECTOR);
        const menuId = menu?.getAttribute("id");
        const labelledBy = menu?.getAttribute("aria-labelledby");
        const open = [...document.querySelectorAll('[aria-expanded="true"]')];
        const related = open.filter(trigger =>
            (menuId && trigger.getAttribute("aria-controls") === menuId) ||
            (labelledBy && trigger.getAttribute("id") === labelledBy)
        );
        if (related.length === 1) return related[0];
        if (related.length || labelledBy || open.length !== 1) return null;
        const trigger = open[0];
        return trigger.getAttribute("aria-controls") ? null : trigger;
    }

    function getSidebarConversationId(control) {
        const marker = control.closest(
            '[data-conversation-options-trigger], [data-sidebar-chatgpt-conversation-key]'
        );
        const id = marker?.getAttribute("data-conversation-options-trigger") ||
            marker?.getAttribute("data-sidebar-chatgpt-conversation-key");
        if (id) return id;

        const link = control.closest("a[href]");
        const links = link ? [link] : [...(control.parentElement?.querySelectorAll("a[href]") || [])];
        const ids = new Set(links.map(item => {
            const href = item.getAttribute("href");
            return href.startsWith("/") && !href.startsWith("//")
                ? getRouteId(href.split(/[?#]/)[0])
                : "";
        }).filter(Boolean));
        return ids.size === 1 ? [...ids][0] : null;
    }

    function getShareScope(control) {
        const root = getConversationRoot();
        if (!root || location.pathname !== path) return null;

        const testId = control.getAttribute("data-testid") || "";
        const menuItem = control.closest(MENU_ITEM_SELECTOR);
        const source = (menuItem && getShareMenuTrigger(menuItem)) || control;
        const turn = source.closest(TURN_SELECTOR);
        if (turn) return { root, turn, path };

        if (source.closest(SIDEBAR_SELECTOR) ||
            /^(?:history-item-|(?:sidebar|history)-.*share)/.test(source.getAttribute("data-testid") || "")) {
            const id = getSidebarConversationId(source);
            return id && id === getRouteId(path) ? { root, path } : null;
        }

        if (source.closest(SHARE_HEADER_SELECTOR) ||
            /^(?:share-chat-button|share-conversation-button|conversation-options-button)$/.test(
                source.getAttribute("data-testid") || ""
            ) || (!menuItem && /^(?:share-chat|share-conversation)(?:-|$)/.test(testId))) {
            return { root, path };
        }

        return null;
    }

    function hasCompleteHistory(root) {
        // ChatGPT can unload offscreen turns. A placeholder, a numbering gap,
        // or a missing tail previously seen in this root leaves history unreviewable.
        const messages = `${USER_SELECTOR}, ${REPLY_SELECTOR}`;
        const hasMessages = element => element.matches(messages) || element.querySelector(messages);
        const unloaded = [...root.querySelectorAll("[data-virtualized-turn]")]
            .some(slot => !hasMessages(slot));
        const turns = [...root.querySelectorAll("[data-testid]")]
            .filter(element => /^conversation-turn-\d+$/.test(element.getAttribute("data-testid")));
        const numbers = turns.map(element =>
            Number(element.getAttribute("data-testid").slice(NUMBERED_TURN_PREFIX.length))
        );
        const previous = historyBounds.get(root);
        const first = previous?.first === 0 || numbers.includes(0) ? 0 : 1;
        const last = numbers.reduce((highest, number) => Math.max(highest, number), previous?.last ?? 0);
        historyBounds.set(root, { first, last });
        const expected = last - first + 1;
        return !unloaded && turns.every(hasMessages) &&
            new Set(numbers).size === expected && numbers.length === expected;
    }

    function isShareScopeApproved(scope) {
        if (!scope || scope.path !== location.pathname ||
            scope.root !== getConversationRoot()) return false;

        const { root, turn } = scope;
        const rootId = getNativeId(root);
        const routeId = getRouteId(scope.path);
        if (routeId && rootId !== routeId && !rootId?.startsWith("local-chatgpt")) return false;
        if (turn && !root.contains(turn)) return false;
        if (!turn && (!hasCompleteHistory(root) || active || getStopButton())) return false;

        const area = turn || root;
        const replies = getReplies(area);
        return replies.length > 0 && (!turn || replies.length === 1) &&
            [...area.querySelectorAll(ASSISTANT_CONTENT_SELECTOR)].every(
                element => replies.includes(element.closest(REPLY_SELECTOR))
            ) && replies.every(reply => {
                const record = approvedText.get(reply);
                return isApproved(reply) && isHistoricalTurnReady(reply) &&
                    record?.id === reply.getAttribute(ID_ATTRIBUTE) &&
                    record.text === getFinalText(reply);
            });
    }

    function getApprovedShareScope(control) {
        const dialog = control.closest(DIALOG_SELECTOR);
        if (!dialog) {
            const scope = getShareScope(control);
            return isShareScopeApproved(scope) ? scope : null;
        }

        if (!shareDialog || shareDialog.previousDialogs.includes(dialog)) return null;
        // Bind the follow-up controls to the new dialog opened by the approved Share action.
        shareDialog.element ??= dialog;
        if (shareDialog.element !== dialog) return null;
        if (!isShareScopeApproved(shareDialog.scope)) shareDialog = null;
        return shareDialog?.scope ?? null;
    }

    // The same checks hide controls and block activation. Unknown targets fail closed.
    function getBlockedControlName(control) {
        const shareAction = getShareAction(control);
        if (shareAction) {
            return getApprovedShareScope(control) ? null : shareAction;
        }

        if (!control.matches(MENU_ITEM_SELECTOR) &&
            (!control.matches("button") || !control.closest(TURN_SELECTOR))) return null;

        const name = isReadAloud(control) ? "Read Aloud"
            : isCopy(control) ? "Copy"
                : null;

        if (!name || (name === "Copy" && isUserMessageControl(control))) {
            return null;
        }

        const replies = getControlReplies(control);

        return !replies.length || !replies.every(isApproved)
            ? name
            : null;
    }

    // Blocked controls are also hidden. They render outside the reply
    // and change with approval, menus and navigation, so every relevant
    // change re-checks them. Clicks stay blocked if hiding fails.
    const HIDDEN_CONTROL_ATTRIBUTE = "data-besafe-control-hidden";

    function syncControls() {
        const blocked = new Set();

        for (const control of document.querySelectorAll(CONTROL_SELECTOR)) {
            if (!getBlockedControlName(control)) continue;

            blocked.add(control);

            if (control.getAttribute(HIDDEN_CONTROL_ATTRIBUTE) === null) {
                control.setAttribute(HIDDEN_CONTROL_ATTRIBUTE, "");
            }
        }

        for (const control of document.querySelectorAll(
            `[${HIDDEN_CONTROL_ATTRIBUTE}]`
        )) {
            if (!blocked.has(control)) {
                control.removeAttribute(HIDDEN_CONTROL_ATTRIBUTE);
            }
        }
    }

    function installControlStyle() {
        if (typeof document.createElement !== "function") return null;

        const style = document.createElement("style");

        style.textContent =
            `[${HIDDEN_CONTROL_ATTRIBUTE}] { display: none !important; }`;

        (document.head || document.documentElement).append(style);

        return style;
    }

    const controlObserver = new MutationObserver(syncControls);

    const inputEvents = ["keydown", "pointerdown", "click", "auxclick"];

    function blockControl(event, name) {
        event.preventDefault();
        event.stopImmediatePropagation();
        console.debug(`BeSafe: ${name} blocked for unapproved content`);
    }

    function handleInput(event) {
        const click = !event.type || event.type === "click";
        const activation = event.type !== "keydown" ||
            ["Enter", " "].includes(event.key);
        if (activation && event.target instanceof Element) {
            handleNavigation();
            const control = event.target.closest(MENU_ITEM_SELECTOR) ||
                event.target.closest(CONTROL_SELECTOR);
            const shareAction = control && getShareAction(control);
            if (shareAction) {
                const scope = getApprovedShareScope(control);
                if (!scope) {
                    blockControl(event, shareAction);
                    return;
                }
                if (!control.closest(DIALOG_SELECTOR) && (click || event.type === "keydown")) {
                    shareDialog = { scope, previousDialogs: [...document.querySelectorAll(DIALOG_SELECTOR)] };
                }
                if (click) menuTarget = null;
                return;
            } else if (click && !shareDialog?.element) {
                shareDialog = null;
            }
        }

        if (event.type === "keydown") {
            handleKeydown(event);
            return;
        }

        if (click) handleClick(event);
    }

    function handleClick(event) {
        handleNavigation();

        if (!(event.target instanceof Element)) return;

        const target = event.target;
        const button = target.closest("button");
        const menuItem = target.closest('[role="menuitem"]');

        const control = menuItem ||
            (button?.closest("[data-turn-key]") ? button : null);

        // Read Aloud and Copy controls sit outside the hidden reply, so
        // hiding the text does not disable them.
        const name = control ? getBlockedControlName(control) : null;

        if (name) {
            blockControl(event, name);
            return;
        }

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

        if (
            menuItem &&
            /^(retry|regenerate|try again)$/i.test(
                menuItem.textContent.trim()
            )
        ) {
            const root = getConversationRoot();
            const reply = menuTarget;

            menuTarget = null;

            if (!reply || !root?.contains(reply)) {
                const replies = root
                    ? getReplies(root)
                    : [...document.querySelectorAll(REPLY_SELECTOR)];

                for (const item of replies) {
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
        trackRoot();
        syncControls();

        const streaming = Boolean(getStopButton());
        const now = Date.now();

        if (streaming && !wasStreaming && !active) {
            startResponse();
        }

        wasStreaming = streaming;

        if (!active) {
            refreshBaseline();

            // Review existing replies when no generation is active.
            if (!streaming) {
                reviewHistoricalReplies(
                    previousRepliesRoot,
                    now
                );
            }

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

            if (
                text &&
                (
                    !work.baseline.has(reply) ||
                    text !== work.baseline.get(reply)
                )
            ) {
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
            refreshBaseline();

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
                refreshBaseline();

                Promise.resolve()
                    .then(() => {
                        if (work.token === currentToken) {
                            return controller.onResponseComplete(
                                work.id,
                                input,
                                createBinding(work)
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
            refreshBaseline();
        }
    }

    const MESSAGE_SELECTOR =
        `${USER_SELECTOR}, ${ASSISTANT_SELECTOR}, ${REPLY_SELECTOR}`;

    function getThinkingElements() {
        const root = getConversationRoot();

        if (!root) return [];

        return [
            ...root.querySelectorAll("[data-response-starting]")
        ].filter(element =>
            !element.matches(MESSAGE_SELECTOR) &&
            !element.querySelector(MESSAGE_SELECTOR)
        );
    }

    trackRoot();
    refreshBaseline();

    for (const reply of document.querySelectorAll(REPLY_SELECTOR)) {
        if (isApproved(reply)) guardApproval(reply);
    }

    for (const type of inputEvents) {
        document.addEventListener(type, handleInput, true);
    }

    approvalObserver.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [APPROVED_ATTRIBUTE]
    });

    const controlStyle = installControlStyle();

    controlObserver.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
            ID_ATTRIBUTE, APPROVED_ATTRIBUTE, ROOT_ATTRIBUTE,
            "aria-expanded", "aria-label", "aria-controls", "aria-labelledby",
            "id", "role", "title", "href", "data-testid", "data-conversation-options-trigger",
            "data-sidebar-chatgpt-conversation-key", "data-talvt-turn-state",
            "hidden", "inert", "aria-hidden", "data-virtualized-turn"
        ]
    });

    syncControls();

    const timer = setInterval(monitor, CHECK_INTERVAL);

    function stopAdapter() {
        clearInterval(timer);
        approvalObserver.disconnect();
        controlObserver.disconnect();
        controlStyle?.remove();

        for (const control of document.querySelectorAll(
            `[${HIDDEN_CONTROL_ATTRIBUTE}]`
        )) {
            control.removeAttribute(HIDDEN_CONTROL_ATTRIBUTE);
        }

        for (const type of inputEvents) {
            document.removeEventListener(type, handleInput, true);
        }

        active = null;
        menuTarget = null;
        shareDialog = null;
        lastRoot = null;
        lastRootPath = null;
        lastRootNativeId = null;
        staleRoot = null;
        previousRepliesRoot = null;

        previousReplies.clear();

        historicalReplies = new WeakMap();
        currentResponseIds.clear();
        historicalPending = null;
        historicalRoot = null;
    }

    stopAdapter.getThinkingElements = getThinkingElements;

    return stopAdapter;
}
