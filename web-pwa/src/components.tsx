import type { ReactNode } from "react";
import { Activity } from "lucide-react";
import { useI18n } from "./i18n/I18nContext";
import { web } from "./i18n/web";

export function Header({ children }: { children?: ReactNode }) {
  const { lang, setLang } = useI18n();
  const copy = web[lang];
  return (
    <header className="site-header">
      <nav className="frame nav" aria-label={lang === "vi" ? "Điều hướng chính" : "Main navigation"}>
        <a className="brand" href="#"><span className="brand-mark"><Activity size={21} /></span>EVWatch</a>
        <div className="nav-actions">
          <div className="lang">
            <button onClick={() => setLang("vi")} aria-pressed={lang === "vi"} aria-label="Tiếng Việt">VI</button>
            <button onClick={() => setLang("en")} aria-pressed={lang === "en"} aria-label="English">EN</button>
          </div>
          {children || <a className="button secondary" href="#dashboard">{copy.dashboard}</a>}
        </div>
      </nav>
    </header>
  );
}
