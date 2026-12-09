-- 0494 · Gabriel, 9-dic-2026:
--   «en pedidos tienen que salir los que se les envió [el aviso]»
--   «hay muchas conversaciones de chat web, pero en el pedido ya tenemos los números: actualiza esas fichas de lead»
--   «en la ficha de lead otra pestaña llamada Variables con los campos de las variables de las plantillas»
--   «actualiza todo lo de la ventana de 24 horas: no se le puede escribir si ya pasó la ventana, solo la plantilla
--    aprobada; si responde se habilita nuevamente»
begin;

-- ── 1. Ventana de 24 h ─────────────────────────────────────────────────────────────────────────────────────────────
-- window_expires_at nunca se llenaba (las 44 conversaciones de WhatsApp lo tenían vacío y la web lo tomaba como abierta).
-- Ahora sale siempre de la última vez que escribió el cliente; sin mensaje del cliente, la ventana está cerrada.
create or replace function kenex_meta.set_service_window()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.channel_kind in ('whatsapp', 'instagram') then
    new.window_expires_at := new.last_inbound_at + interval '24 hours';
  end if;
  return new;
end $$;
drop trigger if exists trg_conversations_window on public.conversations;
create trigger trg_conversations_window before insert or update of last_inbound_at, channel_kind, window_expires_at on public.conversations
  for each row execute function kenex_meta.set_service_window();
set local kenex.skip_csat = 'on';
update public.conversations set window_expires_at = last_inbound_at + interval '24 hours'
 where channel_kind in ('whatsapp', 'instagram') and window_expires_at is distinct from last_inbound_at + interval '24 hours';

-- Guardia en la base: con la ventana cerrada solo sale una plantilla (cubre cualquier camino que encole un envío).
create or replace function public.motor_outbox_enqueue(p_conversation_id uuid, p_message_id uuid, p_message_created_at timestamptz,
                                                       p_channel_kind text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_channel_kind in ('whatsapp', 'instagram') and coalesce(p_payload->>'kind', '') <> 'template'
     and not exists (select 1 from public.conversations c where c.id = p_conversation_id and c.window_expires_at > now()) then
    raise exception 'La ventana de 24 h está cerrada: solo se puede enviar una plantilla aprobada' using errcode = 'P0001';
  end if;
  insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
  values (p_conversation_id, p_message_id, p_message_created_at, p_channel_kind, p_payload) returning id into v_id;
  return v_id;
end $$;

-- Una conversación cerrada donde se le mandó una plantilla (aviso de envío o asesor) en los últimos 15 días y sin nada
-- más nuevo: si el cliente responde, se reabre esa misma (meta.ts) en vez de abrir otra.
create or replace function public.motor_notice_conversation(p_contact_id uuid, p_inbox_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select c.id from public.conversations c
   where c.contact_id = p_contact_id and c.inbox_id = p_inbox_id and c.status = 'resolved'
     and exists (select 1 from public.messages m where m.conversation_id = c.id and m.direction = 'out' and m.kind = 'template'
                  and m.created_at > now() - interval '15 days')
     and not exists (select 1 from public.conversations c2 where c2.contact_id = p_contact_id and c2.inbox_id = p_inbox_id and c2.created_at > c.created_at)
   order by c.created_at desc limit 1
$$;

-- ── 2. Fichas de lead completadas con los datos del pedido ───────────────────────────────────────────────────────────
-- Solo llena lo vacío (teléfono, nombre, correo, cédula); nunca pisa lo que ya tiene la ficha. Si la conversación tiene
-- pedidos con teléfonos distintos, toma el del pedido más reciente.
create or replace function kenex_meta.fill_contact_from_orders(p_conversation_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare o record; v_contact uuid; v_doc text; n int;
begin
  select c.contact_id into v_contact from public.conversations c where c.id = p_conversation_id;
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
  update public.contacts ct set
     phone_e164 = coalesce(ct.phone_e164, case when o.phone_e164 ~ '^\+\d{10,15}$' then o.phone_e164 end),
     name       = coalesce(nullif(btrim(ct.name), ''), initcap(lower(o.customer_name))),
     email      = coalesce(nullif(btrim(ct.email), ''), case when o.email ~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then o.email end),
     doc_number = coalesce(ct.doc_number, v_doc),
     doc_last4  = coalesce(ct.doc_last4, right(v_doc, 4)),
     attrs      = ct.attrs || jsonb_build_object('filled_from_order_at', now())
   where ct.id = v_contact
     and ((ct.phone_e164 is null and o.phone_e164 ~ '^\+\d{10,15}$') or (nullif(btrim(ct.name), '') is null and o.customer_name is not null)
          or (nullif(btrim(ct.email), '') is null and o.email ~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$') or (ct.doc_number is null and v_doc is not null));
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function kenex_meta.fill_contact_from_orders(uuid) from public, anon, authenticated;

create or replace function kenex_meta.trg_fill_contact_from_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform kenex_meta.fill_contact_from_orders(new.conversation_id);
  return null;
exception when others then
  raise warning 'fill_contact_from_orders: %', sqlerrm;
  return null;
end $$;
drop trigger if exists trg_conversation_orders_fill_contact on public.conversation_orders;
create trigger trg_conversation_orders_fill_contact after insert on public.conversation_orders
  for each row execute function kenex_meta.trg_fill_contact_from_order();

-- las que ya existen
select count(*) filter (where kenex_meta.fill_contact_from_orders(x.conversation_id)) as fichas_completadas
  from (select distinct conversation_id from public.conversation_orders) x;

-- ── 3. Variables de plantillas en la ficha del lead ──────────────────────────────────────────────────────────────────
create table if not exists public.contact_template_vars (
  contact_id  uuid not null references public.contacts(id) on delete cascade,
  template_id uuid not null references public.wa_templates(id) on delete cascade,
  vars        jsonb not null default '{}'::jsonb,
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now(),
  primary key (contact_id, template_id)
);
alter table public.contact_template_vars enable row level security;
-- visible/editable para quien ve la ficha (RLS de contacts dentro del exists)
drop policy if exists ctv_select on public.contact_template_vars;
create policy ctv_select on public.contact_template_vars for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_id));
drop policy if exists ctv_insert on public.contact_template_vars;
create policy ctv_insert on public.contact_template_vars for insert to authenticated
  with check (exists (select 1 from public.contacts c where c.id = contact_id));
drop policy if exists ctv_update on public.contact_template_vars;
create policy ctv_update on public.contact_template_vars for update to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_id))
  with check (exists (select 1 from public.contacts c where c.id = contact_id));
grant select, insert, update on public.contact_template_vars to authenticated;

-- el aviso de envío deja sus valores en la ficha (orden, agencia, guía)
create or replace function kenex_meta.trg_notice_vars_to_contact()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.contact_id is not null and new.template_id is not null and new.sent_at is not null and new.order_key not like 'test:%' then
    insert into public.contact_template_vars (contact_id, template_id, vars) values (new.contact_id, new.template_id, new.variables)
    on conflict (contact_id, template_id) do update set vars = excluded.vars, updated_at = now(), updated_by = null;
  end if;
  return null;
end $$;
drop trigger if exists trg_order_notifications_vars on public.order_notifications;
create trigger trg_order_notifications_vars after insert or update of sent_at, contact_id on public.order_notifications
  for each row execute function kenex_meta.trg_notice_vars_to_contact();

-- ── 4. Pedidos: aviso de envío por pedido ────────────────────────────────────────────────────────────────────────────
drop function if exists public.orders_queue(text, text, text, text, text, integer);
create function public.orders_queue(p_country text default 'VE', p_stage text default null, p_brand text default null,
                                    p_channel text default null, p_q text default null, p_limit integer default 300)
returns table(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
              customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
              odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
              agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
              shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text,
              assignee_name text, synced_at timestamptz,
              notice_status text, notice_at timestamptz, notice_guide text, notice_conversation_id uuid, notice_replied boolean)
language plpgsql stable security definer set search_path = '' as $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with o as (
    select q.* from public.order_queue q
     where q.country = p_country
       and (case
              when p_stage is null then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since < now() - interval '7 days'
              when p_stage in ('missing','draft','confirmed','preparing') then q.stage = p_stage and q.stage_since >= now() - interval '7 days'
              when p_stage = 'all' then true
              when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
              else q.stage = p_stage end)
       and (p_brand is null or q.brand = p_brand)
       and (p_channel is null or q.channel = p_channel)
       and (qq is null
            or upper(q.odoo_name) = upper(replace(qq, ' ', '')) or upper(q.client_ref) = upper(regexp_replace(qq, '[\s#-]', '', 'g'))
            or (digits is not null and length(digits) >= 6 and (q.cashea_order_id::text = digits or q.cashea_ref like digits || '%'
                 or regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(digits, 10)
                 or regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = digits
                 or q.tracking_code ilike '%' || digits || '%'))
            or app.norm_text(q.customer_name) like '%' || app.norm_text(qq) || '%'
            or q.email ilike '%' || qq || '%')
     order by q.urgent desc, q.stage_since asc
     limit least(greatest(coalesce(p_limit, 300), 1), 1000)
  )
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number::bigint, cv.status, pr.full_name, o.synced_at,
         nt.status, coalesce(nt.sent_at, nt.created_at), nt.variables->>'3', nt.conversation_id, nt.replied_at is not null
    from o
    left join lateral (
      select c.id, c.number, c.status, c.assignee_user_id
        from public.conversations c
       where c.id in (
               select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
               union
               select co.conversation_id from public.conversation_orders co
                where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
               union
               select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
       order by c.last_message_at desc nulls last
       limit 1
    ) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
    left join public.order_notifications nt on nt.order_key = o.key
   order by o.urgent desc, o.stage_since asc;
end $function$;
revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated;

commit;

-- 9-dic, después de la prueba: el autocompletado no toca conversaciones de prueba (la prueba del aviso ligó un pedido real
-- a la conversación de Gabriel y copió correo y cédula del cliente; se limpió a mano).
create or replace function kenex_meta.trg_fill_contact_from_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.conversations c where c.id = new.conversation_id and 'test' = any(c.labels)) then return null; end if;
  perform kenex_meta.fill_contact_from_orders(new.conversation_id);
  return null;
exception when others then
  raise warning 'fill_contact_from_orders: %', sqlerrm;
  return null;
end $$;
