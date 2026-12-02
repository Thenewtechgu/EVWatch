-- Shares show the recipient's name instead of their account ID.
alter table public.device_shares add column if not exists recipient_name text;

update public.device_shares s
   set recipient_name = i.recipient_name
  from (
    select distinct on (device_id, recipient_uid) device_id, recipient_uid, recipient_name
      from public.device_share_invitations
     where state = 'accepted'
     order by device_id, recipient_uid, expires_at desc
  ) i
 where s.device_id = i.device_id and s.recipient_uid = i.recipient_uid and s.recipient_name is null;

update public.device_shares s
   set recipient_name = d.display_name
  from public.device_share_directory d
 where s.recipient_uid = d.uid and s.recipient_name is null and d.display_name <> '';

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
    insert into public.device_shares (device_id, recipient_uid, can_control_charger, recipient_name)
    values (invitation.device_id, p_uid, invitation.can_control_charger, invitation.recipient_name)
    on conflict (device_id, recipient_uid)
    do update set can_control_charger = excluded.can_control_charger,
                  recipient_name = excluded.recipient_name;
  end if;
  return true;
end;
$$;

revoke all on function public.respond_device_share_invitation(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.respond_device_share_invitation(uuid, text, boolean) to service_role;

-- Result of the board's startup system check ("pass" or a comma-separated list of failures).
alter table public.devices add column if not exists charge_self_test text;
