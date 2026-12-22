-- 0601 · The catalog computes the person's brands once per query (PEN-15859, 22-dic-2026).
-- app.brand_ok(country, brand) ran for each of the 3,300 products, and again for each variant when search looks for a SKU:
-- 2 to 5 s of the 8 s the API allows. Same rule as 0596 (app.brand_scope), nobody sees more or fewer products.

begin;
set local lock_timeout = '3s';

alter policy catalog_products_select on public.catalog_products using (
  country = any ((select app.my_countries())::text[])
  and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[]));

commit;
