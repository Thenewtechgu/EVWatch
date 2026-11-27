import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { LineChart as LineChartIcon, Loader2 } from "lucide-react";
import { THRESHOLDS } from "../config/thresholds";
import { useI18n } from "../i18n/I18nContext";
import type { ChartMetric, Reading, TimeRange } from "../types";

interface TelemetryChartProps {
  readings: Reading[];
  metric: ChartMetric;
  range: TimeRange;
  loading: boolean;
}

function formatAxisTime(epochSec: number, range: TimeRange): string {
  const d = new Date(epochSec * 1000);
  if (range === "hour" || range === "day") {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { day: "2-digit", month: "2-digit" });
}

function formatTooltipTime(epochSec: number, range: TimeRange): string {
  const d = new Date(epochSec * 1000);
  if (range === "hour" || range === "day") {
    return d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return d.toLocaleString([], {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function TelemetryChart({
  readings,
  metric,
  range,
  loading,
}: TelemetryChartProps) {
  const { t } = useI18n();

  const yellowThreshold =
    metric === "tvocs"
      ? THRESHOLDS.tvocs.yellow
      : metric === "mq135"
        ? THRESHOLDS.mq135.yellow
        : THRESHOLDS.temperature.yellow;

  const redThreshold =
    metric === "tvocs"
      ? THRESHOLDS.tvocs.red
      : metric === "mq135"
        ? THRESHOLDS.mq135.red
        : THRESHOLDS.temperature.red;

  if (loading && readings.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-500 dark:text-slate-400">
        <Loader2 className="w-7 h-7 animate-spin" />
        <span className="text-sm">{t.loadingChart}</span>
      </div>
    );
  }

  if (readings.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 gap-2">
        <LineChartIcon className="w-10 h-10 text-slate-400" />
        <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
          {t.noData}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
          {t.noDataHint}
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 w-full min-h-[220px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={readings}
          margin={{ top: 10, right: 12, left: -12, bottom: 4 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.22} />
          <XAxis
            dataKey="ts"
            tickFormatter={(v) => formatAxisTime(Number(v), range)}
            tick={{ fontSize: 11, fill: "#64748b" }}
            minTickGap={28}
          />
          <YAxis
            tick={{ fontSize: 11, fill: "#64748b" }}
            domain={[
              0,
              (dataMax: number) => Math.max(dataMax, Math.ceil(redThreshold * 1.1)),
            ]}
          />
          <Tooltip
            labelFormatter={(v) => formatTooltipTime(Number(v), range)}
            contentStyle={{
              borderRadius: "12px",
              border: "1px solid rgba(148,163,184,0.3)",
              backgroundColor: "rgba(15,23,42,0.92)",
              color: "#f8fafc",
              fontSize: "12px",
            }}
          />

          <ReferenceLine
            y={yellowThreshold}
            stroke="#f59e0b"
            strokeDasharray="6 6"
            strokeWidth={1.5}
            label={{
              value: `${t.yellowThreshold}: ${yellowThreshold}`,
              position: "insideTopRight",
              fill: "#f59e0b",
              fontSize: 10,
            }}
          />
          <ReferenceLine
            y={redThreshold}
            stroke="#ef4444"
            strokeDasharray="6 6"
            strokeWidth={1.5}
            label={{
              value: `${t.redThreshold}: ${redThreshold}`,
              position: "insideTopRight",
              fill: "#ef4444",
              fontSize: 10,
            }}
          />

          {metric === "temperature" ? (
            <>
              <Legend wrapperStyle={{ fontSize: "12px" }} />
              <Line
                type="monotone"
                dataKey="temp"
                name={`${t.batteryTemp} (°C)`}
                stroke="#38bdf8"
                strokeWidth={2.2}
                dot={false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="r_temp"
                name={`${t.roomTemp} (°C)`}
                stroke="#818cf8"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            </>
          ) : (
            <Line
              type="monotone"
              dataKey={metric}
              name={metric === "tvocs" ? t.metricTvoc : t.metricMq135}
              stroke="#38bdf8"
              strokeWidth={2.2}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
