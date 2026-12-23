// Runs the parent dashboard page: asks for the PIN, reads the saved decisions,
// and shows the numbers calculated by stats.js.
(() => {
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const ACTIONS = [["ALLOW", "אושרו"], ["REWRITE", "שוכתבו"], ["BLOCK", "נחסמו"]];
  const SEVERITIES = [["low", "נמוכה (LOW)"], ["medium", "בינונית (MEDIUM)"], ["high", "גבוהה (HIGH)"]];
  const SITES = [["chatgpt", "ChatGPT"], ["gemini", "Gemini"], ["unknown", "לא ידוע"]];

  const byId = id => document.getElementById(id);
  const parentPin = createParentPin(chrome.storage.local);
  let creatingPin = false;

  // Creates an element. Text is always inserted as plain text, never as HTML.
  function element(tag, { text, className, data, width, height } = {}, children = []) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    if (data) Object.assign(node.dataset, data);
    if (width !== undefined) node.style.width = `${width}%`;
    if (height !== undefined) node.style.height = `${height}%`;
    node.append(...children);
    return node;
  }

  function row(name, ...values) {
    const header = element("th", { text: name });
    header.scope = "row";
    return element("tr", {}, [header, ...values.map(value => element("td", { text: value }))]);
  }

  const formatHour = hour => `${String(hour).padStart(2, "0")}:00`;

  function showMessage(text) {
    byId("message").textContent = text;
    byId("message").hidden = false;
  }

  function showActions({ actions, percentages }) {
    byId("actions-bar").replaceChildren(...ACTIONS
      .filter(([kind]) => actions[kind] > 0)
      .map(([kind]) => {
        const part = element("span", { data: { kind } });
        part.style.flexGrow = actions[kind];
        return part;
      }));
    byId("actions-list").replaceChildren(...ACTIONS.map(([kind, name]) => element("li", {}, [
      element("span", { className: "dot", data: { kind } }),
      element("strong", { text: `${percentages[kind]}%` }),
      element("span", { text: `${name} (${actions[kind]})` })
    ])));
  }

  function showSeverity({ severity }) {
    const largest = Math.max(1, ...Object.values(severity));
    byId("severity-list").replaceChildren(...SEVERITIES.map(([level, name]) => element("li", {}, [
      element("span", { text: name }),
      element("div", { className: "bar" }, [
        element("span", { width: severity[level] * 85 / largest }),
        element("strong", { text: severity[level] })
      ])
    ])));
  }

  function showHours({ hours, peakHours }) {
    const largest = Math.max(1, ...hours);
    byId("peak").textContent = peakHours.length === 1
      ? `השעה הפעילה ביותר: ${formatHour(peakHours[0])}`
      : `השעות הפעילות ביותר: ${peakHours.map(formatHour).join(", ")}`;
    byId("hours").replaceChildren(...hours.map((count, hour) => {
      const column = element("div", { className: "hour", data: { tooltip: `${formatHour(hour)}, תשובות: ${count}` } }, [
        element("div", { className: "hour-area" }, [element("span", { height: count * 100 / largest })]),
        element("div", { className: "hour-label", text: hour % 6 === 0 ? hour : "" })
      ]);
      column.toggleAttribute("data-peak", peakHours.includes(hour));
      return column;
    }));
    byId("hours-table").replaceChildren(...hours.flatMap((count, hour) =>
      count > 0 ? [row(formatHour(hour), count)] : []));
  }

  function showSites({ sites }) {
    byId("sites-table").replaceChildren(...SITES
      .filter(([site]) => site !== "unknown" || sites.unknown.replies > 0)
      .map(([site, name]) => row(name, site === "unknown" ? "-" : sites[site].conversations, sites[site].replies)));
  }

  async function showDashboard() {
    let stats;
    try {
      stats = computeStats(await decisionStore.getSince(Date.now() - WEEK_MS));
    } catch (error) {
      console.warn("Blink dashboard could not read decisions", error);
      showMessage("לא ניתן לטעון את הנתונים. נסו לרענן את הדף.");
      return;
    }
    if (stats.total === 0) {
      showMessage("אין עדיין נתונים מהשבוע האחרון. הם יופיעו אחרי שיחה ב-ChatGPT או ב-Gemini.");
      return;
    }

    byId("conversations").textContent = stats.conversations;
    byId("total").textContent = stats.total;
    showActions(stats);
    showSeverity(stats);
    showHours(stats);
    showSites(stats);
    byId("missing-note").textContent =
      `תשובות שלא נספרו בכמות השיחות, כי לא נשמר להן מזהה שיחה: ${stats.withoutConversation}.`;
    byId("missing-note").hidden = stats.withoutConversation === 0;
    byId("stats").hidden = false;
  }

  function showPinForm(isNew) {
    creatingPin = isNew;
    byId("pin-title").textContent = isNew ? "בחירת קוד הורים" : "כניסת הורים";
    byId("pin-help").textContent = isNew
      ? "הקוד יידרש בכל כניסה לדף. שמרו אותו, כי אי אפשר לשחזר אותו."
      : "הקלידו את הקוד כדי לראות את הסטטיסטיקות.";
    byId("pin-submit").textContent = isNew ? "שמירת הקוד" : "כניסה";
    byId("pin-confirm-field").hidden = !isNew;
    byId("pin-form").hidden = false;
    byId("pin").focus();
  }

  // Returns an error to show, or null when the parent may enter.
  async function checkPin(pin) {
    if (!parentPin.isValid(pin)) return "הקוד צריך להכיל 4 ספרות.";
    if (!creatingPin) return await parentPin.matches(pin) ? null : "הקוד שגוי. נסו שוב.";
    if (pin !== byId("pin-confirm").value) return "שני הקודים לא זהים.";
    await parentPin.create(pin);
    return null;
  }

  byId("pin-form").addEventListener("submit", async event => {
    event.preventDefault();
    byId("pin-submit").disabled = true;
    byId("pin-error").textContent = "";
    let error;
    try {
      error = await checkPin(byId("pin").value);
    } catch (failure) {
      console.warn("Blink dashboard PIN failed", failure);
      error = "משהו השתבש. רעננו את הדף ונסו שוב.";
    }
    byId("pin-submit").disabled = false;
    if (error) {
      byId("pin-error").textContent = error;
      byId("pin").select();
      return;
    }
    byId("pin-form").hidden = true;
    byId("pin-form").reset();
    await showDashboard();
  });

  parentPin.isSet()
    .then(isSet => showPinForm(!isSet))
    .catch(error => {
      console.warn("Blink dashboard could not start", error);
      showMessage("לא ניתן לפתוח את הדף. נסו לרענן.");
    });
})();
