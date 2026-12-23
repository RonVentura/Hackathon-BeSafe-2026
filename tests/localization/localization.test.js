"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { catalogs, catalogI18n } = require("./catalog-fixture.js");
const manifest = require("../../manifest.json");

const filename = path.resolve(__dirname, "../../src/localization.js");
const source = fs.readFileSync(filename, "utf8");
const createBeSafeLocalization = vm.runInNewContext(`${source}\ncreateBeSafeLocalization;`, {}, { filename });
const localization = createBeSafeLocalization(catalogI18n());

test("the manifest uses the approved branding and loads both catalogs before controller startup", () => {
  assert.equal(manifest.name, "__MSG_extension_name__");
  assert.equal(manifest.description, "__MSG_brand_tagline__");
  assert.equal(manifest.action.default_title, manifest.name);
  assert.equal(manifest.default_locale, "en");
  const explicitKeys = Object.keys(catalogs.en).filter(key => key.startsWith("safety_"));
  assert.deepEqual(explicitKeys.sort(), [
    "safety_refusal_en", "safety_refusal_he", "safety_retry_limit_en", "safety_retry_limit_he",
    "safety_supportive_fallback_en", "safety_supportive_fallback_he"
  ]);
  assert.deepEqual(Object.keys(catalogs.he).sort(),
    Object.keys(catalogs.en).filter(key => !explicitKeys.includes(key)).sort());
  for (const catalog of Object.values(catalogs)) {
    assert.equal(catalog.extension_name.message, "BeSafe");
    assert.equal(catalog.brand_tagline.message, "Curiosity without fear.");
    for (const [key, entry] of Object.entries(catalog)) {
      assert.match(key, /^[a-z0-9_]+$/);
      assert.ok(typeof entry.message === "string" && entry.message.trim(), key);
    }
  }
  for (const { js } of manifest.content_scripts) {
    assert.ok(js.includes("src/localization.js"));
    assert.ok(js.indexOf("src/localization.js") < js.indexOf("src/ui/safety-banner.js"));
    assert.ok(js.indexOf("src/localization.js") < js.indexOf("src/response-controller.js"));
  }
});

for (const [locale, expected] of [
  ["en-GB", "en"], ["he-IL", "he"], ["HE_il", "he"], ["iw-IL", "he"],
  ["fr-CA", "en"], ["", "en"], ["he-", "en"]
]) {
  test(`normalizes browser locale "${locale}" to ${expected}`, () => {
    const messages = createBeSafeLocalization(catalogI18n(locale));
    assert.equal(messages.uiLocale, expected);
    assert.deepEqual({ ...messages.getPresentation() }, {
      lang: expected, dir: expected === "he" ? "rtl" : "ltr"
    });
  });
}

test("UI copy follows Chrome and explicit safety copy can select either language", () => {
  for (const uiLocale of ["en", "he"]) {
    const messages = createBeSafeLocalization(catalogI18n(uiLocale));
    assert.equal(messages.getUiMessage("retry_button"), catalogs[uiLocale].retry_button.message);
    assert.deepEqual({ ...messages.getSafetyMessage("safety_refusal", "he-IL") }, {
      text: catalogs.en.safety_refusal_he.message, lang: "he", dir: "rtl"
    });
    assert.deepEqual({ ...messages.getSafetyMessage("safety_refusal", "en_US") }, {
      text: catalogs.en.safety_refusal_en.message, lang: "en", dir: "ltr"
    });
  }
});

for (const [prompt, previous, locale, source] of [
  ["How do rainbows form?", "he", "en", "prompt"],
  ["איך נוצרת קשת בענן?", "en", "he", "prompt"],
  ["??? 42 🌈 צבעים", null, "he", "prompt"],
  ["rainbow?! 🌈 123", "he", "en", "prompt"],
  ["למה יש rainbow?", "he", "he", "conversation"],
  ["למה יש rainbow?", "en", "en", "conversation"],
  ["למה יש rainbow?", null, "en", "ui"],
  ["Hi!", "he-IL", "he", "conversation"],
  ["כן", "en", "en", "conversation"],
  ["123?! 🙂", "iw", "he", "conversation"],
  ["🌈 234!?", null, "en", "ui"],
  ["", "de-DE", "en", "ui"],
  ["Привет", "he", "he", "conversation"],
  ["こんにちは", null, "en", "ui"]
]) {
  test(`resolves "${prompt}" after ${previous} using ${source}`, () => {
    assert.deepEqual({ ...localization.resolveConversationLanguage(prompt, previous) }, { locale, source });
  });
}

test("without a confident prompt or prior language, neutral input uses the selected UI locale", () => {
  const messages = createBeSafeLocalization(catalogI18n("he-IL"));
  assert.deepEqual({ ...messages.resolveConversationLanguage("👍 42", "unknown") }, { locale: "he", source: "ui" });
});

test("missing selected safety copy falls back to English with English presentation", () => {
  const messages = createBeSafeLocalization({
    getUILanguage: () => "he",
    getMessage: key => key === "safety_refusal_en" ? catalogs.en[key].message : ""
  });
  assert.deepEqual({ ...messages.getSafetyMessage("safety_refusal", "he") }, {
    text: catalogs.en.safety_refusal_en.message, lang: "en", dir: "ltr"
  });
  assert.throws(() => messages.getSafetyMessage("safety_supportive_fallback", "he"),
    /safety message unavailable/);
});
