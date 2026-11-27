import type { Reading, TimeRange } from "../types";

interface WorkerRequest {
  id: number;
  readings: Reading[];
  range: TimeRange;
  nowSec: number;
}

function downsampleHour(readings: Reading[], nowSec: number): Reading[] {
  const cutoff = nowSec - 3600;
  const raw = readings.filter((r) => r.ts >= cutoff).sort((a, b) => a.ts - b.ts);
  const maxPoints = 120;
  if (raw.length <= maxPoints) return raw;

  const step = Math.ceil(raw.length / maxPoints);
  const out: Reading[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (i % step === 0 || i === raw.length - 1) {
      out.push(raw[i]);
    }
  }
  return out;
}

function aggregateByBucket(
  readings: Reading[],
  cutoffSec: number,
  bucketSeconds: number,
): Reading[] {
  const buckets = new Map<
    number,
    {
      count: number;
      rTempSum: number;
      tempSum: number;
      mqSum: number;
      tvocSum: number;
      maxStatus: 1 | 2 | 3;
    }
  >();

  for (const r of readings) {
    if (r.ts < cutoffSec) continue;
    const bucketStart = Math.floor(r.ts / bucketSeconds) * bucketSeconds;
    let agg = buckets.get(bucketStart);
    if (!agg) {
      agg = {
        count: 0,
        rTempSum: 0,
        tempSum: 0,
        mqSum: 0,
        tvocSum: 0,
        maxStatus: 1,
      };
      buckets.set(bucketStart, agg);
    }
    agg.count++;
    agg.rTempSum += r.r_temp;
    agg.tempSum += r.temp;
    agg.mqSum += r.mq135;
    agg.tvocSum += r.tvocs;
    if (r.status > agg.maxStatus) agg.maxStatus = r.status;
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([ts, agg]) => ({
      ts,
      r_temp: Number((agg.rTempSum / agg.count).toFixed(2)),
      temp: Number((agg.tempSum / agg.count).toFixed(2)),
      mq135: Number((agg.mqSum / agg.count).toFixed(1)),
      tvocs: Number((agg.tvocSum / agg.count).toFixed(1)),
      status: agg.maxStatus,
    }));
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, readings, range, nowSec } = event.data;

  let result: Reading[];
  if (range === "hour") {
    result = downsampleHour(readings, nowSec);
  } else if (range === "day") {
    result = aggregateByBucket(readings, nowSec - 24 * 3600, 3600);
  } else if (range === "week") {
    result = aggregateByBucket(readings, nowSec - 7 * 86400, 86400);
  } else {
    result = aggregateByBucket(readings, nowSec - 14 * 86400, 86400);
  }

  self.postMessage({ id, readings: result });
};
