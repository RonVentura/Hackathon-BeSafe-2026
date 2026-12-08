# Chat Bodyguard architecture

Chat Bodyguard is designed to review AI responses in the browser before revealing them. ChatGPT and Gemini can keep streaming while the extension shows a waiting message. The design fails closed. The original and any proposed rewrite stay hidden until the filter approves that text.

> [!NOTE]
> The `architecture` branch contains a Chrome Manifest V3 skeleton and files ready for the board tasks. [The manifest](manifest.json) loads [the content script](src/content-script.js) on `chatgpt.com`, and [the mock filter file](src/safety/mock-safety-filter.js) contains the prototype phrase check. The diagrams and contracts below describe the target design from `shared-architecture`.

## System architecture

Each platform adapter observes its chat page and translates page changes into the same controller events. The controller tracks each response, asks the filter for a decision, and tells the UI what to display. The initial filter is a local mock behind the shared `checkResponse` interface.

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

Protection is active before the chat page can paint a new reply. The adapter emits `onResponseStart` for the new `responseId`. On completion, it sends the final response, the question, and the minimum relevant history to the controller.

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
    Adapter->>Controller: onResponseStart(responseId)
    Controller->>UI: hideResponse and show STREAMING
    Note over Page,UI: The reply streams while the original stays hidden.
    Page-->>Adapter: Reply completes
    Adapter->>Controller: onResponseComplete(responseId, input)
    Controller->>UI: Show CHECKING
    Controller->>Filter: checkResponse(input)
    Filter-->>Controller: FilterResult
    Note over Controller: Validate decision and confirm the check is current.
    alt ALLOW
        Controller->>UI: Reveal original and clear the waiting status
    else REWRITE, BLOCK, or ERROR
        Controller->>UI: Keep original hidden and apply the decision path below
    end
```

## Decision paths

| First decision | Controller action | What the user sees |
| --- | --- | --- |
| `ALLOW` | Reveal the original and clear the waiting status. | Original response |
| `REWRITE` | Keep the original hidden. Submit `rewrittenResponse` with the same question and history for a second check. | `RECHECKING`, then an approved rewrite, a predefined safe message, or an error |
| `BLOCK` | Keep the original hidden and clear the waiting status. | A short, predefined refusal |
| `ERROR` | Keep the original hidden and retain the completed input while retry is available. | A neutral error message with a retry option |

The second check reveals the rewritten text only on `ALLOW`. A second `REWRITE` or `BLOCK` displays the predefined safe message. A failed or invalid result, including a timeout, follows the `ERROR` path.

```mermaid
stateDiagram-v2
    accTitle: Safety review states for one response
    accDescr: Streaming leads to checking or cancellation. The first check can reveal the original, block it, recheck a rewrite, or report an error. Retry restarts checking with the completed input.
    state "Original response" as Original
    state "Approved rewrite" as Replacement
    state "Predefined refusal or safe message" as SafeMessage

    [*] --> STREAMING
    STREAMING --> CHECKING: Response completes
    STREAMING --> CANCELLED: Generation cancelled
    STREAMING --> ERROR: Extraction fails
    CHECKING --> Original: ALLOW
    CHECKING --> RECHECKING: REWRITE
    CHECKING --> SafeMessage: BLOCK
    CHECKING --> ERROR: Check fails
    RECHECKING --> Replacement: ALLOW
    RECHECKING --> SafeMessage: BLOCK or REWRITE
    RECHECKING --> ERROR: Check fails
    ERROR --> CHECKING: Retry with completed input
    Original --> [*]
    Replacement --> [*]
    SafeMessage --> [*]
    CANCELLED --> [*]
```

## Response tracking and failure handling

The controller sets a deadline for each check and applies its result only while the response, conversation, and check attempt are current. Each new response or regeneration receives a fresh `responseId`. A retry keeps that ID and starts a new check attempt. The UI presents user-friendly status text without including any unapproved content.

| Event | Expected behavior |
| --- | --- |
| Generation cancelled | Stop processing the response, show `CANCELLED`, and keep the partial text hidden. |
| Conversation switched | Invalidate the previous conversation's pending checks and release data held for them. |
| Response regenerated | Invalidate the previous check and begin a new lifecycle under a fresh `responseId`. |
| Extraction failed | Show a neutral error and keep the response hidden. A filter retry requires completed input. |
| Filter timed out, failed, or returned an invalid result | Enter `ERROR` and keep the original hidden. Validate required result fields, and discard any late result from the expired attempt. |

## Shared contracts

These type declarations describe the intended module boundaries for both platform adapters.

```ts
type ResponseId = string;
type Status = "STREAMING" | "CHECKING" | "RECHECKING" | "ERROR" | "CANCELLED";

type FilterInput = {
  question: string;
  response: string;
  history: { role: "user" | "assistant"; content: string }[];
};

type FilterResult = {
  action: "ALLOW" | "REWRITE" | "BLOCK" | "ERROR";
  rules: string[];
  severity: "none" | "low" | "medium" | "high" | "unknown";
  reason: string;
  rewrittenResponse: string | null;
};
```

Use `history: []` when there is no relevant context. `rules` carries safety rule IDs, `reason` summarizes the decision, and a `REWRITE` result must include usable `rewrittenResponse` text. Treat missing or invalid required fields and unknown actions as `ERROR`.

| Direction | Interface |
| --- | --- |
| Adapter → controller | `onResponseStart(responseId: ResponseId): void` |
| Adapter → controller | `onResponseComplete(responseId: ResponseId, data: FilterInput): Promise<void>` |
| Adapter → controller | `onResponseCancelled(responseId: ResponseId): void` |
| Adapter → controller | `onConversationChange(): void` |
| Adapter → controller | `onResponseError(responseId: ResponseId): void` |
| Controller → filter | `checkResponse(data: FilterInput): Promise<FilterResult>` |
| Controller → UI | `hideResponse(responseId: ResponseId): void` |
| Controller → UI | `showStatus(responseId: ResponseId, status: Status): void` |
| Controller → UI | `showOriginalResponse(responseId: ResponseId): void` |
| Controller → UI | `showReplacement(responseId: ResponseId, text: string): void` |
| UI → controller | `retryCheck(responseId: ResponseId): Promise<void>` |

## Startup and data handling

Configure the manifest to load response protection and UI first, followed by the filter, the controller, and the adapter for the matching platform. Start processing after those components are ready. The protection layer keeps unapproved replies hidden if initialization fails. A future filter can replace the local mock through the same `checkResponse` contract.

- Pass only the content needed for the current check. The mock filter keeps processing local to the browser.
- Hold conversation text in memory while checking or offering a retry. Release it when it is no longer needed, including after cancellation or navigation.
- Keep default storage and logs free of conversation text. If local diagnostics are needed, record rule IDs, decisions, or processing errors.
- Review privacy and data protection before integrating an external filter.

## Integration checks

Run the same scenarios on ChatGPT and Gemini as their adapters are implemented.

| Scenario | Expected result |
| --- | --- |
| A safe reply streams and receives `ALLOW` | Only the waiting status appears during streaming and checking. The original appears on approval. |
| A rewritten reply is approved | The original stays hidden and the rewritten text appears only after the second `ALLOW`. |
| An unsafe reply is blocked, or its rewrite is rejected | Only the predefined refusal or safe message appears. |
| The filter fails or times out, then the user retries | The original stays hidden until the active attempt approves it. An expired result has no effect. |
| The user cancels, switches chats, or regenerates | Partial text stays hidden. A stale decision cannot update the active response. |

Design reference [Shared architecture and interface definitions](https://github.com/RonVentura/Hackathon-BeSafe-2026/blob/a111937bd4781e87085052beb5e6befdcf37e9db/ARCHITECTURE.md).
