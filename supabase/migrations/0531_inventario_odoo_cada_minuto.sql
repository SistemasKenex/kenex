-- 0531: Odoo stock of the products in pending orders every minute, like the orders themselves (kenex-orders-sync), so
-- Pedidos shows incoming orders and their stock with at most a minute of delay (Kenex, 9-dic-2026). Read only: ~20 Odoo
-- reads per run (502 products in pages of 50), inside the 1-2 req/s budget; guardian's per-job lock (0526) keeps runs
-- from overlapping. Pushing stock from Odoo into Shopify is a different thing (writes to Shopify): not done here.
begin;
select cron.unschedule('kenex-product-stock') where exists (select 1 from cron.job where jobname = 'kenex-product-stock');
select cron.schedule('kenex-product-stock', '* * * * *', $c$
  select public.motor_call('guardian', '{"action":"product_stock"}'::jsonb, 90000)
$c$);
commit;
