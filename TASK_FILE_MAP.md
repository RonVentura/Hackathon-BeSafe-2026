# Where to implement each task

The manifest currently targets ChatGPT. The table maps the work needed to run the same controller and UI on ChatGPT and Gemini.

| Board task | Files | What belongs there |
| --- | --- | --- |
| Implement Gemini Content Script | [Gemini adapter](src/adapters/gemini-adapter.js), [content script](src/content-script.js), [manifest](manifest.json) | Register the Gemini site and start its adapter from the shared entry point. |
| Extract Gemini Messages & Detect Streaming | [Gemini adapter](src/adapters/gemini-adapter.js) | Identify the outer reply container and native thinking elements, share verified thinking selectors with the UI owner, and follow the shared tagging and lifecycle rules below. |
| Build Safety Filter Prompt | [Safety filter prompt](src/safety/safety-filter-prompt.md) | Define review rules and the expected decision format. |
| Implement Mock Filter Engine | [Mock safety filter](src/safety/mock-safety-filter.js) | Implement `checkResponse` with deterministic local rules and return a `FilterResult`. |
| Define Shared Architecture & Interfaces | [Architecture](ARCHITECTURE.md), [response contracts](src/response-contracts.js) | Define reply identity, approval, lifecycle events, and the controller-to-UI instructions for both platforms. |
| Implement Main Controller | [Response controller](src/response-controller.js) | Own filter calls and safety decisions. Validate results, recheck rewrites before display, handle retries, and invalidate stale checks and UI instructions. |
| Show a Banner on ChatGPT & Gemini | [Safety banner](src/ui/safety-banner.js), [banner styles](src/ui/safety-banner.css) | Render shared progress and error cards. Wire retry to the controller's `retryCheck(responseId)`. |
| Hide and Replace Responses & Show Filter Result | [Response protection styles](src/ui/response-protection.css), [response view](src/ui/response-view.js), [safety banner](src/ui/safety-banner.js), [manifest](manifest.json) | Load protection CSS before first paint. Use adapter-verified selectors so native thinking stays hidden through final reply approval, even when nested inside the reply. Resolve UI instructions by response ID and clear stale instructions and cards. |
| Build Local Streaming Test Page | [Streaming test page](tests/streaming/streaming-test-page.html), [streaming simulator](tests/streaming/streaming-simulator.js) | Exercise streaming, cancellation, late tagging, and regeneration locally. Run platform-specific cases from the [integration checks](ARCHITECTURE.md#integration-checks) on both sites. |
| Create Filter Test Cases | [Filter cases](tests/safety/filter-cases.js), [mock filter tests](tests/safety/mock-safety-filter.test.js) | Define sample conversations and compare their expected decisions with the mock filter's results. |
| Implement ChatGPT Content Script | [ChatGPT adapter](src/adapters/chatgpt-adapter.js), [content script](src/content-script.js), [manifest](manifest.json) | Start the ChatGPT adapter from the shared content script using the existing host match. |
| Extract ChatGPT Messages & Detect Streaming | [ChatGPT adapter](src/adapters/chatgpt-adapter.js) | Identify the outer reply container and native thinking elements, share verified thinking selectors with the UI owner, and follow the shared tagging and lifecycle rules below. |

Both adapters tag the outer reply container with `data-besafe-response-id` and report streaming, completion, cancellation, and conversation changes. On regeneration, they clear the separate `data-besafe-approved` state before the new reply can paint, assign a fresh ID, and report which generation it replaces. The response view sets approval only when the controller instructs it to reveal the original. See the [reply identity and visibility contract](ARCHITECTURE.md#reply-identity-and-visibility).

Adapter owners bind extracted final replies to their generation and distinguish thinking elements from reviewed reply text. The UI owner keeps thinking hidden with manifest-loaded CSS that works before JavaScript and independently of reply approval. The test owner verifies first-paint hiding and final-approval behavior on both platforms.

## Adapter migration

1. Accept the initial conversation token as the second argument to `startChatGPTAdapter(controller, initialToken)` or `startGeminiAdapter(controller, initialToken)`.
2. On a real chat switch, refresh the adapter's current token with `controller.onConversationChange()` before scheduling work for the new chat. A return visit always gets a fresh token. Keep the existing token when a temporary ChatGPT route becomes a saved route for the same conversation.
3. Capture the current token when work begins or is queued. Use that captured value in `controller.onResponseStart(token, responseId, replacesResponseId)`. Drop obsolete work before tagging or extracting a DOM reply. Assign a fresh response ID for each generation, including regeneration.
4. Keep the existing completion, cancellation, and extraction-error calls with the same response ID. Test delayed starts and approvals across a chat switch and return visit.

For example, keep the token when `/c/local-chatgpt-123` becomes `/c/saved-456` and the adapter can confirm the saved chat continues the same active conversation. If the user opens an unrelated chat from the sidebar while the temporary reply is streaming, call `onConversationChange()` and drop the temporary chat's pending work before tagging replies in the new chat. A saved-looking URL and an active stream alone do not establish continuity.

Tokenless starts leave the reply hidden until the adapter owner migrates the call. The UI and filter continue to use their existing interfaces.
