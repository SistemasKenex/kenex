-- Test of 0606 (PEN-15880). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0606_pedidos_yucas_por_confirmar_test.sql [supabase/migrations/0606_pedidos_yucas_por_confirmar.sql]
-- Synthetic orders use negative Odoo ids and ZZT- products so they never collide with real data.
do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  r record; s text; v_sum bigint; v_n bigint; v jsonb;
begin
  insert into public.order_queue (key, country, brand, channel, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, ordered_at, odoo_write_at, stock_blocked)
  values
    ('o:-960001', 'VE', 'cubitt', 'otro', -960001, 'ZZT61', 'draft', null, 'Preparación', now() - interval '1 day', now(), null),   -- short
    ('o:-960002', 'VE', 'cubitt', 'otro', -960002, 'ZZT62', 'draft', null, 'Preparación', now() - interval '1 day', now(), null),   -- exactly enough
    ('o:-960003', 'VE', 'cubitt', 'otro', -960003, 'ZZT63', 'draft', null, null, now() - interval '1 day', now(), null),            -- still being typed
    ('o:-960004', 'VE', 'cubitt', 'otro', -960004, 'ZZT64', 'sale', 'pending', 'Preparación', now() - interval '1 day', now(), true), -- confirmed, blocked
    ('o:-960005', 'VE', 'cubitt', 'otro', -960005, 'ZZT65', 'draft', null, 'Preparación', now() - interval '1 day', now(), null),   -- only delivery and a service
    ('o:-960006', 'VE', 'cubitt', 'otro', -960006, 'ZZT66', 'draft', null, 'Preparación', now() - interval '1 day', now(), null),   -- the same product in two lines
    ('o:-960007', 'VE', 'cubitt', 'otro', -960007, 'ZZT67', 'draft', null, 'Preparación', now() - interval '1 day', now(), null);   -- lines not read yet
  insert into public.product_stock (name, on_hand, free, forecast, total, outgoing, ptype) values
    ('ZZT-NONE', 3, 0, -2, 3, 5, 'product'), ('ZZT-TWO', 2, 2, 2, 2, 0, 'product'), ('ZZT-SERV', 0, 0, 0, 0, 0, 'service');
  insert into public.order_queue_lines (odoo_id, country, lines) values
    (-960001, 'VE', '[{"p":"ZZT-NONE","q":1},{"p":"ZZT-TWO","q":1}]'), (-960002, 'VE', '[{"p":"ZZT-TWO","q":2}]'),
    (-960003, 'VE', '[{"p":"ZZT-NONE","q":1}]'), (-960004, 'VE', '[{"p":"ZZT-NONE","q":1}]'),
    (-960005, 'VE', '[{"p":"ZZT-SERV","q":1},{"p":"[Delivery] DELIVERY","q":1}]'), (-960006, 'VE', '[{"p":"ZZT-TWO","q":1},{"p":"ZZT-TWO","q":2}]');
  update public.order_queue set stage_since = now() - interval '1 day' where odoo_id between -960007 and -960001;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  for r in select * from (values
      ('o:-960001', 'yucas_draft', 'Falta ZZT-NONE'), ('o:-960002', 'draft', null), ('o:-960003', null, null), ('o:-960004', 'yucas', null),
      ('o:-960005', 'draft', null), ('o:-960006', 'yucas_draft', 'Falta ZZT-TWO'), ('o:-960007', 'draft', null)) t(k, tab, short) loop
    foreach s in array array['draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed'] loop
      if exists (select 1 from public.orders_queue_page('VE', s, null, null, null, null, 'asc', 0, 20000) p where p.key = r.k) <> (s = coalesce(r.tab, '')) then
        raise exception 'FAIL 1: % and the tab «%» (expected in %)', r.k, s, r.tab;
      end if;
    end loop;
    if r.short is not null and (select p.stock_avail from public.orders_queue_page('VE', r.tab, null, null, null, null, 'asc', 0, 20000) p where p.key = r.k) is distinct from r.short then
      raise exception 'FAIL 2: % must say %', r.k, r.short;
    end if;
  end loop;
  -- a quotation is still not a Yuca for the warehouse
  if (select p.stock_blocked from public.orders_queue_page('VE', 'yucas_draft', null, null, null, null, 'asc', 0, 20000) p where p.key = 'o:-960001') then
    raise exception 'FAIL 3: a quotation is not a confirmed Yuca';
  end if;

  -- counters = tabs, and the tabs add up to the pending total; the TV says the same
  foreach s in array array['missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'office_pickup', 'yucas_almacen', 'stale'] loop
    select coalesce(sum(x.n), 0) into v_sum from public.orders_queue_summary('VE', null, null) x where x.stage = s;
    select count(*) into v_n from public.orders_queue_page('VE', s, null, null, null, null, 'asc', 0, 20000);
    if v_sum <> v_n then raise exception 'FAIL 4: counter «%» says %, the tab lists %', s, v_sum, v_n; end if;
  end loop;
  select sum(x.n) into v_sum from public.orders_queue_summary('VE', null, null) x where x.stage not in ('stale', 'shipped_today');
  select count(*) into v_n from public.orders_queue_page('VE', null, null, null, null, null, 'asc', 0, 20000);
  if v_sum <> v_n then raise exception 'FAIL 5: pending lists %, the tabs add up to %', v_n, v_sum; end if;
  v := public.tv_pedidos_feed('VE', null, 'yucas_draft', 250);
  if (select (x->>'n')::bigint from jsonb_array_elements(v->'summary') x where x->>'stage' = 'yucas_draft')
     <> (select x.n from public.orders_queue_summary('VE', null, null) x where x.stage = 'yucas_draft') then raise exception 'FAIL 6: the TV counts something else'; end if;
  if not exists (select 1 from jsonb_array_elements(v->'orders') o where o->>'key' = 'o:-960001' and o->>'stock_avail' = 'Falta inventario')
     or exists (select 1 from jsonb_array_elements(v->'orders') o where o->>'key' in ('o:-960002', 'o:-960004')) then raise exception 'FAIL 7: TV list'; end if;
  -- the TV is read without signing in: no product codes
  if v::text like '%ZZT-NONE%' then raise exception 'FAIL 7b: the TV shows product codes'; end if;
  if exists (select 1 from jsonb_array_elements(public.tv_pedidos_feed('VE', null, 'draft', 250)->'orders') o where o->>'key' = 'o:-960001') then raise exception 'FAIL 8: TV draft list'; end if;

  if has_function_privilege('anon', 'app.order_draft_shortage(public.order_queue)', 'execute')
     or has_function_privilege('authenticated', 'app.order_draft_shortage(public.order_queue)', 'execute') then raise exception 'FAIL 9: privileges'; end if;
end $$;
select 'OK 0606' as result;
