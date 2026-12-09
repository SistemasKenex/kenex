-- 0519 · Inventario de Odoo junto a los productos de Pedidos y alerta de quiebre (Gabriel, 9-dic-2026: «una columna del
-- inventario real en Odoo… si estamos en quiebre, si falta o cuánto superávit» y «una alerta cuando caíste en déficit o
-- estás cerca con alguno de los productos que ya está entrando en pedido»).
-- product_stock: existencias por producto en el almacén (0114) ONLINE y en toda la empresa, leídas de Odoo (solo lectura)
-- cada 10 minutos por el guardián (acción product_stock) para los productos de los pedidos pendientes.
-- Quiebre = lo pedido en pendientes (últimos 7 días) supera todo lo que hay en la empresa. Cerca = queda ≤ max(2, 20 % de lo
-- pedido). Reponer = alcanza en la empresa pero no en ONLINE. Los servicios (IMPRESION, PAGO_TALLER…) no cuentan.
create table if not exists public.product_stock (
  name        text primary key,          -- product name as it appears in the order lines (CT-COF4V…)
  product_id  int,
  on_hand     numeric,                   -- a mano en ONLINE
  free        numeric,                   -- libre (no reservado) en ONLINE
  forecast    numeric,                   -- pronosticado en ONLINE
  total       numeric,                   -- a mano en toda la empresa
  ptype       text,                      -- product | consu | service (los servicios no cuentan)
  updated_at  timestamptz not null default now()
);
alter table public.product_stock add column if not exists ptype text;
alter table public.product_stock enable row level security;
grant select on public.product_stock to authenticated;
drop policy if exists product_stock_select on public.product_stock;
create policy product_stock_select on public.product_stock for select to authenticated using (cardinality(app.countries_can('pedidos', 'view')) > 0);
comment on table public.product_stock is 'Existencias de Odoo por producto: on_hand/free/forecast en el almacén ONLINE y total en la empresa (cada 10 min). 0519.';

create or replace function public.product_stock_set(p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with up as (
    insert into public.product_stock (name, product_id, on_hand, free, forecast, total, ptype, updated_at)
    select r->>'name', (r->>'product_id')::int, (r->>'on_hand')::numeric, (r->>'free')::numeric, (r->>'forecast')::numeric, (r->>'total')::numeric, r->>'ptype', now()
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (name) do update set product_id = excluded.product_id, on_hand = excluded.on_hand, free = excluded.free,
      forecast = excluded.forecast, total = excluded.total, ptype = excluded.ptype, updated_at = now()
    returning 1
  ) select count(*)::int from up;
$$;
revoke all on function public.product_stock_set(jsonb) from public, anon, authenticated;
grant execute on function public.product_stock_set(jsonb) to service_role;

-- product names of the pending orders (what the stock sync reads)
create or replace function public.product_stock_wanted(p_country text default 'VE')
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct e->>'p'), '{}') from public.order_queue q
    join public.order_queue_lines l on l.odoo_id = q.odoo_id, jsonb_array_elements(l.lines) e
   where q.country = p_country and q.stage in ('draft', 'confirmed', 'preparing') and q.stage_since >= now() - interval '30 days'
     and coalesce(e->>'p', '') <> '' and e->>'p' !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)';
$$;
revoke all on function public.product_stock_wanted(text) from public, anon, authenticated;
grant execute on function public.product_stock_wanted(text) to service_role;

create or replace function public.orders_products(p_country text default 'VE', p_stage text default null, p_brand text default null,
                                                  p_channel text default null, p_q text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  with o as (select distinct oq.odoo_id from public.orders_queue(p_country, p_stage, p_brand, p_channel, p_q, 20000) oq where oq.odoo_id is not null),
  l as (
    select o.odoo_id, e->>'p' p, coalesce((e->>'q')::numeric, 0) qty
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
  ),
  g as (select l.p, sum(l.qty) qty, count(distinct l.odoo_id) n from l left join public.product_stock ps on ps.name = l.p
         where coalesce(ps.ptype, 'product') <> 'service' group by l.p)
  select jsonb_build_object(
    'orders', (select count(*) from o),
    'with_lines', (select count(*) from o where exists (select 1 from public.order_queue_lines ql where ql.odoo_id = o.odoo_id)),
    'stock_at', (select max(updated_at) from public.product_stock),
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', g.p, 'q', g.qty, 'n', g.n, 'on_hand', s.on_hand, 'free', s.free,
                                                          'forecast', s.forecast, 'total', s.total) order by g.qty desc, g.p)
                         from g left join public.product_stock s on s.name = g.p), '[]'::jsonb)
  ) into v;
  return v;
end $$;

-- the alert: every pending order of the last 7 days (what the Pendientes card counts), per product, against ONLINE stock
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
    -- quiebre / cerca: contra TODO el inventario de la empresa; reponer: alcanza en la empresa pero no en ONLINE
    select g.p, g.qty, g.n, s.on_hand, s.total, s.total - g.qty as left_qty,
           case when s.total is null then null when s.total < g.qty then 'deficit'
                when s.total - g.qty <= greatest(2, ceil(g.qty * 0.2)) then 'near'
                when coalesce(s.on_hand, 0) < g.qty then 'restock' end as level
      from g left join public.product_stock s on s.name = g.p
     where coalesce(s.ptype, 'product') <> 'service'
  )
  select jsonb_build_object(
    'stock_at', (select max(updated_at) from public.product_stock),
    'deficit', (select count(*) from x where level = 'deficit'),
    'near', (select count(*) from x where level = 'near'),
    'restock', (select count(*) from x where level = 'restock'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'q', qty, 'n', n, 'on_hand', on_hand, 'total', total, 'left', left_qty, 'level', level)
                                         order by case level when 'deficit' then 0 when 'near' then 1 else 2 end, left_qty) from x where level is not null), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_stock_alerts(text, text) from public, anon;
grant execute on function public.orders_stock_alerts(text, text) to authenticated;

select cron.unschedule('kenex-product-stock') where exists (select 1 from cron.job where jobname = 'kenex-product-stock');
select cron.schedule('kenex-product-stock', '3-59/10 * * * *', $c$
  select public.motor_call('guardian', '{"action":"product_stock"}'::jsonb, 90000)
$c$);
notify pgrst, 'reload schema';
