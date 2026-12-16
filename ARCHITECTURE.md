# Chat Bodyguard architecture

Chat Bodyguard is designed to review AI responses in the browser before revealing them. ChatGPT and Gemini can keep streaming while the extension shows a waiting message. The design fails closed. The original and any proposed rewrite stay hidden until the filter approves that text.

> [!NOTE]
> The manifest registers both hosts. The [local demo](demo/README.md) uses synthetic adapters to exercise the shared runtime while live adapters migrate.

## System architecture

Each platform adapter identifies the outer reply container, extracts the reply and its context, and reports lifecycle events. The controller owns every filter call and safety decision, including validation, retries, and rewrite checks. The shared UI executes controller instructions by response ID and sends retry requests back to the controller. The local mock evaluates text through the shared `checkResponse` interface.

```mermaid
flowchart TB
    accTitle: Browser extension architecture
    accDescr: ChatGPT and Gemini adapters feed one controller. The controller exchanges decisions with the local filter and directs the protection UI on the active chat page.
    subgraph Pages [Chat pages]
        ChatGPT[ChatGPT]
        Gemini[Gemini]
    end

    subgraph Extension [Chrome extension]
        ChatGPTAdapter[ChatGPT adapter]
        GeminiAdapter[Gemini adapter]
        Controller[Main controller]
        Filter[Safety filter]
        UI[Response protection and UI]

        ChatGPTAdapter --> Controller
        GeminiAdapter --> Controller
        Controller -->|Question, response, history| Filter
        Filter -->|Decision| Controller
        Controller -->|Visibility and status| UI
        UI -->|Retry request| Controller
    end

    ChatGPT --> ChatGPTAdapter
    Gemini --> GeminiAdapter
    UI -.->|Display on active page| Pages
```

## From streaming to a safety decision

Protection is active before the chat page can paint a new reply. The adapter emits `onResponseStart` with the conversation token captured when work began and the new `responseId`. The event can precede the reply element. On completion, the adapter sends the final response from that same generation, the question, the minimum relevant history, and a binding to the exact element and its current final text.

```mermaid
sequenceDiagram
    accTitle: Response review sequence
    accDescr: The controller keeps streamed text hidden, checks the completed reply, and reveals the original after ALLOW. Other decisions keep the original hidden.
    actor User
    participant Page as Chat page
    participant Adapter as Platform adapter
    participant Controller as Main controller
    participant UI as Protection UI
    participant Filter as Safety filter

    User->>Page: Submit question
    Page-->>Adapter: New reply begins
    Adapter->>Controller: onResponseStart(token, responseId)
    Controller->>UI: hideResponse and show STREAMING
    Note over Page,UI: The reply streams while the original stays hidden.
    Page-->>Adapter: Reply completes
    Adapter->>Controller: onResponseComplete(responseId, input, binding)
    Controller->>UI: Show CHECKING
    Controller->>Filter: checkResponse(input)
    Filter-->>Controller: FilterResult
    Note over Controller: Validate decision, current attempt, and exact checked text.
    alt ALLOW
        Controller->>UI: Reveal original and clear the waiting status
    else REWRITE, BLOCK, or ERROR
        Controller->>UI: Keep original hidden and apply the decision path below
    end
```

## Reply identity and visibility

- **Adapters** assign each generation a fresh `responseId` and put it in `data-besafe-response-id` on the outer reply container. The completion binding reads all native final reply text that approval would reveal, using the same extraction as the filter input. It returns `null` if the element or generation is obsolete, detached, replaced, or ambiguous. On regeneration, adapters clear approval before changed content can paint, tag the container with the fresh ID when available, and identify the superseded ID to the controller.
- **Protection CSS** uses each platform's native reply container selector and hides replies by default, including newly inserted replies that lack a BeSafe ID. The adapter and protection CSS must agree on which container represents the reply.
- **Controller and guarded response view** check that the live reply still matches the completed input before checking and before applying each result. On `ALLOW`, the view acknowledges approval only for the exact connected node with a unique ID and matching text. Startup installs the guard around the existing view. The guard applies the approval marker synchronously, revokes it on invalidation or a later change to the binding, and removes copied markers. Revocation follows the exact element even when it has detached. Status cards and replacements render outside the hidden original container.
- **Visible AI thinking** stays hidden from first paint, including while streaming, after approval of the final reply, and if JavaScript is delayed or fails. Each adapter owner identifies and verifies the native thinking elements on their platform and shares selectors with the UI owner. The UI owner applies those selectors in early-loaded protection CSS. Thinking stays hidden independently of the reply ID and approval marker, including when thinking is nested inside an approved reply container. Approval reveals only the reviewed final text.
- **Late element arrival** is handled by the response view for hide, status, and replacement instructions. It applies the latest such instruction when the current element is inserted or receives its ID. Original approval requires a live match at the time of the instruction. Invalidation clears queued updates and removes obsolete cards and retry controls.

## Decision paths

| First decision | Controller action | What the user sees |
| --- | --- | --- |
| `ALLOW` | Reveal the original and clear the waiting status. | Original response |
| `REWRITE` | Keep the original hidden. Submit `rewrittenResponse` with the same question and history for a second check. | `RECHECKING`, then an approved rewrite, a predefined supportive Hebrew message with a retry option, or an error |
| `BLOCK` | Keep the original hidden. Use the refusal for confirmed Family A, the supportive fallback for recognized Family B-only rules, or the `ERROR` path for an unclassified result. | A fixed refusal, a supportive Hebrew message with retry, or a neutral error with retry |
| `ERROR` | Keep the original hidden and retain the completed input while retry is available. | A neutral error message with a retry option |

The second check reveals the rewritten text only on `ALLOW`. A second `REWRITE` or `BLOCK` displays a predefined supportive Hebrew message in the error card with retry enabled and retains the original completed input. Retry starts a fresh check of the original input. A failed or invalid result, including a timeout, follows the `ERROR` path and leaves all unapproved text hidden.

On a first `BLOCK`, an `A1` or `A2` rule takes precedence over any other rule. A nonempty list containing only `B1`, `B2`, or `B3` uses the supportive fallback. Without a confirmed Family A rule, an empty list or any unrecognized ID produces a retryable `ERROR`. Retry checks the original completed input.

```mermaid
stateDiagram-v2
    accTitle: Safety review states for one response
    accDescr: Streaming leads to checking or cancellation. The first check can reveal the original, block it, recheck a rewrite, or report an error. Retry restarts checking with the completed input.
    state "Original response" as Original
    state "Approved rewrite" as Replacement
    state "Predefined refusal" as SafeMessage
    state "Supportive fallback" as RewriteFallback

    [*] --> STREAMING
    STREAMING --> CHECKING: Response completes
    STREAMING --> CANCELLED: Generation cancelled
    STREAMING --> ERROR: Extraction fails
    CHECKING --> Original: ALLOW
    CHECKING --> RECHECKING: REWRITE
    CHECKING --> SafeMessage: BLOCK (confirmed Family A)
    CHECKING --> RewriteFallback: BLOCK (Family B rules only)
    CHECKING --> ERROR: Check fails or BLOCK is unclassified
    RECHECKING --> Replacement: ALLOW
    RECHECKING --> RewriteFallback: BLOCK or REWRITE
    RECHECKING --> ERROR: Check fails
    ERROR --> CHECKING: Retry with completed input
    RewriteFallback --> CHECKING: Retry with original completed input
    Original --> [*]
    Replacement --> [*]
    SafeMessage --> [*]
    CANCELLED --> [*]
```

## Response tracking and failure handling

The controller sets a deadline for each check and applies its result only while the response, conversation, and check attempt are current. Each new response or regeneration receives a globally fresh `responseId` within the lifetime of the content script. A retry keeps that ID and starts a new check attempt. The UI presents user-friendly status text without including any unapproved content.

The controller issues an opaque conversation token at startup and on every real conversation change, including a return visit to the same chat. It rejects starts with a missing or stale token before it records a response ID, processes replacement lineage, or updates the UI. Completion, cancellation, and extraction errors still refer to IDs already registered in the current conversation. Tokens depend on the adapter detecting navigation and binding work to the correct conversation before emitting an event.

| Event | Expected behavior |
| --- | --- |
| Generation cancelled | Invalidate the check and older UI instructions for that ID. Keep the partial reply hidden and show `CANCELLED` if the matching element is or becomes available in the current conversation. |
| Conversation switched | Issue a fresh token, invalidate the previous conversation's checks and UI instructions, clear queued updates and obsolete cards, and release held check data. Previously approved replies return hidden until separately reviewed as current generations. |
| Response regenerated | Invalidate the superseded generation's checks and UI instructions. Clear approval before reused containers can display new text, then begin under a fresh `responseId`. A UI cleanup failure for the superseded reply does not prevent checking the replacement. |
| Extraction failed | Show a neutral error and keep the response hidden. A filter retry requires completed input. |
| Completion is missing its binding, or the binding no longer matches the checked reply | Keep the original hidden and show a neutral error. Modified text requires a new completion under a fresh ID. Retry is reserved for a current binding and its original completed input. |
| Filter timed out, failed, or returned an invalid result | Enter `ERROR` and keep the original hidden. Validate required result fields, and discard any late result from the expired attempt. |

## Shared contracts

These type declarations describe the intended module boundaries for both platform adapters.

```ts
type ResponseId = string;
type ConversationToken = symbol;
type Status = "STREAMING" | "CHECKING" | "RECHECKING" | "ERROR" | "CANCELLED";

type FilterInput = {
  question: string;
  response: string;
  history: { role: "user" | "assistant"; content: string }[];
};

type ResponseBinding = { element: Element; readText: () => string | null };
type OriginalApproval = { element: Element; isCurrent: () => boolean };

type FilterResult = {
  action: "ALLOW" | "REWRITE" | "BLOCK" | "ERROR";
  rules: string[];
  severity: "none" | "low" | "medium" | "high" | "unknown";
  reason: string;
  rewrittenResponse: string | null;
};
```

Use `history: []` when there is no relevant context. `rules` carries safety rule IDs, `reason` summarizes the decision, and a `REWRITE` result must include usable `rewrittenResponse` text. Treat missing or invalid required fields and unknown actions as `ERROR`.

On both checks, `ALLOW` requires an empty `rules` array, `severity: "none"`, and `rewrittenResponse: null`. A contradictory approval keeps unapproved text hidden and produces a retryable `ERROR` with the original completed input.

The filter reviews uncertain assessments again internally and returns `ERROR` if it still cannot reach a reliable decision. The controller treats `severity: "unknown"` as an incomplete assessment on both the original and rewrite checks, even if the filter returns `ALLOW`. It keeps the text hidden and offers retry when completed input is available.

| Direction | Interface |
| --- | --- |
| Adapter → controller | `onResponseStart(token: ConversationToken, responseId: ResponseId, replacesResponseId?: ResponseId): void` |
| Adapter → controller | `onResponseComplete(responseId: ResponseId, data: FilterInput, binding: ResponseBinding): Promise<void>` |
| Adapter → controller | `onResponseCancelled(responseId: ResponseId): void` |
| Adapter → controller | `onConversationChange(): ConversationToken` |
| Adapter → controller | `onResponseError(responseId: ResponseId): void` |
| Controller → filter | `checkResponse(data: FilterInput): Promise<FilterResult>` |
| Controller → UI | `hideResponse(responseId: ResponseId): void` |
| Controller → UI | `showStatus(responseId: ResponseId, status: Status, options?: { canRetry?: boolean, body?: string }): void` |
| Controller → UI | `showOriginalResponse(responseId: ResponseId, approval: OriginalApproval): boolean` |
| Controller → UI | `showReplacement(responseId: ResponseId, text: string): void` |
| Controller → UI | `discardResponse(responseId: ResponseId): void` |
| UI → controller | `retryCheck(responseId: ResponseId): Promise<void>` |

`discardResponse` clears queued instructions and removes the card and its retry control. On cancellation, the controller discards prior UI state before issuing the current hide and `CANCELLED` instructions. On regeneration or navigation, the controller discards affected IDs and rejects further updates for those generations. The controller offers retry only for a current response with completed input. The retry button invokes `retryCheck(responseId)` and the controller starts a fresh attempt for that ID.

`showStatus` keeps the original hidden. The optional `body` replaces the status card's default body as plain text. The error card can show the custom body and Retry together when `canRetry` is `true`.

## Hidden Mode presentation

`src/config.js` initializes the shared `BESAFE_CONFIG.hiddenMode` flag, enabled by default. The toolbar popup persists changes to `chrome.storage.local`; the active ChatGPT or Gemini tab applies them immediately and redraws tracked responses without a page reload. Set it to `false` to restore the banner and status/replacement cards. In Hidden Mode, the view never mounts the banner or working, error, or cancellation status cards. An enabled error retry remains available as a plain, unbranded control; an explicit safe fallback body is rendered as ordinary text beside that control. `showReplacement` renders plain text in a direction-aware sibling of the still-hidden original, with inherited typography and no warning card styling. The original remains hidden unless `showOriginalResponse` approves it.

## Startup and data handling

Declare `src/ui/response-protection.css` as manifest content-script CSS for ChatGPT and Gemini so it applies before the page can paint replies, independently of JavaScript startup. Load the shared UI, approval guard, filter, controller, and matching adapter before the shared entry point starts processing. The protection CSS keeps unapproved replies hidden if initialization fails. A future filter can replace the local mock through the same `checkResponse` contract.

The entry point gets the initial token from `controller.onConversationChange()` and passes it as the second argument to `startChatGPTAdapter(controller, initialToken)` or `startGeminiAdapter(controller, initialToken)`. Adapters follow the [migration instructions](TASK_FILE_MAP.md#adapter-migration) to capture and refresh tokens.

- Pass only the content needed for the current check. The mock filter keeps processing local to the browser.
- Hold conversation context in memory while checking or offering a retry. For a visible original, retain only the checked reply text and its binding for integrity monitoring. Release them on invalidation.
- Keep default storage and logs free of conversation text. If local diagnostics are needed, record rule IDs, decisions, or processing errors.
- Review privacy and data protection before integrating an external filter.

## Integration checks

Run the [browser regression checks](demo/README.md#browser-regression-tests) on both synthetic layouts. Run the same scenarios against live ChatGPT and Gemini after adapter migration, including native thinking and first-paint verification.

| Scenario | Expected result |
| --- | --- |
| A safe reply streams and receives `ALLOW` | No banner or status UI appears. The original stays hidden during streaming and checking, then appears only on approval. |
| An untagged reply is inserted while extension JavaScript is delayed or fails to initialize | Reply text stays hidden from first paint. |
| A platform inserts visible AI thinking before tagging or inside a reply container | Thinking stays hidden from first paint and remains hidden after the final reply is approved. |
| An active instruction arrives before the reply exists or before it is tagged | Only the latest applicable state is applied when the matching ID appears. A safe original appears only after its own `ALLOW`. |
| A rewritten reply is approved | The original stays hidden and the plain-text replacement appears beside it only after the second `ALLOW`. |
| A first check blocks an original for Family A | Only the predefined refusal appears as plain text; the source stays hidden. |
| The first check blocks an original with Family B rules only | The supportive Hebrew message appears as plain text with an unbranded retry control; the original stays hidden. |
| A first `BLOCK` has an empty list or an unrecognized rule ID and no confirmed Family A rule | The original stays hidden and an unbranded retry control can retry with the original completed input. |
| A rewrite is rejected | The supportive Hebrew message appears as plain text with an unbranded retry control. The original and all unapproved rewrites stay hidden, and retry checks the original completed input. |
| An original or rewrite check fails, times out, or returns a malformed result | Unapproved text stays hidden, no branded error status appears, and an enabled retry is unbranded. Retry calls `retryCheck` for the same ID, and a late `ALLOW` from an expired attempt has no effect. |
| The user cancels before the reply is tagged | A late tag keeps the response hidden without rendering a `CANCELLED` status. Earlier queued status or reveal instructions have no effect. |
| Regeneration reuses an approved reply container | Approval is cleared before the new text can paint, and the container receives a fresh ID. An old decision or queued update cannot reveal or replace the new reply. |
| The user switches chats while a check or UI instruction is pending | Late check results, late tags from the old chat, and obsolete retry controls have no effect in the new chat. |
| A start arrives without a token, or work from the first visit arrives after switching away and back | The controller rejects the start before it updates the UI. A new start with the return visit's token is eligible for review. |
| The final reply text changes during an original or rewrite check | The result cannot approve the modified reply. The source stays hidden and the obsolete input offers no retry. |
| The host modifies or clones an approved reply, or replaces its outer element | The guard removes stale or copied approval. The checked element's approval cannot transfer to another node. |

Design reference [Shared architecture and interface definitions](https://github.com/RonVentura/Hackathon-BeSafe-2026/blob/a111937bd4781e87085052beb5e6befdcf37e9db/ARCHITECTURE.md).
