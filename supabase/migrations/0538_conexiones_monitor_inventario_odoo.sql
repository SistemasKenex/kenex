-- 0538 · Configuración → Conexiones: monitor de estado del Inventario Odoo (solo lectura, cada minuto).
-- Muestra última sincronización, productos monitoreados, cuántos tienen stock disponible en bodega (0114) ONLINE,
-- cuántos están en cero en ONLINE y cuántos pedidos pendientes están bloqueados sin inventario («Yucas»).
-- No escribe en Shopify (solo lectura). Gabriel, 10-dic-2026.

begin;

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
        'stats', (
          select jsonb_build_object(
            'in_24h', count(*) filter (where m.direction = 'in'),
            'out_24h', count(*) filter (where m.direction = 'out' and not m.is_private),
            'ai_24h', count(*) filter (where m.author_type = 'ai' and not m.is_private),
            'failed_24h', count(*) filter (where m.direction = 'out' and m.delivery_status = 'failed'),
            'last_in', max(m.created_at) filter (where m.direction = 'in'),
            'last_out', max(m.created_at) filter (where m.direction = 'out' and not m.is_private))
            from public.messages m join public.conversations c on c.id = m.conversation_id
            join public.inboxes i on i.id = c.inbox_id
           where i.channel_account_id = ca.id and m.created_at > now() - interval '24 hours'),
        'open', (select count(*) from public.conversations c join public.inboxes i on i.id = c.inbox_id
                  where i.channel_account_id = ca.id and c.status <> 'resolved'),
        'outbox', (select jsonb_build_object(
                     'pending', count(*) filter (where o.status = 'pending'),
                     'failed_24h', count(*) filter (where o.status = 'failed'),
                     'last_error', (array_agg(o.last_error order by o.created_at desc) filter (where o.last_error is not null))[1])
                     from kenex_motor.outbox o join public.conversations c on c.id = o.conversation_id
                     join public.inboxes i on i.id = c.inbox_id
                    where i.channel_account_id = ca.id and o.created_at > now() - interval '24 hours')
      ) order by ca.kind desc, ca.brand), '[]'::jsonb)
      from public.channel_accounts ca where ca.country = p_country),
    'webhook', (select jsonb_build_object(
        'last_at', max(w.created_at),
        'n_24h', count(*) filter (where w.created_at > now() - interval '24 hours'),
        -- the «no inbox» errors before 9-dic 03:05 UTC are the hidden period (0472), not failures
        'errors_24h', count(*) filter (where w.created_at > now() - interval '24 hours' and w.error is not null
                                         and not (w.error like 'no inbox for channel account%' and w.created_at < '2026-12-09 03:05:00+00')),
        'last_error', (array_agg(w.error order by w.created_at desc) filter (where w.error is not null and w.created_at > now() - interval '24 hours'
                                         and not (w.error like 'no inbox for channel account%' and w.created_at < '2026-12-09 03:05:00+00')))[1],
        'pending', count(*) filter (where w.processed_at is null))
        from kenex_motor.webhook_events w where w.source = 'meta' and w.created_at > now() - interval '7 days'),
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
            'yucas_orders', (select count(*) from public.order_queue o where o.country = p_country and public.order_is_yuca(o)),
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

commit;
