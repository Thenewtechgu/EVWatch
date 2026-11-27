import { lazy, Suspense, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { I18nProvider, useI18n } from "./i18n/I18nContext";
import { auth } from "./lib/firebase";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";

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

  useEffect(() => onAuthStateChanged(auth, setUser, () => setUser(null)), []);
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
  return <Suspense fallback={loading}><DashboardPage key={user.uid} user={user} /></Suspense>;
}

export default function App() {
  return <I18nProvider><AppContent /></I18nProvider>;
}
