-- 0513 · Almacén: solo cambios reales (Gabriel, 9-dic-2026: «están saliendo… la creación de la orden… tienen que ser cambios
-- en el despacho ya creado y cambios de productos en la orden ya creada»). El motor ya no crea solicitudes por documentos
-- nuevos ni por pedidos sin cambio de productos/monto/cancelación; solo actualiza la foto. Las que ya entraron por creación
-- o sin «antes» quedan descartadas (rechazadas con nota del sistema), no borradas.
create or replace function public.motor_warehouse_snapshot_set(p_model text, p_res_id int, p_data jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at) values (p_model, p_res_id, p_data, now())
  on conflict (model, res_id) do update set data = excluded.data, updated_at = now();
$$;
revoke all on function public.motor_warehouse_snapshot_set(text, int, jsonb) from public, anon, authenticated;
grant execute on function public.motor_warehouse_snapshot_set(text, int, jsonb) to service_role;

with gone as (
  update public.warehouse_requests w set status = 'rejected', status_at = now(), updated_at = now()
   where w.source = 'odoo' and w.status = 'pending'
     and (w.kind = 'odoo_creado'
          or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(w.changes) = 'array' then w.changes else '[]' end) e
                          where e->'before' is not null and e->'before' <> 'null'::jsonb))
  returning w.id
)
insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body)
select id, 'status', 'pending', 'rejected', 'Descartada por el sistema: era la creación del pedido o despacho, no un cambio (9-dic).' from gone;
notify pgrst, 'reload schema';
