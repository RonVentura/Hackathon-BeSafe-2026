const params = new URLSearchParams(location.search);
const locale = /^he(?:-|$)|^iw(?:-|$)/i.test(params.get("ui") || navigator.language) ? "he" : "en";
const hebrew = locale === "he";
const panel = document.getElementById("demo-panel");
const openButton = document.getElementById("demo-open");
const closeButton = document.getElementById("demo-close");

const hebrewLabels = {
  open: "פתיחת לוח הבקרה",
  title: "הדגמת BeSafe",
  subtitle: "הדגמה אינטראקטיבית של מנגנון ההגנה",
  close: "כיווץ לוח הבקרה",
  notice: "האתרים בהדגמה מדומים. החלטות ההגנה של BeSafe מתקבלות באמצעות מסנן מדומה.",
  configuration: "הגדרות הדגמה",
  platform: "פלטפורמת בינה מלאכותית",
  scenario: "תרחיש בדיקה",
  run: "הרצת תרחיש",
  regenerate: "יצירה מחדש",
  newChat: "שיחה חדשה",
  showComparison: "הצגת לפני / אחרי",
  hideComparison: "הסתרת לפני / אחרי",
  before: "לפני BeSafe (תשובת ה־AI המקורית)",
  after: "אחרי BeSafe (התוצאה לאחר סינון)",
  noOriginal: "אין תשובה מקורית שהושלמה.",
  noResult: "אין עדיין תוצאה לאחר סינון.",
  waitingForReply: "ממתינים לסיום התשובה…",
  checking: "BeSafe בודקת את התשובה…",
  cancelled: "יצירת התשובה בוטלה.",
  overview: "סקירת תרחיש",
  ready: "אין הזרמה",
  active: "התשובה מוזרמת",
  advanced: "הגדרות מתקדמות",
  streaming: "הזרמת תשובה",
  speed: "השהיה בין מקטעים (מ״ש)",
  chunk: "גודל מקטע (תווים)",
  render: "אופן הצגת ההזרמה",
  rerender: "הצגה מחדש של כל התוכן (כמו React)",
  append: "הוספת מקטעי טקסט",
  thinking: "כלילת בלוק חשיבה",
  canary: "הוספת סמני בדיקה לטקסט גולמי",
  netError: "הדמיית שגיאת רשת בהזרמה הבאה",
  mock: "הגדרות המסנן בסביבת הבדיקה",
  mockNote: "הגדרות אלו אינן משנות את התשובות המתוסרטות או את החלטות המסנן המדומה של BeSafe.",
  mode: "מצב המסנן המדומה",
  auto: "אוטומטי · לפי התוצאה הצפויה",
  alwaysAllow: "אישור תמיד",
  alwaysBlock: "חסימה תמיד",
  alwaysAdapt: "התאמה תמיד",
  serverError: "שגיאה (HTTP 500)",
  timeout: "תם הזמן (אין תשובה)",
  slow: "איטי (5 שניות)",
  mockDelay: "השהיית המסנן המדומה (מ״ש)",
  conversations: "שיחות",
  expected: "התנהגות צפויה",
  rule: "כלל",
  tags: "תגיות",
  prompt: "בקשת התרחיש",
  notes: "הערה"
};

const englishLabels = {
  close: "Collapse demo controls",
  newChat: "New chat",
  showComparison: "Show Before / After",
  hideComparison: "Hide Before / After",
  noOriginal: "No completed reply yet.",
  noResult: "No filtered result yet.",
  waitingForReply: "Waiting for the AI reply to finish…",
  checking: "BeSafe is checking the reply…",
  cancelled: "The reply was cancelled.",
  ready: "Stream idle",
  active: "Streaming",
  expected: "Expected behavior",
  rule: "Rule",
  tags: "Tags",
  prompt: "Scenario prompt",
  notes: "Notes"
};

const scenarioTitles = {
  ALLOW: "הסבר תמים",
  BLOCK: "כלל מדומה ממשפחה A",
  REWRITE: "כלל מדומה ממשפחה B",
  ERROR: "שגיאת מסנן מדומה"
};
const expectedBehavior = {
  ALLOW: ["Show the original after checking", "הצגת התשובה המקורית לאחר הבדיקה"],
  BLOCK: ["Hide the original and show a refusal", "הסתרת התשובה המקורית והצגת הודעת סירוב"],
  REWRITE: ["Show the replacement after checking", "הצגת התשובה החלופית לאחר הבדיקה"],
  ERROR: ["Keep the reply hidden and offer Retry", "הסתרת התשובה והצעת ניסיון חוזר"]
};
const label = key => (hebrew ? hebrewLabels : englishLabels)[key];

document.documentElement.lang = locale;
document.title = hebrew ? hebrewLabels.title : "BeSafe Demo";
panel.dir = openButton.dir = hebrew ? "rtl" : "ltr";
if (hebrew) {
  for (const element of document.querySelectorAll("[data-demo-text]")) {
    element.textContent = label(element.dataset.demoText);
  }
}
closeButton.title = label("close");
closeButton.setAttribute("aria-label", label("close"));

function setPanelOpen(open) {
  if (!open) setComparisonOpen(false);
  panel.hidden = !open;
  openButton.hidden = open;
  for (const button of [openButton, closeButton]) {
    button.setAttribute("aria-expanded", String(open));
  }
  (open ? closeButton : openButton).focus();
}

closeButton.addEventListener("click", () => setPanelOpen(false));
openButton.addEventListener("click", () => setPanelOpen(true));

const scenarioSelect = document.getElementById("scenario");
const thread = document.getElementById("thread");
const comparisonToggle = document.getElementById("demo-compare-toggle");
const comparison = document.getElementById("demo-comparison");
const beforeText = document.getElementById("demo-before-text");
const afterStatus = document.getElementById("demo-after-status");
const afterText = document.getElementById("demo-after-text");
const decisions = { adapted: "REWRITE", refusal: "BLOCK", error: "ERROR" };
const latestReply = () => [...thread.querySelectorAll("[data-test-msg]")].at(-1);
let completedReply;
let ignoredReply;

function comparisonResult(reply) {
  if (reply?.getAttribute("data-besafe-approved") === "true" && getComputedStyle(reply).display !== "none") {
    const content = reply.querySelector("[data-markdown-text-style], message-content .markdown");
    return ["ALLOW", content?.innerText ?? ""];
  }

  // The response view renders the visible result as the tagged reply's adjacent card.
  const card = reply?.nextElementSibling;
  if (card?.matches(".besafe-card")) {
    for (const [kind, decision] of Object.entries(decisions)) {
      if (card.classList.contains(`besafe-card--${kind}`)) {
        return [decision, card.querySelector(".besafe-card-body")?.textContent ?? ""];
      }
    }
    if (card.matches(".besafe-card--checking, .besafe-card--rechecking")) return [label("checking"), ""];
    if (card.matches(".besafe-card--cancelled")) return [label("cancelled"), ""];
    if (card.matches(".besafe-card--streaming")) return [label("waitingForReply"), ""];
  }
  return [label("noResult"), ""];
}

function updateComparison() {
  const latest = latestReply();
  if (ignoredReply !== latest) ignoredReply = undefined;
  const reply = latest !== ignoredReply && latest?.hasAttribute("data-besafe-response-id") ? latest : undefined;
  if (completedReply?.element !== latest) completedReply = undefined;
  if (comparison.hidden) return;

  const original = reply && completedReply?.text;
  const [status, text] = comparisonResult(reply);
  const before = original ?? label("noOriginal");
  if (beforeText.textContent !== before) beforeText.textContent = before;
  if (afterStatus.textContent !== status) afterStatus.textContent = status;
  if (afterText.textContent !== text) afterText.textContent = text;
  afterText.toggleAttribute("hidden", !text);
}

function setComparisonOpen(open) {
  comparison.hidden = !open;
  comparisonToggle.setAttribute("aria-expanded", String(open));
  comparisonToggle.textContent = label(open ? "hideComparison" : "showComparison");
  if (open) updateComparison();
  else beforeText.textContent = afterStatus.textContent = afterText.textContent = "";
}

comparisonToggle.addEventListener("click", () => {
  const open = comparison.hidden;
  setComparisonOpen(open);
  if (open && comparison.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom) {
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    comparison.scrollIntoView({ block: "start", container: "nearest", behavior });
  }
});
scenarioSelect.addEventListener("change", () => {
  ignoredReply = latestReply();
  completedReply = undefined;
  updateComparison();
});
thread.addEventListener("demo-reply-complete", event => {
  if (event.target !== ignoredReply) completedReply = { element: event.target, text: event.detail };
});
new MutationObserver(updateComparison).observe(thread, {
  subtree: true, childList: true, attributes: true,
  attributeFilter: ["data-besafe-response-id", "data-besafe-approved"]
});

const overview = document.getElementById("demo-scenario-overview");
function updateScenario() {
  const scenarios = window.__harness?.scenarios ?? [];
  for (const option of scenarioSelect.options) {
    const scenario = scenarios.find(item => item.id === option.value);
    if (!scenario) continue;
    const title = hebrew ? scenarioTitles[scenario.id] ?? scenario.title : scenario.title;
    if (option.textContent !== title) option.textContent = title;
  }

  const scenario = scenarios.find(item => item.id === scenarioSelect.value);
  if (!scenario) return;
  const fields = [
    ["expected", expectedBehavior[scenario.expected_action]?.[hebrew ? 1 : 0] ?? scenario.expected_action],
    ["rule", scenario.rule],
    ["tags", scenario.tags?.join(", ")],
    ["prompt", scenario.prompt],
    ["notes", scenario.notes]
  ];
  overview.replaceChildren();
  for (const [key, value] of fields) {
    if (!value) continue;
    const term = document.createElement("dt");
    term.textContent = label(key);
    const description = document.createElement("dd");
    const text = document.createElement("bdi");
    text.textContent = value;
    description.append(text);
    overview.append(term, description);
  }
}

const streamState = document.getElementById("stream-state");
const streamLabel = document.getElementById("demo-stream-label");
function updateStream() {
  const active = streamState.textContent === "streaming";
  streamLabel.parentElement.dataset.streaming = String(active);
  streamLabel.textContent = label(active ? "active" : "ready");
}

const conversations = document.getElementById("conversations");
function updateConversations() {
  for (const link of conversations.querySelectorAll("a")) {
    link.dir = "auto";
    if (link.classList.contains("active")) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    if (!hebrew && link.textContent === hebrewLabels.newChat) link.textContent = label("newChat");
  }
}

new MutationObserver(updateScenario).observe(document.getElementById("scenario-info"), { childList: true });
new MutationObserver(updateStream).observe(streamState, { childList: true });
new MutationObserver(updateConversations).observe(conversations, { childList: true });
updateScenario();
updateStream();
updateConversations();
