-- 0202 · Ficha del contacto editable desde el inbox (Gabriel, 5-dic-2026).
-- * contacts.doc_number: cédula/RIF completa. doc_last4 se deriva siempre de ella.
--   El cliente (authenticated) ya no lee doc_number por SELECT: solo por contact_private() si puede editar.
-- * Toda escritura de la ficha pasa por update_contact() (security definer): valida permisos, normaliza,
--   no deja cambiar country y deja antes/después en audit_log. Se retira el UPDATE directo de authenticated.
-- * update_conversation_meta(): productos de interés (validados contra el catálogo espejo) y etiquetas.
-- * request_contact_merge(): la fusión de duplicados queda como pedido a un supervisor (incidents).
-- * "Datos verificados por el asesor": attrs.verified = {by, by_name, at}. Si el asesor la marca explícitamente
--   con verify_conversation_id, esa conversación sube identity_level a 2 (nunca baja).

alter table public.contacts add column if not exists doc_number text;
alter table public.contacts drop constraint if exists contacts_doc_number_chk;
alter table public.contacts add constraint contacts_doc_number_chk check (doc_number is null or doc_number ~ '^[VEJPG]?[0-9]{5,10}$');
create index if not exists contacts_doc_number_idx on public.contacts (country, doc_number) where doc_number is not null;

-- Column privileges: every column but doc_number stays readable; no direct UPDATE (use update_contact).
revoke select, update on public.contacts from authenticated;
do $$
declare cols text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into cols
    from pg_attribute
   where attrelid = 'public.contacts'::regclass and attnum > 0 and not attisdropped and attname <> 'doc_number';
  execute format('grant select (%s) on public.contacts to authenticated', cols);
end $$;

-- Who may edit a contact: platform admin, admin/supervisor of its country, or the agent assigned to one of
-- its open (not resolved) conversations.
create or replace function app.can_edit_contact(p_contact_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.is_platform_admin()
        or app.has_role(k.country, array['admin','supervisor'])
        or (app.has_role(k.country, array['agent'])
            and exists (select 1 from public.conversations c
                         where c.contact_id = k.id and c.assignee_user_id = auth.uid() and c.status <> 'resolved'))
      from public.contacts k where k.id = p_contact_id), false)
$$;
revoke all on function app.can_edit_contact(uuid) from public, anon;
grant execute on function app.can_edit_contact(uuid) to authenticated;

create or replace function app.can_edit_conversation(p_conversation_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.is_platform_admin()
        or app.has_role(c.country, array['admin','supervisor'])
        or (app.has_role(c.country, array['agent']) and c.assignee_user_id = auth.uid() and c.status <> 'resolved')
      from public.conversations c where c.id = p_conversation_id), false)
$$;
revoke all on function app.can_edit_conversation(uuid) from public, anon;
grant execute on function app.can_edit_conversation(uuid) to authenticated;

-- Snapshot for audit_log: never the full document number.
create or replace function app.contact_audit_row(k public.contacts)
returns jsonb
language sql immutable set search_path = '' as $$
  select (to_jsonb(k) - 'doc_number' - 'phone_digits' - 'updated_at')
         || jsonb_build_object('doc_number', case when k.doc_number is null then null else '••••' || right(k.doc_number, 4) end)
$$;

-- Private part of the card (full document) + whether the caller may edit. Null document if not allowed.
create or replace function public.contact_private(p_contact_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare k public.contacts%rowtype; v_edit boolean;
begin
  if auth.uid() is null or not app.can_see_contact(p_contact_id) then
    return null;
  end if;
  select * into k from public.contacts where id = p_contact_id;
  v_edit := app.can_edit_contact(p_contact_id);
  return jsonb_build_object('can_edit', v_edit, 'doc_number', case when v_edit then k.doc_number end);
end $$;
revoke all on function public.contact_private(uuid) from public, anon;
grant execute on function public.contact_private(uuid) to authenticated;

-- p_patch keys (all optional; JSON null clears): name, phone, email, doc_number, customer_type ('lead'|'cliente'),
-- city, state, notes, tags (text[]), verified (bool), verify_conversation_id (uuid, with verified=true),
-- memory_summary (text), memory_facts (text[]), allow_duplicate_phone (bool).
-- Returns {ok:true, contact, changed[]} or {ok:false, conflict:{id,name,phone_e164}} (phone used by another contact;
-- nothing is saved). Errors: 42501 sin permiso, 22023 dato inválido.
create or replace function public.update_contact(p_contact_id uuid, p_patch jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k public.contacts%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_attrs jsonb;
  v_txt text;
  v_phone text;
  v_doc text;
  v_dup record;
  v_conv public.conversations%rowtype;
  v_changed text[] := '{}';
  v_mem_before jsonb;
  v_name text;
  v_tags jsonb;
  v_facts jsonb;
  v_key text;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then raise exception 'patch inválido' using errcode = '22023'; end if;
  if p_patch ? 'country' then raise exception 'El país del contacto no se puede cambiar' using errcode = '22023'; end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('name','phone','email','doc_number','customer_type','city','state','notes','tags','verified',
                     'verify_conversation_id','memory_summary','memory_facts','allow_duplicate_phone') then
      raise exception 'Campo no editable: %', v_key using errcode = '22023';
    end if;
  end loop;

  select * into k from public.contacts where id = p_contact_id for update;
  if not found then raise exception 'Contacto no encontrado' using errcode = '22023'; end if;
  if k.merged_into is not null then raise exception 'Este contacto fue fusionado con otro; edita el contacto principal' using errcode = '22023'; end if;
  if not app.can_edit_contact(k.id) then
    raise exception 'No tienes permiso para editar este contacto (asesor asignado, supervisor o admin)' using errcode = '42501';
  end if;
  v_before := app.contact_audit_row(k);
  v_attrs := coalesce(k.attrs, '{}'::jsonb);

  if p_patch ? 'name' then
    v_txt := nullif(btrim(regexp_replace(coalesce(p_patch->>'name', ''), '\s+', ' ', 'g')), '');
    if length(v_txt) > 120 then raise exception 'El nombre es demasiado largo (máx. 120)' using errcode = '22023'; end if;
    if v_txt is distinct from k.name then k.name := v_txt; v_changed := v_changed || 'name'; end if;
  end if;

  if p_patch ? 'phone' then
    v_txt := nullif(btrim(coalesce(p_patch->>'phone', '')), '');
    v_phone := case when v_txt is null then null
                    else app.phone_e164(v_txt, case k.country when 'CO' then '57' when 'PA' then '507' else '58' end) end;
    if v_phone is not null then
      if k.country = 'VE' and v_phone !~ '^\+58(4(12|14|16|22|24|26)[0-9]{7}|2[0-9]{9})$' then
        raise exception 'Teléfono venezolano inválido: usa 0414-1234567 o +58 414 1234567' using errcode = '22023';
      elsif v_phone !~ '^\+[1-9][0-9]{7,14}$' then
        raise exception 'Teléfono inválido (formato internacional +código número)' using errcode = '22023';
      end if;
    end if;
    if v_phone is distinct from k.phone_e164 then
      if v_phone is not null and not coalesce((p_patch->>'allow_duplicate_phone')::boolean, false) then
        select o.id, o.name, o.phone_e164 into v_dup
          from public.contacts o
         where o.country = k.country and o.phone_e164 = v_phone and o.id <> k.id and o.merged_into is null
         order by o.created_at limit 1;
        if found then
          return jsonb_build_object('ok', false, 'conflict', jsonb_build_object('id', v_dup.id, 'name', v_dup.name, 'phone_e164', v_dup.phone_e164));
        end if;
      end if;
      k.phone_e164 := v_phone; v_changed := v_changed || 'phone';
    end if;
  end if;

  if p_patch ? 'email' then
    v_txt := nullif(lower(btrim(coalesce(p_patch->>'email', ''))), '');
    if v_txt is not null and (length(v_txt) > 160 or v_txt !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$') then
      raise exception 'Correo inválido' using errcode = '22023';
    end if;
    if v_txt is distinct from k.email then k.email := v_txt; v_changed := v_changed || 'email'; end if;
  end if;

  if p_patch ? 'doc_number' then
    v_doc := nullif(upper(regexp_replace(coalesce(p_patch->>'doc_number', ''), '[\s.\-]', '', 'g')), '');
    if v_doc is not null and v_doc !~ '^[VEJPG]?[0-9]{5,10}$' then
      raise exception 'Cédula/RIF inválido: usa V12345678, E12345678 o solo números' using errcode = '22023';
    end if;
    if v_doc is distinct from k.doc_number then
      k.doc_number := v_doc;
      k.doc_last4 := case when v_doc is null then null else right(regexp_replace(v_doc, '\D', '', 'g'), 4) end;
      v_changed := v_changed || 'doc_number';
    end if;
  end if;

  if p_patch ? 'customer_type' then
    v_txt := nullif(p_patch->>'customer_type', '');
    if v_txt is not null and v_txt not in ('lead', 'cliente') then raise exception 'Tipo inválido (lead o cliente)' using errcode = '22023'; end if;
    v_attrs := case when v_txt is null then v_attrs - 'customer_type' else v_attrs || jsonb_build_object('customer_type', v_txt) end;
  end if;
  foreach v_key in array array['city', 'state', 'notes'] loop
    if p_patch ? v_key then
      v_txt := nullif(btrim(coalesce(p_patch->>v_key, '')), '');
      if length(v_txt) > (case when v_key = 'notes' then 2000 else 80 end) then
        raise exception 'Texto demasiado largo en %', v_key using errcode = '22023';
      end if;
      v_attrs := case when v_txt is null then v_attrs - v_key else v_attrs || jsonb_build_object(v_key, v_txt) end;
    end if;
  end loop;
  if p_patch ? 'tags' then
    if jsonb_typeof(p_patch->'tags') not in ('array', 'null') then raise exception 'tags debe ser una lista' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(distinct t), '[]'::jsonb) into v_tags
      from (select left(btrim(x), 40) t from jsonb_array_elements_text(coalesce(p_patch->'tags', '[]'::jsonb)) x where btrim(x) <> '' limit 20) s;
    v_attrs := case when jsonb_array_length(v_tags) = 0 then v_attrs - 'tags' else v_attrs || jsonb_build_object('tags', v_tags) end;
  end if;
  if p_patch ? 'verified' then
    if coalesce((p_patch->>'verified')::boolean, false) then
      select full_name into v_name from public.profiles where id = auth.uid();
      v_attrs := v_attrs || jsonb_build_object('verified', jsonb_build_object('by', auth.uid(), 'by_name', v_name, 'at', now()));
      -- Only an explicit check by the agent raises the conversation's identity level (documented for the motor).
      if p_patch ? 'verify_conversation_id' then
        select * into v_conv from public.conversations
         where id = app.try_uuid(p_patch->>'verify_conversation_id') and contact_id = k.id and status <> 'resolved';
        if found and v_conv.identity_level < 2 then
          update public.conversations set identity_level = 2, updated_at = now() where id = v_conv.id;
          v_changed := v_changed || 'identity_level';
        end if;
      end if;
    else
      v_attrs := v_attrs - 'verified';
    end if;
  end if;
  if v_attrs is distinct from coalesce(k.attrs, '{}'::jsonb) then
    k.attrs := v_attrs; v_changed := v_changed || 'attrs';
  end if;

  if p_patch ? 'memory_summary' or p_patch ? 'memory_facts' then
    if p_patch ? 'memory_facts' and jsonb_typeof(p_patch->'memory_facts') not in ('array', 'null') then
      raise exception 'memory_facts debe ser una lista' using errcode = '22023';
    end if;
    select to_jsonb(m) into v_mem_before from public.contact_memory m where m.contact_id = k.id;
    select coalesce(jsonb_agg(left(btrim(x), 300)), '[]'::jsonb) into v_facts
      from (select x from jsonb_array_elements_text(coalesce(p_patch->'memory_facts', '[]'::jsonb)) x where btrim(x) <> '' limit 40) s;
    insert into public.contact_memory (contact_id, country, facts, summary, updated_at)
    values (k.id, k.country,
            case when p_patch ? 'memory_facts' then v_facts else '[]'::jsonb end,
            case when p_patch ? 'memory_summary' then nullif(btrim(coalesce(p_patch->>'memory_summary', '')), '') end, now())
    on conflict (contact_id) do update
       set facts = case when p_patch ? 'memory_facts' then excluded.facts else public.contact_memory.facts end,
           summary = case when p_patch ? 'memory_summary' then excluded.summary else public.contact_memory.summary end,
           updated_at = now();
    v_changed := v_changed || 'memory';
  end if;

  if array_length(v_changed, 1) is null then
    return jsonb_build_object('ok', true, 'contact', to_jsonb(k) - 'phone_digits', 'changed', '[]'::jsonb);
  end if;

  update public.contacts
     set name = k.name, phone_e164 = k.phone_e164, email = k.email, doc_number = k.doc_number, doc_last4 = k.doc_last4,
         attrs = k.attrs, updated_at = now()
   where id = k.id
  returning * into k;
  v_after := app.contact_audit_row(k);

  insert into public.audit_log (action, actor_id, entity, entity_id, detail)
  values ('contact.update', auth.uid(), 'contacts', k.id::text,
          jsonb_build_object('country', k.country, 'changed', to_jsonb(v_changed), 'before', v_before, 'after', v_after,
                             'memory_before', v_mem_before,
                             'conversation_id', p_patch->>'verify_conversation_id'));

  return jsonb_build_object('ok', true, 'contact', to_jsonb(k) - 'phone_digits', 'changed', to_jsonb(v_changed));
end $$;
revoke all on function public.update_contact(uuid, jsonb) from public, anon;
grant execute on function public.update_contact(uuid, jsonb) to authenticated;

-- Productos de interés (solo títulos del catálogo espejo ACTIVE del país/marca de la conversación) y etiquetas.
create or replace function public.update_conversation_meta(p_conversation_id uuid, p_patch jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_before jsonb; v_products text[]; v_labels text[]; v_bad text[];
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
    select array_agg(btrim(x)) into v_bad
      from jsonb_array_elements_text(coalesce(p_patch->'products', '[]'::jsonb)) x
     where not exists (select 1 from public.catalog_products p where p.country = c.country and (c.brand is null or p.brand = c.brand)
                          and p.status = 'ACTIVE' and lower(p.title) = lower(btrim(x)));
    if v_bad is not null then
      raise exception 'No están en el catálogo: %', array_to_string(v_bad, ', ') using errcode = '22023';
    end if;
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
          jsonb_build_object('country', c.country, 'before', v_before, 'after', jsonb_build_object('products', c.products, 'labels', c.labels)));
  return jsonb_build_object('ok', true, 'products', to_jsonb(c.products), 'labels', to_jsonb(c.labels));
end $$;
revoke all on function public.update_conversation_meta(uuid, jsonb) from public, anon;
grant execute on function public.update_conversation_meta(uuid, jsonb) to authenticated;

-- Duplicate found while editing: ask a supervisor to merge (incident 'contact_merge_request', one open per pair).
create or replace function public.request_contact_merge(p_contact_id uuid, p_other_id uuid, p_note text default null)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare k public.contacts%rowtype; o public.contacts%rowtype; v_id uuid;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  select * into k from public.contacts where id = p_contact_id;
  select * into o from public.contacts where id = p_other_id;
  if k.id is null or o.id is null or k.country <> o.country or k.id = o.id then
    raise exception 'Contactos inválidos para fusionar' using errcode = '22023';
  end if;
  if not app.can_edit_contact(k.id) then raise exception 'No tienes permiso' using errcode = '42501'; end if;
  select id into v_id from public.incidents
   where kind = 'contact_merge_request' and resolved_at is null
     and ((detail->>'contact_id')::uuid in (k.id, o.id) and (detail->>'other_id')::uuid in (k.id, o.id))
   limit 1;
  if v_id is null then
    insert into public.incidents (country, kind, severity, detail)
    values (k.country, 'contact_merge_request', 'info',
            jsonb_build_object('contact_id', k.id, 'other_id', o.id, 'contact_name', k.name, 'other_name', o.name,
                               'phone_e164', coalesce(o.phone_e164, k.phone_e164), 'requested_by', auth.uid(),
                               'note', left(p_note, 500)))
    returning id into v_id;
  end if;
  insert into public.audit_log (action, actor_id, entity, entity_id, detail)
  values ('contact.merge_requested', auth.uid(), 'contacts', k.id::text, jsonb_build_object('other_id', o.id, 'incident_id', v_id));
  return v_id;
end $$;
revoke all on function public.request_contact_merge(uuid, uuid, text) from public, anon;
grant execute on function public.request_contact_merge(uuid, uuid, text) to authenticated;
