import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const deviceId = "test-device";
const owner = "test-owner";
const recipient = "test-recipient";
const outsider = "test-outsider";
const deviceKeyHash = "a".repeat(64);

function fixture({ sharingTableMissing = false } = {}) {
  const shares = new Map();
  const directory = new Map();
  const invites = new Map();
  const profiles = new Map();
  const device = {
    id: "device-record", device_id: deviceId, user_id: owner, charge_session: null,
    name: "Family battery", created_at: "2026-11-01T00:00:00.000Z",
  };
  let lastSequence = 0;
  const asResult = (data) => ({ data, error: null });

  const client = {
    from(table) {
      const rows = {
        devices: [device],
        device_keys: [{ device_id: deviceId, user_id: owner, key_hash: deviceKeyHash }],
        device_shares: [...shares].map(([uid, permission]) => ({
          device_id: deviceId, recipient_uid: uid, can_control_charger: permission,
        })),
        device_share_directory: [...directory.values()],
        device_share_invitations: [...invites.values()],
        account_profiles: [...profiles.values()],
      }[table];
      assert.ok(rows, `Unexpected table ${table}`);
      const predicates = [];
      let inserted;
      let changes;
      let cap = rows.length;
      const matches = () => rows.filter((row) => predicates.every((predicate) => predicate(row))).slice(0, cap);

      return {
        select() { return this; },
        eq(key, value) { predicates.push((row) => row[key] === value); return this; },
        neq(key, value) { predicates.push((row) => row[key] !== value); return this; },
        gt(key, value) { predicates.push((row) => row[key] > value); return this; },
        limit(value) { cap = value; return this; },
        order() { return this; },
        then(resolve) {
          const result = table === "device_shares" && sharingTableMissing
            ? { data: null, error: { code: "PGRST205" } }
            : asResult(matches());
          return Promise.resolve(result).then(resolve);
        },
        update(values) { changes = values; return this; },
        maybeSingle() {
          const row = matches()[0] ?? null;
          if (row && changes) Object.assign(row, changes);
          return asResult(row);
        },
        single() { return asResult(inserted); },
        upsert(row) {
          if (table === "account_profiles") {
            profiles.set(row.uid, row);
            return asResult(null);
          }
          if (table === "device_keys") {
            assert.equal(row.device_id, deviceId);
            assert.equal(row.user_id, owner);
            assert.match(row.key_hash, /^[0-9a-f]{64}$/);
            return asResult(null);
          }
          if (row.opted_out) {
            assert.equal(row.email_hash, null);
            assert.equal(row.phone_hash, null);
          } else {
            assert.ok(row.email_hash === null || /^[0-9a-f]{64}$/.test(row.email_hash));
            assert.ok(row.phone_hash === null || /^[0-9a-f]{64}$/.test(row.phone_hash));
            assert.ok(row.email_hash || row.phone_hash);
          }
          directory.set(row.uid, row);
          return asResult(null);
        },
        insert(row) {
          assert.equal(table, "device_share_invitations");
          inserted = { ...row, id: randomUUID(), state: "draft", devices: { name: device.name } };
          invites.set(inserted.id, inserted);
          return this;
        },
      };
    },
    rpc(name, args) {
      if (name === "evwatch_store_ble_sample") {
        assert.equal(args.p_device_id, deviceId);
        assert.equal(args.p_user_id, owner);
        // Ownership is checked by user ID; a signed envelope is verified before this call.
        assert.equal(args.p_key_hash, undefined);
        if (args.p_sequence <= lastSequence) return asResult(false);
        lastSequence = args.p_sequence;
        device.latest_ble_sensor_snapshot = args.p_sample;
        return asResult(true);
      }
      if (name === "consume_device_share_lookup") return asResult(args.p_uid === owner);
      if (name === "confirm_device_share_invitation") {
        const invite = invites.get(args.p_id);
        if (!invite || invite.sender_uid !== args.p_uid || invite.state !== "draft") return asResult(false);
        invite.state = "pending";
        invite.can_control_charger = args.p_control;
        invite.expires_at = "2099-01-01T00:00:00.000Z";
        return asResult(true);
      }
      if (name === "respond_device_share_invitation") {
        const invite = invites.get(args.p_id);
        if (!invite || invite.recipient_uid !== args.p_uid || invite.state !== "pending") return asResult(false);
        invite.state = args.p_accept ? "accepted" : "declined";
        if (args.p_accept) shares.set(args.p_uid, invite.can_control_charger);
        return asResult(true);
      }
      assert.equal(args.p_device_id, deviceId);
      if (name === "set_device_share") {
        if (args.p_owner_uid !== owner) return asResult(false);
        if (args.p_can_control === null) shares.delete(args.p_recipient_uid);
        else {
          if (!shares.has(args.p_recipient_uid) || (args.p_can_control && !shares.get(args.p_recipient_uid))) {
            return asResult(false);
          }
          shares.set(args.p_recipient_uid, args.p_can_control);
        }
        return asResult(true);
      }
      assert.equal(name, "set_device_charging");
      assert.equal(args.p_command_session, null);
      const allowed = args.p_uid === owner || shares.get(args.p_uid) === true;
      return { select: () => ({ maybeSingle: () => asResult(allowed ? device : null) }) };
    },
  };

  let handler;
  const source = readFileSync(new URL("../functions/app-api/index.ts", import.meta.url), "utf8");
  runInNewContext(stripTypeScriptTypes(source.replace(/^import .*;$/gm, "")), {
    URL,
    Response,
    TextEncoder,
    crypto: globalThis.crypto,
    Deno: {
      serve: (callback) => { handler = callback; },
      env: { get: (name) => name === "DEVICE_SHARE_LOOKUP_SECRET" ? "test-only-secret".repeat(3) : undefined },
    },
    createClient: () => client,
    createRemoteJWKSet: () => ({}),
    jwtVerify: async (token) => ({
      payload: token === recipient ? {
        sub: recipient, name: "Family member", email: "relative@example.test",
        email_verified: true, phone_number: "+84912345678",
      } : token === outsider ? { sub: token, name: "No verified contact" } : { sub: token },
    }),
  });

  return (action, uid, body) => handler(new Request(
    `https://example.test/app-api?action=${action}&deviceId=${deviceId}`, {
      method: body ? "POST" : "GET",
      headers: { "X-Firebase-Token": uid },
      body: body ? JSON.stringify({ ...body, deviceId }) : undefined,
    },
  ));
}

test("the claim returns the owner record and the owner can list it before sharing is set up", async () => {
  const request = fixture({ sharingTableMissing: true });
  const claim = await request("claim", owner, { name: "Kitchen battery" });
  assert.equal(claim.status, 200);
  const paired = await claim.json();
  assert.equal(paired.deviceId, deviceId);
  assert.equal(paired.id, "device-record");
  assert.equal(paired.createdAt, "2026-11-01T00:00:00.000Z");
  assert.match(paired.deviceKey, /^[0-9a-f]{64}$/);

  const list = await request("devices", owner);
  assert.equal(list.status, 200);
  const [listed] = (await list.json()).devices;
  assert.equal(listed.id, paired.id);
  assert.equal(listed.name, paired.name);
  assert.equal(listed.user_id, owner);
  assert.deepEqual((await (await request("devices", outsider)).json()).devices, []);
});

test("issuing an Add Wi-Fi ticket verifies the owner and signs the exact challenge and SSID", async () => {
  const request = fixture();
  const challenge = "1".repeat(32);
  const ssid = " Home ";
  assert.equal((await request("wifi-add-ticket", outsider, { challenge, ssid })).status, 404);
  const response = await request("wifi-add-ticket", owner, { challenge, ssid });
  assert.equal(response.status, 200);
  const { ticket } = await response.json();
  assert.equal(ticket, createHmac("sha256", deviceKeyHash)
    .update(`evwatch-wifi-add-v1:${challenge}:${ssid}`).digest("hex"));
});

test("accepts signed partial BLE data and acknowledges duplicates without implying a relay connection", async () => {
  const request = fixture();
  const payload = `{ "deviceId":"${deviceId}", "seq":1, "mq135":640 }`;
  const mac = createHmac("sha256", deviceKeyHash).update("evwatch-ble-telemetry-v1:" + payload).digest("hex");
  assert.equal((await request("ble-telemetry", owner, { payload: payload.trimEnd() + " ", mac })).status, 403);
  assert.deepEqual(await (await request("ble-telemetry", owner, { payload, mac })).json(), { ok: true, stored: true });
  assert.deepEqual(await (await request("ble-telemetry", owner, { payload, mac })).json(), { ok: true, stored: false });
  const result = await (await request("charging", owner)).json();
  assert.equal(result.session, null);
  assert.equal(result.reportedOn, null);
  assert.equal(result.ready, false);
  assert.equal(result.sensorSnapshot.source, "ble");
  assert.equal(result.sensorSnapshot.timestampSource, "server");
  assert.equal(result.sensorSnapshot.mq135, 640);
  assert.equal(result.sensorSnapshot.temp, undefined);
});

test("the owner's phone can forward unsigned readings without gaining relay authority", async () => {
  const request = fixture();
  const payload = JSON.stringify({ deviceId, seq: 1, t: 0, mq135: 510, ready: true, reportedOn: true });
  assert.equal((await request("ble-telemetry", outsider, { payload })).status, 404);
  assert.equal((await request("ble-telemetry", owner, { payload, mac: null })).status, 400);
  assert.deepEqual(await (await request("ble-telemetry", owner, { payload })).json(), { ok: true, stored: true });
  assert.deepEqual(await (await request("ble-telemetry", owner, { payload })).json(), { ok: true, stored: false });
  const state = await (await request("charging", owner)).json();
  assert.equal(state.sensorSnapshot.mq135, 510);
  assert.equal(state.sensorSnapshot.timestampSource, "server");
  assert.equal(state.session, null);
  assert.equal(state.ready, false);
  assert.equal(state.reportedOn, null);
});

test("discovery explains which account requirement is missing", async () => {
  const request = fixture();
  const enable = { enabled: true };
  const noName = await request("share-discovery", owner, enable);
  assert.equal(noName.status, 400);
  assert.equal((await noName.json()).code, "VERIFIED_CONTACT_REQUIRED");

  const noContact = await request("share-discovery", outsider, enable);
  assert.equal(noContact.status, 400);
  assert.equal((await noContact.json()).code, "VERIFIED_CONTACT_REQUIRED");
});

test("only the matched recipient can accept, and access begins after acceptance", async () => {
  const request = fixture();
  const contact = { contact: "Relative@Example.Test" };
  const missing = await (await request("share-recipient", owner, contact)).json();
  assert.equal(missing.found, false);
  assert.equal(missing.recipient, null);
  assert.match(missing.hint, /sign in to EVWatch/);
  assert.equal((await request("share-discovery", recipient, { enabled: true })).status, 200);
  assert.equal((await request("share-recipient", outsider, contact)).status, 403);
  const match = await (await request("share-recipient", owner, contact)).json();
  assert.deepEqual(Object.keys(match).sort(), ["id", "name", "recipient"]);
  assert.deepEqual(match.recipient, { uid: match.id, name: match.name });
  assert.equal(match.name, "Family member");

  const inbox = async (uid) => (await (await request("device-invitations", uid)).json()).invitations;
  const respond = (uid, id, operation, extra) => request("device-invitations", uid, { id, operation, ...extra });
  assert.deepEqual(await inbox(recipient), []);
  assert.equal((await respond(recipient, match.id, "accept")).status, 409);
  assert.equal((await request("device-shares", owner, { recipientUid: recipient, canControlCharger: true })).status, 403);
  assert.equal((await respond(outsider, match.id, "send", { canControlCharger: true })).status, 409);
  assert.equal((await respond(owner, match.id, "send", { canControlCharger: true })).status, 200);
  assert.deepEqual(await inbox(outsider), []);
  assert.equal((await inbox(recipient))[0].id, match.id);
  assert.equal((await request("charging", recipient)).status, 403);
  assert.equal((await respond(outsider, match.id, "accept")).status, 409);
  assert.equal((await respond(recipient, match.id, "decline")).status, 200);
  assert.equal((await request("charging", recipient)).status, 403);

  const phone = await (await request("share-recipient", owner, { contact: "+84912345678" })).json();
  assert.equal(phone.name, match.name);
  assert.equal((await respond(owner, phone.id, "send", { canControlCharger: false })).status, 200);
  assert.equal((await respond(recipient, phone.id, "accept", { canControlCharger: true })).status, 200);
  assert.equal((await request("charging", recipient)).status, 200);
  assert.equal((await request("charging", recipient, { enabled: false })).status, 409);

  const upgrade = await (await request("share-recipient", owner, contact)).json();
  assert.equal((await respond(owner, upgrade.id, "send", { canControlCharger: true })).status, 200);
  assert.equal((await respond(recipient, upgrade.id, "accept")).status, 200);
  assert.equal((await request("charging", recipient, { enabled: false })).status, 200);
  assert.equal((await request("device-shares", owner, { recipientUid: recipient, canControlCharger: null })).status, 200);
  assert.equal((await request("charging", recipient)).status, 403);
});

test("the website can send, accept, and cancel invites without using the recipient's account ID", async () => {
  const request = fixture();
  await request("share-discovery", recipient, { enabled: true });
  const lookup = async () =>
    (await (await request("share-recipient", owner, { contact: "relative@example.test" })).json()).recipient;
  const confirm = (draft, uid = owner) => request("device-shares", uid, {
    recipientUid: draft.uid, canControlCharger: false,
  });
  const inbox = async (uid) => (await (await request("share-requests", uid)).json()).requests;

  const draft = await lookup();
  assert.notEqual(draft.uid, recipient);
  assert.equal((await confirm(draft, outsider)).status, 403);
  assert.equal((await confirm(draft)).status, 200);
  assert.deepEqual(await inbox(outsider), []);
  assert.deepEqual(await inbox(recipient), [{
    id: draft.uid, device_name: "Family battery", can_control_charger: false,
  }]);
  assert.equal((await request("charging", recipient)).status, 403);

  const pending = (await (await request("device-shares", owner)).json()).pending;
  assert.equal(pending[0].recipient_uid, draft.uid);
  assert.equal((await request("cancel-share-request", outsider, { recipientUid: draft.uid })).status, 409);
  assert.equal((await request("cancel-share-request", owner, { recipientUid: draft.uid })).status, 200);
  assert.deepEqual(await inbox(recipient), []);

  const next = await lookup();
  assert.equal((await confirm(next)).status, 200);
  assert.equal((await request("share-requests", outsider, { requestId: next.uid, accept: true })).status, 409);
  assert.equal((await request("share-requests", recipient, { requestId: next.uid, accept: true })).status, 200);
  assert.equal((await request("charging", recipient)).status, 200);
  assert.equal((await request("charging", recipient, { enabled: false })).status, 409);
});


test("signed-in accounts are findable by local phone formats until they opt out", async () => {
  const request = fixture();
  // Loading the device list is enough to become findable; no discovery toggle is needed.
  assert.equal((await request("devices", recipient)).status, 200);
  assert.equal((await (await request("share-discovery", recipient)).json()).enabled, true);
  for (const typed of ["0912 345 678", "84912345678", "+84 0912-345-678", "(+84) 912.345.678", "0084912345678"]) {
    const found = await (await request("share-recipient", owner, { contact: typed })).json();
    assert.equal(found.name, "Family member", typed);
  }
  assert.equal((await request("share-recipient", owner, { contact: "12ab" })).status, 400);

  assert.equal((await request("share-discovery", recipient, { enabled: false })).status, 200);
  assert.equal((await request("devices", recipient)).status, 200);
  assert.equal((await (await request("share-discovery", recipient)).json()).enabled, false);
  assert.equal((await (await request("share-recipient", owner, { contact: "0912345678" })).json()).found, false);
  assert.equal((await request("share-discovery", recipient, { enabled: true })).status, 200);
  assert.equal((await (await request("share-recipient", owner, { contact: "0912345678" })).json()).found, undefined);
});

test("a typed phone number (no SMS) makes the account findable, and each number has one owner", async () => {
  const request = fixture();
  // The outsider has a name but no verified email or phone in their token.
  assert.equal((await (await request("profile", outsider)).json()).phone, null);
  assert.equal((await request("profile", outsider, { phone: "12ab" })).status, 400);
  const saved = await request("profile", outsider, { phone: "0987 654 321" });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).phone, "+84987654321");
  assert.equal((await (await request("profile", outsider)).json()).phone, "+84987654321");
  const found = await (await request("share-recipient", owner, { contact: "0987654321" })).json();
  assert.equal(found.name, "No verified contact");
  const taken = await request("profile", recipient, { phone: "+84 987 654 321" });
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).code, "PHONE_IN_USE");
});
