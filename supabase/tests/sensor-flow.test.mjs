import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  const key = { device_id: deviceId, key_hash: createHash("sha256").update(deviceKey).digest("hex") };
  const client = {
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
    heartbeat: (sensors, key, { ready = false, on = false } = {}) =>
      post("?action=charging", { session, ready, on, sensors }, key),
    requestCharging: (enabled, uid = owner) =>
      appApi(new Request("https://example.test/app-api?action=charging", {
        method: "POST",
        headers: { "X-Firebase-Token": uid },
        body: JSON.stringify({ deviceId, enabled, session }),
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
  assert.equal((await f.status("other-owner")).status, 409);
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
  assert.equal((await f.requestCharging(true)).status, 200);
  const on = await f.heartbeat(complete, deviceKey, { ready: true, on: true });
  assert.equal((await on.json()).leaseMs, 15_000);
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
