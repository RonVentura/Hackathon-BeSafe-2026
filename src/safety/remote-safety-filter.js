// Sends the answer to the background script, which asks our server.
const remoteSafetyFilter = {
  async checkResponse(input) {
    return chrome.runtime.sendMessage({ type: "besafe-check", input });
  }
};
