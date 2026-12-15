-- Test of 0582 (PEN-15763, PEN-15764, PEN-15778). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0582_pedidos_sin_wms_test.sql [supabase/migrations/0582_….sql]
-- Synthetic orders use negative Odoo ids and ZZT- products so they never collide with real data.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v jsonb;
  v_items jsonb;
begin
  insert into public.order_queue (key, country, channel, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, dispatch_id, ordered_at, odoo_write_at, stock_blocked)
  values
    -- confirmed in Odoo but never sent to the warehouse: no WMS state, no dispatch (S77529 before 15-dic 4:15 p. m.)
    ('o:-910001', 'VE', 'cashea_app', -910001, 'ZZT1', 'sale', 'pending', null, null, now() - interval '2 days', now(), true),
    -- packed in the WMS: still «Sin despacho»
    ('o:-910002', 'VE', 'shopify', -910002, 'ZZT2', 'sale', 'pending', 'Listo para Despachar', null, now() - interval '1 day', now(), false),
    -- in the WMS: «En preparación»
    ('o:-910003', 'VE', 'shopify', -910003, 'ZZT3', 'sale', 'pending', 'Preparación', null, now() - interval '1 day', now(), false),
    -- quotation (draft) with a big quantity
    ('o:-910004', 'VE', 'otro', -910004, 'ZZT4', 'draft', null, null, null, now() - interval '1 day', now(), null),
    -- confirmed with a dispatch but no WMS state: «En preparación»
    ('o:-910005', 'VE', 'otro', -910005, 'ZZT5', 'sale', 'pending', null, null, now() - interval '1 day', now(), false);
  -- order_queue_apply sets dispatch_id through its own update: emulate it
  update public.order_queue set dispatch_id = -910005 where key = 'o:-910005';

  insert into public.order_queue_lines (odoo_id, country, lines) values
    (-910001, 'VE', '[{"p":"ZZT-NOWMS","q":2}]'),
    (-910002, 'VE', '[{"p":"ZZT-HELD","q":3}]'),
    (-910003, 'VE', '[{"p":"ZZT-NOOUT","q":6}]'),
    (-910004, 'VE', '[{"p":"ZZT-QUOTE","q":15}]'),
    (-910005, 'VE', '[{"p":"ZZT-HELD","q":1}]');
  insert into public.product_stock (name, on_hand, free, forecast, total, ptype) values
    ('ZZT-NOWMS', 0, 0, -2, 10, 'product'),
    ('ZZT-HELD', 1, 0, -3, 50, 'product'),
    ('ZZT-NOOUT', 0, 0, 0, 63, 'product'),   -- Odoo: nothing outgoing from ONLINE (CT-MUG3 on 15-dic)
    ('ZZT-QUOTE', 0, 0, 0, 218, 'product');  -- quotations do not reserve (CT-PWMINI1 on 15-dic)

  -- PEN-15778 / PEN-15764: confirmed in Odoo without WMS state nor dispatch is «Por confirmar», not a warehouse order
  if (select stage from public.order_queue where key = 'o:-910001') <> 'draft' then
    raise exception 'FAIL 1: confirmed without WMS nor dispatch should be draft (Por confirmar), got %', (select stage from public.order_queue where key = 'o:-910001');
  end if;
  if public.order_is_warehouse_yuca((select q from public.order_queue q where key = 'o:-910001')) then
    raise exception 'FAIL 2: an order not yet sent to the warehouse cannot be a warehouse Yuca (+24 h)';
  end if;
  if not public.order_is_yuca((select q from public.order_queue q where key = 'o:-910001')) then
    raise exception 'FAIL 2b: confirmed without stock reserved and not in the warehouse is a Ventas Yuca (0573 rule)';
  end if;
  if public.order_is_unready_quote((select q from public.order_queue q where key = 'o:-910001')) then
    raise exception 'FAIL 2c: a confirmed order is not a quotation being drafted: it must stay visible';
  end if;
  if not public.order_is_unready_quote((select q from public.order_queue q where key = 'o:-910004')) then
    raise exception 'FAIL 2d: a quotation without WMS state stays hidden (0576)';
  end if;
  -- what already worked stays the same
  if (select stage from public.order_queue where key = 'o:-910002') <> 'confirmed' then raise exception 'FAIL 3: Listo para Despachar must stay Sin despacho'; end if;
  if (select stage from public.order_queue where key = 'o:-910003') <> 'preparing' then raise exception 'FAIL 4: WMS Preparación must stay En preparación'; end if;
  if (select stage from public.order_queue where key = 'o:-910004') <> 'draft' then raise exception 'FAIL 5: a quotation stays Por confirmar'; end if;
  if (select stage from public.order_queue where key = 'o:-910005') <> 'preparing' then raise exception 'FAIL 6: dispatch without WMS state must stay En preparación'; end if;

  -- PEN-15763: the stock-break box only counts what Odoo holds for orders against ONLINE
  update public.product_stock set outgoing = 4 where name = 'ZZT-HELD';
  update public.product_stock set outgoing = 0 where name in ('ZZT-NOOUT', 'ZZT-QUOTE');
  update public.product_stock set outgoing = 2 where name = 'ZZT-NOWMS';
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v := public.orders_stock_alerts('VE', null);
  select coalesce(jsonb_agg(i), '[]') into v_items from jsonb_array_elements(v->'items') i where i->>'p' like 'ZZT-%';
  if exists (select 1 from jsonb_array_elements(v_items) i where i->>'p' = 'ZZT-QUOTE') then
    raise exception 'FAIL 7: a quotation must not put a product in the stock-break box: %', v_items;
  end if;
  if exists (select 1 from jsonb_array_elements(v_items) i where i->>'p' = 'ZZT-NOOUT') then
    raise exception 'FAIL 8: a product with nothing outgoing from ONLINE in Odoo must not be in the box: %', v_items;
  end if;
  if not exists (select 1 from jsonb_array_elements(v_items) i where i->>'p' = 'ZZT-HELD' and i->>'level' = 'deficit' and (i->>'q')::numeric = 4 and (i->>'n')::int = 2) then
    raise exception 'FAIL 9: a product held by confirmed orders above on hand must stay a deficit with q=4, n=2: %', v_items;
  end if;
  if not exists (select 1 from jsonb_array_elements(v_items) i where i->>'p' = 'ZZT-NOWMS' and i->>'level' = 'deficit') then
    raise exception 'FAIL 10: a confirmed order not yet in the WMS still holds stock in Odoo: %', v_items;
  end if;
  if not exists (select 1 from public.orders_queue('VE', 'yucas', null, null, null, 20000) oq where oq.key = 'o:-910001') then
    raise exception 'FAIL 11: the order must be listed in Yucas (Ventas)';
  end if;
  if exists (select 1 from public.orders_queue('VE', 'yucas_almacen', null, null, null, 20000) oq where oq.key = 'o:-910001')
     or exists (select 1 from public.orders_queue('VE', 'confirmed', null, null, null, 20000) oq where oq.key = 'o:-910001') then
    raise exception 'FAIL 12: the order must not be listed on the warehouse side';
  end if;
  update public.order_queue set stock_blocked = false where key = 'o:-910001';
  if not exists (select 1 from public.orders_queue('VE', 'draft', null, null, null, 20000) oq where oq.key = 'o:-910001') then
    raise exception 'FAIL 13: with stock reserved the order is listed in Por confirmar';
  end if;
  raise notice 'OK 0582: all checks passed';
end $$;
