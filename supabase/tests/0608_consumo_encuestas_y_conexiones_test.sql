-- Test of 0608 (PEN-15889). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0608_…_test.sql [supabase/migrations/0608_….sql]
-- Pass the migration only when webhook_events_source_created_idx already exists: otherwise it is built under a lock.
-- 1) one person of every kind of access sees exactly the rows the original rules give; 2) the screens answer under the 8 s of the
-- API; 3) nothing opens without a user or a permission. Small samples on purpose: the migration under test holds its locks until
-- the rollback, and Nova writes to ai_runs on every turn.
create temp table t_ai as select id, created_at, country, brand, conversation_id from public.ai_runs where created_at > now() - interval '10 days' order by md5(id::text) limit 24;
create temp table t_cs as select id, country, brand from public.csat_surveys order by md5(id::text) limit 60;
grant select on t_ai, t_cs to authenticated;
set local statement_timeout = '15s';

do $$
declare u record; v_exp text; v_got text; n int := 0; v_some boolean := false; v_none boolean := false;
begin
  for u in
    select distinct on (coalesce(r.key, m.role), m.brands is null, m.brands) m.user_id, coalesce(r.key, m.role) as key
      from public.memberships m left join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
     where m.active and p.active order by coalesce(r.key, m.role), m.brands is null, m.brands, m.user_id limit 10
  loop
    n := n + 1;
    perform set_config('request.jwt.claims', json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
    select concat_ws('|',
      (select md5(string_agg(a.id::text, ',' order by a.id)) from t_ai a
        where (a.country = any (app.countries_see_all()) or (a.conversation_id is not null and app.can_see_conversation(a.conversation_id))) and app.brand_ok(a.country, a.brand)),
      (select coalesce(sum(s.n), 0) from (select country, brand, count(*) as n from t_cs group by 1, 2) s
        where app.is_platform_admin() or (app.can(s.country, 'encuestas', 'view') and app.brand_ok(s.country, s.brand)))) into v_exp;
    set local role authenticated;
    select concat_ws('|',
      (select md5(string_agg(a.id::text, ',' order by a.id)) from public.ai_runs a join t_ai t on t.id = a.id and t.created_at = a.created_at),
      (select count(*) from public.csat_surveys where id in (select id from t_cs))) into v_got;
    reset role;
    if v_got is distinct from v_exp then raise exception 'FAIL 1: % (%) sees something different: % / %', u.key, u.user_id, v_got, v_exp; end if;
    v_some := v_some or v_got like '%|60'; v_none := v_none or v_got like '%|0';
  end loop;
  if n < 6 or not v_some or not v_none then raise exception 'FAIL 2: the sample proves nothing (% kinds of access)', n; end if;

  -- a person without «encuestas» gets nothing, and Conexiones still asks for its permission
  perform set_config('request.jwt.claims', json_build_object('sub', (select m.user_id from public.memberships m join public.roles r on r.id = m.role_id
    join public.profiles p on p.id = m.user_id where r.key = 'agent' and m.active and p.active limit 1), 'role', 'authenticated')::text, true);
  set local role authenticated;
  if (public.csat_stats('VE', null, 30)->>'sent')::int <> 0 then raise exception 'FAIL 3: an advisor reads the surveys'; end if;
  begin
    perform public.integrations_overview('VE');
    raise exception 'FAIL 4: Conexiones open without permission';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  if exists (select 1 from public.ai_runs) or exists (select 1 from public.csat_surveys) or exists (select 1 from public.csat_insights) then raise exception 'FAIL 5: open without a user'; end if;
  reset role;
  if has_function_privilege('anon', 'public.integrations_overview(text)', 'execute') then raise exception 'FAIL 6: Conexiones open to anon'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', (select m.user_id from public.memberships m join public.profiles p on p.id = m.user_id
    where m.role = 'admin' and m.country = 'VE' and m.active and p.active order by m.user_id limit 1), 'role', 'authenticated')::text, true);
end $$;

-- as an administrator of the country, with the limit the API has: a slow one is cancelled here as it is there
set local role authenticated;
set local statement_timeout = '8s';
select (public.csat_stats('VE', null, 30)->>'sent')::int > 0 as encuestas;
select count(*) > 0 as respuestas from public.csat_responses('VE', null, 30);
select (public.admin_ai_usage('VE', null, 30)->>'turns')::int > 0 as consumo;
select public.integrations_overview('VE') ? 'channels' as conexiones;
reset role;
select 'TEST_0608_OK' as result;
