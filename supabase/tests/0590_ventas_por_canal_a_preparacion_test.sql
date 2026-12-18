-- Test of 0590 (PEN-15813). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0590_ventas_por_canal_a_preparacion_test.sql [supabase/migrations/0590_ventas_por_canal_a_preparacion.sql]
-- Every row of «Ventas por canal» says how many of its orders Ventas already sent to the warehouse (`sent`), checked
-- against a direct count of the real queue; two synthetic orders (negative Odoo ids) pin which stages count.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_today date := (now() at time zone 'America/Caracas')::date;
  v jsonb;
  v_sent bigint;
  v_direct bigint;
  v_before bigint;
  r record;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  for r in select * from (values ('Hoy', v_today, v_today),
                                 ('Ayer', v_today - 1, v_today - 1),
                                 ('30 días', v_today - 29, v_today)) t(label, f, t) loop
    v := public.orders_sales_by_channel('VE', r.f, r.t, null);
    if exists (select 1 from jsonb_array_elements(v->'rows') x
                where x->'sent' is null or (x->>'sent')::bigint < 0 or (x->>'sent')::bigint > (x->>'n')::bigint) then
      raise exception 'FAIL 1 (%): a row without «sent» or with more sent than orders: %', r.label, v->'rows';
    end if;
    select coalesce(sum((x->>'sent')::bigint), 0) into v_sent from jsonb_array_elements(v->'rows') x;
    select count(*) into v_direct from public.order_queue q
     where q.country = 'VE'
       and (q.ordered_at at time zone 'America/Caracas')::date between r.f and r.t
       and q.stage in ('preparing', 'confirmed', 'shipped', 'delivered')
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id);
    if v_sent <> v_direct then
      raise exception 'FAIL 2 (%): the rows say % sent to preparation, the queue has %', r.label, v_sent, v_direct;
    end if;
  end loop;

  -- an order still «Por confirmar» (confirmed in Odoo, not in the warehouse yet) counts as sold, not as sent;
  -- one in the WMS («Preparación») counts as both
  select coalesce(sum((x->>'sent')::bigint), 0) into v_before
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today, v_today, null)->'rows') x;
  insert into public.order_queue (key, country, channel, brand, source, odoo_id, odoo_name, odoo_state, odoo_delivery, wms_state, amount, currency, ordered_at, odoo_write_at, stock_blocked)
  values ('o:-959001', 'VE', 'shopify', 'cubitt', 'SHOPIFY CUBITT', -959001, 'ZZT90A', 'sale', 'pending', null, 10, 'USD', now(), now(), false),
         ('o:-959002', 'VE', 'shopify', 'cubitt', 'SHOPIFY CUBITT', -959002, 'ZZT90B', 'sale', 'pending', 'Preparación', 10, 'USD', now(), now(), false);
  if (select string_agg(stage, ',' order by key) from public.order_queue where key in ('o:-959001', 'o:-959002')) <> 'draft,preparing' then
    raise exception 'FAIL 3: the synthetic orders did not land in Por confirmar / En preparación';
  end if;
  select coalesce(sum((x->>'sent')::bigint), 0) into v_sent
    from jsonb_array_elements(public.orders_sales_by_channel('VE', v_today, v_today, null)->'rows') x;
  if v_sent - v_before <> 1 then
    raise exception 'FAIL 4: two new orders (one Por confirmar, one En preparación) added % to «sent», expected 1', v_sent - v_before;
  end if;

  raise notice 'OK 0590: all checks passed';
end $$;
