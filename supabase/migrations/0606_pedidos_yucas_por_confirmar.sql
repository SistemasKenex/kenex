-- 0606 · PEN-15880: orders still to be confirmed that Odoo already shows without inventory get their own place, «Yucas por confirmar».
--
-- «Yucas (sin stock)» keeps only orders confirmed in Odoo (0592, PEN-15843: the warehouse works from it and a quotation
-- reserves nothing). Sales also needs to see, before confirming, which quotations cannot be served: they were mixed with the
-- rest of «Por confirmar». They now leave that tab for «yucas_draft», so the tabs still add up to the pending total.
--
-- Rule: a quotation listed today in «Por confirmar» with a product whose forecast in (0114) ONLINE does not cover the
-- quantity ordered (the figure the seller sees in Odoo). A quotation is not part of that forecast, so it must cover it whole.
-- The TV feed is read without signing in, so it only says «Falta inventario»; the product codes stay in /pedidos.
begin;
set local lock_timeout = '4s';

-- What is short («Falta CT-COF9A»), or null when the order is not a quotation short of inventory
create or replace function app.order_draft_shortage(q public.order_queue)
returns text language plpgsql stable set search_path to '' as $function$
declare v text;
begin
  if q.stage is distinct from 'draft' or q.odoo_state is not distinct from 'sale' or q.odoo_id is null
     or public.order_is_unready_quote(q) then
    return null;
  end if;
  select 'Falta ' || string_agg(x.label, ', ' order by x.label) into v
    from (
      select coalesce(substring(ps.name from '^\[([^\]]+)\]'), ps.name) as label
        from public.order_queue_lines ql
        cross join jsonb_array_elements(ql.lines) e
        join public.product_stock ps on ps.name = e->>'p'
       where ql.odoo_id = q.odoo_id
         and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
         and coalesce(ps.ptype, 'product') <> 'service'
         and ps.forecast is not null
       group by ps.name, ps.forecast
      having ps.forecast < sum(coalesce((e->>'q')::numeric, 0))
    ) x;
  return v;
end $function$;
revoke all on function app.order_draft_shortage(public.order_queue) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.orders_queue_page(p_country text DEFAULT 'VE'::text, p_stage text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text, p_q text DEFAULT NULL::text, p_sort text DEFAULT NULL::text, p_dir text DEFAULT 'asc'::text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 100)
 RETURNS TABLE(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint, customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamp with time zone, odoo_state text, stage text, stage_since timestamp with time zone, dispatch_name text, tracking_status text, shipped boolean, paid boolean, agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamp with time zone, followups integer, shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text, assignee_name text, synced_at timestamp with time zone, notice_status text, notice_at timestamp with time zone, notice_guide text, notice_conversation_id uuid, notice_replied boolean, stock_blocked boolean, stock_avail text, match_products text, total_count bigint, cashea_delivery text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
                and app.order_draft_shortage(q) is null
              when p_stage = 'yucas_draft' then
                q.stage = 'draft'
                and q.stage_since >= now() - interval '7 days'
                and app.order_draft_shortage(q) is not null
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
         case when y.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else coalesce(y.shortage, o.stock_avail) end,
         case when o.odoo_id = any (v_ids) then (
           select string_agg(kenex_meta.product_label(e->>'p') || ' ×' || coalesce(e->>'q', '1'), ', ')
             from public.order_queue_lines l, jsonb_array_elements(l.lines) e
            where l.odoo_id = o.odoo_id and app.product_search_hit(p_q, v_codes, e->>'p')) end,
         n.total,
         o.cashea_delivery
    from o
    cross join n
    cross join lateral (select public.order_is_yuca(qx) as is_yuca, app.order_draft_shortage(qx) as shortage from public.order_queue qx where qx.key = o.key) y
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

CREATE OR REPLACE FUNCTION public.orders_queue_summary(p_country text DEFAULT 'VE'::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text)
 RETURNS TABLE(stage text, n bigint, oldest timestamp with time zone, over_48h bigint, last_24h bigint, cashea_delivered bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
           app.order_draft_shortage(o) is not null as is_draft_yuca,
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
           when a.is_draft_yuca then 'yucas_draft'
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

CREATE OR REPLACE FUNCTION public.tv_pedidos_feed(p_country text DEFAULT 'VE'::text, p_brand text DEFAULT NULL::text, p_stage text DEFAULT NULL::text, p_limit integer DEFAULT 120)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    select o.stage, o.stage_since, public.order_is_yuca(o) as is_yuca, app.order_draft_shortage(o) is not null as is_draft_yuca
      from public.order_queue o
     where o.country = v_country
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = o.odoo_id)
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since >= now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
  ),
  agg as (
    select case when a.is_yuca then 'yucas' when a.is_draft_yuca then 'yucas_draft' else a.stage end as stage,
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
    select q.*, public.order_is_yuca(q) as is_yuca, app.order_draft_shortage(q) as shortage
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
              when v_stage in ('draft', 'confirmed', 'preparing') then q.stage = v_stage and q.stage_since >= now() - interval '7 days' and not public.order_is_yuca(q) and app.order_draft_shortage(q) is null
              when v_stage = 'yucas_draft' then q.stage = 'draft' and q.stage_since >= now() - interval '7 days' and app.order_draft_shortage(q) is not null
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
           case when o.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' when o.shortage is not null then 'Falta inventario' else o.stock_avail end as stock_avail,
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
end $function$;

commit;
