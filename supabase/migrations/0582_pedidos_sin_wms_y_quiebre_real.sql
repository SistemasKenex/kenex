-- 0582 · Pedidos: lo que el almacén todavía no tiene y el quiebre real contra ONLINE (15-dic-2026).
-- PEN-15778 (Zulay) y PEN-15764 (Delia): un pedido confirmado en Odoo sin «Estado en WMS» y sin despacho no ha pasado al
-- almacén (ventas aún no lo completa: S77529 estuvo así del 12 al 15-dic, sin tipo de envío ni agencia). Caía en «Sin
-- despacho», en «Yucas» o, pasadas 24 h, en «Yucas» de Almacén (0581). Ahora es «Por confirmar» del lado de Ventas; sin
-- inventario reservado va a «Yucas» de Ventas (regla de 0573). Sigue visible: no es una cotización en armado (0576).
-- PEN-15763 (Delia): el cuadro de quiebre sumaba cotizaciones (S76384: 15 bocinas que nadie reservó) y pedidos cuya
-- entrega no sale de ONLINE. Ahora cuenta solo pedidos confirmados con entrega abierta y nunca más de lo que Odoo tiene
-- saliendo de ONLINE para ese producto (columna «Saliente» de Existencias).
begin;

alter table public.product_stock add column if not exists outgoing numeric;
comment on column public.product_stock.outgoing is 'Saliente en ONLINE según Odoo (outgoing_qty con el almacén 0114): lo que los pedidos tienen comprometido. 0582.';

create or replace function public.product_stock_set(p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with up as (
    insert into public.product_stock (name, product_id, on_hand, free, forecast, outgoing, total, ptype, updated_at)
    select r->>'name', (r->>'product_id')::int, (r->>'on_hand')::numeric, (r->>'free')::numeric, (r->>'forecast')::numeric,
           (r->>'outgoing')::numeric, (r->>'total')::numeric, r->>'ptype', now()
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (name) do update set product_id = excluded.product_id, on_hand = excluded.on_hand, free = excluded.free,
      forecast = excluded.forecast, outgoing = coalesce(excluded.outgoing, public.product_stock.outgoing),
      total = excluded.total, ptype = excluded.ptype, updated_at = now()
    returning 1
  ) select count(*)::int from up;
$$;
revoke all on function public.product_stock_set(jsonb) from public, anon, authenticated;
grant execute on function public.product_stock_set(jsonb) to service_role;

create or replace function kenex_meta.order_stage(q public.order_queue)
returns text language sql immutable set search_path = '' as $function$
  select case
    when q.key like 'c:%' then 'missing'
    when q.odoo_state = 'cancel' then 'cancelled'
    -- el despacho manda sobre el estado del pedido: hay borradores cuyo despacho ya salió (SCU27930, 8-dic)
    when q.tracking_status ilike 'entregad%' then 'delivered'
    when q.tracking_status ilike 'devuel%' then 'returned'
    when q.shipped or q.tracking_status ilike any (array['enviad%','en ruta%']) then 'shipped'
    when q.odoo_state in ('draft','sent','presale') then 'draft'
    -- 0515/0516: el WMS manda en lo que está en bodega, si el pedido está confirmado con la entrega abierta
    when q.odoo_state = 'sale' and q.odoo_delivery in ('pending','partial') and q.wms_state ilike 'listo para despachar%' then 'confirmed'
    when q.odoo_state = 'sale' and q.odoo_delivery in ('pending','partial')
         and q.wms_state ilike any (array['recibido%','preparaci%','revisi%','lista de empaque%']) then 'preparing'
    when q.dispatch_id is not null and q.wms_state is null then 'preparing'
    -- sin despacho en Odoo pero Cashea dice entregada: salió por la caja (facturado en el PdV, transferencia cancelada)
    when q.cashea_delivery = 'DELIVERED' then 'delivered'
    -- 0582: confirmado sin estado en el WMS ni despacho = el almacén todavía no lo tiene (PEN-15778, PEN-15764)
    when q.odoo_state = 'sale' and q.wms_state is null and q.dispatch_id is null then 'draft'
    else 'confirmed'
  end
$function$;

-- 0576 dejaba fuera toda «Por confirmar» sin Estado en WMS: solo aplica a cotizaciones de verdad, no a pedidos confirmados
create or replace function public.order_is_unready_quote(q public.order_queue)
returns boolean language sql immutable set search_path = '' as $$
  select q.stage = 'draft'
     and q.odoo_state is distinct from 'sale'
     and nullif(trim(coalesce(q.wms_state, '')), '') is null;
$$;

-- Confirmado en Odoo sin pasar al almacén: Yuca si su entrega abierta no tiene inventario reservado (igual que los del
-- almacén); las cotizaciones siguen con la regla de 0573 (cantidad > libre en ONLINE).
create or replace function public.order_is_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    (q.stage in ('preparing', 'confirmed') or (q.stage = 'draft' and q.odoo_state = 'sale'))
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
    and q.odoo_state is distinct from 'sale'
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
  ), false);
$$;

-- La revisión de transferencias en Odoo (Yucas) también cubre los confirmados que el almacén aún no tiene
create or replace function public.order_queue_stock_wanted(p_country text default 'VE')
returns int[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct q.odoo_id), '{}')
    from public.order_queue q
   where q.country = p_country
     and q.odoo_id is not null
     and (q.stage in ('preparing', 'confirmed') or (q.stage = 'draft' and q.odoo_state = 'sale'))
     and q.stage_since >= now() - interval '7 days'
     and (q.odoo_delivery in ('pending', 'partial') or q.stock_blocked is true);
$$;
revoke all on function public.order_queue_stock_wanted(text) from public, anon, authenticated;
grant execute on function public.order_queue_stock_wanted(text) to service_role;

create or replace function public.order_queue_set_stock_block(p_country text, p_checked_ids int[], p_blocked jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare n_blk int := 0;
begin
  -- Limpia órdenes que ya salieron de las etapas revisadas o cuya entrega ya cerró
  update public.order_queue q
     set stock_blocked = false, stock_avail = null, stock_checked_at = now()
   where q.country = p_country
     and q.stock_blocked is true
     and (not (q.stage in ('preparing', 'confirmed') or (q.stage = 'draft' and q.odoo_state = 'sale'))
          or coalesce(q.odoo_delivery, '') not in ('pending', 'partial'));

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

create or replace function public.orders_stock_alerts(p_country text default 'VE', p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  -- orders_queue checks the permission; only confirmed orders with an open delivery hold stock in Odoo
  with o as (
    select distinct oq.odoo_id
      from public.orders_queue(p_country, null, p_brand, null, null, 20000) oq
      join public.order_queue q on q.key = oq.key
     where oq.odoo_id is not null and q.odoo_state = 'sale' and q.odoo_delivery in ('pending', 'partial')
  ),
  g as (
    select e->>'p' p, sum(coalesce((e->>'q')::numeric, 0)) qty, count(distinct o.odoo_id) n
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
     group by 1
  ),
  -- 0582 (PEN-15763): never more than Odoo has outgoing from ONLINE for the product (null until the first stock sync)
  h as (
    select g.p, least(g.qty, coalesce(s.outgoing, g.qty)) qty, g.n, s.on_hand, s.total, s.ptype
      from g left join public.product_stock s on s.name = g.p
  ),
  x as (
    select h.p, h.qty, h.n, h.on_hand, h.total, h.on_hand - h.qty as left_qty,
           case when h.on_hand is null or h.qty <= 0 then null when h.on_hand < h.qty then 'deficit'
                when h.on_hand - h.qty <= greatest(2, ceil(h.qty * 0.2)) then 'near' end as level
      from h
     where coalesce(h.ptype, 'product') <> 'service'
  )
  select jsonb_build_object(
    'stock_at', (select max(updated_at) from public.product_stock),
    'deficit', (select count(*) from x where level = 'deficit'),
    'near', (select count(*) from x where level = 'near'),
    'restock', 0,
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'name', kenex_meta.product_label(p), 'q', qty, 'n', n, 'on_hand', on_hand,
                                                           'total', total, 'left', left_qty, 'level', level)
                                         order by (level = 'deficit') desc, left_qty) from x where level is not null), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_stock_alerts(text, text) from public, anon;
grant execute on function public.orders_stock_alerts(text, text) to authenticated, service_role;

-- Recalcula la etapa de los pedidos que hoy están en «Sin despacho» sin haber pasado al almacén (el trigger la recalcula)
update public.order_queue q set synced_at = q.synced_at
 where q.stage = 'confirmed' and q.odoo_state = 'sale' and q.wms_state is null and q.dispatch_id is null
   and q.cashea_delivery is distinct from 'DELIVERED';

commit;
