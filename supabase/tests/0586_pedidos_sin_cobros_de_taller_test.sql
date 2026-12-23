-- Test of 0586 (PEN-15804). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0586_pedidos_sin_cobros_de_taller_test.sql [supabase/migrations/0586_….sql]
-- Synthetic orders use negative Odoo ids and ZZT- products so they never collide with real data.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v jsonb;
  v_sum bigint;
  v_tabs bigint;
  v_n bigint;
  v_entered_before bigint;
  v_sales_before bigint;
  s text;
begin
  if has_function_privilege('anon', 'app.service_only_orders()', 'execute')
     or has_function_privilege('authenticated', 'app.service_only_orders()', 'execute') then
    raise exception 'FAIL 1: the service-only helper is callable from the API';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select (v2->'kpis'->>'entered')::bigint into v_entered_before from public.warehouse_analytics('VE', 7, null) v2;
  select coalesce(sum((r->>'n')::bigint), 0) into v_sales_before
    from jsonb_array_elements(public.orders_sales_by_channel('VE', (now() at time zone 'America/Caracas')::date - 6, (now() at time zone 'America/Caracas')::date, null)->'rows') r;

  insert into public.product_stock (name, on_hand, free, forecast, total, ptype) values
    ('ZZT-TALLER-PAGO', null, null, null, null, 'service'),
    ('ZZT-TALLER-REPA', null, null, null, null, 'service'),
    ('ZZT-RELOJ', 5, 5, 5, 5, 'product');
  insert into public.order_queue (key, country, channel, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, dispatch_id, ordered_at, odoo_write_at, stock_blocked)
  values
    -- created from the technical-support inbox: only workshop charges, confirmed in Odoo, never sent to the warehouse (S77143)
    ('o:-920001', 'VE', 'otro', -920001, 'ZZT21', 'sale', 'pending', null, null, now() - interval '1 day', now(), false),
    ('o:-920002', 'VE', 'otro', -920002, 'ZZT22', 'sale', 'pending', null, null, now() - interval '1 day', now(), false),
    -- a real product with a workshop repair: still an order (S76784)
    ('o:-920003', 'VE', 'otro', -920003, 'ZZT23', 'sale', 'pending', null, null, now() - interval '1 day', now(), false),
    -- a product Odoo has not sent to the stock table yet: never hidden for missing data
    ('o:-920004', 'VE', 'otro', -920004, 'ZZT24', 'sale', 'pending', null, null, now() - interval '1 day', now(), false);
  insert into public.order_queue_lines (odoo_id, country, lines) values
    (-920001, 'VE', '[{"p":"ZZT-TALLER-PAGO","q":1}]'),
    (-920002, 'VE', '[{"p":"ZZT-TALLER-PAGO","q":1},{"p":"ZZT-TALLER-REPA","q":1}]'),
    (-920003, 'VE', '[{"p":"ZZT-RELOJ","q":1},{"p":"ZZT-TALLER-REPA","q":1}]'),
    (-920004, 'VE', '[{"p":"ZZT-SIN-FICHA","q":1}]');

  -- the rule
  if not exists (select 1 from app.service_only_orders() so where so.odoo_id = -920001) or not exists (select 1 from app.service_only_orders() so where so.odoo_id = -920002) then
    raise exception 'FAIL 2: an order with only workshop charges must be service-only';
  end if;
  if exists (select 1 from app.service_only_orders() so where so.odoo_id = -920003) then raise exception 'FAIL 3: a product with a workshop repair is a real order'; end if;
  if exists (select 1 from app.service_only_orders() so where so.odoo_id = -920004) then raise exception 'FAIL 4: a product without stock row is a product'; end if;
  if exists (select 1 from app.service_only_orders() so where so.odoo_id = -929999) then
    raise exception 'FAIL 5: an order without lines is not service-only';
  end if;
  if (select stage from public.order_queue where key = 'o:-920001') <> 'draft' then
    raise exception 'FAIL 6: setup — the workshop order should sit in Por confirmar before 0586, got %', (select stage from public.order_queue where key = 'o:-920001');
  end if;

  -- /pedidos: not in any tab nor in the all-stages search; the mixed order and the unknown product stay in Por confirmar
  foreach s in array array['draft', 'yucas', 'all', 'stale'] loop
    if exists (select 1 from public.orders_queue_page('VE', s, null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-920001', 'o:-920002')) then
      raise exception 'FAIL 7: a workshop charge is listed in the tab «%»', s;
    end if;
  end loop;
  if exists (select 1 from public.orders_queue_page('VE', null, null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-920001', 'o:-920002')) then
    raise exception 'FAIL 8: a workshop charge is listed in Pendientes';
  end if;
  if (select count(*) from public.orders_queue_page('VE', 'draft', null, null, null, null, 'asc', 0, 20000) p where p.key in ('o:-920003', 'o:-920004')) <> 2 then
    raise exception 'FAIL 9: the mixed order and the unknown product must stay in Por confirmar';
  end if;
  if exists (select 1 from public.orders_queue('VE', 'all', null, null, 'ZZT21', 300) oq) then
    raise exception 'FAIL 10: searching a workshop charge by number still finds it';
  end if;

  -- counters = tabs, stage by stage, and Pendientes = sum of the active stages (0581, office pickup since 0588)
  foreach s in array array['missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'yucas_almacen', 'stale', 'shipped_today'] loop
    select coalesce(sum(x.n), 0) into v_sum from public.orders_queue_summary('VE', null, null) x where x.stage = s;
    select count(*) into v_n from public.orders_queue_page('VE', s, null, null, null, null, 'asc', 0, 20000);
    if v_sum <> v_n then raise exception 'FAIL 11: counter «%» says %, the tab lists %', s, v_sum, v_n; end if;
  end loop;
  select coalesce(sum(x.n), 0) into v_tabs from public.orders_queue_summary('VE', null, null) x
   where x.stage in ('missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'yucas_almacen', 'office_pickup');
  select count(*) into v_n from public.orders_queue_page('VE', null, null, null, null, null, 'asc', 0, 20000);
  if v_tabs <> v_n then raise exception 'FAIL 12: Pendientes lists %, the stages add up to %', v_n, v_tabs; end if;

  -- /tv/pedidos: same counters as /pedidos and no workshop charge in its table
  v := public.tv_pedidos_feed('VE', null, null, 250);
  if exists (select 1 from jsonb_array_elements(v->'orders') r where r->>'key' in ('o:-920001', 'o:-920002')) then
    raise exception 'FAIL 13: /tv/pedidos lists a workshop charge';
  end if;
  if not exists (select 1 from jsonb_array_elements(v->'orders') r where r->>'key' = 'o:-920003') then
    raise exception 'FAIL 14: /tv/pedidos lost the mixed order';
  end if;
  select coalesce(sum((r->>'n')::bigint), 0) into v_sum from jsonb_array_elements(v->'summary') r where r->>'stage' = 'draft';
  select coalesce(sum(x.n), 0) into v_n from public.orders_queue_summary('VE', null, null) x where x.stage = 'draft';
  if v_sum <> v_n then raise exception 'FAIL 15: /tv/pedidos Por confirmar says %, /pedidos says %', v_sum, v_n; end if;

  -- «Ventas por canal» and the warehouse analytics count the real orders only: +2 (mixed and unknown product), not +4
  select coalesce(sum((r->>'n')::bigint), 0) into v_n from jsonb_array_elements(public.orders_sales_by_channel('VE', (now() at time zone 'America/Caracas')::date - 6, (now() at time zone 'America/Caracas')::date, null)->'rows') r;
  if v_n - v_sales_before <> 2 then raise exception 'FAIL 16: «Ventas por canal» counted % new orders, expected 2', v_n - v_sales_before; end if;
  select (v2->'kpis'->>'entered')::bigint into v_n from public.warehouse_analytics('VE', 7, null) v2;
  if v_n - v_entered_before <> 2 then raise exception 'FAIL 17: the warehouse analytics counted % new orders, expected 2', v_n - v_entered_before; end if;

  raise notice 'OK 0586: all checks passed';
end $$;
