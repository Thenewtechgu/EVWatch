-- Safe to re-run. Repairs databases where the Android-repo copy of 20261130000200 was applied
-- (latest_ble_sequence) instead of this repo's (ble_sequence), which the owner BLE upload needs.
alter table public.devices
  add column if not exists latest_ble_sensor_snapshot jsonb,
  add column if not exists ble_sequence bigint not null default 0,
  -- false: firmware has no relay contact feedback and reports its commanded state.
  add column if not exists charge_contact_verified boolean;

-- Signed-in accounts are findable for sharing by default; an opt-out row keeps no contact hashes.
alter table public.device_share_directory
  add column if not exists opted_out boolean not null default false;
