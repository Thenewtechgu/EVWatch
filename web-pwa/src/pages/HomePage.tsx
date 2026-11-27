import { Activity, ArrowRight, BellRing, ShieldCheck } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";

interface HomePageProps {
  onNavigateToLogin: (signUp: boolean) => void;
}

export function HomePage({ onNavigateToLogin }: HomePageProps) {
  const { lang, setLang, t } = useI18n();

  return (
    <div className="min-h-screen flex flex-col justify-center items-center px-4 py-6">
      <div className="w-full max-w-2xl space-y-5">
        {/* Top bar with Brand + VI/EN Language Switcher */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/icon.svg" alt="BatterySafe" className="w-10 h-10 rounded-xl shadow" />
            <div>
              <div className="text-base font-bold leading-tight">{t.appName}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.subtitle}</div>
            </div>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setLang("vi")}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                lang === "vi"
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
                  : "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              }`}
            >
              VI
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                lang === "en"
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
                  : "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              }`}
            >
              EN
            </button>
          </div>
        </div>

        {/* Dedicated Home / Intro Card */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-7 space-y-5 shadow-sm">
          <div className="space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              {t.introBadge}
            </span>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-snug">
              {t.introTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {t.introDescription}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
              <Activity className="w-4 h-4 text-sky-500" />
              <div className="text-xs font-semibold">{t.introFeatureRealtimeTitle}</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {t.introFeatureRealtimeDesc}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              <div className="text-xs font-semibold">{t.introFeatureThresholdsTitle}</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {t.introFeatureThresholdsDesc}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
              <BellRing className="w-4 h-4 text-amber-500" />
              <div className="text-xs font-semibold">{t.introFeaturePushTitle}</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {t.introFeaturePushDesc}
              </p>
            </div>
          </div>

          {/* 5-Stage Thermal Runaway Chain from Presentation Slide */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t.introStagesTitle}
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {t.introStages.map((stage, idx) => {
                const badgeStyle =
                  idx <= 1
                    ? "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20"
                    : idx === 2
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                      : "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30";
                return (
                  <div
                    key={stage}
                    className={`rounded-lg border px-2 py-2 text-center text-[10px] sm:text-[11px] font-semibold leading-tight ${badgeStyle}`}
                  >
                    {stage}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Navigation CTAs to Login Screen */}
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => onNavigateToLogin(false)}
              className="flex-1 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold py-3 px-5 text-sm flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
            >
              {t.homeSignInCta}
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigateToLogin(true)}
              className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold py-3 px-5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors"
            >
              {t.homeCreateAccountCta}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
