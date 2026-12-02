-- Existing EVWatch device and device key tables must already be installed.
create table if not exists public.evwatch_log_batches (
  id bigint generated always as identity primary key,
  device_id text not null references public.devices(device_id) on delete cascade,
  received_at timestamptz not null default now(),
  log_text text not null check (octet_length(log_text) between 1 and 4096)
);
create index if not exists evwatch_log_device_time
  on public.evwatch_log_batches(device_id, received_at desc);
create index if not exists evwatch_log_expiry
  on public.evwatch_log_batches(received_at);

create table if not exists public.evwatch_firmware_status (
  device_id text primary key references public.devices(device_id) on delete cascade,
  installed integer not null check (installed > 0),
  target integer not null check (target >= 0),
  result text not null check (result in
    ('idle','downloading','failed','staged','installed','rolled_back','rejected','pending_validation')),
  rollback_enabled boolean not null,
  reported_at timestamptz not null default now()
);

create table if not exists public.evwatch_firmware_releases (
  device_id text not null references public.devices(device_id) on delete cascade,
  version integer not null check (version > 0),
  board text not null check (board = 'evwatch-esp32-s3-n16r8'),
  image_size integer not null check (image_size between 1 and 6553600),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  signature text not null check (signature ~ '^[A-Za-z0-9+/]{80,104}={0,2}$'),
  object_path text not null,
  published_at timestamptz not null default now(),
  primary key (device_id, version)
);

alter table public.evwatch_log_batches enable row level security;
alter table public.evwatch_firmware_status enable row level security;
alter table public.evwatch_firmware_releases enable row level security;
revoke all on public.evwatch_log_batches, public.evwatch_firmware_status,
  public.evwatch_firmware_releases from anon, authenticated;
grant select, insert, update, delete on public.evwatch_log_batches,
  public.evwatch_firmware_status, public.evwatch_firmware_releases to service_role;
grant usage on sequence public.evwatch_log_batches_id_seq to service_role;

create or replace function public.evwatch_append_logs(p_device text, p_text text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_device, 0));
  if exists (select 1 from public.evwatch_log_batches
             where device_id = p_device and received_at > now() - interval '8 seconds') then
    return false;
  end if;
  insert into public.evwatch_log_batches(device_id, log_text) values (p_device, p_text);
  return true;
end;
$$;
revoke all on function public.evwatch_append_logs(text, text) from public, anon, authenticated;
grant execute on function public.evwatch_append_logs(text, text) to service_role;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('evwatch-firmware', 'evwatch-firmware', false, 6553600, array['application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create extension if not exists pg_cron;
select cron.schedule('evwatch-delete-cloud-logs', '15 * * * *',
  $$delete from public.evwatch_log_batches where received_at < now() - interval '24 hours'$$);
