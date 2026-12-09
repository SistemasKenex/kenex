-- 0514 · Pedidos: resumen de productos del filtro (Gabriel, 9-dic-2026: «de este producto hay tantas cantidades pendientes…
-- para que sepan la totalidad de cantidades en cada filtro»). Las líneas de cada pedido de Odoo se guardan aparte
-- (order_queue_lines, las llena la sincronización de pedidos) y orders_products suma por producto lo que devuelve
-- orders_queue con los mismos filtros (etapa, marca, canal, búsqueda), así cuadra con la tabla.
create table if not exists public.order_queue_lines (
  odoo_id    int primary key,
  country    text not null default 'VE',
  lines      jsonb not null default '[]'::jsonb,   -- [{p: producto, q: cantidad}]
  updated_at timestamptz not null default now()
);
alter table public.order_queue_lines enable row level security;

create or replace function public.order_queue_set_lines(p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with up as (
    insert into public.order_queue_lines (odoo_id, country, lines, updated_at)
    select (r->>'odoo_id')::int, coalesce(r->>'country', 'VE'), coalesce(r->'lines', '[]'::jsonb), now() from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (odoo_id) do update set lines = excluded.lines, updated_at = now()
    returning 1
  ) select count(*)::int from up;
$$;
revoke all on function public.order_queue_set_lines(jsonb) from public, anon, authenticated;
grant execute on function public.order_queue_set_lines(jsonb) to service_role;

-- orders of the pending stages still without lines (the backfill reads them from Odoo)
create or replace function public.order_queue_lines_missing(p_country text, p_limit int default 50)
returns int[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(odoo_id), '{}') from (
    select q.odoo_id from public.order_queue q
     where q.country = p_country and q.odoo_id is not null and q.stage not in ('shipped', 'delivered', 'cancelled', 'returned')
       and not exists (select 1 from public.order_queue_lines l where l.odoo_id = q.odoo_id)
     order by q.ordered_at desc nulls last limit p_limit) x;
$$;
revoke all on function public.order_queue_lines_missing(text, int) from public, anon, authenticated;
grant execute on function public.order_queue_lines_missing(text, int) to service_role;

create or replace function public.orders_products(p_country text default 'VE', p_stage text default null, p_brand text default null,
                                                  p_channel text default null, p_q text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  -- orders_queue checks who may see the orders (same filters as the table)
  with o as (select distinct oq.odoo_id from public.orders_queue(p_country, p_stage, p_brand, p_channel, p_q, 20000) oq where oq.odoo_id is not null),
  l as (
    select o.odoo_id, e->>'p' p, coalesce((e->>'q')::numeric, 0) qty
      from o join public.order_queue_lines ql on ql.odoo_id = o.odoo_id
      cross join jsonb_array_elements(ql.lines) e
     where coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
  )
  select jsonb_build_object(
    'orders', (select count(*) from o),
    'with_lines', (select count(*) from o where exists (select 1 from public.order_queue_lines ql where ql.odoo_id = o.odoo_id)),
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'q', qty, 'n', n) order by qty desc, p)
                         from (select p, sum(qty) qty, count(distinct odoo_id) n from l group by p) g), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.orders_products(text, text, text, text, text) from public, anon;
grant execute on function public.orders_products(text, text, text, text, text) to authenticated;
notify pgrst, 'reload schema';
