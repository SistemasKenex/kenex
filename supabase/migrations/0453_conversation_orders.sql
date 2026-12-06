-- 0453 · Órdenes de Odoo asignadas a mano a una conversación (Gabriel, 6-dic-2026).
-- En la ficha, el asesor busca la orden en Odoo (solo lectura, Edge Function order-link) y la asigna a la conversación.
-- Decisiones: solo la orden (no vincula el cliente de Odoo al contacto); Nova la conoce y la consulta sin pedir el número,
-- pero los datos sensibles siguen pidiendo verificación; asignan y quitan el asesor asignado, supervisión y admin
-- (app.can_edit_conversation, igual que el resto de la ficha); cada cambio queda en audit_log.

create table if not exists public.conversation_orders (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  ref             text not null check (ref ~ '^[A-Za-z0-9 .\-]{3,40}$'),
  odoo_order_id   int,
  summary         jsonb not null default '{}'::jsonb, -- fecha, estado, total y cliente al momento de asignar (para mostrar sin Odoo)
  linked_by       uuid references auth.users(id) on delete set null,
  linked_at       timestamptz not null default now(),
  primary key (conversation_id, ref)
);
alter table public.conversation_orders enable row level security;

drop policy if exists conversation_orders_select on public.conversation_orders;
create policy conversation_orders_select on public.conversation_orders for select to authenticated
  using (app.can_see_conversation(conversation_id));
-- Sin políticas de escritura: solo por las funciones de abajo (security definer).
revoke insert, update, delete on public.conversation_orders from authenticated, anon;
grant select on public.conversation_orders to authenticated;
grant all on public.conversation_orders to service_role;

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
  insert into public.conversation_orders (conversation_id, ref, odoo_order_id, summary, linked_by)
  values (p_conversation_id, v_ref, p_odoo_order_id, coalesce(p_summary, '{}'::jsonb), auth.uid())
  on conflict (conversation_id, ref) do nothing;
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

create or replace function public.unlink_conversation_order(p_conversation_id uuid, p_ref text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ref text := upper(btrim(coalesce(p_ref, '')));
  v_n int;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not app.can_edit_conversation(p_conversation_id) then
    raise exception 'No tienes permiso para editar esta conversación' using errcode = '42501';
  end if;
  delete from public.conversation_orders where conversation_id = p_conversation_id and ref = v_ref;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into public.audit_log (actor_id, action, entity, entity_id, detail)
    values (auth.uid(), 'conversation.order_unlink', 'conversation', p_conversation_id::text, jsonb_build_object('ref', v_ref));
  end if;
  return jsonb_build_object('ok', true, 'removed', v_n > 0);
end
$$;
revoke all on function public.unlink_conversation_order(uuid, text) from public, anon;
grant execute on function public.unlink_conversation_order(uuid, text) to authenticated;
