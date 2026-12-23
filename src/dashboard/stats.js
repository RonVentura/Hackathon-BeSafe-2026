// Turns saved filter decisions into the numbers shown on the parent dashboard.
// It only calculates. It does not read the database or touch the page.

// Rounds the shares so that together they always add up to 100.
function toPercentages(counts) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) return counts.map(() => 0);

  const exact = counts.map(count => count * 100 / total);
  const percentages = exact.map(Math.floor);
  const missing = 100 - percentages.reduce((sum, value) => sum + value, 0);
  // Give the missing points to the shares that lost the most in rounding down.
  exact
    .map((value, index) => ({ index, lost: value - percentages[index] }))
    .sort((a, b) => b.lost - a.lost)
    .slice(0, missing)
    .forEach(({ index }) => { percentages[index] += 1; });
  return percentages;
}

function computeStats(records) {
  const actions = { ALLOW: 0, REWRITE: 0, BLOCK: 0 };
  const severity = { low: 0, medium: 0, high: 0 };
  const hours = new Array(24).fill(0);
  const sites = {
    chatgpt: { replies: 0, conversations: 0 },
    gemini: { replies: 0, conversations: 0 },
    unknown: { replies: 0, conversations: 0 }
  };
  const conversations = new Set();
  let total = 0;
  let withoutConversation = 0;

  for (const { result, savedAt, site, conversationId } of records) {
    if (!Object.hasOwn(actions, result?.action)) continue;
    total += 1;
    actions[result.action] += 1;
    if (result.action !== "ALLOW" && Object.hasOwn(severity, result.severity)) {
      severity[result.severity] += 1;
    }
    hours[new Date(savedAt).getHours()] += 1;

    // Records saved before the dashboard existed have no site or conversation.
    const siteStats = sites[site === "chatgpt" || site === "gemini" ? site : "unknown"];
    siteStats.replies += 1;
    if (!conversationId) {
      withoutConversation += 1;
      continue;
    }
    const conversation = `${site}:${conversationId}`;
    if (!conversations.has(conversation)) {
      conversations.add(conversation);
      siteStats.conversations += 1;
    }
  }

  const [ALLOW, REWRITE, BLOCK] = toPercentages([actions.ALLOW, actions.REWRITE, actions.BLOCK]);
  const busiest = Math.max(...hours);
  return {
    total,
    conversations: conversations.size,
    withoutConversation,
    actions,
    percentages: { ALLOW, REWRITE, BLOCK },
    severity,
    hours,
    peakHours: busiest === 0 ? [] : hours.flatMap((count, hour) => count === busiest ? [hour] : []),
    sites
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { computeStats, toPercentages };
}
