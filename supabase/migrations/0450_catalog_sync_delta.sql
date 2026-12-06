-- 0450 · Shopify as the source of truth for product information (Gabriel, 6-dic-2026)
-- Incremental pass every 5 minutes: only products Shopify updated in the last 10 minutes (catalog-sync with
-- since_minutes, no removal pass). The full pass every 30 minutes (kenex-catalog-sync) stays: it also catches stock
-- changes that do not touch the product and drops products that left the store. The agent caches the catalog 5 minutes
-- per isolate, so an edit in Shopify reaches Nova in about 5 to 10 minutes.
select cron.unschedule(jobid) from cron.job where jobname = 'kenex-catalog-sync-delta';
select cron.schedule('kenex-catalog-sync-delta', '2-59/5 * * * *',
  $$select public.motor_call('catalog-sync', '{"all": true, "since_minutes": 10}'::jsonb, 120000)$$);
