import { useEffect, useRef, useState } from "react";
import { BellRing, RefreshCw, Settings, WifiOff, X } from "lucide-react";
import { StatusCards } from "../components/StatusCards";
import { TelemetryChart } from "../components/TelemetryChart";
import { THRESHOLDS } from "../config/thresholds";
import { useI18n } from "../i18n/I18nContext";
import {
  getActivePushSubscription,
  isVapidConfigured,
  isWebPushSupported,
  subscribeToEmergencyPush,
} from "../lib/pushNotifications";
import { startDeviceTelemetrySync } from "../lib/telemetrySync";
import type { ChartMetric, Device, Reading, TimeRange } from "../types";

interface DashboardPageProps {
  userId: string;
  device: Device;
  onOpenSettings: () => void;
}

export function DashboardPage({ userId, device, onOpenSettings }: DashboardPageProps) {
  const { lang, t } = useI18n();
  const [allReadings, setAllReadings] = useState<Reading[]>([]);
  const [latestReading, setLatestReading] = useState<Reading | null>(null);
  const [chartReadings, setChartReadings] = useState<Reading[]>([]);
  const [chartLoading, setChartLoading] = useState(true);
  const [backfillPercent, setBackfillPercent] = useState<number | null>(null);
  const [range, setRange] = useState<TimeRange>("hour");
  const [metric, setMetric] = useState<ChartMetric>("tvocs");
  const [secondsAgo, setSecondsAgo] = useState<number | null>(null);
  const [isRealtimeLive, setIsRealtimeLive] = useState(false);
  const [showPushPrompt, setShowPushPrompt] = useState(false);
  const [pushSubscribing, setPushSubscribing] = useState(false);
  const [syncNonce, setSyncNonce] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const workerReqIdRef = useRef(0);

  // Start IndexedDB-first sync + backfill + current-hour onSnapshot listener
  useEffect(() => {
    setChartLoading(true);
    const stop = startDeviceTelemetrySync(userId, device.id, {
      onReadingsUpdated: (readings, latest) => {
        setAllReadings(readings);
        setLatestReading(latest);
        setChartLoading(false);
      },
      onBackfillProgress: (pct) => {
        setBackfillPercent(pct);
      },
      onLiveStateChanged: (live) => {
        setIsRealtimeLive(live);
      },
    });
    return stop;
  }, [userId, device.id, syncNonce]);

  // Spawn dedicated Web Worker for chart slicing & averaging (zero network calls on range switch)
  useEffect(() => {
    const worker = new Worker(new URL("../workers/chartWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<{ id: number; readings: Reading[] }>) => {
      if (event.data.id === workerReqIdRef.current) {
        setChartReadings(event.data.readings);
      }
    };
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!workerRef.current) return;
    const reqId = ++workerReqIdRef.current;
    workerRef.current.postMessage({
      id: reqId,
      readings: allReadings,
      range,
      nowSec: Math.floor(Date.now() / 1000),
    });
  }, [allReadings, range, metric]);

  // Check whether to show emergency Web Push opt-in prompt
  useEffect(() => {
    let active = true;
    async function checkPush() {
      if (!isWebPushSupported() || !isVapidConfigured()) return;
      if (Notification.permission === "denied") return;
      const sub = await getActivePushSubscription();
      if (active && !sub) {
        setShowPushPrompt(true);
      }
    }
    checkPush();
    return () => {
      active = false;
    };
  }, []);

  async function handleEnablePush() {
    setPushSubscribing(true);
    try {
      await subscribeToEmergencyPush(lang);
      setShowPushPrompt(false);
    } catch {
      setShowPushPrompt(false);
    } finally {
      setPushSubscribing(false);
    }
  }

  // Relative "last updated X seconds ago" ticker + 60s offline threshold (ts is Unix epoch seconds)
  useEffect(() => {
    const updateTicker = () => {
      if (!latestReading) {
        setSecondsAgo(null);
        return;
      }
      const diff = Math.max(0, Math.floor(Date.now() / 1000) - latestReading.ts);
      setSecondsAgo(diff);
    };
    updateTicker();
    const timer = setInterval(updateTicker, 1000);
    return () => clearInterval(timer);
  }, [latestReading]);

  const isOffline =
    secondsAgo !== null && secondsAgo > THRESHOLDS.offlineTimeoutSeconds;

  const ranges: Array<{ key: TimeRange; label: string }> = [
    { key: "hour", label: t.rangeHour },
    { key: "day", label: t.rangeDay },
    { key: "week", label: t.rangeWeek },
    { key: "two_weeks", label: t.rangeTwoWeeks },
  ];

  const metrics: Array<{ key: ChartMetric; label: string }> = [
    { key: "tvocs", label: t.metricTvoc },
    { key: "mq135", label: t.metricMq135 },
    { key: "temperature", label: t.metricTemperature },
  ];

  return (
    <div className="h-[100dvh] flex flex-col max-w-5xl mx-auto px-3 py-2.5 gap-2.5 overflow-hidden">
      {/* Compact Top Bar */}
      <header className="flex items-center justify-between shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-base sm:text-lg font-bold truncate">
              {device.name}
            </h1>
            <span
              className={`w-2 h-2 rounded-full ${
                isRealtimeLive ? "bg-emerald-500" : "bg-slate-400"
              }`}
              title={t.realtimeLive}
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {secondsAgo !== null && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {secondsAgo < 60
                  ? t.lastUpdatedSeconds(secondsAgo)
                  : t.lastUpdatedMinutes(Math.floor(secondsAgo / 60))}
              </span>
            )}
            {isOffline && (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 border border-red-500/40 px-2 py-0.5 text-[11px] font-semibold text-red-600 dark:text-red-400">
                <WifiOff className="w-3 h-3" />
                {t.deviceOffline}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSyncNonce((n) => n + 1)}
            className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800"
            aria-label={t.settingsTitle}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Initial 14-day history backfill progress bar */}
      {backfillPercent !== null && (
        <div className="shrink-0 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300">
            <span>{t.syncingHistory(backfillPercent)}</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-sky-500 transition-all duration-300"
              style={{ width: `${backfillPercent}%` }}
            />
          </div>
        </div>
      )}

      {/* Optional compact Web Push opt-in bar */}
      {showPushPrompt && (
        <div className="shrink-0 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <BellRing className="w-4 h-4 text-amber-500 shrink-0" />
            <span className="truncate text-slate-700 dark:text-slate-200">
              {t.pushBannerPrompt}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={pushSubscribing}
              onClick={handleEnablePush}
              className="rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-2.5 py-1 font-semibold"
            >
              {t.pushEnableBtn}
            </button>
            <button
              type="button"
              onClick={() => setShowPushPrompt(false)}
              className="p-1 text-slate-400 hover:text-slate-600"
              aria-label="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TOP 30%: 4 status/metric cards */}
      <section className="basis-[30%] min-h-[168px] shrink-0">
        <StatusCards reading={latestReading} />
      </section>

      {/* BOTTOM 70%: Recharts line chart */}
      <section className="basis-[70%] min-h-0 flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          {/* Metric Switcher */}
          <div className="flex gap-1.5">
            {metrics.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setMetric(m.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                  metric === m.key
                    ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent"
                    : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Time Range Selector */}
          <div className="flex gap-1">
            {ranges.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setRange(r.key)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                  range === r.key
                    ? "bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-white border-slate-300 dark:border-slate-700"
                    : "border-transparent text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/50"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <TelemetryChart
          readings={chartReadings}
          metric={metric}
          range={range}
          loading={chartLoading}
        />
      </section>
    </div>
  );
}
