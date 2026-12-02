-- Local charging control: the board runs the relay from its sensors and applies the owner's
-- latest On/Off command once. The server only stores and relays that command.
alter table public.devices
  add column if not exists charge_control text,
  add column if not exists charge_desired_on boolean,
  add column if not exists charge_cutoff boolean,
  add column if not exists charge_command_id bigint not null default 0,
  add column if not exists charge_command_on boolean,
  add column if not exists charge_applied_command bigint not null default 0;

create or replace function public.request_device_charging(p_device_id text, p_uid text, p_on boolean)
returns setof public.devices
language sql
set search_path = ''
as $$
  update public.devices d
     set charge_command_id = d.charge_command_id + 1, charge_command_on = p_on
   where d.device_id = p_device_id
     and (d.user_id = p_uid or exists (
       select 1 from public.device_shares s
        where s.device_id = d.device_id and s.recipient_uid = p_uid and s.can_control_charger
     ))
  returning d.*;
$$;

revoke all on function public.request_device_charging(text, text, boolean) from public, anon, authenticated;
grant execute on function public.request_device_charging(text, text, boolean) to service_role;
