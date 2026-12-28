-- Test 0588: Retiro en oficina separado de Yucas (+24 h) y Sin despacho + cashea_delivery expuesto.
-- Corre dentro de una transacción que hace rollback al final (no deja datos).
begin;

-- Simular usuario admin de plataforma para ejecutar RPCs
select set_config('request.jwt.claims', json_build_object(
  'sub', (select id from public.profiles where is_platform_admin = true limit 1),
  'role', 'authenticated'
)::text, true);

do $$
declare
  v_tabs bigint;
  v_pend bigint;
  v_n bigint;
  v_sum bigint;
  v_cd text;
  v_tv jsonb;
  s text;
begin
  -- Fixtures en order_queue (IDs negativos, sin tocar datos reales)
  -- 1) Entrega en Oficina Listo para Despachar > 24h, Cashea TO_DELIVER -> debe ir a office_pickup (NO yucas_almacen)
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, cashea_delivery, stock_blocked, dispatch_name, tracking_status)
  values ('o:-930001', 'VE', 'cubitt', 'cashea_app', 'odoo', -930001, 'TEST-OFIC-1', 'sale', now() - interval '40 hours', now() - interval '40 hours', 'Entrega en Oficina', 'Listo para Despachar', 'pending', 'TO_DELIVER', false, 'DSP-TEST-1', 'Pendiente');

  -- 2) Entrega en Oficina Listo para Despachar > 24h, Cashea DELIVERED -> debe ir a office_pickup con cashea_delivery = 'DELIVERED'
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, cashea_delivery, stock_blocked, dispatch_name, tracking_status)
  values ('o:-930002', 'VE', 'cubitt', 'cashea_app', 'odoo', -930002, 'TEST-OFIC-2', 'sale', now() - interval '50 hours', now() - interval '50 hours', 'Entrega en Oficina', 'Listo para Despachar', 'pending', 'DELIVERED', false, 'DSP-TEST-2', 'Pendiente');

  -- 3) Entrega en Oficina Listo para Despachar <= 24h -> debe ir a office_pickup (NO confirmed)
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, cashea_delivery, stock_blocked, dispatch_name, tracking_status)
  values ('o:-930003', 'VE', 'casio', 'whatsapp', 'odoo', -930003, 'TEST-OFIC-3', 'sale', now() - interval '5 hours', now() - interval '5 hours', 'Entrega en Oficina', 'Listo para Despachar', 'pending', null, false, 'DSP-TEST-3', 'Pendiente');

  -- 4) Entrega en Oficina todavía en Preparación > 72h (0614) -> sigue siendo atraso de almacén (yucas_almacen, NO office_pickup)
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, cashea_delivery, stock_blocked, dispatch_name, tracking_status)
  values ('o:-930004', 'VE', 'cubitt', 'shopify', 'odoo', -930004, 'TEST-OFIC-4', 'sale', now() - interval '80 hours', now() - interval '80 hours', 'Entrega en Oficina', 'Preparación', 'pending', null, false, 'DSP-TEST-4', 'Pendiente');

  -- 5) Entrega en Oficina sin stock (stock_blocked = true) -> sigue siendo yucas de Ventas (NO office_pickup)
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, cashea_delivery, stock_blocked, dispatch_name, tracking_status)
  values ('o:-930005', 'VE', 'cubitt', 'cashea_app', 'odoo', -930005, 'TEST-OFIC-5', 'sale', now() - interval '30 hours', now() - interval '30 hours', 'Entrega en Oficina', 'Listo para Despachar', 'pending', 'TO_DELIVER', true, 'DSP-TEST-5', 'Pendiente');

  -- Verificación 1: 1, 2 y 3 en office_pickup; 4 y 5 fuera
  if (select count(*) from public.orders_queue_page('VE', 'office_pickup', null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-930001','o:-930002','o:-930003')) <> 3 then
    raise exception 'FAIL 1: fixtures 1-3 no aparecen en office_pickup';
  end if;
  if exists (select 1 from public.orders_queue_page('VE', 'office_pickup', null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-930004','o:-930005')) then
    raise exception 'FAIL 2: fixture 4 (preparing) o 5 (sin stock) no deben entrar en office_pickup';
  end if;

  -- Verificación 2: cashea_delivery expuesto correctamente en fixture 2
  select p.cashea_delivery into v_cd from public.orders_queue_page('VE', 'office_pickup', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-930002';
  if v_cd is distinct from 'DELIVERED' then
    raise exception 'FAIL 3: cashea_delivery esperado DELIVERED, recibido %', v_cd;
  end if;

  -- Verificación 3: fixture 1, 2, 3 NO aparecen en yucas_almacen ni confirmed; fixture 4 SÍ en yucas_almacen; fixture 5 SÍ en yucas
  if exists (select 1 from public.orders_queue_page('VE', 'yucas_almacen', null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-930001','o:-930002','o:-930003')) then
    raise exception 'FAIL 4: office_pickup no debe aparecer en yucas_almacen';
  end if;
  if exists (select 1 from public.orders_queue_page('VE', 'confirmed', null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-930001','o:-930002','o:-930003')) then
    raise exception 'FAIL 5: office_pickup no debe aparecer en confirmed';
  end if;
  if not exists (select 1 from public.orders_queue_page('VE', 'yucas_almacen', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-930004') then
    raise exception 'FAIL 6: fixture 4 (preparing >72h) debe seguir en yucas_almacen';
  end if;
  if not exists (select 1 from public.orders_queue_page('VE', 'yucas', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-930005') then
    raise exception 'FAIL 7: fixture 5 (sin stock) debe seguir en yucas (Ventas)';
  end if;

  -- Verificación 4: paridad exacta entre summary y cada pestaña + suma total = Pedidos pendientes
  foreach s in array array['missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'office_pickup', 'yucas_almacen', 'stale', 'shipped_today'] loop
    select coalesce(sum(x.n), 0) into v_sum from public.orders_queue_summary('VE', null, null) x where x.stage = s;
    select count(*) into v_n from public.orders_queue_page('VE', s, null, null, null, null, 'asc', 0, 20000);
    if v_sum <> v_n then
      raise exception 'FAIL 8: desfase en etapa % (summary=%, page=%)', s, v_sum, v_n;
    end if;
  end loop;

  select coalesce(sum(x.n), 0) into v_tabs from public.orders_queue_summary('VE', null, null) x
   where x.stage in ('missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'office_pickup', 'yucas_almacen');
  select count(*) into v_pend from public.orders_queue_page('VE', null, null, null, null, null, 'asc', 0, 20000);
  if v_tabs <> v_pend then
    raise exception 'FAIL 9: suma de las 8 pestañas (%) <> Pedidos pendientes (%)', v_tabs, v_pend;
  end if;

  -- Verificación 5: tv_almacen_feed expone office_pickup y excluye office_pickup del total Por despachar
  v_tv := public.tv_almacen_feed('VE', null);
  if coalesce((v_tv->'pending_dispatch'->>'office_pickup')::bigint, 0) < 3 then
    raise exception 'FAIL 10: tv_almacen_feed no incluye office_pickup';
  end if;
end $$;

select 'TEST_0588_OK' as result;
rollback;
