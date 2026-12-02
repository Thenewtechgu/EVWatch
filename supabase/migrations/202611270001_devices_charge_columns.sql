-- Safe to re-run. Relay/charging columns that schema.sql adds but no earlier migration did;
-- the live project was created from an older schema and may lack them.
alter table public.devices
  add column if not exists charge_session text,
  add column if not exists charge_reported_on boolean,
  add column if not exists charge_commanded_on boolean,
  add column if not exists charge_relay_fault boolean,
  add column if not exists charge_ready boolean,
  add column if not exists charge_reported_at timestamptz,
  add column if not exists charge_enabled_session text,
  add column if not exists latest_sensor_snapshot jsonb;
