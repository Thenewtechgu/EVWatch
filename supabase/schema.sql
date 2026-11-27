-- EVWatch Supabase Postgres Schema, Indexes, RLS, Chart RPC & 14-day Retention
-- Run this once in Supabase Dashboard -> SQL Editor

create extension if not exists pgcrypto;

-- 1. Paired devices (owned by a Firebase Auth user UID)
create table if not exists public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  device_id text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_devices_user_id on public.devices (user_id, created_at asc);

-- Charging control: the device reports its boot session and output state separately
-- from the owner's request to enable charging for that session.
alter table public.devices
  add column if not exists charge_session text,
  add column if not exists charge_reported_on boolean,
  add column if not exists charge_ready boolean,
  add column if not exists charge_reported_at timestamptz,
  add column if not exists charge_enabled_session text,
  add column if not exists latest_sensor_snapshot jsonb;

-- 2. Per-device SHA-256 API key hashes (never exposed to clients)
create table if not exists public.device_keys (
  device_id text primary key references public.devices (device_id) on delete cascade,
  user_id text not null,
  key_hash text not null,
  created_at timestamptz not null default now()
);

-- 3. Sensor telemetry readings (one row per 10s packet from ESP32)
create table if not exists public.readings (
  id bigserial primary key,
  device_id text not null references public.devices (device_id) on delete cascade,
  ts timestamptz not null,
  r_temp double precision not null,
  temp double precision not null,
  mq135 double precision not null,
  tvocs double precision not null,
  status smallint not null check (status in (1, 2, 3)),
  voltage double precision null,
  current double precision null,
  health double precision null,
  unique (device_id, ts)
);

create index if not exists idx_readings_device_ts
  on public.readings (device_id, ts desc);

-- 4. Strict Row Level Security (only Edge Functions using service_role write/query after verifying Firebase ID token or X-API-Key)
alter table public.devices enable row level security;
alter table public.device_keys enable row level security;
alter table public.readings enable row level security;

revoke all on public.devices from anon, authenticated;
revoke all on public.device_keys from anon, authenticated;
revoke all on public.readings from anon, authenticated;

-- 5. Server-side chart aggregation & downsampling RPC
--    hour:      last 60 min (downsampled to <= ~120 points)
--    day:       last 24 hours, 1 point per hour (average)
--    week:      last 7 days, 1 point per day (average)
--    two_weeks: last 14 days, 1 point per day (average)
create or replace function public.get_chart_readings(
  p_device_id text,
  p_range text
)
returns table (
  ts_epoch bigint,
  r_temp double precision,
  temp double precision,
  mq135 double precision,
  tvocs double precision,
  status integer,
  voltage double precision,
  current double precision,
  health double precision
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_range = 'hour' then
    return query
    with raw as (
      select
        extract(epoch from r.ts)::bigint as ts_epoch,
        r.r_temp,
        r.temp,
        r.mq135,
        r.tvocs,
        r.status::integer as status,
        r.voltage,
        r.current,
        r.health,
        row_number() over (order by r.ts asc) as rn,
        count(*) over () as total_cnt
      from public.readings r
      where r.device_id = p_device_id
        and r.ts >= now() - interval '60 minutes'
    )
    select
      raw.ts_epoch,
      raw.r_temp,
      raw.temp,
      raw.mq135,
      raw.tvocs,
      raw.status,
      raw.voltage,
      raw.current,
      raw.health
    from raw
    where raw.total_cnt <= 120
       or ((raw.rn - 1) % greatest(1, ceil(raw.total_cnt::numeric / 120)::int) = 0)
       or raw.rn = raw.total_cnt
    order by raw.ts_epoch asc;

  elsif p_range = 'day' then
    return query
    select
      extract(epoch from date_trunc('hour', r.ts))::bigint as ts_epoch,
      avg(r.r_temp) as r_temp,
      avg(r.temp) as temp,
      avg(r.mq135) as mq135,
      avg(r.tvocs) as tvocs,
      max(r.status)::integer as status,
      avg(r.voltage) as voltage,
      avg(r.current) as current,
      avg(r.health) as health
    from public.readings r
    where r.device_id = p_device_id
      and r.ts >= now() - interval '24 hours'
    group by date_trunc('hour', r.ts)
    order by ts_epoch asc;

  elsif p_range = 'week' then
    return query
    select
      extract(epoch from date_trunc('day', r.ts))::bigint as ts_epoch,
      avg(r.r_temp) as r_temp,
      avg(r.temp) as temp,
      avg(r.mq135) as mq135,
      avg(r.tvocs) as tvocs,
      max(r.status)::integer as status,
      avg(r.voltage) as voltage,
      avg(r.current) as current,
      avg(r.health) as health
    from public.readings r
    where r.device_id = p_device_id
      and r.ts >= now() - interval '7 days'
    group by date_trunc('day', r.ts)
    order by ts_epoch asc;

  else
    return query
    select
      extract(epoch from date_trunc('day', r.ts))::bigint as ts_epoch,
      avg(r.r_temp) as r_temp,
      avg(r.temp) as temp,
      avg(r.mq135) as mq135,
      avg(r.tvocs) as tvocs,
      max(r.status)::integer as status,
      avg(r.voltage) as voltage,
      avg(r.current) as current,
      avg(r.health) as health
    from public.readings r
    where r.device_id = p_device_id
      and r.ts >= now() - interval '14 days'
    group by date_trunc('day', r.ts)
    order by ts_epoch asc;
  end if;
end;
$$;

revoke all on function public.get_chart_readings(text, text) from anon, authenticated;

-- 6. Daily 14-day retention cleanup via pg_cron (if available on project)
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule('evwatch-prune-readings-14d')
  where exists (select 1 from cron.job where jobname = 'evwatch-prune-readings-14d');

  perform cron.schedule(
    'evwatch-prune-readings-14d',
    '15 3 * * *',
    $job$delete from public.readings where ts < now() - interval '14 days';$job$
  );
exception
  when others then
    raise notice 'pg_cron not enabled on this database: %', sqlerrm;
end $$;
