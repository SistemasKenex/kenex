-- 0511 · Almacén: foto inicial de pedidos y despachos (Gabriel, 9-dic-2026, «Si hazlo»). El guardián (acción warehouse_seed)
-- guarda una foto de cada pedido y despacho tocado en Odoo en los últimos 15 días que no tengamos todavía, para que el primer
-- cambio ya salga con «antes → después». No pisa fotos existentes (son el «antes» de cambios aún sin procesar).
create or replace function public.motor_warehouse_seed(p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with ins as (
    insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at)
    select r->>'model', (r->>'res_id')::int, r->'data', now() from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (model, res_id) do nothing
    returning 1
  ) select count(*)::int from ins;
$$;
revoke all on function public.motor_warehouse_seed(jsonb) from public, anon, authenticated;
grant execute on function public.motor_warehouse_seed(jsonb) to service_role;
