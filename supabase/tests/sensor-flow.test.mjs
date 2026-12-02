import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const deviceId = "EVWatch-fixture";
const owner = "firebase-owner";
const session = "a".repeat(32);
const deviceKey = "b".repeat(64);
const sampleTime = 1_760_000_000;
const complete = { t: sampleTime, r_temp: 22.5, temp: 31.4, mq135: 725, tvocs: 0 };

function loadHandler(name, globals) {
  let handler;
  const source = readFileSync(new URL(`../functions/${name}/index.ts`, import.meta.url), "utf8");
  const withoutImports = source.replace(/^import .*;$/gm, "");
  runInNewContext(stripTypeScriptTypes(withoutImports), {
    URL,
    Response,
    TextEncoder,
    crypto: globalThis.crypto,
    Deno: { serve: (fn) => { handler = fn; }, env: { get: () => undefined } },
    ...globals,
  });
  return handler;
}

function fixture() {
  let now = sampleTime * 1000;
  const readings = [];
  const device = { device_id: deviceId, user_id: owner, charge_enabled_session: null };
  const key = { device_id: deviceId, user_id: owner, key_hash: createHash("sha256").update(deviceKey).digest("hex") };
  const client = {
    rpc(name, args) {
      if (name === "request_device_charging") {
        const apply = () => {
          if (device.user_id !== args.p_uid) return { data: null, error: null };
          device.charge_command_id = (device.charge_command_id ?? 0) + 1;
          device.charge_command_on = args.p_on;
          return { data: device, error: null };
        };
        return { select() { return this; }, maybeSingle: apply };
      }
      if (name === "set_device_charging") {
        // Mirrors set_device_charging in supabase/migrations/202611280001_device_sharing.sql (owner path).
        const apply = () => {
          const s = args.p_command_session;
          const allowed = device.user_id === args.p_uid && (s === null || (device.charge_session === s &&
            device.charge_ready === true && device.charge_contact_verified === true && device.charge_relay_fault === false &&
            device.charge_reported_on === false && device.charge_commanded_on === false &&
            Date.parse(device.charge_reported_at) > now - 15_000));
          if (!allowed) return { data: null, error: null };
          device.charge_enabled_session = s;
          return { data: device, error: null };
        };
        return { select() { return this; }, maybeSingle: apply };
      }
      assert.equal(name, "evwatch_store_ble_sample");
      assert.equal(args.p_user_id, owner);
      if ((device.ble_sequence ?? 0) >= args.p_sequence) return { data: false };
      device.ble_sequence = args.p_sequence;
      device.latest_ble_sensor_snapshot = args.p_sample;
      return { data: true };
    },
    from(table) {
      let values;
      const filters = [];
      function read() {
        const row = table === "device_keys" ? key : device;
        if (!filters.every((matches) => matches(row))) {
          return { data: null, error: null };
        }
        if (values) Object.assign(row, values);
        return { data: row, error: null };
      }
      return {
        select() { return this; },
        eq(column, value) { filters.push((row) => row[column] === value); return this; },
        gt(column, value) { filters.push((row) => row[column] > value); return this; },
        update(update) { values = update; return this; },
        maybeSingle: read,
        single: read,
        upsert(rows) { readings.push(...rows); return { error: null }; },
      };
    },
  };
  const globals = {
    Date: class extends Date { static now() { return now; } constructor(...args) { super(...(args.length ? args : [now])); } },
    createClient: () => client,
    createRemoteJWKSet: () => ({}),
    jwtVerify: async (token) => ({ payload: { sub: token } }),
  };
  const ingest = loadHandler("ingest", globals);
  const appApi = loadHandler("app-api", globals);
  function post(path, body, key = deviceKey) {
    return ingest(new Request(`https://example.test/ingest${path}`, {
      method: "POST",
      headers: { "X-Device-Id": deviceId, "X-API-Key": key },
      body: JSON.stringify(body),
    }));
  }
  return {
    readings,
    bleRequest: (action, body, uid = owner) =>
      appApi(new Request(`https://example.test/app-api?action=${action}`, {
        method: "POST",
        headers: { "X-Firebase-Token": uid },
        body: JSON.stringify(body),
      })),
    localHeartbeat: (fields) => post("?action=charging", {
      session, control: "local", relayFeedback: "commanded", relayFault: false, cutoff: false,
      ready: true, on: false, commandedOn: false, desiredOn: true, appliedCommand: 0, sensors: complete,
      ...fields,
    }),
    heartbeat: (sensors, key, { ready = false, on = false, commandedOn = on === true,
      relayFault = false, relayFeedback = true, omitContact = false, ...extra } = {}) =>
      post("?action=charging", { session, ready, ...(omitContact ? {} : { on }), commandedOn, relayFault, relayFeedback, sensors, ...extra }, key),
    requestCharging: (enabled, uid = owner, commandSession = session) =>
      appApi(new Request("https://example.test/app-api?action=charging", {
        method: "POST",
        headers: { "X-Firebase-Token": uid },
        body: JSON.stringify({ deviceId, enabled, session: commandSession }),
      })),
    upload: (reading) => post("", [reading]),
    status: (uid = owner) => appApi(new Request(`https://example.test/app-api?action=charging&deviceId=${deviceId}`, {
      headers: { "X-Firebase-Token": uid },
    })),
    rename: (name, uid = owner) => appApi(new Request("https://example.test/app-api?action=rename", {
      method: "POST",
      headers: { "X-Firebase-Token": uid },
      body: JSON.stringify({ deviceId, name }),
    })),
    advance: (seconds) => { now += seconds * 1000; },
  };
}

test("complete sample reaches the owner and remains eligible for historical readings", async () => {
  const f = fixture();
  assert.equal((await f.heartbeat(complete)).status, 200);
  assert.equal((await f.upload({ ...complete, status: 1 })).status, 200);
  const response = await f.status();
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.session, session);
  assert.equal(status.sampleEpochSec, sampleTime);
  assert.deepEqual(status.sensorSnapshot, complete);
  assert.equal(f.readings.length, 1);
  assert.equal((await f.status("other-owner")).status, 403);
});

test("missing MLX90614 data replaces old temperatures and preserves gas values", async () => {
  const f = fixture();
  await f.heartbeat(complete);
  f.advance(10);
  const partial = { t: sampleTime + 10, r_temp: null, mq135: 812, tvocs: 37 };
  assert.equal((await f.heartbeat(partial)).status, 200);
  const status = await (await f.status()).json();
  assert.equal(status.session, session);
  assert.equal(status.ready, false);
  assert.deepEqual(status.sensorSnapshot, { t: sampleTime + 10, mq135: 812, tvocs: 37 });
  assert.equal((await f.upload({ ...partial, status: 1 })).status, 400);
  assert.equal(f.readings.length, 0);
});

test("duplicate heartbeats never refresh sample time and offline devices retain the last sample", async () => {
  const f = fixture();
  await f.heartbeat(complete);
  f.advance(5);
  await f.heartbeat(complete);
  assert.equal((await (await f.status()).json()).sampleEpochSec, sampleTime);
  f.advance(16);
  const status = await (await f.status()).json();
  assert.equal(status.session, null);
  assert.equal(status.ready, false);
  assert.equal(status.reportedOn, null);
  assert.equal(status.sampleEpochSec, sampleTime);
  assert.deepEqual(status.sensorSnapshot, complete);
});

test("invalid timestamps, sensor values, and device keys are rejected", async () => {
  const f = fixture();
  assert.equal((await f.heartbeat({ ...complete, t: sampleTime + 31 })).status, 400);
  assert.equal((await f.heartbeat({ ...complete, mq135: 4096 })).status, 400);
  assert.equal((await f.heartbeat(complete, "wrong-key")).status, 403);
});

test("renaming requires ownership and leaves the existing device key valid", async () => {
  const f = fixture();
  assert.equal((await f.rename("Other name", "other-owner")).status, 404);
  assert.equal((await f.rename(" ")).status, 400);
  const response = await f.rename("Garage battery");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: "Garage battery" });
  assert.equal((await f.heartbeat(complete)).status, 200);
});

test("Turn off revokes the lease before the ESP32 reports its output off", async () => {
  const f = fixture();
  await f.heartbeat(complete, deviceKey, { ready: true });
  assert.equal((await f.requestCharging(true, owner, "c".repeat(32))).status, 409);
  assert.equal((await f.requestCharging(true)).status, 200);
  const on = await f.heartbeat(complete, deviceKey, { ready: true, on: true });
  assert.deepEqual(await on.json(), { session, leaseMs: 15_000 });
  assert.equal((await f.requestCharging(false, "other-owner")).status, 409);

  const off = await (await f.requestCharging(false)).json();
  assert.equal(off.requestedOn, false);
  assert.equal(off.reportedOn, true);
  const nextHeartbeat = await f.heartbeat(complete, deviceKey, { ready: true, on: true });
  assert.equal((await nextHeartbeat.json()).leaseMs, 0);

  await f.heartbeat(complete, deviceKey, { ready: true, on: false });
  const confirmed = await (await f.status()).json();
  assert.equal(confirmed.reportedOn, false);
  assert.equal(confirmed.requestedOn, false);
});

test("unknown and legacy feedback cannot be shown as Off or authorize a start", async () => {
  const f = fixture();
  for (const report of [{ on: null }, { on: false, relayFeedback: false }]) {
    const result = await f.heartbeat(complete, deviceKey, { ...report, ready: true });
    assert.equal((await result.json()).leaseMs, 0);
    const status = await (await f.status()).json();
    assert.equal(status.reportedOn, null);
    assert.equal(status.ready, false);
    assert.equal((await f.requestCharging(true)).status, 409);
  }
});

test("missing feedback preserves session and output diagnostics without authorizing ON", async () => {
  const f = fixture();
  for (const [relayFeedback, on] of [[false, null], ["commanded", true], ["commanded", false]]) {
    const report = await f.heartbeat(complete, deviceKey, { relayFeedback, on, ready: true });
    assert.deepEqual(await report.json(), { session, leaseMs: 0 });
    const status = await (await f.status()).json();
    assert.equal(status.session, session);
    assert.equal(status.reportedOn, null);
    assert.equal(status.commandedOn, on === true);
    assert.equal(status.contactVerified, false);
    assert.equal(status.ready, false);
    assert.equal((await f.requestCharging(true)).status, 409);
    assert.equal((await f.requestCharging(false)).status, 200);
  }
});

test("an unwired board can omit contact state and still deliver live sensor data", async () => {
  const f = fixture();
  const response = await f.heartbeat({ t: sampleTime, mq135: 340, tvocs: 7 }, deviceKey, {
    relayFeedback: false, commandedOn: false, omitContact: true,
  });
  assert.deepEqual(await response.json(), { session, leaseMs: 0 });
  const status = await (await f.status()).json();
  assert.equal(status.session, session);
  assert.equal(status.reportedOn, null);
  assert.equal(status.ready, false);
  assert.deepEqual(status.sensorSnapshot, { t: sampleTime, mq135: 340, tvocs: 7 });
});

test("a stuck contact stays confirmed closed with coil off and no lease", async () => {
  const f = fixture();
  await f.heartbeat(complete, deviceKey, { ready: true });
  assert.equal((await f.requestCharging(true)).status, 200);
  const result = await f.heartbeat(complete, deviceKey, {
    ready: true, on: true, commandedOn: false, relayFault: true,
  });
  assert.equal((await result.json()).leaseMs, 0);
  const status = await (await f.status()).json();
  assert.equal(status.reportedOn, true);
  assert.equal(status.commandedOn, false);
  assert.equal(status.relayFault, true);
  assert.equal(status.ready, false);
});

test("cloud logs are device authenticated, redacted, and rate-limited", async () => {
  let calls = 0;
  const digest = createHash("sha256").update(deviceKey).digest("hex");
  const ingest = loadHandler("ingest", { createClient: () => ({
    from: () => ({ select() { return this; }, eq() { return this; },
      maybeSingle: () => ({ data: { key_hash: digest } }) }),
    rpc: (name, values) => {
      assert.equal(name, "evwatch_append_logs");
      assert.equal(values.p_device, deviceId);
      assert.equal(values.p_text, "[STATUS] ready=0\n[CLOUD] [redacted]");
      return { data: ++calls === 1 };
    }
  }) });
  const send = key => ingest(new Request("https://example.test/ingest?action=logs", {
    method: "POST", headers: { "X-Device-Id": deviceId, "X-API-Key": key },
    body: JSON.stringify({ text: "[STATUS] ready=0\n[CLOUD] token=secret" }),
  }));
  assert.equal((await send("invalid")).status, 403);
  assert.equal((await send(deviceKey)).status, 200);
  assert.equal((await send(deviceKey)).status, 429);
});

test("cloud time proof is bound to the device key, timestamp and fresh nonce", async () => {
  const { createHmac } = await import("node:crypto");
  const digest = createHash("sha256").update(deviceKey).digest("hex");
  const ingest = loadHandler("ingest", { createClient: () => ({
    from: () => ({ select() { return this; }, eq() { return this; },
      maybeSingle: () => ({ data: { key_hash: digest } }) })
  }) });
  const nonce = "ab".repeat(16);
  const response = await ingest(new Request(
    `https://example.test/ingest?action=clock&deviceId=${deviceId}&nonce=${nonce}`, { method: "POST" }));
  assert.equal(response.status, 200);
  const stamp = response.headers.get("X-EVWatch-Time");
  const proof = response.headers.get("X-EVWatch-Proof");
  assert.equal(proof, createHmac("sha256", digest).update(`${nonce}:${stamp}`).digest("hex"));
  assert.notEqual(proof, createHmac("sha256", digest).update(`${"cd".repeat(16)}:${stamp}`).digest("hex"));
});

test("cloud API rejects other owners before issuing log reads or upload URLs", async () => {
  const f = fixture();
  const api = loadHandler("app-api", {
    createClient: () => ({ from: table => {
      assert.equal(table, "devices");
      return { select() { return this; }, eq() { return this; }, maybeSingle() { return { data: null }; } };
    } }),
    createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: "different-owner" } }),
  });
  const headers = { "X-Firebase-Token": "different-owner" };
  assert.equal((await api(new Request(`https://example.test/app-api?action=cloud-logs&deviceId=${deviceId}`, { headers }))).status, 404);
  assert.equal((await api(new Request("https://example.test/app-api?action=cloud-upload", {
    method: "POST", headers, body: JSON.stringify({ deviceId }),
  }))).status, 404);
  assert.equal((await f.heartbeat(complete)).status, 200);
});

test("cloud devices get a short-lived OTA URL only when reporting a known idle relay", async () => {
  const digest = createHash("sha256").update(deviceKey).digest("hex");
  let urls = 0;
  const ingest = loadHandler("ingest", { createClient: () => ({
    from: table => {
      if (table === "device_keys") return { select() { return this; }, eq() { return this; },
        maybeSingle: () => ({ data: { key_hash: digest } }) };
      if (table === "evwatch_firmware_status") return { upsert: () => ({ error: null }) };
      assert.equal(table, "evwatch_firmware_releases");
      return { select() { return this; }, eq() { return this; }, gt() { return this; }, order() { return this; },
        limit() { return this; }, maybeSingle: () => ({ data: { version: 2, object_path: "device/2/hash.bin" } }) };
    },
    storage: { from: bucket => {
      assert.equal(bucket, "evwatch-firmware");
      return { createSignedUrl(path, expires) {
        assert.equal(path, "device/2/hash.bin");
        assert.equal(expires, 180);
        urls++;
        return { data: { signedUrl: "https://example.test/private" } };
      } };
    } },
  }) });
  const status = { installed: 1, target: 0, result: "idle", rollback: true, acceptUpdates: true };
  const check = (relayOpen, commandedOn) => ingest(new Request("https://example.test/ingest?action=firmware", {
    method: "POST", headers: { "X-Device-Id": deviceId, "X-API-Key": deviceKey },
    body: JSON.stringify({ ...status, relayOpen, commandedOn }),
  }));
  assert.deepEqual(await (await check(false, false)).json(), { update: null });
  assert.deepEqual(await (await check(true, true)).json(), { update: null });
  assert.equal((await (await check(true, false)).json()).update.version, 2);
  assert.equal(urls, 1);
});

test("owner publication requires the complete private object and preserves its digest and signature", async () => {
  const manifest = { deviceId, version: 2, board: "evwatch-esp32-s3-n16r8", size: 120,
    sha256: "a".repeat(64), signature: "A".repeat(96) };
  const path = `${deviceId}/2/${manifest.sha256}.bin`;
  let storedSize = 0, inserted;
  const api = loadHandler("app-api", {
    createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: owner } }),
    createClient: () => ({
      from: table => {
        if (table === "devices") return { select() { return this; }, eq() { return this; },
          maybeSingle: () => ({ data: { device_id: deviceId } }) };
        assert.equal(table, "evwatch_firmware_releases");
        return { select() { return this; }, eq() { return this; }, order() { return this; },
          limit() { return this; }, maybeSingle: () => ({ data: inserted ?? null }),
          insert(row) { inserted = row; return { error: null }; } };
      },
      storage: { from(bucket) {
        assert.equal(bucket, "evwatch-firmware");
        return {
          createSignedUploadUrl(object) {
            assert.equal(object, path);
            return { data: { signedUrl: "https://example.test/upload" } };
          },
          info(object) {
            assert.equal(object, path);
            return { data: { size: storedSize } };
          },
        };
      } },
    }),
  });
  const post = action => api(new Request(`https://example.test/app-api?action=${action}`, {
    method: "POST", headers: { "X-Firebase-Token": owner }, body: JSON.stringify(manifest),
  }));
  assert.equal((await post("cloud-upload")).status, 200);
  assert.equal((await post("cloud-publish")).status, 409);
  storedSize = manifest.size;
  assert.equal((await post("cloud-publish")).status, 201);
  assert.equal(inserted.object_path, path);
  assert.equal(inserted.sha256, manifest.sha256);
  assert.equal(inserted.signature, manifest.signature);
  assert.equal((await post("cloud-upload")).status, 409);
});


test("owner can forward a signed BLE sample without refreshing the charging session", async () => {
  const f = fixture();
  const payload = JSON.stringify({ deviceId, seq: 1, mq135: 814 });
  const hash = createHash("sha256").update(deviceKey).digest("hex");
  const mac = createHmac("sha256", hash).update("evwatch-ble-telemetry-v1:" + payload).digest("hex");
  assert.equal((await f.bleRequest("ble-telemetry", { payload, mac }, "other-user")).status, 404);
  assert.equal((await f.bleRequest("ble-telemetry", { payload, mac: "0".repeat(64) })).status, 403);
  const accepted = await f.bleRequest("ble-telemetry", { payload, mac });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).stored, true);
  assert.equal((await (await f.bleRequest("ble-telemetry", { payload, mac })).json()).stored, false);
  const status = await (await f.status()).json();
  assert.equal(status.ready, false);
  assert.equal(status.reportedOn, null);
  assert.equal(status.sensorSnapshot.source, "ble");
  assert.equal(status.sensorSnapshot.timestampSource, "server");
  assert.equal(status.sensorSnapshot.mq135, 814);
  assert.equal(status.sensorSnapshot.tvocs, undefined);
});

test("Wi-Fi add ticket authenticates the owner and is bound to the challenge and SSID", async () => {
  const f = fixture();
  const challenge = "ac".repeat(16);
  const body = { deviceId, challenge, ssid: "Second network" };
  assert.equal((await f.bleRequest("wifi-add-ticket", body, "other-user")).status, 404);
  const signed = await f.bleRequest("wifi-add-ticket", body);
  const hash = createHash("sha256").update(deviceKey).digest("hex");
  const expected = createHmac("sha256", hash)
    .update(`evwatch-wifi-add-v1:${challenge}:${body.ssid}`).digest("hex");
  assert.equal((await signed.json()).ticket, expected);
});


test("the owner can forward an unsigned BLE sample before device key provisioning", async () => {
  const f = fixture();
  const payload = JSON.stringify({ deviceId, seq: 42, mq135: 800 });
  assert.equal((await f.bleRequest("ble-telemetry", { payload }, "other-user")).status, 404);
  const result = await f.bleRequest("ble-telemetry", { payload });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).stored, true);
  const status = await (await f.status()).json();
  assert.equal(status.ready, false);
  assert.equal(status.sensorSnapshot.mq135, 800);
});

test("local control: On and Off reach the board, and its commanded state is shown unverified", async () => {
  const f = fixture();
  // Mirrors pollCharging(): relayFeedback "commanded", on == commandedOn, control "local".
  const report = (on, applied, extra = {}) => f.localHeartbeat({
    on, commandedOn: on, desiredOn: on, appliedCommand: applied, ...extra,
  });
  assert.equal((await (await report(true, 0)).json()).command, null);
  let status = await (await f.status()).json();
  assert.equal(status.control, "local");
  assert.equal(status.reportedOn, true);
  assert.equal(status.contactVerified, false);
  assert.equal(status.ready, true);

  assert.equal((await f.requestCharging(false, "other-owner")).status, 409);
  assert.equal((await f.requestCharging(false)).status, 200);
  assert.deepEqual((await (await report(true, 0)).json()).command, { id: 1, on: false });
  assert.equal((await (await report(false, 1)).json()).command, null);
  status = await (await f.status()).json();
  assert.deepEqual([status.reportedOn, status.requestedOn, status.pending], [false, false, false]);

  // On while the board is offline waits and is delivered exactly once.
  f.advance(60);
  assert.equal((await f.requestCharging(true)).status, 200);
  status = await (await f.status()).json();
  assert.deepEqual([status.session, status.pending, status.requestedOn], [null, true, true]);
  assert.deepEqual((await (await report(false, 1)).json()).command, { id: 2, on: true });
  assert.equal((await (await report(true, 2)).json()).command, null);
  status = await (await f.status()).json();
  assert.deepEqual([status.reportedOn, status.pending], [true, false]);

  // The commanded contact must match the command.
  assert.equal((await f.localHeartbeat({ on: true, commandedOn: false })).status, 400);
});

test("session heartbeats report startup diagnostics", async () => {
  const f = fixture();
  await f.heartbeat(complete, deviceKey, { selfTest: "temperature_sensor", cutoff: true });
  let status = await (await f.status()).json();
  assert.equal(status.selfTest, "temperature_sensor");
  assert.equal(status.cutoff, true);
  await f.heartbeat(complete, deviceKey, { selfTest: "<script>" });
  assert.equal((await (await f.status()).json()).selfTest, "temperature_sensor");
  await f.heartbeat(complete, deviceKey, { selfTest: "pass" });
  status = await (await f.status()).json();
  assert.equal(status.selfTest, "pass");
  assert.equal(status.cutoff, false);
});
