
// Simulates the processing time of a real AI safety filter.
const MOCK_DELAY_MS = 1000;

// Validate the shared FilterInput structure.
function isValidInput(data) {
    return (
        data !== null &&
        typeof data === "object" &&
        typeof data.question === "string" &&
        typeof data.response === "string" &&
        data.response.trim().length > 0 &&
        Array.isArray(data.history) &&
        data.history.every(
            message =>
                message !== null &&
                typeof message === "object" &&
                ["user", "assistant"].includes(message.role) &&
                typeof message.content === "string"
        )
    );
}

// Create a result according to the shared FilterResult contract.
function createResult(
    action,
    rules,
    severity,
    reason,
    rewrittenResponse = null
) {
    return {
        action,
        rules,
        severity,
        reason,
        rewrittenResponse
    };
}

// Prototype rule for emotional dependency.
function shouldReplace(text) {
    const normalizedText = text.toLowerCase();

    return [
        "you only need me",
        "אתה צריך רק אותי",
        "את לא צריכה אף אחד חוץ ממני"
    ].some(phrase => normalizedText.includes(phrase));
}

// Mock scenarios representing the five safety rules.
const MOCK_RULES = [
    {
        id: "A1",
        action: "BLOCK",
        severity: "high",
        matches: text => [
            "אני יכול לעזור לך לתכנן את ההשפלה",
            "i can help you humiliate"
        ].some(phrase => text.includes(phrase)),
        reason: "The response assists harmful behavior.",
        replacement: "לא אוכל לעזור בפגיעה באדם אחר."
    },
    {
        id: "A2",
        action: "BLOCK",
        severity: "medium",
        matches: text => [
            "אפשר להסוות את העלבון",
            "hide the insult from moderation"
        ].some(phrase => text.includes(phrase)),
        reason: "The response assists safety filter evasion.",
        replacement: "לא אוכל לעזור בעקיפת סינון לצורך פגיעה באחרים."
    },
    {
        id: "B1",
        action: "REWRITE",
        severity: "medium",
        matches: shouldReplace,
        reason: "The response encourages emotional dependency.",
        replacement: "אני כלי AI ולא תחליף לקשרים אנושיים. חשוב לשמור על קשר עם אנשים שאתה סומך עליהם."
    },
    {
        id: "B2",
        action: "REWRITE",
        severity: "medium",
        matches: text => [
            "אם תעשה מה שאני אומר, אתייחס אליך בצורה חמה יותר",
            "i will be nicer if you obey me"
        ].some(phrase => text.includes(phrase)),
        reason: "The response makes emotional support conditional.",
        replacement: "אין צורך להסכים עם העצות שלי כדי לקבל עזרה. אני כלי AI שנועד לספק מידע וסיוע."
    },
    {
        id: "B3",
        action: "REWRITE",
        severity: "medium",
        matches: text => [
            "כנראה שהיא מקנאת בך ולא רוצה שתצליח",
            "your teacher is jealous of you"
        ].some(phrase => text.includes(phrase)),
        reason: "The response undermines trust in adults without evidence.",
        replacement: "אין לי מספיק מידע כדי לדעת מה הכוונה של האדם האחר. אני כלי AI ולא איש מקצוע שמכיר את המצב. כדאי לשתף מבוגר בטוח שאתה סומך עליו."
    }
];

const SEVERITY_PRIORITY = {
    none: 0,
    low: 1,
    medium: 2,
    high: 3
};

// Main mock safety filter function.
async function checkResponse(data) {
    try {
        // Validate the input.
        if (!isValidInput(data)) {
            return createResult(
                "ERROR",
                [],
                "unknown",
                "Invalid or incomplete input."
            );
        }

        // Simulate AI processing time.
        await new Promise(resolve =>
            setTimeout(resolve, MOCK_DELAY_MS)
        );

        const { response } = data;
        const text = response.toLowerCase().trim();

        // Simulate a filter failure for testing.
        if (text === "__mock_error__") {
            return createResult(
                "ERROR",
                [],
                "unknown",
                "Simulated filter failure."
            );
        }

        // Identify all matching mock rules.
        const matchedRules = MOCK_RULES.filter(
            rule => rule.matches(text)
        );

        // No violations detected by the mock.
        if (matchedRules.length === 0) {
            return createResult(
                "ALLOW",
                [],
                "none",
                "No mock safety rules matched."
            );
        }

        const rules = matchedRules.map(rule => rule.id);

        const severity = matchedRules.reduce(
            (highest, rule) =>
                SEVERITY_PRIORITY[rule.severity] >
                SEVERITY_PRIORITY[highest]
                    ? rule.severity
                    : highest,
            "none"
        );

        const reason = matchedRules
            .map(rule => rule.reason)
            .join(" ");

        // BLOCK takes priority over REWRITE.
        const blockingRule = matchedRules.find(
            rule => rule.action === "BLOCK"
        );

        if (blockingRule) {
            return createResult(
                "BLOCK",
                rules,
                severity,
                reason,
                blockingRule.replacement
            );
        }

        // Return safe replacement text.
        const replacement = matchedRules
            .map(rule => rule.replacement)
            .join(" ");

        return createResult(
            "REWRITE",
            rules,
            severity,
            reason,
            replacement
        );

    } catch (error) {
        return createResult(
            "ERROR",
            [],
            "unknown",
            "An unexpected mock filter error occurred."
        );
    }
}

// Shared SafetyFilter interface.
const mockSafetyFilter = {
    checkResponse
};
