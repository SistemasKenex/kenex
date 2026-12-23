-- Test of 0602. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0602_cashea_sync_una_sola_pasada_test.sql [supabase/migrations/0602_cashea_sync_una_sola_pasada.sql]
-- 1) the live queue matches the rule of 0573 written out, 2) the rule case by case, 3) the sync stays far under the 8 s of
-- the API role when almost no refreshed order is older than the stale ones, 4) nothing is open to anon.
-- 2 and 3 age the live Casio orders and add made-up ones (negative numbers). That holds those rows for a few seconds: do not
-- run it at minutes 23 or 53, when the deep Cashea sync starts.
set local statement_timeout = '9s';
do $$
declare t0 timestamptz; ms numeric; v text;
begin
  perform public.order_queue_sync_cashea('VE');
  with ok as materialized (
    select co.* from public.cashea_orders co
     where co.country = 'VE' and co.channel in ('IN_APP','WEB_CHECKOUT','REMOTE') and co.status <> 'CANCELLED'
       and co.delivery_status is distinct from 'DELIVERED' and co.created_at > now() - interval '15 days'
       and not exists (select 1 from public.order_queue o where o.cashea_order_id = co.order_id and o.key like 'o:%')
       and not exists (select 1 from public.shopify_order_refs s join public.order_queue o on upper(o.client_ref) = s.name where s.cashea_order_id = co.order_id)
       and not exists (select 1 from public.order_missing_resolutions r where r.country = co.country and r.cashea_order_id = co.order_id)
  ), want as (
    select 'c:' || ok.order_id as key from ok
     where not (ok.synced_at < now() - interval '3 hours' and exists (
       select 1 from public.cashea_orders older where older.brand = ok.brand and older.created_at < ok.created_at - interval '2 hours'
          and older.synced_at >= now() - interval '3 hours'))
  ), have as (select key from public.order_queue where country = 'VE' and key like 'c:%')
  select string_agg(d.key, ',') into v from ((select key from want except select key from have) union all (select key from have except select key from want)) d;
  if v is not null then raise exception 'FAIL 1: the queue differs from the rule in %', left(v, 300); end if;

  -- 2) with nothing refreshed in the brand, a stale order stays
  update public.cashea_orders set synced_at = now() - interval '4 hours' where brand = 'casio' and synced_at >= now() - interval '3 hours';
  insert into public.cashea_orders (brand, order_id, country, created_at, status, delivery_status, channel, store, amount, products, synced_at)
  values ('casio', -8, 'VE', now() - interval '1 day', 'IN_PROGRESS', 'TO_DELIVER', 'IN_APP', 'Test', 1, '[]'::jsonb, now() - interval '4 hours');
  perform public.order_queue_sync_cashea('VE');
  if not exists (select 1 from public.order_queue where key = 'c:-8') then raise exception 'FAIL 2: a stale order left with nothing refreshed in its brand'; end if;

  insert into public.cashea_orders (brand, order_id, country, created_at, status, delivery_status, channel, store, amount, products, synced_at)
  select 'casio', x.id, 'VE', now() - x.age, x.status, x.delivery, 'IN_APP', 'Test', 1, '[]'::jsonb, now() - x.sync
    from (values
      (-1, interval '5 days',                       'IN_PROGRESS', 'DELIVERED',  interval '1 minute'), -- oldest refreshed
      (-2, interval '5 days' - interval '3 hours',  'IN_PROGRESS', 'TO_DELIVER', interval '4 hours'),  -- dropped by the API
      (-3, interval '5 days' - interval '1 hour',   'IN_PROGRESS', 'TO_DELIVER', interval '4 hours'),  -- under 2 h newer: kept
      (-4, interval '6 days',                       'IN_PROGRESS', 'TO_DELIVER', interval '4 hours'),  -- older than all refreshed: kept
      (-5, interval '1 day',                        'IN_PROGRESS', 'TO_DELIVER', interval '1 minute'), -- refreshed: kept
      (-6, interval '1 day',                        'CANCELLED',   'TO_DELIVER', interval '1 minute'), -- cancelled: out
      (-7, interval '16 days',                      'IN_PROGRESS', 'TO_DELIVER', interval '4 hours')   -- over 15 days: does not enter
    ) x(id, age, status, delivery, sync);
  -- 3) 15,000 refreshed orders newer than 800 stale ones: what the failures from 21:54 UTC looked like
  insert into public.cashea_orders (brand, order_id, country, created_at, status, delivery_status, channel, store, amount, products, synced_at)
  select 'casio', -1000 - i, 'VE', now() - case when i <= 800 then interval '10 days' else interval '1 day' end, 'IN_PROGRESS',
         case when i <= 800 then 'TO_DELIVER' else 'DELIVERED' end, 'IN_APP', 'Test', 1, '[]'::jsonb,
         now() - case when i <= 800 then interval '4 hours' else interval '1 minute' end
    from generate_series(1, 15800) i;
  t0 := clock_timestamp();
  perform public.order_queue_sync_cashea('VE');
  ms := extract(epoch from clock_timestamp() - t0) * 1000;
  -- -8 was in the queue and now has older refreshed orders: it leaves
  select string_agg(cashea_order_id::text, ',' order by cashea_order_id desc) into v from public.order_queue where key like 'c:-%' and cashea_order_id > -1000;
  if v is distinct from '-3,-4,-5' then raise exception 'FAIL 2: in the queue %, expected -3,-4,-5', v; end if;
  if (select count(*) from public.order_queue where key like 'c:-%' and cashea_order_id < -1000) <> 800 then raise exception 'FAIL 3: stale orders with nothing older refreshed were lost'; end if;
  if ms > 3000 then raise exception 'FAIL 3: the sync takes % ms (the API role stops at 8 s)', round(ms); end if;

  if has_function_privilege('anon', 'public.order_queue_sync_cashea(text)', 'execute')
     or has_function_privilege('authenticated', 'public.order_queue_sync_cashea(text)', 'execute')
     or not has_function_privilege('service_role', 'public.order_queue_sync_cashea(text)', 'execute')
     or to_regprocedure('public.cashea_order_dropped_by_api(public.cashea_orders)') is not null then raise exception 'FAIL 4: permissions'; end if;
  perform set_config('test.ms', round(ms)::text, true);
end $$;
select 'TEST_0602_OK' as result, current_setting('test.ms') as worst_case_ms;
