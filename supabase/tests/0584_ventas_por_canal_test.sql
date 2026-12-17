-- Test of 0584 (PEN-15791). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0584_ventas_por_canal_test.sql [supabase/migrations/0584_ventas_por_canal.sql]
-- Reads the real queue (read only) and checks the sales by channel and brand against a direct count of the same orders.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v jsonb;
  v_failed boolean := false;
  v_n bigint;
  v_direct bigint;
  v_cubitt bigint;
  d int;
begin
  if has_function_privilege('anon', 'public.orders_sales_by_channel(text, integer, text)', 'execute') then
    raise exception 'FAIL 1: anon can execute orders_sales_by_channel';
  end if;

  -- a signed-in user without the «pedidos» permission is refused
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform public.orders_sales_by_channel('VE', 7, null);
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 2: orders_sales_by_channel answered without the pedidos permission'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  foreach d in array array[0, 7, 30] loop
    v := public.orders_sales_by_channel('VE', d, null);
    select coalesce(sum((r->>'n')::bigint), 0) into v_n from jsonb_array_elements(v->'rows') r;
    -- same orders counted directly: not cancelled nor returned, no quotation still being built nor workshop charge (0586), ordered since `since`
    select count(*) into v_direct from public.order_queue q
     where q.country = 'VE' and q.ordered_at >= (v->>'since')::timestamptz
       and q.stage not in ('cancelled', 'returned') and not public.order_is_unready_quote(q)
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id);
    if v_n <> v_direct then
      raise exception 'FAIL 3 (% días): the rows add up to % orders, the queue has %', d, v_n, v_direct;
    end if;
    if exists (select 1 from jsonb_array_elements(v->'rows') r where (r->>'usd')::numeric < 0 or r->>'family' is null) then
      raise exception 'FAIL 4 (% días): a row without channel or with a negative amount', d;
    end if;
    if (v->>'rate_missing')::int > 0 then
      raise exception 'FAIL 4b (% días): % orders in bolívares without a rate to show them in US$', d, v->>'rate_missing';
    end if;
  end loop;

  -- «Hoy» starts at midnight in Caracas
  v := public.orders_sales_by_channel('VE', 0, null);
  if (v->>'since')::timestamptz <> date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas' then
    raise exception 'FAIL 5: «Hoy» starts at %, not at midnight in Caracas', v->>'since';
  end if;

  -- the four channels the client asked for exist and Cashea / Shopify are told apart per brand
  v := public.orders_sales_by_channel('VE', 30, null);
  if not exists (select 1 from jsonb_array_elements(v->'rows') r where r->>'family' = 'cashea' and r->>'brand' = 'casio')
     or not exists (select 1 from jsonb_array_elements(v->'rows') r where r->>'family' = 'shopify' and r->>'brand' = 'cubitt') then
    raise exception 'FAIL 6: Cashea Casio or Shopify Cubitt missing in the last 30 days: %', v->'rows';
  end if;
  -- an order whose Odoo origin says SHOPIFY is a Shopify sale even when it was paid with Cashea
  if (select count(*) from public.order_queue q where q.country = 'VE' and q.channel = 'cashea_web' and q.source ilike 'shopify%'
        and q.ordered_at >= (v->>'since')::timestamptz and q.stage not in ('cancelled', 'returned')) > 0
     and (select coalesce(sum((r->>'n')::bigint), 0) from jsonb_array_elements(v->'rows') r where r->>'family' = 'shopify')
       < (select count(*) from public.order_queue q where q.country = 'VE' and q.source ilike 'shopify%'
            and q.ordered_at >= (v->>'since')::timestamptz and q.stage not in ('cancelled', 'returned') and not public.order_is_unready_quote(q)
            and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)) then
    raise exception 'FAIL 7: orders with Odoo origin SHOPIFY are not all counted as Shopify';
  end if;

  -- the brand filter only keeps that brand and its rows match the unfiltered ones
  select coalesce(sum((r->>'n')::bigint), 0) into v_cubitt from jsonb_array_elements(v->'rows') r where r->>'brand' = 'cubitt';
  v := public.orders_sales_by_channel('VE', 30, 'cubitt');
  if exists (select 1 from jsonb_array_elements(v->'rows') r where r->>'brand' is distinct from 'cubitt') then
    raise exception 'FAIL 8: the Cubitt filter returned other brands';
  end if;
  if (select coalesce(sum((r->>'n')::bigint), 0) from jsonb_array_elements(v->'rows') r) <> v_cubitt then
    raise exception 'FAIL 9: Cubitt alone does not match Cubitt in the full table';
  end if;

  raise notice 'PASS 0584';
end $$;
