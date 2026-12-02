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
  set charge_enabled_session = p_command_session
  where d.device_id = p_device_id
    and (d.user_id = p_uid or exists (
      select 1 from public.device_shares s where s.device_id = d.device_id
        and s.recipient_uid = p_uid and s.can_control_charger
    ))
    and (p_command_session is null or (
      d.charge_session = p_command_session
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
