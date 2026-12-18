-- Test of 0589 (PEN-15808). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0589_ventas_por_canal_rango_test.sql [supabase/migrations/0589_ventas_por_canal_rango.sql]
-- Reads the real queue and checks every shortcut of the card against a direct count of the same orders; two synthetic
-- orders (negative Odoo ids) sit one second either side of midnight in Caracas to pin where «Ayer» ends and «Hoy» starts.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_today date := (now() at time zone 'America/Caracas')::date;
  v_midnight timestamptz := (now() at time zone 'America/Caracas')::date::timestamp at time zone 'America/Caracas';
  v jsonb;
  v_failed boolean;
  v_n bigint;
  v_direct bigint;
  v_cubitt bigint;
  v_yesterday_before bigint;
  v_today_before bigint;
  r record;
begin
  -- one way in: the old (country, days, brand) function is gone
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'orders_sales_by_channel'
                and pg_get_function_identity_arguments(p.oid) <> 'p_country text, p_from date, p_to date, p_brand text') then
    raise exception 'FAIL 1: an older orders_sales_by_channel is still there';
  end if;

  -- anon (the public key) cannot run it: neither the grant nor the call
  if has_function_privilege('anon', 'public.orders_sales_by_channel(text, date, date, text)', 'execute')
     or has_function_privilege('public', 'public.orders_sales_by_channel(text, date, date, text)', 'execute') then
    raise exception 'FAIL 2: anon or PUBLIC can execute orders_sales_by_channel';
  end if;
  v_failed := false;
  begin
    set local role anon;
    perform public.orders_sales_by_channel('VE', v_today, v_today, null);
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  reset role;
  if v_failed then raise exception 'FAIL 3: anon ran orders_sales_by_channel'; end if;

  -- a signed-in user without the «pedidos» permission is refused
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  v_failed := false;
  begin
    perform public.orders_sales_by_channel('VE', v_today, v_today, null);
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 4: orders_sales_by_channel answered without the pedidos permission'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- ranges the card never sends are refused with a reason; the oldest allowed day (89 days back) is accepted
  for r in select * from (values (v_today, v_today - 1, 'desde after hasta'),
                                 (v_today, v_today + 1, 'hasta in the future'),
                                 (v_today - 90, v_today, 'older than the 90 days the queue keeps'),
                                 (null::date, v_today, 'no desde')) t(f, t, why) loop
    v_failed := false;
    begin
      perform public.orders_sales_by_channel('VE', r.f, r.t, null);
      v_failed := true;
    exception when invalid_parameter_value then null;
    end;
    if v_failed then raise exception 'FAIL 5: the range % – % (%) was accepted', r.f, r.t, r.why; end if;
  end loop;
  perform public.orders_sales_by_channel('VE', v_today - 89, v_today, null);

  -- every shortcut matches a direct count of the same orders, cut at midnight in Caracas
  for r in select * from (values ('Hoy', v_today, v_today),
                                 ('Ayer', v_today - 1, v_today - 1),
                                 ('7 días', v_today - 6, v_today),
                                 ('30 días', v_today - 29, v_today),
                                 ('Este mes', date_trunc('month', v_today)::date, v_today),
                                 ('Mes pasado', (date_trunc('month', v_today) - interval '1 month')::date, (date_trunc('month', v_today) - interval '1 day')::date))
                         t(label, f, t) loop
    v := public.orders_sales_by_channel('VE', r.f, r.t, null);
    if (v->>'since')::timestamptz <> r.f::timestamp at time zone 'America/Caracas'
       or (v->>'until')::timestamptz <> (r.t + 1)::timestamp at time zone 'America/Caracas' then
      raise exception 'FAIL 6 (%): the range runs % – %, not midnight to midnight in Caracas', r.label, v->>'since', v->>'until';
    end if;
    select coalesce(sum((x->>'n')::bigint), 0) into v_n from jsonb_array_elements(v->'rows') x;
    select count(*) into v_direct from public.order_queue q
     where q.country = 'VE'
       and (q.ordered_at at time zone 'America/Caracas')::date between r.f and r.t
       and q.stage not in ('cancelled', 'returned') and not public.order_is_unready_quote(q)
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id);
    if v_n <> v_direct then
      raise exception 'FAIL 7 (%): the rows add up to % orders, the queue has %', r.label, v_n, v_direct;
    end if;
    if exists (select 1 from jsonb_array_elements(v->'rows') x where (x->>'usd')::numeric < 0 or x->>'family' is null) then
      raise exception 'FAIL 8 (%): a row without channel or with a negative amount', r.label;
    end if;
    if (v->>'rate_missing')::int > 0 then
      raise exception 'FAIL 9 (%): % orders in bolívares without a rate to show them in US$', r.label, v->>'rate_missing';
    end if;
  end loop;

  -- Ayer + Hoy = the two days together: no order lost or counted twice at midnight
  select coalesce(sum((x->>'n')::bigint), 0) into v_n
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today - 1, v_today, null)->'rows') x;
  select coalesce(sum((x->>'n')::bigint), 0) into v_yesterday_before
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today - 1, v_today - 1, null)->'rows') x;
  select coalesce(sum((x->>'n')::bigint), 0) into v_today_before
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today, v_today, null)->'rows') x;
  if v_n <> v_yesterday_before + v_today_before then
    raise exception 'FAIL 10: Ayer (%) + Hoy (%) ≠ both days together (%)', v_yesterday_before, v_today_before, v_n;
  end if;

  -- the midnight edge in Caracas: 23:59:59 is yesterday, 00:00:00 is today
  insert into public.order_queue (key, country, channel, brand, source, odoo_id, odoo_name, odoo_state, odoo_delivery, amount, currency, ordered_at, odoo_write_at, stock_blocked)
  values ('o:-958901', 'VE', 'shopify', 'cubitt', 'SHOPIFY CUBITT', -958901, 'ZZT89A', 'sale', 'pending', 10, 'USD', v_midnight - interval '1 second', now(), false),
         ('o:-958902', 'VE', 'shopify', 'cubitt', 'SHOPIFY CUBITT', -958902, 'ZZT89B', 'sale', 'pending', 10, 'USD', v_midnight, now(), false);
  select coalesce(sum((x->>'n')::bigint), 0) into v_n
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today - 1, v_today - 1, null)->'rows') x;
  if v_n - v_yesterday_before <> 1 then
    raise exception 'FAIL 11: the order at 23:59:59 in Caracas added % to Ayer, expected 1', v_n - v_yesterday_before;
  end if;
  select coalesce(sum((x->>'n')::bigint), 0) into v_n
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today, v_today, null)->'rows') x;
  if v_n - v_today_before <> 1 then
    raise exception 'FAIL 12: the order at 00:00:00 in Caracas added % to Hoy, expected 1', v_n - v_today_before;
  end if;

  -- the four channels the client follows exist over 30 days and the brand filter keeps only that brand
  v := public.orders_sales_by_channel('VE', v_today - 29, v_today, null);
  if not exists (select 1 from jsonb_array_elements(v->'rows') x where x->>'family' = 'cashea' and x->>'brand' = 'casio')
     or not exists (select 1 from jsonb_array_elements(v->'rows') x where x->>'family' = 'shopify' and x->>'brand' = 'cubitt') then
    raise exception 'FAIL 13: Cashea Casio or Shopify Cubitt missing in the last 30 days: %', v->'rows';
  end if;
  select coalesce(sum((x->>'n')::bigint), 0) into v_cubitt from jsonb_array_elements(v->'rows') x where x->>'brand' = 'cubitt';
  v := public.orders_sales_by_channel('VE', v_today - 29, v_today, 'cubitt');
  if exists (select 1 from jsonb_array_elements(v->'rows') x where x->>'brand' is distinct from 'cubitt') then
    raise exception 'FAIL 14: the Cubitt filter returned other brands';
  end if;
  if (select coalesce(sum((x->>'n')::bigint), 0) from jsonb_array_elements(v->'rows') x) <> v_cubitt then
    raise exception 'FAIL 15: Cubitt alone does not match Cubitt in the full table';
  end if;

  raise notice 'OK 0589: all checks passed';
end $$;
