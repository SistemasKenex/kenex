-- Test of 0597 (PEN-15835). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0597_cerrar_cambios_de_pedidos_que_ya_salieron_test.sql supabase/migrations/0597_….sql
do $$
begin
  if exists (select 1 from public.warehouse_requests w join public.order_queue q on q.odoo_id = w.odoo_order_id
              where w.source = 'odoo' and w.kind = 'cambio_envio' and w.status in ('pending', 'verified') and (q.shipped or q.stage in ('shipped', 'delivered'))) then
    raise exception 'FAIL 1: delivery changes of orders that left are still open';
  end if;
end $$;
select 'TEST_0597_OK' as result;
