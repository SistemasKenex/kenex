-- 0444 · Consumo IA en /agente (Gabriel, 6-dic-2026): gasto diario y mensual, modelo, tokens, resultados y marca.
-- Una sola lectura agregada de ai_runs por periodo. Los días se cortan en la zona horaria del país (countries.timezone).
-- p_days null = el mes en curso (desde el día 1 a las 00:00 hora local hasta ahora), con días transcurridos y días del
-- mes para proyectar el cierre (active_days = días desde el primer turno del periodo). security invoker: aplica el RLS de ai_runs (admin/supervisor del país).

create or replace function public.admin_ai_usage(p_country text, p_brand text, p_days int)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tz    text;
  v_now   timestamptz := now();
  v_from  timestamptz;
  v_d0    date;
  v_d1    date;
  v_out   jsonb;
begin
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_d1 := (v_now at time zone v_tz)::date;
  if p_days is null then
    v_d0 := date_trunc('month', v_now at time zone v_tz)::date;
  else
    v_d0 := v_d1 - (greatest(1, least(p_days, 366)) - 1);
  end if;
  v_from := v_d0::timestamp at time zone v_tz;

  with r as (
    select a.*, (a.created_at at time zone v_tz)::date as d
    from public.ai_runs a
    where a.country = p_country
      and a.created_at >= v_from
      and (p_brand is null or a.brand = p_brand)
  ),
  days as (
    select g::date as d from generate_series(v_d0, v_d1, interval '1 day') g
  ),
  by_day as (
    select dd.d,
           count(r.id) as turns,
           coalesce(sum(r.cost_usd), 0) as cost,
           count(distinct r.conversation_id) as convs
    from days dd left join r on r.d = dd.d
    group by dd.d
  )
  select jsonb_build_object(
    'tz', v_tz,
    'from', v_d0,
    'to', v_d1,
    'elapsed_days', extract(epoch from (v_now - v_from)) / 86400.0,
    -- days with data: from the first turn of the period (Nova went live the evening of 5-dic, not on the 1st)
    'active_days', extract(epoch from (v_now - coalesce((select min(created_at) from r), v_now))) / 86400.0,
    'month_days', extract(day from (date_trunc('month', v_d1) + interval '1 month - 1 day')),
    'turns', (select count(*) from r),
    'convs', (select count(distinct conversation_id) from r),
    'cost', (select coalesce(sum(cost_usd), 0) from r),
    'tokens_in', (select coalesce(sum(tokens_in), 0) from r),
    'tokens_out', (select coalesce(sum(tokens_out), 0) from r),
    'cache_read', (select coalesce(sum(tokens_cache_read), 0) from r),
    'cache_write', (select coalesce(sum(tokens_cache_write), 0) from r),
    'latency_avg', (select avg(latency_ms) from r),
    'latency_p90', (select percentile_cont(0.9) within group (order by latency_ms) from r where latency_ms is not null),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('d', d, 'turns', turns, 'cost', cost, 'convs', convs) order by d), '[]') from by_day),
    'models', (select coalesce(jsonb_agg(x order by x->>'cost' desc), '[]') from (
                 select jsonb_build_object('model', coalesce(model, '—'), 'turns', count(*), 'cost', coalesce(sum(cost_usd), 0)) x
                 from r group by model) m),
    'outcomes', (select coalesce(jsonb_agg(jsonb_build_object('outcome', outcome, 'n', n) order by n desc), '[]') from (
                 select outcome, count(*) n from r group by outcome) o),
    'brands', (select coalesce(jsonb_agg(jsonb_build_object('brand', brand, 'turns', n, 'cost', cost) order by cost desc), '[]') from (
                 select brand, count(*) n, coalesce(sum(cost_usd), 0) cost from r group by brand) b)
  ) into v_out;
  return v_out;
end $$;

revoke all on function public.admin_ai_usage(text, text, int) from public, anon;
grant execute on function public.admin_ai_usage(text, text, int) to authenticated;

notify pgrst, 'reload schema';
