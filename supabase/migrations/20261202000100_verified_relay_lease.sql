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
