-- 0614 · «Yucas de Almacén» a partir de 72 h y listas de «En preparación» y «Sin despacho» en /tv/almacen (Gabriel, 28-dic-2026).
--   · order_is_warehouse_yuca: 24 h -> 72 h en la etapa. La usan orders_queue_summary, orders_queue_page y tv_almacen_feed.
--   · tv_almacen_feed: preparing_orders y confirmed_orders, del pedido con más tiempo al más reciente (últimos 7 días, con
--     stock y sin «Entrega en Oficina» listos). Sin datos del cliente: la pantalla se lee sin sesión.
begin;

CREATE OR REPLACE FUNCTION public.order_is_warehouse_yuca(q order_queue)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  return q.stage in ('preparing', 'confirmed')
     and q.stage_since >= now() - interval '7 days'
     and q.stage_since < now() - interval '72 hours'
     and not public.order_is_yuca(q)
     and not public.order_is_office_pickup(q);
end $function$
;

CREATE OR REPLACE FUNCTION public.tv_almacen_feed(p_country text DEFAULT 'VE'::text, p_brand text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_country text := upper(coalesce(nullif(trim(p_country), ''), 'VE'));
  v_brand text := nullif(lower(trim(coalesce(p_brand, ''))), '');
  v_counts jsonb;
  v_requests jsonb;
  v_to_ventas jsonb;
  v_local jsonb;
  v_prints jsonb;
  v_pending_dispatch jsonb;
begin
  if not exists (select 1 from public.countries c where c.code = v_country) then
    raise exception 'pais invalido' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'to_almacen_pending', (
      select count(*) from public.warehouse_requests r
       where r.country = v_country and r.direction = 'to_almacen' and r.status = 'pending'
         and (v_brand is null or r.brand = v_brand or r.brand is null)
    ),
    'to_almacen_verified', (
      select count(*) from public.warehouse_requests r
       where r.country = v_country and r.direction = 'to_almacen' and r.status = 'verified'
         and (v_brand is null or r.brand = v_brand or r.brand is null)
    ),
    'to_almacen_executed_today', (
      select count(*) from public.warehouse_requests r
       where r.country = v_country and r.direction = 'to_almacen' and r.status = 'executed'
         and r.status_at >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
         and (v_brand is null or r.brand = v_brand or r.brand is null)
    ),
    'to_ventas_pending', (
      select count(*) from public.warehouse_requests r
       where r.country = v_country and r.direction = 'to_ventas' and r.status = 'pending'
         and (v_brand is null or r.brand = v_brand or r.brand is null)
    ),
    'to_ventas_verified', (
      select count(*) from public.warehouse_requests r
       where r.country = v_country and r.direction = 'to_ventas' and r.status = 'verified'
         and (v_brand is null or r.brand = v_brand or r.brand is null)
    ),
    'local_pending', (
      select count(*) from public.local_pickups lp
       where lp.country = v_country and lp.status = 'pending'
         and (v_brand is null or lp.brand = v_brand or lp.brand is null)
    ),
    'local_pending_odoo', (
      select count(*) from public.local_pickups lp
       where lp.country = v_country and lp.status = 'delivered' and lp.odoo_registered = false
         and (v_brand is null or lp.brand = v_brand or lp.brand is null)
    ),
    'print_pending', (
      select count(*) from public.print_jobs pj
       left join public.order_queue q on q.odoo_id = pj.odoo_id
       where pj.country = v_country
         and coalesce(q.stage, 'confirmed') in ('missing', 'draft', 'confirmed', 'preparing')
         and (v_brand is null or pj.brand = v_brand or pj.brand is null)
    )
  ) into v_counts;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_requests
  from (
    select r.id, r.number, r.country, r.brand, r.source, r.direction, r.kind, r.status,
           r.title,
           case when length(coalesce(r.detail, '')) > 220 then left(r.detail, 220) || '…' else r.detail end as detail,
           r.order_ref, r.odoo_author,
           public.tv_short_name(pr.full_name) as creator_name,
           public.tv_safe_changes(r.changes) as changes,
           r.created_at, r.updated_at
      from public.warehouse_requests r
      left join public.profiles pr on pr.id = r.created_by
     where r.country = v_country
       and r.direction = 'to_almacen'
       and r.status in ('pending', 'verified')
       and (v_brand is null or r.brand = v_brand or r.brand is null)
     order by r.created_at desc
     limit 300
  ) x;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_to_ventas
  from (
    select r.id, r.number, r.country, r.brand, r.source, r.direction, r.kind, r.status,
           r.title,
           case when length(coalesce(r.detail, '')) > 200 then left(r.detail, 200) || '…' else r.detail end as detail,
           r.order_ref, r.odoo_author,
           public.tv_short_name(pr.full_name) as creator_name,
           '[]'::jsonb as changes,
           r.created_at, r.updated_at
      from public.warehouse_requests r
      left join public.profiles pr on pr.id = r.created_by
     where r.country = v_country
       and r.direction = 'to_ventas'
       and r.status in ('pending', 'verified')
       and (v_brand is null or r.brand = v_brand or r.brand is null)
     order by r.created_at desc
     limit 40
  ) x;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_local
  from (
    select lp.id, lp.number, lp.brand, lp.order_ref, lp.odoo_name, lp.client_ref,
           public.tv_short_name(lp.pickup_by_name) as pickup_by_name,
           case when length(coalesce(lp.notes, '')) > 140 then left(lp.notes, 140) || '…' else lp.notes end as notes,
           lp.status, lp.created_at
      from public.local_pickups lp
     where lp.country = v_country
       and lp.status = 'pending'
       and (v_brand is null or lp.brand = v_brand or lp.brand is null)
     order by lp.created_at asc
     limit 50
  ) x;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_prints
  from (
    select pj.odoo_id, pj.brand, pj.order_name, pj.client_ref, pj.ordered_at,
           pj.items,
           case when length(coalesce(pj.note, '')) > 140 then left(pj.note, 140) || '…' else pj.note end as note,
           q.stage, q.wms_state, q.dispatch_name
      from public.print_jobs pj
      left join public.order_queue q on q.odoo_id = pj.odoo_id
     where pj.country = v_country
       and coalesce(q.stage, 'confirmed') in ('missing', 'draft', 'confirmed', 'preparing')
       and (v_brand is null or pj.brand = v_brand or pj.brand is null)
     order by pj.ordered_at asc nulls last
     limit 50
  ) x;

  with pd as (
    select q.key,
           coalesce(nullif(trim(q.client_ref), ''), q.odoo_name, q.key) as order_ref,
           q.brand,
           q.stage,
           q.stage_since,
           q.agency,
           q.urgent,
           public.order_is_office_pickup(q) as is_office_pickup,
           public.order_is_warehouse_yuca(q) as is_wh_yuca
      from public.order_queue q
     where q.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
       and q.stage in ('preparing', 'confirmed')
       and q.stage_since >= now() - interval '7 days'
       and not public.order_is_yuca(q)
       and (v_brand is null or q.brand = v_brand)
  ),
  pd_top as (
    select key, order_ref, brand, stage, stage_since, agency, urgent from pd
     where not is_office_pickup
     order by urgent desc, stage_since asc, key
     limit 160
  )
  select jsonb_build_object(
    -- 0614: whole stage, oldest first, including the ones past 72 h (the TV marks them in red)
    'preparing_all', (select count(*)::bigint from pd where stage = 'preparing'),
    'confirmed_all', (select count(*)::bigint from pd where stage = 'confirmed' and not is_office_pickup),
    'preparing_orders', coalesce((select jsonb_agg(to_jsonb(x) order by x.stage_since, x.key) from (
      select key, order_ref, brand, stage, stage_since, agency, urgent from pd
       where stage = 'preparing' order by stage_since, key limit 500) x), '[]'::jsonb),
    'confirmed_orders', coalesce((select jsonb_agg(to_jsonb(x) order by x.stage_since, x.key) from (
      select key, order_ref, brand, stage, stage_since, agency, urgent from pd
       where stage = 'confirmed' and not is_office_pickup order by stage_since, key limit 500) x), '[]'::jsonb),
    'total', (select count(*)::bigint from pd where not is_office_pickup),
    'preparing', (select count(*)::bigint from pd where stage = 'preparing' and not is_wh_yuca),
    'confirmed', (select count(*)::bigint from pd where stage = 'confirmed' and not is_wh_yuca and not is_office_pickup),
    'office_pickup', (select count(*)::bigint from pd where is_office_pickup),
    'yucas_almacen', (select count(*)::bigint from pd where is_wh_yuca),
    'orders', coalesce((select jsonb_agg(to_jsonb(pd_top) order by pd_top.urgent desc, pd_top.stage_since asc, pd_top.key) from pd_top), '[]'::jsonb)
  ) into v_pending_dispatch;

  return jsonb_build_object(
    'generated_at', now(),
    'country', v_country,
    'brand', v_brand,
    'counts', v_counts,
    'requests', v_requests,
    'to_ventas', v_to_ventas,
    'local_pickups', v_local,
    'print_jobs', v_prints,
    'pending_dispatch', v_pending_dispatch
  );
end $function$
;

commit;

notify pgrst, 'reload schema';
