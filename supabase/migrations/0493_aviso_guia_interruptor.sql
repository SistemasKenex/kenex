-- 0493 · Interruptor del aviso de envío MRW (0492) desde Campañas → Avisos de envío. Al encenderlo, start_at pasa a ahora:
-- solo se avisan los pedidos que se envíen desde ese momento (nunca el atraso).
create or replace function public.order_notify_set(p_country text, p_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (app.is_platform_admin() or app.can(p_country, 'campanas', 'approve')) then
    raise exception 'Solo quien aprueba campañas puede encender o apagar los avisos' using errcode = '42501';
  end if;
  update public.order_notify_settings
     set start_at = case when p_enabled and not enabled then now() else start_at end,
         enabled = p_enabled, updated_by = auth.uid(), updated_at = now()
   where country = p_country;
end $$;
revoke all on function public.order_notify_set(text, boolean) from public, anon;
grant execute on function public.order_notify_set(text, boolean) to authenticated;
