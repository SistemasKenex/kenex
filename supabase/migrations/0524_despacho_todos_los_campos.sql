-- 0524 · Solicitudes de almacén: todos los campos del despacho (Gabriel, 9-dic-2026: «en la sección de despacho hay
-- varios campos, uno que se llama Prioridad en la parte de entrega local; mapea todos, cualquier cambio debe ser una
-- solicitud de almacén con el antes y el después»).
-- 1) La foto del despacho lleva ahora todos los campos editables de logistics.dispatch (fecha, correo, contacto,
--    transferencia, despacho original, Google Maps, ubicación, agencia por validar, archivado, departamento,
--    vendedor, térmica), además de los que ya tenía (prioridad, urgente, observaciones, vuelto…).
-- 2) Odoo solo deja mensaje en el chatter para los campos con seguimiento: Prioridad y otros cambian en silencio y el
--    motor no se enteraba. Ahora también lee los despachos escritos por los usuarios de la lista desde la última
--    pasada (write_date, cursor last_dispatch_write) y los compara con su foto.
alter table public.warehouse_settings add column if not exists last_dispatch_write timestamptz;

create or replace function public.motor_warehouse_write_cursor(p_country text, p_at timestamptz)
returns void language sql security definer set search_path = '' as $$
  update public.warehouse_settings set last_dispatch_write = greatest(coalesce(last_dispatch_write, p_at), p_at), updated_at = now()
   where country = p_country
$$;
revoke all on function public.motor_warehouse_write_cursor(text, timestamptz) from public, anon, authenticated;
grant execute on function public.motor_warehouse_write_cursor(text, timestamptz) to service_role;
notify pgrst, 'reload schema';

-- the seed also completes older dispatch snapshots: adds the new fields, keeps every value already stored (so a change
-- made between two passes is not lost)
create or replace function public.motor_warehouse_seed(p_rows jsonb)
returns integer language sql security definer set search_path = '' as $$
  with ins as (
    insert into public.warehouse_odoo_snapshots as s (model, res_id, data, updated_at)
    select r->>'model', (r->>'res_id')::int, r->'data', now() from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (model, res_id) do update set data = excluded.data || s.data, updated_at = now()
     where s.model = 'logistics.dispatch' and not (s.data ? 'seller')
    returning 1
  ) select count(*)::int from ins;
$$;
