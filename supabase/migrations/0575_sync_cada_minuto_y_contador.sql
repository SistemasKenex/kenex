-- 0575 · Confirmación de sincronización cada 1 minuto en Odoo, Shopify y Cashea + contador real de ciclos en order_queue_meta (Gabriel, 15-dic-2026).
-- 1) kenex-cashea-sync pasa de cada 5 min a cada 1 min (* * * * *, 1 página = 100 órdenes más recientes por marca, ~1.2 s).
--    kenex-cashea-sync-deep sigue cada 30 min (barrido de 15 días).
-- 2) order_queue_meta lleva un contador real sync_runs que sube +1 en cada corrida de orders_sync cada minuto.
begin;

alter table public.order_queue_meta
  add column if not exists sync_runs bigint not null default 0;

create or replace function kenex_meta.order_queue_meta_bump_runs()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.synced_at is distinct from old.synced_at then
    new.sync_runs := coalesce(old.sync_runs, 0) + 1;
  end if;
  return new;
end $$;

drop trigger if exists trg_order_queue_meta_runs on public.order_queue_meta;
create trigger trg_order_queue_meta_runs
  before update on public.order_queue_meta
  for each row execute function kenex_meta.order_queue_meta_bump_runs();

-- Expone sync_runs y cashea_synced_at en tv_pedidos_feed sin romper consumidores existentes
create or replace function public.tv_pedidos_feed(
  p_country text default 'VE',
  p_brand text default null,
  p_stage text default null,
  p_limit integer default 120
)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_country text := upper(coalesce(nullif(trim(p_country), ''), 'VE'));
  v_brand text := nullif(lower(trim(coalesce(p_brand, ''))), '');
  v_stage text := nullif(lower(trim(coalesce(p_stage, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 120), 10), 250);
  v_meta jsonb;
  v_summary jsonb;
  v_orders jsonb;
begin
  if not exists (select 1 from public.countries c where c.code = v_country) then
    raise exception 'pais invalido' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'synced_at', m.synced_at,
    'last_error', m.last_error,
    'sync_runs', coalesce(m.sync_runs, 0),
    'cashea_synced_at', (select max(co.synced_at) from public.cashea_orders co where co.country = v_country),
    'stock_synced_at', (select max(ps.updated_at) from public.product_stock ps)
  )
    into v_meta
    from public.order_queue_meta m
   where m.country = v_country;

  with active as (
    select o.stage, o.stage_since, public.order_is_yuca(o) as is_yuca
      from public.order_queue o
     where o.country = v_country
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and o.stage_since >= now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
  ),
  agg as (
    select case when a.is_yuca then 'yucas' else a.stage end as stage,
           count(*)::bigint as n,
           min(a.stage_since) as oldest,
           count(*) filter (where a.stage_since < now() - interval '48 hours')::bigint as over_48h,
           count(*) filter (where a.stage_since >= now() - interval '24 hours')::bigint as last_24h
      from active a
     group by 1
    union all
    select 'stale'::text, count(*)::bigint, min(o.stage_since), count(*)::bigint, 0::bigint
      from public.order_queue o
     where o.country = v_country
       and o.stage in ('missing', 'draft', 'confirmed', 'preparing')
       and o.stage_since < now() - interval '7 days'
       and (v_brand is null or o.brand = v_brand)
    union all
    select 'shipped_today'::text, count(*)::bigint, min(o.stage_since), 0::bigint, count(*)::bigint
      from public.order_queue o
     where o.country = v_country
       and o.stage = 'shipped'
       and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
       and (v_brand is null or o.brand = v_brand)
  )
  select coalesce(jsonb_agg(to_jsonb(agg)), '[]'::jsonb) into v_summary from agg;

  with o as (
    select q.*, public.order_is_yuca(q) as is_yuca
      from public.order_queue q
     where q.country = v_country
       and (case
              when v_stage is null or v_stage = 'pending' then
                q.stage_since >= now() - interval '7 days'
                and (q.stage in ('missing', 'draft') or (q.stage in ('confirmed', 'preparing') and public.order_is_yuca(q)))
              when v_stage = 'stale' then q.stage in ('missing', 'draft', 'confirmed', 'preparing') and q.stage_since < now() - interval '7 days'
              when v_stage = 'missing' then q.stage = 'missing' and q.stage_since >= now() - interval '7 days'
              when v_stage in ('draft', 'confirmed', 'preparing') then q.stage = v_stage and q.stage_since >= now() - interval '7 days' and not public.order_is_yuca(q)
              when v_stage = 'yucas' then q.stage in ('draft', 'confirmed', 'preparing') and q.stage_since >= now() - interval '7 days' and public.order_is_yuca(q)
              when v_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              else
                q.stage_since >= now() - interval '7 days'
                and (q.stage in ('missing', 'draft') or (q.stage in ('confirmed', 'preparing') and public.order_is_yuca(q)))
            end)
       and (v_brand is null or q.brand = v_brand)
     order by q.urgent desc, q.stage_since asc, q.key
     limit v_limit
  )
  select coalesce(jsonb_agg(to_jsonb(row_out) order by row_out.urgent desc, row_out.stage_since asc, row_out.key), '[]'::jsonb)
    into v_orders
  from (
    select o.key, o.brand, o.channel, o.odoo_name, o.client_ref, o.cashea_order_id,
           public.tv_short_name(o.customer_name) as customer_name,
           o.amount, o.currency, o.ordered_at, o.stage, o.stage_since,
           o.dispatch_name, o.tracking_status, o.shipped, o.agency, o.urgent,
           o.is_yuca as stock_blocked,
           case when o.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else o.stock_avail end as stock_avail,
           cv.number::bigint as conversation_number,
           public.tv_short_name(pr.full_name) as assignee_name
      from o
      left join lateral (
        select c.id, c.number, c.assignee_user_id
          from public.conversations c
         where c.id in (
                 select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
                 union
                 select co.conversation_id from public.conversation_orders co
                  where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
                 union
                 select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                  where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
         order by c.last_message_at desc nulls last
         limit 1
      ) cv on true
      left join public.profiles pr on pr.id = cv.assignee_user_id
  ) row_out;

  return jsonb_build_object(
    'generated_at', now(),
    'country', v_country,
    'brand', v_brand,
    'stage', coalesce(v_stage, 'pending'),
    'meta', coalesce(v_meta, '{}'::jsonb),
    'summary', v_summary,
    'orders', v_orders
  );
end $$;

revoke all on function public.tv_pedidos_feed(text, text, text, integer) from public;
grant execute on function public.tv_pedidos_feed(text, text, text, integer) to anon, authenticated;

-- Reprograma kenex-cashea-sync a cada 1 minuto (1 página = 100 órdenes más recientes de Cubitt y Casio)
select cron.unschedule('kenex-cashea-sync') where exists (select 1 from cron.job where jobname = 'kenex-cashea-sync');
select cron.schedule(
  'kenex-cashea-sync',
  '* * * * *',
  $$select public.motor_call('guardian', '{"action":"cashea_sync","pages":1}'::jsonb, 55000)$$
);

commit;

notify pgrst, 'reload schema';
