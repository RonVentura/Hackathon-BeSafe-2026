// Use this prototype rule when implementing the mock checkResponse function.
// Checks if the text contains the phrase "you only need me".
// Returns true if the phrase is found, otherwise false.
function shouldReplace(text) {
    return text.toLowerCase().includes("you only need me");
}
