-- Test of 0600. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0600_…_test.sql [supabase/migrations/0600_….sql]
-- 1) search → messages gives the newest visible ones, 2) contacts are not lost to a cut made before the permissions,
-- 3) the TV and the order notices answer well under their limits (3 s and 8 s), 4) the daily cap of notices still holds.
set local statement_timeout = '40s';
do $$
declare u record; r jsonb; v_exp text; v_got text; t0 timestamptz; ms numeric; v_n int; v_vis int; q tsquery := websearch_to_tsquery('public.es_unaccent'::regconfig, 'gracias');
begin
  for u in
    select distinct on (r.key) m.user_id, r.key from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
     where m.active and p.active and r.key in ('admin', 'supervisor', 'agent', 'almacen') order by r.key, m.user_id
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
    -- the rule of conversations_select, written out
    select string_agg(x.id::text, ',' order by x.created_at desc, x.id) into v_exp from (
      select m.id, m.created_at from (select app.my_scope() s, app.my_queue_ids() qs offset 0) z, public.messages m join public.conversations c on c.id = m.conversation_id
       where app.es_tsv(m.body) @@ q and m.country = 'VE' and m.created_at >= now() - interval '180 days'
         and m.created_at > now() - interval '2 days'
         and app.conv_ok(z.s, u.user_id, z.qs, c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
         and app.brand_ok(c.country, c.brand)
       order by m.created_at desc limit 5) x;
    select count(*) into v_vis from (select app.my_scope() s, app.my_queue_ids() qs offset 0) z, public.contacts k
     where k.merged_into is null and k.country = 'VE' and app.norm_text(k.name) like '%maria%' and app.can_see_contact_with(z.s, u.user_id, z.qs, k.id, k.country);
    set local role authenticated;
    t0 := clock_timestamp();
    r := public.search('gracias', '{"country":"VE","types":["messages"]}', 5);
    ms := extract(epoch from clock_timestamp() - t0) * 1000;
    select string_agg(e->>'id', ',' order by (e->>'created_at')::timestamptz desc, (e->>'id')::uuid) into v_got from jsonb_array_elements(r->'messages') e where (e->>'created_at')::timestamptz > now() - interval '2 days';
    v_n := jsonb_array_length(public.search('maria', '{"country":"VE","types":["contacts"]}', 10)->'contacts');
    reset role;
    if v_got is distinct from v_exp then raise exception 'FAIL 1: % sees other messages: % / %', u.key, v_got, v_exp; end if;
    if ms > 2500 then raise exception 'FAIL 2: messages take % ms for %', round(ms), u.key; end if;
    if v_n <> least(10, v_vis) then raise exception 'FAIL 3: % finds % «maria» and can see %', u.key, v_n, v_vis; end if;
  end loop;

  perform public.tv_almacen_feed('VE', null);
  t0 := clock_timestamp();
  perform public.tv_almacen_feed('VE', null);
  ms := extract(epoch from clock_timestamp() - t0) * 1000;
  if ms > 1200 then raise exception 'FAIL 4: the TV takes % ms (limit 3 s)', round(ms); end if;

  t0 := clock_timestamp();
  select count(*) into v_n from public.motor_order_notify_candidates(200, false);
  ms := extract(epoch from clock_timestamp() - t0) * 1000;
  if ms > 2500 then raise exception 'FAIL 5: order notices take % ms', round(ms); end if;
  update public.order_notify_settings set daily_cap = 1;
  if exists (select 1 from public.motor_order_notify_candidates(200, false)) or exists (select 1 from public.motor_order_received_candidates(200, false)) then raise exception 'FAIL 6: the daily cap is ignored'; end if;

  if has_function_privilege('anon', 'app.search_message_cands(text, tsquery, timestamptz, timestamptz)', 'execute')
     or has_function_privilege('anon', 'app.search_contact_matches(text, text, text, text, text, text)', 'execute') then raise exception 'FAIL 7: open to anon'; end if;
end $$;
select 'TEST_0600_OK' as result;
