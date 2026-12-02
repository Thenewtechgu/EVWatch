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
  add column if not exists charge_commanded_on boolean,
  add column if not exists charge_relay_fault boolean,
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

alter table public.readings
  alter column r_temp drop not null,
  alter column temp drop not null,
  alter column mq135 drop not null,
  alter column tvocs drop not null,
  alter column status drop not null;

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
  p_range text,
  p_include_partial boolean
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
      and (p_include_partial or (r.r_temp is not null and r.temp is not null
        and r.mq135 is not null and r.tvocs is not null))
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
      and (p_include_partial or (r.r_temp is not null and r.temp is not null
        and r.mq135 is not null and r.tvocs is not null))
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
      and (p_include_partial or (r.r_temp is not null and r.temp is not null
        and r.mq135 is not null and r.tvocs is not null))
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
      and (p_include_partial or (r.r_temp is not null and r.temp is not null
        and r.mq135 is not null and r.tvocs is not null))
      and r.ts >= now() - interval '14 days'
    group by date_trunc('day', r.ts)
    order by ts_epoch asc;
  end if;
end;
$$;

create or replace function public.get_chart_readings(p_device_id text, p_range text)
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
language sql
security definer
set search_path = public
as $$
  select * from public.get_chart_readings(p_device_id, p_range, false);
$$;

revoke all on function public.get_chart_readings(text, text, boolean) from public, anon, authenticated;
revoke all on function public.get_chart_readings(text, text) from public, anon, authenticated;
grant execute on function public.get_chart_readings(text, text, boolean) to service_role;
grant execute on function public.get_chart_readings(text, text) to service_role;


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
alter table public.devices
  add column if not exists latest_ble_sensor_snapshot jsonb,
  add column if not exists ble_sequence bigint not null default 0;

create or replace function public.evwatch_store_ble_sample(
  p_device_id text, p_user_id text, p_key_hash text, p_sequence bigint, p_sample jsonb
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  sample_time timestamptz := to_timestamp((p_sample->>'t')::bigint);
begin
  update public.devices d
     set ble_sequence = p_sequence,
         latest_ble_sensor_snapshot = case
           when coalesce((d.latest_ble_sensor_snapshot->>'t')::bigint, 0) <= (p_sample->>'t')::bigint
           then p_sample else d.latest_ble_sensor_snapshot end
   where d.device_id = p_device_id and d.user_id = p_user_id and d.ble_sequence < p_sequence
     and exists (
       select 1 from public.device_keys k
       where k.device_id = p_device_id and k.user_id = p_user_id and k.key_hash = p_key_hash
     );
  if not found then return false; end if;
  if p_sample ?& array['r_temp', 'temp', 'mq135', 'tvocs', 'status'] then
    insert into public.readings (device_id, ts, r_temp, temp, mq135, tvocs, status)
    values (p_device_id, sample_time, (p_sample->>'r_temp')::double precision,
      (p_sample->>'temp')::double precision, (p_sample->>'mq135')::double precision,
      (p_sample->>'tvocs')::double precision, (p_sample->>'status')::smallint)
    on conflict (device_id, ts) do nothing;
  end if;
  return true;
end;
$$;

revoke all on function public.evwatch_store_ble_sample(text, text, text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.evwatch_store_ble_sample(text, text, text, bigint, jsonb) to service_role;

create or replace function public.evwatch_store_ble_sample(
  p_device_id text, p_user_id text, p_sequence bigint, p_sample jsonb
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  sample_time timestamptz := to_timestamp((p_sample->>'t')::bigint);
begin
  update public.devices d
     set ble_sequence = p_sequence,
         latest_ble_sensor_snapshot = case
           when coalesce((d.latest_ble_sensor_snapshot->>'t')::bigint, 0) <= (p_sample->>'t')::bigint
           then p_sample else d.latest_ble_sensor_snapshot end
   where d.device_id = p_device_id and d.user_id = p_user_id and d.ble_sequence < p_sequence;
  if not found then return false; end if;
  if p_sample ?& array['r_temp', 'temp', 'mq135', 'tvocs', 'status'] then
    insert into public.readings (device_id, ts, r_temp, temp, mq135, tvocs, status)
    values (p_device_id, sample_time, (p_sample->>'r_temp')::double precision,
      (p_sample->>'temp')::double precision, (p_sample->>'mq135')::double precision,
      (p_sample->>'tvocs')::double precision, (p_sample->>'status')::smallint)
    on conflict (device_id, ts) do nothing;
  end if;
  return true;
end;
$$;

revoke all on function public.evwatch_store_ble_sample(text, text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.evwatch_store_ble_sample(text, text, bigint, jsonb) to service_role;

-- Device sharing (from supabase/migrations/202611280001 and 202611280002)
create table if not exists public.device_shares (
  device_id text not null references public.devices (device_id) on delete cascade,
  recipient_uid text not null,
  can_control_charger boolean not null default false,
  primary key (device_id, recipient_uid)
);
create index if not exists device_shares_recipient on public.device_shares (recipient_uid);
alter table public.device_shares enable row level security;
revoke all on public.device_shares from public, anon, authenticated;
grant select, insert, update, delete on public.device_shares to service_role;

create or replace function public.set_device_share(
  p_device_id text,
  p_owner_uid text,
  p_recipient_uid text,
  p_can_control boolean
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_recipient_uid = p_owner_uid then return false; end if;
  perform 1 from public.devices where device_id = p_device_id and user_id = p_owner_uid for update;
  if not found then return false; end if;

  if p_can_control is null then
    delete from public.device_shares where device_id = p_device_id and recipient_uid = p_recipient_uid;
  else
    insert into public.device_shares (device_id, recipient_uid, can_control_charger)
    values (p_device_id, p_recipient_uid, p_can_control)
    on conflict (device_id, recipient_uid)
    do update set can_control_charger = excluded.can_control_charger;
  end if;
  return true;
end;
$$;

alter table public.devices add column if not exists charge_lease_requested_by text;

create or replace function public.set_device_charging(
  p_device_id text,
  p_uid text,
  p_command_session text
)
returns setof public.devices
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.devices where device_id = p_device_id for update;
  return query update public.devices d
  set charge_enabled_session = p_command_session,
      charge_lease_requested_by = case when p_command_session is not null then p_uid end
  where d.device_id = p_device_id
    and (d.user_id = p_uid or exists (
      select 1 from public.device_shares s where s.device_id = d.device_id
        and s.recipient_uid = p_uid and s.can_control_charger
    ))
    and (p_command_session is null or (
      d.charge_session = p_command_session
      and d.charge_contact_verified is true
      and d.charge_ready is true
      and d.charge_relay_fault is false
      and d.charge_reported_on is false
      and d.charge_commanded_on is false
      and d.charge_reported_at > clock_timestamp() - interval '15 seconds'
    ))
  returning d.*;
end;
$$;

revoke all on function public.set_device_share(text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.set_device_charging(text, text, text) from public, anon, authenticated;
grant execute on function public.set_device_share(text, text, text, boolean) to service_role;
grant execute on function public.set_device_charging(text, text, text) to service_role;

create table if not exists public.device_share_directory (
  uid text primary key,
  email_hash text,
  phone_hash text,
  display_name text not null,
  expires_at timestamptz not null
);
create index if not exists device_share_directory_email on public.device_share_directory (email_hash);
create index if not exists device_share_directory_phone on public.device_share_directory (phone_hash);
alter table public.device_share_directory enable row level security;
revoke all on public.device_share_directory from public, anon, authenticated;
grant select, insert, update, delete on public.device_share_directory to service_role;

create table if not exists public.device_share_invitations (
  id uuid primary key default gen_random_uuid(),
  device_id text not null references public.devices (device_id) on delete cascade,
  sender_uid text not null,
  recipient_uid text not null,
  recipient_name text not null,
  can_control_charger boolean not null default false,
  state text not null default 'draft' check (state in ('draft', 'pending', 'accepted', 'declined', 'cancelled')),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);
create index if not exists device_share_invitations_inbox on public.device_share_invitations (recipient_uid, state, expires_at);
create index if not exists device_share_invitations_device on public.device_share_invitations (device_id, recipient_uid);
alter table public.device_share_invitations enable row level security;
revoke all on public.device_share_invitations from public, anon, authenticated;
grant select, insert, update, delete on public.device_share_invitations to service_role;

create table if not exists public.device_share_lookup_limits (
  uid text primary key,
  window_start timestamptz not null,
  attempts integer not null
);
alter table public.device_share_lookup_limits enable row level security;
revoke all on public.device_share_lookup_limits from public, anon, authenticated;
grant select, insert, update on public.device_share_lookup_limits to service_role;

create or replace function public.consume_device_share_lookup(p_uid text)
returns boolean
language sql
set search_path = ''
as $$
  with attempt as (
    insert into public.device_share_lookup_limits as bucket (uid, window_start, attempts)
    values (p_uid, now(), 1)
    on conflict (uid) do update set
      attempts = case when bucket.window_start < now() - interval '1 hour' then 1 else bucket.attempts + 1 end,
      window_start = case when bucket.window_start < now() - interval '1 hour' then now() else bucket.window_start end
    where bucket.attempts < 10 or bucket.window_start < now() - interval '1 hour'
    returning 1
  )
  select exists (select 1 from attempt);
$$;

create or replace function public.confirm_device_share_invitation(p_id uuid, p_uid text, p_control boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  invitation public.device_share_invitations;
begin
  select * into invitation from public.device_share_invitations
  where id = p_id and sender_uid = p_uid;
  if not found then return false; end if;
  perform 1 from public.devices where device_id = invitation.device_id and user_id = p_uid for update;
  if not found then return false; end if;

  update public.device_share_invitations set
    state = 'pending', can_control_charger = p_control, expires_at = now() + interval '7 days'
  where id = p_id and state = 'draft' and expires_at > now();
  if not found then return false; end if;

  update public.device_share_invitations set state = 'cancelled'
  where id <> p_id and device_id = invitation.device_id and recipient_uid = invitation.recipient_uid
    and state = 'pending';
  return true;
end;
$$;

create or replace function public.respond_device_share_invitation(p_id uuid, p_uid text, p_accept boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  invitation public.device_share_invitations;
begin
  select * into invitation from public.device_share_invitations
  where id = p_id and recipient_uid = p_uid;
  if not found then return false; end if;
  perform 1 from public.devices
  where device_id = invitation.device_id and user_id = invitation.sender_uid for update;
  if not found then return false; end if;

  update public.device_share_invitations set state = case when p_accept then 'accepted' else 'declined' end
  where id = p_id and state = 'pending' and expires_at > now()
  returning * into invitation;
  if not found then return false; end if;

  if p_accept then
    insert into public.device_shares (device_id, recipient_uid, can_control_charger)
    values (invitation.device_id, p_uid, invitation.can_control_charger)
    on conflict (device_id, recipient_uid)
    do update set can_control_charger = excluded.can_control_charger;
  end if;
  return true;
end;
$$;

-- Older clients can revoke or reduce existing access, but cannot bypass consent.
create or replace function public.set_device_share(
  p_device_id text, p_owner_uid text, p_recipient_uid text, p_can_control boolean
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_recipient_uid = p_owner_uid then return false; end if;
  perform 1 from public.devices where device_id = p_device_id and user_id = p_owner_uid for update;
  if not found then return false; end if;

  if p_can_control is null then
    update public.device_share_invitations set state = 'cancelled'
    where device_id = p_device_id and recipient_uid = p_recipient_uid and state in ('draft', 'pending');
    delete from public.device_shares where device_id = p_device_id and recipient_uid = p_recipient_uid;
    update public.devices set charge_enabled_session = null, charge_lease_requested_by = null
    where device_id = p_device_id and charge_lease_requested_by = p_recipient_uid;
    return true;
  end if;
  update public.device_shares set can_control_charger = p_can_control
  where device_id = p_device_id and recipient_uid = p_recipient_uid
    and (not p_can_control or can_control_charger);
  if not found then return false; end if;
  if not p_can_control then
    update public.devices set charge_enabled_session = null, charge_lease_requested_by = null
    where device_id = p_device_id and charge_lease_requested_by = p_recipient_uid;
    update public.device_share_invitations set state = 'cancelled'
    where device_id = p_device_id and recipient_uid = p_recipient_uid
      and (state = 'draft' or (state = 'pending' and can_control_charger));
  end if;
  return true;
end;
$$;

revoke all on function public.consume_device_share_lookup(text) from public, anon, authenticated;
revoke all on function public.confirm_device_share_invitation(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.respond_device_share_invitation(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.consume_device_share_lookup(text) to service_role;
grant execute on function public.confirm_device_share_invitation(uuid, text, boolean) to service_role;
grant execute on function public.respond_device_share_invitation(uuid, text, boolean) to service_role;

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

create or replace function public.archive_partial_sensor_snapshot()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  sample jsonb := new.latest_sensor_snapshot;
begin
  if sample is null or jsonb_typeof(sample->'t') is distinct from 'number'
     or sample->>'t' !~ '^[0-9]{1,10}$'
     or (sample->>'t')::bigint <= 0
     or (sample->>'t')::bigint > extract(epoch from clock_timestamp()) + 30
     or num_nonnulls(sample->>'r_temp', sample->>'temp', sample->>'mq135', sample->>'tvocs') not between 1 and 3
  then
    return new;
  end if;

  insert into public.readings (device_id, ts, r_temp, temp, mq135, tvocs)
  values (new.device_id, to_timestamp((sample->>'t')::bigint),
          (sample->>'r_temp')::double precision, (sample->>'temp')::double precision,
          (sample->>'mq135')::double precision, (sample->>'tvocs')::double precision)
  on conflict (device_id, ts) do nothing;

  return new;
end;
$$;

revoke all on function public.archive_partial_sensor_snapshot() from public, anon, authenticated;
grant execute on function public.archive_partial_sensor_snapshot() to service_role;

drop trigger if exists archive_partial_sensor_snapshot on public.devices;
create trigger archive_partial_sensor_snapshot
after update of latest_sensor_snapshot on public.devices
for each row when (old.latest_sensor_snapshot is distinct from new.latest_sensor_snapshot)
execute function public.archive_partial_sensor_snapshot();
