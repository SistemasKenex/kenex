-- 0550 · Search orders by product (Kenex, PEN-15673, 10-dic-2026: «que se pueda buscar por productos en el buscador,
-- para saber qué pedidos están pidiendo cierto artículo»). The Pedidos search box also matches a SKU prefix or every
-- word of the catalog name against the order lines (order_queue_lines, filled since 0545); each row returns
-- match_products («VIVA 2 · Rose Gold ×1») so the advisor sees why it matched. orders_products reuses the same search
-- and now returns the product name.
begin;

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
  v_codes text[];  -- 0550: catalog SKUs whose code or name matches the search
  v_ids int[];     -- 0550: Odoo orders that contain one of them
  v_pref text := replace(replace(replace(upper(coalesce(qq, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  -- 0550 (PEN-15673): search by product. A SKU prefix («CT-VIVA2») or every word of the catalog name («viva rose»)
  -- finds the orders whose lines contain it; the row says which products matched.
  if qq is not null and length(qq) >= 3 and app.norm_text(qq) ~ '[a-z0-9]' then
    select array_agg(distinct v.sku) into v_codes
      from public.catalog_variants v join public.catalog_products p on p.id = v.product_id
     where upper(v.sku) like v_pref
        or app.norm_text(p.title || ' ' || coalesce(nullif(v.title, 'Default Title'), '')) like all (
             array(select '%' || w || '%' from unnest(string_to_array(app.norm_text(qq), ' ')) w where w <> ''));
    select array_agg(l.odoo_id) into v_ids
      from public.order_queue_lines l
     where exists (select 1 from jsonb_array_elements(l.lines) e
                    where e->>'p' = any (coalesce(v_codes, '{}')) or upper(e->>'p') like v_pref);
  end if;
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
            where l.odoo_id = o.odoo_id and (e->>'p' = any (coalesce(v_codes, '{}')) or upper(e->>'p') like v_pref)) end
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
;
revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.orders_products(p_country text DEFAULT 'VE'::text, p_stage text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text, p_q text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb;
begin
  with o as (select distinct oq.odoo_id from public.orders_queue(p_country, p_stage, p_brand, p_channel, p_q, 20000) oq where oq.odoo_id is not null),
  l as (
    select o.odoo_id, e->>'p' p, coalesce((e->>'q')::numeric, 0) qty
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
  ),
  g as (select l.p, sum(l.qty) qty, count(distinct l.odoo_id) n from l left join public.product_stock ps on ps.name = l.p
         where coalesce(ps.ptype, 'product') <> 'service' group by l.p)
  select jsonb_build_object(
    'orders', (select count(*) from o),
    'with_lines', (select count(*) from o where exists (select 1 from public.order_queue_lines ql where ql.odoo_id = o.odoo_id)),
    'stock_at', (select max(updated_at) from public.product_stock),
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', g.p, 'name', kenex_meta.product_label(g.p), 'q', g.qty, 'n', g.n, 'on_hand', s.on_hand, 'free', s.free,
                                                          'forecast', s.forecast, 'total', s.total) order by g.qty desc, g.p)
                         from g left join public.product_stock s on s.name = g.p), '[]'::jsonb)
  ) into v;
  return v;
end $function$
;

commit;
