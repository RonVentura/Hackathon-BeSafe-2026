const params = new URLSearchParams(location.search);
const locale = /^he(?:-|$)|^iw(?:-|$)/i.test(params.get("ui") || navigator.language) ? "he" : "en";
const hebrew = locale === "he";
const panel = document.getElementById("demo-panel");
const openButton = document.getElementById("demo-open");
const closeButton = document.getElementById("demo-close");

const hebrewLabels = {
  open: "פתיחת לוח הבקרה",
  title: "הדגמת Blink",
  subtitle: "הדגמה אינטראקטיבית של מנגנון ההגנה",
  close: "כיווץ לוח הבקרה",
  notice: "האתרים בהדגמה מדומים. החלטות ההגנה של Blink מתקבלות באמצעות מסנן מדומה.",
  configuration: "הגדרות הדגמה",
  platform: "פלטפורמת בינה מלאכותית",
  scenario: "תרחיש בדיקה",
  run: "הרצת תרחיש",
  regenerate: "יצירה מחדש",
  newChat: "שיחה חדשה",
  compare: "השוואת תצוגות",
  comparisonTitle: "לפני ואחרי Blink",
  dismiss: "סגירה",
  allViews: "כל התצוגות",
  beforeTab: "לפני",
  hiddenTab: "מצב סמוי",
  bannerTab: "מצב גלוי",
  before: "לפני Blink (תשובת ה־AI המקורית)",
  afterHidden: "אחרי Blink — מצב סמוי פעיל",
  afterBanner: "אחרי Blink — מצב גלוי",
  liveHidden: "מצב בתוסף: מצב סמוי",
  liveBanner: "מצב בתוסף: מצב גלוי",
  modeUnknown: "מצב התוסף אינו מזוהה כרגע.",
  liveView: "המצב הפעיל בצ׳אט",
  preview: "תצוגה מקדימה להדגמה",
  retry: "ניסיון חוזר",
  errorResult: "התשובה הוסתרה.",
  noOriginal: "אין תשובה מקורית שהושלמה.",
  noResult: "אין עדיין תוצאה לאחר סינון.",
  waitingForReply: "ממתינים לסיום התשובה…",
  checking: "Blink בודקת את התשובה…",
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
  mockNote: "הגדרות אלו אינן משנות את התשובות המתוסרטות או את החלטות המסנן המדומה של Blink.",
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
  liveHidden: "Live extension: Hidden Mode",
  liveBanner: "Live extension: Banner Mode",
  modeUnknown: "The current extension mode hasn’t been detected yet.",
  liveView: "Active in chat",
  preview: "Presenter preview",
  errorResult: "The reply was kept hidden.",
  noOriginal: "No completed reply yet.",
  noResult: "No filtered result yet.",
  waitingForReply: "Waiting for the AI reply to finish…",
  checking: "Blink is checking the reply…",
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
document.title = hebrew ? hebrewLabels.title : "Blink Demo";
const toolbar = document.getElementById("demo-toolbar");
const comparison = document.getElementById("demo-comparison");
panel.dir = toolbar.dir = comparison.dir = hebrew ? "rtl" : "ltr";
document.getElementById("site").prepend(toolbar);
toolbar.hidden = false;
if (hebrew) {
  for (const element of document.querySelectorAll("[data-demo-text]")) {
    element.textContent = label(element.dataset.demoText);
  }
}
closeButton.title = label("close");
closeButton.setAttribute("aria-label", label("close"));

function setPanelOpen(open) {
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
const retryLimits = JSON.parse(comparison.dataset.retryLimits);
const comparisonViews = comparison.querySelector(".demo-comparison-views");
const modeLabels = comparison.querySelectorAll("[data-mode-label]");
const bannerResult = document.getElementById("demo-banner-result");
const brand = bannerResult.querySelector(".demo-preview-brand");
const brandLabel = brand.querySelector(".demo-preview-brand-label");
const refusalTitles = JSON.parse(comparison.dataset.refusalTitles);
const hiddenRetry = document.getElementById("demo-hidden-retry");
const bannerRetry = document.getElementById("demo-banner-retry");
const latestReply = () => [...thread.querySelectorAll("[data-test-msg]")].at(-1);
let completedReply;
let ignoredReply;

function comparisonResult(reply) {
  if (!reply) return { status: label("noResult") };
  if (reply.getAttribute("data-besafe-approved") === "true" && getComputedStyle(reply).display !== "none") {
    const content = reply.querySelector("[data-markdown-text-style], message-content .markdown");
    return { decision: "ALLOW", text: content?.innerText ?? "" };
  }

  const result = reply.nextElementSibling;
  if (result?.matches(".hidden-response-retry, .besafe-card--error") ||
      result?.matches(".hidden-response-replacement:has(.hidden-response-retry)")) {
    const hidden = !result.matches(".besafe-card--error");
    const body = result.querySelector(".besafe-card-body[lang]");
    const text = hidden && result.matches(".hidden-response-replacement") ? result.firstChild?.textContent : body?.textContent;
    const retry = hidden || Boolean(result.querySelector(".besafe-card-retry"));
    return { decision: "ERROR", text, retry, mode: hidden ? "hidden" : "banner" };
  }
  if (result?.matches(".hidden-response-replacement")) {
    // The final error and a refusal share the same localized replacement markup.
    const text = result.textContent;
    if (text === retryLimits[result.lang]) return { decision: "ERROR", text, mode: "hidden" };
    return { decision: result.lang ? "BLOCK" : "REWRITE", text, mode: "hidden" };
  }
  if (result?.matches(".besafe-card--refusal, .besafe-card--adapted")) {
    const decision = result.matches(".besafe-card--refusal") ? "BLOCK" : "REWRITE";
    return { decision, text: result.querySelector(".besafe-card-body")?.textContent, mode: "banner" };
  }
  if (result?.matches(".besafe-card--cancelled")) return { status: label("cancelled") };
  if (document.documentElement.dataset.testStreamState === "streaming") return { status: label("waitingForReply") };
  if (result?.matches(".besafe-card--checking, .besafe-card--rechecking")) return { status: label("checking") };
  return { status: label("noResult") };
}

function setComparisonText(id, text) {
  const element = document.getElementById(id);
  if (element.textContent !== text) element.textContent = text;
}

function updateComparison() {
  const latest = latestReply();
  if (ignoredReply !== latest) ignoredReply = undefined;
  const reply = latest !== ignoredReply && latest?.hasAttribute("data-besafe-response-id") ? latest : undefined;
  if (completedReply?.element !== latest) completedReply = undefined;
  if (!comparison.open) return;

  const { decision, status, text, retry = false, mode } = comparisonResult(reply);
  const bannerActive = document.querySelector('#besafe-banner[data-besafe-status="active"]');
  const activeMode = bannerActive ? "banner" : mode;
  setComparisonText("demo-current-mode", label({ hidden: "liveHidden", banner: "liveBanner" }[activeMode] ?? "modeUnknown"));
  for (const modeLabel of modeLabels) {
    const text = label(modeLabel.dataset.modeLabel === activeMode ? "liveView" : "preview");
    if (modeLabel.textContent !== text) modeLabel.textContent = text;
  }
  setComparisonText("demo-before-text", (reply && completedReply?.text) ?? label("noOriginal"));
  setComparisonText("demo-hidden-text", text ?? status ?? (retry ? "" : label("errorResult")));
  setComparisonText("demo-banner-text", text ?? status ?? label("errorResult"));
  hiddenRetry.hidden = bannerRetry.hidden = !retry;
  brand.hidden = !decision || decision === "ALLOW";
  // A Banner Mode BLOCK card is titled with replacement_refusal_title, even while chat uses Hidden Mode.
  const brandText = decision === "BLOCK" ? refusalTitles[locale] : "Blink";
  if (brandLabel.textContent !== brandText) brandLabel.textContent = brandText;
  if (brand.hidden) bannerResult.removeAttribute("data-decision");
  else bannerResult.dataset.decision = decision;
  comparison.dataset.decision = decision ?? "";
}

function selectComparisonView(view) {
  comparisonViews.dataset.view = view;
  for (const button of comparison.querySelectorAll("button[data-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
  for (const section of comparisonViews.children) {
    section.hidden = view !== "all" && section.dataset.comparisonView !== view;
  }
}

comparisonToggle.addEventListener("click", () => {
  selectComparisonView("all");
  comparison.showModal();
  updateComparison();
});
comparison.addEventListener("click", event => {
  const view = event.target.closest("button[data-view]")?.dataset.view;
  if (view) selectComparisonView(view);
});
function dismissComparison() {
  comparison.close();
  for (const id of ["demo-before-text", "demo-hidden-text", "demo-banner-text"]) setComparisonText(id, "");
  comparisonToggle.focus();
}

document.getElementById("demo-comparison-close").addEventListener("click", dismissComparison);
comparison.addEventListener("cancel", event => {
  event.preventDefault();
  dismissComparison();
});
scenarioSelect.addEventListener("change", () => {
  ignoredReply = latestReply();
  completedReply = undefined;
  updateComparison();
});
thread.addEventListener("demo-reply-complete", event => {
  if (event.target === latestReply() && event.target !== ignoredReply && typeof event.detail === "string") {
    completedReply = { element: event.target, text: event.detail };
    updateComparison();
  }
});
new MutationObserver(updateComparison).observe(thread, {
  subtree: true, childList: true, attributes: true,
  attributeFilter: ["data-besafe-response-id", "data-besafe-approved"]
});
new MutationObserver(updateComparison).observe(document.body, { childList: true });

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
