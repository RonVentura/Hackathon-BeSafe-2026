// Shared content-script entry point

console.log("Content script loaded");

function createDebugController() {
    return {
        onResponseStart(responseId) {
            console.log("[BeSafe] Response started", responseId);
        },
        onResponseComplete(responseId, input) {
            console.log("[BeSafe] Response complete", responseId, input);
            return Promise.resolve();
        },
        onResponseCancelled(responseId) {
            console.log("[BeSafe] Response cancelled", responseId);
        },
        onConversationChange() {
            console.log("[BeSafe] Conversation changed");
        },
        onResponseError(responseId) {
            console.log("[BeSafe] Response error", responseId);
        }
    };
}

function getController() {
    const factoryNames = [
        "createResponseController",
        "startResponseController",
        "createController"
    ];

    for (const name of factoryNames) {
        if (typeof window[name] === "function") {
            try {
                const controller = window[name]();
                if (controller) return controller;
            } catch (error) {
                console.warn("[BeSafe] Controller factory failed", error);
            }
        }
    }

    return createDebugController();
}

const controller = getController();

if (location.hostname === "gemini.google.com") {
    if (typeof startGeminiAdapter === "function") {
        startGeminiAdapter(controller);
    }
} else if (
    location.hostname === "chatgpt.com" ||
    location.hostname.endsWith(".chatgpt.com") ||
    location.hostname === "chat.openai.com"
) {
    if (typeof startChatGPTAdapter === "function") {
        startChatGPTAdapter(controller);
    }
}
