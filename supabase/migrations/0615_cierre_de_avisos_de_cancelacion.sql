-- 0615: los avisos automáticos de cancelación («cancelado en Odoo — parar despacho») se cierran solos a las 24 h.
-- Pedido de Gabriel (28-dic): nadie los cerraba (1.148 abiertos desde el 15-dic) y tapaban los cambios por atender en la TV.
-- Sigue abierto el que todavía avisa de algo: Cashea o Shopify cancelaron, Odoo mantiene el pedido y no ha salido.
-- Los avisos escritos por una persona (source = 'manual') no se tocan.
begin;

create or replace function kenex_meta.close_stale_cancellations()
returns integer
language sql
security definer
set search_path to ''
as $$
  with target as (
    -- status_at: uno verificado o reabierto por una persona tiene 24 h más desde ese momento
    select wr.id, wr.status, coalesce(wr.status_at, wr.created_at) + interval '24 hours' as due_at
      from public.warehouse_requests wr
     where wr.kind = 'cancelacion' and wr.source = 'odoo' and wr.direction = 'to_almacen'
       and wr.status in ('pending', 'verified')
       and coalesce(wr.status_at, wr.created_at) <= now() - interval '24 hours'
       and not exists (
         select 1 from public.order_queue q
          where q.odoo_id = wr.odoo_order_id
            and not coalesce(q.shipped, false)
            and coalesce(q.stage, '') not in ('cancelled', 'shipped', 'delivered', 'returned')
            and (upper(coalesce(q.cashea_status, '')) = 'CANCELLED'
                 or q.shop_cancelled_at is not null
                 or upper(coalesce(q.shop_financial_status, '')) in ('VOIDED', 'REFUNDED')))
       for update of wr skip locked
  ), closed as (
    -- status_at = cuando venció, para que el atraso no cuente como «ejecutado hoy» en la TV; la hora real queda en el evento
    update public.warehouse_requests wr
       set status = 'executed', status_by = null, status_at = t.due_at, updated_at = now()
      from target t where wr.id = t.id
    returning wr.id
  ), ev as (
    insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body)
    select t.id, 'status', t.status, 'executed', 'Cerrada automáticamente a las 24 h: aviso de cancelación sin cerrar por almacén'
      from target t join closed c on c.id = t.id
    returning 1
  ) select count(*)::int from ev
$$;

revoke all on function kenex_meta.close_stale_cancellations() from public, anon, authenticated;

select kenex_meta.close_stale_cancellations();

select cron.schedule('kenex-close-cancellations', '3-59/10 * * * *', $c$select kenex_meta.close_stale_cancellations()$c$);

commit;
