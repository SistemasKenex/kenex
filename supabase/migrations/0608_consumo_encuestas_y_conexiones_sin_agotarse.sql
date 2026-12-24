-- 0608 · Consumo IA, Encuestas and Conexiones load well under the 8 s of the API (PEN-15889, 24-dic-2026).
-- 1) ai_runs, csat_surveys and csat_insights: the select policies worked out the person's permissions again for every row. Same rules,
--    computed once per query, as 0596 did for the lists of almacén. Nobody sees more or less than before.
-- 2) integrations_overview: called order_is_yuca on every order of the country, read messages and outbox once per channel and
--    7 days of webhook notices for figures of 24 h. Same figures, each source read once.
-- BEFORE this file, alone and outside a transaction (it cannot run inside one, and a plain index would stop the webhook):
--   create index concurrently if not exists webhook_events_source_created_idx on kenex_motor.webhook_events (source, created_at desc);
-- The same index is at the end of this file for a database built from zero; in production it must already exist by then.

begin;
set local lock_timeout = '5s';

alter policy csat_surveys_read on public.csat_surveys using (
  (select app.is_platform_admin())
  or (country = any ((select app.countries_can('encuestas', 'view'))::text[])
    and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[])));

alter policy csat_insights_read on public.csat_insights using (
  (select app.is_platform_admin())
  or (country = any ((select app.countries_can('encuestas', 'view'))::text[])
    and (brand is null or brand = 'all' or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[])));

alter policy ai_runs_select on public.ai_runs using (
  (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[])
  and (country = any ((select app.countries_see_all())::text[])
    -- app.can_see_conversation(conversation_id), with the person's scope read once
    or (conversation_id is not null and app.can_see_conversation_with(
      (select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), conversation_id))));

CREATE OR REPLACE FUNCTION public.integrations_overview(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_day_start timestamptz := (date_trunc('day', now() at time zone 'America/Caracas')) at time zone 'America/Caracas';
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'configuracion', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'channels', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', ca.id, 'kind', ca.kind, 'name', ca.name, 'brand', ca.brand, 'status', ca.status,
        'external_id', ca.external_id, 'waba_id', ca.waba_id, 'phone', ca.config->>'display_phone_number',
        'token', ca.token_secret_name is not null,
        'inbox', (select jsonb_build_object('id', i.id, 'name', i.name, 'active', i.active, 'ai_mode', i.ai_mode)
                    from public.inboxes i where i.channel_account_id = ca.id order by i.active desc limit 1),
        'stats', jsonb_build_object(
            'in_24h', coalesce(ms.in_24h, 0), 'out_24h', coalesce(ms.out_24h, 0), 'ai_24h', coalesce(ms.ai_24h, 0),
            'failed_24h', coalesce(ms.failed_24h, 0), 'last_in', ms.last_in, 'last_out', ms.last_out),
        'open', coalesce(op.n, 0),
        'outbox', jsonb_build_object('pending', coalesce(ob.pending, 0), 'failed_24h', coalesce(ob.failed_24h, 0), 'last_error', ob.last_error)
      ) order by ca.kind desc, ca.brand), '[]'::jsonb)
      -- 0608: messages, open conversations and outbox are read once for all the channels, not once per channel
      from public.channel_accounts ca
      left join (
        select i.channel_account_id,
               count(*) filter (where m.direction = 'in') as in_24h,
               count(*) filter (where m.direction = 'out' and not m.is_private) as out_24h,
               count(*) filter (where m.author_type = 'ai' and not m.is_private) as ai_24h,
               count(*) filter (where m.direction = 'out' and m.delivery_status = 'failed') as failed_24h,
               max(m.created_at) filter (where m.direction = 'in') as last_in,
               max(m.created_at) filter (where m.direction = 'out' and not m.is_private) as last_out
          from public.messages m join public.conversations c on c.id = m.conversation_id
          join public.inboxes i on i.id = c.inbox_id
         where m.created_at > now() - interval '24 hours'
         group by i.channel_account_id) ms on ms.channel_account_id = ca.id
      left join (
        select i.channel_account_id, count(*) as n
          from public.conversations c join public.inboxes i on i.id = c.inbox_id
         where c.status <> 'resolved'
         group by i.channel_account_id) op on op.channel_account_id = ca.id
      left join (
        select i.channel_account_id,
               count(*) filter (where o.status = 'pending') as pending,
               count(*) filter (where o.status = 'failed') as failed_24h,
               (array_agg(o.last_error order by o.created_at desc) filter (where o.last_error is not null))[1] as last_error
          from kenex_motor.outbox o join public.conversations c on c.id = o.conversation_id
          join public.inboxes i on i.id = c.inbox_id
         where o.created_at > now() - interval '24 hours'
         group by i.channel_account_id) ob on ob.channel_account_id = ca.id
     where ca.country = p_country),
    -- 0608: only the last 24 h are read row by row; the last notice and the pending ones come from their indexes
    'webhook', (select jsonb_build_object(
        'last_at', (select max(l.created_at) from kenex_motor.webhook_events l
                     where l.source = 'meta' and l.created_at > now() - interval '7 days'),
        'n_24h', count(*),
        'errors_24h', count(*) filter (where w.error is not null),
        'last_error', (array_agg(w.error order by w.created_at desc) filter (where w.error is not null))[1],
        'pending', (select count(*) from kenex_motor.webhook_events p
                     where p.source = 'meta' and p.processed_at is null and p.created_at > now() - interval '7 days'))
        from kenex_motor.webhook_events w where w.source = 'meta' and w.created_at > now() - interval '24 hours'),
    'commerce', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', cc.id, 'kind', cc.kind, 'name', cc.name, 'brand', cc.brand, 'status', cc.status, 'base_url', cc.base_url,
        'store_url', cc.config->>'store_url', 'version', cc.config->>'version', 'read_only', cc.read_only, 'last_sync_at', cc.last_sync_at,
        'products', (select count(*) from public.catalog_products p where p.connection_id = cc.id and p.status = 'ACTIVE'),
        'variants_available', (select count(*) from public.catalog_variants v join public.catalog_products p on p.id = v.product_id
                                where p.connection_id = cc.id and p.status = 'ACTIVE' and v.available)
      ) order by cc.kind, cc.brand), '[]'::jsonb)
      from public.commerce_connections cc where cc.country = p_country),
    'cashea', (
      select coalesce(jsonb_agg(jsonb_build_object('brand', t.brand, 'last_sync', t.last_sync, 'orders_24h', t.n24, 'orders_15d', t.n15) order by t.brand), '[]'::jsonb)
      from (select co.brand, max(co.synced_at) last_sync, count(*) filter (where co.created_at > now() - interval '24 hours') n24, count(*) n15
              from public.cashea_orders co where co.country = p_country and co.created_at > now() - interval '15 days' group by co.brand) t),
    'orders_queue', (select jsonb_build_object('synced_at', q.synced_at, 'last_error', q.last_error,
                       'rows', (select count(*) from public.order_queue o where o.country = p_country))
                       from public.order_queue_meta q where q.country = p_country),
    'product_stock', (
      select case
        when exists (select 1 from public.commerce_connections cc where cc.country = p_country and cc.kind = 'odoo' and cc.status = 'active') then
          jsonb_build_object(
            'updated_at', max(ps.updated_at),
            'products', count(*),
            'online_available', count(*) filter (where coalesce(ps.free, 0) > 0),
            'online_zero', count(*) filter (where coalesce(ps.free, 0) <= 0),
            'yucas_orders', (select count(*) from public.order_queue o where o.country = p_country
                               -- 0608: the only stages order_is_yuca accepts, checked first: the call copies the whole order
                               and o.stage in ('draft', 'preparing', 'confirmed') and public.order_is_yuca(o)),
            'stock_checked_at', (select max(o.stock_checked_at) from public.order_queue o where o.country = p_country)
          )
        else null
      end
      from public.product_stock ps),
    'fx', (select jsonb_build_object('rate', f.rate, 'source', f.source, 'valid_on', f.valid_on, 'fetched_at', coalesce(f.fetched_at, f.created_at))
             from public.fx_rates f where f.country = p_country order by f.valid_on desc, f.created_at desc limit 1),
    'ai', (select jsonb_build_object(
        'runs_today', count(*), 'cost_today', coalesce(round(sum(r.cost_usd)::numeric, 2), 0),
        'errors_today', count(*) filter (where r.error is not null), 'last_at', max(r.created_at),
        'models', (select jsonb_agg(distinct r2.model) from public.ai_runs r2 where r2.country = p_country and r2.created_at >= v_day_start),
        'budget', (select s.value from public.settings s where s.key = 'ai_daily_budget_usd'),
        'enabled', (select s.value from public.settings s where s.key = 'ai_global_enabled'))
        from public.ai_runs r where r.country = p_country and r.created_at >= v_day_start)
  );
end $function$;

create index if not exists webhook_events_source_created_idx on kenex_motor.webhook_events (source, created_at desc);

commit;
