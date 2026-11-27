import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { HourBucketDoc, Reading } from "../types";

const DB_NAME = "batterysafe-readings-cache";
const DB_VERSION = 1;
export const RETENTION_SECONDS = 14 * 86400;

interface SyncMeta {
  deviceId: string;
  newestHourStart: number;
  hasFullHistory: boolean;
}

interface BatterySafeDbSchema extends DBSchema {
  readings: {
    key: [string, number];
    value: Reading & { deviceId: string };
    indexes: {
      by_device: string;
      by_ts: number;
    };
  };
  meta: {
    key: string;
    value: SyncMeta;
  };
}

let dbPromise: Promise<IDBPDatabase<BatterySafeDbSchema>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<BatterySafeDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("readings")) {
          const store = db.createObjectStore("readings", {
            keyPath: ["deviceId", "ts"],
          });
          store.createIndex("by_device", "deviceId", { unique: false });
          store.createIndex("by_ts", "ts", { unique: false });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "deviceId" });
        }
      },
    });
  }
  return dbPromise;
}

export function flattenHourDoc(docData: HourBucketDoc): Reading[] {
  const map = docData.readings;
  if (!map || typeof map !== "object") return [];

  const result: Reading[] = [];
  for (const [tsKey, tuple] of Object.entries(map)) {
    const ts = Number(tsKey);
    if (!Number.isFinite(ts) || !Array.isArray(tuple) || tuple.length < 5) continue;
    const statusRaw = Number(tuple[4]);
    const status = statusRaw === 3 ? 3 : statusRaw === 2 ? 2 : 1;
    result.push({
      ts,
      r_temp: Number(tuple[0]),
      temp: Number(tuple[1]),
      mq135: Number(tuple[2]),
      tvocs: Number(tuple[3]),
      status,
    });
  }
  result.sort((a, b) => a.ts - b.ts);
  return result;
}

/**
 * Deletes cached readings older than 14 days on every launch.
 */
export async function pruneExpiredReadings(): Promise<void> {
  const cutoffSec = Math.floor(Date.now() / 1000) - RETENTION_SECONDS;
  const db = await getDb();
  const tx = db.transaction("readings", "readwrite");
  const idx = tx.store.index("by_ts");
  let cursor = await idx.openCursor(IDBKeyRange.upperBound(cutoffSec, true));
  while (cursor) {
    await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.done;
}

export async function getCachedReadings(deviceId: string): Promise<Reading[]> {
  const cutoffSec = Math.floor(Date.now() / 1000) - RETENTION_SECONDS;
  const db = await getDb();
  const rows = await db.getAllFromIndex("readings", "by_device", deviceId);
  return rows
    .filter((r) => r.ts >= cutoffSec)
    .map(({ deviceId: _d, ...reading }) => reading)
    .sort((a, b) => a.ts - b.ts);
}

export async function upsertReadingsBatch(
  deviceId: string,
  readings: Reading[],
): Promise<void> {
  if (readings.length === 0) return;
  const db = await getDb();
  const tx = db.transaction("readings", "readwrite");
  for (const r of readings) {
    await tx.store.put({ ...r, deviceId });
  }
  await tx.done;
}

export async function getSyncMeta(deviceId: string): Promise<SyncMeta | undefined> {
  const db = await getDb();
  return db.get("meta", deviceId);
}

export async function setSyncMeta(meta: SyncMeta): Promise<void> {
  const db = await getDb();
  await db.put("meta", meta);
}

export async function clearDeviceCache(deviceId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(["readings", "meta"], "readwrite");
  const idx = tx.objectStore("readings").index("by_device");
  let cursor = await idx.openCursor(IDBKeyRange.only(deviceId));
  while (cursor) {
    await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.objectStore("meta").delete(deviceId);
  await tx.done;
}

export async function clearAllCache(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(["readings", "meta"], "readwrite");
  await tx.objectStore("readings").clear();
  await tx.objectStore("meta").clear();
  await tx.done;
}
