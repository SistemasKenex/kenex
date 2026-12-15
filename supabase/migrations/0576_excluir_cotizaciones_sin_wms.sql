-- 0576 · Excluir cotizaciones en Odoo sin «Estado en WMS» de «Por confirmar» y de «Yucas» (Gabriel, 15-dic-2026).
-- Las cotizaciones en stage = 'draft' cuyo campo wms_state (it_estado_en_wms en Odoo) está vacío o nulo son
-- presupuestos que apenas se están armando y no tienen acción operativa todavía.
-- Se excluyen de:
--   - public.order_is_yuca (para que tampoco caigan en Yucas)
--   - public.orders_queue (Pendientes, Por confirmar, Yucas y Más de 7 días; siguen buscables si se filtra Todos)
--   - public.orders_queue_summary (contadores del módulo /pedidos)
--   - public.tv_pedidos_feed (pantalla pública de TV /tv/pedidos)
begin;

-- 1) Helper: cotización en borrador sin estado en WMS
create or replace function public.order_is_unready_quote(q public.order_queue)
returns boolean language sql immutable set search_path = '' as $$
  select q.stage = 'draft'
     and nullif(trim(coalesce(q.wms_state, '')), '') is null;
$$;

-- 2) order_is_yuca: draft sin stock solo cuenta si ya tiene Estado en WMS
create or replace function public.order_is_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select (
    q.stage in ('preparing', 'confirmed')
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
  ) or (
    q.stage = 'draft'
    and not public.order_is_unready_quote(q)
    and q.odoo_id is not null
    and exists (
      select 1
        from public.order_queue_lines ql,
             jsonb_array_elements(ql.lines) e
        join public.product_stock ps on ps.name = e->>'p'
       where ql.odoo_id = q.odoo_id
         and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
         and coalesce(ps.ptype, 'product') <> 'service'
         and coalesce(ps.free, ps.on_hand) is not null
         and coalesce(ps.free, ps.on_hand) < coalesce((e->>'q')::numeric, 0)
    )
  );
$$;

-- 3) orders_queue_summary: excluye cotizaciones draft sin Estado en WMS de activos y >7 días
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
    select o.stage, o.stage_since, public.order_is_yuca(o) as is_yuca
      from public.order_queue o
     where o.country = p_country
       and o.stage in ('missing','draft','confirmed','preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since >= now() - interval '7 days'
       and (p_brand is null or o.brand = p_brand)
       and (p_channel is null or o.channel = p_channel)
  )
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

-- 4) orders_queue: excluye cotizaciones draft sin Estado en WMS de Pendientes, Por confirmar, Yucas y >7 días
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
              when p_stage = 'missing' then q.stage = 'missing' and q.stage_since >= now() - interval '7 days'
              when p_stage in ('draft','confirmed','preparing') then
                q.stage = p_stage
                and not public.order_is_unready_quote(q)
                and q.stage_since >= now() - interval '7 days'
                and not public.order_is_yuca(q)
              when p_stage = 'yucas' then
                q.stage in ('draft','confirmed','preparing')
                and not public.order_is_unready_quote(q)
                and q.stage_since >= now() - interval '7 days'
                and public.order_is_yuca(q)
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

-- 5) tv_pedidos_feed: excluye cotizaciones draft sin Estado en WMS de resumen y tabla de TV (/tv/pedidos)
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
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and not public.order_is_unready_quote(o)
       and o.stage_since < now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
    union all
    select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
      from public.order_queue o
     where o.country = v_country
       and o.stage = 'shipped'
       and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
       and (v_brand is null or o.brand = v_brand)
  )
  select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) into v_summary from agg;

  with o as (
    select q.*, public.order_is_yuca(q) as is_yuca
      from public.order_queue q
     where q.country = v_country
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

commit;

notify pgrst, 'reload schema';
