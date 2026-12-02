import type { User } from "firebase/auth";
import type { Device, Range, Reading } from "../types";

const baseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const publicKey = import.meta.env.VITE_SUPABASE_PUBLIC_KEY?.trim();
export const telemetryConfigured = Boolean(baseUrl && publicKey);

export class TelemetryError extends Error {
  constructor(readonly status: number) {
    super(`Telemetry request failed (${status})`);
  }
}

export function accessLost(error: unknown) {
  return error instanceof TelemetryError && error.status === 403;
}

async function request<T>(
  user: User,
  action: string,
  params: Record<string, string>,
  signal?: AbortSignal,
  body?: Record<string, unknown>,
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

  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(url, {
    headers, signal: AbortSignal.any(signal ? [signal, AbortSignal.timeout(8_000)] : [AbortSignal.timeout(8_000)]), cache: "no-store",
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new TelemetryError(response.status);
  return response.json() as Promise<T>;
}

export async function listDevices(user: User, signal: AbortSignal) {
  return (await request<{ devices: Device[] }>(user, "devices", {}, signal)).devices;
}

export async function chart(user: User, deviceId: string, range: Range, signal: AbortSignal) {
  const payload = await request<{ points: Reading[] }>(user, "chart", { deviceId, range, partial: "true" }, signal);
  return payload.points.sort((a, b) => a.ts_epoch - b.ts_epoch);
}

type SnapshotSensors = Pick<Reading, "r_temp" | "temp" | "mq135" | "tvocs" | "source" | "timestampSource">;

export type Charging = {
  session: string | null;
  reportedOn: boolean | null;
  commandedOn?: boolean | null;
  relayFault?: boolean | null;
  /** false: no contact feedback wiring; the reported state is the board's command. */
  contactVerified?: boolean | null;
  /** local: the board runs the relay from its sensors and applies saved On/Off commands. */
  control?: "local" | "server";
  /** The latest On/Off hasn't reached the board yet. */
  pending?: boolean;
  /** Red cutoff latched on the board. */
  cutoff?: boolean | null;
  /** Startup system check: "pass" or comma-separated failed items. */
  selfTest?: string | null;
  relayReportedAt?: string | null;
  ready: boolean;
  requestedOn: boolean;
  sensorSnapshot?: Partial<SnapshotSensors> | null;
  sampleEpochSec?: number | null;
};

export function charging(user: User, deviceId: string, signal: AbortSignal) {
  return request<Charging>(user, "charging", { deviceId }, signal);
}

export function setCharging(user: User, deviceId: string, enabled: boolean, session: string | null, signal: AbortSignal) {
  return request<Charging>(user, "charging", {}, signal, { deviceId, enabled, session });
}

export function snapshotReading({ sensorSnapshot, sampleEpochSec }: Charging): Reading | undefined {
  if (!sensorSnapshot || typeof sampleEpochSec !== "number" || !Number.isFinite(sampleEpochSec) || sampleEpochSec <= 0) return;
  const { r_temp, temp, mq135, tvocs } = sensorSnapshot;
  return {
    ts_epoch: sampleEpochSec, source: sensorSnapshot.source === "ble" ? "ble" : "direct",
    timestampSource: sensorSnapshot.timestampSource, r_temp: r_temp ?? null, temp: temp ?? null,
    mq135: mq135 ?? null, tvocs: tvocs ?? null,
    status: null, voltage: null, current: null, health: null,
  };
}

/** recipient_uid is only used to address API calls; show recipient_name. */
export type DeviceShare = { recipient_uid: string; can_control_charger: boolean; recipient_name?: string | null };
export type PendingShare = DeviceShare;
export type ShareRecipient = { uid: string; name: string };
export type IncomingShare = { id: string; device_name: string; sender_name: string; can_control_charger: boolean };

export function findShareRecipient(user: User, deviceId: string, contact: string, signal: AbortSignal) {
  return request<{ recipient: ShareRecipient | null }>(user, "share-recipient", {}, signal, { deviceId, contact });
}

export async function incomingShares(user: User, signal: AbortSignal) {
  return (await request<{ requests: IncomingShare[] }>(user, "share-requests", {}, signal)).requests;
}

export async function respondToShare(user: User, requestId: string, accept: boolean, signal: AbortSignal) {
  await request(user, "share-requests", {}, signal, { requestId, accept });
}

export async function cancelShare(user: User, deviceId: string, recipientUid: string, signal: AbortSignal) {
  await request(user, "cancel-share-request", {}, signal, { deviceId, recipientUid });
}

export async function listShares(user: User, deviceId: string, signal: AbortSignal) {
  return request<{ shares: DeviceShare[]; pending: PendingShare[] }>(user, "device-shares", { deviceId }, signal);
}

export async function setShare(user: User, deviceId: string, recipientUid: string, canControlCharger: boolean | null, signal: AbortSignal) {
  await request(user, "device-shares", {}, signal, { deviceId, recipientUid, canControlCharger });
}

export function provisionExistingDevice(user: User, device: Device, signal: AbortSignal) {
  return request<{ deviceId: string; deviceKey: string }>(user, "claim", {}, signal, {
    deviceId: device.device_id, name: device.name || device.device_id,
  });
}

/** The phone number saved on the account (typed once, no SMS), or null if none yet. */
export async function getProfilePhone(user: User, signal?: AbortSignal) {
  return (await request<{ phone: string | null }>(user, "profile", {}, signal)).phone;
}

export async function saveProfilePhone(user: User, phone: string, signal?: AbortSignal) {
  return (await request<{ phone: string }>(user, "profile", {}, signal, { phone })).phone;
}
