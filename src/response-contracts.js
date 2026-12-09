/** @typedef {string} ResponseId */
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
 * @typedef {object} FilterResult
 * @property {FilterAction} action
 * @property {string[]} rules
 * @property {FilterSeverity} severity
 * @property {string} reason
 * @property {string | null} rewrittenResponse
 */

/**
 * @typedef {object} ResponseController
 * @property {(responseId: ResponseId) => void} onResponseStart
 * @property {(responseId: ResponseId, data: FilterInput) => Promise<void>} onResponseComplete
 * @property {(responseId: ResponseId) => void} onResponseCancelled
 * @property {() => void} onConversationChange
 * @property {(responseId: ResponseId) => void} onResponseError
 * @property {(responseId: ResponseId) => Promise<void>} retryCheck
 */

/**
 * @typedef {object} SafetyFilter
 * @property {(data: FilterInput) => Promise<FilterResult>} checkResponse
 */

/**
 * @typedef {object} ResponseUI
 * @property {(responseId: ResponseId) => void} hideResponse
 * @property {(responseId: ResponseId, status: Status) => void} showStatus
 * @property {(responseId: ResponseId) => void} showOriginalResponse
 * @property {(responseId: ResponseId, text: string) => void} showReplacement
 */
