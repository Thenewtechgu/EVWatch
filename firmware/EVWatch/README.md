# EVWatch firmware

Open `EVWatch.ino` in Arduino IDE. Use the matching ESP32-S3 or ESP32-C3 board with the Arduino ESP32 core, NimBLE-Arduino 2.x, ArduinoJson 7, Adafruit MLX90614, and Adafruit SGP30.

Copy `EvWatchConfig.h.example` to `EvWatchConfig.h`. Set the trusted root CA PEM for the configured Supabase HTTPS host. HTTPS requests stay disabled until a root CA is supplied and the ESP32 has synchronized its clock. Set the optional active-low relay, buzzer, and indicator pins for the specific board. The sketch rejects GPIO assignments that overlap with its sensor, button, or onboard LED pins. All external outputs are disabled by default.

Test on an isolated low-voltage fixture before connecting a charger. The dashboard reports the ESP32's output state. Verifying actual charging current or relay contact position requires separate feedback hardware. Keep the charger's independent electrical protection in place.

## Connect the backend

For an existing Supabase installation, run the charging `alter table public.devices` block from `supabase/schema.sql` in the Supabase SQL Editor. From the EVWatch repository root, run:

```sh
npx --yes supabase functions deploy app-api --project-ref wmzdkwdzdmliknvpznuw --no-verify-jwt
npx --yes supabase functions deploy ingest --project-ref wmzdkwdzdmliknvpznuw --no-verify-jwt
```

Re-pair in the Android app if this ESP32 was provisioned with a key from the old Firebase ingest endpoint. Use a short press on the setup button to reopen provisioning.

A start request stays on until the owner turns it off, a local cutoff trips, or the ESP32 loses its control connection. The request belongs to the current ESP32 session, and the ESP32 renews a short connection lease while the request is active. It starts off. If a lease expires while the output is on, the ESP32 turns it off and requires a new phone request. A sensor cutoff or the serial red command latches the output off until a local reboot, which also requires a new phone request.

A short press on the firmware's setup button opens Bluetooth provisioning for five minutes. Holding it for three seconds while EVWatch is running clears the saved Wi-Fi and device pairing credentials and reboots into Bluetooth setup. To do the same from Serial Monitor, send `reset saved`. The cloud device record stays in place.

Serial at 115200 accepts `green`, `yellow`, `red`, and `auto`. Green checks the green indicator. Yellow checks the yellow indicator and pulsing buzzer. Red latches the output off and sounds the continuous alarm. Green and auto cannot clear a red latch or turn charging on.

Serial logs show startup, I²C sensor initialization, one sensor sample per second, and a status line every five seconds for Wi-Fi, clock sync, provisioning, lease, relay, and cutoff.

Bluetooth setup starts automatically without usable saved credentials or after 20 seconds offline with saved credentials. Automatic Bluetooth setup stays open while waiting for valid credentials. Open **Connect Device** in the app and select the advertised EVWatch device. The firmware attempts telemetry uploads and control heartbeats once per second while connected. Slow requests can delay subsequent sends.
