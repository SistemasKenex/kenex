-- 0586 · Pedidos: los cobros y reparaciones de taller no son pedidos (Jesmir, PEN-15804, 17-dic-2026).
-- «En Ventas · Por confirmar aparecen pedidos generados desde la caja de soporte técnico […] el artículo es un Pago taller
-- o Repa taller. Eso no corresponde a ventas ni se procesa en el almacén.» Odoo marca esos artículos (PAGO_TALLER,
-- REPA_TALLER) como servicio (product_stock.ptype = 'service', la misma marca que ya saca a los servicios del stock y del
-- quiebre). Un pedido cuyas líneas son TODAS servicios no pasa por Ventas ni por el almacén: sale de toda la cola
-- (contadores, pestañas, búsqueda en todas las etapas, /tv/pedidos, «Ventas por canal» y pedidos ingresados de la
-- analítica de almacén). Si mezcla un producto real con taller se queda (S76784). /tv/almacen no cambia: solo lee
-- En preparación y Sin despacho, donde un cobro de taller nunca llega.
-- Una sola regla, app.service_only_orders; las funciones de abajo son las vigentes (0581, 0583, 0576, 0535 + permiso
-- de 0537, 0584) con una línea más cada una. orders_queue y orders_by_product la heredan de orders_queue_page.
begin;

-- The orders whose lines are ALL services in Odoo (a product without stock row counts as a product, so an order is
-- never hidden by missing data). Callers exclude them with «not exists (… where so.odoo_id = q.odoo_id)»: a
-- set-returning SQL function without SET/SECURITY DEFINER is inlined in FROM, so Postgres reads the set once per query
-- (an anti-join) instead of checking every order (a per-row check multiplied the time of «Ventas por canal» by five).
-- The index finds the few orders that carry a service product; only those are read line by line.
create index if not exists order_queue_lines_lines_gin on public.order_queue_lines using gin (lines jsonb_path_ops);

create or replace function app.service_only_orders()
returns table(odoo_id integer) language sql stable as $$
  select distinct ql.odoo_id
    from public.product_stock ps
    join public.order_queue_lines ql on ql.lines @> jsonb_build_array(jsonb_build_object('p', ps.name))
   where ps.ptype = 'service'
     and not exists (select 1
                       from jsonb_array_elements(ql.lines) e
                       left join public.product_stock s on s.name = e->>'p'
                      where coalesce(s.ptype, 'product') <> 'service')
$$;
revoke all on function app.service_only_orders() from public, anon, authenticated;

-- 1) counters of /pedidos (0581)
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
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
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
     and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
     and o.stage in ('missing','draft','confirmed','preparing')
     and not public.order_is_unready_quote(o)
     and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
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

-- 2) every tab, the all-stages search and the Excel of /pedidos (0583; orders_queue wraps it)
create or replace function public.orders_queue_page(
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
  total_count bigint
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
  ),
  s as (
    -- sort keys of the table columns (same reading as the screen: «Etapa» descending = oldest first)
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
             -- only computed when sorting by «Lead»: it reads the conversations of every row of the filter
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
         n.total
    from o
    cross join n
    -- «Yuca» only for the rows of the page (it reads the reserved stock of each order)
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

-- 3) public TV screen /tv/pedidos (0576)
create or replace function public.tv_pedidos_feed(
  p_country text default 'VE',
  p_brand text default null,
  p_stage text default null,
  p_limit integer default 120
)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_country text := upper(coalesce(nullif(trim(p_country), ''), 'VE'));
  v_brand text := nullif(lower(trim(coalesce(p_brand, ''))), '');
  v_stage text := nullif(lower(trim(coalesce(p_stage, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 120), 10), 250);
  v_meta jsonb;
  v_summary jsonb;
  v_orders jsonb;
begin
  if not exists (select 1 from public.countries c where c.code = v_country) then
    raise exception 'pais invalido' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'synced_at', m.synced_at,
    'last_error', m.last_error,
    'sync_runs', coalesce(m.sync_runs, 0),
    'cashea_synced_at', (select max(co.synced_at) from public.cashea_orders co where co.country = v_country),
    'stock_synced_at', (select max(ps.updated_at) from public.product_stock ps)
  )
    into v_meta
    from public.order_queue_meta m
   where m.country = v_country;

  with active as (
    select o.stage, o.stage_since, public.order_is_yuca(o) as is_yuca
      from public.order_queue o
     where o.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since >= now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
  ),
  agg as (
    select case when a.is_yuca then 'yucas' else a.stage end as stage,
           count(*)::bigint as n,
           min(a.stage_since) as oldest,
           count(*) filter (where a.stage_since < now() - interval '48 hours')::bigint as over_48h,
           count(*) filter (where a.stage_since >= now() - interval '24 hours')::bigint as last_24h
      from active a
     group by 1
    union all
    select 'stale'::text, count(*)::bigint, min(o.stage_since), count(*)::bigint, 0::bigint
      from public.order_queue o
     where o.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since < now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
    union all
    select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
      from public.order_queue o
     where o.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
       and o.stage = 'shipped'
       and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
       and (v_brand is null or o.brand = v_brand)
  )
  select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) into v_summary from agg;

  with o as (
    select q.*, public.order_is_yuca(q) as is_yuca
      from public.order_queue q
     where q.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
       and not public.order_is_unready_quote(q)
       and (case
              when v_stage is null or v_stage = 'pending' then
                q.stage_since >= now() - interval '7 days'
                and (q.stage in ('missing', 'draft') or (q.stage in ('confirmed', 'preparing') and public.order_is_yuca(q)))
              when v_stage = 'stale' then q.stage in ('missing', 'draft', 'confirmed', 'preparing') and q.stage_since < now() - interval '7 days'
              when v_stage = 'missing' then q.stage = 'missing' and q.stage_since >= now() - interval '7 days'
              when v_stage in ('draft', 'confirmed', 'preparing') then q.stage = v_stage and q.stage_since >= now() - interval '7 days' and not public.order_is_yuca(q)
              when v_stage = 'yucas' then q.stage in ('draft', 'confirmed', 'preparing') and q.stage_since >= now() - interval '7 days' and public.order_is_yuca(q)
              when v_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              else
                q.stage_since >= now() - interval '7 days'
                and (q.stage in ('missing', 'draft') or (q.stage in ('confirmed', 'preparing') and public.order_is_yuca(q)))
            end)
       and (v_brand is null or q.brand = v_brand)
     order by q.urgent desc, q.stage_since asc, q.key
     limit v_limit
  )
  select coalesce(jsonb_agg(to_jsonb(row_out) order by row_out.urgent desc, row_out.stage_since asc, row_out.key), '[]'::jsonb)
    into v_orders
  from (
    select o.key, o.brand, o.channel, o.odoo_name, o.client_ref, o.cashea_order_id,
           public.tv_short_name(o.customer_name) as customer_name,
           o.amount, o.currency, o.ordered_at, o.stage, o.stage_since,
           o.dispatch_name, o.tracking_status, o.shipped, o.agency, o.urgent,
           o.is_yuca as stock_blocked,
           case when o.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else o.stock_avail end as stock_avail,
           cv.number::bigint as conversation_number,
           public.tv_short_name(pr.full_name) as assignee_name
      from o
      left join lateral (
        select c.id, c.number, c.assignee_user_id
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
  ) row_out;

  return jsonb_build_object(
    'generated_at', now(),
    'country', v_country,
    'brand', v_brand,
    'stage', coalesce(v_stage, 'pending'),
    'meta', coalesce(v_meta, '{}'::jsonb),
    'summary', v_summary,
    'orders', v_orders
  );
end $$;

revoke all on function public.tv_pedidos_feed(text, text, text, integer) from public;
grant execute on function public.tv_pedidos_feed(text, text, text, integer) to anon, authenticated;

-- 4) warehouse analytics: only «entered» can hold a service-only order (0535, with the permission of 0537)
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

-- 5) «Ventas por canal» (0584): a workshop charge is not a sale
create or replace function public.orders_sales_by_channel(p_country text default 'VE', p_days int default 7, p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text := coalesce((select c.timezone from public.countries c where c.code = p_country), 'America/Caracas');
  v_today timestamptz := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  -- 0 = today since midnight; otherwise the last p_days days (at most 30, the history the queue keeps)
  v_days int := least(greatest(coalesce(p_days, 7), 0), 30);
  v_since timestamptz := case when v_days = 0 then v_today else now() - make_interval(days => v_days) end;
  v jsonb;
begin
  -- same readers as «Más vendidos» (0545), the card next to it
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))
          or (select app.can(p_country, 'almacen', 'view'))) then
    raise exception 'sin permiso' using errcode = 'insufficient_privilege';
  end if;
  with fx as (
    -- rate of each day of the window: that day's (or the last one before); days before the first saved rate take the first one
    select d::date as day,
           (select r.rate from public.fx_rates r
             where r.country = p_country
             order by (r.valid_on <= d::date) desc, abs(r.valid_on - d::date), (r.source = 'bcv') desc
             limit 1) as rate
      from generate_series((v_since at time zone v_tz)::date, (now() at time zone v_tz)::date, interval '1 day') d
  ),
  o as (
    select q.brand,
           case
             when q.source ~* '(shopify|ecommerce|\mweb\M)' then 'shopify'
             when q.source ~* '(cashea|marketplace)' or q.channel like 'cashea%' then 'cashea'
             when q.channel = 'shopify' then 'shopify'
             else q.channel
           end as family,
           case when upper(coalesce(q.currency, '')) in ('USD', 'US$', '$') then q.amount
                when fx.rate > 0 then q.amount / fx.rate end as usd
      from public.order_queue q
      left join fx on fx.day = (q.ordered_at at time zone v_tz)::date
     where q.country = p_country and q.ordered_at >= v_since
       and q.stage not in ('cancelled', 'returned')
       -- = not public.order_is_unready_quote(q), written out: passing the whole row tripled the time (the test pins both)
       and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
       and (p_brand is null or q.brand = p_brand)
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
  )
  select jsonb_build_object(
    'days', v_days,
    'since', v_since,
    'rate_missing', (select count(*) from o where usd is null),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('family', family, 'brand', brand, 'n', n, 'usd', usd) order by family, brand nulls last)
                        from (select family, brand, count(*) n, round(coalesce(sum(usd), 0), 2) usd from o group by 1, 2) g), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_sales_by_channel(text, int, text) from public, anon;
grant execute on function public.orders_sales_by_channel(text, int, text) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
