import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const MAX_BATCH = 30;
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-API-Key, X-Device-Id, Authorization, apikey",
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isValidDeviceId(id: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(id);
}

function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

function parseEpochSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const sec = raw >= 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
    return sec > 0 ? sec : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      const sec = n >= 1e12 ? Math.floor(n / 1000) : Math.floor(n);
      return sec > 0 ? sec : null;
    }
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed" });
  }

  const apiKey = req.headers.get("X-API-Key")?.trim() ?? "";
  const deviceId = req.headers.get("X-Device-Id")?.trim() ?? "";
  if (!apiKey || !deviceId || !isValidDeviceId(deviceId)) {
    return json(401, { error: "Missing or invalid X-API-Key / X-Device-Id headers" });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  // Pairing can rotate the device key. Read the current hash on every upload.
  const { data, error: keyError } = await supabase
    .from("device_keys")
    .select("key_hash")
    .eq("device_id", deviceId)
    .maybeSingle();

  if (keyError || !data?.key_hash) {
    return json(403, { error: "Unknown device" });
  }

  const presentedHash = await sha256Hex(apiKey);
  if (!timingSafeEqualHex(presentedHash, data.key_hash)) {
    return json(403, { error: "Invalid API key" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }

  if (new URL(req.url).searchParams.get("action") === "charging") {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return json(400, { error: "Expected a charging report." });
    }
    const report = body as Record<string, unknown>;
    if (typeof report.session !== "string" || !/^[a-f0-9]{32}$/.test(report.session) ||
        typeof report.ready !== "boolean" ||
        (report.on !== undefined && typeof report.on !== "boolean")) {
      return json(400, { error: "Invalid charging report." });
    }

    let sensorUpdate: { latest_sensor_snapshot?: Record<string, number> } = {};
    if (report.sensors !== undefined) {
      const raw = report.sensors;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return json(400, { error: "Invalid sensor snapshot." });
      }
      const sensors = raw as Record<string, unknown>;
      const snapshot: Record<string, number> = {};
      const ranges = { r_temp: [-40, 120], temp: [-40, 300], mq135: [0, 4095], tvocs: [0, 65535] };
      for (const [field, [min, max]] of Object.entries(ranges)) {
        const value = sensors[field];
        if (value === undefined || value === null) continue;
        if (typeof value !== "number" || !isFiniteInRange(value, min, max) ||
            ((field === "mq135" || field === "tvocs") && !Number.isInteger(value))) {
          return json(400, { error: `Invalid snapshot field ${field}.` });
        }
        snapshot[field] = value;
      }
      const timestamp = sensors.t;
      if (timestamp !== undefined && timestamp !== null) {
        const latestAllowed = Math.floor(Date.now() / 1000) + 30;
        if (typeof timestamp !== "number" || !Number.isInteger(timestamp) ||
            !isFiniteInRange(timestamp, 1, latestAllowed)) {
          return json(400, { error: "Invalid sensor sample timestamp." });
        }
        snapshot.t = timestamp;
      }
      sensorUpdate = { latest_sensor_snapshot: snapshot };
    }

    const hasRelayState = typeof report.on === "boolean";
    let update = supabase.from("devices")
      .update({
        charge_session: report.session,
        charge_ready: report.ready,
        charge_reported_at: new Date().toISOString(),
        ...(hasRelayState ? { charge_reported_on: report.on } : {}),
        ...sensorUpdate,
      })
      .eq("device_id", deviceId);
    if (!hasRelayState) {
      // An omitted state is valid only after this session has reported its initial state.
      update = update.eq("charge_session", report.session).not("charge_reported_on", "is", null);
    }
    const { data: command, error } = await update.select("charge_enabled_session").maybeSingle();

    if (error) return json(500, { error: "Could not update charging report." });
    if (!command) return json(409, { error: "Relay state baseline required." });
    const leaseMs = report.ready && command.charge_enabled_session === report.session ? 15_000 : 0;
    return json(200, { leaseMs, relayChangeOnly: true });
  }

  const rawReadings = Array.isArray(body)
    ? body
    : body && typeof body === "object" && "readings" in body
      ? (body as { readings: unknown }).readings
      : null;

  if (!Array.isArray(rawReadings) || rawReadings.length === 0 || rawReadings.length > MAX_BATCH) {
    return json(400, { error: `Expected 1 to ${MAX_BATCH} readings` });
  }

  const serverNowSec = Math.floor(Date.now() / 1000);
  const rows: Array<Record<string, unknown>> = [];

  for (let i = 0; i < rawReadings.length; i++) {
    const item = rawReadings[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") {
      return json(400, { error: `Reading at index ${i} must be an object` });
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
      return json(400, { error: `Invalid sensor values or status at index ${i}` });
    }

    const rawVoltage = item.voltage;
    const rawCurrent = item.current;
    const rawHealth = item.health ?? item.soh;

    if (
      (rawVoltage !== undefined && rawVoltage !== null && !isFiniteInRange(rawVoltage, 0, 120)) ||
      (rawCurrent !== undefined && rawCurrent !== null && !isFiniteInRange(rawCurrent, -200, 200)) ||
      (rawHealth !== undefined && rawHealth !== null && !isFiniteInRange(rawHealth, 0, 100))
    ) {
      return json(400, { error: `Invalid electrical telemetry at index ${i}` });
    }

    let epochSec: number;
    if (item.t === undefined || item.t === null || item.t === "") {
      epochSec = serverNowSec - (rawReadings.length - 1 - i) * 10;
    } else {
      const parsed = parseEpochSeconds(item.t);
      if (!parsed) {
        return json(400, { error: `Invalid timestamp t at index ${i}` });
      }
      epochSec = parsed;
    }

    rows.push({
      device_id: deviceId,
      ts: new Date(epochSec * 1000).toISOString(),
      r_temp: rTemp,
      temp,
      mq135,
      tvocs,
      status,
      voltage: typeof rawVoltage === "number" ? rawVoltage : null,
      current: typeof rawCurrent === "number" ? rawCurrent : null,
      health: typeof rawHealth === "number" ? rawHealth : null,
    });
  }

  const { error: upsertError } = await supabase
    .from("readings")
    .upsert(rows, { onConflict: "device_id,ts", ignoreDuplicates: true });

  if (upsertError) {
    return json(500, { error: upsertError.message });
  }

  return json(200, { ok: true, stored: rows.length });
});
