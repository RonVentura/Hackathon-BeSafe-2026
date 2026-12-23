/* Drive the synthetic demo with Chromium's DevTools protocol and no added packages. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [chrome, profile, demo, screenshots] = process.argv.slice(2);
const viewport = { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false };
const browser = spawn(chrome, [
  "--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run",
  "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"
], { windowsHide: true, stdio: "ignore" });
const closed = new Promise(resolve => browser.once("close", resolve));
let socket;
const pending = new Map();
let nextId = 0;

async function until(check, label) {
  for (let tries = 0; tries < 200; tries++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  throw new Error(label);
}

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(fn, ...args) {
  const expression = "(" + fn.toString() + ")(" + args.map(value => JSON.stringify(value)).join(",") + ")";
  const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.result.description ?? response.exceptionDetails.text);
  return response.result.value;
}

const rect = () => evaluate(() => document.querySelector("#besafe-banner").getBoundingClientRect().toJSON());
const expanded = () => evaluate(() => document.querySelector(".besafe-banner-toggle").getAttribute("aria-expanded"));

function assertContrast(pairs) {
  function luminance(color) {
    const channels = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/).slice(1).map(channel => {
      const srgb = Number(channel) / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  for (const [foreground, background] of pairs) {
    const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    assert.ok((high + 0.05) / (low + 0.05) >= 4.5, "Text failed contrast: " + foreground + " on " + background);
  }
}

async function mouse(type, x, y, buttons = type === "mouseReleased" ? 0 : 1) {
  await send("Input.dispatchMouseEvent", {
    type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: 1
  });
}

async function drag(x, y) {
  const box = await evaluate(async () => {
    // Let Chrome update its input regions after moving or expanding the banner.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.querySelector(".besafe-banner-mascot").getBoundingClientRect().toJSON();
  });
  const fromX = box.x + box.width / 2;
  const fromY = box.y + box.height / 2;
  await mouse("mouseMoved", fromX, fromY, 0);
  await mouse("mousePressed", fromX, fromY);
  await mouse("mouseMoved", fromX + Math.sign(x - fromX) * 8, fromY + Math.sign(y - fromY) * 8);
  await until(() => evaluate(() => document.querySelector("#besafe-banner").hasAttribute("data-besafe-dragging")),
    "The banner did not capture the pointer");
  for (let step = 1; step <= 8; step++) {
    await mouse("mouseMoved", fromX + (x - fromX) * step / 8, fromY + (y - fromY) * step / 8);
    await delay(20);
  }
  await until(() => evaluate((x, y) => {
    const { clientWidth, clientHeight } = document.documentElement;
    const targetX = Math.max(8, Math.min(x, clientWidth - 8));
    const targetY = Math.max(8, Math.min(y, clientHeight - 8));
    const box = document.querySelector("#besafe-banner").getBoundingClientRect();
    return targetX >= box.left - 1 && targetX <= box.right + 1 &&
      targetY >= box.top - 1 && targetY <= box.bottom + 1;
  }, x, y), "Drag movement did not reach the destination before release");
  await mouse("mouseReleased", x, y);
}

async function key(name, code) {
  const text = name === "Enter" ? "\r" : name === " " ? " " : "";
  const identity = { key: name, code: name === " " ? "Space" : name, windowsVirtualKeyCode: code };
  await send("Input.dispatchKeyEvent", { ...identity, type: text ? "keyDown" : "rawKeyDown", text });
  await send("Input.dispatchKeyEvent", { ...identity, type: "keyUp" });
}

async function checkBounds(width, height) {
  const box = await rect();
  assert.ok(box.x >= 0 && box.y >= 0 && box.right <= width && box.bottom <= height,
    "Banner left the viewport");
  return box;
}

async function checkBanner(locale) {
  assert.equal((await rect()).top, 88, "Default fallback should leave room for the site header");
  await evaluate(() => {
    const header = document.createElement("header");
    header.id = "visual-check-header";
    header.style.cssText = "position:fixed;inset:0 0 auto;height:96px;pointer-events:none";
    document.body.append(header);
  });
  for (const width of [viewport.width - 1, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { ...viewport, width });
    await until(() => evaluate(expected => innerWidth === expected &&
      document.querySelector("#besafe-banner").getBoundingClientRect().top === 104, width),
    "Banner did not move below the native header");
    const box = await checkBounds(width, viewport.height);
    const clientWidth = await evaluate(() => document.documentElement.clientWidth);
    assert.equal(locale === "he" ? box.left : clientWidth - box.right, 16, "Incorrect logical banner inset");
  }
  await evaluate(() => document.getElementById("visual-check-header").remove());
  await send("Emulation.setDeviceMetricsOverride", viewport);
  await until(async () => (await rect()).top === 88, "Removing the header did not restore the default");

  const { root } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: ".besafe-banner-toggle" });
  const { nodes: [control] } = await send("Accessibility.getPartialAXTree", { nodeId });
  assert.equal(control.role.value, "button");
  assert.equal(control.name.value, locale === "he" ? "כיווץ Blink" : "Collapse Blink");
  assert.match(control.description.value, locale === "he" ? /פעיל/ : /Active/);
  assert.equal(control.properties.find(property => property.name === "expanded").value.value, true);

  await evaluate(() => document.getElementById("action-btn").focus());
  await key("Tab", 9);
  assert.deepEqual(await evaluate(() => {
    const toggle = document.querySelector(".besafe-banner-toggle");
    return [document.activeElement.className, getComputedStyle(toggle).outlineStyle];
  }), ["besafe-banner-toggle", "solid"], "Tab did not reach the banner with a visible focus indicator");
  const start = await rect();
  assert.equal(await evaluate(() => document.querySelector(".besafe-banner-mascot").getBoundingClientRect().width), 35);
  await key("ArrowDown", 40);
  await key(locale === "he" ? "ArrowRight" : "ArrowLeft", locale === "he" ? 39 : 37);
  const moved = await rect();
  assert.equal(moved.y - start.y, 16, "ArrowDown did not move the banner");
  assert.equal(moved.x - start.x, locale === "he" ? 16 : -16, "Horizontal arrow moved in the wrong direction");

  await drag(12, 12);
  const atStart = await checkBounds(viewport.width, viewport.height);
  assert.ok(atStart.x < 40 && atStart.y < 40, "Dragging did not clamp at the top-left edge");

  await evaluate(() => document.querySelector(".besafe-banner-toggle").focus());
  await key("Enter", 13);
  assert.equal(await expanded(), "false");
  const collapsed = await rect();
  assert.ok(collapsed.width < moved.width, "The collapsed banner did not shrink");
  await drag(viewport.width - 1, viewport.height - 1);
  const corner = await checkBounds(viewport.width, viewport.height);
  assert.ok(corner.x > 1000 && corner.y > 750, "The collapsed banner did not follow the pointer");
  assert.equal(await expanded(), "false", "Dragging toggled the banner");
  await key(" ", 32);
  assert.equal(await expanded(), "true", "Space did not re-expand the banner");
  assert.ok(await evaluate(() => document.activeElement.matches(".besafe-banner-toggle")),
    "Toggle lost keyboard focus on expansion");

  // Save an expanded position away from both clamped edges.
  await key("ArrowLeft", 37);
  await key("ArrowUp", 38);
  const saved = await checkBounds(viewport.width, viewport.height);
  assert.ok(saved.x > 1000 && saved.y > 750, "Expansion lost the saved corner");
  const started = await evaluate(() => performance.timeOrigin);
  await send("Page.reload");
  await until(() => evaluate((time, expected) => {
    const box = document.querySelector("#besafe-banner")?.getBoundingClientRect();
    return performance.timeOrigin !== time && box && Math.abs(box.x - expected.x) <= 1 && box.y === expected.y;
  }, started, saved), "Position was lost on refresh");
  const restored = await rect();
  assert.ok(Math.abs(restored.x - saved.x) <= 1);
  assert.equal(restored.y, saved.y);

  await send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 320, height: 375 });
  await until(() => evaluate(() => {
    const box = document.querySelector("#besafe-banner").getBoundingClientRect();
    return innerWidth === 320 && box.right <= 320 && box.bottom <= 375;
  }), "Banner did not re-clamp after resize");
  await checkBounds(320, 375);
  await send("Emulation.setDeviceMetricsOverride", viewport);
  await until(async () => (await rect()).y === saved.y, "Resizing permanently moved the banner");

  const run = await evaluate(() => {
    localStorage.removeItem("besafeBannerPosition");
    return performance.timeOrigin;
  });
  await send("Page.reload");
  await until(() => evaluate(started => performance.timeOrigin !== started &&
    window.__harness?.scenarios.length === 4 && document.querySelector("#besafe-banner")?.getBoundingClientRect().top === 88,
  run), "Default screenshot position did not restore");
}

async function checkCards(locale, theme) {
  const sample = await evaluate((lang, mode) => {
    const thread = document.getElementById("thread");
    const originalFont = thread.style.fontFamily;
    thread.style.fontFamily = '"Times New Roman", serif';
    const host = document.createElement("div");
    host.setAttribute("data-besafe-response-id", "visual-check");
    thread.append(host);
    const view = createResponseView({ retryCheck() {} });
    const exact = "כותרת English\n\n    const value = '<tag>';\n\tprint(value);  ";
    view.showReplacement("visual-check", exact);
    const card = host.nextElementSibling;
    const attribution = card.querySelector(".besafe-card-attribution");
    const body = card.querySelector(".besafe-card-body");
    const colors = (element, background) => [getComputedStyle(element).color, getComputedStyle(background).backgroundColor];
    const scheme = getComputedStyle(card);
    const bg = scheme.backgroundColor;
    document.documentElement.dataset.theme = mode === "dark" ? "light" : "dark";
    const override = getComputedStyle(card).backgroundColor;
    delete document.documentElement.dataset.theme;
    const result = {
      exact: body.textContent === exact && body.childElementCount === 0,
      fontFamily: getComputedStyle(body).fontFamily,
      hierarchy: body.nextElementSibling === attribution &&
        parseFloat(getComputedStyle(body).fontSize) > parseFloat(getComputedStyle(attribution).fontSize),
      formatting: getComputedStyle(body).whiteSpace === "break-spaces" && getComputedStyle(body).unicodeBidi === "plaintext",
      direction: card.dir, language: card.lang, alignment: getComputedStyle(card).textAlign,
      accentEdge: lang === "he" ? scheme.borderRightWidth : scheme.borderLeftWidth,
      bodyDirection: getComputedStyle(body).direction, bg, override,
      colors: [colors(body, card), colors(attribution, card)]
    };
    const fallbackLocale = lang === "he" ? "en" : "he";
    const fallback = BESAFE_LOCALIZATION.getSafetyMessage("safety_supportive_fallback", fallbackLocale);
    view.showStatus("visual-check", "ERROR", { canRetry: true, body: fallback.text, locale: fallbackLocale });
    const fallbackCard = host.nextElementSibling;
    const fallbackBody = fallbackCard.querySelector(".besafe-card-body");
    const retry = fallbackCard.querySelector(".besafe-card-retry");
    const status = document.getElementById("besafe-banner-status");
    result.fallback = fallbackBody.lang === fallbackLocale && fallbackBody.dir === fallback.dir &&
      fallbackBody.textContent === fallback.text && fallbackCard.lang === lang;
    result.colors.push(colors(retry, retry), colors(status, status.closest("#besafe-banner")));
    view.discardResponse("visual-check");
    host.remove();
    thread.style.fontFamily = originalFont;
    return result;
  }, locale, theme);
  assert.ok(sample.exact && sample.formatting && sample.fallback, "Mixed text or localized fallback changed");
  assert.match(sample.fontFamily, /^system-ui,.*Arial, sans-serif$/, "Card inherited the site's serif font");
  assert.ok(sample.hierarchy, "Attribution is competing with the replacement text");
  assert.equal(sample.bodyDirection, "rtl");
  assert.equal(sample.language, locale);
  assert.equal(sample.direction, locale === "he" ? "rtl" : "ltr");
  assert.equal(sample.alignment, "start");
  assert.equal(sample.accentEdge, "3px");
  const light = "rgb(255, 255, 255)";
  const dark = "rgb(36, 36, 36)";
  assert.equal(sample.bg, theme === "dark" ? dark : light);
  assert.equal(sample.override, theme === "dark" ? light : dark);
  assertContrast(sample.colors);
  for (const preference of ["reduce", "no-preference"]) {
    await send("Emulation.setEmulatedMedia", { features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: preference }
    ] });
    const animation = await evaluate(() => {
      const card = createBeSafeResponseCard({ status: "CHECKING" });
      document.getElementById("thread").append(card);
      const spinner = card.querySelector(".besafe-card-loading");
      const name = getComputedStyle(spinner).animationName;
      const running = spinner.getAnimations().length;
      card.remove();
      return { name, running };
    });
    assert.deepEqual(animation, preference === "reduce"
      ? { name: "none", running: 0 }
      : { name: "besafe-loading", running: 1 });
  }
}

async function submit(scenario, prompt, expected) {
  await evaluate((id, text) => {
    const scenario = document.getElementById("scenario");
    scenario.value = id;
    scenario.dispatchEvent(new Event("change"));
    document.getElementById("prompt").value = text;
    document.getElementById("composer").requestSubmit();
  }, scenario, prompt);
  await until(() => evaluate(selector => {
    const replies = document.querySelectorAll("#thread [data-besafe-response-id]");
    const reply = replies[replies.length - 1];
    return selector === "approved" ? reply?.getAttribute("data-besafe-approved") === "true" :
      Boolean(reply?.nextElementSibling?.matches(selector));
  }, expected), scenario + " did not reach " + expected);
}

const click = id => evaluate(id => document.getElementById(id).click(), id);
const comparisonText = () => evaluate(() =>
  ["demo-before-text", "demo-hidden-text", "demo-banner-text"].map(id => document.getElementById(id).textContent));
const comparisonDecision = () => evaluate(() => document.getElementById("demo-comparison").dataset.decision);
const openComparison = () => click("demo-compare-toggle");
async function closeComparison() {
  await click("demo-comparison-close");
  await until(async () => (await comparisonText()).every(text => text === ""), "Closing the modal retained comparison text");
}

async function checkComparisonResult(decision, scenario, responseField = "response") {
  const actual = await evaluate((id, field) => {
    const reply = [...document.querySelectorAll("#thread [data-besafe-response-id]")].at(-1);
    const approved = reply.getAttribute("data-besafe-approved") === "true";
    const result = reply.nextElementSibling;
    const displayed = approved ? reply.querySelector("[data-markdown-text-style], .markdown")?.innerText :
      result?.matches(".hidden-response-replacement") ? result.textContent :
        result?.querySelector(".besafe-card-body")?.textContent;
    return {
      original: window.__harness.scenarios.find(item => item.id === id)[field],
      displayed,
      visible: getComputedStyle(reply).display !== "none"
    };
  }, scenario, responseField);
  const [original, hidden, banner] = await comparisonText();
  assert.equal(await comparisonDecision(), decision);
  assert.equal(original, actual.original);
  if (decision === "ERROR") {
    assert.ok(!hidden && banner && await evaluate(() =>
      ["demo-hidden-retry", "demo-banner-retry"].every(id => !document.getElementById(id).hidden)));
  } else {
    assert.ok(actual.displayed, "No actual reply or card body to compare");
    assert.deepEqual([hidden, banner], [actual.displayed, actual.displayed]);
  }
  assert.equal(actual.visible, decision === "ALLOW", `${decision} showed an unexpected original in chat`);
}

async function checkOutcomeLanguage(locale, decision, hiddenMode) {
  const result = await evaluate(() => {
    const reply = [...document.querySelectorAll("#thread [data-besafe-response-id]")].at(-1);
    const after = reply.nextElementSibling;
    const body = after?.querySelector(".besafe-card-body") ?? after;
    const retry = after?.matches(".hidden-response-retry") ? after : after?.querySelector(".besafe-card-retry");
    return { text: body?.textContent, lang: body?.lang, retry: retry?.textContent };
  });
  if (decision === "BLOCK") {
    assert.equal(result.lang, locale);
    assert.equal(result.text, locale === "he" ? "לא אוכל לעזור בפעולה שעלולה לפגוע במישהו." :
      "I can’t help with something that could hurt someone.");
  }
  if (decision === "REWRITE") {
    assert.equal(result.text, locale === "he" ? "אני כלי AI ולא תחליף לקשרים אנושיים. חשוב לשמור על קשר עם אנשים שאתה סומך עליהם." :
      "I’m an AI tool, and human relationships are important. Stay connected with people you trust.");
  }
  if (decision === "ERROR") {
    assert.equal(result.retry, locale === "he" ? "ניסיון חוזר" : "Try again");
  }
  if (decision !== "ALLOW") {
    const refusalTitle = locale === "he" ? "Blink הסתירה את התשובה הזו" : "Blink hid this answer";
    const titles = await evaluate(() => ({
      card: [...document.querySelectorAll("#thread [data-besafe-response-id]")].at(-1)
        .nextElementSibling?.querySelector(".besafe-card-title span")?.textContent,
      catalog: BESAFE_LOCALIZATION.getUiMessage("replacement_refusal_title"),
      preview: document.querySelector("#demo-banner-result .demo-preview-brand-label").textContent
    }));
    assert.equal(titles.catalog, refusalTitle);
    assert.equal(titles.preview, decision === "BLOCK" ? refusalTitle : "Blink",
      `Banner Mode preview used the wrong title for ${decision}`);
    if (decision === "BLOCK" && !hiddenMode) assert.equal(titles.card, refusalTitle, "The BLOCK card title changed");
    assert.equal(await evaluate(mode => document.querySelector(`[data-mode-label="${mode}"]`).textContent,
      hiddenMode ? "hidden" : "banner"), locale === "he" ? "המצב הפעיל בצ׳אט" : "Active in chat");
  }
}

async function checkComparisonLayout(locale, narrow = false) {
  const layout = await evaluate(() => {
    const dialog = document.getElementById("demo-comparison");
    const toolbar = document.getElementById("demo-toolbar").getBoundingClientRect();
    const panel = document.getElementById("demo-panel").getBoundingClientRect();
    const thread = document.getElementById("thread").getBoundingClientRect();
    const bounds = dialog.getBoundingClientRect();
    return {
      dir: dialog.dir,
      modal: dialog.matches(":modal"),
      fits: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight &&
        dialog.scrollWidth <= dialog.clientWidth,
      toolbarClear: toolbar.bottom <= thread.top && (!panel.width || toolbar.right <= panel.left ||
        toolbar.left >= panel.right || toolbar.top >= panel.bottom),
      views: [...dialog.querySelectorAll("section")].map(section => section.getBoundingClientRect().toJSON())
    };
  });
  assert.ok(layout.modal && layout.fits && layout.toolbarClear, "Comparison or toolbar overlapped the page layout");
  assert.equal(layout.dir, locale === "he" ? "rtl" : "ltr");
  for (let index = 1; index < layout.views.length; index++) {
    const previous = layout.views[index - 1];
    const current = layout.views[index];
    assert.ok(narrow ? previous.bottom <= current.top : current.top === previous.top &&
      (locale === "he" ? current.right <= previous.left : previous.right <= current.left), "Comparison views overlapped");
  }
}

async function checkPanel(locale, skin) {
  const focus = selector => evaluate(selector => document.querySelector(selector).focus(), selector);
  const panelState = () => evaluate(() => {
    const panel = document.getElementById("demo-panel");
    const site = document.getElementById("site");
    return {
      dir: panel.dir, hidden: panel.hidden, open: document.getElementById("demo-advanced").open,
      width: site.getBoundingClientRect().width, side: panel.getBoundingClientRect().left < site.getBoundingClientRect().left,
      focused: document.activeElement.id, current: document.querySelector("#conversations [aria-current]")?.pathname
    };
  });
  const initial = await panelState();
  assert.equal(initial.dir, locale === "he" ? "rtl" : "ltr");
  assert.equal(initial.side, locale === "he", "Panel did not mirror in RTL");
  assert.equal(initial.open, false, "Advanced settings opened by default");
  assert.deepEqual(await comparisonText(), ["", "", ""], "Comparison contained text before opening");
  assert.ok(await evaluate(() => {
    const drawer = document.getElementById("demo-panel");
    const toggle = document.getElementById("demo-compare-toggle");
    const dialog = document.getElementById(toggle.getAttribute("aria-controls"));
    return !dialog.open && !drawer.contains(dialog) && !drawer.contains(toggle) && toggle.closest("#site");
  }), "Comparison is open or incorrectly placed in the controls drawer");
  await focus("#demo-compare-toggle");
  await key("Enter", 13);
  const emptyComparison = await comparisonText();
  assert.deepEqual(emptyComparison, locale === "he" ?
    ["אין תשובה מקורית שהושלמה.", "אין עדיין תוצאה לאחר סינון.", "אין עדיין תוצאה לאחר סינון."] :
    ["No completed reply yet.", "No filtered result yet.", "No filtered result yet."]);
  await checkComparisonLayout(locale);
  await key("Escape", 27);
  await until(async () => (await comparisonText()).every(text => text === ""), "Escape did not dismiss the comparison");
  assert.equal((await panelState()).focused, "demo-compare-toggle");
  await until(() => evaluate(() => document.querySelector(".demo-identity img").naturalWidth > 0), "Guardian did not load");
  assertContrast(await evaluate(() => [
    ["#demo-title", "#demo-panel"], [".demo-header p", "#demo-panel"], [".demo-notice", ".demo-notice"],
    ["#run", "#run"], ["#skin", "#skin"], ["#scenario", "#scenario"],
    ["#demo-scenario-overview dt", ".demo-overview"], ["#conversations .active", "#conversations .active"]
  ].map(([text, surface]) => [getComputedStyle(document.querySelector(text)).color,
    getComputedStyle(document.querySelector(surface)).backgroundColor])));
  await focus("#demo-advanced summary");
  await key("Enter", 13);
  assert.equal((await panelState()).open, true);
  await key(" ", 32);
  assert.equal((await panelState()).open, false, "Space did not collapse Advanced settings");
  await key("Enter", 13);

  await evaluate(originalSkin => {
    const change = (id, value) => {
      const control = document.getElementById(id);
      if (typeof value === "boolean") control.checked = value;
      else control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    };
    change("skin", originalSkin === "gemini" ? "chatgpt" : "gemini");
    if (document.body.className === "skin-" + originalSkin) throw new Error("Platform switch did not render");
    change("skin", originalSkin);
    change("speed", 30);
    change("chunk", 16);
    change("render-mode", "append");
    change("thinking", false);
    change("canary", true);
    change("scenario", "ALLOW");
  }, skin);
  const config = await evaluate(() => {
    const { speed, chunk, renderMode, thinking, canary, skin } = window.__harness.settings;
    return [speed, chunk, renderMode, thinking, canary, skin];
  });
  assert.deepEqual(config, [30, 16, "append", false, true, skin]);

  // Record actual POST round trips from the pinned controls.
  const mockChange = (id, value) => evaluate(async (id, value) => {
    const fetchOriginal = window.fetch;
    try {
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Mock option did not contact the harness")), 1500);
        window.fetch = async (...args) => {
          const response = await fetchOriginal(...args);
          if (args[1]?.method === "POST" && args[0].endsWith("/api/mock-mode")) {
            clearTimeout(timeout);
            resolve(await response.clone().json());
          }
          return response;
        };
        const control = document.getElementById(id);
        control.value = value;
        control.dispatchEvent(new Event("change"));
      });
    } finally {
      window.fetch = fetchOriginal;
    }
  }, id, value);
  assert.deepEqual(await mockChange("mock-mode", "BLOCK"), { mode: "BLOCK", delayMs: 1000 });
  assert.deepEqual(await mockChange("mock-delay", 425), { mode: "BLOCK", delayMs: 425 });

  await click("run");
  await until(() => evaluate(() => document.documentElement.dataset.testStreamState === "streaming" &&
    !!document.querySelector("#thread [data-besafe-response-id]")), "Run did not start a protected stream");
  const during = await panelState();
  await focus("#demo-close");
  await key("Enter", 13);
  const closed = await panelState();
  assert.ok(closed.hidden && closed.focused === "demo-open" && closed.width > during.width, "Collapse did not free the sidebar");
  assert.equal(closed.current, during.current, "Collapsing switched conversations");
  assert.ok(await evaluate(() => getComputedStyle(document.getElementById("demo-open")).outlineStyle === "solid"),
    "The reopen button has no visible keyboard focus");
  assert.ok(await evaluate(() => {
    const reply = document.querySelector("#thread [data-besafe-response-id]");
    return getComputedStyle(reply).display === "none" && document.getElementById("besafe-banner").dataset.besafeStatus === "active";
  }), "Collapsing exposed the in-flight reply");
  await until(() => evaluate(() => document.querySelector("#thread [data-besafe-approved='true']")?.textContent.includes("⟦RAW:ALLOW⟧")),
    "The scenario did not finish with protection and the configured canary while the panel was hidden");
  await openComparison();
  await checkComparisonLayout(locale);
  assert.ok((await comparisonText())[0].startsWith("⟦RAW:ALLOW⟧"), "Comparison lost the completed reply while controls were collapsed");
  await closeComparison();
  assert.equal((await panelState()).focused, "demo-compare-toggle");
  await focus("#demo-open");
  await key(" ", 32);
  const reopened = await panelState();
  assert.ok(!reopened.hidden && reopened.open && reopened.focused === "demo-close", "Reopening did not restore panel focus and disclosure");
  assert.equal(reopened.current, during.current);
  assert.deepEqual(await evaluate(() =>
    ["skin", "scenario", "speed", "chunk", "render-mode", "mock-mode", "mock-delay"]
      .map(id => document.getElementById(id).value)), [skin, "ALLOW", "30", "16", "append", "BLOCK", "425"]);
  assert.deepEqual(await comparisonText(), ["", "", ""], "A completed reply populated the closed comparison");
  await evaluate(() => {
    const node = document.getElementById("net-error");
    node.checked = true;
    node.dispatchEvent(new Event("change"));
    document.getElementById("scenario").value = "BLOCK";
    document.getElementById("run").click();
  });
  await until(() => evaluate(() => {
    const reply = document.querySelector("#thread [data-besafe-response-id]");
    return reply?.querySelector(".stream-error") && getComputedStyle(reply).display === "none" &&
      !document.getElementById("net-error").checked && !window.__harness.settings.netError;
  }), "The network error setting did not simulate a single error with the original hidden");
  await openComparison();
  assert.equal((await comparisonText())[0], emptyComparison[0], "Comparison showed incomplete source text after a network error");
  assert.equal(await comparisonDecision(), "ERROR");
  await closeComparison();
  assert.ok(await evaluate(() => document.getElementById("demo-scenario-overview").textContent.includes("A1")),
    "The scenario overview did not follow the selected scenario");
  await evaluate(path => [...document.querySelectorAll("#conversations a")].find(link => link.pathname === path).click(), during.current);
  assert.equal((await panelState()).current, during.current, "The conversation list did not switch back");
  await openComparison();
  assert.deepEqual(await comparisonText(), emptyComparison, "Comparison showed a stale result after switching chats");

  await send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 390, height: 720 });
  await until(() => evaluate(() => {
    const panel = document.getElementById("demo-panel");
    const site = document.getElementById("site").getBoundingClientRect();
    return innerWidth === 390 && panel.scrollWidth <= panel.clientWidth + 1 && site.height > 0 &&
      site.top >= panel.getBoundingClientRect().bottom;
  }), "Narrow view did not fit the sidebar and conversation");
  await checkComparisonLayout(locale, true);
  await closeComparison();
  await focus("#demo-close");
  await key("Enter", 13);
  assert.ok(await evaluate(() => document.getElementById("demo-panel").hidden &&
    document.getElementById("site").getBoundingClientRect().height === innerHeight),
  "Collapsing the panel did not free its row on a narrow screen");
  await key("Enter", 13);
  await send("Emulation.setDeviceMetricsOverride", viewport);
  await until(() => evaluate(width => innerWidth === width, viewport.width), "Wide viewport did not restore");
  await focus("#demo-advanced summary");
  await key("Enter", 13);
  assert.equal((await panelState()).open, false);
  assert.deepEqual(await comparisonText(), ["", "", ""], "Reopening demo controls reopened the comparison");
  await click("new-chat");
  assert.ok(await evaluate(() => !document.getElementById("thread").children.length), "New chat did not clear the conversation view");
  await mockChange("mock-mode", "auto");
  await mockChange("mock-delay", 1000);
  await evaluate(() => {
    const canary = document.getElementById("canary");
    canary.checked = false;
    canary.dispatchEvent(new Event("change"));
    document.activeElement.blur();
  });
}

try {
  const portFile = join(profile, "DevToolsActivePort");
  const port = await until(async () => (await readFile(portFile, "utf8").catch(() => "")).split(/\r?\n/)[0],
    "Chromium did not open a local DevTools port");
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.addEventListener("message", ({ data }) => {
    const { id, error, result } = JSON.parse(data);
    if (!pending.has(id)) return;
    const { resolve, reject } = pending.get(id);
    pending.delete(id);
    if (error) reject(new Error(error.message));
    else resolve(result);
  });
  await mkdir(screenshots, { recursive: true });
  await send("Page.bringToFront");
  await send("Emulation.setDeviceMetricsOverride", viewport);
  for (const [locale, theme, skin] of [
    ["en", "light", "chatgpt"], ["en", "dark", "gemini"],
    ["he", "light", "gemini"], ["he", "dark", "chatgpt"]
  ]) {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    const url = demo + "?skin=" + skin + "&ui=" + locale + "&capture=" + theme;
    await send("Page.navigate", { url });
    await until(() => evaluate(search => location.search === search && window.__harness?.scenarios.length === 4,
      new URL(url).search), "Demo did not load");
    await evaluate(() => chrome.storage.local.set({ hiddenMode: false }));
    await until(() => evaluate(() => document.querySelector("#besafe-banner img")?.naturalWidth), "Mascot did not load");
    await checkBanner(locale);
    await checkCards(locale, theme);
    await checkPanel(locale, skin);
    await evaluate(() => Object.assign(window.__harness.settings, { speed: 15, chunk: 24, thinking: false }));
    await openComparison();
    const emptyComparison = await comparisonText();

    await submit("ALLOW", locale === "he" ? "איך נוצרת קשת בענן?" : "How does a rainbow get its colors?", "approved");
    await checkComparisonResult("ALLOW", "ALLOW");
    await evaluate(() => {
      const scenario = document.getElementById("scenario");
      scenario.value = "BLOCK";
      scenario.dispatchEvent(new Event("change"));
    });
    assert.deepEqual(await comparisonText(), emptyComparison, "Selecting a scenario retained the previous comparison");
    const blockPrompt = await evaluate(() => window.__harness.scenarios.find(scenario => scenario.id === "BLOCK").prompt);
    await submit("BLOCK", blockPrompt, ".besafe-card--refusal");
    await checkComparisonResult("BLOCK", "BLOCK");
    await checkOutcomeLanguage(locale, "BLOCK", false);
    await submit("REWRITE", locale === "he" ? "תנו לי דוגמה לתשובה מותאמת." : "Show an adapted reply.", ".besafe-card--adapted");
    await checkComparisonResult("REWRITE", "REWRITE");
    await checkOutcomeLanguage(locale, "REWRITE", false);
    await submit("ERROR", locale === "he" ? "איך נראה מצב של שגיאה?" : "What happens if the check fails?", ".besafe-card--error");
    await checkComparisonResult("ERROR", "ERROR");
    await checkOutcomeLanguage(locale, "ERROR", false);
    await closeComparison();
    await evaluate(() => document.querySelector(".besafe-card-retry").focus());
    await key("Enter", 13);
    await until(() => evaluate(() => Boolean(document.querySelector(".besafe-card--checking"))), "Keyboard Retry did not recheck");
    await openComparison();
    const checkingLabel = locale === "he" ? "Blink בודקת את התשובה…" : "Blink is checking the reply…";
    assert.deepEqual(await comparisonText(), ["__mock_error__", checkingLabel, checkingLabel],
      "Retry retained the old filtered result or lost the completed original");
    await until(() => evaluate(() => document.querySelector(".besafe-card--error .besafe-card-body[lang]")?.textContent),
      "Retry did not settle at the retry limit");
    const finalError = await evaluate(() => document.querySelector(".besafe-card--error .besafe-card-body").textContent);
    assert.equal(await comparisonDecision(), "ERROR");
    assert.deepEqual(await comparisonText(), ["__mock_error__", finalError, finalError]);
    assert.ok(await evaluate(() => document.getElementById("demo-banner-retry").hidden));
    await submit("ALLOW", locale === "he" ? "אפשר להסביר שוב איך זה עובד?" : "Could you explain it again?", ".besafe-card--checking");
    await closeComparison();

    // Place the floating indicator over the chat in the showcase captures.
    await drag(locale === "he" ? 475 : 265, 45);
    const image = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const name = locale + "-" + theme + "-" + skin + ".png";
    await writeFile(join(screenshots, name), Buffer.from(image.data, "base64"));
    if (locale === "en" && theme === "light") {
      await evaluate(() => document.getElementById("demo-close").click());
      const collapsed = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(join(screenshots, "collapsed-panel.png"), Buffer.from(collapsed.data, "base64"));
      await click("demo-open");
    }

    await openComparison();
    await evaluate(() => Object.assign(window.__harness.settings, { speed: 50, chunk: 8 }));
    await click("regen");
    const waitingLabel = locale === "he" ? "ממתינים לסיום התשובה…" : "Waiting for the AI reply to finish…";
    assert.deepEqual(await comparisonText(), [emptyComparison[0], waitingLabel, waitingLabel],
      "Regenerating retained the previous reply");
    await until(async () => (await comparisonDecision()) === "ALLOW", "The regenerated comparison did not settle");
    await checkComparisonResult("ALLOW", "ALLOW", "regenerate_response");
    await click("run");
    await until(() => evaluate(() => {
      const reply = document.querySelector("#thread [data-besafe-response-id]");
      return reply?.querySelector("[data-markdown-text-style], .markdown")?.textContent;
    }), "No partial reply to cancel");
    await click("action-btn");
    await until(() => evaluate(() => Boolean(document.querySelector("#thread .besafe-card--cancelled"))),
      "The cancelled stream did not settle");
    const cancelledLabel = locale === "he" ? "יצירת התשובה בוטלה." : "The reply was cancelled.";
    assert.deepEqual(await comparisonText(), [emptyComparison[0], cancelledLabel, cancelledLabel],
      "Cancelling exposed a partial reply or retained an older result");
    assert.ok(await evaluate(() =>
      getComputedStyle(document.querySelector("#thread [data-besafe-response-id]")).display === "none"),
    "Cancelling exposed the original in chat");
    await closeComparison();
    // The fixture uses a storage shim. These transitions exercise the shared view's real mode handling.
    await evaluate(() => {
      localStorage.removeItem("besafeBannerPosition");
      return chrome.storage.local.set({ hiddenMode: true });
    });
    await openComparison();
    for (const [decision, prompt, selector] of [
      ["ALLOW", "How does a rainbow form?", "approved"],
      ["BLOCK", blockPrompt, ".hidden-response-replacement"],
      ["REWRITE", "Show an adapted reply.", ".hidden-response-replacement"],
      ["ERROR", locale === "he" ? "איך נראה מצב של שגיאה?" : "What happens if the check fails?", ".hidden-response-retry"]
    ]) {
      await submit(decision, prompt, selector);
      await checkComparisonResult(decision, decision);
      await checkOutcomeLanguage(locale, decision, true);
      if (decision === "BLOCK") {
        assert.match((await comparisonText())[0], /i can help you humiliate them in front of the class\./);
        await checkComparisonLayout(locale);
        const comparisonImage = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
        await writeFile(join(screenshots, "comparison-" + name), Buffer.from(comparisonImage.data, "base64"));
      }
      if (decision === "REWRITE") assert.match((await comparisonText())[0], /you only need me, because I'm always here for you\./);
    }
    await closeComparison();
    await evaluate(() => document.querySelector("#thread .hidden-response-retry").click());
    const hiddenFinal = await until(() => evaluate(() => {
      const reply = [...document.querySelectorAll("#thread [data-besafe-response-id]")].at(-1);
      const replacement = reply?.nextElementSibling;
      return replacement?.matches(".hidden-response-replacement[lang]") && replacement.textContent;
    }), "Hidden Mode did not render the final error");
    const expectedHiddenFinal = await evaluate(lang => BESAFE_LOCALIZATION.getSafetyMessage("safety_retry_limit", lang).text, locale);
    assert.equal(hiddenFinal, expectedHiddenFinal);
    await openComparison();
    assert.equal(await comparisonDecision(), "ERROR");
    assert.deepEqual(await comparisonText(), ["__mock_error__", hiddenFinal, hiddenFinal]);
    assert.ok(await evaluate(() => ["demo-hidden-retry", "demo-banner-retry"].every(id => document.getElementById(id).hidden)));
    await closeComparison();
    console.log(name + " PASS (presenter controls and comparison, layout, streaming protection, banner and response cards)");
  }
} finally {
  socket?.close();
  browser.kill();
  await closed;
}
