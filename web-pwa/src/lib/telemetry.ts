import type { User } from "firebase/auth";
import type { Device, Range, Reading } from "../types";

const baseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const publicKey = import.meta.env.VITE_SUPABASE_PUBLIC_KEY?.trim();
export const telemetryConfigured = Boolean(baseUrl && publicKey);

async function get<T>(
  user: User,
  action: "devices" | "chart",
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
