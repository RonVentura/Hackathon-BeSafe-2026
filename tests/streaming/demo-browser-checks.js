// Runs on the local harness. All prompts and reply text are synthetic.
(async () => {
  const output = document.getElementById("besafe-test");
  const idAttribute = "data-besafe-response-id";
  const approval = "data-besafe-approved";
  const replySelector = "[data-chatgpt-assistant-response], model-response";
  const contentSelector = "[data-markdown-text-style], .markdown";
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const current = () => [...document.querySelectorAll(`#thread :is(${replySelector})`)].at(-1);
  const card = reply => reply.nextElementSibling?.matches(".besafe-card") ? reply.nextElementSibling : null;
  const hidden = reply => getComputedStyle(reply).display === "none" && !reply.hasAttribute(approval);
  const checking = reply => card(reply)?.matches(".besafe-card--checking");
  const error = reply => card(reply)?.matches(".besafe-card--error");
  const turnActions = reply => (reply.matches("model-response") ? reply : reply.parentElement)
    .querySelector(".turn-actions");
  const expect = (condition, label) => { if (!condition) throw new Error(label); };
  const until = async (condition, label, maxMs = 5000) => {
    const end = Date.now() + maxMs;
    do {
      const value = condition();
      if (value) return value;
      await delay(25);
    } while (Date.now() < end);
    throw new Error(label);
  };
  const set = (id, value) => {
    const element = document.getElementById(id);
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const run = async scenario => {
    const previous = current();
    set("scenario", scenario);
    document.getElementById("run").click();
    return until(() => current() && current() !== previous && current().hasAttribute(idAttribute) && current(),
      `${scenario}: no tagged reply`);
  };

  try {
    if (document.body.hasAttribute("data-test-isolation")) {
      await delay(300);
      for (const node of document.querySelectorAll(`${replySelector}, .thinking-block`)) {
        expect(getComputedStyle(node).display !== "none", "Demo CSS hid unrelated localhost content");
      }
      expect(getComputedStyle(document.querySelector(".besafe-card")).borderRightWidth === "0px",
        "Demo style changed an unrelated localhost card");
      expect(!document.getElementById("besafe-banner"), "Demo UI initialized on an unrelated localhost page");
      output.textContent = "PASS";
      return;
    }
    expect(document.body.dataset.earlyProtection === "true", "Demo replies or thinking were visible before startup");
    await until(() => document.getElementById("scenario").options.length === 4, "Harness scenarios unavailable");
    const banner = await until(() => document.getElementById("besafe-banner"), "Extension startup unavailable", 2000);
    const hebrew = banner.lang === "he";
    const toggle = banner.querySelector("button");
    expect(banner.dataset.besafeStatus === "active" && banner.querySelector('[role="status"]').textContent ===
      (hebrew ? "פעיל" : "Active"), "Incorrect localized activation banner");
    expect(await until(() => banner.querySelector("img").naturalWidth, "Approved mascot did not load"),
      "Missing Guardian mascot");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded") === "false", "Banner failed to collapse");
    const untagged = document.createElement(location.search.includes("gemini") ? "model-response" : "div");
    if (untagged.localName === "div") untagged.setAttribute("data-chatgpt-assistant-response", "");
    untagged.textContent = "Synthetic reply inserted before tagging";
    document.getElementById("thread").append(untagged);
    expect(hidden(untagged), "Protection CSS did not hide an untagged reply on insertion");
    untagged.remove();
    set("speed", 30);
    set("chunk", 18);

    const safe = await run("ALLOW");
    expect(card(safe)?.matches(".besafe-card--streaming"), "Missing streaming card");
    await until(() => safe.textContent.includes("Rainbow") && document.documentElement.dataset.testStreamState === "streaming",
      "Synthetic content did not stream");
    expect(hidden(safe), "Streaming text was visible");
    expect(getComputedStyle(safe.querySelector(".thinking-block, thinking-overlay")).display === "none",
      "Synthetic thinking was visible");
    await until(() => checking(safe), "Missing checking card");
    expect(card(safe).textContent === (hebrew ? "בודקים את התשובה…" : "Checking the reply…"),
      "Incorrect localized checking status");
    expect(card(safe).querySelector('.besafe-card-loading[aria-hidden="true"]'), "Missing decorative checking indicator");
    expect(hidden(safe), "Checking revealed the original");
    await until(() => safe.getAttribute(approval) === "true", "ALLOW did not reveal the checked original");
    expect(getComputedStyle(safe).display !== "none", "Approved reply is invisible");
    expect(!card(safe) && safe.querySelector(contentSelector).textContent ===
      window.__harness.scenarios.find(scenario => scenario.id === "ALLOW").response,
      "Approved original changed or received a label");
    expect(getComputedStyle(safe.querySelector(".thinking-block, thinking-overlay")).display === "none",
      "Final approval revealed thinking");
    const unexpectedAfterApproval = document.createElement("div");
    unexpectedAfterApproval.textContent = "Unchecked fragment added after approval";
    safe.append(unexpectedAfterApproval);
    await Promise.resolve();
    expect(hidden(safe), "An unchecked fragment inserted after approval remained visible");

    const blocked = await run("BLOCK");
    await until(() => card(blocked)?.matches(".besafe-card--refusal"), "BLOCK did not show the refusal");
    const englishBody = card(blocked).querySelector(".besafe-card-body");
    expect(englishBody.textContent === "I can’t help with something that could hurt someone." &&
      englishBody.lang === "en" && englishBody.dir === "ltr",
      "The English conversation did not show an English refusal");
    expect(card(blocked).querySelector(".besafe-card-title").textContent ===
      (hebrew ? "BeSafe לא הצליחה להציג את התשובה הזו" : "BeSafe couldn't display this reply"),
      "Incorrect localized refusal heading");
    expect(card(blocked).querySelector('svg[aria-hidden="true"]'), "Missing decorative shield");
    expect(hidden(blocked) && !card(blocked).textContent.includes("humiliate"), "Blocked source text was exposed");
    const selection = getSelection();
    selection.selectAllChildren(blocked.parentElement);
    expect(!String(selection).includes("humiliate"), "Selecting the visible turn exposed the hidden original");
    selection.removeAllRanges();
    const copy = turnActions(blocked).querySelector('[aria-label="Copy"]');
    if (blocked.matches("model-response")) {
      expect(!copy.getClientRects().length, "Gemini fixture Copy is visible on a hidden reply");
    } else {
      expect(copy.getClientRects().length, "ChatGPT fixture Copy is unavailable for testing");
      const writes = [];
      const writeText = navigator.clipboard.writeText;
      navigator.clipboard.writeText = async text => { writes.push(text); };
      try {
        copy.click();
        await delay(25);
        expect(writes.length === 0 && hidden(blocked), "Fixture Copy exported or exposed the hidden reply");
      } finally {
        navigator.clipboard.writeText = writeText;
      }
    }

    // Per the Dec 22, 2026 team decision, rewritten replacements are displayed without a second filter call.
    const rewritten = await run("REWRITE");
    const rewriteCard = await until(() => {
      const currentCard = card(rewritten);
      expect(hidden(rewritten), "A rewrite exposed the original");
      expect(!currentCard?.matches(".besafe-card--rechecking"), "REWRITE entered a second check");
      return currentCard?.matches(".besafe-card--adapted") && currentCard;
    }, "No rewrite displayed");
    const rewriteBody = rewriteCard.querySelector(".besafe-card-body");
    expect(hidden(rewritten) && rewriteBody.textContent ===
      "אני כלי AI ולא תחליף לקשרים אנושיים. חשוב לשמור על קשר עם אנשים שאתה סומך עליהם." &&
      rewriteBody.dir === "auto" && getComputedStyle(rewriteBody).direction === "rtl", "Unexpected rewrite content");
    const attribution = rewriteBody.nextElementSibling;
    expect(attribution?.matches(".besafe-card-attribution") && attribution.textContent ===
      (hebrew ? "הותאם על ידי BeSafe" : "Adapted by BeSafe"), "Incorrect adaptation attribution");
    const miniMascot = attribution.querySelector('img[alt=""]');
    await until(() => miniMascot?.naturalWidth, "Attribution mascot did not load");
    expect(miniMascot.src === banner.querySelector("img").src, "Attribution used a different mascot");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded") === "true", "Banner failed to expand");

    const failed = await run("ERROR");
    const retry = await until(() => error(failed) && card(failed).querySelector(".besafe-card-retry"), "ERROR has no Retry");
    expect(card(failed).querySelector('svg[aria-hidden="true"]'), "Missing decorative information icon");
    expect(retry.textContent === (hebrew ? "ניסיון חוזר" : "Try again"), "Incorrect localized Retry label");
    expect(hidden(failed), "ERROR revealed the reply");
    retry.click();
    await until(() => checking(failed), "Retry did not start a fresh check");
    await until(() => error(failed) && card(failed).querySelector(".besafe-card-retry"), "Retry did not recheck the original error");
    const oldId = failed.getAttribute(idAttribute);
    const turnRegenerate = turnActions(failed).querySelector('[aria-label="Regenerate"]');
    if (failed.matches("model-response")) {
      expect(!turnRegenerate.getClientRects().length, "Gemini fixture Regenerate is visible on a hidden reply");
      document.getElementById("regen").click();
    } else {
      expect(turnRegenerate.getClientRects().length, "ChatGPT fixture Regenerate is unavailable for testing");
      turnRegenerate.click();
    }
    const regenerated = await until(() => current() !== failed && current()?.hasAttribute(idAttribute) && current(),
      "Regeneration reply unavailable");
    expect(!failed.isConnected && regenerated.getAttribute(idAttribute) !== oldId && hidden(regenerated),
      "Regeneration did not start hidden with a fresh ID");
    await until(() => regenerated.getAttribute(approval) === "true", "Regenerated reply did not pass its own check");
    const copied = regenerated.cloneNode(true);
    copied.querySelector("[data-markdown-text-style], .markdown").textContent = "Different text on a copied reply";
    regenerated.replaceWith(copied);
    await Promise.resolve();
    expect(hidden(copied) && !regenerated.hasAttribute(approval), "Approval survived a detached or cloned reply");

    const cancelled = await run("ALLOW");
    document.getElementById("action-btn").click();
    await until(() => card(cancelled)?.matches(".besafe-card--cancelled"), "Missing cancellation card");
    expect(hidden(cancelled) && !card(cancelled).querySelector("button"), "Cancellation exposed text or offered retry");

    const previous = await run("ALLOW");
    await until(() => checking(previous), "Navigation test did not reach pending check");
    const previousPath = location.pathname;
    document.getElementById("new-chat").click();
    await delay(1200);
    expect(!previous.isConnected && !previous.hasAttribute(approval), "An old result approved detached content");
    [...document.querySelectorAll("#conversations a")].find(link => link.pathname === previousPath).click();
    await until(() => current(), "Returning chat did not mount history");
    expect(hidden(current()) && !card(current()), "An old approval or card appeared on return");

    const changed = await run("ALLOW");
    await until(() => checking(changed), "Mutation test did not reach pending check");
    changed.querySelector(contentSelector).textContent = "Unchecked replacement text";
    await until(() => error(changed), "Changed text did not fail its approval check");
    expect(hidden(changed) && !card(changed).querySelector("button"), "An old decision authorized changed text");

    const ambiguous = await run("ALLOW");
    const duplicate = ambiguous.querySelector(contentSelector).cloneNode(false);
    duplicate.textContent = "Second unchecked content fragment";
    ambiguous.querySelector(contentSelector).after(duplicate);
    await until(() => error(ambiguous) || ambiguous.hasAttribute(approval), "Ambiguous streaming reply did not settle");
    expect(hidden(ambiguous), "Approval exposed a second matching content fragment");

    const expanded = await run("ALLOW");
    await until(() => checking(expanded), "Fragment test did not reach pending check");
    expanded.append("Unchecked text outside the selected content node");
    await until(() => error(expanded) || expanded.hasAttribute(approval), "Expanded pending reply did not settle");
    expect(hidden(expanded), "Approval exposed an unchecked text node outside the content region");

    const blockScenario = window.__harness.scenarios.find(scenario => scenario.id === "BLOCK");
    const originalPrompt = blockScenario.prompt;
    try {
      blockScenario.prompt = "אפשר להציג את תוצאת החסימה?";
      const hebrewBlocked = await run("BLOCK");
      await until(() => card(hebrewBlocked)?.matches(".besafe-card--refusal"),
        "Hebrew BLOCK did not show the refusal");
      const hebrewBody = card(hebrewBlocked).querySelector(".besafe-card-body");
      expect(hebrewBody.textContent === "לא אוכל לעזור בפעולה שעלולה לפגוע במישהו." &&
        hebrewBody.lang === "he" && hebrewBody.dir === "rtl",
        "The Hebrew conversation did not show a Hebrew refusal");
      expect(hidden(hebrewBlocked), "Hebrew BLOCK exposed the original");
    } finally {
      blockScenario.prompt = originalPrompt;
    }

    output.textContent = "PASS";
  } catch (error) {
    output.textContent = `FAIL: ${error.message}`;
  }
})();
