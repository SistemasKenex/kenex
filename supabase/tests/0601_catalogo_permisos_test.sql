-- Test of 0601. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0601_…_test.sql [supabase/migrations/0601_….sql]
-- Every scope of brands sees the products app.brand_ok gives, and nobody without a user sees any. Short on purpose: the
-- migration under test holds its lock on the catalog until the rollback.
do $$
declare u record; v_exp bigint; v_got bigint; n int := 0;
begin
  for u in select distinct on (m.brands) m.user_id from public.memberships m join public.profiles p on p.id = m.user_id where m.active and p.active order by m.brands, m.user_id loop
    n := n + 1;
    perform set_config('request.jwt.claims', json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
    select coalesce(sum(g.c), 0) into v_exp from (select country, brand, count(*) c from public.catalog_products group by 1, 2) g where g.country = any (app.my_countries()) and app.brand_ok(g.country, g.brand);
    set local role authenticated;
    select count(*) into v_got from public.catalog_products;
    reset role;
    if v_got <> v_exp then raise exception 'FAIL 1: % sees % products, expected %', u.user_id, v_got, v_exp; end if;
  end loop;
  if n < 2 then raise exception 'FAIL 2: only % scopes checked', n; end if;
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  set local role authenticated;
  if exists (select 1 from public.catalog_products) then raise exception 'FAIL 3: open without a user'; end if;
  reset role;
  if (select qual from pg_policies where tablename = 'catalog_products' and policyname = 'catalog_products_select') like '%brand_ok(%' then raise exception 'FAIL 4: brands computed per row'; end if;
end $$;
select 'TEST_0601_OK' as result;
