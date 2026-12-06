-- 0457 · Asignar a mano una orden que el cliente solo había consultado la convierte en pedido de la conversación.
-- Antes (0453) el insert hacía «on conflict do nothing»: si la fila ya existía como 'consulta' (0456), quedaba como
-- postventa y no contaba en Ventas ni en los pedidos del asesor. Ahora la fila pasa a 'manual' con quien la asignó.
-- Las filas 'auto' y 'manual' no se tocan.

create or replace function public.link_conversation_order(p_conversation_id uuid, p_ref text, p_odoo_order_id int, p_summary jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ref text := upper(btrim(coalesce(p_ref, '')));
  v_new boolean;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not app.can_edit_conversation(p_conversation_id) then
    raise exception 'No tienes permiso para editar esta conversación' using errcode = '42501';
  end if;
  if v_ref !~ '^[A-Z0-9 .\-]{3,40}$' then raise exception 'Número de orden no válido' using errcode = '22023'; end if;
  insert into public.conversation_orders (conversation_id, ref, odoo_order_id, summary, linked_by, source)
  values (p_conversation_id, v_ref, p_odoo_order_id, coalesce(p_summary, '{}'::jsonb), auth.uid(), 'manual')
  on conflict (conversation_id, ref) do update
    set source = 'manual', linked_by = auth.uid(), linked_at = now(),
        odoo_order_id = coalesce(excluded.odoo_order_id, public.conversation_orders.odoo_order_id),
        summary = case when excluded.summary = '{}'::jsonb then public.conversation_orders.summary else excluded.summary end
    where public.conversation_orders.source = 'consulta';
  get diagnostics v_new = row_count;
  if v_new then
    insert into public.audit_log (actor_id, action, entity, entity_id, detail)
    values (auth.uid(), 'conversation.order_link', 'conversation', p_conversation_id::text,
            jsonb_build_object('ref', v_ref, 'odoo_order_id', p_odoo_order_id));
  end if;
  return jsonb_build_object('ok', true, 'ref', v_ref, 'new', v_new);
end
$$;
revoke all on function public.link_conversation_order(uuid, text, int, jsonb) from public, anon;
grant execute on function public.link_conversation_order(uuid, text, int, jsonb) to authenticated;
