import { lazy, Suspense, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { getProfilePhone, telemetryConfigured } from "./lib/telemetry";
import { I18nProvider, useI18n } from "./i18n/I18nContext";
import { auth } from "./lib/firebase";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PhoneLinkPage } from "./pages/PhoneLinkPage";

const DashboardPage = lazy(() => import("./pages/DashboardPage").then((module) => ({ default: module.DashboardPage })));

type Page = "home" | "login" | "dashboard";

function currentPage(): Page {
  if (location.hash === "#dashboard") return "dashboard";
  if (location.hash === "#login" || location.hash === "#register") return "login";
  return "home";
}

function AppContent() {
  const { lang } = useI18n();
  const [user, setUser] = useState<User | null | undefined>();
  const [page, setPage] = useState(currentPage);
  // undefined: still checking; null: the account has no phone number yet.
  const [phone, setPhone] = useState<string | null | undefined>();

  useEffect(() => onAuthStateChanged(auth, setUser, () => setUser(null)), []);
  useEffect(() => {
    setPhone(undefined);
    if (!user || !telemetryConfigured) return;
    const controller = new AbortController();
    // A failed check never locks anyone out; only a confirmed missing number asks for one.
    getProfilePhone(user, controller.signal).then(setPhone).catch(() => setPhone(""));
    return () => controller.abort();
  }, [user]);
  useEffect(() => {
    const update = () => setPage(currentPage());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  const loading = <main className="center" role="status">{lang === "vi" ? "Đang tải…" : "Loading…"}</main>;
  if (page === "home") return <HomePage hasAccount={Boolean(user)} />;
  if (user === undefined) return loading;
  if (!user) {
    return <LoginPage initialSignUp={location.hash === "#register"} onBackToHome={() => { location.hash = ""; }} />;
  }
  if (telemetryConfigured && phone === undefined) return loading;
  // Every account needs a phone number (typed once, no SMS) so others can share devices with it.
  if (phone === null) return <PhoneLinkPage user={user} onSaved={setPhone} />;
  return <Suspense fallback={loading}><DashboardPage key={user.uid} user={user} phone={phone || null} onPhoneChanged={setPhone} /></Suspense>;
}

export default function App() {
  return <I18nProvider><AppContent /></I18nProvider>;
}
