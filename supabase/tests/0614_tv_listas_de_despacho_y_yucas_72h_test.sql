-- Test 0614: Yucas de Almacén a partir de 72 h; listas de la TV del más viejo al más reciente y sin datos del cliente.
-- scripts/sql_test.sh lo corre dentro de una transacción que se revierte.
select set_config('request.jwt.claims', json_build_object(
  'sub', (select id from public.profiles where is_platform_admin = true limit 1), 'role', 'authenticated')::text, true);

do $$
declare
  d jsonb;
  k text;
  st text;
  s text;
  prev timestamptz;
  r jsonb;
begin
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, odoo_delivery, stock_blocked, dispatch_name, tracking_status)
  select 'o:' || v.id, 'VE', 'cubitt', 'shopify', 'odoo', v.id, 'TEST-614' || v.id, 'sale', now() - v.age, now() - v.age, v.agency, v.wms, 'pending', false, 'DSP' || v.id, 'Pendiente'
    from (values
      (-940001, interval '71 hours', 'MRW', 'Preparación'),
      (-940002, interval '73 hours', 'MRW', 'Preparación'),
      (-940003, interval '71 hours', 'MRW', 'Listo para Despachar'),
      (-940004, interval '73 hours', 'MRW', 'Listo para Despachar'),
      (-940005, interval '73 hours', 'Entrega en Oficina', 'Listo para Despachar')) v(id, age, agency, wms);

  for k, st in values ('o:-940001', 'preparing'), ('o:-940002', 'yucas_almacen'), ('o:-940003', 'confirmed'), ('o:-940004', 'yucas_almacen'), ('o:-940005', 'office_pickup') loop
    if not exists (select 1 from public.orders_queue_page('VE', st, null, null, null, null, 'asc', 0, 20000) p where p.key = k) then
      raise exception 'FAIL 1: % should be in %', k, st;
    end if;
  end loop;

  d := public.tv_almacen_feed('VE', null) -> 'pending_dispatch';
  foreach s in array array['preparing', 'confirmed'] loop
    if jsonb_array_length(d -> (s || '_orders')) <> least((d ->> (s || '_all'))::int, 500) then
      raise exception 'FAIL 2: % list and count differ', s;
    end if;
    prev := '-infinity';
    for r in select e from jsonb_array_elements(d -> (s || '_orders')) e loop
      if r ->> 'stage' <> s or (r ->> 'stage_since')::timestamptz < prev then raise exception 'FAIL 3: % wrong stage or order', s; end if;
      if (select array_agg(x order by x) from jsonb_object_keys(r) x) <> array['agency', 'brand', 'key', 'order_ref', 'stage', 'stage_since', 'urgent'] then
        raise exception 'FAIL 4: unexpected fields in a public screen: %', r;
      end if;
      prev := (r ->> 'stage_since')::timestamptz;
    end loop;
  end loop;
  -- late ones stay in the lists; office pickups do not enter
  if not (d -> 'preparing_orders') @> '[{"key":"o:-940002"}]' or not (d -> 'confirmed_orders') @> '[{"key":"o:-940004"}]' then raise exception 'FAIL 5: late order missing'; end if;
  if (d -> 'confirmed_orders') @> '[{"key":"o:-940005"}]' then raise exception 'FAIL 6: office pickup in the list'; end if;
  if (d ->> 'preparing_all')::int + (d ->> 'confirmed_all')::int <> (d ->> 'total')::int
     or (d ->> 'preparing')::int + (d ->> 'confirmed')::int + (d ->> 'yucas_almacen')::int <> (d ->> 'total')::int then
    raise exception 'FAIL 7: totals do not add up: %', d - 'orders' - 'preparing_orders' - 'confirmed_orders';
  end if;
end $$;

select 'TEST_0614_OK' as result;
