-- 0203 · update_conversation_meta: los títulos que no están en el catálogo espejo (p. ej. "Cashea", que el motor
-- guardaba como producto) se descartan en silencio en vez de bloquear el guardado; se devuelven en `dropped`.
create or replace function public.update_conversation_meta(p_conversation_id uuid, p_patch jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_before jsonb; v_products text[]; v_labels text[]; v_dropped text[];
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'Conversación no encontrada' using errcode = '22023'; end if;
  if not app.can_edit_conversation(c.id) then
    raise exception 'No tienes permiso para editar esta conversación' using errcode = '42501';
  end if;
  v_before := jsonb_build_object('products', c.products, 'labels', c.labels);
  if p_patch ? 'products' then
    select array_agg(distinct p.title order by p.title) into v_products
      from jsonb_array_elements_text(coalesce(p_patch->'products', '[]'::jsonb)) x
      join public.catalog_products p on p.country = c.country and (c.brand is null or p.brand = c.brand)
                                    and p.status = 'ACTIVE' and lower(p.title) = lower(btrim(x));
    select array_agg(btrim(x)) into v_dropped
      from jsonb_array_elements_text(coalesce(p_patch->'products', '[]'::jsonb)) x
     where not exists (select 1 from public.catalog_products p where p.country = c.country and (c.brand is null or p.brand = c.brand)
                          and p.status = 'ACTIVE' and lower(p.title) = lower(btrim(x)));
    c.products := coalesce(v_products, '{}');
  end if;
  if p_patch ? 'labels' then
    select array_agg(distinct left(lower(btrim(x)), 40)) into v_labels
      from (select x from jsonb_array_elements_text(coalesce(p_patch->'labels', '[]'::jsonb)) x where btrim(x) <> '' limit 20) s;
    c.labels := coalesce(v_labels, '{}');
  end if;
  update public.conversations set products = c.products, labels = c.labels, updated_at = now() where id = c.id;
  insert into public.audit_log (action, actor_id, entity, entity_id, detail)
  values ('conversation.meta', auth.uid(), 'conversations', c.id::text,
          jsonb_build_object('country', c.country, 'before', v_before,
                             'after', jsonb_build_object('products', c.products, 'labels', c.labels), 'dropped', v_dropped));
  return jsonb_build_object('ok', true, 'products', to_jsonb(c.products), 'labels', to_jsonb(c.labels), 'dropped', coalesce(to_jsonb(v_dropped), '[]'::jsonb));
end $$;
revoke all on function public.update_conversation_meta(uuid, jsonb) from public, anon;
grant execute on function public.update_conversation_meta(uuid, jsonb) to authenticated;
