import type { SafetyLevel } from "../types";

/**
 * Single centralized configuration file for all BatterySafe thresholds
 * and BLE GATT placeholder UUIDs.
 */
export const THRESHOLDS = {
  mq135: {
    yellow: 700,
    red: 1000,
  },
  tvocs: {
    yellow: 1500,
    red: 3000,
  },
  temperature: {
    yellow: 40,
    red: 50,
  },
  offlineTimeoutSeconds: 60,
} as const;

export const BLE_UUIDS = {
  // Replace with your ESP32 GATT UUIDs
  service: "4fafc201-1fb5-459e-8fcc-c5c9c331914b",
  wifiListCharacteristic: "beb5483e-36e1-4688-b7f5-ea07361b26a8",
  credentialsWriteCharacteristic: "beb5483e-36e1-4688-b7f5-ea07361b26a9",
  statusCharacteristic: "beb5483e-36e1-4688-b7f5-ea07361b26aa",
} as const;

export function evaluateMq135(value: number): SafetyLevel {
  if (value > THRESHOLDS.mq135.red) return "red";
  if (value > THRESHOLDS.mq135.yellow) return "yellow";
  return "green";
}

export function evaluateTvoc(value: number): SafetyLevel {
  if (value > THRESHOLDS.tvocs.red) return "red";
  if (value > THRESHOLDS.tvocs.yellow) return "yellow";
  return "green";
}

export function evaluateTemperature(value: number): SafetyLevel {
  if (value > THRESHOLDS.temperature.red) return "red";
  if (value > THRESHOLDS.temperature.yellow) return "yellow";
  return "green";
}

export function evaluateStatus(status: number): SafetyLevel {
  if (status === 3) return "red";
  if (status === 2) return "yellow";
  return "green";
}
