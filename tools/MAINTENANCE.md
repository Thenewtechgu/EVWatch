# EVWatch Wi-Fi maintenance

Flash the updated firmware over USB once. On a fresh checkout, run `python3 tools/maintenance.py init` before that USB upload. Keep the generated local password file. The build disables maintenance if the file is absent, and Git ignores it.

Connect the ESP32 and computer to the same trusted Wi-Fi network. Once EVWatch connects, the wireless console starts automatically and the board announces itself as `evwatch.local`.

From the PlatformIO project folder:

```sh
python3 tools/maintenance.py find
python3 tools/maintenance.py monitor
python3 tools/maintenance.py upload
```

`find` prints the IP address. The other commands use the local name by default. If local name resolution is unavailable or you have multiple boards, pass the board's IP explicitly. The USB `[MAINTENANCE]` log and the router's DHCP client list show its IP.

The monitor is read-only. Send Serial commands through USB. Viewing logs leaves charging and Supabase polling available.

OTA is available automatically while Wi-Fi is connected, the relay is commanded off, no charging lease is active, and feedback does not indicate closed contacts. Keep the charger disconnected for firmware testing. When an authenticated upload begins, the ESP32 revokes its previous charging session and keeps the relay command off. Supabase polling pauses during transfer. A successful upload reboots the ESP32, after which the console comes back automatically on Wi-Fi.

After installing a numbered cloud release, use the local uploader’s `--version` option with the installed version or a higher number. The helper builds for ESP32-S3, then uses the ArduinoOTA uploader installed with PlatformIO. If uploads fail to connect, check that both peers can reach each other and the host firewall permits the uploader's incoming TCP connection.

ArduinoOTA and the wireless monitor authenticate with the local password. Their traffic is unencrypted. Use a trusted LAN and keep TCP 2323 and UDP 3232 off the public internet.

## Cloud logs and signed OTA

The ESP32 makes outbound HTTPS requests to the existing Supabase project. The laptop can use a different network. No LAN gateway or inbound forwarding is needed for the cloud commands.

### Deploy the backend

1. Run [the cloud migration](../supabase/migrations/20261130000100_cloud_maintenance.sql) in the Supabase SQL Editor for project `wmzdkwdzdmliknvpznuw`. It creates private tables, a private firmware bucket, and an hourly cleanup job. Logs are visible for 24 hours and deleted on the next cleanup run.
2. From the Desktop ESP32 project, deploy both functions:

   ```sh
   npx --yes supabase functions deploy ingest --remote=wmzdkwdzdmliknvpznuw --use-api --no-verify-jwt
   npx --yes supabase functions deploy app-api --remote=wmzdkwdzdmliknvpznuw --use-api --no-verify-jwt
   ```

The functions enforce device key or Firebase owner authentication. Initial time sync can use a nonce-bound proof over HTTPS when NTP is blocked. The time probe sends no credentials, checks the TLS chain and host, and validates certificate dates against the authenticated time. Supabase service-role credentials stay in the Edge Functions.

### Enroll the signing key and first firmware

Run this once from the ESP32 checkout. Keep the private key outside Git and retain a secure backup. Only its public key goes into the firmware.

```sh
python3 tools/maintenance.py cloud keygen --key ../evwatch-ota-signing.pem
~/.platformio/penv/bin/pio run -e esp32-s3-devkitc-1 -t upload
```

Install the isolated relay feedback described in [Relay contact feedback](../include/RELAY-FEEDBACK.md) before trying cloud OTA. A board with unknown contact feedback can send logs and version reports, but it cannot install a cloud update.

### Use from another network

```sh
python3 tools/maintenance.py cloud logs EVWatch-13E594 --follow
python3 tools/maintenance.py cloud status EVWatch-13E594
python3 tools/maintenance.py cloud publish EVWatch-13E594 2 --key ../evwatch-ota-signing.pem
```

The commands prompt for the Firebase owner email and password. For an account without an email/password sign-in, add `--token` immediately after `cloud` and paste a Firebase **ID token** at the private prompt. The tool can read the local Android `google-services.json` for the Firebase Web API key, or use `EVWATCH_FIREBASE_WEB_API_KEY`.

The log mirror includes boot, sensor and Teleplot lines, Wi-Fi, server replies by HTTP status, relay changes, faults and OTA messages. It sends at most one 4 KiB batch per ten seconds from a 16 KiB buffer. Saturation drops new bytes and later reports the dropped byte count. USB and LAN monitor output continue independently. The cloud mirror covers EVWatch console output. ESP ROM and Arduino core messages written directly to UART remain USB-only.

`publish` builds for the ESP32-S3-N16R8, signs a manifest bound to that device, board, version, image size and SHA-256, then uploads to a private bucket. Use a higher version for each release, including after a rejected or failed attempt. The device checks for releases every 15 seconds. It verifies the signature before writing the inactive OTA slot, verifies the complete image digest and embedded board/version before selecting that slot, and keeps the relay off during the transfer.

`status` reports the most recent installed version, target version, update result and report time. The partition table has two 6.25 MiB OTA slots and OTA metadata. The installed framework build has rollback enabled. New firmware does a local boot check before marking the image valid. Confirm actual rollback on the board because its bootloader came from a USB flash. USB firmware recovery remains available.

An interrupted or failed transfer leaves the previous image active and persistently inhibits charging. A rollback also inhibits charging. After investigation, send `ota recover` over USB with the contact confirmed open. Charging still needs a fresh authorization. A successful update also starts a new charging session. Keep the charger disconnected for all updates and use the controls only on the isolated fixture. The relay driver must default to off electrically while the ESP32 resets or its GPIO is high-impedance. Software cannot establish that behavior on its own.

### Cross-network fixture test

1. Put the ESP32 on one hotspot and the laptop on another. Bring up `cloud logs` and verify sensor, heartbeat and relay logs. Check `cloud status` reports version 1.
2. With verified open feedback and no lease, publish version 2. Check that status reports `downloading`, then `installed` and version 2. Verify the relay is off and the earlier session cannot authorize it.
3. On a test device, publish a deliberately invalid signature at a higher version. Expect `rejected` with the installed version unchanged.
4. On a later valid update, disconnect the device hotspot during download. Reconnect and check status reports `failed`, the previous version remains active, and charging stays inhibited across reboot.
5. On a fixture with a verified compatible bootloader, interrupt a new image before its boot confirmation. Check that the prior slot boots, status reports `rolled_back`, and charging remains inhibited.
