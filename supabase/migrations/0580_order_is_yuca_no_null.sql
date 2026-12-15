-- 0580 · Garantizar que order_is_yuca nunca devuelva NULL (paridad exacta 100% entre /pedidos, /tv/pedidos y /tv/almacen).
-- Cuando stock_blocked y odoo_delivery eran NULL, la expresión booleana devolvía NULL:
-- orders_queue_summary lo contaba en Sin despacho (ELSE), mientras NOT order_is_yuca(q) lo omitía (diferencia de 1 pedido).
begin;

create or replace function public.order_is_yuca(q public.order_queue)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    q.stage in ('preparing', 'confirmed')
    and (
      coalesce(q.stock_blocked, false)
      or (
        q.stock_blocked is null
        and q.odoo_delivery in ('pending', 'partial')
        and q.odoo_id is not null
        and exists (
          select 1
            from public.order_queue_lines ql,
                 jsonb_array_elements(ql.lines) e
            join public.product_stock ps on ps.name = e->>'p'
           where ql.odoo_id = q.odoo_id
             and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
             and coalesce(ps.ptype, 'product') <> 'service'
             and ps.on_hand is not null
             and ps.on_hand < coalesce((e->>'q')::numeric, 0)
        )
      )
    )
  ) or (
    q.stage = 'draft'
    and not public.order_is_unready_quote(q)
    and q.odoo_id is not null
    and exists (
      select 1
        from public.order_queue_lines ql,
             jsonb_array_elements(ql.lines) e
        join public.product_stock ps on ps.name = e->>'p'
       where ql.odoo_id = q.odoo_id
         and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
         and coalesce(ps.ptype, 'product') <> 'service'
         and coalesce(ps.free, ps.on_hand) is not null
         and coalesce(ps.free, ps.on_hand) < coalesce((e->>'q')::numeric, 0)
    )
  ), false);
$$;

commit;

notify pgrst, 'reload schema';
