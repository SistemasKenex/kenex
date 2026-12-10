-- 0545 · «Más vendidos» en Pedidos (Kenex, PEN-15659, 10-dic-2026): top 10 of the products with the most demand in the
-- last days, next to the stock-out alert, with how many days the ONLINE stock lasts at that pace, so stock is
-- replenished before it runs out. Also gives every product a readable name (the store's title + color) instead of the
-- Odoo code, in this card and in the stock-out alert.
--
-- Demand needs the lines of the orders already shipped too: until now only pending orders had their lines
-- (order_queue_lines, 0514). The backfill now also reads confirmed sales of the last 35 days, pending first, from Odoo
-- (read only, 50 orders per page, 25 s every 3 minutes so the Odoo request budget stays free for the live sync).

begin;

-- readable name of an Odoo product code: the store's product title + variant (color), when the code is in the catalog
create or replace function kenex_meta.product_label(p_code text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((
    select p.title || case when v.title is null or v.title = 'Default Title' then '' else ' · ' || v.title end
      from public.catalog_variants v join public.catalog_products p on p.id = v.product_id
     where v.sku = p_code
     order by (p.status = 'active') desc, v.updated_at desc
     limit 1), p_code);
$$;
revoke all on function kenex_meta.product_label(text) from public, anon, authenticated;

create or replace function kenex_meta.product_image(p_code text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(v.image_url, p.image_url)
    from public.catalog_variants v join public.catalog_products p on p.id = v.product_id
   where v.sku = p_code
   order by (p.status = 'active') desc, v.updated_at desc
   limit 1;
$$;
revoke all on function kenex_meta.product_image(text) from public, anon, authenticated;

-- orders still without lines: pending ones first (Pedidos needs them now), then confirmed sales of the last 35 days
create or replace function public.order_queue_lines_missing(p_country text, p_limit int default 50)
returns int[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(odoo_id), '{}') from (
    select q.odoo_id from public.order_queue q
     where q.country = p_country and q.odoo_id is not null
       and (q.stage not in ('shipped', 'delivered', 'cancelled', 'returned')
            or (q.odoo_state = 'sale' and q.stage in ('shipped', 'delivered') and q.ordered_at >= now() - interval '35 days'))
       and not exists (select 1 from public.order_queue_lines l where l.odoo_id = q.odoo_id)
     order by (q.stage in ('shipped', 'delivered')), q.ordered_at desc nulls last
     limit p_limit) x;
$$;
revoke all on function public.order_queue_lines_missing(text, int) from public, anon, authenticated;
grant execute on function public.order_queue_lines_missing(text, int) to service_role;

select cron.unschedule('kenex-order-lines-backfill') where exists (select 1 from cron.job where jobname = 'kenex-order-lines-backfill');
select cron.schedule('kenex-order-lines-backfill', '*/3 * * * *', $c$
  select public.motor_call('guardian', '{"action":"order_lines_backfill","budget_ms":25000}'::jsonb, 90000)
$c$);

-- top 10 by units sold (confirmed sales, not cancelled nor returned) in the last p_days, with the ONLINE stock and how
-- many days it lasts at that pace. `coverage` says how many of the window's orders already have their lines.
create or replace function public.orders_top_products(p_country text default 'VE', p_days int default 7, p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_days int := least(greatest(coalesce(p_days, 7), 1), 30);
  v_since timestamptz := now() - make_interval(days => v_days);
  v jsonb;
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))
          or (select app.can(p_country, 'almacen', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  with o as (
    select q.odoo_id, exists (select 1 from public.order_queue_lines l where l.odoo_id = q.odoo_id) has_lines
      from public.order_queue q
     where q.country = p_country and q.odoo_state = 'sale' and q.stage not in ('cancelled', 'returned')
       and q.ordered_at >= v_since and q.odoo_id is not null
       and (p_brand is null or q.brand = p_brand)
  ),
  g as (
    select e->>'p' p, sum(coalesce((e->>'q')::numeric, 0)) qty, count(distinct o.odoo_id) n
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
     group by 1
  ),
  top as (
    select g.p, g.qty, g.n, s.on_hand, s.total, round(g.qty / v_days, 1) per_day,
           case when s.on_hand is null or g.qty = 0 then null else floor(greatest(s.on_hand, 0) / (g.qty / v_days)) end days_left
      from g left join public.product_stock s on s.name = g.p
     where coalesce(s.ptype, 'product') <> 'service' and g.qty > 0
     order by g.qty desc, g.n desc, g.p
     limit 10
  )
  select jsonb_build_object(
    'days', v_days,
    'stock_at', (select max(updated_at) from public.product_stock),
    'orders', (select count(*) from o),
    'orders_with_lines', (select count(*) from o where has_lines),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'p', p, 'name', kenex_meta.product_label(p), 'image', kenex_meta.product_image(p), 'q', qty, 'n', n,
        'per_day', per_day, 'on_hand', on_hand, 'total', total, 'days_left', days_left) order by qty desc, n desc, p) from top), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_top_products(text, int, text) from public, anon;
grant execute on function public.orders_top_products(text, int, text) to authenticated, service_role;

-- stock-out alert (0520) with the readable name
create or replace function public.orders_stock_alerts(p_country text default 'VE', p_brand text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  with o as (select distinct oq.odoo_id from public.orders_queue(p_country, null, p_brand, null, null, 20000) oq where oq.odoo_id is not null),
  g as (
    select e->>'p' p, sum(coalesce((e->>'q')::numeric, 0)) qty, count(distinct o.odoo_id) n
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
     group by 1
  ),
  x as (
    select g.p, g.qty, g.n, s.on_hand, s.total, s.on_hand - g.qty as left_qty,
           case when s.on_hand is null then null when s.on_hand < g.qty then 'deficit'
                when s.on_hand - g.qty <= greatest(2, ceil(g.qty * 0.2)) then 'near' end as level
      from g left join public.product_stock s on s.name = g.p
     where coalesce(s.ptype, 'product') <> 'service'
  )
  select jsonb_build_object(
    'stock_at', (select max(updated_at) from public.product_stock),
    'deficit', (select count(*) from x where level = 'deficit'),
    'near', (select count(*) from x where level = 'near'),
    'restock', 0,
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'name', kenex_meta.product_label(p), 'q', qty, 'n', n, 'on_hand', on_hand,
                                                           'total', total, 'left', left_qty, 'level', level)
                                         order by (level = 'deficit') desc, left_qty) from x where level is not null), '[]'::jsonb)
  ) into v;
  return v;
end $$;

commit;
