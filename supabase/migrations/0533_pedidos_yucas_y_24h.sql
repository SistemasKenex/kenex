-- 0533 · Pedidos: filtro y tarjeta «Yucas» (órdenes en En preparación o Sin despacho que no se pueden procesar porque
-- falta inventario en el almacén ONLINE), conteo de últimas 24 h en las tarjetas de almacén y disponibilidad real desde
-- las transferencias de salida de Odoo (stock.picking: show_check_availability / state confirmed|waiting). Gabriel, 10-dic-2026.

alter table public.order_queue
  add column if not exists stock_blocked boolean,
  add column if not exists stock_avail text,
  add column if not exists stock_checked_at timestamptz;

create index if not exists idx_order_queue_stock_blocked
  on public.order_queue (country, stage, stage_since)
  where stock_blocked is true;

comment on column public.order_queue.stock_blocked is 'True cuando la entrega saliente abierta en Odoo (0114) ONLINE tiene productos sin reservar (show_check_availability o state confirmed/waiting). 0533.';
comment on column public.order_queue.stock_avail is 'Texto de disponibilidad de Odoo (products_availability: No disponible, Exp …, Disponible). 0533.';

-- Una orden pendiente en almacén (preparing / confirmed) es «Yuca» si Odoo marca su entrega abierta sin inventario reservado
-- (stock_blocked = true); antes de la primera verificación de picking cae al chequeo contra product_stock (on_hand < qty).
create or replace function public.order_is_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select q.stage in ('preparing', 'confirmed')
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
    );
$$;

-- IDs de pedidos pendientes en almacén con entrega abierta para revisar disponibilidad real en stock.picking (guardian cada minuto)
create or replace function public.order_queue_stock_wanted(p_country text default 'VE')
returns int[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct q.odoo_id), '{}')
    from public.order_queue q
   where q.country = p_country
     and q.odoo_id is not null
     and q.stage in ('preparing', 'confirmed')
     and q.stage_since >= now() - interval '7 days'
     and (q.odoo_delivery in ('pending', 'partial') or q.stock_blocked is true);
$$;
revoke all on function public.order_queue_stock_wanted(text) from public, anon, authenticated;
grant execute on function public.order_queue_stock_wanted(text) to service_role;

-- Aplica el resultado de la lectura de stock.picking en Odoo sobre order_queue
create or replace function public.order_queue_set_stock_block(p_country text, p_checked_ids int[], p_blocked jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare n_blk int := 0;
begin
  -- Limpia órdenes que ya salieron de preparing/confirmed o cuya entrega ya cerró
  update public.order_queue q
     set stock_blocked = false, stock_avail = null, stock_checked_at = now()
   where q.country = p_country
     and q.stock_blocked is true
     and (q.stage not in ('preparing', 'confirmed') or coalesce(q.odoo_delivery, '') not in ('pending', 'partial'));

  -- Marca como disponibles todas las revisadas en este ciclo
  if coalesce(array_length(p_checked_ids, 1), 0) > 0 then
    update public.order_queue q
       set stock_blocked = false, stock_avail = null, stock_checked_at = now()
     where q.country = p_country
       and q.odoo_id = any(p_checked_ids);
  end if;

  -- Marca como Yucas las que tienen productos sin reservar en su entrega abierta
  if jsonb_typeof(p_blocked) = 'array' and jsonb_array_length(p_blocked) > 0 then
    with b as (
      select distinct on ((r->>'odoo_id')::int)
             (r->>'odoo_id')::int as odoo_id,
             nullif(trim(coalesce(r->>'avail', '')), '') as avail
        from jsonb_array_elements(p_blocked) r
       order by (r->>'odoo_id')::int, (case when r->>'avail' ilike 'no disponible%' then 0 else 1 end)
    )
    update public.order_queue q
       set stock_blocked = true,
           stock_avail = b.avail,
           stock_checked_at = now()
      from b
     where q.country = p_country
       and q.odoo_id = b.odoo_id;
    get diagnostics n_blk = row_count;
  end if;

  return n_blk;
end $$;
revoke all on function public.order_queue_set_stock_block(text, int[], jsonb) from public, anon, authenticated;
grant execute on function public.order_queue_set_stock_block(text, int[], jsonb) to service_role;

-- Cola de pedidos: separa Yucas fuera de preparing/confirmed y agrega el filtro p_stage = 'yucas' + campos stock_blocked/stock_avail
drop function if exists public.orders_queue(text, text, text, text, text, integer);
create function public.orders_queue(p_country text default 'VE', p_stage text default null, p_brand text default null,
                                    p_channel text default null, p_q text default null, p_limit integer default 300)
returns table(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
              customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
              odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
              agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
              shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text,
              assignee_name text, synced_at timestamptz,
              notice_status text, notice_at timestamptz, notice_guide text, notice_conversation_id uuid, notice_replied boolean,
              stock_blocked boolean, stock_avail text)
language plpgsql stable security definer set search_path = '' as $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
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
            or q.email ilike '%' || qq || '%')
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
         o.is_yuca, o.stock_avail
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
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated;

-- Resumen de tarjetas KPI: separa Yucas de preparing/confirmed y agrega last_24h a cada etapa
drop function if exists public.orders_queue_summary(text, text, text);
create function public.orders_queue_summary(p_country text default 'VE', p_brand text default null, p_channel text default null)
returns table(stage text, n bigint, oldest timestamptz, over_48h bigint, last_24h bigint)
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
   where o.country = p_country and o.stage in ('missing','draft','confirmed','preparing') and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
    from public.order_queue o
   where o.country = p_country and o.stage = 'shipped'
     and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel);
end $function$;
revoke all on function public.orders_queue_summary(text, text, text) from public, anon;
grant execute on function public.orders_queue_summary(text, text, text) to authenticated;

notify pgrst, 'reload schema';
