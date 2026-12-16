/** Provides browser-selected UI copy and explicitly selected safety copy. */
function createBeSafeLocalization(i18n = globalThis.chrome?.i18n) {
  const defaultLocale = "en";

  function supportedLocale(locale) {
    if (typeof locale !== "string") return null;
    const language = /^(en|he|iw)(?:[-_][a-z0-9]{1,8})*$/i.exec(locale.trim())?.[1].toLowerCase();
    return language === "iw" ? "he" : language ?? null;
  }

  const uiLocale = supportedLocale(i18n?.getUILanguage?.()) ?? defaultLocale;

  function getPresentation(locale = uiLocale) {
    const lang = supportedLocale(locale) ?? defaultLocale;
    return { lang, dir: lang === "he" ? "rtl" : "ltr" };
  }

  function getUiMessage(key) {
    return i18n?.getMessage?.(key) || "";
  }

  function resolveConversationLanguage(question, previousLocale) {
    // Script is only a hint for the two supported languages. Mixed scripts
    // and short prompts leave the choice to the conversation or browser.
    const letters = typeof question === "string" ? question.match(/\p{L}/gu) : null;
    if (letters?.length >= 3) {
      if (letters.every(letter => /\p{Script=Hebrew}/u.test(letter))) {
        return { locale: "he", source: "prompt" };
      }
      if (letters.every(letter => /\p{Script=Latin}/u.test(letter))) {
        return { locale: "en", source: "prompt" };
      }
    }

    const previous = supportedLocale(previousLocale);
    return previous
      ? { locale: previous, source: "conversation" }
      : { locale: uiLocale, source: "ui" };
  }

  function getSafetyMessage(key, locale) {
    // Both explicit variants live in the default Chrome catalog. This lets
    // getMessage find either variant independently of the browser locale.
    let language = supportedLocale(locale) ?? defaultLocale;
    let text = getUiMessage(`${key}_${language}`);
    if (!text && language !== defaultLocale) {
      language = defaultLocale;
      text = getUiMessage(`${key}_${language}`);
    }
    if (!text) throw new Error("BeSafe safety message unavailable");
    return { text, ...getPresentation(language) };
  }

  return Object.freeze({ uiLocale, getPresentation, getUiMessage, resolveConversationLanguage, getSafetyMessage });
}

const BESAFE_LOCALIZATION = createBeSafeLocalization();
