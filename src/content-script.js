// Temporary test controller.

const testController = {

    onResponseStart(id) {
        console.log("START", id);
    },

    async onResponseComplete(id, data) {
        console.log("COMPLETE", id);
        console.log("Question length:", data.question.length);
        console.log("Response length:", data.response.length);
        console.log("History count:", data.history.length);
        console.log("History roles:",
            data.history.map(message => message.role)
        );
    },

    onResponseCancelled(id) {
        console.log("CANCELLED", id);
    },

    onConversationChange() {
        console.log("CONVERSATION CHANGED");
    },

    onResponseError(id) {
        console.log("EXTRACTION ERROR", id);
    }
};

startChatGPTAdapter(testController);

console.log("ChatGPT adapter loaded");