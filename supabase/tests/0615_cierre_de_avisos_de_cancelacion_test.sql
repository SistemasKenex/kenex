-- Test 0615: qué avisos de cancelación se cierran solos a las 24 h y cuáles no.
-- scripts/sql_test.sh lo corre dentro de una transacción que se revierte.
do $$
declare
  v record;
  s text;
begin
  insert into public.order_queue (key, country, brand, channel, source, odoo_id, odoo_name, odoo_state, ordered_at, odoo_write_at, agency, wms_state, cashea_status, odoo_delivery, stock_blocked)
  select 'o:' || x.id, 'VE', 'cubitt', 'shopify', 'odoo', x.id, 'TEST-615' || x.id, x.st, now() - interval '3 days', now() - interval '3 days', 'MRW', 'Listo para Despachar', x.cashea, 'pending', false
    from (values (-950001, 'cancel', null), (-950002, 'sale', 'CANCELLED'), (-950003, 'sale', 'IN_PROGRESS')) x(id, st, cashea);

  insert into public.warehouse_requests (country, source, kind, title, order_ref, odoo_order_id, odoo_model, odoo_res_id, status, created_at, status_at)
  values
    ('VE', 'odoo', 'cancelacion', 'T615 vieja', 'T1', -950001, 'sale.order', -950001, 'pending', now() - interval '25 hours', null),
    ('VE', 'odoo', 'cancelacion', 'T615 reciente', 'T1', -950001, 'sale.order', -950001, 'pending', now() - interval '23 hours', null),
    ('VE', 'odoo', 'cancelacion', 'T615 reabierta', 'T1', -950001, 'sale.order', -950001, 'pending', now() - interval '9 days', now() - interval '1 hour'),
    ('VE', 'odoo', 'cancelacion', 'T615 verificada', 'T1', -950001, 'sale.order', -950001, 'verified', now() - interval '9 days', now() - interval '25 hours'),
    ('VE', 'odoo', 'cancelacion', 'T615 cashea', 'T2', -950002, 'sale.order', -950002, 'pending', now() - interval '9 days', null),
    ('VE', 'odoo', 'cancelacion', 'T615 reactivada', 'T3', -950003, 'sale.order', -950003, 'pending', now() - interval '9 days', null),
    ('VE', 'manual', 'cancelacion', 'T615 manual', 'T1', -950001, null, null, 'pending', now() - interval '9 days', null),
    ('VE', 'odoo', 'cambio_envio', 'T615 cambio', 'T1', -950001, 'sale.order', -950001, 'pending', now() - interval '9 days', null);

  perform kenex_meta.close_stale_cancellations();

  for v in select * from (values
      ('T615 vieja', 'executed'), ('T615 reciente', 'pending'), ('T615 reabierta', 'pending'), ('T615 verificada', 'executed'),
      ('T615 cashea', 'pending'), ('T615 reactivada', 'executed'), ('T615 manual', 'pending'), ('T615 cambio', 'pending')) e(title, want) loop
    select status into s from public.warehouse_requests where title = v.title;
    if s is distinct from v.want then raise exception 'FAIL 1: % is %, expected %', v.title, s, v.want; end if;
  end loop;

  if (select count(*) from public.warehouse_request_events e join public.warehouse_requests r on r.id = e.request_id
       where r.title like 'T615 %' and e.to_status = 'executed' and e.body like 'Cerrada automáticamente%') <> 3 then
    raise exception 'FAIL 2: every automatic close must leave its event';
  end if;
  if kenex_meta.close_stale_cancellations() <> 0 then raise exception 'FAIL 3: second run must close nothing'; end if;
  if has_function_privilege('anon', 'kenex_meta.close_stale_cancellations()', 'execute')
     or has_function_privilege('authenticated', 'kenex_meta.close_stale_cancellations()', 'execute') then
    raise exception 'FAIL 4: must not be callable by users';
  end if;
end $$;
select 'TEST_0615_OK' as result;
