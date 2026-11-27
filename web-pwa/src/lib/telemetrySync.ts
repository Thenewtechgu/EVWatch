import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import {
  RETENTION_SECONDS,
  flattenHourDoc,
  getCachedReadings,
  getSyncMeta,
  pruneExpiredReadings,
  setSyncMeta,
  upsertReadingsBatch,
} from "./readingsCache";
import type { HourBucketDoc, Reading } from "../types";

export function formatUtcHourDocId(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${yyyy}${mm}${dd}${hh}`;
}

export function currentUtcHourStartSec(): number {
  const nowSec = Math.floor(Date.now() / 1000);
  return Math.floor(nowSec / 3600) * 3600;
}

export interface SyncControllerCallbacks {
  onReadingsUpdated: (allReadings: Reading[], latest: Reading | null) => void;
  onBackfillProgress: (percent: number | null) => void;
  onLiveStateChanged: (isLive: boolean) => void;
}

/**
 * Coordinates IndexedDB-first loading, 24h-first + 14-day backfill on initial load,
 * incremental catch-up on later opens, single-hour-doc onSnapshot live updates,
 * UTC hour rollover switching, and visibilitychange pause/resume.
 */
export function startDeviceTelemetrySync(
  uid: string,
  deviceId: string,
  callbacks: SyncControllerCallbacks,
): () => void {
  let disposed = false;
  let currentUnsub: Unsubscribe | null = null;
  let currentHourId: string | null = null;
  let hourCheckTimer: ReturnType<typeof setInterval> | null = null;

  const hoursCollection = collection(db, `users/${uid}/devices/${deviceId}/hours`);

  async function emitFromCache() {
    if (disposed) return;
    const cached = await getCachedReadings(deviceId);
    const latest = cached.length > 0 ? cached[cached.length - 1] : null;
    callbacks.onReadingsUpdated(cached, latest);
  }

  async function fetchHoursWindow(minStartSec: number, maxStartExclusiveSec?: number) {
    const constraints = [
      where("start", ">=", minStartSec),
      ...(maxStartExclusiveSec !== undefined ? [where("start", "<", maxStartExclusiveSec)] : []),
      orderBy("start", "asc"),
    ];
    const snap = await getDocs(query(hoursCollection, ...constraints));
    const flattened: Reading[] = [];
    let newestStart = 0;

    for (const d of snap.docs) {
      const data = d.data() as HourBucketDoc;
      if (typeof data.start === "number" && data.start > newestStart) {
        newestStart = data.start;
      }
      flattened.push(...flattenHourDoc(data));
    }

    if (flattened.length > 0) {
      await upsertReadingsBatch(deviceId, flattened);
    }
    return { docCount: snap.size, newestStart };
  }

  function detachLiveListener() {
    if (currentUnsub) {
      currentUnsub();
      currentUnsub = null;
    }
    currentHourId = null;
    callbacks.onLiveStateChanged(false);
  }

  function attachCurrentHourListener() {
    if (disposed || document.visibilityState === "hidden") return;
    const hourStart = currentUtcHourStartSec();
    const hourDocId = formatUtcHourDocId(hourStart);
    if (currentHourId === hourDocId && currentUnsub) return;

    detachLiveListener();
    currentHourId = hourDocId;

    const hourDocRef = doc(db, `users/${uid}/devices/${deviceId}/hours/${hourDocId}`);
    currentUnsub = onSnapshot(
      hourDocRef,
      async (snapshot) => {
        if (disposed) return;
        callbacks.onLiveStateChanged(true);
        if (!snapshot.exists()) return;

        const data = snapshot.data() as HourBucketDoc;
        const rows = flattenHourDoc(data);
        if (rows.length > 0) {
          await upsertReadingsBatch(deviceId, rows);
          const prevMeta = await getSyncMeta(deviceId);
          await setSyncMeta({
            deviceId,
            newestHourStart: Math.max(prevMeta?.newestHourStart ?? 0, hourStart),
            hasFullHistory: prevMeta?.hasFullHistory ?? true,
          });
          await emitFromCache();
        }
      },
      () => {
        callbacks.onLiveStateChanged(false);
      },
    );
  }

  async function syncIncremental() {
    const meta = await getSyncMeta(deviceId);
    const nowHour = currentUtcHourStartSec();
    const startFrom = meta?.newestHourStart
      ? Math.min(meta.newestHourStart, nowHour - 3600)
      : nowHour - 24 * 3600;

    const { newestStart } = await fetchHoursWindow(startFrom);
    await setSyncMeta({
      deviceId,
      newestHourStart: Math.max(meta?.newestHourStart ?? 0, newestStart, nowHour),
      hasFullHistory: meta?.hasFullHistory ?? false,
    });
    await emitFromCache();
  }

  async function runInitialSync() {
    await pruneExpiredReadings();
    const cached = await getCachedReadings(deviceId);
    const meta = await getSyncMeta(deviceId);

    const nowHour = currentUtcHourStartSec();
    const fourteenDaysAgoHour = nowHour - RETENTION_SECONDS;
    const last24hHour = nowHour - 24 * 3600;

    if (cached.length > 0 && meta?.hasFullHistory) {
      // Later opens: show cache instantly, then fetch only hour docs >= newestCachedHourStart
      await emitFromCache();
      await syncIncremental();
      attachCurrentHourListener();
      return;
    }

    // First load (or incomplete history): fetch last 24h first so dashboard renders quickly
    if (cached.length > 0) {
      await emitFromCache();
    }
    const { newestStart } = await fetchHoursWindow(last24hHour);
    await emitFromCache();

    // Backfill older hours (14 days -> 24h ago) in 3-day chunks with progress bar
    const chunkSeconds = 3 * 86400;
    const totalSpan = Math.max(1, last24hHour - fourteenDaysAgoHour);
    let cursorStart = fourteenDaysAgoHour;

    callbacks.onBackfillProgress(5);
    while (!disposed && cursorStart < last24hHour) {
      const chunkEnd = Math.min(last24hHour, cursorStart + chunkSeconds);
      await fetchHoursWindow(cursorStart, chunkEnd);
      await emitFromCache();
      cursorStart = chunkEnd;
      const pct = Math.min(100, Math.round(((cursorStart - fourteenDaysAgoHour) / totalSpan) * 100));
      callbacks.onBackfillProgress(pct);
    }

    if (!disposed) {
      await setSyncMeta({
        deviceId,
        newestHourStart: Math.max(newestStart, nowHour),
        hasFullHistory: true,
      });
      callbacks.onBackfillProgress(null);
      attachCurrentHourListener();
    }
  }

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState === "hidden") {
      detachLiveListener();
    } else {
      syncIncremental()
        .then(() => attachCurrentHourListener())
        .catch(() => attachCurrentHourListener());
    }
  };

  document.addEventListener("visibilitychange", handleVisibilityChange);
  hourCheckTimer = setInterval(() => {
    if (document.visibilityState === "visible") {
      const expectedId = formatUtcHourDocId(currentUtcHourStartSec());
      if (expectedId !== currentHourId) {
        attachCurrentHourListener();
      }
    }
  }, 15_000);

  runInitialSync().catch(() => {
    callbacks.onBackfillProgress(null);
    attachCurrentHourListener();
  });

  return () => {
    disposed = true;
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    if (hourCheckTimer) clearInterval(hourCheckTimer);
    detachLiveListener();
  };
}
