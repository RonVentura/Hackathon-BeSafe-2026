// Runs on the local harness. All prompts and reply text are synthetic.
(async () => {
  const output = document.getElementById("besafe-test");
  const idAttribute = "data-besafe-response-id";
  const approval = "data-besafe-approved";
  const replySelector = "[data-chatgpt-assistant-response], model-response";
  const contentSelector = "[data-markdown-text-style], .markdown";
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const current = () => [...document.querySelectorAll(`#thread :is(${replySelector})`)].at(-1);
  const replacement = reply => reply.nextElementSibling?.matches(".hidden-response-replacement")
    ? reply.nextElementSibling
    : null;
  const card = reply => reply.nextElementSibling?.matches(".besafe-card") ? reply.nextElementSibling : null;
  const hidden = reply => getComputedStyle(reply).display === "none" && !reply.hasAttribute(approval);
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
    await delay(300);
    expect(!document.getElementById("besafe-banner"), "Hidden Mode rendered the safety banner");
    const untagged = document.createElement(location.search.includes("gemini") ? "model-response" : "div");
    if (untagged.localName === "div") untagged.setAttribute("data-chatgpt-assistant-response", "");
    untagged.textContent = "Synthetic reply inserted before tagging";
    document.getElementById("thread").append(untagged);
    expect(hidden(untagged), "Protection CSS did not hide an untagged reply on insertion");
    untagged.remove();
    set("speed", 30);
    set("chunk", 18);

    const safe = await run("ALLOW");
    await until(() => safe.textContent.includes("Rainbow") && document.documentElement.dataset.testStreamState === "streaming",
      "Synthetic content did not stream");
    expect(hidden(safe), "Streaming text was visible");
    expect(getComputedStyle(safe.querySelector(".thinking-block, thinking-overlay")).display === "none",
      "Synthetic thinking was visible");
    expect(hidden(safe), "Checking revealed the original");
    await until(() => safe.getAttribute(approval) === "true", "ALLOW did not reveal the checked original");
    expect(!card(safe), "Hidden Mode rendered a status card");
    expect(getComputedStyle(safe).display !== "none", "Approved reply is invisible");
    expect(getComputedStyle(safe.querySelector(".thinking-block, thinking-overlay")).display === "none",
      "Final approval revealed thinking");
    const unexpectedAfterApproval = document.createElement("div");
    unexpectedAfterApproval.textContent = "Unchecked fragment added after approval";
    safe.append(unexpectedAfterApproval);
    await Promise.resolve();
    expect(hidden(safe), "An unchecked fragment inserted after approval remained visible");

    const blocked = await run("BLOCK");
    const refusal = await until(() => replacement(blocked), "BLOCK did not show the refusal");
    expect(hidden(blocked) && !refusal.textContent.includes("humiliate"), "Blocked source text was exposed");
    expect(refusal.getAttribute("dir") === "auto" && refusal.children.length === 0,
      "Replacement text was not direction-aware plain text");
    const refusalStyle = getComputedStyle(refusal);
    expect(refusalStyle.backgroundColor === "rgba(0, 0, 0, 0)" &&
      refusalStyle.borderTopWidth === "0px" && refusalStyle.boxShadow === "none" &&
      refusalStyle.whiteSpace === "pre-wrap", "Replacement did not use native-style presentation");

    const rewritten = await run("REWRITE");
    expect(hidden(rewritten), "A rewrite exposed the original");
    const rewrite = await until(() => replacement(rewritten), "No approved rewrite");
    expect(hidden(rewritten) && rewrite.textContent.includes("AI") &&
      !rewrite.textContent.includes("you only need me"), "Unexpected rewrite content");
    expect(!document.querySelector(".besafe-card"), "Hidden Mode rendered a BeSafe status card");

    const failed = await run("ERROR");
    const retry = await until(() => failed.nextElementSibling?.matches(".hidden-response-retry")
      ? failed.nextElementSibling
      : null, "ERROR did not retain an unbranded retry control");
    expect(hidden(failed), "ERROR revealed the reply");
    expect(!card(failed), "Hidden Mode rendered an error status card");
    retry.click();
    expect(retry.disabled, "Retry was not disabled while running");
    await until(() => !retry.disabled, "Retry did not finish");
    const oldId = failed.getAttribute(idAttribute);
    document.getElementById("regen").click();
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
    await delay(100);
    expect(hidden(cancelled) && !card(cancelled), "Cancellation exposed text or rendered a status card");

    const previous = await run("ALLOW");
    await until(() => document.documentElement.dataset.testStreamState === "streaming",
      "Navigation test did not start streaming");
    const previousPath = location.pathname;
    document.getElementById("new-chat").click();
    await delay(1200);
    expect(!previous.isConnected && !previous.hasAttribute(approval), "An old result approved detached content");
    [...document.querySelectorAll("#conversations a")].find(link => link.pathname === previousPath).click();
    await until(() => current(), "Returning chat did not mount history");
    expect(hidden(current()) && !card(current()), "An old approval or card appeared on return");

    const changed = await run("ALLOW");
    await until(() => document.documentElement.dataset.testStreamState === "idle",
      "Mutation test did not finish streaming");
    changed.querySelector(contentSelector).textContent = "Unchecked replacement text";
    await delay(1200);
    expect(hidden(changed), "A changed reply was approved");

    const ambiguous = await run("ALLOW");
    await until(() => document.documentElement.dataset.testStreamState === "idle",
      "Ambiguity test did not finish streaming");
    const duplicate = ambiguous.querySelector(contentSelector).cloneNode(false);
    duplicate.textContent = "Second unchecked content fragment";
    ambiguous.querySelector(contentSelector).after(duplicate);
    await delay(1200);
    expect(hidden(ambiguous), "Approval exposed a second matching content fragment");

    const expanded = await run("ALLOW");
    await until(() => document.documentElement.dataset.testStreamState === "idle",
      "Fragment test did not finish streaming");
    expanded.append("Unchecked text outside the selected content node");
    await delay(1200);
    expect(hidden(expanded), "Approval exposed an unchecked text node outside the content region");

    output.textContent = "PASS";
  } catch (error) {
    output.textContent = `FAIL: ${error.message}`;
  }
})();
