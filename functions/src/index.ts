import * as crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import webpush from "web-push";

initializeApp();
setGlobalOptions({ region: "asia-southeast1" });

const DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || "(default)";
const db = getFirestore(DATABASE_ID);

const REGION = "asia-southeast1";
const KEY_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_BATCH_READINGS = 30;
const RETENTION_SECONDS = 14 * 86400 + 3600; // 14 days + 1 hour

interface CachedDeviceKey {
  ownerUid: string;
  keyHash: string;
  expiresAtMs: number;
}

const deviceKeyCache = new Map<string, CachedDeviceKey>();

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  const aBuf = Buffer.from(aHex, "hex");
  const bBuf = Buffer.from(bHex, "hex");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function isValidDeviceId(deviceId: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(deviceId);
}

function formatUtcHourDocId(hourStartSec: number): string {
  const d = new Date(hourStartSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${yyyy}${mm}${dd}${hh}`;
}

function parseEpochSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const sec = raw >= 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
    return sec > 0 ? sec : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) {
      const sec = asNum >= 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
      return sec > 0 ? sec : null;
    }
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  return null;
}

function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

async function resolveDeviceKey(deviceId: string): Promise<CachedDeviceKey | null> {
  const now = Date.now();
  const cached = deviceKeyCache.get(deviceId);
  if (cached && cached.expiresAtMs > now) {
    return cached;
  }

  const snap = await db.collection("deviceKeys").doc(deviceId).get();
  if (!snap.exists) {
    deviceKeyCache.delete(deviceId);
    return null;
  }

  const data = snap.data() as { ownerUid?: string; keyHash?: string } | undefined;
  if (!data?.ownerUid || !data?.keyHash) {
    return null;
  }

  const entry: CachedDeviceKey = {
    ownerUid: data.ownerUid,
    keyHash: data.keyHash,
    expiresAtMs: now + KEY_CACHE_TTL_MS,
  };
  deviceKeyCache.set(deviceId, entry);
  return entry;
}

async function dispatchEmergencyWebPush(
  ownerUid: string,
  deviceId: string,
  highestReading: { temp: number; mq135: number; tvocs: number; status: number },
): Promise<void> {
  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
  const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
  const vapidSubject = process.env.VAPID_SUBJECT || "mailto:alerts@batterysafe.app";
  if (!vapidPublicKey || !vapidPrivateKey) return;

  const [deviceSnap, subsSnap] = await Promise.all([
    db.doc(`users/${ownerUid}/devices/${deviceId}`).get(),
    db.collection(`users/${ownerUid}/pushSubscriptions`).get(),
  ]);

  if (subsSnap.empty) return;
  const deviceName = (deviceSnap.data()?.name as string | undefined) || deviceId;
  const isFire = highestReading.status === 3;

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  await Promise.all(
    subsSnap.docs.map(async (subDoc) => {
      const sub = subDoc.data() as {
        endpoint?: string;
        p256dh?: string;
        auth?: string;
        lang?: "vi" | "en";
      };
      if (!sub.endpoint || !sub.p256dh || !sub.auth) return;

      const lang = sub.lang === "en" ? "en" : "vi";
      const metricsStr = `Pin: ${highestReading.temp.toFixed(1)}°C, MQ135: ${Math.round(highestReading.mq135)}, TVOC: ${Math.round(highestReading.tvocs)} ppb`;
      const payload =
        lang === "en"
          ? {
              title: isFire ? `FIRE ALERT: ${deviceName}` : `Battery Warning: ${deviceName}`,
              body: isFire
                ? `Emergency! Thermal/gas danger detected (${metricsStr}). Disconnect immediately!`
                : `Abnormal reading detected (${metricsStr}).`,
              status: highestReading.status,
              device_id: deviceId,
              tag: `batterysafe-alert-${deviceId}`,
              requireInteraction: isFire,
              url: "/",
            }
          : {
              title: isFire ? `CẢNH BÁO CHÁY NỔ: ${deviceName}` : `Cảnh báo pin: ${deviceName}`,
              body: isFire
                ? `Khẩn cấp! Phát hiện nguy cơ cháy nổ (${metricsStr}). Ngắt sạc ngay!`
                : `Chỉ số vượt ngưỡng an toàn (${metricsStr}).`,
              status: highestReading.status,
              device_id: deviceId,
              tag: `batterysafe-alert-${deviceId}`,
              requireInteraction: isFire,
              url: "/",
            };

      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload),
          { urgency: isFire ? "high" : "normal", TTL: 300 },
        );
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await subDoc.ref.delete();
        }
      }
    }),
  );
}

/**
 * 1. ingest (2nd gen HTTPS):
 * ESP32 POSTs with X-API-Key & X-Device-Id headers and 1..30 readings.
 * Uses 10-minute in-memory device key cache and ONE set(..., { merge: true })
 * per hour bucket (no read before write).
 */
export const ingest = onRequest({ region: REGION, maxInstances: 20 }, async (req, res) => {
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, X-API-Key, X-Device-Id");
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const apiKey = req.header("X-API-Key")?.trim();
  const deviceId = req.header("X-Device-Id")?.trim();
  if (!apiKey || !deviceId || !isValidDeviceId(deviceId)) {
    res.status(401).json({ error: "Missing or invalid X-API-Key / X-Device-Id headers" });
    return;
  }

  const keyEntry = await resolveDeviceKey(deviceId);
  if (!keyEntry) {
    res.status(403).json({ error: "Unknown device" });
    return;
  }

  const presentedHash = sha256Hex(apiKey);
  if (!constantTimeHexEqual(presentedHash, keyEntry.keyHash)) {
    res.status(403).json({ error: "Invalid API key" });
    return;
  }

  const body = req.body as unknown;
  const rawReadings = Array.isArray(body)
    ? body
    : body && typeof body === "object" && "readings" in body
      ? (body as { readings: unknown }).readings
      : null;

  if (
    !Array.isArray(rawReadings) ||
    rawReadings.length === 0 ||
    rawReadings.length > MAX_BATCH_READINGS
  ) {
    res.status(400).json({
      error: `Expected 1 to ${MAX_BATCH_READINGS} readings in array or { readings: [...] }`,
    });
    return;
  }

  type ReadingTuple =
    | [number, number, number, number, number]
    | [number, number, number, number, number, number | null, number | null, number | null];

  const serverNowSec = Math.floor(Date.now() / 1000);
  const bucketMap = new Map<
    string,
    {
      hourStartSec: number;
      readings: Record<string, ReadingTuple>;
    }
  >();

  let highestEmergency: { temp: number; mq135: number; tvocs: number; status: number } | null = null;

  for (let i = 0; i < rawReadings.length; i++) {
    const item = rawReadings[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") {
      res.status(400).json({ error: `Reading at index ${i} must be an object` });
      return;
    }

    const rTemp = item.r_temp;
    const temp = item.temp;
    const mq135 = item.mq135;
    const tvocs = item.tvocs;
    const status = item.status;

    if (
      !isFiniteInRange(rTemp, -40, 120) ||
      !isFiniteInRange(temp, -40, 300) ||
      !isFiniteInRange(mq135, 0, 100000) ||
      !isFiniteInRange(tvocs, 0, 100000) ||
      (status !== 1 && status !== 2 && status !== 3)
    ) {
      res.status(400).json({ error: `Invalid sensor values or status at index ${i}` });
      return;
    }

    const rawVoltage = item.voltage;
    const rawCurrent = item.current;
    const rawHealth = item.health ?? item.soh;

    if (
      (rawVoltage !== undefined && rawVoltage !== null && !isFiniteInRange(rawVoltage, 0, 120)) ||
      (rawCurrent !== undefined && rawCurrent !== null && !isFiniteInRange(rawCurrent, -200, 200)) ||
      (rawHealth !== undefined && rawHealth !== null && !isFiniteInRange(rawHealth, 0, 100))
    ) {
      res.status(400).json({ error: `Invalid electrical telemetry values at index ${i}` });
      return;
    }

    let epochSec: number;
    if (item.t === undefined || item.t === null || item.t === "") {
      // Missing timestamp: use server time; earlier readings offset by 10s each
      epochSec = serverNowSec - (rawReadings.length - 1 - i) * 10;
    } else {
      const parsed = parseEpochSeconds(item.t);
      if (!parsed) {
        res.status(400).json({ error: `Invalid timestamp t at index ${i}` });
        return;
      }
      epochSec = parsed;
    }

    const hourStartSec = Math.floor(epochSec / 3600) * 3600;
    const hourDocId = formatUtcHourDocId(hourStartSec);

    let bucket = bucketMap.get(hourDocId);
    if (!bucket) {
      bucket = { hourStartSec, readings: {} };
      bucketMap.set(hourDocId, bucket);
    }

    const hasElectrical =
      typeof rawVoltage === "number" ||
      typeof rawCurrent === "number" ||
      typeof rawHealth === "number";

    bucket.readings[String(epochSec)] = hasElectrical
      ? [
          rTemp,
          temp,
          mq135,
          tvocs,
          status,
          typeof rawVoltage === "number" ? rawVoltage : null,
          typeof rawCurrent === "number" ? rawCurrent : null,
          typeof rawHealth === "number" ? rawHealth : null,
        ]
      : [rTemp, temp, mq135, tvocs, status];

    if (status === 2 || status === 3) {
      if (!highestEmergency || status > highestEmergency.status) {
        highestEmergency = { temp, mq135, tvocs, status };
      }
    }
  }

  // Write ONE set(..., { merge: true }) per hour bucket involved, with NO read first
  const hoursCol = db.collection(`users/${keyEntry.ownerUid}/devices/${deviceId}/hours`);
  await Promise.all(
    Array.from(bucketMap.entries()).map(([hourDocId, bucket]) =>
      hoursCol.doc(hourDocId).set(
        {
          start: bucket.hourStartSec,
          expireAt: Timestamp.fromMillis((bucket.hourStartSec + RETENTION_SECONDS) * 1000),
          readings: bucket.readings,
        },
        { merge: true },
      ),
    ),
  );

  if (highestEmergency) {
    await dispatchEmergencyWebPush(keyEntry.ownerUid, deviceId, highestEmergency).catch(() => {});
  }

  res.status(200).json({
    ok: true,
    stored: rawReadings.length,
    buckets: bucketMap.size,
  });
});

/**
 * 2. claimDevice (2nd gen callable):
 * Claims a device for the signed-in user, generates a 32-byte key,
 * stores only its SHA-256 hash in deviceKeys/{deviceId}, and returns the raw key once.
 */
export const claimDevice = onCall({ region: REGION }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  const data = (request.data || {}) as { deviceId?: unknown; name?: unknown };
  const deviceId = typeof data.deviceId === "string" ? data.deviceId.trim() : "";
  const name = typeof data.name === "string" ? data.name.trim() : "";

  if (!isValidDeviceId(deviceId)) {
    throw new HttpsError("invalid-argument", "Invalid deviceId format.");
  }
  const cleanName = (name || deviceId).slice(0, 64);

  const rawKey = crypto.randomBytes(32).toString("hex");
  const keyHash = sha256Hex(rawKey);

  const keyRef = db.collection("deviceKeys").doc(deviceId);
  const deviceRef = db.doc(`users/${uid}/devices/${deviceId}`);

  await db.runTransaction(async (tx) => {
    const existingKey = await tx.get(keyRef);
    if (existingKey.exists) {
      const existingOwner = existingKey.data()?.ownerUid as string | undefined;
      if (existingOwner && existingOwner !== uid) {
        throw new HttpsError("already-exists", "Device is already claimed by another user.");
      }
    }

    tx.set(keyRef, {
      ownerUid: uid,
      keyHash,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.set(
      deviceRef,
      {
        name: cleanName,
        createdAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });

  deviceKeyCache.set(deviceId, {
    ownerUid: uid,
    keyHash,
    expiresAtMs: Date.now() + KEY_CACHE_TTL_MS,
  });

  return {
    deviceId,
    name: cleanName,
    deviceKey: rawKey,
  };
});

/**
 * 3. removeDevice (2nd gen callable):
 * Deletes the device, its key, and its hour subcollection documents (owner only).
 */
export const removeDevice = onCall({ region: REGION }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  const data = (request.data || {}) as { deviceId?: unknown };
  const deviceId = typeof data.deviceId === "string" ? data.deviceId.trim() : "";
  if (!isValidDeviceId(deviceId)) {
    throw new HttpsError("invalid-argument", "Invalid deviceId.");
  }

  const keyRef = db.collection("deviceKeys").doc(deviceId);
  const deviceRef = db.doc(`users/${uid}/devices/${deviceId}`);

  const keySnap = await keyRef.get();
  if (keySnap.exists) {
    const ownerUid = keySnap.data()?.ownerUid as string | undefined;
    if (ownerUid && ownerUid !== uid) {
      throw new HttpsError("permission-denied", "You do not own this device.");
    }
    await keyRef.delete();
  }

  await db.recursiveDelete(deviceRef);
  deviceKeyCache.delete(deviceId);

  return { ok: true, deviceId };
});

/**
 * Optional callables for Web Push subscription storage while keeping
 * users/{uid}/** strictly read-only for clients in firestore.rules.
 */
export const savePushSubscription = onCall({ region: REGION }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  const data = (request.data || {}) as {
    endpoint?: unknown;
    p256dh?: unknown;
    auth?: unknown;
    lang?: unknown;
  };
  const endpoint = typeof data.endpoint === "string" ? data.endpoint.trim() : "";
  const p256dh = typeof data.p256dh === "string" ? data.p256dh.trim() : "";
  const auth = typeof data.auth === "string" ? data.auth.trim() : "";
  const lang = data.lang === "en" ? "en" : "vi";

  if (!endpoint.startsWith("https://") || !p256dh || !auth) {
    throw new HttpsError("invalid-argument", "Invalid Web Push subscription.");
  }

  const subId = sha256Hex(endpoint);
  await db.doc(`users/${uid}/pushSubscriptions/${subId}`).set({
    endpoint,
    p256dh,
    auth,
    lang,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { ok: true };
});

export const deletePushSubscription = onCall({ region: REGION }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  const data = (request.data || {}) as { endpoint?: unknown };
  const endpoint = typeof data.endpoint === "string" ? data.endpoint.trim() : "";
  if (!endpoint) return { ok: true };

  const subId = sha256Hex(endpoint);
  await db.doc(`users/${uid}/pushSubscriptions/${subId}`).delete();
  return { ok: true };
});
