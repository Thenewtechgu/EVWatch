import type { User } from "firebase/auth";
import type { Device, Range, Reading } from "../types";

const baseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const publicKey = import.meta.env.VITE_SUPABASE_PUBLIC_KEY?.trim();
export const telemetryConfigured = Boolean(baseUrl && publicKey);

async function get<T>(
  user: User,
  action: "devices" | "chart" | "charging",
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<T> {
  if (!baseUrl || !publicKey) throw new Error("Missing telemetry configuration");
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") throw new Error("Expected an HTTPS telemetry endpoint");
  url.pathname = "/functions/v1/app-api";
  url.search = new URLSearchParams({ action, ...params }).toString();

  const headers = new Headers({
    apikey: publicKey,
    "X-Firebase-Token": await user.getIdToken(),
  });
  if (publicKey.split(".").length === 3) headers.set("Authorization", "Bearer " + publicKey);

  const response = await fetch(url, { headers, signal, cache: "no-store" });
  if (!response.ok) throw new Error("Telemetry request failed (" + response.status + ")");
  return response.json() as Promise<T>;
}

export async function listDevices(user: User, signal: AbortSignal) {
  return (await get<{ devices: Device[] }>(user, "devices", {}, signal)).devices;
}

export async function chart(user: User, deviceId: string, range: Range, signal: AbortSignal) {
  const payload = await get<{ points: Reading[] }>(user, "chart", { deviceId, range }, signal);
  return payload.points.sort((a, b) => a.ts_epoch - b.ts_epoch);
}

export async function latestSnapshot(user: User, deviceId: string, signal: AbortSignal): Promise<Reading | null> {
  const { sensorSnapshot, sampleEpochSec } = await get<{
    sensorSnapshot?: Partial<Pick<Reading, "r_temp" | "temp" | "mq135" | "tvocs">> | null;
    sampleEpochSec?: number | null;
  }>(user, "charging", { deviceId }, signal);

  if (!sensorSnapshot || typeof sampleEpochSec !== "number" || !Number.isFinite(sampleEpochSec) || sampleEpochSec <= 0) {
    return null;
  }

  const { r_temp, temp, mq135, tvocs } = sensorSnapshot;
  if ([r_temp, temp, mq135, tvocs].every((value) => value == null)) return null;

  return {
    ts_epoch: sampleEpochSec,
    r_temp: r_temp ?? null,
    temp: temp ?? null,
    mq135: mq135 ?? null,
    tvocs: tvocs ?? null,
    status: null,
    voltage: null,
    current: null,
    health: null,
  };
}
