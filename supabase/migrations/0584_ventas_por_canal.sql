-- 0584 · «Ventas por canal» en Pedidos (Kenex, PEN-15791, 16-dic-2026): how many orders came in and for how much,
-- per channel (Cashea, Shopify and the rest) and brand (Cubitt, Casio), today or in the last 7 or 30 days. Ventas had no
-- view of the sales of each channel: the queue only shows what is still pending.
--
-- Channel = the order's origin in Odoo (utm.source: CASHEA CUBITT, CASHEA CASIO, SHOPIFY CUBITT, SHOPIFY CASIO…), the
-- same names Ventas uses. A web-store order paid with Cashea has origin SHOPIFY in Odoo, so it counts as Shopify; a
-- Cashea order not loaded in Odoo yet goes by its Cashea store (Ecommerce Cubitt / Casio Web are the web stores).
-- A sale = every order that came in except cancelled, returned and quotations still being built (order_is_unready_quote,
-- 0582). Amounts in US$: orders in bolívares are converted at the BCV rate of the day they were placed (fx_rates, 0400).

begin;

create or replace function public.orders_sales_by_channel(p_country text default 'VE', p_days int default 7, p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text := coalesce((select c.timezone from public.countries c where c.code = p_country), 'America/Caracas');
  v_today timestamptz := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  -- 0 = today since midnight; otherwise the last p_days days (at most 30, the history the queue keeps)
  v_days int := least(greatest(coalesce(p_days, 7), 0), 30);
  v_since timestamptz := case when v_days = 0 then v_today else now() - make_interval(days => v_days) end;
  v jsonb;
begin
  -- same readers as «Más vendidos» (0545), the card next to it
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))
          or (select app.can(p_country, 'almacen', 'view'))) then
    raise exception 'sin permiso' using errcode = 'insufficient_privilege';
  end if;
  with fx as (
    -- rate of each day of the window: that day's (or the last one before); days before the first saved rate take the first one
    select d::date as day,
           (select r.rate from public.fx_rates r
             where r.country = p_country
             order by (r.valid_on <= d::date) desc, abs(r.valid_on - d::date), (r.source = 'bcv') desc
             limit 1) as rate
      from generate_series((v_since at time zone v_tz)::date, (now() at time zone v_tz)::date, interval '1 day') d
  ),
  o as (
    select q.brand,
           case
             when q.source ~* '(shopify|ecommerce|\mweb\M)' then 'shopify'
             when q.source ~* '(cashea|marketplace)' or q.channel like 'cashea%' then 'cashea'
             when q.channel = 'shopify' then 'shopify'
             else q.channel
           end as family,
           case when upper(coalesce(q.currency, '')) in ('USD', 'US$', '$') then q.amount
                when fx.rate > 0 then q.amount / fx.rate end as usd
      from public.order_queue q
      left join fx on fx.day = (q.ordered_at at time zone v_tz)::date
     where q.country = p_country and q.ordered_at >= v_since
       and q.stage not in ('cancelled', 'returned')
       -- = not public.order_is_unready_quote(q), written out: passing the whole row tripled the time (the test pins both)
       and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
       and (p_brand is null or q.brand = p_brand)
  )
  select jsonb_build_object(
    'days', v_days,
    'since', v_since,
    'rate_missing', (select count(*) from o where usd is null),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('family', family, 'brand', brand, 'n', n, 'usd', usd) order by family, brand nulls last)
                        from (select family, brand, count(*) n, round(coalesce(sum(usd), 0), 2) usd from o group by 1, 2) g), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_sales_by_channel(text, int, text) from public, anon;
grant execute on function public.orders_sales_by_channel(text, int, text) to authenticated, service_role;

commit;
