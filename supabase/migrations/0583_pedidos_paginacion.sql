-- 0583 · Pedidos: paginación real de la cola (16-dic-2026, PEN-15783).
-- «Más de 7 días» tenía 708 pedidos y la pantalla mostraba solo los 300 más antiguos (tope fijo de orders_queue). Pedro
-- (16-dic): «creo mejor paginacion». orders_queue_page devuelve una página ya ordenada (offset + tamaño) y el total del
-- filtro, con el orden de las columnas de la tabla hecho en el servidor para que ordenar y paginar den lo mismo.
-- orders_queue (TV Almacén, Excel, búsquedas rápidas) queda como envoltorio de orders_queue_page: los filtros por etapa
-- viven en un solo lugar. Al cambiar una regla de etapa, editar orders_queue_page (no copiar el cuerpo viejo de 0581).
-- Solo aditiva: misma firma y mismas columnas de orders_queue; nada de datos cambia.
begin;

-- the conversation of an order (same rule as the lateral join of 0581): linked by Odoo id, by reference, or by phone.
-- A set-returning SQL function without SET/SECURITY DEFINER so Postgres inlines it as the old lateral join (every name
-- is schema-qualified, so the caller's search_path does not matter).
drop function if exists app.order_queue_conversation(text, integer, text, text, bigint, text);
create function app.order_queue_conversation(p_country text, p_odoo_id integer, p_odoo_name text, p_client_ref text,
                                             p_cashea_order_id bigint, p_phone_e164 text)
returns table(id uuid, number bigint, status text, assignee_user_id uuid) language sql stable as $$
  select c.id, c.number::bigint, c.status::text, c.assignee_user_id
    from public.conversations c
   where c.id in (
           select co.conversation_id from public.conversation_orders co where co.odoo_order_id = p_odoo_id
           union
           select co.conversation_id from public.conversation_orders co
            where upper(co.ref) in (upper(p_odoo_name), upper(p_client_ref), p_cashea_order_id::text)
           union
           select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
            where p_phone_e164 is not null and ct.country = p_country and ct.phone_e164 = p_phone_e164)
   order by c.last_message_at desc nulls last
   limit 1
$$;
revoke all on function app.order_queue_conversation(text, integer, text, text, bigint, text) from public, anon, authenticated;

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

-- orders_queue keeps its signature, columns and order (urgent first, oldest first): first page of orders_queue_page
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

commit;
