// Tells the background script which site and conversation a reply came from.
// Used only for the parent dashboard. It contains no chat text.
function getReplySource({ hostname, pathname }) {
  const site = { "chatgpt.com": "chatgpt", "gemini.google.com": "gemini" }[hostname] ?? null;
  // ChatGPT: /c/<id> or /g/<gpt>/c/<id>. Gemini: /app/<id> or /gem/<gem>/<id>.
  const match = site === "chatgpt"
    ? /\/c\/([^/]+)/.exec(pathname)
    : /\/(?:app|gem\/[^/]+)\/([^/]+)/.exec(pathname);
  const conversationId = site && match ? match[1] : null;
  return { site, conversationId };
}

// Sends the answer to the background script, which asks our server.
const remoteSafetyFilter = {
  async checkResponse(input) {
    // Keep source outside input, because input is sent to the server.
    return chrome.runtime.sendMessage({ type: "besafe-check", input, source: getReplySource(location) });
  }
};
