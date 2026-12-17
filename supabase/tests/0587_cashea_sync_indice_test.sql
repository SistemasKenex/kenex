-- Test of 0587. Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0587_cashea_sync_indice_test.sql [supabase/migrations/0587_cashea_sync_indice.sql]
-- The order sync calls order_queue_sync_cashea through the API role, cut at 8 s: it must finish well under that.

do $$
declare
  t timestamptz := clock_timestamp();
  v_ms numeric;
begin
  perform public.order_queue_sync_cashea('VE');
  v_ms := extract(epoch from clock_timestamp() - t) * 1000;
  if v_ms > 4000 then
    raise exception 'FAIL 1: order_queue_sync_cashea took % ms (the API role cuts at 8 s)', round(v_ms);
  end if;
  raise notice 'OK 0587: order_queue_sync_cashea in % ms', round(v_ms);
end $$;
