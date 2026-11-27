import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const FIREBASE_PROJECT_ID = Deno.env.get("FIREBASE_PROJECT_ID") || "edustem-eaa63";

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, X-Firebase-Token",
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function verifyFirebaseUid(req: Request): Promise<string | null> {
  const token = req.headers.get("X-Firebase-Token")?.trim();
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    const uid = typeof payload.sub === "string" ? payload.sub.trim() : "";
    return uid.length > 0 ? uid : null;
  } catch {
    return null;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex32Bytes(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function isValidDeviceId(id: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(id);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const uid = await verifyFirebaseUid(req);
  if (!uid) {
    return json(401, { error: "Invalid or missing Firebase ID token." });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "";

  if (action === "charging" && (req.method === "GET" || req.method === "POST")) {
    const payload = req.method === "POST" ? await req.json().catch(() => null) : null;
    const deviceId = req.method === "GET"
      ? url.searchParams.get("deviceId")
      : payload?.deviceId;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }

    const fields = "charge_session, charge_reported_on, charge_ready, charge_reported_at, charge_enabled_session, latest_sensor_snapshot";
    let result;
    if (req.method === "POST") {
      if (typeof payload?.enabled !== "boolean") {
        return json(400, { error: "Expected a charging setting." });
      }
      let commandSession: string | null = null;
      if (payload.enabled) {
        if (typeof payload.session !== "string" || !/^[a-f0-9]{32}$/.test(payload.session)) {
          return json(400, { error: "Current ESP32 session is required." });
        }
        commandSession = payload.session;
      }
      let update = supabase.from("devices")
        .update({ charge_enabled_session: commandSession })
        .eq("device_id", deviceId)
        .eq("user_id", uid);
      if (commandSession !== null) {
        update = update.eq("charge_session", commandSession).eq("charge_ready", true)
          .gt("charge_reported_at", new Date(Date.now() - 15_000).toISOString());
      }
      result = await update.select(fields).maybeSingle();
    } else {
      result = await supabase.from("devices").select(fields)
        .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    }

    if (result.error) return json(500, { error: "Could not access charging control." });
    const row = result.data;
    if (!row) {
      return json(409, { error: "Device unavailable or not ready for charging." });
    }
    const now = Date.now();
    const fresh = row.charge_reported_at !== null &&
      now - Date.parse(row.charge_reported_at) < 15_000;
    return json(200, {
      session: fresh ? row.charge_session : null,
      reportedOn: fresh ? row.charge_reported_on : null,
      ready: fresh && row.charge_ready === true,
      requestedOn: row.charge_session !== null && row.charge_session === row.charge_enabled_session,
      sensorSnapshot: row.latest_sensor_snapshot ?? null,
      sampleEpochSec: row.latest_sensor_snapshot?.t ?? null,
    });
  }

  if (req.method === "GET" && action === "devices") {
    const { data, error } = await supabase
      .from("devices")
      .select("id, user_id, device_id, name, created_at")
      .eq("user_id", uid)
      .order("created_at", { ascending: true });

    if (error) return json(500, { error: error.message });
    return json(200, { devices: data ?? [] });
  }

  if (req.method === "GET" && action === "readings") {
    const deviceId = (url.searchParams.get("deviceId") ?? "").trim();
    if (!isValidDeviceId(deviceId)) return json(400, { error: "Invalid deviceId" });

    const { data: owned } = await supabase
      .from("devices")
      .select("device_id")
      .eq("device_id", deviceId)
      .eq("user_id", uid)
      .maybeSingle();

    if (!owned) return json(403, { error: "Device not found for user" });

    const sinceEpochSec = Number(url.searchParams.get("sinceEpochSec") ?? "0");
    const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") ?? "1000")));
    const minIso = Number.isFinite(sinceEpochSec) && sinceEpochSec > 0
      ? new Date(sinceEpochSec * 1000).toISOString()
      : new Date(Date.now() - 14 * 86400 * 1000).toISOString();

    const { data, error } = await supabase
      .from("readings")
      .select("ts, r_temp, temp, mq135, tvocs, status, voltage, current, health")
      .eq("device_id", deviceId)
      .gt("ts", minIso)
      .order("ts", { ascending: true })
      .limit(limit);

    if (error) return json(500, { error: error.message });
    return json(200, { readings: data ?? [] });
  }

  if (req.method === "GET" && action === "chart") {
    const deviceId = (url.searchParams.get("deviceId") ?? "").trim();
    const range = (url.searchParams.get("range") ?? "hour").trim();
    if (!isValidDeviceId(deviceId)) return json(400, { error: "Invalid deviceId" });

    const { data: owned } = await supabase
      .from("devices")
      .select("device_id")
      .eq("device_id", deviceId)
      .eq("user_id", uid)
      .maybeSingle();

    if (!owned) return json(403, { error: "Device not found for user" });

    const { data, error } = await supabase.rpc("get_chart_readings", {
      p_device_id: deviceId,
      p_range: range,
    });

    if (error) return json(500, { error: error.message });
    return json(200, { points: data ?? [] });
  }

  if (req.method === "POST" && action === "claim") {
    const body = await req.json().catch(() => ({})) as { deviceId?: unknown; name?: unknown };
    const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";

    if (!isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId format." });
    }
    const cleanName = (name || deviceId).slice(0, 64);

    const { data: existing, error: lookupError } = await supabase
      .from("devices")
      .select("user_id")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (lookupError) return json(500, { error: "Could not look up device." });
    if (existing && existing.user_id !== uid) {
      return json(409, { error: "Device is already claimed by another user." });
    }

    const rawKey = randomHex32Bytes();
    const keyHash = await sha256Hex(rawKey);
    const deviceWrite = existing
      ? await supabase.from("devices").update({
        name: cleanName,
        charge_session: null,
        charge_reported_on: null,
        charge_ready: null,
        charge_reported_at: null,
        charge_enabled_session: null,
      }).eq("device_id", deviceId).eq("user_id", uid).select("device_id").maybeSingle()
      : await supabase.from("devices")
        .insert({ user_id: uid, device_id: deviceId, name: cleanName }).select("device_id").single();
    if (deviceWrite.error?.code === "23505" || (!deviceWrite.error && !deviceWrite.data)) {
      return json(409, { error: "Device ownership changed. Try pairing again." });
    }
    if (deviceWrite.error) return json(500, { error: "Could not save device." });

    const { error: keyErr } = await supabase
      .from("device_keys")
      .upsert(
        { device_id: deviceId, user_id: uid, key_hash: keyHash },
        { onConflict: "device_id" },
      );
    if (keyErr) return json(500, { error: keyErr.message });

    return json(200, { deviceId, name: cleanName, deviceKey: rawKey });
  }

  if (req.method === "POST" && action === "rename") {
    const body = await req.json().catch(() => null);
    const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!isValidDeviceId(deviceId) || name.length === 0 || name.length > 64) {
      return json(400, { error: "A device ID and a name of 1 to 64 characters are required." });
    }

    const { data, error } = await supabase.from("devices").update({ name })
      .eq("device_id", deviceId).eq("user_id", uid).select("name").maybeSingle();
    if (error) return json(500, { error: "Could not rename device." });
    if (!data) return json(404, { error: "Device not found." });
    return json(200, { name: data.name });
  }

  if (req.method === "POST" && action === "remove") {
    const body = await req.json().catch(() => ({})) as { deviceId?: unknown };
    const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
    if (!isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }

    const { data: existing } = await supabase
      .from("devices")
      .select("user_id")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (existing && existing.user_id !== uid) {
      return json(403, { error: "You do not own this device." });
    }

    const { error: delErr } = await supabase
      .from("devices")
      .delete()
      .eq("device_id", deviceId)
      .eq("user_id", uid);

    if (delErr) return json(500, { error: delErr.message });
    return json(200, { ok: true, deviceId });
  }

  return json(404, { error: "Unknown action" });
});
