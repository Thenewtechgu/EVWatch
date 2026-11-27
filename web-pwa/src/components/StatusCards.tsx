import { Flame, ShieldCheck, AlertTriangle, Wind, FlaskConical, Thermometer } from "lucide-react";
import {
  evaluateMq135,
  evaluateStatus,
  evaluateTemperature,
  evaluateTvoc,
} from "../config/thresholds";
import { useI18n } from "../i18n/I18nContext";
import type { Reading, SafetyLevel } from "../types";

const LEVEL_STYLES: Record<
  SafetyLevel,
  { text: string; bg: string; border: string }
> = {
  green: {
    text: "text-emerald-600 dark:text-emerald-400",
    bg: "bg-emerald-500/10 dark:bg-emerald-500/15",
    border: "border-emerald-500/30",
  },
  yellow: {
    text: "text-amber-600 dark:text-amber-400",
    bg: "bg-amber-500/10 dark:bg-amber-500/15",
    border: "border-amber-500/35",
  },
  red: {
    text: "text-red-600 dark:text-red-400",
    bg: "bg-red-500/12 dark:bg-red-500/20",
    border: "border-red-500/45",
  },
};

const NEUTRAL_CARD =
  "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800";

export function StatusCards({ reading }: { reading: Reading | null }) {
  const { t } = useI18n();

  const statusCode = reading?.status;
  const statusLevel = statusCode ? evaluateStatus(statusCode) : null;
  const isFire = statusCode === 3;

  const statusText =
    statusCode === 3
      ? t.statusFire
      : statusCode === 2
        ? t.statusWarning
        : statusCode === 1
          ? t.statusNormal
          : "--";

  const mqLevel = reading ? evaluateMq135(reading.mq135) : null;
  const tvocLevel = reading ? evaluateTvoc(reading.tvocs) : null;
  const batteryTempLevel = reading ? evaluateTemperature(reading.temp) : null;
  const roomTempLevel = reading ? evaluateTemperature(reading.r_temp) : null;

  const worstTempLevel: SafetyLevel | null =
    batteryTempLevel === "red" || roomTempLevel === "red"
      ? "red"
      : batteryTempLevel === "yellow" || roomTempLevel === "yellow"
        ? "yellow"
        : batteryTempLevel && roomTempLevel
          ? "green"
          : null;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 h-full">
      {/* 1. STATUS card */}
      <div
        className={`rounded-2xl border p-3 flex flex-col justify-between transition-colors ${
          statusLevel
            ? `${LEVEL_STYLES[statusLevel].bg} ${LEVEL_STYLES[statusLevel].border}`
            : NEUTRAL_CARD
        } ${isFire ? "animate-fire-pulse ring-2 ring-red-500/60" : ""}`}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 dark:text-slate-400">
            {t.statusLabel}
          </span>
          {statusCode === 3 ? (
            <Flame className="w-4 h-4 text-red-500" />
          ) : statusCode === 2 ? (
            <AlertTriangle className="w-4 h-4 text-amber-500" />
          ) : (
            <ShieldCheck
              className={`w-4 h-4 ${
                statusLevel ? LEVEL_STYLES[statusLevel].text : "text-slate-400"
              }`}
            />
          )}
        </div>
        <div
          className={`text-lg sm:text-xl font-bold truncate ${
            statusLevel ? LEVEL_STYLES[statusLevel].text : "text-slate-400"
          }`}
        >
          {statusText}
        </div>
      </div>

      {/* 2. MQ135 card */}
      <div
        className={`rounded-2xl border p-3 flex flex-col justify-between ${
          mqLevel
            ? `${LEVEL_STYLES[mqLevel].bg} ${LEVEL_STYLES[mqLevel].border}`
            : NEUTRAL_CARD
        }`}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 dark:text-slate-400">
            {t.mq135Label}
          </span>
          <Wind
            className={`w-4 h-4 ${
              mqLevel ? LEVEL_STYLES[mqLevel].text : "text-slate-400"
            }`}
          />
        </div>
        <div className="flex items-baseline gap-1">
          <span
            className={`text-xl font-bold font-mono ${
              mqLevel ? LEVEL_STYLES[mqLevel].text : "text-slate-400"
            }`}
          >
            {reading ? Math.round(reading.mq135) : "--"}
          </span>
          {reading && (
            <span className="text-xs text-slate-500 dark:text-slate-400">idx</span>
          )}
        </div>
      </div>

      {/* 3. TVOC card */}
      <div
        className={`rounded-2xl border p-3 flex flex-col justify-between ${
          tvocLevel
            ? `${LEVEL_STYLES[tvocLevel].bg} ${LEVEL_STYLES[tvocLevel].border}`
            : NEUTRAL_CARD
        }`}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 dark:text-slate-400">
            {t.tvocLabel}
          </span>
          <FlaskConical
            className={`w-4 h-4 ${
              tvocLevel ? LEVEL_STYLES[tvocLevel].text : "text-slate-400"
            }`}
          />
        </div>
        <div className="flex items-baseline gap-1">
          <span
            className={`text-xl font-bold font-mono ${
              tvocLevel ? LEVEL_STYLES[tvocLevel].text : "text-slate-400"
            }`}
          >
            {reading ? Math.round(reading.tvocs) : "--"}
          </span>
          {reading && (
            <span className="text-xs text-slate-500 dark:text-slate-400">ppb</span>
          )}
        </div>
      </div>

      {/* 4. TEMPERATURE card (Battery & Room colored independently) */}
      <div
        className={`rounded-2xl border p-3 flex flex-col justify-between ${
          worstTempLevel
            ? `${LEVEL_STYLES[worstTempLevel].bg} ${LEVEL_STYLES[worstTempLevel].border}`
            : NEUTRAL_CARD
        }`}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 dark:text-slate-400">
            {t.temperatureLabel}
          </span>
          <ThermostatIcon level={worstTempLevel} />
        </div>
        <div className="grid grid-cols-2 gap-2 items-end">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {t.batteryTemp}
            </div>
            <div
              className={`text-base sm:text-lg font-bold font-mono ${
                batteryTempLevel
                  ? LEVEL_STYLES[batteryTempLevel].text
                  : "text-slate-400"
              }`}
            >
              {reading ? `${reading.temp.toFixed(1)}°` : "--"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {t.roomTemp}
            </div>
            <div
              className={`text-base sm:text-lg font-bold font-mono ${
                roomTempLevel
                  ? LEVEL_STYLES[roomTempLevel].text
                  : "text-slate-400"
              }`}
            >
              {reading ? `${reading.r_temp.toFixed(1)}°` : "--"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ThermostatIcon({ level }: { level: SafetyLevel | null }) {
  return (
    <Thermometer
      className={`w-4 h-4 ${
        level ? LEVEL_STYLES[level].text : "text-slate-400"
      }`}
    />
  );
}
