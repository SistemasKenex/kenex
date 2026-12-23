-- 0602 · The order sync stops hitting the 8 s limit of the API role again (PEN-15874, 22 and 23-dic-2026).
-- An order Cashea's API no longer returns is recognized because an order of the same brand, more than 2 hours older, was
-- refreshed in the last 3 hours and it was not (0573). That was asked again for every stale order, on insert and on delete:
-- when few of the refreshed orders are older, each question reads thousands of rows (1.8 million pages, 8.4 s per pass).
-- The index of 0587 only shortened each question. «Some refreshed order is older» is the same as «the oldest refreshed
-- order is older», so that date is now read once per brand (0.13 s) and compared. Same rule, same results.
-- Functions only: no table is locked and no data changes.
begin;
set local lock_timeout = '5s';

create or replace function public.order_queue_sync_cashea(p_country text default 'VE') returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
  -- per brand: a stale order created after this moment is one the API stopped returning
  v_dropped_after jsonb := (
    select jsonb_object_agg(b.brand, b.dropped_after)
      from (select r.brand, min(r.created_at) + interval '2 hours' as dropped_after
              from public.cashea_orders r
             where r.synced_at >= now() - interval '3 hours'
             group by r.brand) b);
begin
  insert into public.order_queue as q (key, country, brand, channel, source, cashea_order_id, amount, currency, ordered_at, synced_at)
  select 'c:' || co.order_id, co.country, co.brand,
         case co.channel when 'IN_APP' then 'cashea_app' when 'WEB_CHECKOUT' then 'cashea_web' else 'cashea_link' end,
         co.store, co.order_id, co.amount, 'USD', co.created_at, now()
    from public.cashea_orders co
   where co.country = p_country
     and co.channel in ('IN_APP','WEB_CHECKOUT','REMOTE')
     and co.status <> 'CANCELLED' and co.delivery_status is distinct from 'DELIVERED'
     and co.created_at > now() - interval '15 days'
     and (co.synced_at >= now() - interval '3 hours'
          or co.created_at <= coalesce((v_dropped_after ->> co.brand)::timestamptz, 'infinity'))
     and not exists (select 1 from public.order_queue o where o.cashea_order_id = co.order_id and o.key like 'o:%')
     and not exists (select 1 from public.shopify_order_refs s join public.order_queue o on upper(o.client_ref) = s.name
                      where s.cashea_order_id = co.order_id)
     and not exists (select 1 from public.order_missing_resolutions r where r.country = co.country and r.cashea_order_id = co.order_id)
  on conflict (key) do update set source = excluded.source, amount = excluded.amount, synced_at = now();
  get diagnostics n = row_count;

  update public.order_queue q set cashea_status = co.status, cashea_delivery = co.delivery_status
    from public.cashea_orders co
   where q.country = p_country and q.cashea_order_id = co.order_id
     and (q.cashea_status is distinct from co.status or q.cashea_delivery is distinct from co.delivery_status);

  delete from public.order_queue q
   where q.country = p_country and q.key like 'c:%'
     and (exists (select 1 from public.order_queue o where o.cashea_order_id = q.cashea_order_id and o.key like 'o:%')
       or exists (select 1 from public.shopify_order_refs s join public.order_queue o on upper(o.client_ref) = s.name
                   where s.cashea_order_id = q.cashea_order_id)
       or exists (select 1 from public.order_missing_resolutions r where r.country = q.country and r.cashea_order_id = q.cashea_order_id)
       or not exists (select 1 from public.cashea_orders co
                       where co.order_id = q.cashea_order_id
                         and co.status <> 'CANCELLED'
                         and co.delivery_status is distinct from 'DELIVERED'
                         and co.created_at > now() - interval '15 days'
                         and (co.synced_at >= now() - interval '3 hours'
                              or co.created_at <= coalesce((v_dropped_after ->> co.brand)::timestamptz, 'infinity'))));
  return n;
end $$;
revoke all on function public.order_queue_sync_cashea(text) from public, anon, authenticated;
grant execute on function public.order_queue_sync_cashea(text) to service_role;

-- only the sync used it, and it was open to anon
drop function if exists public.cashea_order_dropped_by_api(public.cashea_orders);

commit;
