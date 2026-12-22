-- 0593 · Special service hours on a date (Jesmir, PEN-15844, 21-dic-2026): «el 24 de diciembre después de las 3:00 pm no
-- habrá atención […], 25 de diciembre no se labora […]. Retomamos actividades el 26 en el horario habitual».
-- business_holidays could only close a whole day. With close_time (or open_time) the day keeps its regular hours of each
-- brand, cut to that limit; with both empty it stays closed all day, as before. Nova's «abierto ahora», the next opening,
-- the out-of-hours notice and the reassignment of unanswered chats read it from these same functions.

begin;

alter table public.business_holidays
  add column if not exists open_time time,
  add column if not exists close_time time;
alter table public.business_holidays drop constraint if exists business_holidays_hours_check;
alter table public.business_holidays add constraint business_holidays_hours_check check (open_time is null or close_time is null or open_time < close_time);
comment on column public.business_holidays.close_time is 'Special day: regular hours cut at this time. open_time and close_time empty = closed all day (0593).';

-- hours of one date: the weekday's rows cut by the special day; no rows = closed
create or replace function kenex_meta.business_hours_on(p_country text, p_brand text, p_date date)
returns table (open_time time, close_time time)
language sql stable security definer set search_path = '' as $$
  select greatest(h.open_time, d.open_time), least(h.close_time, d.close_time)  -- greatest/least skip nulls
    from public.business_hours_rows(p_country, p_brand) h
    left join public.business_holidays d on d.country = p_country and d.date = p_date
   where h.weekday = extract(isodow from p_date)::int
     and (d.id is null or d.open_time is not null or d.close_time is not null)
     and greatest(h.open_time, d.open_time) < least(h.close_time, d.close_time)
$$;
revoke all on function kenex_meta.business_hours_on(text, text, date) from public, anon, authenticated;

create or replace function public.is_business_open(p_country text, p_brand text default null, p_at timestamptz default now())
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_local timestamp;
begin
  select timezone into v_tz from public.countries where code = p_country;
  v_local := p_at at time zone coalesce(v_tz, 'America/Caracas');
  return exists (select 1 from kenex_meta.business_hours_on(p_country, p_brand, v_local::date) h
                  where v_local::time >= h.open_time and v_local::time < h.close_time);
end $$;

create or replace function public.next_business_open(p_country text, p_brand text default null, p_at timestamptz default now())
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_local timestamp; v_next timestamp;
begin
  if public.is_business_open(p_country, p_brand, p_at) then return p_at; end if;
  select coalesce(timezone, 'America/Caracas') into v_tz from public.countries where code = p_country;
  v_tz := coalesce(v_tz, 'America/Caracas');
  v_local := p_at at time zone v_tz;
  select min(g.day + h.open_time) into v_next
    from (select v_local::date + i as day from generate_series(0, 21) i) g
    cross join lateral kenex_meta.business_hours_on(p_country, p_brand, g.day) h
   where g.day + h.open_time > v_local;
  return v_next at time zone v_tz;
end $$;

CREATE OR REPLACE FUNCTION public.business_hours_info(p_country text, p_brand text DEFAULT NULL::text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_tz text; v_next timestamptz;
begin
  select coalesce(timezone, 'America/Caracas') into v_tz from public.countries where code = p_country;
  v_tz := coalesce(v_tz, 'America/Caracas');
  if not exists (select 1 from public.business_hours_rows(p_country, p_brand)) then return null; end if;
  v_next := public.next_business_open(p_country, p_brand, p_at);
  return jsonb_build_object(
    'timezone', v_tz,
    'open_now', public.is_business_open(p_country, p_brand, p_at),
    'next_open', v_next,
    'next_open_local', to_char(v_next at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
    'schedule', (select jsonb_agg(jsonb_build_object('weekday', h.weekday, 'open', to_char(h.open_time, 'HH24:MI'), 'close', to_char(h.close_time, 'HH24:MI'))
                                  order by h.weekday, h.open_time)
                   from public.business_hours_rows(p_country, p_brand) h),
    'holidays', coalesce((select jsonb_agg(jsonb_build_object('date', d.date, 'name', d.name,
                                                     'open', to_char(d.open_time, 'HH24:MI'), 'close', to_char(d.close_time, 'HH24:MI')) order by d.date)
                            from public.business_holidays d
                           where d.country = p_country and d.date between (p_at at time zone v_tz)::date and (p_at at time zone v_tz)::date + 30), '[]'::jsonb));
end $function$;

insert into public.business_holidays (country, date, name, close_time) values
  ('VE', '2026-12-24', 'Nochebuena', '15:00'),
  ('VE', '2026-12-25', 'Navidad', null)
on conflict (country, date) do nothing;

commit;
