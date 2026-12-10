-- 0551 · Product search everywhere (PEN-15673 reopened, 10-dic-2026: «no permite buscar el producto, intenta buscar en
-- shopify pero da error»). The ⌘K search showed «Productos · Shopify» results that opened the Catálogo, a module many
-- roles cannot see, and its «Pedidos» group did not match products. One shared matcher now serves the Pedidos box and
-- ⌘K: app.product_search_codes (catalog SKUs whose code starts with, or whose name contains every word of, the search),
-- app.product_search_orders (Odoo orders whose lines hold them) and app.product_search_hit (one line).
begin;

create or replace function app.product_search_codes(p_q text)
returns text[] language sql stable set search_path = '' as $$
  with s as (select btrim(coalesce(p_q, '')) q, app.norm_text(btrim(coalesce(p_q, ''))) n)
  select array_agg(distinct v.sku)
    from s, public.catalog_variants v join public.catalog_products p on p.id = v.product_id
   where length(s.q) >= 3 and s.n ~ '[a-z0-9]'
     and (upper(v.sku) like app.like_escape(upper(s.q)) || '%'
          or app.norm_text(p.title || ' ' || coalesce(nullif(v.title, 'Default Title'), '')) like all (
               array(select '%' || w || '%' from unnest(string_to_array(s.n, ' ')) w where w <> '')));
$$;

create or replace function app.product_search_hit(p_q text, p_codes text[], p_code text)
returns boolean language sql stable set search_path = '' as $$
  select p_code = any (coalesce(p_codes, '{}'));
$$;

create or replace function app.product_search_orders(p_q text, p_codes text[])
returns int[] language sql stable set search_path = '' as $$
  -- hash join against the codes: a broad word («correa») can match hundreds of SKUs
  select array_agg(distinct l.odoo_id)
    from public.order_queue_lines l
   cross join lateral jsonb_array_elements(l.lines) e
    join unnest(p_codes) c(code) on c.code = e->>'p'
   where cardinality(p_codes) > 0;
$$;

revoke all on function app.product_search_codes(text), app.product_search_hit(text, text[], text),
                       app.product_search_orders(text, text[]) from public, anon, authenticated;

drop function if exists public.orders_queue(text, text, text, text, text, integer);
create function public.orders_queue(p_country text DEFAULT 'VE'::text, p_stage text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text, p_q text DEFAULT NULL::text, p_limit integer DEFAULT 300)
 RETURNS TABLE(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint, customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamp with time zone, odoo_state text, stage text, stage_since timestamp with time zone, dispatch_name text, tracking_status text, shipped boolean, paid boolean, agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamp with time zone, followups integer, shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text, assignee_name text, synced_at timestamp with time zone, notice_status text, notice_at timestamp with time zone, notice_guide text, notice_conversation_id uuid, notice_replied boolean, stock_blocked boolean, stock_avail text, match_products text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_codes text[] := app.product_search_codes(p_q);  -- 0551: shared with the ⌘K search
  v_ids int[] := app.product_search_orders(p_q, v_codes);
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  -- 0550/0551 (PEN-15673): search by product (SKU prefix or every word of the catalog name); the row says what matched.
  return query
  with o as (
    select q.*, public.order_is_yuca(q) as is_yuca
      from public.order_queue q
     where q.country = p_country
       and (case
              when p_stage is null then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since < now() - interval '7 days'
              when p_stage in ('missing','draft') then q.stage = p_stage and q.stage_since >= now() - interval '7 days'
              when p_stage in ('confirmed','preparing') then q.stage = p_stage and q.stage_since >= now() - interval '7 days' and not public.order_is_yuca(q)
              when p_stage = 'yucas' then q.stage in ('confirmed','preparing') and q.stage_since >= now() - interval '7 days' and public.order_is_yuca(q)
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
         o.is_yuca, o.stock_avail,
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
end $function$
;;
revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated, service_role;

create or replace function public.search_orders(p_q text, p_country text DEFAULT 'VE'::text, p_limit integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_code text := upper(regexp_replace(v_q, '[\s#\-\.]', '', 'g'));
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
  v_norm text := app.norm_text(v_q);
  v_lim int := greatest(1, least(coalesce(p_limit, 6), 50));
  v_phone text;
  v_name_keys text[] := '{}';
  v_prod_ids int[];  -- 0551: orders that contain the product searched
  r jsonb;
begin
  if char_length(v_q) < 2 then return '[]'::jsonb; end if;
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then return '[]'::jsonb; end if;
  v_prod_ids := app.product_search_orders(v_q, app.product_search_codes(v_q));
  if v_q ~ '^[\s\d\+\-\(\)\.]+$' and length(v_digits) >= 7 then
    v_phone := right(ltrim(v_digits, '0'), 10);
  end if;
  -- names go through the trigram index first (17k orders: a per-row unaccent took most of the time)
  if char_length(v_norm) >= 3 and v_q !~ '\d' then
    select coalesce(array_agg(q.key), '{}') into v_name_keys from (
      select q.key from public.order_queue q
       where q.country = p_country and app.norm_text(q.customer_name) like '%' || replace(app.like_escape(v_norm), ' ', '%') || '%'
       order by q.ordered_at desc nulls last limit 200) q;
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) - 'score' order by x.score desc, x.ordered_at desc nulls last), '[]') into r
    from (
      select q.key, q.brand, q.odoo_name, q.client_ref, q.cashea_order_id, q.customer_name, q.phone_e164, q.stage, q.agency,
             q.tracking_code, d.tracking_number as mrw_number, q.amount, q.currency, q.ordered_at, q.channel,
             case when upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code then 'pedido'
                  when length(v_digits) >= 6 and (q.cashea_order_id::text = v_digits or q.cashea_ref like v_digits || '%') then 'cashea'
                  when length(v_digits) >= 8 and (d.tracking_number = v_digits or regexp_replace(coalesce(q.tracking_code, ''), '\D', '', 'g') = v_digits) then 'guia'
                  when length(v_code) >= 6 and upper(q.tracking_code) like '%' || v_code || '%' then 'guia'
                  when length(v_digits) between 6 and 9 and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits then 'cedula'
                  when v_phone is not null and regexp_replace(coalesce(q.phone_e164, q.phone, ''), '\D', '', 'g') like '%' || v_phone then 'telefono'
                  when q.email is not null and lower(q.email) = lower(v_q) then 'correo'
                  when q.odoo_id = any (v_prod_ids) and not (q.key = any (v_name_keys)) then 'producto'
                  else 'nombre' end as matched_by,
             case when upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code or q.cashea_order_id::text = v_digits or d.tracking_number = v_digits then 3
                  when v_phone is not null or length(v_digits) >= 6 then 2
                  else coalesce(extensions.word_similarity(v_norm, app.norm_text(q.customer_name)), 0) end as score
        from public.order_queue q
        left join public.dispatch_labels d on d.dispatch_id = q.dispatch_id
       where q.country = p_country
         and (   upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code
              or (length(v_digits) >= 6 and v_digits = regexp_replace(v_q, '[\s#\-\.]', '', 'g')
                  and (q.cashea_order_id::text = v_digits or q.cashea_ref like v_digits || '%'
                       or d.tracking_number = v_digits or regexp_replace(coalesce(q.tracking_code, ''), '\D', '', 'g') = v_digits
                       or (length(v_digits) between 6 and 9 and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits)))
              or (length(v_code) >= 6 and upper(q.tracking_code) like '%' || v_code || '%')
              or (v_phone is not null and regexp_replace(coalesce(q.phone_e164, q.phone, ''), '\D', '', 'g') like '%' || v_phone)
              or (v_q ~ '^[VvEeJjGgPp]-?\d{6,9}$' and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits)
              or (char_length(v_q) >= 3 and v_q ~ '@' and lower(q.email) like '%' || app.like_escape(lower(v_q)) || '%')
              or q.key = any (v_name_keys)
              or q.odoo_id = any (v_prod_ids))
       order by score desc, q.ordered_at desc nulls last
       limit v_lim) x;
  return r;
end $function$;

commit;
