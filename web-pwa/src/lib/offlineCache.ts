import type { Device } from "../types";
import { emptyTelemetry, type LiveTelemetry, type SavedTelemetry } from "./liveTelemetry";

const prefix = "evwatch-dashboard-v1/";
const accountKey = (uid: string) => prefix + encodeURIComponent(uid) + "/";
const deviceKey = (uid: string, id: string) => accountKey(uid) + encodeURIComponent(id);

function load<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined; }
  catch { return undefined; }
}

function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage can be unavailable. */ }
}

export function savedDevices(uid: string) {
  const devices = load<Device[]>(accountKey(uid));
  return Array.isArray(devices) ? devices : undefined;
}

export function savedSelection(uid: string) {
  return load<string>(accountKey(uid) + "/selection");
}

export function saveSelection(uid: string, id: string) {
  save(accountKey(uid) + "/selection", id);
}

export function saveDevices(uid: string, devices: Device[]) {
  for (const previous of savedDevices(uid) ?? []) {
    if (!devices.some((device) => device.device_id === previous.device_id)) {
      forgetDevice(uid, previous.device_id);
    }
  }
  save(accountKey(uid), devices);
}

export function forgetDevice(uid: string, id: string) {
  try { localStorage.removeItem(deviceKey(uid, id)); } catch { /* Storage can be unavailable. */ }
}

export function restoreTelemetry(uid: string, id: string): LiveTelemetry {
  const saved = load<SavedTelemetry>(deviceKey(uid, id));
  return { ...emptyTelemetry(), ...saved, saved: Boolean(saved) };
}

export function saveTelemetry(uid: string, id: string, state: LiveTelemetry) {
  const { gauges, sampledAt, history, air, sampleSource, timestampSource, unavailable } = state;
  if (sampledAt !== undefined || Object.values(history).some((points) => points?.length)) {
    save(deviceKey(uid, id), { gauges, sampledAt, history, air, sampleSource, timestampSource, unavailable });
  }
}
