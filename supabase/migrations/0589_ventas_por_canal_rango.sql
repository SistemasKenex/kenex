-- 0589 · «Ventas por canal» con cualquier rango de fechas (Jesmir, PEN-15808, 18-dic-2026): «solo deja ver hoy, 7 días
-- y 30 días. Quiero que tenga un calendario que deje personalizar las fechas […] hoy no puedo ver cuanto fue ayer».
-- The card now asks for whole days, from `p_from` to `p_to` inclusive, cut at midnight in the country's timezone
-- (America/Caracas), instead of a fixed number of days back from now. The shortcuts (Hoy, Ayer, 7 días, 30 días, Este
-- mes, Mes pasado) are worked out on the screen and sent as dates. The old (country, days, brand) function is dropped:
-- one way in only.
-- Limits: `p_from` no earlier than 89 days before today, because the queue keeps resolved orders 90 days
-- (kenex_meta.order_queue_retention, 0473) and an older day would be counted short; `p_to` not after today; `p_from` not
-- after `p_to`. Everything else (channel, sale, US$ at the BCV rate of the day, readers) is the same as 0584 + 0586.

begin;

drop function if exists public.orders_sales_by_channel(text, int, text);

create or replace function public.orders_sales_by_channel(p_country text, p_from date, p_to date, p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text := coalesce((select c.timezone from public.countries c where c.code = p_country), 'America/Caracas');
  v_today date := (now() at time zone v_tz)::date;
  -- [since, until): from midnight of p_from to midnight after p_to, in the country's timezone
  v_since timestamptz := p_from::timestamp at time zone v_tz;
  v_until timestamptz := (p_to + 1)::timestamp at time zone v_tz;
  v jsonb;
begin
  -- same readers as «Más vendidos» (0545), the card next to it
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))
          or (select app.can(p_country, 'almacen', 'view'))) then
    raise exception 'sin permiso' using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'La fecha «desde» tiene que ser igual o anterior a «hasta»' using errcode = 'invalid_parameter_value';
  end if;
  if p_to > v_today then
    raise exception 'La fecha «hasta» no puede ser posterior a hoy' using errcode = 'invalid_parameter_value';
  end if;
  if p_from < v_today - 89 then
    raise exception 'Solo se guardan los pedidos de los últimos 90 días' using errcode = 'invalid_parameter_value';
  end if;
  with fx as (
    -- rate of each day of the range: that day's (or the last one before); days before the first saved rate take the first one
    select d::date as day,
           (select r.rate from public.fx_rates r
             where r.country = p_country
             order by (r.valid_on <= d::date) desc, abs(r.valid_on - d::date), (r.source = 'bcv') desc
             limit 1) as rate
      from generate_series(p_from, p_to, interval '1 day') d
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
     where q.country = p_country and q.ordered_at >= v_since and q.ordered_at < v_until
       and q.stage not in ('cancelled', 'returned')
       -- = not public.order_is_unready_quote(q), written out: passing the whole row tripled the time (the test pins both)
       and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
       and (p_brand is null or q.brand = p_brand)
       and not exists (select 1 from app.service_only_orders() so where so.odoo_id = q.odoo_id)
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'since', v_since,
    'until', v_until,
    'rate_missing', (select count(*) from o where usd is null),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('family', family, 'brand', brand, 'n', n, 'usd', usd) order by family, brand nulls last)
                        from (select family, brand, count(*) n, round(coalesce(sum(usd), 0), 2) usd from o group by 1, 2) g), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_sales_by_channel(text, date, date, text) from public, anon;
grant execute on function public.orders_sales_by_channel(text, date, date, text) to authenticated, service_role;

commit;
