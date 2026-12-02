alter table public.devices add column if not exists charge_lease_requested_by text;
-- Existing leases have no recorded requester. Clear them once so all subsequent grants are attributable.
update public.devices set charge_enabled_session = null
where charge_enabled_session is not null and charge_lease_requested_by is null;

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
