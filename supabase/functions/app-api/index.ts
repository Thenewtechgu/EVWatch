import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "npm:jose@5";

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

async function verifyFirebaseIdentity(req: Request): Promise<(JWTPayload & { uid: string }) | null> {
  const token = req.headers.get("X-Firebase-Token")?.trim();
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    const uid = typeof payload.sub === "string" ? payload.sub.trim() : "";
    return uid.length > 0 ? { ...payload, uid } : null;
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

async function bleHmacKey(hash: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(hash),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function isInvitationId(value: string): boolean {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

/** Converts a typed phone number to E.164, which is how Firebase stores phone sign-ins. */
function normalizePhone(value: string): string | null {
  const country = (Deno.env.get("DEVICE_SHARE_DEFAULT_COUNTRY_CODE") || "84").replace(/\D/g, "");
  let digits = value.trim().replace(/[\s().\-]/g, "");
  if (!/^\+?[0-9]+$/.test(digits)) return null;
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = country + digits.slice(1);
  else if (!(country && digits.startsWith(country) && digits.length >= country.length + 8)) digits = country + digits;
  // Vietnamese numbers are sometimes written +84 0912..., which Firebase never stores.
  if (country && digits.startsWith(country + "0")) digits = country + digits.slice(country.length + 1);
  return /^[1-9][0-9]{6,14}$/.test(digits) ? "+" + digits : null;
}

function normalizeShareContact(value: string): { column: "email_hash" | "phone_hash"; contact: string } | null {
  const contact = value.trim();
  if (contact.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
    return { column: "email_hash", contact: contact.toLowerCase() };
  }
  const phone = normalizePhone(contact);
  return phone ? { column: "phone_hash", contact: phone } : null;
}

function maskedContact(email: string | null, phone: string | null): string {
  if (email) {
    const [name, domain] = email.split("@");
    return `${name.slice(0, 1)}***@${domain}`;
  }
  return phone ? `***${phone.slice(-3)}` : "EVWatch user";
}

async function hashShareContact(contact: string): Promise<string> {
  const secret = Deno.env.get("DEVICE_SHARE_LOOKUP_SECRET");
  if (!secret || secret.length < 32) throw new Error("Device sharing lookup secret is unavailable");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(contact));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const identity = await verifyFirebaseIdentity(req);
  if (!identity) {
    return json(401, { error: "Invalid or missing Firebase ID token." });
  }
  const { uid } = identity;

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "";

  if (action === "ble-telemetry" || action === "wifi-add-ticket") {
    if (req.method !== "POST") return json(405, { error: "Method not allowed." });
    const body = await req.json().catch(() => null);
    const telemetry = action === "ble-telemetry";
    let sample;
    if (telemetry) {
      if (typeof body?.payload !== "string" || body.payload.length > 384 ||
          (body.mac !== undefined && (typeof body.mac !== "string" || !/^[0-9a-f]{64}$/.test(body.mac)))) {
        return json(400, { error: "Invalid BLE envelope." });
      }
      try { sample = JSON.parse(body.payload); } catch {
        return json(400, { error: "Invalid BLE sample." });
      }
    }

    const deviceId = telemetry ? sample?.deviceId : body?.deviceId;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }
    const owner = await supabase.from("devices").select("device_id")
      .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    if (owner.error) return json(500, { error: "Could not verify ownership." });
    if (!owner.data) return json(404, { error: "Device unavailable." });
    if (!telemetry || body.mac !== undefined) {
      const deviceKey = await supabase.from("device_keys").select("key_hash")
        .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
      if (deviceKey.error) return json(500, { error: "Could not verify device key." });
      if (!deviceKey.data) return json(404, { error: "Device unavailable." });
      const hash = deviceKey.data.key_hash;
      const key = await bleHmacKey(hash);
      const encoder = new TextEncoder();

      if (!telemetry) {
        if (typeof body.ssid !== "string" || !body.ssid || encoder.encode(body.ssid).length > 32 ||
            body.ssid.includes("\0") || typeof body.challenge !== "string" || !/^[0-9a-f]{32}$/.test(body.challenge)) {
          return json(400, { error: "Invalid Wi-Fi setup request." });
        }
        const proof = await crypto.subtle.sign("HMAC", key,
          encoder.encode(`evwatch-wifi-add-v1:${body.challenge}:${body.ssid}`));
        const ticket = Array.from(new Uint8Array(proof)).map((b) => b.toString(16).padStart(2, "0")).join("");
        return json(200, { ticket });
      }

      const signature = Uint8Array.from(body.mac.match(/../g), (byte: string) => parseInt(byte, 16));
      if (!await crypto.subtle.verify("HMAC", key, signature, encoder.encode("evwatch-ble-telemetry-v1:" + body.payload))) {
        return json(403, { error: "Invalid device signature." });
      }
    }
    const now = Math.floor(Date.now() / 1000);
    const { seq, r_temp, temp, mq135, tvocs, status } = sample;
    // An unsigned sample from a board whose clock never synced is stamped when the server receives it.
    const useServerTime = sample.t === undefined ||
      (body.mac === undefined && Number.isInteger(sample.t) && sample.t >= 0 && sample.t < 1700000000);
    const t = useServerTime ? now : sample.t;
    if (!Number.isInteger(seq) || seq < 1 || seq > 4294967295 ||
        !Number.isInteger(t) || t < now - 86400 || t > now + 60 ||
        (status !== undefined && ![1, 2, 3].includes(status))) {
      return json(400, { error: "Invalid BLE sample metadata." });
    }
    const fields = [[r_temp, -40, 120], [temp, -40, 300], [mq135, 0, 4095], [tvocs, 0, 65535]];
    if (mq135 === undefined || fields.some(([v, min, max]) =>
      v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max))) {
      return json(400, { error: "Invalid BLE sensor values." });
    }
    const result = await supabase.rpc("evwatch_store_ble_sample", {
      p_device_id: deviceId, p_user_id: uid, p_sequence: seq,
      p_sample: { t, r_temp, temp, mq135, tvocs, status, source: "ble",
        timestampSource: useServerTime ? "server" : "device" },
    });
    return result.error ? json(500, { error: "Could not store BLE sample." })
      : json(200, { ok: true, stored: result.data === true });
  }

  if (["cloud-logs", "cloud-status", "cloud-upload", "cloud-publish"].includes(action)) {
    const reading = action === "cloud-logs" || action === "cloud-status";
    if (req.method !== (reading ? "GET" : "POST")) return json(405, { error: "Method not allowed." });
    const input = reading ? null : await req.json().catch(() => null);
    const deviceId = reading ? url.searchParams.get("deviceId") : input?.deviceId;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }
    const owner = await supabase.from("devices").select("device_id")
      .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    if (owner.error) return json(500, { error: "Could not verify ownership." });
    if (!owner.data) return json(404, { error: "Device unavailable." });

    if (action === "cloud-logs") {
      const after = url.searchParams.get("after");
      if (after !== null && !/^\d{1,15}$/.test(after)) return json(400, { error: "Invalid cursor." });
      let query = supabase.from("evwatch_log_batches").select("id,received_at,log_text")
        .eq("device_id", deviceId).gt("received_at", new Date(Date.now() - 86400000).toISOString());
      if (after !== null) query = query.gt("id", after);
      const { data, error } = await query.order("id", { ascending: after !== null }).limit(50);
      if (error) return json(500, { error: "Could not read logs." });
      return json(200, { logs: after === null ? [...data].reverse() : data });
    }
    if (action === "cloud-status") {
      const { data, error } = await supabase.from("evwatch_firmware_status")
        .select("installed,target,result,rollback_enabled,reported_at").eq("device_id", deviceId).maybeSingle();
      return error ? json(500, { error: "Could not read firmware status." }) : json(200, { status: data });
    }

    const { version, board, size, sha256, signature } = input ?? {};
    if (!Number.isInteger(version) || version < 1 || version > 2147483647 ||
        board !== "evwatch-esp32-s3-n16r8" || !Number.isInteger(size) || size < 1 || size > 6553600 ||
        typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) ||
        typeof signature !== "string" || !/^[A-Za-z0-9+/]{80,104}={0,2}$/.test(signature)) {
      return json(400, { error: "Invalid manifest." });
    }
    const previous = await supabase.from("evwatch_firmware_releases").select("version")
      .eq("device_id", deviceId).order("version", { ascending: false }).limit(1).maybeSingle();
    if (previous.error) return json(500, { error: "Could not check published version." });
    if (previous.data && version <= previous.data.version) return json(409, { error: "Version must increase." });
    const path = `${deviceId}/${version}/${sha256}.bin`;
    const storage = supabase.storage.from("evwatch-firmware");
    if (action === "cloud-upload") {
      const signed = await storage.createSignedUploadUrl(path);
      return signed.error || !signed.data ? json(500, { error: "Could not sign upload URL." })
        : json(200, { url: signed.data.signedUrl });
    }
    const object = await storage.info(path);
    if (object.error || object.data?.size !== size) {
      return json(409, { error: "Upload the complete image before publishing." });
    }
    const { error } = await supabase.from("evwatch_firmware_releases").insert({
      device_id: deviceId, version, board, image_size: size, sha256, signature, object_path: path,
    });
    return error ? json(409, { error: "Could not publish release." }) : json(201, { version });
  }

  async function canViewDevice(deviceId: string): Promise<boolean> {
    const owner = await supabase.from("devices").select("device_id")
      .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    if (owner.error || owner.data) return !owner.error && Boolean(owner.data);
    const shared = await supabase.from("device_shares").select("device_id")
      .eq("device_id", deviceId).eq("recipient_uid", uid).maybeSingle();
    return !shared.error && Boolean(shared.data);
  }

  const verifiedEmail = identity.email_verified === true && typeof identity.email === "string"
    ? normalizeShareContact(identity.email) : null;
  const tokenPhone = typeof identity.phone_number === "string"
    ? normalizeShareContact(identity.phone_number) : null;
  let profilePhone: string | null | undefined;
  async function savedPhone(): Promise<string | null> {
    if (profilePhone === undefined) {
      const { data } = await supabase.from("account_profiles").select("phone").eq("uid", uid).maybeSingle();
      profilePhone = data?.phone ?? null;
    }
    return profilePhone;
  }

  /** Makes the caller findable by their verified email or saved phone unless they opted out. */
  async function publishDiscovery(force: boolean): Promise<"enabled" | "opted_out" | "no_contact" | "error"> {
    const phone = tokenPhone?.contact ?? await savedPhone().catch(() => null);
    const verifiedPhone = phone ? { contact: phone } : null;
    const displayName = (typeof identity.name === "string" ? identity.name.trim().slice(0, 100) : "") ||
      maskedContact(verifiedEmail?.contact ?? null, verifiedPhone?.contact ?? null);
    if (!verifiedEmail && !verifiedPhone) return "no_contact";
    const current = await supabase.from("device_share_directory")
      .select("email_hash, phone_hash, display_name, expires_at, opted_out").eq("uid", uid).maybeSingle();
    if (current.error) return "error";
    if (current.data?.opted_out === true && !force) return "opted_out";
    let emailHash: string | null;
    let phoneHash: string | null;
    try {
      emailHash = verifiedEmail ? await hashShareContact(verifiedEmail.contact) : null;
      phoneHash = verifiedPhone ? await hashShareContact(verifiedPhone.contact) : null;
    } catch {
      return "error";
    }
    const row = current.data;
    if (!force && row && row.email_hash === emailHash && row.phone_hash === phoneHash &&
        row.display_name === displayName && Date.parse(row.expires_at) > Date.now() + 30 * 86400_000) {
      return "enabled";
    }
    const { error } = await supabase.from("device_share_directory").upsert({
      uid, display_name: displayName, email_hash: emailHash, phone_hash: phoneHash, opted_out: false,
      expires_at: new Date(Date.now() + 90 * 86400_000).toISOString(),
    });
    return error ? "error" : "enabled";
  }

  if (action === "profile" && (req.method === "GET" || req.method === "POST")) {
    if (req.method === "GET") {
      try {
        return json(200, { phone: tokenPhone?.contact ?? await savedPhone() });
      } catch {
        return json(500, { error: "Could not load your profile." });
      }
    }
    const body = await req.json().catch(() => null);
    const phone = typeof body?.phone === "string" ? normalizePhone(body.phone) : null;
    if (!phone) return json(400, { error: "Enter a valid phone number.", code: "INVALID_PHONE" });
    const taken = await supabase.from("account_profiles").select("uid").eq("phone", phone).neq("uid", uid).maybeSingle();
    if (taken.error) return json(500, { error: "Could not save your phone number." });
    if (taken.data) return json(409, { error: "This phone number is used by another account.", code: "PHONE_IN_USE" });
    const saved = await supabase.from("account_profiles")
      .upsert({ uid, phone, updated_at: new Date().toISOString() });
    if (saved.error) return json(500, { error: "Could not save your phone number." });
    profilePhone = phone;
    await publishDiscovery(false).catch(() => "error");
    return json(200, { phone });
  }

  if (action === "share-discovery" && (req.method === "GET" || req.method === "POST")) {
    const body = req.method === "POST" ? await req.json().catch(() => null) : null;
    if (req.method === "POST" && typeof body?.enabled !== "boolean") {
      return json(400, { error: "Choose discovery visibility." });
    }
    if (req.method === "POST" && !body.enabled) {
      const { error } = await supabase.from("device_share_directory").upsert({
        uid, display_name: "", email_hash: null, phone_hash: null, opted_out: true,
        expires_at: new Date(Date.now() + 3650 * 86400_000).toISOString(),
      });
      if (error) return json(500, { error: "Could not update discovery settings." });
      return json(200, { enabled: false });
    }
    const result = await publishDiscovery(req.method === "POST");
    if (result === "error") return json(503, { error: "Account lookup is temporarily unavailable." });
    if (result === "no_contact") {
      if (req.method === "GET") return json(200, { enabled: false, code: "VERIFIED_CONTACT_REQUIRED" });
      return json(400, {
        error: "Verify your email address or sign in with a phone number so others can find you.",
        code: "VERIFIED_CONTACT_REQUIRED",
      });
    }
    return json(200, { enabled: result === "enabled" });
  }

  if (action === "share-recipient" && req.method === "POST") {
    const body = await req.json().catch(() => null);
    const deviceId = typeof body?.deviceId === "string" ? body.deviceId : "";
    const contact = typeof body?.contact === "string" ? normalizeShareContact(body.contact) : null;
    if (!isValidDeviceId(deviceId) || !contact) {
      return json(400, { error: "Enter a valid email or phone number." });
    }

    const owner = await supabase.from("devices").select("device_id")
      .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    if (owner.error) return json(500, { error: "Could not check ownership." });
    if (!owner.data) return json(403, { error: "You do not own this device." });

    const budget = await supabase.rpc("consume_device_share_lookup", { p_uid: uid });
    if (budget.error) {
      console.error("share-recipient: lookup quota query failed", budget.error.code);
      return json(500, { error: "Could not look up an account." });
    }
    if (!budget.data) return json(429, { error: "Too many lookups. Try again later." });

    let lookupHash: string;
    try {
      lookupHash = await hashShareContact(contact.contact);
    } catch {
      return json(503, { error: "Account lookup is temporarily unavailable." });
    }
    const recipient = await supabase.from("device_share_directory").select("uid, display_name")
      .eq(contact.column, lookupHash).neq("uid", uid)
      .gt("expires_at", new Date().toISOString()).limit(2);
    if (recipient.error) {
      console.error("share-recipient: directory query failed", recipient.error.code);
      return json(500, { error: "Could not look up an account." });
    }
    if (recipient.data?.length !== 1) {
      return json(200, {
        found: false, recipient: null,
        hint: contact.column === "phone_hash"
          ? "No EVWatch account uses this phone number. Ask them to sign in to EVWatch once with it."
          : "No EVWatch account uses this verified email. Ask them to sign in to EVWatch once and verify it.",
      });
    }

    const account = recipient.data[0];
    const draft = await supabase.from("device_share_invitations").insert({
      device_id: deviceId,
      sender_uid: uid,
      recipient_uid: account.uid,
      recipient_name: account.display_name,
    }).select("id").single();
    if (draft.error || !draft.data) {
      console.error("share-recipient: draft insert failed", draft.error?.code ?? "no-row");
      return json(500, { error: "Could not prepare the invitation." });
    }
    return json(200, {
      id: draft.data.id,
      name: account.display_name,
      // The website echoes this value to confirm the draft. Keep the account UID private.
      recipient: { uid: draft.data.id, name: account.display_name },
    });
  }

  const invitationsRoute = action === "device-invitations" || action === "share-requests";
  if (invitationsRoute && req.method === "GET") {
    const { data, error } = await supabase.from("device_share_invitations")
      .select("id, can_control_charger, devices!inner(name)")
      .eq("recipient_uid", uid).eq("state", "pending")
      .gt("expires_at", new Date().toISOString()).order("expires_at").limit(100);
    if (error) return json(500, { error: "Could not load invitations." });
    const invitations = data ?? [];
    if (action === "share-requests") {
      return json(200, {
        requests: invitations.map((invitation) => ({
          id: invitation.id,
          device_name: invitation.devices.name,
          can_control_charger: invitation.can_control_charger,
        })),
      });
    }
    return json(200, { invitations });
  }

  if (invitationsRoute && req.method === "POST") {
    const body = await req.json().catch(() => null);
    const id = action === "share-requests" ? body?.requestId : body?.id;
    if (typeof id !== "string" || !isInvitationId(id)) {
      return json(400, { error: "Invalid invitation." });
    }

    const operation = action === "share-requests"
      ? (typeof body?.accept === "boolean" ? (body.accept ? "accept" : "decline") : null)
      : body?.operation;
    let result;
    if (operation === "send" && typeof body?.canControlCharger === "boolean") {
      result = await supabase.rpc("confirm_device_share_invitation", {
        p_id: id, p_uid: uid, p_control: body.canControlCharger,
      });
    } else if (operation === "accept" || operation === "decline") {
      result = await supabase.rpc("respond_device_share_invitation", {
        p_id: id, p_uid: uid, p_accept: operation === "accept",
      });
    } else {
      return json(400, { error: "Invalid invitation operation." });
    }

    if (result.error) return json(500, { error: "Could not update the invitation." });
    if (!result.data) return json(409, { error: "This invitation is no longer available." });
    return json(200, { ok: true });
  }

  if (action === "cancel-share-request" && req.method === "POST") {
    const body = await req.json().catch(() => null);
    const deviceId = body?.deviceId;
    const id = body?.recipientUid;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId) ||
      typeof id !== "string" || !isInvitationId(id)) {
      return json(400, { error: "Invalid invitation." });
    }
    const cancelled = await supabase.from("device_share_invitations").update({ state: "cancelled" })
      .eq("id", id).eq("device_id", deviceId).eq("sender_uid", uid).eq("state", "pending")
      .select("id").maybeSingle();
    if (cancelled.error) return json(500, { error: "Could not cancel the invitation." });
    if (!cancelled.data) return json(409, { error: "This invitation is no longer available." });
    return json(200, { ok: true });
  }

  if (action === "device-shares" && (req.method === "GET" || req.method === "POST")) {
    const body = req.method === "POST" ? await req.json().catch(() => null) : null;
    const deviceId = req.method === "GET" ? url.searchParams.get("deviceId") : body?.deviceId;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }

    if (req.method === "POST") {
      const recipient = body?.recipientUid;
      const control = body?.canControlCharger;
      if (typeof recipient !== "string" || recipient.length < 1 ||
        recipient.length > 128 || recipient.trim() !== recipient || recipient === uid ||
        (control !== null && typeof control !== "boolean")) {
        return json(400, { error: "Invalid recipient account ID or permission." });
      }
      if (typeof control === "boolean" && isInvitationId(recipient)) {
        const draft = await supabase.from("device_share_invitations").select("id")
          .eq("id", recipient).eq("device_id", deviceId).eq("sender_uid", uid)
          .eq("state", "draft").maybeSingle();
        if (draft.error) return json(500, { error: "Could not check the invitation." });
        if (draft.data) {
          const result = await supabase.rpc("confirm_device_share_invitation", {
            p_id: draft.data.id, p_uid: uid, p_control: control,
          });
          if (result.error) return json(500, { error: "Could not send the invitation." });
          if (!result.data) return json(409, { error: "This invitation is no longer available." });
          return json(200, { ok: true });
        }
      }

      const result = await supabase.rpc("set_device_share", {
        p_device_id: deviceId,
        p_owner_uid: uid,
        p_recipient_uid: recipient,
        p_can_control: control,
      });
      if (result.error) return json(500, { error: "Could not update device access." });
      if (!result.data) return json(403, { error: "You do not own this device." });
      return json(200, { ok: true });
    }

    const owner = await supabase.from("devices").select("device_id")
      .eq("device_id", deviceId).eq("user_id", uid).maybeSingle();
    if (owner.error) return json(500, { error: "Could not check ownership." });
    if (!owner.data) return json(403, { error: "You do not own this device." });
    const { data, error } = await supabase.from("device_shares")
      .select("recipient_uid, can_control_charger, recipient_name").eq("device_id", deviceId)
      .order("recipient_uid");
    if (error) return json(500, { error: "Could not list device access." });
    const pending = await supabase.from("device_share_invitations")
      .select("id, recipient_name, can_control_charger")
      .eq("device_id", deviceId).eq("sender_uid", uid).eq("state", "pending")
      .gt("expires_at", new Date().toISOString()).order("expires_at").limit(100);
    if (pending.error) return json(500, { error: "Could not list pending invitations." });
    return json(200, {
      shares: data ?? [],
      pending: (pending.data ?? []).map((invitation) => ({
        recipient_uid: invitation.id,
        recipient_name: invitation.recipient_name,
        can_control_charger: invitation.can_control_charger,
      })),
    });
  }

  if (action === "charging" && (req.method === "GET" || req.method === "POST")) {
    const payload = req.method === "POST" ? await req.json().catch(() => null) : null;
    const deviceId = req.method === "GET"
      ? url.searchParams.get("deviceId")
      : payload?.deviceId;
    if (typeof deviceId !== "string" || !isValidDeviceId(deviceId)) {
      return json(400, { error: "Invalid deviceId." });
    }

    const fields = "charge_session, charge_reported_on, charge_commanded_on, charge_relay_fault, charge_ready, charge_reported_at, charge_enabled_session, charge_contact_verified, charge_control, charge_desired_on, charge_cutoff, charge_command_id, charge_command_on, charge_applied_command, charge_self_test, latest_sensor_snapshot, latest_ble_sensor_snapshot";
    let result;
    if (req.method === "POST") {
      if (typeof payload?.enabled !== "boolean") {
        return json(400, { error: "Expected a charging setting." });
      }
      const control = await supabase.from("devices").select("charge_control")
        .eq("device_id", deviceId).maybeSingle();
      if (control.error) return json(500, { error: "Could not access charging control." });
      if (control.data?.charge_control === "local") {
        // The board decides when it is safe; the command waits until it next reports.
        result = await supabase.rpc("request_device_charging", {
          p_device_id: deviceId, p_uid: uid, p_on: payload.enabled,
        }).select(fields).maybeSingle();
      }
    }
    if (req.method === "POST" && !result) {
      let commandSession: string | null = null;
      if (payload.enabled) {
        if (typeof payload.session !== "string" || !/^[a-f0-9]{32}$/.test(payload.session)) {
          return json(400, { error: "Current ESP32 session is required." });
        }
        commandSession = payload.session;
      }
      result = await supabase.rpc("set_device_charging", {
        p_device_id: deviceId,
        p_uid: uid,
        p_command_session: commandSession,
      }).select(fields).maybeSingle();
    } else if (!result) {
      if (!await canViewDevice(deviceId)) return json(403, { error: "Device unavailable." });
      result = await supabase.from("devices").select(fields)
        .eq("device_id", deviceId).maybeSingle();
    }

    if (result.error) return json(500, { error: "Could not access charging control." });
    const row = result.data;
    if (!row) {
      return json(409, { error: "Device unavailable or not ready for charging." });
    }
    const now = Date.now();
    const fresh = row.charge_reported_at !== null &&
      now - Date.parse(row.charge_reported_at) < 15_000;
    const feedbackAvailable = fresh && typeof row.charge_relay_fault === "boolean";
    // Boards without contact feedback report their command (charge_contact_verified false):
    // show it, marked unverified, rather than hiding the relay state.
    const contactVerified = feedbackAvailable && row.charge_contact_verified === true &&
      typeof row.charge_reported_on === "boolean";
    const reportedOn = feedbackAvailable && typeof row.charge_reported_on === "boolean"
      ? row.charge_reported_on : null;
    const direct = row.latest_sensor_snapshot;
    const forwarded = row.latest_ble_sensor_snapshot;
    const sensorSnapshot = forwarded && (!direct || forwarded.t > direct.t) ? forwarded : direct;
    const local = row.charge_control === "local";
    const pending = local && Number(row.charge_command_id) > Number(row.charge_applied_command);
    return json(200, {
      control: local ? "local" : "server",
      // local: true while the board hasn't applied the latest On/Off yet (offline or between reports).
      pending,
      cutoff: fresh ? row.charge_cutoff === true : null,
      // Startup system check: "pass" or the failed items (e.g. "temperature_sensor,relay_pin_off").
      selfTest: row.charge_self_test ?? null,
      session: fresh ? row.charge_session : null,
      relayReportedAt: row.charge_reported_at,
      reportedOn,
      commandedOn: fresh ? row.charge_commanded_on : null,
      relayFault: feedbackAvailable ? row.charge_relay_fault : null,
      contactVerified: feedbackAvailable ? contactVerified : null,
      ready: feedbackAvailable && row.charge_relay_fault === false && row.charge_ready === true,
      requestedOn: local
        ? (pending ? row.charge_command_on === true : row.charge_desired_on === true)
        : row.charge_session !== null && row.charge_session === row.charge_enabled_session,
      sensorSnapshot: sensorSnapshot ?? null,
      sampleEpochSec: sensorSnapshot?.t ?? null,
    });
  }

  if (req.method === "GET" && action === "devices") {
    // Signing in keeps the account findable for sharing; failures never block the device list.
    await publishDiscovery(false).catch(() => "error");
    const { data, error } = await supabase
      .from("devices")
      .select("id, user_id, device_id, name, created_at")
      .eq("user_id", uid)
      .order("created_at", { ascending: true });

    if (error) return json(500, { error: error.message });
    const shared = await supabase.from("device_shares")
      .select("can_control_charger, devices!inner(id, device_id, name, created_at)")
      .eq("recipient_uid", uid);
    const owned = (data ?? []).map((device) => ({ ...device, is_owner: true, can_control_charger: true }));
    if (shared.error) {
      if (["42P01", "PGRST205"].includes(shared.error.code)) {
        // Projects without the optional sharing schema can still list their own devices.
        return json(200, { devices: owned });
      }
      return json(500, { error: "Could not list shared devices." });
    }
    return json(200, {
      devices: [
        ...owned,
        ...(shared.data ?? []).map((share) => ({
          ...share.devices,
          is_owner: false,
          can_control_charger: share.can_control_charger,
        })),
      ],
    });
  }

  if (req.method === "GET" && action === "readings") {
    const deviceId = (url.searchParams.get("deviceId") ?? "").trim();
    if (!isValidDeviceId(deviceId)) return json(400, { error: "Invalid deviceId" });

    if (!await canViewDevice(deviceId)) return json(403, { error: "Device not found for user" });

    const sinceEpochSec = Number(url.searchParams.get("sinceEpochSec") ?? "0");
    const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") ?? "1000")));
    const minIso = Number.isFinite(sinceEpochSec) && sinceEpochSec > 0
      ? new Date(sinceEpochSec * 1000).toISOString()
      : new Date(Date.now() - 14 * 86400 * 1000).toISOString();

    let query = supabase.from("readings").select("ts, r_temp, temp, mq135, tvocs, status, voltage, current, health")
      .eq("device_id", deviceId).gt("ts", minIso);
    if (url.searchParams.get("partial") !== "true") {
      query = query.not("status", "is", null);
    }
    const { data, error } = await query.order("ts", { ascending: true }).limit(limit);

    if (error) return json(500, { error: error.message });
    return json(200, { readings: data ?? [] });
  }

  if (req.method === "GET" && action === "chart") {
    const deviceId = (url.searchParams.get("deviceId") ?? "").trim();
    const range = (url.searchParams.get("range") ?? "hour").trim();
    if (!isValidDeviceId(deviceId)) return json(400, { error: "Invalid deviceId" });

    if (!await canViewDevice(deviceId)) return json(403, { error: "Device not found for user" });

    const { data, error } = await supabase.rpc("get_chart_readings", {
      p_device_id: deviceId,
      p_range: range,
      ...(url.searchParams.get("partial") === "true" ? { p_include_partial: true } : {}),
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
        charge_commanded_on: null,
        charge_relay_fault: null,
        charge_ready: null,
        charge_reported_at: null,
        charge_enabled_session: null,
        charge_lease_requested_by: null,
      }).eq("device_id", deviceId).eq("user_id", uid).select("id, created_at").maybeSingle()
      : await supabase.from("devices")
        .insert({ user_id: uid, device_id: deviceId, name: cleanName }).select("id, created_at").single();
    if (deviceWrite.error?.code === "23505" || (!deviceWrite.error && !deviceWrite.data)) {
      return json(409, { error: "Device ownership changed. Try pairing again." });
    }
    if (deviceWrite.error || !deviceWrite.data) return json(500, { error: "Could not save device." });

    const { error: keyErr } = await supabase
      .from("device_keys")
      .upsert(
        { device_id: deviceId, user_id: uid, key_hash: keyHash },
        { onConflict: "device_id" },
      );
    if (keyErr) return json(500, { error: keyErr.message });

    return json(200, {
      deviceId, name: cleanName, deviceKey: rawKey,
      id: deviceWrite.data.id, createdAt: deviceWrite.data.created_at,
    });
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
      const { error } = await supabase.from("device_shares").delete()
        .eq("device_id", deviceId).eq("recipient_uid", uid);
      if (error) return json(500, { error: "Could not leave the shared device." });
      return json(200, { ok: true, deviceId });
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
