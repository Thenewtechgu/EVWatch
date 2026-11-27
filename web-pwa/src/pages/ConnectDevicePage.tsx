import { useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import {
  AlertCircle,
  ArrowLeft,
  Bluetooth,
  CheckCircle2,
  Loader2,
  Settings,
  Wifi,
} from "lucide-react";
import { bleClient, isWebBluetoothSupported } from "../bluetooth/bleClient";
import { useI18n } from "../i18n/I18nContext";
import { claimDeviceCallable, db } from "../lib/firebase";
import { currentUtcHourStartSec, formatUtcHourDocId } from "../lib/telemetrySync";
import type { BleDeviceRef, Device, HourBucketDoc, WifiNetwork } from "../types";

type Step =
  | "idle"
  | "scanning"
  | "device_found"
  | "loading_wifi"
  | "choose_network"
  | "entering_password"
  | "connecting"
  | "waiting_first_reading"
  | "success"
  | "error";

interface ConnectDevicePageProps {
  userId: string;
  canGoBack: boolean;
  onBack: () => void;
  onOpenSettings: () => void;
  onConnected: (device: Device) => void;
}

export function ConnectDevicePage({
  userId,
  canGoBack,
  onBack,
  onOpenSettings,
  onConnected,
}: ConnectDevicePageProps) {
  const { t } = useI18n();
  const webBleSupported = isWebBluetoothSupported();

  const [step, setStep] = useState<Step>("idle");
  const [bleDevice, setBleDevice] = useState<BleDeviceRef | null>(null);
  const [wifiList, setWifiList] = useState<WifiNetwork[]>([]);
  const [useHiddenSsid, setUseHiddenSsid] = useState(false);
  const [selectedSsid, setSelectedSsid] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState<string>(t.deviceNameDefault);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleScanAndConnect() {
    setErrorMsg(null);
    setStep("scanning");
    try {
      const dev = await bleClient.scan();
      setBleDevice(dev);
      setStep("device_found");

      setStep("loading_wifi");
      await bleClient.connect(dev);
      const networks = await bleClient.readWifiList();
      setWifiList(networks);
      setStep("choose_network");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Bluetooth error");
      setStep("error");
    }
  }

  async function handleSendCredentials() {
    if (!bleDevice || !selectedSsid.trim()) return;
    setErrorMsg(null);
    setStep("connecting");

    const rawDeviceId = (bleDevice.name || bleDevice.id).trim();
    const cleanName = deviceName.trim() || t.deviceNameDefault;

    try {
      // Claim the device in Firebase first so the Cloud Function generates the 32-byte key
      // and stores its SHA-256 hash in deviceKeys/{deviceId}.
      const claimed = await claimDeviceCallable({
        deviceId: rawDeviceId,
        name: cleanName,
      });

      const { deviceId, name, deviceKey } = claimed.data;

      await bleClient.sendCredentials(
        {
          ssid: selectedSsid.trim(),
          password,
          device_key: deviceKey,
        },
        async (ack) => {
          if (ack === "connecting") {
            setStep("connecting");
          } else if (ack === "failed") {
            setErrorMsg(`ESP32 failed to join "${selectedSsid.trim()}"`);
            setStep("error");
          } else if (ack === "connected") {
            setStep("waiting_first_reading");
            await waitForFirstReading(deviceId);
            await bleClient.disconnect();
            setStep("success");
            onConnected({ id: deviceId, name });
          }
        },
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to provision device");
      setStep("error");
    }
  }

  async function waitForFirstReading(deviceId: string): Promise<void> {
    const hourDocId = formatUtcHourDocId(currentUtcHourStartSec());
    const hourRef = doc(db, `users/${userId}/devices/${deviceId}/hours/${hourDocId}`);

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timeoutTimer);
        unsub();
        resolve();
      };

      const unsub = onSnapshot(
        hourRef,
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as HourBucketDoc | undefined;
          if (data?.readings && Object.keys(data.readings).length > 0) {
            finish();
          }
        },
        () => {
          // Do not block forever on listener error
        },
      );

      // Timeout after 2 minutes so user isn't trapped if ESP32 takes longer
      const timeoutTimer = setTimeout(finish, 120_000);
    });
  }

  function handleRetry() {
    bleClient.disconnect().catch(() => {});
    setErrorMsg(null);
    setStep("idle");
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex items-center gap-2">
          {canGoBack && (
            <button
              type="button"
              onClick={onBack}
              className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label={t.back}
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <h1 className="text-lg font-bold">{t.connectTitle}</h1>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"
          aria-label={t.settingsTitle}
        >
          <Settings className="w-5 h-5" />
        </button>
      </header>

      <main className="flex-1 max-w-md w-full mx-auto p-5 space-y-5">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {t.connectSubtitle}
        </p>

        {!webBleSupported && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 flex gap-3 text-sm">
            <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
            <span>{t.webBleUnsupported}</span>
          </div>
        )}

        {step === "idle" && (
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-center space-y-4">
            <Bluetooth className="w-12 h-12 mx-auto text-slate-700 dark:text-slate-300" />
            <button
              type="button"
              disabled={!webBleSupported}
              onClick={handleScanAndConnect}
              className="w-full rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold py-3 text-sm disabled:opacity-40"
            >
              {t.startScan}
            </button>
          </div>
        )}

        {(step === "scanning" ||
          step === "device_found" ||
          step === "loading_wifi" ||
          step === "connecting" ||
          step === "waiting_first_reading") && (
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 flex flex-col items-center gap-3 text-center">
            <Loader2 className="w-8 h-8 animate-spin text-slate-600 dark:text-slate-300" />
            <div className="text-sm font-semibold">
              {step === "scanning" && t.stepScanning}
              {step === "device_found" && `${t.stepDeviceFound}: ${bleDevice?.name}`}
              {step === "loading_wifi" && t.stepLoadingWifi}
              {step === "connecting" && t.stepConnecting}
              {step === "waiting_first_reading" && t.stepWaitingFirstReading}
            </div>
          </div>
        )}

        {step === "choose_network" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">{t.stepChooseNetwork}</h2>
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={useHiddenSsid}
                  onChange={(e) => setUseHiddenSsid(e.target.checked)}
                />
                {t.hiddenSsidToggle}
              </label>
            </div>

            {useHiddenSsid ? (
              <div className="space-y-3">
                <input
                  type="text"
                  value={selectedSsid}
                  onChange={(e) => setSelectedSsid(e.target.value)}
                  placeholder={t.ssidPlaceholder}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm"
                />
                <button
                  type="button"
                  disabled={!selectedSsid.trim()}
                  onClick={() => setStep("entering_password")}
                  className="w-full rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold py-3 text-sm disabled:opacity-50"
                >
                  {t.continueBtn}
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {wifiList.map((net) => (
                  <button
                    key={net.ssid}
                    type="button"
                    onClick={() => {
                      setSelectedSsid(net.ssid);
                      setStep("entering_password");
                    }}
                    className="w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between hover:border-slate-400"
                  >
                    <span className="flex items-center gap-2.5 text-sm font-medium">
                      <Wifi className="w-4 h-4 text-slate-500" />
                      {net.ssid}
                    </span>
                    <span className="text-xs font-mono text-slate-500">
                      {net.rssi} dBm
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {step === "entering_password" && (
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h2 className="text-sm font-semibold">
              {t.stepEnteringPassword}: <span className="font-mono">{selectedSsid}</span>
            </h2>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-500">
                {t.deviceNameLabel}
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3.5 py-2.5 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-500">
                {t.wifiPasswordPlaceholder}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3.5 py-2.5 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStep("choose_network")}
                className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 py-2.5 text-sm font-medium"
              >
                {t.back}
              </button>
              <button
                type="button"
                onClick={handleSendCredentials}
                className="flex-[1.5] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 py-2.5 text-sm font-semibold"
              >
                {t.sendCredentials}
              </button>
            </div>
          </div>
        )}

        {step === "success" && (
          <div className="rounded-2xl border border-emerald-500 bg-emerald-500/10 p-6 text-center space-y-2">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
            <div className="font-semibold">{t.stepSuccess}</div>
          </div>
        )}

        {step === "error" && (
          <div className="rounded-2xl border border-red-500/50 bg-red-500/10 p-5 space-y-3">
            <div className="font-semibold text-red-600 dark:text-red-400">
              {t.stepError}
            </div>
            {errorMsg && (
              <p className="text-xs text-slate-700 dark:text-slate-300">{errorMsg}</p>
            )}
            <button
              type="button"
              onClick={handleRetry}
              className="w-full rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold py-2.5 text-sm"
            >
              {t.retry}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
