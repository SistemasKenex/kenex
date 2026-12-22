-- Test of 0592 (PEN-15832, 15833, 15835, 15837, 15843). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0592_almacen_pedidos_comprometido_y_rotulacion_test.sql [supabase/migrations/0592_….sql]
-- Synthetic orders use negative Odoo ids and ZZT- products so they never collide with real data.
do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  -- an advisor sees Almacén but cannot edit it
  v_agent uuid := (select m.user_id from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
                    where r.key = 'agent' and m.active and p.active and not coalesce(p.is_platform_admin, false) and m.country = 'VE' limit 1);
  v jsonb; v_id uuid; v_ver uuid; v_man uuid; n int;
begin
  insert into public.order_queue (key, country, brand, channel, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, ordered_at, odoo_write_at, stock_blocked)
  values
    ('o:-920001', 'VE', 'cubitt', 'shopify', -920001, 'ZZT1', 'sale', 'pending', 'Preparación', now() - interval '1 day', now(), false),
    -- quotation already in a WMS state (S77287 on 21-dic)
    ('o:-920002', 'VE', 'cubitt', 'otro', -920002, 'ZZT2', 'draft', null, 'Preparación', now() - interval '1 day', now(), null),
    ('o:-920003', 'VE', 'cubitt', 'otro', -920003, 'ZZT3', 'sale', 'pending', 'Preparación', now() - interval '1 day', now(), true);
  insert into public.order_queue_lines (odoo_id, country, lines) values
    (-920001, 'VE', '[{"p":"ZZT-OK","q":14},{"p":"CTBAG2-ZZT","q":900000},{"p":"BOLSAGS","q":900000},{"p":"ZZT-TOP","q":800000}]'),
    (-920002, 'VE', '[{"p":"ZZT-OK","q":157},{"p":"ZZT-QUOTE","q":40}]'),
    (-920003, 'VE', '[{"p":"ZZT-SHORT","q":900001}]');
  insert into public.product_stock (name, on_hand, free, forecast, total, outgoing, ptype) values
    ('ZZT-OK', 52, 52, 38, 60, 14, 'product'),        -- CT-COF2N on 21-dic
    ('ZZT-QUOTE', 0, 0, 0, 0, 0, 'product'),
    ('ZZT-SHORT', 1, 0, -900000, 1, 900001, 'product'),
    ('CTBAG2-ZZT', 0, 0, 0, 0, 0, 'product');
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- PEN-15833
  v := public.warehouse_analytics('VE', 30, null);
  if exists (select 1 from jsonb_array_elements(v->'top_stockouts') i where i->>'p' in ('ZZT-OK', 'ZZT-QUOTE')) then
    raise exception 'FAIL 1: a product with stock, or asked only by a quotation, is in «Top quiebres»: %', v->'top_stockouts';
  end if;
  if not exists (select 1 from jsonb_array_elements(v->'top_stockouts') i where i->>'p' = 'ZZT-SHORT' and (i->>'deficit')::numeric = 900000 and (i->>'orders')::int = 1) then
    raise exception 'FAIL 2: a real stock-out must stay: %', v->'top_stockouts';
  end if;
  -- the two screens agree on every product
  if exists (select 1 from jsonb_array_elements(v->'top_stockouts') i
              where not exists (select 1 from jsonb_array_elements(public.orders_stock_alerts('VE', null)->'items') a
                                 where a->>'p' = i->>'p' and a->>'level' = 'deficit' and (a->>'q')::numeric = (i->>'qty')::numeric)) then
    raise exception 'FAIL 3: Analítica almacén and Pedidos disagree on a stock-out';
  end if;

  -- PEN-15837
  v := public.orders_top_products('VE', 7, null);
  if exists (select 1 from jsonb_array_elements(v->'items') i where i->>'p' ~* '(ctbag|bolsags)') then raise exception 'FAIL 4: bags in «Más vendidos»: %', v->'items'; end if;
  if v->'items'->0->>'p' not in ('ZZT-SHORT', 'ZZT-TOP') then raise exception 'FAIL 5: products must stay in «Más vendidos»: %', v->'items'->0; end if;
  if public.warehouse_has_real_product_diff('[CT-A] x', E'[CT-A] x\n[CTBAG2-1S] bolsa') then raise exception 'FAIL 6: a bag alone is not a product change'; end if;
  if not public.warehouse_has_real_product_diff('[CT-A] x', '[CT-B] x') then raise exception 'FAIL 7: a product change must be detected'; end if;

  -- PEN-15843
  if public.order_is_yuca((select q from public.order_queue q where key = 'o:-920002')) then raise exception 'FAIL 8: a quotation is not a Yuca'; end if;
  if not public.order_is_yuca((select q from public.order_queue q where key = 'o:-920003')) then raise exception 'FAIL 9: a confirmed order without stock is a Yuca'; end if;
  if not exists (select 1 from public.orders_queue('VE', 'draft', null, null, null, 20000) o where o.key = 'o:-920002') then
    raise exception 'FAIL 10: the quotation must be listed in «Por confirmar»';
  end if;

  -- PEN-15835
  insert into public.warehouse_requests (country, source, kind, title, odoo_order_id, status) values ('VE', 'odoo', 'cambio_envio', 'ZZT', -920001, 'pending') returning id into v_id;
  insert into public.warehouse_requests (country, source, kind, title, odoo_order_id, status) values ('VE', 'odoo', 'cambio_envio', 'ZZT', -920001, 'verified') returning id into v_ver;
  insert into public.warehouse_requests (country, source, kind, title, odoo_order_id, status) values ('VE', 'manual', 'cambio_direccion', 'ZZT', -920001, 'pending') returning id into v_man;
  if exists (select 1 from public.warehouse_requests w join public.order_queue q on q.odoo_id = w.odoo_order_id
              where w.source = 'odoo' and w.kind = 'cambio_envio' and w.status in ('pending', 'verified') and (q.shipped or q.stage in ('shipped', 'delivered'))) then
    raise exception 'FAIL 11: delivery changes of orders that left are still open';
  end if;
  update public.order_queue set shipped = true where key = 'o:-920001';
  if exists (select 1 from public.warehouse_requests where id in (v_id, v_ver) and status <> 'executed') then raise exception 'FAIL 12: leaving must close its delivery changes'; end if;
  if (select string_agg(from_status, ',' order by from_status) from public.warehouse_request_events where request_id in (v_id, v_ver) and kind = 'status') <> 'pending,verified' then
    raise exception 'FAIL 13: the history must keep the status each one had';
  end if;
  if (select status from public.warehouse_requests where id = v_man) <> 'pending' then raise exception 'FAIL 14: what a person asked is closed by a person'; end if;

  -- PEN-15832
  insert into public.print_jobs (odoo_id, country, brand, order_name) values (-920003, 'VE', 'cubitt', 'ZZT3');
  perform public.print_job_set_label_status(-920003, 'in_labeling');
  perform public.print_job_set_label_status(-920003, 'in_labeling');  -- twice: nothing new
  select count(*) into n from public.print_job_events where odoo_id = -920003 and from_status = 'pending' and to_status = 'in_labeling' and author_id = v_admin;
  if n <> 1 then raise exception 'FAIL 15: one event per change, got %', n; end if;
  -- the Shopify/Odoo sync must not lose it
  perform public.print_jobs_set('[{"odoo_id":-920003,"country":"VE","brand":"cubitt","order_name":"ZZT3"}]');
  if (select label_status from public.print_jobs where odoo_id = -920003) <> 'in_labeling' then raise exception 'FAIL 16: the sync erased the status'; end if;
  if not exists (select 1 from jsonb_array_elements(public.print_jobs_list('VE', true)) j where (j->>'odoo_id')::int = -920003 and j->>'label_status' = 'in_labeling' and j->>'label_status_at' is not null) then
    raise exception 'FAIL 17: the list must bring the status';
  end if;
  begin perform public.print_job_set_label_status(-920003, 'x'); raise exception 'FAIL 18: invalid status accepted';
  exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  begin perform public.print_job_set_label_status(-920003, 'labeled'); raise exception 'FAIL 19: an advisor without «Almacén · editar» changed it';
  exception when insufficient_privilege then null; end;
  if has_function_privilege('anon', 'public.print_job_set_label_status(int,text)', 'execute') or has_table_privilege('anon', 'public.print_job_events', 'select')
     or has_function_privilege('authenticated', 'app.committed_stock_demand(int[])', 'execute') then raise exception 'FAIL 20: open privileges'; end if;
end $$;
select 'TEST_0592_OK' as result;
