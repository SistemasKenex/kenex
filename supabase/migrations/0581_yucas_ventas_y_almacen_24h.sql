-- 0581 · Separar Yucas de Ventas (sin stock) y Yucas de Almacén (+24 h sin despachar) en /pedidos y /tv/almacen (Gabriel, 15-dic-2026).
--   · Ventas:  Falta en Odoo | Por confirmar | Yucas (sin stock)
--   · Almacén: En preparación (≤ 24 h) | Sin despacho (≤ 24 h) | Yucas (+24 h) | Listos hoy
--   · Total Pedidos pendientes = suma exacta de las 6 etapas activas (sin doble conteo).
begin;

create or replace function public.order_is_warehouse_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select q.stage in ('preparing', 'confirmed')
     and q.stage_since >= now() - interval '7 days'
     and q.stage_since < now() - interval '24 hours'
     and not public.order_is_yuca(q);
$$;

-- 1) orders_queue_summary: separa yucas_almacen (> 24 h en preparing/confirmed con stock)
create or replace function public.orders_queue_summary(
  p_country text default 'VE'::text,
  p_brand text default null::text,
  p_channel text default null::text
)
returns table(stage text, n bigint, oldest timestamp with time zone, over_48h bigint, last_24h bigint)
language plpgsql stable security definer set search_path = '' as $function$
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with active as (
    select o.stage,
           o.stage_since,
           public.order_is_yuca(o) as is_yuca,
           public.order_is_warehouse_yuca(o) as is_wh_yuca
      from public.order_queue o
     where o.country = p_country
       and o.stage in ('missing','draft','confirmed','preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since >= now() - interval '7 days'
       and (p_brand is null or o.brand = p_brand)
       and (p_channel is null or o.channel = p_channel)
  )
  select case
           when a.is_yuca then 'yucas'
           when a.is_wh_yuca then 'yucas_almacen'
           else a.stage
         end as stage,
         count(*)::bigint as n,
         min(a.stage_since) as oldest,
         count(*) filter (where a.stage_since < now() - interval '48 hours')::bigint as over_48h,
         count(*) filter (where a.stage_since >= now() - interval '24 hours')::bigint as last_24h
    from active a
   group by 1
  union all
  select 'stale'::text, count(*)::bigint, min(o.stage_since), count(*)::bigint, 0::bigint
    from public.order_queue o
   where o.country = p_country
     and o.stage in ('missing','draft','confirmed','preparing')
     and not public.order_is_unready_quote(o)
     and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
    from public.order_queue o
   where o.country = p_country
     and o.stage = 'shipped'
     and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel);
end $function$;

revoke all on function public.orders_queue_summary(text, text, text) from public, anon;
grant execute on function public.orders_queue_summary(text, text, text) to authenticated, service_role;

-- 2) orders_queue: agrega filtro yucas_almacen y excluye > 24 h de preparing/confirmed
create or replace function public.orders_queue(
  p_country text default 'VE'::text,
  p_stage text default null::text,
  p_brand text default null::text,
  p_channel text default null::text,
  p_q text default null::text,
  p_limit integer default 300
)
returns table(
  key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
  customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
  odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
  agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
  shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text,
  assignee_name text, synced_at timestamptz, notice_status text, notice_at timestamptz, notice_guide text,
  notice_conversation_id uuid, notice_replied boolean, stock_blocked boolean, stock_avail text, match_products text
)
language plpgsql stable security definer set search_path = '' as $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_codes text[] := app.product_search_codes(p_q);
  v_ids int[] := app.product_search_orders(p_q, v_codes);
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with o as (
    select q.*, public.order_is_yuca(q) as is_yuca
      from public.order_queue q
     where q.country = p_country
       and (case
              when p_stage is null then
                q.stage in ('missing','draft','confirmed','preparing')
                and not public.order_is_unready_quote(q)
                and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then
                q.stage in ('missing','draft','confirmed','preparing')
                and not public.order_is_unready_quote(q)
                and q.stage_since < now() - interval '7 days'
              when p_stage = 'missing' then
                q.stage = 'missing' and q.stage_since >= now() - interval '7 days'
              when p_stage = 'draft' then
                q.stage = 'draft'
                and not public.order_is_unready_quote(q)
                and q.stage_since >= now() - interval '7 days'
                and not public.order_is_yuca(q)
              when p_stage in ('confirmed','preparing') then
                q.stage = p_stage
                and q.stage_since >= now() - interval '7 days'
                and not public.order_is_yuca(q)
                and not public.order_is_warehouse_yuca(q)
              when p_stage = 'yucas' then
                q.stage in ('draft','confirmed','preparing')
                and not public.order_is_unready_quote(q)
                and q.stage_since >= now() - interval '7 days'
                and public.order_is_yuca(q)
              when p_stage = 'yucas_almacen' then
                public.order_is_warehouse_yuca(q)
              when p_stage = 'all' then true
              when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
              else q.stage = p_stage end)
       and (p_brand is null or q.brand = p_brand)
       and (p_channel is null or q.channel = p_channel)
       and (qq is null
            or upper(q.odoo_name) = upper(replace(qq, ' ', '')) or upper(q.client_ref) = upper(regexp_replace(qq, '[\s#-]', '', 'g'))
            or (digits is not null and length(digits) >= 6 and (q.cashea_order_id::text = digits or q.cashea_ref like digits || '%'
                 or regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(digits, 10)
                 or regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = digits
                 or q.tracking_code ilike '%' || digits || '%'
                 or exists (select 1 from public.dispatch_labels dl where dl.dispatch_id = q.dispatch_id and dl.tracking_number = digits)))
            or app.norm_text(q.customer_name) like '%' || app.norm_text(qq) || '%'
            or q.email ilike '%' || qq || '%'
            or q.odoo_id = any (v_ids))
     order by q.urgent desc, q.stage_since asc, q.key
     limit least(greatest(coalesce(p_limit, 300), 1), 20000)
  )
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number::bigint, cv.status, pr.full_name, o.synced_at,
         nt.status, coalesce(nt.sent_at, nt.created_at), nt.variables->>'3', nt.conversation_id, nt.replied_at is not null,
         o.is_yuca,
         case when o.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else o.stock_avail end,
         case when o.odoo_id = any (v_ids) then (
           select string_agg(kenex_meta.product_label(e->>'p') || ' ×' || coalesce(e->>'q', '1'), ', ')
             from public.order_queue_lines l, jsonb_array_elements(l.lines) e
            where l.odoo_id = o.odoo_id and app.product_search_hit(p_q, v_codes, e->>'p')) end
    from o
    left join lateral (
      select c.id, c.number, c.status, c.assignee_user_id
        from public.conversations c
       where c.id in (
               select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
               union
               select co.conversation_id from public.conversation_orders co
                where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
               union
               select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
       order by c.last_message_at desc nulls last
       limit 1
    ) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
    left join public.order_notifications nt on nt.order_key = o.key
   order by o.urgent desc, o.stage_since asc, o.key;
end $function$;

revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated, service_role;

-- 3) tv_almacen_feed: desglosa pending_dispatch igual que Almacén en /pedidos (preparing ≤24h, confirmed ≤24h, yucas_almacen >24h)
create or replace function public.tv_almacen_feed(
  p_country text default 'VE',
  p_brand text default null
)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
           public.order_is_warehouse_yuca(q) as is_wh_yuca
      from public.order_queue q
     where q.country = v_country
       and q.stage in ('preparing', 'confirmed')
       and q.stage_since >= now() - interval '7 days'
       and not public.order_is_yuca(q)
       and (v_brand is null or q.brand = v_brand)
  ),
  pd_top as (
    select key, order_ref, brand, stage, stage_since, agency, urgent from pd
     order by urgent desc, stage_since asc, key
     limit 160
  )
  select jsonb_build_object(
    'total', (select count(*)::bigint from pd),
    'preparing', (select count(*)::bigint from pd where stage = 'preparing' and not is_wh_yuca),
    'confirmed', (select count(*)::bigint from pd where stage = 'confirmed' and not is_wh_yuca),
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
end $$;

revoke all on function public.tv_almacen_feed(text, text) from public;
grant execute on function public.tv_almacen_feed(text, text) to anon, authenticated;

-- 4) orders_by_product: pedidos exactos que contienen un SKU/producto dentro del filtro actual (para pop-up en Quiebre y Productos)
create or replace function public.orders_by_product(
  p_country text default 'VE',
  p_product text default null,
  p_stage text default null,
  p_brand text default null,
  p_channel text default null
)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_prod text := nullif(trim(coalesce(p_product, '')), '');
  v_rows jsonb;
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  if v_prod is null then
    return '[]'::jsonb;
  end if;

  with q as (
    select * from public.orders_queue(p_country, p_stage, p_brand, p_channel, null, 20000)
     where odoo_id is not null
  ),
  hits as (
    select q.key, q.odoo_id, q.odoo_name, q.client_ref, q.cashea_order_id,
           q.brand, q.channel, q.customer_name, q.stage, q.stage_since,
           q.stock_blocked, q.stock_avail, q.agency, q.dispatch_name, q.urgent,
           q.conversation_id, q.conversation_number, q.assignee_name,
           sum(coalesce((e->>'q')::numeric, 0)) as product_qty
      from q
      join public.order_queue_lines ql on ql.odoo_id = q.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where e->>'p' = v_prod
     group by q.key, q.odoo_id, q.odoo_name, q.client_ref, q.cashea_order_id,
              q.brand, q.channel, q.customer_name, q.stage, q.stage_since,
              q.stock_blocked, q.stock_avail, q.agency, q.dispatch_name, q.urgent,
              q.conversation_id, q.conversation_number, q.assignee_name
  )
  select coalesce(jsonb_agg(to_jsonb(hits) order by hits.urgent desc, hits.stage_since asc, hits.key), '[]'::jsonb)
    into v_rows
    from hits;

  return v_rows;
end $$;

revoke all on function public.orders_by_product(text, text, text, text, text) from public, anon;
grant execute on function public.orders_by_product(text, text, text, text, text) to authenticated, service_role;

-- 5) Limpieza de cancelaciones abiertas anteriores al día de hoy (solo deja hoy, 15-dic-2026)
with cutoff as (
  select (date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas') as today_start
),
old_manual as (
  update public.warehouse_requests wr
     set status = 'executed',
         status_at = now(),
         updated_at = now()
    from cutoff c
   where wr.country = 'VE'
     and wr.direction = 'to_almacen'
     and wr.status in ('pending', 'verified')
     and wr.source = 'manual'
     and wr.kind = 'cancelacion'
     and wr.created_at < c.today_start
  returning wr.id
),
ins_ev as (
  insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body)
  select id, 'status', 'pending', 'executed', 'Cerrada en limpieza de cancelaciones anteriores a hoy'
    from old_manual
  returning request_id
)
delete from public.warehouse_requests wr
 using cutoff c
 where wr.country = 'VE'
   and wr.direction = 'to_almacen'
   and wr.status in ('pending', 'verified')
   and wr.source = 'odoo'
   and wr.kind = 'cancelacion'
   and wr.created_at < c.today_start;

commit;

notify pgrst, 'reload schema';
