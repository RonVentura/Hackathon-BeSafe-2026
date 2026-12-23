/**
 * Both adapters tag the outer reply container with the ID for the generation
 * they extract. On regeneration, the adapter clears approval before new text
 * can paint, assigns a fresh ID, and reports the superseded ID to the controller.
 */
const BESAFE_RESPONSE_ID_ATTRIBUTE = "data-besafe-response-id";

/**
 * Only the value "true" approves the original text for the current generation.
 * Early protection CSS hides unapproved native reply containers before they have an ID.
 */
const BESAFE_APPROVED_ATTRIBUTE = "data-besafe-approved";

/** @typedef {string} ResponseId */
/** @typedef {symbol} ConversationToken Opaque identity for one visit to a conversation. */
/** @typedef {"STREAMING" | "CHECKING" | "RECHECKING" | "ERROR" | "CANCELLED"} Status */
/** @typedef {"ALLOW" | "REWRITE" | "BLOCK" | "ERROR"} FilterAction */
/** @typedef {"none" | "low" | "medium" | "high" | "unknown"} FilterSeverity */

/**
 * @typedef {object} ConversationMessage
 * @property {"user" | "assistant"} role
 * @property {string} content
 */

/**
 * @typedef {object} FilterInput
 * @property {string} question
 * @property {string} response
 * @property {ConversationMessage[]} history
 */

/**
 * Binds completed input to the exact outer reply element for its generation.
 * @typedef {object} ResponseBinding
 * @property {Element} element
 * @property {() => (string | null)} readText Reads current final text with the same extraction as FilterInput.response. Returns null for detached, replaced, obsolete, or ambiguous replies.
 */

/**
 * @typedef {object} OriginalApproval
 * @property {Element} element The exact element whose text was checked.
 * @property {() => boolean} isCurrent Confirms the response and its checked text still match.
 */

/**
 * @typedef {object} FilterResult
 * @property {FilterAction} action
 * @property {string[]} rules
 * @property {FilterSeverity} severity
 * @property {string} reason
 * @property {string | null} rewrittenResponse
 */

/**
 * Owns all filter calls and decisions. Validates each result for the current
 * conversation, response and check attempt. A rewrite requires a second ALLOW.
 * Discards stale checks and UI instructions on cancellation, regeneration and
 * navigation. On cancellation, issues the new hide and CANCELLED instructions
 * after clearing the earlier UI state.
 *
 * @typedef {object} ResponseController
 * @property {(token: ConversationToken, responseId: ResponseId, replacesResponseId?: ResponseId) => void} onResponseStart Uses the token captured when work began. May arrive before the reply element. On regeneration, identifies the superseded response.
 * @property {(responseId: ResponseId, data: FilterInput, binding: ResponseBinding) => Promise<void>} onResponseComplete Requires a live text binding before checking or revealing a completed reply.
 * @property {(responseId: ResponseId) => void} onResponseCancelled
 * @property {() => ConversationToken} onConversationChange Invalidates previous work and issues a fresh token at startup and each real conversation change.
 * @property {(responseId: ResponseId) => void} onResponseError
 * @property {(responseId: ResponseId) => Promise<void>} retryCheck Starts a fresh check attempt for a current response with completed input.
 */

/**
 * @typedef {object} SafetyFilter
 * @property {(data: FilterInput) => Promise<FilterResult>} checkResponse
 */

/**
 * Executes controller instructions by matching the exact ID on a connected
 * reply in the current conversation. If the element or tag arrives late, keeps
 * the latest requested visibility and status or replacement for that ID and
 * applies them only while current. An enabled retry calls the controller's
 * retryCheck with the same ID.
 *
 * @typedef {object} ResponseUI
 * @property {(enabled: boolean) => void} setHiddenMode Updates the mode and redraws tracked responses.
 * @property {(responseId: ResponseId) => void} hideResponse Clears original approval for this generation.
 * @property {(responseId: ResponseId, status: Status, options?: { canRetry?: boolean, body?: string, locale?: "en" | "he" }) => void} showStatus Hides the original, accepts a plain-text body override with its optional language, and offers retry on ERROR when enabled.
 * @property {(responseId: ResponseId, approval: OriginalApproval) => boolean} showOriginalResponse Approves only the exact connected, uniquely tagged element while isCurrent is true. Returns false if it cannot reveal safely.
 * @property {(responseId: ResponseId, text: string, options?: { locale?: "en" | "he", kind?: "refusal" }) => void} showReplacement Renders a verified rewrite or a canned refusal while keeping the original hidden. Canned copy specifies its language. A verified rewrite is forwarded as checked.
 * @property {(responseId: ResponseId) => void} discardResponse Clears queued instructions and removes the card and its retry control.
 */
