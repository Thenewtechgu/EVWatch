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
