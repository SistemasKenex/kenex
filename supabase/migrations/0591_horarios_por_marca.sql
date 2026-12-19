-- 0591 · Human service hours per brand (Jesmir, PEN-15827, 18-dic-2026): «Cubitt atendemos de 9:00 am a 10:00 pm de
-- lunes a viernes, sábados de 11 am a 6:00 pm, domingos de 11 am a 6:00 pm. Casio atendemos de 9:00 am a 4:30 pm de
-- lunes a viernes, sábados de 11 am a 6:00 pm, domingos de 11 am a 6:00 pm.»
-- Brand rows replace the country rows for that brand (business_hours_rows), so the VE country rows from 0107 stay as
-- the fallback for any future brand. Data only; re-runnable.

begin;

delete from public.business_hours where country = 'VE' and brand in ('cubitt', 'casio');

insert into public.business_hours (country, brand, weekday, open_time, close_time)
select 'VE', 'cubitt', d, '09:00'::time, '22:00'::time from generate_series(1, 5) d
union all
select 'VE', 'casio', d, '09:00'::time, '16:30'::time from generate_series(1, 5) d
union all
select 'VE', b, d, '11:00'::time, '18:00'::time from unnest(array['cubitt', 'casio']) b, generate_series(6, 7) d;

commit;
