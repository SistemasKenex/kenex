-- 0596 · Almacén lists load again (found while checking PEN-15835, 22-dic-2026).
-- «Solicitudes de almacén» took 8.9 s for Delia and «Impresión» timed out: the select policies computed the person's
-- permissions again for every row (about 5 ms each) and the API stops at 8 s, so the screen showed an error instead of the
-- changes. Same rules, computed once per query. Nobody sees more or less than before.

begin;
set local lock_timeout = '5s';

-- app.brand_ok(country, brand) as a list the policies read once: 'VE:cubitt' for a brand, 'VE:*' for every brand
create or replace function app.brand_scope()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(x.k), '{}') from (
    select c.code || ':' || b.brand as k
      from public.countries c
      cross join lateral (select app.my_brands(c.code) as brands) m
      cross join lateral unnest(coalesce(m.brands, array['*'])) as b(brand)) x
$$;
revoke all on function app.brand_scope() from public, anon;
grant execute on function app.brand_scope() to authenticated, service_role;

-- app.can_see_warehouse_request(r), written out so its permission checks run once
alter policy warehouse_requests_select on public.warehouse_requests using (
  (country = any ((select app.countries_can('almacen', 'view'))::text[])
    and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[]))
  or created_by = (select auth.uid())
  or (conversation_id is not null and country = any ((select app.countries_can('almacen', 'create'))::text[]) and app.can_see_conversation(conversation_id)));

alter policy print_jobs_select on public.print_jobs using (
  (country = any ((select app.countries_can('almacen', 'view'))::text[]) or country = any ((select app.countries_can('pedidos', 'view'))::text[]))
  and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[]));

alter policy order_queue_select on public.order_queue using (
  country = any ((select app.countries_can('pedidos', 'view'))::text[])
  and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[]));

commit;
