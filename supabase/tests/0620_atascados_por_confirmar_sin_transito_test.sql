-- Test of 0620 (PEN-15903). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0620_atascados_por_confirmar_sin_transito_test.sql [supabase/migrations/0620_atascados_por_confirmar_sin_transito.sql]
-- Verifies that quotations whose product has on_hand - outgoing < qty appear in yucas_draft even when an incoming
-- transfer makes forecast (virtual_available) positive (cases S83604 and SCU31670).
do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_short text;
begin
  insert into public.order_queue (key, country, brand, channel, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, ordered_at, odoo_write_at, stock_blocked)
  values
    ('o:-962001', 'VE', 'cubitt', 'cashea_app', -962001, 'ZZT201', 'draft', null, 'Preparación', now() - interval '6 hours', now(), null), -- S83604: on_hand=0, outgoing=2, forecast=78
    ('o:-962002', 'VE', 'cubitt', 'shopify',    -962002, 'ZZT202', 'draft', null, 'Preparación', now() - interval '6 hours', now(), null), -- SCU31670: on_hand=0, outgoing=0, forecast=4
    ('o:-962003', 'VE', 'cubitt', 'otro',       -962003, 'ZZT203', 'draft', null, 'Preparación', now() - interval '6 hours', now(), null); -- available: on_hand=2, outgoing=1, forecast=5

  insert into public.product_stock (name, on_hand, free, forecast, total, outgoing, ptype) values
    ('ZZT-TRANSIT-NEG', 0, 0, 78, 100, 2, 'product'),
    ('ZZT-TRANSIT-ZERO', 0, 0, 4, 50, 0, 'product'),
    ('ZZT-TRANSIT-OK', 2, 1, 5, 50, 1, 'product');

  insert into public.order_queue_lines (odoo_id, country, lines) values
    (-962001, 'VE', '[{"p":"ZZT-TRANSIT-NEG","q":1}]'),
    (-962002, 'VE', '[{"p":"ZZT-TRANSIT-ZERO","q":1}]'),
    (-962003, 'VE', '[{"p":"ZZT-TRANSIT-OK","q":1}]');

  update public.order_queue set stage_since = now() - interval '6 hours' where odoo_id between -962003 and -962001;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- Both transit-masked orders must appear in yucas_draft (not draft)
  select p.stock_avail into v_short from public.orders_queue_page('VE', 'yucas_draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-962001';
  if v_short is distinct from 'Falta ZZT-TRANSIT-NEG' then
    raise exception 'FAIL 1: ZZT201 (S83604 case) expected Falta ZZT-TRANSIT-NEG in yucas_draft, got %', v_short;
  end if;
  if exists (select 1 from public.orders_queue_page('VE', 'draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-962001') then
    raise exception 'FAIL 2: ZZT201 should not be in draft';
  end if;

  select p.stock_avail into v_short from public.orders_queue_page('VE', 'yucas_draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-962002';
  if v_short is distinct from 'Falta ZZT-TRANSIT-ZERO' then
    raise exception 'FAIL 3: ZZT202 (SCU31670 case) expected Falta ZZT-TRANSIT-ZERO in yucas_draft, got %', v_short;
  end if;

  -- Order with on_hand - outgoing = 1 >= qty 1 stays in draft
  if not exists (select 1 from public.orders_queue_page('VE', 'draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-962003')
     or exists (select 1 from public.orders_queue_page('VE', 'yucas_draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-962003') then
    raise exception 'FAIL 4: ZZT203 has 1 available and must stay in draft';
  end if;

  if has_function_privilege('anon', 'app.order_draft_shortage(public.order_queue)', 'execute')
     or has_function_privilege('authenticated', 'app.order_draft_shortage(public.order_queue)', 'execute') then
    raise exception 'FAIL 5: privileges';
  end if;
end $$;
select 'OK 0620' as result;
