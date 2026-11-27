const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_1";
const BOB_UID = "bob_uid_2";
const DEVICE_ID = "BatterySafe-A1B2";
const HOUR_ID = "2026112607";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

async function seedAliceTelemetry() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .set({
        name: "Pin xe dien #1",
        createdAt: new Date(Date.now() - 60000),
      });

    await db
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .doc(HOUR_ID)
      .set({
        start: 1795676400,
        expireAt: new Date(Date.now() + 86400000),
        readings: {
          "1795676410": [28.4, 33.2, 185, 240, 1],
        },
      });

    await db.collection("deviceKeys").doc(DEVICE_ID).set({
      ownerUid: ALICE_UID,
      keyHash: "deadbeef",
      createdAt: new Date(Date.now() - 60000),
    });
  });
}

test("Unauthenticated users cannot read or write any collection", async () => {
  await seedAliceTelemetry();
  const unauthDb = testEnv.unauthenticatedContext().firestore();

  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("devices").get(),
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .doc(HOUR_ID)
      .get(),
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc("new_dev")
      .set({ name: "Hack", createdAt: new Date() }),
  );
  await assertFails(unauthDb.collection("deviceKeys").doc(DEVICE_ID).get());
});

test("Authenticated owner can list and get their own devices and hour buckets", async () => {
  await seedAliceTelemetry();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .orderBy("createdAt", "asc")
      .get(),
  );

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .get(),
  );

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .doc(HOUR_ID)
      .get(),
  );

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .where("start", ">=", 1795670000)
      .orderBy("start", "asc")
      .get(),
  );
});

test("Authenticated owner cannot write directly from client SDKs (Cloud Functions only)", async () => {
  await seedAliceTelemetry();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();

  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc("client_write_dev")
      .set({ name: "Bypass", createdAt: new Date() }),
  );

  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .delete(),
  );

  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .doc(HOUR_ID)
      .update({ start: 0 }),
  );

  await assertFails(aliceDb.collection("deviceKeys").doc(DEVICE_ID).get());
});

test("Cross-user isolation: Bob cannot read Alice's devices or hours", async () => {
  await seedAliceTelemetry();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("devices").get(),
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .get(),
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("devices")
      .doc(DEVICE_ID)
      .collection("hours")
      .where("start", ">=", 0)
      .get(),
  );
});
