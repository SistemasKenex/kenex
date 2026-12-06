-- 0434 · Catalog mirror every 30 minutes instead of once a day (Gabriel, 6-dic-2026).
-- Low-stock items (1 unit) changed during the day and Nova answered from a mirror up to 24 h old:
-- the "Báscula Corporal Inteligente" was in stock in Shopify but sold out in the mirror.
select cron.unschedule(jobid) from cron.job where jobname = 'kenex-catalog-sync';
select cron.schedule('kenex-catalog-sync', '*/30 * * * *', $$select public.motor_call('catalog-sync', '{"all": true}'::jsonb, 300000)$$);
