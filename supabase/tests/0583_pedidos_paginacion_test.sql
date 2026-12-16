-- Test of 0583 (PEN-15783). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0583_pedidos_paginacion_test.sql [supabase/migrations/0583_pedidos_paginacion.sql]
-- Reads the real queue (read only) and checks that paging gives every order once, in the same order, with the right total.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_full text[];
  v_paged text[] := '{}';
  v_page text[];
  v_total bigint;
  v_n int;
  v_off int := 0;
  v_prev numeric;
  r record;
  v_failed boolean := false;
begin
  if has_function_privilege('anon', 'public.orders_queue_page(text, text, text, text, text, text, text, integer, integer)', 'execute') then
    raise exception 'FAIL 1: anon can execute orders_queue_page';
  end if;
  if has_function_privilege('anon', 'app.order_queue_conversation(text, integer, text, text, bigint, text)', 'execute')
     or has_function_privilege('authenticated', 'app.order_queue_conversation(text, integer, text, text, bigint, text)', 'execute') then
    raise exception 'FAIL 2: the conversation helper is callable from the API';
  end if;

  -- a signed-in user without the «pedidos» permission is refused
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform 1 from public.orders_queue_page('VE', 'stale', null, null, null, null, 'asc', 0, 10);
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 3: orders_queue_page answered without the pedidos permission'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- «Más de 7 días»: every page of 100 together = the whole tab, same order, total = size of the tab
  select array_agg(oq.key) into v_full from public.orders_queue('VE', 'stale', null, null, null, 20000) oq;
  loop
    select array_agg(p.key), max(p.total_count), count(*) into v_page, v_total, v_n
      from public.orders_queue_page('VE', 'stale', null, null, null, null, 'asc', v_off, 100) p;
    exit when v_n = 0;
    if v_total <> coalesce(array_length(v_full, 1), 0) then
      raise exception 'FAIL 4: total_count % <> % orders in the tab', v_total, array_length(v_full, 1);
    end if;
    v_paged := v_paged || v_page;
    v_off := v_off + 100;
  end loop;
  if v_paged is distinct from v_full then
    raise exception 'FAIL 5: the pages (% rows) do not add up to the tab (% rows) in the same order',
      coalesce(array_length(v_paged, 1), 0), coalesce(array_length(v_full, 1), 0);
  end if;
  if coalesce(array_length(v_full, 1), 0) <= 300 then
    raise notice 'note: «Más de 7 días» has % orders today (the old cut was 300)', coalesce(array_length(v_full, 1), 0);
  end if;

  -- the old cut of orders_queue still works (TV Almacén, Excel and quick searches use it)
  if (select count(*) from public.orders_queue('VE', 'stale', null, null, null, 300)) <> least(300, coalesce(array_length(v_full, 1), 0)) then
    raise exception 'FAIL 6: orders_queue(…, 300) no longer returns its first 300 rows';
  end if;

  -- sorting is done before paging: «Monto» descending gives the largest amounts on page 1
  v_prev := null;
  for r in select p.amount from public.orders_queue_page('VE', 'stale', null, null, null, 'amount', 'desc', 0, 50) p loop
    if r.amount is not null and v_prev is not null and r.amount > v_prev then
      raise exception 'FAIL 7: «Monto» descending is not sorted (% after %)', r.amount, v_prev;
    end if;
    v_prev := coalesce(r.amount, v_prev);
  end loop;
  if (select max(p.amount) from public.orders_queue_page('VE', 'stale', null, null, null, 'amount', 'desc', 0, 1) p)
     is distinct from (select max(oq.amount) from public.orders_queue('VE', 'stale', null, null, null, 20000) oq) then
    raise exception 'FAIL 8: the first page of «Monto» descending is not the largest amount of the whole tab';
  end if;

  -- «Cliente» ascending follows the customer name over the whole tab
  select array_agg(p.key) into v_page from public.orders_queue_page('VE', 'stale', null, null, null, 'customer', 'asc', 0, 20000) p;
  if (select array_agg(x.key order by nullif(trim(x.customer_name), '') asc nulls last, x.stage_since, x.key)
        from public.orders_queue('VE', 'stale', null, null, null, 20000) x) is distinct from v_page then
    raise exception 'FAIL 9: «Cliente» ascending does not follow the customer name';
  end if;

  -- the search keeps working with paging and its total counts only the matches
  select max(p.total_count), count(*) into v_total, v_n
    from public.orders_queue_page('VE', 'all', null, null, (select oq.odoo_name from public.orders_queue('VE', 'stale', null, null, null, 1) oq), null, 'asc', 0, 100) p;
  if v_n < 1 or v_total <> v_n then
    raise exception 'FAIL 10: a search by order number gave % rows with total %', v_n, v_total;
  end if;

  -- «Lead» sorts by conversation number (orders without conversation last)
  v_prev := null;
  for r in select p.conversation_number from public.orders_queue_page('VE', 'stale', null, null, null, 'lead', 'asc', 0, 200) p loop
    if v_prev is not null and v_prev <> -1 and r.conversation_number is not null and r.conversation_number < v_prev then
      raise exception 'FAIL 11: «Lead» ascending is not sorted (% after %)', r.conversation_number, v_prev;
    end if;
    if v_prev is not null and r.conversation_number is not null and v_prev = -1 then
      raise exception 'FAIL 12: a lead appears after orders without lead';
    end if;
    v_prev := coalesce(r.conversation_number, -1);
  end loop;

  raise notice 'PASS 0583: % orders in «Más de 7 días», paged in %', array_length(v_full, 1), v_off / 100;
end $$;
