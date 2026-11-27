import { useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import {
  ArrowLeft,
  BellOff,
  BellRing,
  CheckCircle2,
  Database,
  Globe,
  Loader2,
  LogOut,
  PlusCircle,
  Trash2,
} from "lucide-react";
import { THRESHOLDS } from "../config/thresholds";
import { useI18n } from "../i18n/I18nContext";
import { auth, removeDeviceCallable } from "../lib/firebase";
import {
  getActivePushSubscription,
  isVapidConfigured,
  isWebPushSupported,
  subscribeToEmergencyPush,
  unsubscribeFromEmergencyPush,
} from "../lib/pushNotifications";
import { clearAllCache, clearDeviceCache } from "../lib/readingsCache";
import type { Device } from "../types";

interface SettingsPageProps {
  userLabel: string;
  devices: Device[];
  activeDevice: Device | null;
  onSelectDevice: (device: Device) => void;
  onDeviceRemoved: (deviceId: string) => void;
  onAddOrChangeDevice: () => void;
  onBack: () => void;
}

export function SettingsPage({
  userLabel,
  devices,
  activeDevice,
  onSelectDevice,
  onDeviceRemoved,
  onAddOrChangeDevice,
  onBack,
}: SettingsPageProps) {
  const { lang, setLang, t } = useI18n();
  const pushSupported = isWebPushSupported();
  const vapidReady = isVapidConfigured();

  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState(false);

  const permissionDenied =
    pushSupported && typeof Notification !== "undefined" && Notification.permission === "denied";

  useEffect(() => {
    getActivePushSubscription()
      .then((sub) => setPushEnabled(Boolean(sub)))
      .catch(() => {});
  }, []);

  async function handleTogglePush() {
    setPushError(null);
    setPushLoading(true);
    try {
      if (pushEnabled) {
        await unsubscribeFromEmergencyPush();
        setPushEnabled(false);
      } else {
        await subscribeToEmergencyPush(lang);
        setPushEnabled(true);
      }
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Push setup failed");
    } finally {
      setPushLoading(false);
    }
  }

  async function handleRemoveDevice(deviceId: string) {
    if (!window.confirm(t.confirmRemoveDevice)) return;
    setRemovingId(deviceId);
    try {
      await removeDeviceCallable({ deviceId });
      await clearDeviceCache(deviceId);
      onDeviceRemoved(deviceId);
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Failed to remove device");
    } finally {
      setRemovingId(null);
    }
  }

  async function handleClearCache() {
    await clearAllCache();
    setCacheNotice(true);
    setTimeout(() => setCacheNotice(false), 3000);
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <button
          type="button"
          onClick={onBack}
          className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"
          aria-label={t.back}
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="text-lg font-bold">{t.settingsTitle}</h1>
      </header>

      <main className="flex-1 max-w-md w-full mx-auto p-5 space-y-4">
        <div className="text-xs text-slate-500 dark:text-slate-400">{userLabel}</div>

        {/* Language Switcher */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Globe className="w-4 h-4" />
            {t.languageLabel}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setLang("vi")}
              className={`py-2.5 rounded-xl text-sm font-medium border ${
                lang === "vi"
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
                  : "border-slate-200 dark:border-slate-700"
              }`}
            >
              Tiếng Việt
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`py-2.5 rounded-xl text-sm font-medium border ${
                lang === "en"
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
                  : "border-slate-200 dark:border-slate-700"
              }`}
            >
              English
            </button>
          </div>
        </section>

        {/* Emergency Web Push Notifications */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {pushEnabled ? (
                <BellRing className="w-4 h-4 text-emerald-500" />
              ) : (
                <BellOff className="w-4 h-4 text-slate-400" />
              )}
              {t.pushTitle}
            </div>
            <button
              type="button"
              disabled={!pushSupported || !vapidReady || permissionDenied || pushLoading}
              onClick={handleTogglePush}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40 ${
                pushEnabled
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
              }`}
            >
              {pushLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : pushEnabled ? (
                t.pushEnabledStatus
              ) : (
                t.pushEnableBtn
              )}
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {t.pushDescription}
          </p>
          {!pushSupported && (
            <p className="text-xs text-amber-500">{t.pushUnsupportedStatus}</p>
          )}
          {pushSupported && !vapidReady && (
            <p className="text-xs text-amber-500">{t.pushMissingVapid}</p>
          )}
          {permissionDenied && (
            <p className="text-xs text-red-500">{t.pushDeniedStatus}</p>
          )}
          {pushError && <p className="text-xs text-red-500">{pushError}</p>}
        </section>

        {/* Paired Devices */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="text-sm font-semibold">{t.pairedDevices}</div>
          <div className="space-y-2">
            {devices.map((dev) => {
              const isActive = dev.id === activeDevice?.id;
              return (
                <div
                  key={dev.id}
                  className={`rounded-xl border p-3 flex items-center justify-between gap-2 ${
                    isActive
                      ? "border-emerald-500 bg-emerald-500/5"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectDevice(dev)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="text-sm font-semibold truncate">{dev.name}</div>
                    <div className="text-xs font-mono text-slate-500 truncate">{dev.id}</div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isActive && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
                    <button
                      type="button"
                      disabled={removingId === dev.id}
                      onClick={() => handleRemoveDevice(dev.id)}
                      className="p-2 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                      aria-label={t.removeDevice}
                      title={t.removeDevice}
                    >
                      {removingId === dev.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onAddOrChangeDevice}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 py-2.5 text-sm font-medium flex items-center justify-center gap-2"
          >
            <PlusCircle className="w-4 h-4" />
            {t.addOrChangeDevice}
          </button>
        </section>

        {/* On-device IndexedDB Cache */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Database className="w-4 h-4" />
              {t.cacheSection}
            </div>
            <button
              type="button"
              onClick={handleClearCache}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {t.clearCache}
            </button>
          </div>
          {cacheNotice && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400">{t.cacheCleared}</p>
          )}
        </section>

        {/* Thresholds summary */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-2 text-xs">
          <div className="text-sm font-semibold mb-1">{t.thresholdsTitle}</div>
          <div className="flex justify-between">
            <span>MQ135</span>
            <span className="font-mono">
              <span className="text-amber-500">&gt;{THRESHOLDS.mq135.yellow}</span> /{" "}
              <span className="text-red-500">&gt;{THRESHOLDS.mq135.red}</span>
            </span>
          </div>
          <div className="flex justify-between">
            <span>TVOC</span>
            <span className="font-mono">
              <span className="text-amber-500">&gt;{THRESHOLDS.tvocs.yellow}</span> /{" "}
              <span className="text-red-500">&gt;{THRESHOLDS.tvocs.red}</span> ppb
            </span>
          </div>
          <div className="flex justify-between">
            <span>{t.metricTemperature}</span>
            <span className="font-mono">
              <span className="text-amber-500">&gt;{THRESHOLDS.temperature.yellow}</span> /{" "}
              <span className="text-red-500">&gt;{THRESHOLDS.temperature.red}</span> °C
            </span>
          </div>
        </section>

        <button
          type="button"
          onClick={() => signOut(auth)}
          className="w-full rounded-xl bg-red-500/15 text-red-600 dark:text-red-400 py-3 text-sm font-semibold flex items-center justify-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          {t.signOut}
        </button>
      </main>
    </div>
  );
}
