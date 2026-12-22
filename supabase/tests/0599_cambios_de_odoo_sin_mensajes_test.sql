-- Test of 0599. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0599_…_test.sql [supabase/migrations/0599_….sql]
do $$
declare
  p jsonb := jsonb_build_object('country', 'VE', 'model', 'logistics.dispatch', 'res_id', -599, 'title', 'Test 0599', 'kind', 'cambio_envio',
    'order_ref', 'ZZT0599', 'author', 'Test', 'message_ids', '[]'::jsonb, 'notes', '[]'::jsonb,
    'changes', '[{"field":"priority","label":"Prioridad","before":"Baja","after":"Alta"}]'::jsonb, 'snapshot', '{"priority":"Alta"}'::jsonb);
  a jsonb; b jsonb; r public.warehouse_requests;
begin
  a := public.motor_warehouse_odoo_upsert(p);
  b := public.motor_warehouse_odoo_upsert(p || '{"changes":[{"field":"notes","label":"Observaciones","before":"","after":"Frágil"},{"field":"priority","label":"Prioridad","before":"Alta","after":"Urgente"}],"snapshot":{"priority":"Urgente","notes":"Frágil"}}');
  if not (a->>'created')::boolean or (b->>'created')::boolean or a->>'id' <> b->>'id' then raise exception 'FAIL 1: the second change opened another request: % / %', a, b; end if;
  select * into r from public.warehouse_requests where id = (a->>'id')::uuid;
  if r.odoo_message_ids is distinct from '{}' then raise exception 'FAIL 2: message ids %', r.odoo_message_ids; end if;
  if jsonb_array_length(r.changes) <> 2 or not r.changes @> '[{"field":"priority","before":"Baja","after":"Urgente"},{"field":"notes","after":"Frágil"}]' then
    raise exception 'FAIL 3: changes not merged: %', r.changes; end if;
  if (select data->>'priority' from public.warehouse_odoo_snapshots where model = 'logistics.dispatch' and res_id = -599) <> 'Urgente' then raise exception 'FAIL 4: snapshot not updated'; end if;
  -- with messages it keeps joining them without repeats
  perform public.motor_warehouse_odoo_upsert(p || '{"message_ids":[7,5]}');
  perform public.motor_warehouse_odoo_upsert(p || '{"message_ids":[5,9]}');
  select * into r from public.warehouse_requests where id = r.id;
  if r.odoo_message_ids <> '{5,7,9}' then raise exception 'FAIL 5: message ids %', r.odoo_message_ids; end if;
end $$;
select 'TEST_0599_OK' as result;
