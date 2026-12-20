const catalogs = {
  en: require("../../_locales/en/messages.json"),
  he: require("../../_locales/he/messages.json")
};

function catalogI18n(uiLanguage = "en") {
  const language = uiLanguage.toLowerCase().split(/[-_]/)[0];
  const selected = catalogs[language === "iw" ? "he" : language];
  return {
    getUILanguage: () => uiLanguage,
    getMessage: key => selected?.[key]?.message ?? catalogs.en[key]?.message ?? ""
  };
}

module.exports = { catalogs, catalogI18n };
