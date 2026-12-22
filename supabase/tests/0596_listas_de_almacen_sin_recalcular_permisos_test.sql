-- Test of 0596. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0596_…_test.sql [supabase/migrations/0596_….sql]
-- 1) one person of every kind of access sees exactly the rows the original rules give; 2) the lists of almacén answer well
-- under the 8 s of the API. Small samples on purpose: the migration under test holds its locks until the rollback.
create temp table t_wh as select * from public.warehouse_requests order by md5(id::text) limit 40;
create temp table t_pj as select odoo_id, country, brand from public.print_jobs order by md5(odoo_id::text) limit 60;
create temp table t_oq as select key, country, brand from public.order_queue order by md5(key) limit 60;
grant select on t_wh, t_pj, t_oq to authenticated;

do $$
declare u record; v_exp text; v_got text; n int := 0; t0 timestamptz; ms numeric; v_n int;
begin
  for u in
    select distinct on (r.key, m.brands is null, m.brands, m.labels is null) m.user_id, r.key
      from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
     where m.active and p.active order by r.key, m.brands is null, m.brands, m.labels is null, m.user_id limit 8
  loop
    n := n + 1;
    perform set_config('request.jwt.claims', json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
    select concat_ws('|',
      (select md5(string_agg(w.id::text, ',' order by w.id)) from t_wh w where app.can_see_warehouse_request((select r from public.warehouse_requests r where r.id = w.id))),
      (select coalesce(sum(g.rows_n), 0) from (select country, brand, count(*) rows_n from t_pj group by 1, 2) g where (country = any (app.countries_can('almacen', 'view')) or country = any (app.countries_can('pedidos', 'view'))) and (brand is null or app.brand_ok(country, brand))),
      (select coalesce(sum(g.rows_n), 0) from (select country, brand, count(*) rows_n from t_oq group by 1, 2) g where country = any (app.countries_can('pedidos', 'view')) and (brand is null or app.brand_ok(country, brand)))) into v_exp;
    set local role authenticated;
    select concat_ws('|',
      (select md5(string_agg(r.id::text, ',' order by r.id)) from public.warehouse_requests r where r.id in (select id from t_wh)),
      (select count(*) from public.print_jobs where odoo_id in (select odoo_id from t_pj)),
      (select count(*) from public.order_queue where key in (select key from t_oq))) into v_got;
    reset role;
    if v_got is distinct from v_exp then raise exception 'FAIL 1: % (%) sees something different: % / %', u.key, u.user_id, v_got, v_exp; end if;
  end loop;
  if n < 4 then raise exception 'FAIL 2: only % kinds of access checked', n; end if;

  select m.user_id into u from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id where r.key = 'almacen' and m.active and p.active limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  t0 := clock_timestamp();
  select count(*) into v_n from public.warehouse_requests where country = 'VE' and status in ('pending', 'verified');
  perform public.print_jobs_list('VE', true);
  ms := extract(epoch from clock_timestamp() - t0) * 1000;
  reset role;
  if v_n = 0 then raise exception 'FAIL 3: almacén sees no requests'; end if;
  if ms > 2000 then raise exception 'FAIL 4: the lists take % ms', round(ms); end if;

  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  set local role authenticated;
  if exists (select 1 from public.warehouse_requests) or exists (select 1 from public.print_jobs) or exists (select 1 from public.order_queue) then raise exception 'FAIL 5: open without a user'; end if;
  reset role;
  if has_function_privilege('anon', 'app.brand_scope()', 'execute') then raise exception 'FAIL 6: open to anon'; end if;
end $$;
select 'TEST_0596_OK' as result;
