-- 0535 · Analítica Almacén (sección ONLINE): dashboard ejecutivo para Gerencia de Logística inspirado en los 3 controles
-- CEDIS (Picking/Meta ≤ 2 días, Packing/OTIF/Quiebre/Fill Rate y Despachos por agencia/canal). Gabriel, 10-dic-2026.

create or replace function public.warehouse_analytics(
  p_country text default 'VE',
  p_days int default 30,
  p_brand text default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 90);
  v_since timestamptz := now() - make_interval(days => v_days);
  v_res jsonb;
begin
  if not (
    (select app.is_platform_admin())
    or (select app.can(p_country, 'almacen', 'view'))
    or (select app.can(p_country, 'pedidos', 'view'))
    or (select app.can(p_country, 'analitica', 'view'))
  ) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;

  with disp as (
    select q.key, q.odoo_id, q.brand, q.channel, q.stage, q.ordered_at, q.stage_since,
           coalesce(nullif(trim(q.agency), ''), 'Sin agencia') as agency,
           case when q.ordered_at is not null and q.stage_since >= q.ordered_at
                then extract(epoch from (q.stage_since - q.ordered_at)) / 86400.0
                else null end as lead_days,
           (q.stage_since at time zone 'America/Caracas')::date as disp_day
      from public.order_queue q
     where q.country = p_country
       and q.stage in ('shipped', 'delivered')
       and q.stage_since >= v_since
       and (p_brand is null or q.brand = p_brand)
  ),
  entered as (
    select q.key, q.stage, (q.ordered_at at time zone 'America/Caracas')::date as ord_day
      from public.order_queue q
     where q.country = p_country
       and q.ordered_at >= v_since
       and (p_brand is null or q.brand = p_brand)
  ),
  backlog as (
    select q.key, q.odoo_id, q.brand, q.channel, q.stage, q.stage_since,
           public.order_is_yuca(q) as is_yuca,
           extract(epoch from (now() - q.stage_since)) / 3600.0 as age_h
      from public.order_queue q
     where q.country = p_country
       and q.stage in ('preparing', 'confirmed')
       and q.stage_since >= now() - interval '7 days'
       and (p_brand is null or q.brand = p_brand)
  ),
  -- Demanda vs inventario ONLINE actual (Fill Rate y Quiebres, igual que Control Packing y OTIF)
  pend_all as (
    select distinct q.odoo_id
      from public.order_queue q
     where q.country = p_country
       and q.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and q.stage_since >= now() - interval '7 days'
       and q.odoo_id is not null
       and (p_brand is null or q.brand = p_brand)
  ),
  prod_demand as (
    select e->>'p' as p,
           sum(coalesce((e->>'q')::numeric, 0)) as qty,
           count(distinct pa.odoo_id) as orders
      from pend_all pa
      join public.order_queue_lines ql on ql.odoo_id = pa.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
     group by 1
  ),
  stock_eval as (
    select d.p, d.qty, d.orders,
           s.on_hand, s.total,
           greatest(0, d.qty - greatest(0, coalesce(s.on_hand, 0))) as deficit,
           least(d.qty, greatest(0, coalesce(s.on_hand, 0))) as covered
      from prod_demand d
      join public.product_stock s on s.name = d.p
     where coalesce(s.ptype, 'product') <> 'service'
       and s.on_hand is not null
  ),
  -- Piezas en pedidos despachados (con líneas disponibles)
  disp_units as (
    select coalesce(sum(coalesce((e->>'q')::numeric, 0)), 0) as units,
           count(distinct d.odoo_id) as with_lines
      from disp d
      join public.order_queue_lines ql on ql.odoo_id = d.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
  ),
  kpi_base as (
    select
      (select count(*) from disp) as dispatched,
      (select count(*) from disp where lead_days is not null) as with_lead,
      (select count(*) from disp where lead_days is not null and lead_days <= 2.0) as in_meta_2d,
      (select count(*) from disp where lead_days is not null and lead_days > 2.0) as out_meta_2d,
      (select round(avg(lead_days)::numeric, 2) from disp where lead_days is not null) as avg_days,
      (select round((percentile_cont(0.5) within group (order by lead_days))::numeric, 2) from disp where lead_days is not null) as median_days,
      (select count(*) from entered) as entered,
      (select count(*) from public.order_queue q where q.country = p_country and q.stage = 'returned' and q.stage_since >= v_since and (p_brand is null or q.brand = p_brand)) as returned,
      (select count(*) from public.order_queue q where q.country = p_country and q.stage = 'cancelled' and q.stage_since >= v_since and (p_brand is null or q.brand = p_brand)) as cancelled,
      (select count(*) from backlog where not is_yuca) as backlog_open,
      (select count(*) from backlog where not is_yuca and age_h > 48) as backlog_over_48h,
      (select count(*) from backlog where is_yuca) as yucas_open,
      (select count(*) from backlog where not is_yuca and age_h <= 24) as backlog_24h,
      (select coalesce(sum(qty), 0) from stock_eval) as stock_req_units,
      (select coalesce(sum(covered), 0) from stock_eval) as stock_cov_units,
      (select coalesce(sum(deficit), 0) from stock_eval) as stock_def_units,
      (select count(*) from stock_eval where deficit > 0) as stockout_products,
      (select max(updated_at) from public.product_stock) as stock_at,
      (select units from disp_units) as units_dispatched,
      (select with_lines from disp_units) as disp_with_lines,
      (select count(*) from public.local_pickups lp where lp.country = p_country and lp.created_at >= v_since and (p_brand is null or lp.brand = p_brand)) as lp_total,
      (select count(*) from public.local_pickups lp where lp.country = p_country and lp.status = 'delivered' and lp.delivered_at >= v_since and (p_brand is null or lp.brand = p_brand)) as lp_delivered,
      (select count(*) from public.local_pickups lp where lp.country = p_country and lp.status = 'pending' and (p_brand is null or lp.brand = p_brand)) as lp_pending,
      (select count(*) from public.local_pickups lp where lp.country = p_country and lp.status = 'delivered' and not lp.odoo_registered and (p_brand is null or lp.brand = p_brand)) as lp_pending_odoo,
      (select count(*) from public.warehouse_requests wr where wr.country = p_country and wr.direction = 'to_almacen' and wr.created_at >= v_since and (p_brand is null or wr.brand = p_brand)) as wr_total,
      (select count(*) from public.warehouse_requests wr where wr.country = p_country and wr.direction = 'to_almacen' and wr.status = 'executed' and wr.created_at >= v_since and (p_brand is null or wr.brand = p_brand)) as wr_executed,
      (select count(*) from public.warehouse_requests wr where wr.country = p_country and wr.direction = 'to_almacen' and wr.status in ('pending','verified') and (p_brand is null or wr.brand = p_brand)) as wr_open
  ),
  buckets as (
    select idx, label, ok, count(*) as n
      from (
        select case
                 when lead_days <= 1.0 then 1
                 when lead_days <= 2.0 then 2
                 when lead_days <= 4.0 then 3
                 else 4 end as idx,
               case
                 when lead_days <= 1.0 then 'Mismo día (≤ 24 h)'
                 when lead_days <= 2.0 then '1 a 2 días (límite meta)'
                 when lead_days <= 4.0 then '2 a 4 días (fuera de meta)'
                 else 'Más de 4 días (crítico)' end as label,
               (lead_days <= 2.0) as ok
          from disp
         where lead_days is not null
      ) t
     group by idx, label, ok
     order by idx
  ),
  agencies as (
    select agency,
           count(*) as n,
           round(avg(lead_days)::numeric, 2) as avg_days,
           count(*) filter (where lead_days is not null and lead_days <= 2.0) as in_2d,
           count(*) filter (where lead_days is not null) as with_lead
      from disp
     group by agency
     order by n desc
     limit 14
  ),
  channels as (
    select ch as channel,
           coalesce(d.n, 0) as dispatched,
           d.avg_days,
           d.in_2d,
           coalesce(d.with_lead, 0) as with_lead,
           coalesce(b.pending, 0) as pending,
           coalesce(b.yucas, 0) as yucas
      from (select distinct channel as ch from disp union select distinct channel from backlog) all_ch
      left join (
        select channel, count(*) as n, round(avg(lead_days)::numeric, 2) as avg_days,
               count(*) filter (where lead_days is not null and lead_days <= 2.0) as in_2d,
               count(*) filter (where lead_days is not null) as with_lead
          from disp group by 1
      ) d on d.channel = all_ch.ch
      left join (
        select channel, count(*) filter (where not is_yuca) as pending, count(*) filter (where is_yuca) as yucas
          from backlog group by 1
      ) b on b.channel = all_ch.ch
     order by dispatched desc, pending desc
  ),
  brands as (
    select coalesce(all_b.br, 'otra') as brand,
           coalesce(d.n, 0) as dispatched,
           d.avg_days,
           d.in_2d,
           coalesce(d.with_lead, 0) as with_lead,
           coalesce(b.pending, 0) as pending,
           coalesce(b.yucas, 0) as yucas
      from (select distinct coalesce(brand, 'otra') as br from disp union select distinct coalesce(brand, 'otra') from backlog) all_b
      left join (
        select coalesce(brand, 'otra') as br, count(*) as n, round(avg(lead_days)::numeric, 2) as avg_days,
               count(*) filter (where lead_days is not null and lead_days <= 2.0) as in_2d,
               count(*) filter (where lead_days is not null) as with_lead
          from disp group by 1
      ) d on d.br = all_b.br
      left join (
        select coalesce(brand, 'otra') as br, count(*) filter (where not is_yuca) as pending, count(*) filter (where is_yuca) as yucas
          from backlog group by 1
      ) b on b.br = all_b.br
     order by dispatched desc
  ),
  days_series as (
    select gs::date as day
      from generate_series(
        ((now() at time zone 'America/Caracas')::date - (v_days - 1)),
        (now() at time zone 'America/Caracas')::date,
        interval '1 day'
      ) gs
  ),
  daily as (
    select ds.day,
           coalesce(e.n, 0) as entered,
           coalesce(d.n, 0) as dispatched,
           case when coalesce(d.with_lead, 0) > 0 then round(100.0 * d.in_2d / d.with_lead, 1) else null end as in_2d_pct
      from days_series ds
      left join (select ord_day, count(*) as n from entered group by 1) e on e.ord_day = ds.day
      left join (
        select disp_day, count(*) as n,
               count(*) filter (where lead_days is not null and lead_days <= 2.0) as in_2d,
               count(*) filter (where lead_days is not null) as with_lead
          from disp group by 1
      ) d on d.disp_day = ds.day
     order by ds.day asc
  ),
  aging as (
    select idx, label, tone, count(*) as n
      from (
        select case
                 when is_yuca then 5
                 when age_h <= 24 then 1
                 when age_h <= 48 then 2
                 when age_h <= 96 then 3
                 else 4 end as idx,
               case
                 when is_yuca then 'Yucas (sin stock)'
                 when age_h <= 24 then 'Últimas 24 h'
                 when age_h <= 48 then '24 a 48 h (en meta)'
                 when age_h <= 96 then '2 a 4 días (retraso)'
                 else '4 a 7 días (crítico)' end as label,
               case
                 when is_yuca then 'red'
                 when age_h <= 24 then 'ok'
                 when age_h <= 48 then 'info'
                 when age_h <= 96 then 'warn'
                 else 'red' end as tone
          from backlog
      ) x
     group by idx, label, tone
     order by idx
  ),
  stockouts as (
    select p, qty, on_hand, deficit, total, orders
      from stock_eval
     where deficit > 0
     order by deficit desc, orders desc
     limit 12
  )
  select jsonb_build_object(
    'days', v_days,
    'section', '(0114) ONLINE',
    'generated_at', now(),
    'kpis', (
      select jsonb_build_object(
        'dispatched', dispatched,
        'entered', entered,
        'in_meta_2d', in_meta_2d,
        'out_meta_2d', out_meta_2d,
        'meta_2d_pct', case when with_lead > 0 then round(100.0 * in_meta_2d / with_lead, 1) else null end,
        'avg_dispatch_days', avg_days,
        'median_dispatch_days', median_days,
        'otif_pct', case when (with_lead + returned) > 0 then round(100.0 * in_meta_2d / (with_lead + returned), 1) else null end,
        'fill_rate_pct', case when stock_req_units > 0 then round(100.0 * stock_cov_units / stock_req_units, 1) else 100.0 end,
        'stockout_pct', case when stock_req_units > 0 then round(100.0 * stock_def_units / stock_req_units, 1) else 0.0 end,
        'stockout_products', stockout_products,
        'stockout_units', stock_def_units,
        'stock_req_units', stock_req_units,
        'stock_at', stock_at,
        'backlog_open', backlog_open,
        'backlog_24h', backlog_24h,
        'backlog_over_48h', backlog_over_48h,
        'yucas_open', yucas_open,
        'returned', returned,
        'cancelled', cancelled,
        'error_rate_pct', case when (dispatched + returned) > 0 then round(100.0 * returned / (dispatched + returned), 2) else 0.0 end,
        'units_dispatched', units_dispatched,
        'disp_with_lines', disp_with_lines,
        'local_pickups_total', lp_total,
        'local_pickups_delivered', lp_delivered,
        'local_pickups_pending', lp_pending,
        'local_pickups_pending_odoo', lp_pending_odoo,
        'wh_requests_total', wr_total,
        'wh_requests_executed', wr_executed,
        'wh_requests_open', wr_open
      ) from kpi_base
    ),
    'duration_buckets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'label', b.label, 'count', b.n, 'ok', b.ok,
        'pct', case when (select with_lead from kpi_base) > 0 then round(100.0 * b.n / (select with_lead from kpi_base), 1) else 0 end
      ) order by b.idx) from buckets b
    ), '[]'::jsonb),
    'by_agency', coalesce((
      select jsonb_agg(jsonb_build_object(
        'agency', a.agency, 'count', a.n,
        'pct', case when (select dispatched from kpi_base) > 0 then round(100.0 * a.n / (select dispatched from kpi_base), 1) else 0 end,
        'avg_days', a.avg_days,
        'in_2d_pct', case when a.with_lead > 0 then round(100.0 * a.in_2d / a.with_lead, 1) else null end
      ) order by a.n desc) from agencies a
    ), '[]'::jsonb),
    'by_channel', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel', c.channel, 'dispatched', c.dispatched,
        'pct', case when (select dispatched from kpi_base) > 0 then round(100.0 * c.dispatched / (select dispatched from kpi_base), 1) else 0 end,
        'avg_days', c.avg_days,
        'in_2d_pct', case when c.with_lead > 0 then round(100.0 * c.in_2d / c.with_lead, 1) else null end,
        'pending', c.pending, 'yucas', c.yucas
      ) order by c.dispatched desc, c.pending desc) from channels c
    ), '[]'::jsonb),
    'by_brand', coalesce((
      select jsonb_agg(jsonb_build_object(
        'brand', br.brand, 'dispatched', br.dispatched, 'avg_days', br.avg_days,
        'in_2d_pct', case when br.with_lead > 0 then round(100.0 * br.in_2d / br.with_lead, 1) else null end,
        'pending', br.pending, 'yucas', br.yucas
      ) order by br.dispatched desc) from brands br
    ), '[]'::jsonb),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', d.day, 'entered', d.entered, 'dispatched', d.dispatched, 'in_2d_pct', d.in_2d_pct) order by d.day)
        from daily d
    ), '[]'::jsonb),
    'backlog_aging', coalesce((
      select jsonb_agg(jsonb_build_object('label', a.label, 'tone', a.tone, 'count', a.n) order by a.idx)
        from aging a
    ), '[]'::jsonb),
    'top_stockouts', coalesce((
      select jsonb_agg(jsonb_build_object('p', s.p, 'qty', s.qty, 'on_hand', s.on_hand, 'deficit', s.deficit, 'total', s.total, 'orders', s.orders) order by s.deficit desc, s.orders desc)
        from stockouts s
    ), '[]'::jsonb)
  ) into v_res;

  return v_res;
end $$;

revoke all on function public.warehouse_analytics(text, int, text) from public, anon;
grant execute on function public.warehouse_analytics(text, int, text) to authenticated;
notify pgrst, 'reload schema';
