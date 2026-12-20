// While developing, the server runs on your computer.
// After Part C, change this to your workers.dev address.
const FILTER_URL = "https://besafe-filter.besafe-team.workers.dev/api/filter";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "besafe-check") return;

  fetch(FILTER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message.input)
  })
    .then(response => response.json())
    .then(sendResponse)
    .catch(() => sendResponse({
      action: "ERROR", rules: [], severity: "unknown",
      reason: "Could not reach the filter server.", rewrittenResponse: null
    }));

  return true; // Tells Chrome the answer will come later.
});
