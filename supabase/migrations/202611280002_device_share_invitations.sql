create table public.device_share_directory (
  uid text primary key,
  email_hash text,
  phone_hash text,
  display_name text not null,
  expires_at timestamptz not null
);
create index device_share_directory_email on public.device_share_directory (email_hash);
create index device_share_directory_phone on public.device_share_directory (phone_hash);
alter table public.device_share_directory enable row level security;
revoke all on public.device_share_directory from public, anon, authenticated;
grant select, insert, update, delete on public.device_share_directory to service_role;

create table public.device_share_invitations (
  id uuid primary key default gen_random_uuid(),
  device_id text not null references public.devices (device_id) on delete cascade,
  sender_uid text not null,
  recipient_uid text not null,
  recipient_name text not null,
  can_control_charger boolean not null default false,
  state text not null default 'draft' check (state in ('draft', 'pending', 'accepted', 'declined', 'cancelled')),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);
create index device_share_invitations_inbox on public.device_share_invitations (recipient_uid, state, expires_at);
create index device_share_invitations_device on public.device_share_invitations (device_id, recipient_uid);
alter table public.device_share_invitations enable row level security;
revoke all on public.device_share_invitations from public, anon, authenticated;
grant select, insert, update, delete on public.device_share_invitations to service_role;

create table public.device_share_lookup_limits (
  uid text primary key,
  window_start timestamptz not null,
  attempts integer not null
);
alter table public.device_share_lookup_limits enable row level security;
revoke all on public.device_share_lookup_limits from public, anon, authenticated;
grant select, insert, update on public.device_share_lookup_limits to service_role;

create function public.consume_device_share_lookup(p_uid text)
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

create function public.confirm_device_share_invitation(p_id uuid, p_uid text, p_control boolean)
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

create function public.respond_device_share_invitation(p_id uuid, p_uid text, p_accept boolean)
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
    return true;
  end if;
  update public.device_shares set can_control_charger = p_can_control
  where device_id = p_device_id and recipient_uid = p_recipient_uid
    and (not p_can_control or can_control_charger);
  if not found then return false; end if;
  if not p_can_control then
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
