-- Test of 0593 (PEN-15844). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0593_horario_especial_por_fecha_test.sql [supabase/migrations/0593_….sql]
do $$
declare
  t record; v jsonb; got timestamptz;
begin
  -- 24-dic is Thursday, 26-dic Saturday. Regular: Cubitt 9–22 / Sat 11–18, Casio 9–16:30 / Sat 11–18
  for t in select * from (values
      ('cubitt', '2026-12-23 21:00-04'::timestamptz, true),   -- the day before is a normal day
      ('cubitt', '2026-12-24 08:59-04', false),
      ('cubitt', '2026-12-24 09:00-04', true),
      ('cubitt', '2026-12-24 14:59-04', true),
      ('cubitt', '2026-12-24 15:00-04', false),
      ('casio',  '2026-12-24 14:59-04', true),
      ('casio',  '2026-12-24 15:00-04', false),
      ('cubitt', '2026-12-25 12:00-04', false),
      ('casio',  '2026-12-25 12:00-04', false),
      ('cubitt', '2026-12-26 10:59-04', false),
      ('cubitt', '2026-12-26 11:00-04', true),
      ('cubitt', '2026-12-28 21:59-04', true)) x(brand, at, open) loop
    if public.is_business_open('VE', t.brand, t.at) <> t.open then raise exception 'FAIL 1: % at % should be open=%', t.brand, t.at, t.open; end if;
  end loop;
  for t in select * from (values
      ('2026-12-24 07:00-04'::timestamptz, '2026-12-24 09:00-04'::timestamptz),
      ('2026-12-24 10:00-04', '2026-12-24 10:00-04'),          -- open: the same instant
      ('2026-12-24 15:30-04', '2026-12-26 11:00-04'),
      ('2026-12-25 09:00-04', '2026-12-26 11:00-04'),
      ('2026-12-26 19:00-04', '2026-12-27 11:00-04'),
      ('2026-12-28 23:00-04', '2026-12-29 09:00-04')) x(at, want) loop
    got := public.next_business_open('VE', 'cubitt', t.at);
    if got is distinct from t.want then raise exception 'FAIL 2: next opening after % is %, expected %', t.at, got, t.want; end if;
  end loop;
  v := public.business_hours_info('VE', 'cubitt', '2026-12-23 12:00-04')->'holidays';
  if v <> '[{"date":"2026-12-24","name":"Nochebuena","open":null,"close":"15:00"},{"date":"2026-12-25","name":"Navidad","open":null,"close":null}]'::jsonb then
    raise exception 'FAIL 3: %', v;
  end if;
  -- a late opening, and a limit that leaves no hours
  insert into public.business_holidays (country, date, name, open_time) values ('VE', '2027-02-01', 'ZZT', '12:00'), ('VE', '2027-02-02', 'ZZT', '23:00');
  if public.is_business_open('VE', 'cubitt', '2027-02-01 11:00-04') or not public.is_business_open('VE', 'cubitt', '2027-02-01 12:00-04') then raise exception 'FAIL 4: late opening'; end if;
  if public.is_business_open('VE', 'cubitt', '2027-02-02 21:00-04') then raise exception 'FAIL 5: no hours left that day'; end if;
  if has_function_privilege('authenticated', 'kenex_meta.business_hours_on(text,text,date)', 'execute') then raise exception 'FAIL 6: open privileges'; end if;
end $$;
select 'TEST_0593_OK' as result;
