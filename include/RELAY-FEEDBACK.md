# EVWatch relay contact feedback

The ESP32-S3 configuration drives the active-low relay module on GPIO13. LOW commands the coil on and HIGH commands it off. GPIO16 is currently a cutoff-only migration pin because older firmware used it for the relay. It is forced inactive and is never energized by a new ON lease. Remove the old wire and set `EVWATCH_RELAY_LEGACY_PIN` to `-1` only after GPIO16 reads HIGH while the relay is disconnected. The current configuration has both feedback pins set to `-1` in [EvWatchConfig.h](../src/EvWatchConfig.h) and no documented contact feedback connection. The firmware reports an unknown contact, publishes the output command separately, and inhibits remote ON until it can confirm the contact is open. The deployment still needs a relay input stage that switches reliably with ESP32 3.3 V logic. Check the relay module's input thresholds and use a compatible transistor or isolation interface if required.

## Hardware change

Use a mechanically linked, isolated feedback assembly whose manufacturer specifies how it indicates the state of the controlled contacts, including a stuck or welded contact. A coil indicator does not verify the load contact. Use two free GPIOs verified against the actual board wiring. Set `EVWATCH_RELAY_FEEDBACK_CLOSED_PIN` and `EVWATCH_RELAY_FEEDBACK_OPEN_PIN` after installation. The exact GPIO assignments are pending hardware selection.

Wire the isolated dry-contact common to ESP32 GND on the low-voltage side. The firmware enables pull-ups on both GPIOs. The feedback assembly must provide these levels at the ESP32.

| Closed GPIO | Open GPIO | Physical contact |
| --- | --- | --- |
| LOW | HIGH | Closed |
| HIGH | LOW | Open |
| HIGH | HIGH | Unknown |
| LOW | LOW | Unknown |

Keep the feedback wiring isolated from the switched circuit. Mains-side changes require qualified installation. For the fixture below, use an independent low-voltage continuity indicator on the actual switched contact.

A position requires 50 ms of stable feedback. A configured relay that fails to confirm the requested position within 500 ms latches a fault and drives GPIO13 high. A stuck contact can still be physically closed after the output is de-energized. Correct the cause before restarting the ESP32 to clear the fault.

## Command priority

With the device safety checks satisfied and a verified open contact, an authorized app or web request can start charging. A hardware warning or critical alert de-energizes the output and cancels the current authorization. A critical alert latches the cutoff. Clear a recoverable latch locally with Serial `green` once the sensor readings are safe. A fresh app or web request is then required.

A valid SGP30 reading above 3,000 ppb that rises faster than 1,000 ppb/s trips the same latched cutoff. Firmware uses consecutive valid readings and their elapsed milliseconds. Warm-up, failed reads, and gaps longer than 15 seconds reset the comparison. On an isolated fixture, validate this trip with simulated readings and check COM–NO continuity independently.

Device owners can open **Manage device access** to see shared users, downgrade charger control, or revoke access. Revoking or downgrading a user cancels a lease they requested. The board receives the cancellation at its next successful heartbeat or de-energizes when the last lease expires.

## Rollout and verification

Apply the Supabase migrations through `20261202000300_revoke_shared_relay_leases.sql` and deploy `ingest` and `app-api`. Update the Android and web clients. The firmware obtains a short ON lease through its device-authenticated heartbeat. OFF revokes the lease and de-energizes the output when the board receives the response. If communication fails, the control task de-energizes the output on Wi-Fi loss or lease expiry. An energized relay that loses its lease or trips a local safety check needs fresh authorization. Serial `off` sets a local stop and `green` clears it and any recoverable cutoff. Start via the authenticated app or web control.

Use only an isolated low-voltage fixture with the charger and mains disconnected.

1. Boot with the installed feedback showing open. Check the API returns the session, `reportedOn: false` and `commandedOn: false`. If a safety check blocks startup, verify that `ready: false` is reported independently. Once ready, send ON and confirm closure on the fixture and as `reportedOn: true`. Send OFF and verify both show open.
2. Disconnect the feedback common. Verify `reportedOn: null` immediately after the change is reported and a relay fault after the confirmation timeout. With both pins disabled, verify that the API stays Unknown and ON is inhibited.
3. While ON, block ESP32-to-Supabase traffic while leaving Wi-Fi associated. Verify the output de-energizes by the end of the last lease. Restore traffic and check that the API reports open and that the old authorization does not re-energize the relay.
4. Hold the isolated closed indication through an OFF command to simulate a stuck contact. Check that GPIO13 goes HIGH, the API reports `reportedOn: true` with `relayFault: true`, and further ON requests are rejected.

Run the host feedback and lease timing checks with `c++ -std=c++11 -Iinclude test/relay_feedback_host.cpp -o /tmp/evwatch-relay-feedback-test && /tmp/evwatch-relay-feedback-test`. These checks exercise the firmware logic with simulated inputs.

## Standalone relay test

The [relay bench sketch](../tools/relay_bench/relay_bench.ino) is separate from the EVWatch firmware. On the isolated low-voltage fixture it uses the ESP32-S3 pin assignments above and a 115200-baud serial monitor. Startup, `off`, `yellow`, `red`, and `reset` drive GPIO13 HIGH. `green` energizes the coil, unless the red cutoff is latched. `reset` clears that latch with the coil still off.

With the charger and mains disconnected, check continuity across COM and NO while commanding ON and OFF. Verify COM–NO opens when the coil releases. If the ESP32 commands OFF but continuity stays present, check whether the load was on NC, whether the module reliably releases with the ESP32's HIGH level, and whether the relay has stuck contacts. Use the independently measured contact position to verify the fixture.
