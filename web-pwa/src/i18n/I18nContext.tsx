import React, { createContext, useContext, useState } from "react";
import { syncPushLanguage } from "../lib/pushNotifications";
import { Language, translations } from "./translations";

interface I18nValue {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (typeof translations)[Language];
}

const I18nContext = createContext<I18nValue | null>(null);

const STORAGE_KEY = "batterysafe_lang";

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Language>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "en" ? "en" : "vi";
  });

  const setLang = (next: Language) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
    syncPushLanguage(next);
  };

  return (
    <I18nContext.Provider value={{ lang, setLang, t: translations[lang] }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within I18nProvider");
  return ctx;
}
