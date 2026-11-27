export type SafetyLevel = "green" | "yellow" | "red";
export type TimeRange = "hour" | "day" | "week" | "two_weeks";
export type ChartMetric = "tvocs" | "mq135" | "temperature";

export interface Device {
  id: string;
  name: string;
  createdAt?: string | number;
}

/**
 * Processed reading stored in IndexedDB cache and used by UI/charts.
 * `ts` is Unix epoch seconds.
 */
export interface Reading {
  ts: number;
  r_temp: number;
  temp: number;
  mq135: number;
  tvocs: number;
  status: 1 | 2 | 3;
}

export type ReadingTuple = [number, number, number, number, number];

export interface HourBucketDoc {
  start: number;
  readings?: Record<string, ReadingTuple>;
}

export interface WifiNetwork {
  ssid: string;
  rssi: number;
}

export interface BleDeviceRef {
  id: string;
  name: string;
}

export type BleAckStatus = "connecting" | "connected" | "failed";
