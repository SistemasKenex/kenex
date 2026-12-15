-- 0572 · Pantallas públicas modo TV (/tv/almacen y /tv/pedidos) para proyectar en televisores de bodega y piso de asesores.
-- RPCs de solo lectura (SECURITY DEFINER, grant a anon y authenticated) que devuelven únicamente datos operativos
-- necesarios en pantalla, sin PII sensible (sin teléfonos, correos, cédulas ni direcciones exactas).

create or replace function public.tv_short_name(p_name text)
returns text
language plpgsql immutable set search_path = '' as $$
declare
  cleaned text := trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  parts text[];
begin
  if cleaned = '' then
    return null;
  end if;
  parts := regexp_split_to_array(cleaned, ' ');
  if array_length(parts, 1) >= 2 then
    return initcap(parts[1]) || ' ' || upper(left(parts[2], 1)) || '.';
  end if;
  return initcap(parts[1]);
end $$;

create or replace function public.tv_safe_changes(p_changes jsonb)
returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(
    jsonb_agg(
      case
        when (c->>'field') in ('phone', 'vat', 'email', 'address', 'maps', 'contact') then
          jsonb_build_object(
            'field', c->>'field',
            'label', coalesce(c->>'label', c->>'field'),
            'before', case when c->>'before' is not null then 'Anterior' else null end,
            'after', 'Actualizado (ver en sistema)'
          )
        else
          jsonb_build_object(
            'field', c->>'field',
            'label', coalesce(c->>'label', c->>'field'),
            'before', c->>'before',
            'after', coalesce(c->>'after', '')
          )
      end
    ),
    '[]'::jsonb
  )
  from jsonb_array_elements(coalesce(p_changes, '[]'::jsonb)) c;
$$;

-- 1) Feed TV de Solicitudes de Almacén (/tv/almacen)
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

  return jsonb_build_object(
    'generated_at', now(),
    'country', v_country,
    'brand', v_brand,
    'counts', v_counts,
    'requests', v_requests,
    'to_ventas', v_to_ventas,
    'local_pickups', v_local,
    'print_jobs', v_prints
  );
end $$;

revoke all on function public.tv_almacen_feed(text, text) from public;
grant execute on function public.tv_almacen_feed(text, text) to anon, authenticated;

-- 2) Feed TV de Cola de Pedidos (/tv/pedidos)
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

  select jsonb_build_object('synced_at', m.synced_at, 'last_error', m.last_error)
    into v_meta
    from public.order_queue_meta m
   where m.country = v_country;

  with active as (
    select o.stage, o.stage_since, public.order_is_yuca(o) as is_yuca
      from public.order_queue o
     where o.country = v_country
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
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
       and (case
              when v_stage is null or v_stage = 'pending' then q.stage in ('missing', 'draft', 'confirmed', 'preparing') and q.stage_since >= now() - interval '7 days'
              when v_stage = 'stale' then q.stage in ('missing', 'draft', 'confirmed', 'preparing') and q.stage_since < now() - interval '7 days'
              when v_stage in ('missing', 'draft') then q.stage = v_stage and q.stage_since >= now() - interval '7 days'
              when v_stage in ('confirmed', 'preparing') then q.stage = v_stage and q.stage_since >= now() - interval '7 days' and not public.order_is_yuca(q)
              when v_stage = 'yucas' then q.stage in ('confirmed', 'preparing') and q.stage_since >= now() - interval '7 days' and public.order_is_yuca(q)
              when v_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              else q.stage in ('missing', 'draft', 'confirmed', 'preparing') and q.stage_since >= now() - interval '7 days'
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
           o.is_yuca as stock_blocked, o.stock_avail,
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

notify pgrst, 'reload schema';
