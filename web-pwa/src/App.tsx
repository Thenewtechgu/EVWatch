import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { collection, getDocs, orderBy, query } from "firebase/firestore";
import { Loader2 } from "lucide-react";
import { I18nProvider } from "./i18n/I18nContext";
import { auth, db } from "./lib/firebase";
import { pruneExpiredReadings } from "./lib/readingsCache";
import { ConnectDevicePage } from "./pages/ConnectDevicePage";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { SettingsPage } from "./pages/SettingsPage";
import type { Device } from "./types";

type Screen = "connect" | "dashboard" | "settings";
type UnauthScreen = "home" | "login";

function formatUserLabel(user: User): string {
  const email = user.email || "";
  if (email.endsWith("@users.batterysafe.app")) {
    return email.replace("@users.batterysafe.app", "");
  }
  return email || user.displayName || user.uid;
}

function AppContent() {
  const [user, setUser] = useState<User | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [unauthScreen, setUnauthScreen] = useState<UnauthScreen>("home");
  const [loginDefaultSignUp, setLoginDefaultSignUp] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [activeDevice, setActiveDevice] = useState<Device | null>(null);
  const [screen, setScreen] = useState<Screen>("dashboard");

  const loadDevices = useCallback(async (uid: string) => {
    const q = query(collection(db, `users/${uid}/devices`), orderBy("createdAt", "asc"));
    const snap = await getDocs(q);
    const list: Device[] = snap.docs.map((d) => {
      const data = d.data() as { name?: string };
      return {
        id: d.id,
        name: data.name || d.id,
      };
    });
    setDevices(list);

    const savedId = localStorage.getItem("batterysafe_active_device");
    const chosen = list.find((d) => d.id === savedId) || list[0] || null;
    setActiveDevice(chosen);
    setScreen(chosen ? "dashboard" : "connect");
  }, []);

  useEffect(() => {
    pruneExpiredReadings().catch(() => {});

    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        await loadDevices(nextUser.uid).catch(() => {});
      } else {
        setDevices([]);
        setActiveDevice(null);
        setUnauthScreen("home");
      }
      setBootstrapping(false);
    });

    return () => unsub();
  }, [loadDevices]);

  if (bootstrapping) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-slate-500" />
      </div>
    );
  }

  if (!user) {
    if (unauthScreen === "home") {
      return (
        <HomePage
          onNavigateToLogin={(signUp) => {
            setLoginDefaultSignUp(signUp);
            setUnauthScreen("login");
          }}
        />
      );
    }
    return (
      <LoginPage
        initialSignUp={loginDefaultSignUp}
        onBackToHome={() => setUnauthScreen("home")}
      />
    );
  }

  if (screen === "settings") {
    return (
      <SettingsPage
        userLabel={formatUserLabel(user)}
        devices={devices}
        activeDevice={activeDevice}
        onSelectDevice={(dev) => {
          localStorage.setItem("batterysafe_active_device", dev.id);
          setActiveDevice(dev);
          setScreen("dashboard");
        }}
        onDeviceRemoved={(removedId) => {
          const remaining = devices.filter((d) => d.id !== removedId);
          setDevices(remaining);
          if (activeDevice?.id === removedId) {
            const next = remaining[0] || null;
            setActiveDevice(next);
            if (next) {
              localStorage.setItem("batterysafe_active_device", next.id);
            } else {
              localStorage.removeItem("batterysafe_active_device");
            }
          }
        }}
        onAddOrChangeDevice={() => setScreen("connect")}
        onBack={() => setScreen(activeDevice ? "dashboard" : "connect")}
      />
    );
  }

  if (screen === "connect" || !activeDevice) {
    return (
      <ConnectDevicePage
        userId={user.uid}
        canGoBack={Boolean(activeDevice)}
        onBack={() => setScreen("dashboard")}
        onOpenSettings={() => setScreen("settings")}
        onConnected={(dev) => {
          localStorage.setItem("batterysafe_active_device", dev.id);
          setDevices((prev) =>
            prev.some((p) => p.id === dev.id)
              ? prev.map((p) => (p.id === dev.id ? dev : p))
              : [...prev, dev],
          );
          setActiveDevice(dev);
          setScreen("dashboard");
        }}
      />
    );
  }

  return (
    <DashboardPage
      userId={user.uid}
      device={activeDevice}
      onOpenSettings={() => setScreen("settings")}
    />
  );
}

export default function App() {
  return (
    <I18nProvider>
      <AppContent />
    </I18nProvider>
  );
}
