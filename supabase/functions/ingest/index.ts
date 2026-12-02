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

  const url = new URL(req.url);
  if (url.searchParams.get("action") === "clock") {
    const id = url.searchParams.get("deviceId") ?? "";
    const nonce = url.searchParams.get("nonce") ?? "";
    if (!isValidDeviceId(id) || !/^[0-9a-f]{32}$/.test(nonce)) {
      return json(400, { error: "Invalid clock challenge." });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase.from("device_keys").select("key_hash")
      .eq("device_id", id).maybeSingle();
    if (error) return json(503, { error: "Clock unavailable." });
    const encoder = new TextEncoder();
    // Return a same-shaped proof for unknown devices to avoid exposing whether an ID is paired.
    const material = data?.key_hash ?? "0".repeat(64);
    const key = await crypto.subtle.importKey("raw", encoder.encode(material),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const seconds = Math.floor(Date.now() / 1000).toString();
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${nonce}:${seconds}`));
    const proof = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
    return new Response(null, { status: 200, headers: {
      "X-EVWatch-Time": seconds, "X-EVWatch-Proof": proof, "Cache-Control": "no-store",
    } });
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

  const action = url.searchParams.get("action");
  if (action === "logs") {
    const text = (body as { text?: unknown } | null)?.text;
    if (typeof text !== "string" || new TextEncoder().encode(text).length > 4096 || !text.length) {
      return json(400, { error: "Invalid log batch." });
    }
    // Firmware emits only fixed-format operational messages; never retain known secret formats.
    const clean = text
      .replace(/(?:bearer +|(?:authorization|password|token|x-api-key|device_key) *[:=] *)\S+/gi, "[redacted]")
      .replace(/\b[0-9a-f]{64}\b/gi, "[redacted]")
      .replace(/\b(?:sb_secret_|github_pat_|eyJ)[A-Za-z0-9_.-]+/g, "[redacted]");
    const { data, error } = await supabase.rpc("evwatch_append_logs", { p_device: deviceId, p_text: clean });
    if (error) return json(500, { error: "Could not store logs." });
    return data ? json(200, { ok: true }) : json(429, { error: "Log batch rate limited." });
  }

  if (action === "firmware") {
    const report = body as Record<string, unknown> | null;
    const states = ["idle", "downloading", "failed", "staged", "installed", "rolled_back", "rejected", "pending_validation"];
    if (!report || !Number.isInteger(report.installed) || !isFiniteInRange(report.installed, 1, 2147483647) ||
        !Number.isInteger(report.target) || !isFiniteInRange(report.target, 0, 2147483647) ||
        typeof report.result !== "string" || !states.includes(report.result) ||
        typeof report.rollback !== "boolean" || typeof report.acceptUpdates !== "boolean" ||
        typeof report.relayOpen !== "boolean" || typeof report.commandedOn !== "boolean") {
      return json(400, { error: "Invalid firmware report." });
    }
    const { error: statusError } = await supabase.from("evwatch_firmware_status").upsert({
      device_id: deviceId, installed: report.installed, target: report.target, result: report.result,
      rollback_enabled: report.rollback, reported_at: new Date().toISOString(),
    });
    if (statusError) return json(500, { error: "Could not save firmware status." });
    if (!report.acceptUpdates || !report.relayOpen || report.commandedOn) return json(200, { update: null });
    const { data: release, error } = await supabase.from("evwatch_firmware_releases")
      .select("version,board,image_size,sha256,signature,object_path")
      .eq("device_id", deviceId).gt("version", Math.max(report.installed, report.target))
      .order("version", { ascending: false }).limit(1).maybeSingle();
    if (error) return json(500, { error: "Could not check releases." });
    if (!release) return json(200, { update: null });
    const signed = await supabase.storage.from("evwatch-firmware").createSignedUrl(release.object_path, 180);
    if (signed.error || !signed.data) return json(500, { error: "Could not sign download URL." });
    return json(200, { update: { version: release.version, board: release.board, size: release.image_size,
      sha256: release.sha256, signature: release.signature, url: signed.data.signedUrl } });
  }

  if (action === "charging") {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return json(400, { error: "Expected a charging report." });
    }
    const report = body as Record<string, unknown>;
    const hasFeedback = report.relayFeedback === true;
    const hasDiagnostics = typeof report.commandedOn === "boolean" && typeof report.relayFault === "boolean";
    // relayFeedback "commanded": no contact feedback wiring; the reported contact equals the command.
    const commandedContact = report.relayFeedback === "commanded" && hasDiagnostics;
    const validContact = typeof report.on === "boolean" || report.on === null;
    if (typeof report.session !== "string" || !/^[a-f0-9]{32}$/.test(report.session) ||
        typeof report.ready !== "boolean" ||
        (hasFeedback && (!validContact || !hasDiagnostics)) ||
        (commandedContact && report.on !== report.commandedOn) ||
        (report.on !== undefined && !validContact)) {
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

    const selfTestUpdate = typeof report.selfTest === "string" && /^[a-z_,]{1,96}$/.test(report.selfTest)
      ? { charge_self_test: report.selfTest } : {};
    if (report.control === "local") {
      // The board runs the relay from its own sensors; relay the owner's latest On/Off once.
      if (typeof report.desiredOn !== "boolean" || typeof report.cutoff !== "boolean" ||
          !Number.isInteger(report.appliedCommand) || (report.appliedCommand as number) < 0) {
        return json(400, { error: "Invalid charging report." });
      }
      const { data: current, error: readError } = await supabase.from("devices")
        .select("charge_command_id, charge_command_on").eq("device_id", deviceId).maybeSingle();
      if (readError) return json(500, { error: "Could not update charging report." });
      if (!current) return json(409, { error: "Device unavailable." });
      const applied = report.appliedCommand as number;
      const { data: updated, error } = await supabase.from("devices").update({
        charge_control: "local",
        charge_session: report.session,
        charge_ready: (hasFeedback || commandedContact) && report.ready === true && report.relayFault === false,
        charge_enabled_session: null,
        charge_reported_on: hasFeedback || commandedContact ? report.on : null,
        charge_commanded_on: hasDiagnostics ? report.commandedOn : null,
        charge_relay_fault: hasDiagnostics ? report.relayFault : null,
        // false: the shown state is the board's command (no contact feedback wiring).
        charge_contact_verified: hasFeedback ? typeof report.on === "boolean" : commandedContact ? false : null,
        charge_desired_on: report.desiredOn,
        charge_cutoff: report.cutoff,
        charge_applied_command: applied,
        ...selfTestUpdate,
        charge_reported_at: new Date().toISOString(),
        ...sensorUpdate,
      }).eq("device_id", deviceId).select("device_id").maybeSingle();
      if (error) return json(500, { error: "Could not update charging report." });
      if (!updated) return json(409, { error: "Device unavailable." });
      const commandId = Number(current.charge_command_id);
      const command = commandId > applied && typeof current.charge_command_on === "boolean"
        ? { id: commandId, on: current.charge_command_on } : null;
      return json(200, { session: report.session, leaseMs: 0, command });
    }

    // A transitioning energized coil can keep its lease while contact confirmation is pending.
    const ready = hasFeedback && report.ready === true && report.relayFault === false &&
      (report.on === false || report.commandedOn === true);
    const { data: command, error } = await supabase.from("devices")
      .update({
        charge_session: report.session,
        charge_control: "server",
        charge_ready: ready,
        charge_cutoff: report.cutoff === true,
        ...(!ready ? { charge_enabled_session: null, charge_lease_requested_by: null } : {}),
        ...selfTestUpdate,
        charge_reported_on: hasFeedback ? report.on : null,
        charge_commanded_on: hasDiagnostics ? report.commandedOn : null,
        charge_relay_fault: hasDiagnostics ? report.relayFault : null,
        charge_contact_verified: hasFeedback && typeof report.on === "boolean",
        charge_reported_at: new Date().toISOString(),
        ...sensorUpdate,
      })
      .eq("device_id", deviceId)
      .select("charge_enabled_session")
      .maybeSingle();

    if (error) return json(500, { error: "Could not update charging report." });
    if (!command) return json(409, { error: "Device unavailable." });
    const leaseMs = ready && command.charge_enabled_session === report.session ? 15_000 : 0;
    return json(200, { session: report.session, leaseMs });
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
