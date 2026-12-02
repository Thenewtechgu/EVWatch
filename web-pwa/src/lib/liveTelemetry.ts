import type { Charging } from "./telemetry";
import type { Range, Reading } from "../types";

export const offlineAfterMs = 30_000;
const relayFreshMs = 15_000;

export const sensorFields = ["temp", "r_temp", "mq135", "tvocs"] as const;

type SensorField = (typeof sensorFields)[number];
type Gauge = { value: number; sampledAt: number };

export type SavedTelemetry = {
  sampledAt?: number;
  sampleSource?: Reading["source"];
  timestampSource?: Reading["timestampSource"];
  unavailable?: SensorField[];
  gauges: Partial<Record<SensorField, Gauge>>;
  history: Partial<Record<Range, Reading[]>>;
  air?: { status: number; sampledAt: number };
};

export type LiveTelemetry = SavedTelemetry & {
  saved: boolean;
  historyCurrent: Partial<Record<Range, boolean>>;
  relay?: { response: Charging; receivedAt: number };
  relayContactAt?: number;
  relayFailed: boolean;
  historyFailed: boolean;
};

export function emptyTelemetry(): LiveTelemetry {
  return { gauges: {}, history: {}, historyCurrent: {}, saved: false, relayFailed: false, historyFailed: false };
}

export function keepReading(state: LiveTelemetry, reading?: Reading): LiveTelemetry {
  if (!reading || !Number.isFinite(reading.ts_epoch) || reading.ts_epoch <= 0) return state;
  if (reading.source === undefined && state.sampleSource !== undefined) return state;
  const sampledAt = reading.ts_epoch * 1000;
  const shouldUseSameTimestamp = reading.source === "direct" || state.sampleSource === undefined || reading.source === state.sampleSource;
  const gauges = { ...state.gauges };
  for (const field of sensorFields) {
    const value = reading[field];
    if (value != null && (!gauges[field] || sampledAt > gauges[field].sampledAt || (sampledAt === gauges[field].sampledAt && shouldUseSameTimestamp))) {
      gauges[field] = { value, sampledAt };
    }
  }
  const { mq135, tvocs } = reading;
  const airStatus = (mq135 ?? 0) > 1000 || (tvocs ?? 0) > 3000 ? 3
    : (mq135 ?? 0) >= 750 || (tvocs ?? 0) > 1500 ? 2
    : mq135 != null && tvocs != null ? 1 : undefined;
  const air = airStatus !== undefined && (sampledAt > (state.air?.sampledAt ?? 0) || (sampledAt === state.air?.sampledAt && shouldUseSameTimestamp))
    ? { status: airStatus, sampledAt } : state.air;
  const newest = sampledAt > (state.sampledAt ?? 0)
    || (sampledAt === state.sampledAt && (reading.source === "direct" || state.sampleSource === undefined));
  return {
    ...state, gauges, air,
    ...(newest && {
      sampledAt, sampleSource: reading.source, timestampSource: reading.timestampSource,
      unavailable: sensorFields.filter((field) => reading[field] == null),
    }),
    saved: state.saved && !newest,
  };
}

export function keepHistory(state: LiveTelemetry, range: Range, points: Reading[]): LiveTelemetry {
  return {
    ...state, historyFailed: false,
    historyCurrent: { ...state.historyCurrent, [range]: points.length > 0 },
    history: points.length || !state.history[range] ? { ...state.history, [range]: points } : state.history,
  };
}

export function keepRelay(state: LiveTelemetry, response: Charging, receivedAt: number): LiveTelemetry {
  const reportedAt = response.relayReportedAt ? Date.parse(response.relayReportedAt) : NaN;
  const contactAt = Number.isFinite(reportedAt) ? reportedAt : 0;
  return {
    ...state, relay: { response, receivedAt }, relayFailed: false,
    relayContactAt: Math.max(state.relayContactAt ?? 0, contactAt),
  };
}

export function liveStatus(state: LiveTelemetry, now: number, openedAt: number, canControl: boolean) {
  const freshTelemetry = !state.saved && state.sampledAt !== undefined && now - state.sampledAt < offlineAfterMs;
  const current = state.relay?.response;
  const reportedAt = Date.parse(current?.relayReportedAt ?? "");
  const relay = !state.relayFailed && current?.session && reportedAt <= now && now - reportedAt < relayFreshMs
    && now - state.relay!.receivedAt < relayFreshMs ? current : undefined;
  // Boards without contact feedback report their command; it is shown, marked unverified.
  const feedback = relay && typeof relay.relayFault === "boolean" && typeof relay.reportedOn === "boolean"
    ? relay.reportedOn : null;
  const freshDirect = !state.relayFailed && state.relayContactAt !== undefined && now - state.relayContactAt < offlineAfterMs;
  const lastContact = Math.max(openedAt, state.relayContactAt ?? 0);
  const offline = !freshDirect && !relay?.session && now - lastContact >= offlineAfterMs;
  const connection: "offline" | "online" | "reconnecting" = offline ? "offline"
    : (freshDirect || relay?.session) && !(state.relayFailed && state.historyFailed) ? "online" : "reconnecting";
  return {
    connection, freshTelemetry, feedback, relayFault: relay?.relayFault === true,
    contactVerified: relay?.contactVerified !== false,
    // Local control: On is a saved command the board applies when safe, so it can be sent
    // while the board is offline. Not while it is already on or has a relay fault.
    canStart: canControl && (current?.control === "local"
      ? current.relayFault !== true && feedback !== true
      : relay?.ready === true && relay.relayFault === false && feedback === false &&
        relay.commandedOn === false && relay.requestedOn === false),
    queued: current?.control === "local" && current.pending === true,
    cutoff: relay?.cutoff === true,
    session: relay?.session ?? null,
  };
}


const durationSeconds: Record<Range, number> = { hour: 3600, day: 86400, week: 604800, two_weeks: 1209600 };

export function savedWindow(state: LiveTelemetry, range: Range, metric: SensorField) {
  const hasMetric = (reading: Reading) => reading[metric] != null || (metric === "temp" && reading.r_temp != null);
  const preferred = state.history[range]?.filter(hasMetric);
  if (preferred?.length && state.historyCurrent[range]) return { points: preferred, saved: false };

  const recentSeries = Object.values(state.history)
    .filter((points): points is Reading[] => Boolean(points?.some(hasMetric)))
    .map((points) => points.filter(hasMetric))
    .sort((first, second) => second.at(-1)!.ts_epoch - first.at(-1)!.ts_epoch);
  const latest = recentSeries[0];
  if (!latest) return { points: undefined, saved: false };
  const from = latest.at(-1)!.ts_epoch - durationSeconds[range];
  return { points: latest.filter((point) => point.ts_epoch >= from), saved: true };
}
