-- Archive partial authenticated direct snapshots when the complete batch cannot be sent.
alter table public.readings
  alter column r_temp drop not null,
  alter column temp drop not null,
  alter column mq135 drop not null,
  alter column tvocs drop not null,
  alter column status drop not null;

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
