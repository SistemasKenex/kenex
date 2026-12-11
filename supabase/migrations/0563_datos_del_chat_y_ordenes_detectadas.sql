-- 0563 · Gabriel, 11-dic-2026 (caso #6126, orden S76403):
--   «el cliente mandó su nombre, cédula y dirección por el chat y no actualizó su ficha: que el agente los ponga»
--   «verifica que Nova pueda encontrar estos casos y asignarlos automáticos»
-- Decisiones (11-dic, 3:55 a. m.):
--   · Datos de OTRA persona («el envío sería para Gladys, CI …») se guardan aparte como datos de envío; no cambian la ficha.
--   · Un lead puede tener varios teléfonos, correos y cédulas: se agregan; el principal es el número por el que escribe.
--   · Nova usa las órdenes detectadas solas con cualquier coincidencia (cédula, correo o teléfono escrito en el chat).
-- Piezas:
--   1. contact_details: datos extra del contacto (del chat, de un pedido o del asesor), propios o de un tercero.
--   2. Cola de extracción: mensajes del cliente con cédula, correo, teléfono, dirección o nombre → analytics-jobs
--      (acción chat_details, Haiku) → motor_chat_details_save llena lo vacío de la ficha y guarda el resto.
--   3. Asignación por datos del chat: analytics-jobs (acción identity_orders) cruza esos datos con Odoo y asigna
--      la orden a la conversación que estaba activa cuando se creó (source 'auto', matched_by).
--   4. fill_contact_from_orders (0494) ya no pone en la ficha la cédula o el nombre de un tercero.
--   5. contact_private devuelve los datos extra (cédulas completas solo a quien puede editar la ficha).
begin;

-- ── 1. Datos extra del contacto ──────────────────────────────────────────────────────────────────────────────────
create table if not exists public.contact_details (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  country text not null,
  kind text not null check (kind in ('phone', 'email', 'doc', 'name', 'address')),
  value text not null check (length(value) between 1 and 240),
  value_norm text not null,
  third_party boolean not null default false,
  person text check (person is null or length(person) <= 120),   -- de quién es el dato cuando es de un tercero
  city text,
  state text,
  source text not null check (source in ('chat', 'order', 'advisor')),
  conversation_id uuid references public.conversations(id) on delete set null,
  message_id uuid,                                               -- messages is partitioned: no FK
  created_at timestamptz not null default now(),
  unique (contact_id, kind, value_norm, third_party)
);
create index if not exists contact_details_lookup on public.contact_details (kind, value_norm);
alter table public.contact_details enable row level security;
revoke all on public.contact_details from anon, authenticated;
-- sin políticas: solo el sistema escribe y lee; la ficha los recibe por contact_private.

-- Normaliza un dato para buscar y no duplicar.
create or replace function kenex_meta.detail_norm(p_kind text, p_value text)
returns text language sql immutable set search_path = '' as $$
  select case p_kind
    when 'phone' then app.phone_e164(p_value)
    when 'email' then lower(btrim(p_value))
    when 'doc' then ltrim(regexp_replace(p_value, '\D', '', 'g'), '0')
    else app.norm_text(p_value)
  end
$$;

-- ── 7. Correos de relleno ────────────────────────────────────────────────────────────────────────────────────────
-- Odoo pone nocashea@email.com en 13.190 contactos de compras por Cashea; 0494 lo copiaba a 62 fichas y la búsqueda de
-- órdenes por correo traía miles de contactos. Ningún correo de relleno entra a la ficha ni sirve para buscar.
create or replace function kenex_meta.is_placeholder_email(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p is null
      or lower(btrim(p)) !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$'
      or split_part(lower(btrim(p)), '@', 1) ~ '^(no|nocashea|sin.?correo|sincorreo|ninguno|noemail|notiene|na|n.a|correo|email|test|prueba|x+)$'
      or split_part(lower(btrim(p)), '@', 2) ~ '^(email\.com|example\.com|no\.com|correo\.com|test\.com|mail\.com|nomail\.com)$'
$$;

-- ── 2. Cola de extracción ────────────────────────────────────────────────────────────────────────────────────────
create table if not exists kenex_meta.chat_detail_scans (
  message_id uuid primary key,                                   -- messages is partitioned: no FK
  conversation_id uuid not null,
  scanned_at timestamptz not null default now(),
  items int not null default 0,
  cost_usd numeric(10, 6)
);

-- Pista barata antes de llamar a la IA: cédula, correo, teléfono, dirección o nombre propio.
create or replace function kenex_meta.has_contact_data(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p is not null and length(p) >= 6 and (
       p ~* '(c\.?\s?i\.?|c[eé]dula|rif)\s*[:#.\-]?\s*[VEJG]?\s*-?\s*\d'
    or p ~ '(^|[^0-9A-Za-z])[VEJGvejg]\s?-?\s?\d{1,2}\.?\d{3}\.?\d{3}([^0-9]|$)'
    or p ~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'
    or p ~ '(\+?58|0)\s?-?\(?4(12|14|16|24|26|22)\)?[\s\-.]?\d{3}[\s\-.]?\d{2}[\s\-.]?\d{2}'
    or p ~* '(mi nombre es|me llamo|a nombre de|env[ií]o (ser[ií]a |es )?(para|a)|datos (para|de) (el )?env[ií]o|direcci[oó]n|urbanizaci[oó]n|\murb\.|\mav\.|avenida|\mcalle\M|sector|edificio|\mzoom\M|\mmrw\M|tealca|municipio|parroquia)'
  )
$$;

-- Mensajes pendientes agrupados por conversación, con contexto (los 10 mensajes previos de texto).
create or replace function public.motor_chat_details_pending(p_hours int default 6, p_limit int default 40)
returns jsonb language sql stable security definer set search_path = '' as $$
  with pend as (
    select m.id, m.conversation_id, m.created_at
      from public.messages m
     where m.direction = 'in' and m.kind = 'text' and not m.is_private
       and m.created_at > now() - make_interval(hours => p_hours)
       and kenex_meta.has_contact_data(m.body)
       and not exists (select 1 from kenex_meta.chat_detail_scans s where s.message_id = m.id)
  ),
  convs as (
    select p.conversation_id, array_agg(p.id order by p.created_at) ids, max(p.created_at) last_at
      from pend p group by 1 order by max(p.created_at) limit p_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'conversation_id', c.conversation_id,
    'contact_id', cv.contact_id,
    'country', cv.country,
    'message_ids', to_jsonb(c.ids),
    'contact', jsonb_build_object('name', k.name, 'phone', k.phone_e164, 'has_email', k.email is not null, 'has_doc', k.doc_number is not null),
    'messages', (
      select jsonb_agg(jsonb_build_object('id', x.id, 'who', x.who, 'text', x.body) order by x.created_at)
        from (
          select m.id, m.created_at, left(m.body, 700) body,
                 case when m.direction = 'in' then 'cliente' when m.author_type in ('ai', 'system') then 'nova' else 'asesor' end who
            from public.messages m
           where m.conversation_id = c.conversation_id and m.kind = 'text' and not m.is_private and m.body is not null
             and m.created_at <= c.last_at
           order by m.created_at desc limit 12
        ) x
    )
  )), '[]')
  from convs c join public.conversations cv on cv.id = c.conversation_id join public.contacts k on k.id = cv.contact_id
  where not ('test' = any (coalesce(cv.labels, '{}')))
$$;
revoke all on function public.motor_chat_details_pending(int, int) from public, anon, authenticated;
grant execute on function public.motor_chat_details_pending(int, int) to service_role;

-- Guarda lo extraído. p_items: [{kind, value, third_party, person, city, state, message_id}]
-- Propio: llena lo vacío de la ficha (correo, cédula, ciudad/estado; el nombre si la ficha solo tiene un apodo del
-- perfil); lo que no cabe queda como dato extra. De un tercero: solo dato extra. Siempre marca los mensajes leídos.
create or replace function public.motor_chat_details_save(p_conversation_id uuid, p_message_ids uuid[], p_items jsonb, p_cost numeric default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cv record; k public.contacts%rowtype; it jsonb; v_kind text; v_val text; v_norm text; v_third boolean; v_doc text;
  v_saved int := 0; v_filled text[] := '{}';
begin
  select c.id, c.contact_id, c.country into cv from public.conversations c where c.id = p_conversation_id;
  if cv.id is null then return jsonb_build_object('ok', false); end if;
  select * into k from public.contacts where id = cv.contact_id for update;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_kind := it->>'kind';
    v_val := btrim(coalesce(it->>'value', ''));
    v_third := coalesce((it->>'third_party')::boolean, false);
    continue when v_kind not in ('phone', 'email', 'doc', 'name', 'address') or v_val = '' or length(v_val) > 240;
    -- validación: nunca se guarda algo que no tenga forma del dato
    if v_kind = 'email' and kenex_meta.is_placeholder_email(v_val) then continue; end if;
    if v_kind = 'phone' and coalesce(length(regexp_replace(v_val, '\D', '', 'g')), 0) not between 10 and 15 then continue; end if;
    if v_kind = 'doc' then
      v_doc := upper(regexp_replace(v_val, '[\s.\-]', '', 'g'));
      v_doc := case when v_doc ~ '^\d{6,9}$' then 'V' || v_doc when v_doc ~ '^[VEJGP]\d{6,10}$' then v_doc end;
      continue when v_doc is null;
      v_val := v_doc;
    end if;
    if v_kind = 'name' and (length(v_val) > 120 or v_val !~ '[[:alpha:]]') then continue; end if;
    v_norm := kenex_meta.detail_norm(v_kind, v_val);
    continue when v_norm is null or v_norm = '';
    -- el teléfono por el que escribe ya es el principal
    continue when v_kind = 'phone' and not v_third and v_norm = k.phone_e164;

    if not v_third then
      if v_kind = 'email' and nullif(btrim(k.email), '') is null then
        update public.contacts set email = lower(v_val) where id = k.id; k.email := lower(v_val); v_filled := array_append(v_filled, 'correo'); continue;
      elsif v_kind = 'doc' and k.doc_number is null then
        update public.contacts set doc_number = v_val, doc_last4 = right(v_val, 4) where id = k.id; k.doc_number := v_val; v_filled := array_append(v_filled, 'cedula'); continue;
      elsif v_kind = 'email' and lower(k.email) = v_norm then continue;
      elsif v_kind = 'doc' and kenex_meta.detail_norm('doc', k.doc_number) = v_norm then continue;
      elsif v_kind = 'name' then
        -- la ficha solo tiene un apodo del perfil (una palabra, emojis, iniciales) y el cliente dio nombre y apellido
        if (nullif(btrim(k.name), '') is null or btrim(k.name) !~ '[[:alpha:]]{2,}\s+[[:alpha:]]{2,}') and v_val ~ '[[:alpha:]]{2,}\s+[[:alpha:]]{2,}' then
          if nullif(btrim(k.name), '') is not null then
            insert into public.contact_details (contact_id, country, kind, value, value_norm, source, conversation_id)
            values (k.id, k.country, 'name', btrim(k.name), kenex_meta.detail_norm('name', k.name), 'chat', p_conversation_id)
            on conflict do nothing;
          end if;
          update public.contacts set name = initcap(lower(v_val)) where id = k.id; k.name := initcap(lower(v_val)); v_filled := array_append(v_filled, 'nombre'); continue;
        end if;
        continue when app.norm_text(k.name) = v_norm;
      elsif v_kind = 'address' and nullif(it->>'city', '') is not null and coalesce(k.attrs->>'city', '') = '' then
        update public.contacts set attrs = attrs || jsonb_strip_nulls(jsonb_build_object('city', left(it->>'city', 80), 'state', left(nullif(it->>'state', ''), 80)))
         where id = k.id;
        k.attrs := k.attrs || jsonb_build_object('city', it->>'city');
        v_filled := array_append(v_filled, 'ubicacion');
      end if;
    end if;

    insert into public.contact_details (contact_id, country, kind, value, value_norm, third_party, person, city, state, source, conversation_id, message_id)
    values (k.id, k.country, v_kind, v_val, v_norm, v_third,
            case when v_third then left(nullif(btrim(it->>'person'), ''), 120) end,
            left(nullif(it->>'city', ''), 80), left(nullif(it->>'state', ''), 80), 'chat', p_conversation_id,
            case when (it->>'message_id') ~ '^[0-9a-f-]{36}$' and (it->>'message_id')::uuid = any (p_message_ids) then (it->>'message_id')::uuid end)
    on conflict (contact_id, kind, value_norm, third_party) do nothing;
    if found then v_saved := v_saved + 1; end if;
  end loop;

  if array_length(v_filled, 1) > 0 then
    update public.contacts set attrs = attrs || jsonb_build_object('filled_from_chat_at', now(), 'filled_from_chat', to_jsonb(v_filled)) where id = k.id;
  end if;
  insert into kenex_meta.chat_detail_scans (message_id, conversation_id, items, cost_usd)
  select x, p_conversation_id, jsonb_array_length(coalesce(p_items, '[]'::jsonb)), p_cost from unnest(p_message_ids) x
  on conflict (message_id) do nothing;
  return jsonb_build_object('ok', true, 'saved', v_saved, 'filled', to_jsonb(v_filled));
end $$;
revoke all on function public.motor_chat_details_save(uuid, uuid[], jsonb, numeric) from public, anon, authenticated;
grant execute on function public.motor_chat_details_save(uuid, uuid[], jsonb, numeric) to service_role;

-- ── 3. Asignación por datos del chat ─────────────────────────────────────────────────────────────────────────────
create table if not exists kenex_meta.identity_order_checks (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  checked_at timestamptz not null default now()
);

-- Conversaciones de los últimos p_days días (Venezuela, con Odoo) cuyo contacto tiene cédula, correo u otro
-- teléfono (ficha o datos extra), no revisadas en las últimas p_every_min. Las de datos nuevos van primero.
create or replace function public.motor_identity_candidates(p_days int default 8, p_every_min int default 120, p_limit int default 120)
returns jsonb language sql stable security definer set search_path = '' as $$
  with cv as (
    select c.id, c.contact_id, c.created_at, c.country, c.brand,
           (select max(d.created_at) from public.contact_details d where d.contact_id = c.contact_id) details_at,
           ch.checked_at
      from public.conversations c
      left join kenex_meta.identity_order_checks ch on ch.conversation_id = c.id
     where c.country = 'VE' and c.created_at > now() - make_interval(days => p_days)
       and not ('test' = any (coalesce(c.labels, '{}')))
       and (ch.checked_at is null or ch.checked_at < now() - make_interval(mins => p_every_min)
            or exists (select 1 from public.contact_details d where d.contact_id = c.contact_id and d.created_at > ch.checked_at))
  ),
  ids as (
    select cv.*, k.phone_e164, k.email, k.doc_number,
           (select coalesce(jsonb_agg(jsonb_build_object('kind', d.kind, 'value', d.value)), '[]') from public.contact_details d
             where d.contact_id = cv.contact_id and d.kind in ('phone', 'email', 'doc')) extra
      from cv join public.contacts k on k.id = cv.contact_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'conversation_id', i.id, 'contact_id', i.contact_id, 'at', i.created_at, 'country', i.country, 'brand', i.brand,
    'phone', i.phone_e164, 'email', i.email, 'doc', i.doc_number, 'extra', i.extra,
    'linked_refs', (select coalesce(jsonb_agg(distinct upper(co.ref)), '[]') from public.conversation_orders co
                     join public.conversations c2 on c2.id = co.conversation_id
                    where c2.contact_id = i.contact_id and co.source in ('manual', 'auto')),  -- 'consulta' may become 'auto'
    'contact_convs', (select jsonb_agg(jsonb_build_object('id', c2.id, 'at', c2.created_at) order by c2.created_at)
                        from public.conversations c2 where c2.contact_id = i.contact_id and c2.created_at > now() - make_interval(days => p_days + 7))
  )), '[]')
  from (select * from ids
         where email is not null or doc_number is not null or jsonb_array_length(extra) > 0 or phone_e164 is not null
         order by (details_at is not null and (checked_at is null or details_at > checked_at)) desc, checked_at nulls first, created_at desc
         limit p_limit) i
$$;
revoke all on function public.motor_identity_candidates(int, int, int) from public, anon, authenticated;
grant execute on function public.motor_identity_candidates(int, int, int) to service_role;

create or replace function public.motor_identity_checked(p_conversation_ids uuid[])
returns void language sql security definer set search_path = '' as $$
  insert into kenex_meta.identity_order_checks (conversation_id, checked_at)
  select x, now() from unnest(p_conversation_ids) x
  on conflict (conversation_id) do update set checked_at = now()
$$;
revoke all on function public.motor_identity_checked(uuid[]) from public, anon, authenticated;
grant execute on function public.motor_identity_checked(uuid[]) to service_role;

-- ── 4. Ficha desde el pedido sin datos de terceros ───────────────────────────────────────────────────────────────
-- Igual que 0494, pero si la cédula o el nombre del pedido son de un tercero que el cliente nombró en el chat, no
-- pasan a la ficha. Los datos del pedido que no caben en la ficha quedan como datos extra (source 'order').
create or replace function kenex_meta.fill_contact_from_orders(p_conversation_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare o record; v_contact uuid; v_country text; v_doc text; v_third boolean; n int;
begin
  select c.contact_id, c.country into v_contact, v_country from public.conversations c where c.id = p_conversation_id;
  if v_contact is null then return false; end if;
  select q.phone_e164, nullif(btrim(q.customer_name), '') customer_name, nullif(lower(btrim(q.email)), '') email, q.customer_vat
    into o
    from public.conversation_orders co
    join public.order_queue q on (q.odoo_id = co.odoo_order_id
                                  or upper(co.ref) in (upper(q.odoo_name), upper(q.client_ref), q.cashea_order_id::text))
   where co.conversation_id = p_conversation_id
   order by (q.phone_e164 is not null) desc, q.ordered_at desc nulls last
   limit 1;
  if not found then return false; end if;
  v_doc := upper(regexp_replace(coalesce(o.customer_vat, ''), '[\s.\-]', '', 'g'));
  v_doc := case when v_doc ~ '^\d{6,9}$' then 'V' || v_doc when v_doc ~ '^[VEJGP]\d{6,9}$' then v_doc end;
  v_third := exists (
    select 1 from public.contact_details d
     where d.contact_id = v_contact and d.third_party
       and ((d.kind = 'doc' and v_doc is not null and d.value_norm = kenex_meta.detail_norm('doc', v_doc))
         or (d.kind = 'name' and o.customer_name is not null and d.value_norm = app.norm_text(o.customer_name))
         or (d.kind = 'phone' and o.phone_e164 is not null and d.value_norm = o.phone_e164)));
  if v_third then
    -- datos del destinatario: se guardan con su nombre, nunca en la ficha
    insert into public.contact_details (contact_id, country, kind, value, value_norm, third_party, person, source, conversation_id)
    select v_contact, v_country, x.kind, x.value, kenex_meta.detail_norm(x.kind, x.value), true, initcap(lower(o.customer_name)), 'order', p_conversation_id
      from (values ('doc', v_doc), ('phone', case when o.phone_e164 ~ '^\+\d{10,15}$' then o.phone_e164 end), ('name', o.customer_name)) x(kind, value)
     where x.value is not null
    on conflict do nothing;
    return false;
  end if;
  update public.contacts ct set
     phone_e164 = coalesce(ct.phone_e164, case when o.phone_e164 ~ '^\+\d{10,15}$' then o.phone_e164 end),
     name       = coalesce(nullif(btrim(ct.name), ''), initcap(lower(o.customer_name))),
     email      = coalesce(nullif(btrim(ct.email), ''), case when not kenex_meta.is_placeholder_email(o.email) then o.email end),
     doc_number = coalesce(ct.doc_number, v_doc),
     doc_last4  = coalesce(ct.doc_last4, right(v_doc, 4)),
     attrs      = ct.attrs || jsonb_build_object('filled_from_order_at', now())
   where ct.id = v_contact
     and ((ct.phone_e164 is null and o.phone_e164 ~ '^\+\d{10,15}$') or (nullif(btrim(ct.name), '') is null and o.customer_name is not null)
          or (nullif(btrim(ct.email), '') is null and not kenex_meta.is_placeholder_email(o.email)) or (ct.doc_number is null and v_doc is not null));
  get diagnostics n = row_count;
  -- lo distinto a la ficha queda como dato extra del contacto (un lead puede tener varios)
  insert into public.contact_details (contact_id, country, kind, value, value_norm, source, conversation_id)
  select v_contact, v_country, x.kind, x.value, kenex_meta.detail_norm(x.kind, x.value), 'order', p_conversation_id
    from (values ('doc', v_doc), ('phone', case when o.phone_e164 ~ '^\+\d{10,15}$' then o.phone_e164 end),
                 ('email', case when not kenex_meta.is_placeholder_email(o.email) then o.email end)) x(kind, value)
    join public.contacts ct on ct.id = v_contact
   where x.value is not null
     and kenex_meta.detail_norm(x.kind, x.value) is distinct from kenex_meta.detail_norm(x.kind,
           case x.kind when 'doc' then ct.doc_number when 'phone' then ct.phone_e164 else ct.email end)
  on conflict do nothing;
  return n > 0;
end $$;
revoke all on function kenex_meta.fill_contact_from_orders(uuid) from public, anon, authenticated;

-- ── 5. La ficha recibe los datos extra ───────────────────────────────────────────────────────────────────────────
create or replace function public.contact_private(p_contact_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k public.contacts%rowtype; v_edit boolean;
begin
  if auth.uid() is null or not app.can_see_contact(p_contact_id) then
    return null;
  end if;
  select * into k from public.contacts where id = p_contact_id;
  v_edit := app.can_edit_contact(p_contact_id);
  return jsonb_build_object(
    'can_edit', v_edit,
    'doc_number', case when v_edit then k.doc_number end,
    'details', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'kind', d.kind,
               'value', case when d.kind = 'doc' and not v_edit then '•••' || right(d.value, 4) else d.value end,
               'third_party', d.third_party, 'person', d.person, 'city', d.city, 'state', d.state,
               'source', d.source, 'at', d.created_at) order by d.third_party, d.kind, d.created_at), '[]')
        from public.contact_details d
       where d.contact_id = p_contact_id or d.contact_id in (select x.id from public.contacts x where x.merged_into = p_contact_id))
  );
end $$;

-- ── 7b. Limpieza de correos de relleno ya guardados
update public.contacts set email = null, attrs = attrs || jsonb_build_object('placeholder_email_removed_at', now())
 where email is not null and kenex_meta.is_placeholder_email(email);
delete from public.contact_details where kind = 'email' and kenex_meta.is_placeholder_email(value);

-- ── 6. Cron ──────────────────────────────────────────────────────────────────────────────────────────────────────
select cron.unschedule(jobid) from cron.job where jobname in ('kenex-chat-details', 'kenex-identity-orders');
select cron.schedule('kenex-chat-details', '*/3 * * * *', $c$select public.motor_call('analytics-jobs', '{"action":"chat_details"}'::jsonb, 120000)$c$);
select cron.schedule('kenex-identity-orders', '5,15,25,35,45,55 * * * *', $c$select public.motor_call('analytics-jobs', '{"action":"identity_orders","limit":300,"every_min":180}'::jsonb, 120000)$c$);

commit;
