-- Phone number each account enters once (no SMS verification: SMS needs a paid Firebase plan).
-- It is only used so other owners can find the account when sharing a device; recipients still
-- have to accept every share.
create table if not exists public.account_profiles (
  uid text primary key,
  phone text not null,
  updated_at timestamptz not null default now()
);
create unique index if not exists account_profiles_phone on public.account_profiles (phone);
alter table public.account_profiles enable row level security;
revoke all on public.account_profiles from public, anon, authenticated;
grant select, insert, update, delete on public.account_profiles to service_role;
