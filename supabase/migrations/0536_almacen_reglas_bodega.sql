-- 0536 · Limpieza de solicitudes automáticas de Odoo que no afectan el despacho en bodega (Gabriel, 10-dic-2026):
--   · Cancelaciones desde borrador/cotización (solo importa confirmado -> cancelado)
--   · Cambios de producto en cotizaciones o pedidos que todavía no están en WMS (Preparación / Listo para Despachar)
--   · Cambios de solo monto o de solo guía/enviado en despachos ya salidos
-- Nunca toca solicitudes manuales de asesores ni registros ya ejecutados/rechazados.

with eval as (
  select wr.id,
         wr.odoo_model,
         q.odoo_state,
         q.wms_state,
         q.stage as q_stage,
         exists (
           select 1 from jsonb_array_elements(wr.changes) c
            where c->>'field' = 'state'
              and c->>'before' is not null
              and coalesce(c->>'before', '') <> coalesce(c->>'after', '')
              and c->>'after' ~* 'cancel'
              and c->>'before' ~* '(confirmad|sale|bloquead|done)'
         ) as is_confirmed_cancel,
         exists (
           select 1 from jsonb_array_elements(wr.changes) c
            where c->>'field' = 'lines'
              and c->>'before' is not null
              and coalesce(c->>'before', '') <> coalesce(c->>'after', '')
         ) as has_lines_diff,
         exists (
           select 1 from jsonb_array_elements(wr.changes) c
            where c->>'field' = 'shipped'
              and c->>'before' is not null
              and coalesce(c->>'before', '') <> coalesce(c->>'after', '')
              and c->>'after' = 'Sí'
         ) as shipped_now,
         exists (
           select 1 from jsonb_array_elements(wr.changes) c
            where c->>'field' = any(array['agency','category','address','maps','location','local','trip','followup','phone','customer','vat','urgent','priority','packaging','note','change','archived'])
              and c->>'before' is not null
              and coalesce(c->>'before', '') <> coalesce(c->>'after', '')
         ) as has_dispatch_ops_diff
    from public.warehouse_requests wr
    left join public.order_queue q on q.odoo_id = wr.odoo_order_id
   where wr.source = 'odoo'
     and wr.direction = 'to_almacen'
     and wr.status in ('pending', 'verified')
),
to_remove as (
  select id from eval
   where not (
     (odoo_model = 'sale.order' and (
       is_confirmed_cancel
       or (has_lines_diff and coalesce(odoo_state, '') = 'sale'
           and coalesce(wms_state, '') ~* '(recibido|preparaci|revisi|lista de empaque|listo para despachar)')
     ))
     or
     (odoo_model = 'logistics.dispatch'
      and not shipped_now
      and has_dispatch_ops_diff
      and coalesce(odoo_state, 'sale') = 'sale'
      and (coalesce(wms_state, '') ~* '(recibido|preparaci|revisi|lista de empaque|listo para despachar)'
           or coalesce(q_stage, '') in ('preparing', 'confirmed')))
   )
)
delete from public.warehouse_requests wr
 using to_remove tr
 where wr.id = tr.id;
