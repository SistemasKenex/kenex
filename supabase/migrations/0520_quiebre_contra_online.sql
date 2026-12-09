-- 0520 · El quiebre se mide solo contra el almacén ONLINE (Gabriel, 9-dic-2026: «Solo con el online»).
-- Quiebre = lo pedido en pendientes supera lo que hay a mano en ONLINE; cerca = quedaría ≤ max(2, 20 % de lo pedido).
-- El total de la empresa queda como dato (de dónde se puede reponer), no como criterio.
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
    'items', coalesce((select jsonb_agg(jsonb_build_object('p', p, 'q', qty, 'n', n, 'on_hand', on_hand, 'total', total, 'left', left_qty, 'level', level)
                                         order by (level = 'deficit') desc, left_qty) from x where level is not null), '[]'::jsonb)
  ) into v;
  return v;
end $$;
