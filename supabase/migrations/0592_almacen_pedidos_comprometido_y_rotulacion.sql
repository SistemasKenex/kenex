-- 0592 · Pedidos and Almacén count only what is really committed (Delia, 21-dic-2026).
--  · PEN-15833 «Top quiebres» of Analítica almacén listed products with enough stock: it added the quantities of quotations
--    and of orders not yet confirmed (CT-COF2N: 171 asked against 14 outgoing in Odoo, 52 on hand). It now uses the rule
--    the stock box of Pedidos has since 0582, in one shared function: confirmed orders with an open delivery, never more
--    than Odoo has outgoing from ONLINE.
--  · PEN-15843 «Yucas (sin stock)» listed quotations. Reverses the quotation branch of 0573: they stay in «Por confirmar».
--  · PEN-15837 shopping bags (CTBAG*, BOLSAGS) are out of «Más vendidos».
--  · PEN-15835 the delivery changes of orders that already left are closed on their own, like the product changes (0577):
--    671 of 756 open changes were of orders already shipped and hid the ones to check.
--  · PEN-15832 «Impresión» follows where the products are: por entregar → en rotulación → rotulado.

begin;

-- one definition of «shopping bag» for every report and for the product-change detector
create or replace function app.is_bag_line(p text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p, '') ~* '(^|[\s\[\]])(ctbag|bolsags)'
$$;
revoke all on function app.is_bag_line(text) from public, anon;
grant execute on function app.is_bag_line(text) to authenticated, service_role;

-- what the given orders really hold against the ONLINE stock, per product
create or replace function app.committed_stock_demand(p_odoo_ids int[])
returns table (p text, qty numeric, orders bigint, on_hand numeric, total numeric)
language sql stable security definer set search_path = '' as $$
  with g as (
    select e->>'p' as p, sum(coalesce((e->>'q')::numeric, 0)) as qty, count(distinct q.odoo_id) as orders
      from public.order_queue q
      join public.order_queue_lines ql on ql.odoo_id = q.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where q.odoo_id = any (p_odoo_ids)
       and q.odoo_state = 'sale' and q.odoo_delivery in ('pending', 'partial')
       and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
     group by 1
  )
  -- never more than Odoo has outgoing from ONLINE for the product (null until the first stock sync)
  select g.p, least(g.qty, coalesce(s.outgoing, g.qty)), g.orders, s.on_hand, s.total
    from g left join public.product_stock s on s.name = g.p
   where coalesce(s.ptype, 'product') <> 'service'
$$;
-- only for the reports below, which check the caller's permission
revoke all on function app.committed_stock_demand(int[]) from public, anon, authenticated;

-- ---------- PEN-15837 / 0577: bags ----------
CREATE OR REPLACE FUNCTION public.warehouse_lines_without_bags(p_raw text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(
    string_agg(line, E'\n' order by line),
    ''
  )
  from (
    select trim(x) as line
      from unnest(regexp_split_to_array(coalesce(p_raw, ''), E'\r?\n')) as x
     where trim(x) <> ''
       and not app.is_bag_line(trim(x))
       and trim(x) !~* '(\[?delivery|env[ií]o|flete)'
  ) t;
$function$;

CREATE OR REPLACE FUNCTION public.orders_top_products(p_country text DEFAULT 'VE'::text, p_days integer DEFAULT 7, p_brand text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_days int := least(greatest(coalesce(p_days, 7), 1), 30);
  v_since timestamptz := now() - make_interval(days => v_days);
  v jsonb;
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))
          or (select app.can(p_country, 'almacen', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  with o as (
    select q.odoo_id, exists (select 1 from public.order_queue_lines l where l.odoo_id = q.odoo_id) has_lines
      from public.order_queue q
     where q.country = p_country and q.odoo_state = 'sale' and q.stage not in ('cancelled', 'returned')
       and q.ordered_at >= v_since and q.odoo_id is not null
       and (p_brand is null or q.brand = p_brand)
  ),
  g as (
    select e->>'p' p, sum(coalesce((e->>'q')::numeric, 0)) qty, count(distinct o.odoo_id) n
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
       and not app.is_bag_line(e->>'p')
     group by 1
  ),
  top as (
    select g.p, g.qty, g.n, s.on_hand, s.total, round(g.qty / v_days, 1) per_day,
           case when s.on_hand is null or g.qty = 0 then null else floor(greatest(s.on_hand, 0) / (g.qty / v_days)) end days_left
      from g left join public.product_stock s on s.name = g.p
     where coalesce(s.ptype, 'product') <> 'service' and g.qty > 0
     order by g.qty desc, g.n desc, g.p
     limit 10
  )
  select jsonb_build_object(
    'days', v_days,
    'stock_at', (select max(updated_at) from public.product_stock),
    'orders', (select count(*) from o),
    'orders_with_lines', (select count(*) from o where has_lines),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'p', p, 'name', kenex_meta.product_label(p), 'image', kenex_meta.product_image(p), 'q', qty, 'n', n,
        'per_day', per_day, 'on_hand', on_hand, 'total', total, 'days_left', days_left) order by qty desc, n desc, p) from top), '[]'::jsonb)
  ) into v;
  return v;
end $function$;

-- ---------- PEN-15833: real stock-outs ----------
CREATE OR REPLACE FUNCTION public.orders_stock_alerts(p_country text DEFAULT 'VE'::text, p_brand text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb;
begin
  -- orders_queue checks the permission
  with h as (
    select d.p, d.qty, d.orders n, d.on_hand, d.total
      from app.committed_stock_demand((
             select array_agg(oq.odoo_id) from public.orders_queue(p_country, null, p_brand, null, null, 20000) oq)) d
  ),
  x as (
    select h.p, h.qty, h.n, h.on_hand, h.total, h.on_hand - h.qty as left_qty,
           case when h.on_hand is null or h.qty <= 0 then null when h.on_hand < h.qty then 'deficit'
                when h.on_hand - h.qty <= greatest(2, ceil(h.qty * 0.2)) then 'near' end as level
      from h
  )
  select jsonb_build_object(
    'stock_at', (select max(updated_at) from public.product_stock),
    'deficit', (select count(*) from x where level = 'deficit'),
    'near', (select count(*) from x where level = 'near'),
    'restock', 0,
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'name', kenex_meta.product_label(p), 'q', qty, 'n', n, 'on_hand', on_hand,
                                                           'total', total, 'left', left_qty, 'level', level)
                                         order by (level = 'deficit') desc, left_qty) from x where level is not null), '[]'::jsonb)
  ) into v;
  return v;
end $function$;

CREATE OR REPLACE FUNCTION public.warehouse_analytics(p_country text DEFAULT 'VE'::text, p_days integer DEFAULT 30, p_brand text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 90);
  v_since timestamptz := now() - make_interval(days => v_days);
  v_res jsonb;
begin
  if not (
    (select app.is_platform_admin())
    or (select app.can(p_country, 'analitica_almacen', 'view'))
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
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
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
  -- Demanda vs inventario ONLINE actual (Fill Rate y Quiebres): misma regla que la caja de quiebres de Pedidos (0592)
  pend_all as (
    select distinct q.odoo_id
      from public.order_queue q
     where q.country = p_country
       and q.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and q.stage_since >= now() - interval '7 days'
       and q.odoo_id is not null
       and (p_brand is null or q.brand = p_brand)
  ),
  stock_eval as (
    select d.p, d.qty, d.orders, d.on_hand, d.total,
           greatest(0, d.qty - greatest(0, coalesce(d.on_hand, 0))) as deficit,
           least(d.qty, greatest(0, coalesce(d.on_hand, 0))) as covered
      from app.committed_stock_demand((select array_agg(pa.odoo_id) from pend_all pa)) d
     where d.on_hand is not null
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
end $function$;

-- ---------- PEN-15843: Yucas are confirmed orders ----------
CREATE OR REPLACE FUNCTION public.order_is_yuca(q order_queue)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select coalesce((
    -- 0592 (PEN-15843): only orders confirmed in Odoo; a quotation reserves nothing, so it cannot be short of stock
    (q.stage in ('preparing', 'confirmed') or (q.stage = 'draft' and q.odoo_state = 'sale'))
    and (
      coalesce(q.stock_blocked, false)
      or (
        q.stock_blocked is null
        and q.odoo_delivery in ('pending', 'partial')
        and q.odoo_id is not null
        and exists (
          select 1
            from public.order_queue_lines ql,
                 jsonb_array_elements(ql.lines) e
            join public.product_stock ps on ps.name = e->>'p'
           where ql.odoo_id = q.odoo_id
             and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
             and coalesce(ps.ptype, 'product') <> 'service'
             and ps.on_hand is not null
             and ps.on_hand < coalesce((e->>'q')::numeric, 0)
        )
      )
    )
  ), false);
$function$;

-- ---------- PEN-15835: delivery changes of orders that left ----------
create or replace function kenex_meta.close_shipped_warehouse_reqs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.odoo_id is not null
     and (coalesce(new.shipped, false) or new.stage in ('shipped', 'delivered'))
     and not (coalesce(old.shipped, false) or old.stage in ('shipped', 'delivered')) then
    perform kenex_meta.close_warehouse_reqs_of(new.odoo_id);
  end if;
  return new;
end $$;

-- closes the open Odoo changes of one order that left (null: of every order that left)
create or replace function kenex_meta.close_warehouse_reqs_of(p_odoo_id int default null)
returns int language sql security definer set search_path = '' as $$
  with target as (
    select wr.id, wr.status
      from public.warehouse_requests wr
     where wr.direction = 'to_almacen' and wr.source = 'odoo'
       and wr.kind in ('cambio_producto', 'cambio_envio', 'embalaje_urgente')
       and wr.status in ('pending', 'verified')
       and (wr.odoo_order_id = p_odoo_id
            or (p_odoo_id is null and exists (
                  select 1 from public.order_queue q
                   where q.odoo_id = wr.odoo_order_id and (coalesce(q.shipped, false) or q.stage in ('shipped', 'delivered')))))
       for update
  ), closed as (
    update public.warehouse_requests wr set status = 'executed', status_at = now(), updated_at = now()
      from target t where wr.id = t.id
  ), ev as (
    insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body)
    select t.id, 'status', t.status, 'executed', 'Cerrada automáticamente: el pedido ya salió despachado' from target t
    returning 1
  ) select count(*)::int from ev
$$;
revoke all on function kenex_meta.close_shipped_warehouse_reqs() from public, anon, authenticated;
revoke all on function kenex_meta.close_warehouse_reqs_of(int) from public, anon, authenticated;

drop trigger if exists trg_order_queue_close_shipped_wh on public.order_queue;
create trigger trg_order_queue_close_shipped_wh after update of shipped, stage on public.order_queue
  for each row execute function kenex_meta.close_shipped_warehouse_reqs();
drop function if exists kenex_meta.close_shipped_warehouse_product_reqs();

-- the ones already open for orders that left before this are closed by 0597

-- ---------- PEN-15832: where the products to label are ----------
alter table public.print_jobs
  add column if not exists label_status text not null default 'pending' check (label_status in ('pending', 'in_labeling', 'labeled')),
  add column if not exists label_status_at timestamptz,
  add column if not exists label_status_by uuid references public.profiles(id) on delete set null;

create table if not exists public.print_job_events (
  id uuid primary key default gen_random_uuid(),
  odoo_id int not null references public.print_jobs(odoo_id) on delete cascade,
  from_status text not null,
  to_status text not null,
  author_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists print_job_events_odoo_idx on public.print_job_events (odoo_id, created_at);
alter table public.print_job_events enable row level security;
revoke all on public.print_job_events from public, anon, authenticated;
grant select on public.print_job_events to authenticated;
-- who sees the job sees its history (print_jobs has its own policy)
drop policy if exists print_job_events_select on public.print_job_events;
create policy print_job_events_select on public.print_job_events for select to authenticated
  using (exists (select 1 from public.print_jobs pj where pj.odoo_id = print_job_events.odoo_id));

create or replace function public.print_job_set_label_status(p_odoo_id int, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare j public.print_jobs;
begin
  select * into j from public.print_jobs where odoo_id = p_odoo_id for update;
  if j.odoo_id is null or not app.can(j.country, 'almacen', 'edit') or not (j.brand is null or app.brand_ok(j.country, j.brand)) then
    raise exception 'Tu rol no puede cambiar el estado de esta impresión' using errcode = 'insufficient_privilege';
  end if;
  if p_status is null or p_status not in ('pending', 'in_labeling', 'labeled') then
    raise exception 'Estado no válido' using errcode = 'invalid_parameter_value';
  end if;
  if j.label_status = p_status then return; end if;
  update public.print_jobs set label_status = p_status, label_status_at = now(), label_status_by = auth.uid() where odoo_id = p_odoo_id;
  insert into public.print_job_events (odoo_id, from_status, to_status, author_id) values (p_odoo_id, j.label_status, p_status, auth.uid());
end $$;
revoke all on function public.print_job_set_label_status(int, text) from public, anon;
grant execute on function public.print_job_set_label_status(int, text) to authenticated, service_role;

commit;
