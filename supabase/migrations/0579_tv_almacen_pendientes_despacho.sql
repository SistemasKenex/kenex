-- 0579 · Dos mejoras para Almacén y /tv/almacen (Gabriel, 15-dic-2026):
-- 1) Cancelaciones desde Odoo, Cashea o Shopify entran automáticamente a Solicitudes de Almacén (filtro Cancelación),
--    disparando el aviso y pop-up de cancelación en el TV cuando un pedido confirmado aún no ha salido despachado.
-- 2) Panel derecho (listón 15-18%) en /tv/almacen con el total y lista de pedidos pendientes por despachar en almacén
--    (En preparación + Sin despacho, últimos 7 días, excluyendo Yucas), visible en cualquier filtro.
begin;

-- 1) Guardar cancelledAt de Shopify en shopify_order_refs y order_queue
alter table public.shopify_order_refs
  add column if not exists shop_cancelled_at timestamptz;

alter table public.order_queue
  add column if not exists shop_cancelled_at timestamptz;

create or replace function public.order_queue_apply_shopify(p_rows jsonb)
returns integer
language plpgsql security definer set search_path to '' as $function$
declare n integer;
begin
  insert into public.shopify_order_refs as s (
    name, country, brand, cashea_order_id, financial_status, gateways, shop_created_at, shop_updated_at, shop_cancelled_at, synced_at
  )
  select upper(r->>'name'),
         coalesce(r->>'country', 'VE'),
         r->>'brand',
         nullif(r->>'cashea_order_id', '')::bigint,
         r->>'financial_status',
         (select array_agg(g) from jsonb_array_elements_text(coalesce(r->'gateways', '[]'::jsonb)) g),
         (r->>'created_at')::timestamptz,
         (r->>'updated_at')::timestamptz,
         nullif(r->>'cancelled_at', '')::timestamptz,
         now()
    from jsonb_array_elements(p_rows) r
  on conflict (name) do update set
    cashea_order_id = coalesce(excluded.cashea_order_id, s.cashea_order_id),
    financial_status = excluded.financial_status,
    gateways = excluded.gateways,
    shop_updated_at = excluded.shop_updated_at,
    shop_cancelled_at = coalesce(excluded.shop_cancelled_at, s.shop_cancelled_at),
    synced_at = now();
  get diagnostics n = row_count;

  update public.order_queue q set
    cashea_order_id = coalesce(q.cashea_order_id, s.cashea_order_id),
    channel = case when s.cashea_order_id is not null then 'cashea_web' else q.channel end,
    shop_financial_status = s.financial_status,
    shop_gateways = s.gateways,
    shop_cancelled_at = coalesce(s.shop_cancelled_at, q.shop_cancelled_at)
    from public.shopify_order_refs s, jsonb_array_elements(p_rows) r
   where s.name = upper(r->>'name')
     and q.client_ref is not null
     and upper(q.client_ref) = s.name
     and (
       q.cashea_order_id is distinct from coalesce(q.cashea_order_id, s.cashea_order_id)
       or q.shop_financial_status is distinct from s.financial_status
       or q.shop_gateways is distinct from s.gateways
       or q.shop_cancelled_at is distinct from coalesce(s.shop_cancelled_at, q.shop_cancelled_at)
     );
  return n;
end $function$;

-- 2) Trigger unificado: cancelación desde Odoo, Cashea o Shopify -> Solicitud de Almacén (kind = 'cancelacion')
create or replace function kenex_meta.order_queue_cancel_to_warehouse()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_origin text := null;
  v_ref text;
  v_conv uuid;
  v_before text;
  v_after text;
  v_req_id uuid;
begin
  -- Solo pedidos que tienen registro confirmado en Odoo y no han salido despachados/entregados
  if new.odoo_id is null or coalesce(new.shipped, false) or coalesce(old.stage, '') in ('shipped', 'delivered') then
    return new;
  end if;

  if new.odoo_state = 'cancel' and coalesce(old.odoo_state, '') in ('sale', 'done') then
    v_origin := 'Odoo';
    v_before := 'Confirmado';
    v_after := 'Cancelado en Odoo';
  elsif upper(coalesce(new.cashea_status, '')) = 'CANCELLED'
        and upper(coalesce(old.cashea_status, '')) <> 'CANCELLED'
        and coalesce(new.odoo_state, '') in ('sale', 'done') then
    v_origin := 'Cashea';
    v_before := 'Confirmado';
    v_after := 'Cancelado en Cashea';
  elsif (
          (new.shop_cancelled_at is not null and old.shop_cancelled_at is null)
          or (
            upper(coalesce(new.shop_financial_status, '')) in ('VOIDED', 'REFUNDED')
            and upper(coalesce(old.shop_financial_status, '')) not in ('VOIDED', 'REFUNDED')
          )
        )
        and coalesce(new.odoo_state, '') in ('sale', 'done') then
    v_origin := 'Shopify';
    v_before := 'Confirmado';
    v_after := 'Cancelado en Shopify';
  end if;

  if v_origin is null then
    return new;
  end if;

  v_ref := coalesce(nullif(trim(new.client_ref), ''), new.odoo_name, new.key);

  -- Evitar duplicados si Odoo chatter u otra plataforma ya abrió una cancelación reciente para el mismo pedido
  if exists (
    select 1
      from public.warehouse_requests wr
     where wr.country = new.country
       and wr.direction = 'to_almacen'
       and wr.kind = 'cancelacion'
       and wr.status in ('pending', 'verified')
       and (
         wr.odoo_order_id = new.odoo_id
         or (wr.order_ref is not null and upper(wr.order_ref) = upper(v_ref))
       )
       and wr.created_at > now() - interval '24 hours'
  ) then
    return new;
  end if;

  select co.conversation_id into v_conv
    from public.conversation_orders co
   where co.odoo_order_id = new.odoo_id
      or upper(co.ref) in (upper(coalesce(new.odoo_name, '')), upper(coalesce(new.client_ref, '')))
   order by co.linked_at desc nulls last
   limit 1;

  insert into public.warehouse_requests (
    country, brand, source, direction, kind, status, title, detail, order_ref,
    odoo_order_id, odoo_model, odoo_res_id, odoo_author, changes, notes, conversation_id
  )
  values (
    new.country,
    new.brand,
    'odoo',
    'to_almacen',
    'cancelacion',
    'pending',
    left('Pedido ' || v_ref || ' · cancelado en ' || v_origin || ' — parar despacho', 200),
    'Cancelación detectada automáticamente en ' || v_origin || '. Detener empaque o salida.',
    v_ref,
    new.odoo_id,
    'sale.order',
    new.odoo_id,
    v_origin,
    jsonb_build_array(
      jsonb_build_object(
        'field', 'state',
        'label', 'Estado (' || v_origin || ')',
        'before', v_before,
        'after', v_after
      )
    ),
    '[]'::jsonb,
    v_conv
  )
  returning id into v_req_id;

  insert into public.warehouse_request_events (request_id, kind, to_status, body)
  values (v_req_id, 'created', 'pending', 'Cancelación detectada automáticamente desde ' || v_origin);

  return new;
end $$;

drop trigger if exists trg_order_queue_cancel_to_wh on public.order_queue;
create trigger trg_order_queue_cancel_to_wh
  after update of odoo_state, cashea_status, shop_financial_status, shop_cancelled_at on public.order_queue
  for each row execute function kenex_meta.order_queue_cancel_to_warehouse();

-- Semilla de hoy: pedidos confirmados sin despachar de hoy que ya están cancelados en Cashea o Shopify
with today_cancels as (
  select q.country, q.brand, q.odoo_id,
         coalesce(nullif(trim(q.client_ref), ''), q.odoo_name, q.key) as order_ref,
         case
           when upper(coalesce(q.cashea_status, '')) = 'CANCELLED' then 'Cashea'
           else 'Shopify'
         end as origin
    from public.order_queue q
   where q.country = 'VE'
     and q.odoo_id is not null
     and q.odoo_state in ('sale', 'done')
     and not coalesce(q.shipped, false)
     and q.stage in ('preparing', 'confirmed')
     and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (
       upper(coalesce(q.cashea_status, '')) = 'CANCELLED'
       or q.shop_cancelled_at is not null
       or upper(coalesce(q.shop_financial_status, '')) in ('VOIDED', 'REFUNDED')
     )
     and not exists (
       select 1
         from public.warehouse_requests wr
        where wr.country = q.country
          and wr.direction = 'to_almacen'
          and wr.kind = 'cancelacion'
          and wr.status in ('pending', 'verified')
          and (wr.odoo_order_id = q.odoo_id or upper(coalesce(wr.order_ref, '')) = upper(coalesce(nullif(trim(q.client_ref), ''), q.odoo_name, q.key)))
     )
)
insert into public.warehouse_requests (
  country, brand, source, direction, kind, status, title, detail, order_ref,
  odoo_order_id, odoo_model, odoo_res_id, odoo_author, changes, notes
)
select tc.country, tc.brand, 'odoo', 'to_almacen', 'cancelacion', 'pending',
       left('Pedido ' || tc.order_ref || ' · cancelado en ' || tc.origin || ' — parar despacho', 200),
       'Cancelación detectada automáticamente en ' || tc.origin || '. Detener empaque o salida.',
       tc.order_ref, tc.odoo_id, 'sale.order', tc.odoo_id, tc.origin,
       jsonb_build_array(
         jsonb_build_object(
           'field', 'state',
           'label', 'Estado (' || tc.origin || ')',
           'before', 'Confirmado',
           'after', 'Cancelado en ' || tc.origin
         )
       ),
       '[]'::jsonb
  from today_cancels tc;

-- 3) tv_almacen_feed: agrega pending_dispatch (total + En preparación + Sin despacho + lista sin PII)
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

  -- Pedidos pendientes de despacho en almacén (En preparación + Sin despacho, últimos 7 días, excluyendo Yucas)
  with pd as (
    select q.key,
           coalesce(nullif(trim(q.client_ref), ''), q.odoo_name, q.key) as order_ref,
           q.brand,
           q.stage,
           q.stage_since,
           q.agency,
           q.urgent
      from public.order_queue q
     where q.country = v_country
       and q.stage in ('preparing', 'confirmed')
       and q.stage_since >= now() - interval '7 days'
       and not public.order_is_yuca(q)
       and (v_brand is null or q.brand = v_brand)
  ),
  pd_top as (
    select * from pd
     order by urgent desc, stage_since asc, key
     limit 160
  )
  select jsonb_build_object(
    'total', (select count(*)::bigint from pd),
    'preparing', (select count(*)::bigint from pd where stage = 'preparing'),
    'confirmed', (select count(*)::bigint from pd where stage = 'confirmed'),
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
