-- 0588 · Pedidos: tarjeta «Retiro en oficina» (en espera de retiro) separada de «Yucas (+24 h)» y «Sin despacho» (Gabriel, 18-dic-2026).
-- Pedidos con agency = 'Entrega en Oficina' que ya tienen stock y salieron de preparación (stage = 'confirmed',
-- wms_state = 'Listo para Despachar', últimos 7 días) no son atrasos de almacén («Yucas»), sino pedidos listos
-- esperando a que el cliente los retire en oficina.
--   · Si siguen en En preparación (wms_state = 'Preparación'), se quedan en En preparación y caen en Yucas (+24 h) si superan 24 h.
--   · Si no tienen stock (order_is_yuca), siguen en Yucas (sin stock) de Ventas.
--   · Si ya pasaron a Listo para Despachar (stage = 'confirmed') con stock y < 7 días, pasan a «office_pickup».
--   · orders_queue_page ahora devuelve cashea_delivery y orders_queue_summary devuelve cashea_delivered para destacar
--     visualmente en «Retiro en oficina» los pedidos que ya figuran como DELIVERED en Cashea y solo falta actualizar en Odoo.
begin;

create or replace function public.order_is_office_pickup(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select q.stage = 'confirmed'
     and q.stage_since >= now() - interval '7 days'
     and not public.order_is_yuca(q)
     and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina';
$$;

create or replace function public.order_is_warehouse_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select q.stage in ('preparing', 'confirmed')
     and q.stage_since >= now() - interval '7 days'
     and q.stage_since < now() - interval '24 hours'
     and not public.order_is_yuca(q)
     and not public.order_is_office_pickup(q);
$$;

-- 1) orders_queue_summary: agrega etapa 'office_pickup' y conteo cashea_delivered (entregados en Cashea sin cerrar en Odoo)
drop function if exists public.orders_queue_summary(text, text, text);
create function public.orders_queue_summary(
  p_country text default 'VE'::text,
  p_brand text default null::text,
  p_channel text default null::text
)
returns table(
  stage text,
  n bigint,
  oldest timestamp with time zone,
  over_48h bigint,
  last_24h bigint,
  cashea_delivered bigint
)
language plpgsql stable security definer set search_path = '' as $function$
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with active as (
    select o.stage,
           o.stage_since,
           o.cashea_delivery,
           public.order_is_yuca(o) as is_yuca,
           public.order_is_office_pickup(o) as is_office_pickup,
           public.order_is_warehouse_yuca(o) as is_wh_yuca
      from public.order_queue o
     where o.country = p_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
       and o.stage in ('missing','draft','confirmed','preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since >= now() - interval '7 days'
       and (p_brand is null or o.brand = p_brand)
       and (p_channel is null or o.channel = p_channel)
  )
  select case
           when a.is_yuca then 'yucas'
           when a.is_office_pickup then 'office_pickup'
           when a.is_wh_yuca then 'yucas_almacen'
           else a.stage
         end as stage,
         count(*)::bigint as n,
         min(a.stage_since) as oldest,
         count(*) filter (where a.stage_since < now() - interval '48 hours')::bigint as over_48h,
         count(*) filter (where a.stage_since >= now() - interval '24 hours')::bigint as last_24h,
         count(*) filter (where a.cashea_delivery = 'DELIVERED')::bigint as cashea_delivered
    from active a
   group by 1
  union all
  select 'stale'::text, count(*)::bigint, min(o.stage_since), count(*)::bigint, 0::bigint,
         count(*) filter (where o.cashea_delivery = 'DELIVERED')::bigint
    from public.order_queue o
   where o.country = p_country
     and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
     and o.stage in ('missing','draft','confirmed','preparing')
     and not public.order_is_unready_quote(o)
     and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint, 0::bigint
    from public.order_queue o
   where o.country = p_country
     and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
     and o.stage = 'shipped'
     and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel);
end $function$;

revoke all on function public.orders_queue_summary(text, text, text) from public, anon;
grant execute on function public.orders_queue_summary(text, text, text) to authenticated, service_role;

-- 2) orders_queue_page: agrega filtro p_stage = 'office_pickup', excluye office_pickup de confirmed/yucas_almacen y devuelve cashea_delivery
drop function if exists public.orders_queue(text, text, text, text, text, integer);
drop function if exists public.orders_queue_page(text, text, text, text, text, text, text, integer, integer);

create function public.orders_queue_page(
  p_country text default 'VE'::text,
  p_stage text default null::text,
  p_brand text default null::text,
  p_channel text default null::text,
  p_q text default null::text,
  p_sort text default null::text,   -- order | customer | channel | stage | dispatch | amount | lead; null = urgent first, oldest first
  p_dir text default 'asc'::text,   -- asc | desc
  p_offset integer default 0,
  p_limit integer default 100
)
returns table(
  key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
  customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
  odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
  agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
  shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text,
  assignee_name text, synced_at timestamptz, notice_status text, notice_at timestamptz, notice_guide text,
  notice_conversation_id uuid, notice_replied boolean, stock_blocked boolean, stock_avail text, match_products text,
  total_count bigint, cashea_delivery text
)
language plpgsql stable security definer set search_path = '' as $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_codes text[] := app.product_search_codes(p_q);
  v_ids int[] := app.product_search_orders(p_q, v_codes);
  v_sort text := case when p_sort in ('order','customer','channel','stage','dispatch','amount','lead') then p_sort end;
  v_asc boolean := lower(coalesce(p_dir, 'asc')) <> 'desc';
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 20000);
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with f as (
    select q.*
      from public.order_queue q
     where q.country = p_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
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
                and not public.order_is_office_pickup(q)
                and not public.order_is_warehouse_yuca(q)
              when p_stage = 'office_pickup' then
                public.order_is_office_pickup(q)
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
  ),
  s as (
    select f.*,
           nullif(trim(case v_sort
             when 'order' then coalesce(f.client_ref, f.odoo_name, 'Cashea ' || f.cashea_order_id)
             when 'customer' then f.customer_name
             when 'channel' then concat_ws(' ', case f.channel when 'cashea_app' then 'Cashea app' when 'cashea_web' then 'Cashea web'
                                                  when 'cashea_link' then 'Link de Cashea' when 'shopify' then 'Tienda web'
                                                  when 'whatsapp' then 'WhatsApp' when 'mercadolibre' then 'MercadoLibre'
                                                  when 'corporativo' then 'Corporativo' when 'otro' then 'Otro' else f.channel end, f.brand)
             when 'dispatch' then concat_ws(' ', f.agency, f.tracking_status, f.dispatch_name)
           end), '') as sk_text,
           (case v_sort
             when 'stage' then -extract(epoch from f.stage_since)
             when 'amount' then f.amount
             when 'lead' then (select cv.number from app.order_queue_conversation(f.country, f.odoo_id, f.odoo_name, f.client_ref, f.cashea_order_id, f.phone_e164) cv)
           end)::numeric as sk_num
      from f
  ),
  o as (
    select s.*
      from s
     order by (v_sort is null and s.urgent) desc,
              case when v_asc then s.sk_text end asc nulls last,
              case when not v_asc then s.sk_text end desc nulls last,
              case when v_asc then s.sk_num end asc nulls last,
              case when not v_asc then s.sk_num end desc nulls last,
              s.stage_since asc, s.key
     offset v_offset
     limit v_limit
  ),
  n as (select count(*) as total from f)
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number, cv.status, pr.full_name, o.synced_at,
         nt.status, coalesce(nt.sent_at, nt.created_at), nt.variables->>'3', nt.conversation_id, nt.replied_at is not null,
         y.is_yuca,
         case when y.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else o.stock_avail end,
         case when o.odoo_id = any (v_ids) then (
           select string_agg(kenex_meta.product_label(e->>'p') || ' ×' || coalesce(e->>'q', '1'), ', ')
             from public.order_queue_lines l, jsonb_array_elements(l.lines) e
            where l.odoo_id = o.odoo_id and app.product_search_hit(p_q, v_codes, e->>'p')) end,
         n.total,
         o.cashea_delivery
    from o
    cross join n
    cross join lateral (select public.order_is_yuca(qx) as is_yuca from public.order_queue qx where qx.key = o.key) y
    left join lateral app.order_queue_conversation(o.country, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id, o.phone_e164) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
    left join public.order_notifications nt on nt.order_key = o.key
   order by (v_sort is null and o.urgent) desc,
            case when v_asc then o.sk_text end asc nulls last,
            case when not v_asc then o.sk_text end desc nulls last,
            case when v_asc then o.sk_num end asc nulls last,
            case when not v_asc then o.sk_num end desc nulls last,
            o.stage_since asc, o.key;
end $function$;

revoke all on function public.orders_queue_page(text, text, text, text, text, text, text, integer, integer) from public, anon;
grant execute on function public.orders_queue_page(text, text, text, text, text, text, text, integer, integer) to authenticated, service_role;

-- orders_queue wrapper keeps exact legacy return columns (used by orders_by_product, etc.)
create function public.orders_queue(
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
language sql stable security definer set search_path = '' as $function$
  select p.key, p.brand, p.channel, p.source, p.odoo_id, p.odoo_name, p.client_ref, p.cashea_order_id,
         p.customer_name, p.customer_vat, p.phone, p.email, p.amount, p.currency, p.ordered_at,
         p.odoo_state, p.stage, p.stage_since, p.dispatch_name, p.tracking_status, p.shipped, p.paid,
         p.agency, p.tracking_code, p.urgent, p.delivery_address, p.label_at, p.followups,
         p.shop_financial_status, p.shop_gateways, p.conversation_id, p.conversation_number, p.conversation_status,
         p.assignee_name, p.synced_at, p.notice_status, p.notice_at, p.notice_guide,
         p.notice_conversation_id, p.notice_replied, p.stock_blocked, p.stock_avail, p.match_products
    from public.orders_queue_page(p_country, p_stage, p_brand, p_channel, p_q, null, 'asc', 0, coalesce(p_limit, 300)) p
$function$;

revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated, service_role;

-- 3) tv_almacen_feed: separa office_pickup del desglose de pending_dispatch para coincidir 100% con /pedidos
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
end $$;

revoke all on function public.tv_almacen_feed(text, text) from public;
grant execute on function public.tv_almacen_feed(text, text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';
