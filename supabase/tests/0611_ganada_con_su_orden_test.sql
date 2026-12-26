-- Test of 0611. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0611_ganada_con_su_orden_test.sql [supabase/migrations/0611_ganada_con_su_orden.sql]
do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_ids uuid[];
  v_id uuid;
  v_hint text;
  v_msg text;
begin
  select array_agg(id) into v_ids from (
    select c.id from public.conversations c
     where c.country = 'VE' and c.vertical = 'ventas' and c.status = 'resolved' and c.brand = 'cubitt'
       and not exists (select 1 from public.conversation_orders o where o.conversation_id = c.id)
     order by c.created_at desc limit 5) x;
  if v_admin is null or coalesce(array_length(v_ids, 1), 0) < 5 then raise exception 'FAIL 0: nothing to test with'; end if;
  update public.conversations set status = 'open', resolved_at = null, handled_by = 'human',
         stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'ventas' and s.key = 'advising')
   where id = any(v_ids);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 1. without an order: refused with the hint the screen reads, moving and closing
  foreach v_msg in array array['move', 'close'] loop
    v_hint := null;
    begin
      if v_msg = 'move' then perform public.move_stage(v_ids[1], 'won'); else perform public.close_conversation(v_ids[1], 'won', null, true); end if;
    exception when others then get stacked diagnostics v_hint = pg_exception_hint;
    end;
    if v_hint is distinct from 'order_required' then raise exception 'FAIL 1 (%): hint %', v_msg, v_hint; end if;
  end loop;
  -- 2. an order the customer only asked about does not count
  insert into public.conversation_orders (conversation_id, ref, source) values (v_ids[1], 'ZZT0611', 'consulta');
  v_hint := null;
  begin perform public.move_stage(v_ids[1], 'won'); exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_hint is distinct from 'order_required' then raise exception 'FAIL 2: an asked order counted as a sale'; end if;
  -- 3. assigned by the advisor (the same order) it goes through
  perform public.link_conversation_order(v_ids[1], 'ZZT0611', null, '{}');
  perform public.close_conversation(v_ids[1], 'won', null, true);
  if not exists (select 1 from public.conversations c join public.pipeline_stages s on s.id = c.stage_id where c.id = v_ids[1] and s.key = 'won' and c.status = 'resolved') then raise exception 'FAIL 3'; end if;
  -- 4. an order detected by the system counts
  insert into public.conversation_orders (conversation_id, ref, source) values (v_ids[2], 'ZZT0612', 'auto');
  perform public.move_stage(v_ids[2], 'won');
  -- 5. lost and the other funnels do not ask for it, and the case leaves Ventas
  perform public.move_stage(v_ids[3], 'lost', 'user', 'prueba');
  perform public.move_stage(v_ids[4], 'answered', 'user', 'no era una venta', 'info');
  select c.id into v_id from public.conversations c join public.pipeline_stages s on s.id = c.stage_id where c.id = v_ids[4] and c.vertical = 'info' and s.key = 'answered' and c.status in ('resolved', 'pending');
  if v_id is null then raise exception 'FAIL 5: not closed in Información'; end if;
  -- 6. the system (no person) is not asked
  perform set_config('request.jwt.claims', '', true);
  perform public.move_stage(v_ids[5], 'won', 'rule');
end $$;
select 'TEST_0611_OK' as result;
