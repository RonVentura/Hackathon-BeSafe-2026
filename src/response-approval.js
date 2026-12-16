/** Bind native visibility to the reviewed element without queuing a reveal in the card renderer. */
function protectOriginalApprovals(view) {
  const approved = new Map();

  function matches(responseId, { element, isCurrent }) {
    if (!element.isConnected || element.getAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE) !== responseId) return false;
    const replies = document.querySelectorAll(`[${BESAFE_RESPONSE_ID_ATTRIBUTE}="${CSS.escape(responseId)}"]`);
    return replies.length === 1 && replies[0] === element && isCurrent();
  }

  function revoke(responseId) {
    const approval = approved.get(responseId);
    approved.delete(responseId);
    approval?.element.removeAttribute(BESAFE_APPROVED_ATTRIBUTE);
  }

  function validateApprovals() {
    for (const [responseId, approval] of approved) {
      if (!matches(responseId, approval)) revoke(responseId);
    }
    // A host page can clone the marker along with the markup. Only the bound element owns approval.
    for (const element of document.querySelectorAll(`[${BESAFE_APPROVED_ATTRIBUTE}]`)) {
      const responseId = element.getAttribute(BESAFE_RESPONSE_ID_ATTRIBUTE);
      if (approved.get(responseId)?.element !== element) element.removeAttribute(BESAFE_APPROVED_ATTRIBUTE);
    }
  }

  validateApprovals();
  const observer = new MutationObserver(validateApprovals);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true
  });

  return {
    ...view,
    showOriginalResponse(responseId, approval) {
      if (!matches(responseId, approval)) return false;
      view.discardResponse(responseId);
      if (!matches(responseId, approval)) return false;
      approved.set(responseId, approval);
      approval.element.setAttribute(BESAFE_APPROVED_ATTRIBUTE, "true");
      return true;
    },
    hideResponse(responseId) {
      revoke(responseId);
      view.hideResponse(responseId);
    },
    showStatus(responseId, status, options) {
      revoke(responseId);
      view.showStatus(responseId, status, options);
    },
    showReplacement(responseId, text, options) {
      revoke(responseId);
      view.showReplacement(responseId, text, options);
    },
    discardResponse(responseId) {
      revoke(responseId);
      view.discardResponse(responseId);
    }
  };
}
