-- 0507 · Una conversación por cliente y marca aunque escriba por varios canales (Gabriel, 9-dic-2026: «si tiene varios
-- canales, que salga en el mismo chat, en la misma conversación y se pueda ver que en algún momento se escribió por un
-- lado y en otro momento por otro lado; que salga por la última o se elija escribirle por WhatsApp»).
--   · cada mensaje guarda su canal (messages.channel_kind, sellado al insertar con el canal vigente de la conversación);
--   · conversation_channels: por qué canales (y bandejas) ha pasado la conversación;
--   · la conversación responde por el canal que el cliente usó por última vez (inbox_id/channel_kind cambian con él);
--     el asesor puede elegir otro de los usados (send-message «via»);
--   · la ventana de 24 h de WhatsApp/Instagram cuenta solo los mensajes del cliente por esos canales;
--   · las 15 parejas que ya estaban duplicadas (chat web + WhatsApp abiertas, mismo contacto y marca) se unen en la más reciente.
begin;

alter table public.messages add column if not exists channel_kind text;
alter table public.conversations add column if not exists last_meta_inbound_at timestamptz;
update public.conversations set last_meta_inbound_at = last_inbound_at
 where channel_kind in ('whatsapp', 'instagram') and last_meta_inbound_at is null and last_inbound_at is not null;

create table if not exists public.conversation_channels (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  channel_kind    text not null,
  inbox_id        uuid not null references public.inboxes(id),
  first_at        timestamptz not null default now(),
  last_at         timestamptz not null default now(),
  primary key (conversation_id, channel_kind)
);
alter table public.conversation_channels enable row level security;
drop policy if exists conversation_channels_select on public.conversation_channels;
create policy conversation_channels_select on public.conversation_channels for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id
                  and (c.country = any (app.countries_see_all()) or app.can_see_conversation(c.id))));
grant select on public.conversation_channels to authenticated;
insert into public.conversation_channels (conversation_id, channel_kind, inbox_id, first_at, last_at)
select id, channel_kind, inbox_id, created_at, coalesce(last_message_at, created_at) from public.conversations where inbox_id is not null
on conflict do nothing;

-- stamp the channel on every new message
create or replace function kenex_meta.messages_stamp_channel()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.channel_kind is null then
    select c.channel_kind into new.channel_kind from public.conversations c where c.id = new.conversation_id;
  end if;
  return new;
end $$;
drop trigger if exists trg_messages_stamp_channel on public.messages;
create trigger trg_messages_stamp_channel before insert on public.messages for each row execute function kenex_meta.messages_stamp_channel();

-- the 24 h window of WhatsApp/Instagram counts only what the customer wrote there
create or replace function kenex_meta.messages_touch_conversation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.is_private or new.kind in ('note','event') then
    return null;
  end if;
  update public.conversations c
     set last_message_preview     = case when c.last_message_at is null or new.created_at >= c.last_message_at
                                         then app.message_preview(new.body) else c.last_message_preview end,
         last_message_author_type = case when c.last_message_at is null or new.created_at >= c.last_message_at
                                         then new.author_type else c.last_message_author_type end,
         last_message_kind        = case when c.last_message_at is null or new.created_at >= c.last_message_at
                                         then new.kind else c.last_message_kind end,
         last_message_direction   = case when c.last_message_at is null or new.created_at >= c.last_message_at
                                         then new.direction else c.last_message_direction end,
         last_message_at = greatest(coalesce(c.last_message_at, new.created_at), new.created_at),
         last_inbound_at = case when new.direction = 'in' and new.author_type = 'contact'
                                then greatest(coalesce(c.last_inbound_at, new.created_at), new.created_at)
                                else c.last_inbound_at end,
         last_meta_inbound_at = case when new.direction = 'in' and new.author_type = 'contact' and coalesce(new.channel_kind, c.channel_kind) in ('whatsapp', 'instagram')
                                then greatest(coalesce(c.last_meta_inbound_at, new.created_at), new.created_at)
                                else c.last_meta_inbound_at end,
         first_reply_at  = case when c.first_reply_at is null and new.direction = 'out'
                                     and new.author_type in ('ai','user')
                                then new.created_at else c.first_reply_at end
   where c.id = new.conversation_id;
  return null;
end $$;

create or replace function kenex_meta.set_service_window()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.channel_kind in ('whatsapp', 'instagram') then
    new.window_expires_at := new.last_meta_inbound_at + interval '24 hours';
  else
    new.window_expires_at := null;
  end if;
  return new;
end $$;

-- the conversation now answers through another channel (the customer wrote there, or the advisor chose it)
create or replace function public.motor_conversation_use_channel(p_conversation_id uuid, p_inbox_id uuid, p_channel_kind text, p_reason text default 'inbound')
returns boolean language plpgsql security definer set search_path = '' as $$
declare c public.conversations; v_lbl text;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if c.id is null then return false; end if;
  insert into public.conversation_channels (conversation_id, channel_kind, inbox_id) values (c.id, c.channel_kind, c.inbox_id)
  on conflict (conversation_id, channel_kind) do nothing;
  insert into public.conversation_channels (conversation_id, channel_kind, inbox_id) values (c.id, p_channel_kind, p_inbox_id)
  on conflict (conversation_id, channel_kind) do update set inbox_id = excluded.inbox_id, last_at = now();
  if c.inbox_id = p_inbox_id and c.channel_kind = p_channel_kind then return false; end if;
  -- messages written before the trigger existed keep the channel they came through
  update public.messages set channel_kind = c.channel_kind where conversation_id = c.id and channel_kind is null;
  update public.conversations set inbox_id = p_inbox_id, channel_kind = p_channel_kind where id = c.id;
  v_lbl := case p_channel_kind when 'whatsapp' then 'WhatsApp' when 'instagram' then 'Instagram' else 'el chat web' end;
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload, channel_kind)
  values (c.id, c.country, 'out', 'system', 'event', true,
          case when p_reason = 'inbound' then 'El cliente ahora escribe por ' || v_lbl || ': las respuestas salen por ahí'
               else 'Las respuestas salen ahora por ' || v_lbl end,
          jsonb_build_object('type', 'channel_switch', 'from', c.channel_kind, 'to', p_channel_kind, 'reason', p_reason), p_channel_kind);
  return true;
end $$;

-- the open conversation of a contact in a brand, whatever the channel (most recent first)
create or replace function public.motor_contact_open_conversation(p_contact_id uuid, p_brand text, p_country text)
returns uuid language sql stable security definer set search_path = '' as $$
  select c.id from public.conversations c
   where c.contact_id = p_contact_id and c.country = p_country and c.brand is not distinct from p_brand and c.status <> 'resolved'
   order by coalesce(c.last_message_at, c.created_at) desc limit 1
$$;

-- web chat: the session's conversation answers through the web chat again when the customer writes there
create or replace function public.motor_webchat_use_channel(p_token_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_conv uuid; v_inbox uuid;
begin
  select s.conversation_id into v_conv from public.webchat_sessions s where s.token_hash = p_token_hash;
  if v_conv is null then return; end if;
  if (select channel_kind from public.conversations where id = v_conv) = 'webchat' then return; end if;
  select inbox_id into v_inbox from public.conversation_channels where conversation_id = v_conv and channel_kind = 'webchat';
  if v_inbox is null then return; end if;
  perform public.motor_conversation_use_channel(v_conv, v_inbox, 'webchat', 'inbound');
end $$;

-- the advisor picks the channel (send-message «via»): only channels this conversation already used, and the caller must see it
create or replace function public.conversation_use_channel(p_conversation_id uuid, p_channel_kind text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_inbox uuid;
begin
  if not app.can_see_conversation(p_conversation_id) and not exists (
       select 1 from public.conversations c where c.id = p_conversation_id and c.country = any (app.countries_see_all())) then
    raise exception 'No tienes acceso a esta conversación' using errcode = '42501';
  end if;
  select inbox_id into v_inbox from public.conversation_channels where conversation_id = p_conversation_id and channel_kind = p_channel_kind;
  if v_inbox is null then raise exception 'Este cliente no ha escrito por ese canal' using errcode = '22023'; end if;
  return public.motor_conversation_use_channel(p_conversation_id, v_inbox, p_channel_kind, 'advisor');
end $$;

-- one conversation absorbs another of the same customer and brand (the duplicates of before this migration)
create or replace function kenex_meta.merge_conversation_into(p_from uuid, p_into uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare f public.conversations; t public.conversations; v_n_from bigint; v_n_into bigint;
begin
  select * into f from public.conversations where id = p_from for update;
  select * into t from public.conversations where id = p_into for update;
  if f.id is null or t.id is null or f.id = t.id then return; end if;
  update public.messages set channel_kind = f.channel_kind where conversation_id = f.id and channel_kind is null;
  update public.messages set channel_kind = t.channel_kind where conversation_id = t.id and channel_kind is null;
  update public.messages set conversation_id = t.id where conversation_id = f.id;
  update public.media set conversation_id = t.id where conversation_id = f.id;
  insert into public.conversation_orders (conversation_id, ref, odoo_order_id, summary, linked_by, linked_at, source)
  select t.id, o.ref, o.odoo_order_id, o.summary, o.linked_by, o.linked_at, o.source from public.conversation_orders o where o.conversation_id = f.id
  on conflict do nothing;
  update public.webchat_sessions set conversation_id = t.id where conversation_id = f.id;
  insert into public.conversation_channels (conversation_id, channel_kind, inbox_id, first_at, last_at)
  select t.id, x.channel_kind, x.inbox_id, x.first_at, x.last_at from public.conversation_channels x where x.conversation_id = f.id
  on conflict (conversation_id, channel_kind) do nothing;
  update public.conversations set
    assignee_user_id = coalesce(t.assignee_user_id, f.assignee_user_id),
    labels = (select coalesce(array_agg(distinct l), '{}') from unnest(coalesce(t.labels, '{}') || coalesce(f.labels, '{}')) l),
    last_inbound_at = greatest(t.last_inbound_at, f.last_inbound_at),
    last_meta_inbound_at = greatest(t.last_meta_inbound_at, f.last_meta_inbound_at),
    first_reply_at = least(t.first_reply_at, f.first_reply_at),
    created_at = least(t.created_at, f.created_at)
  where id = t.id;
  select number into v_n_from from public.conversations where id = f.id;
  select number into v_n_into from public.conversations where id = t.id;
  perform set_config('kenex.skip_csat', 'on', true);
  update public.conversations set status = 'resolved', resolved_at = now(), handled_by = 'human',
         summary = left(coalesce(summary || ' · ', '') || 'Unida a la conversación #' || v_n_into, 2000)
   where id = f.id;
  perform set_config('kenex.skip_csat', 'off', true);
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload, channel_kind)
  values (t.id, t.country, 'out', 'system', 'event', true,
          'Se unió aquí la conversación #' || v_n_from || ' del mismo cliente (' ||
            case f.channel_kind when 'webchat' then 'chat web' when 'whatsapp' then 'WhatsApp' else f.channel_kind end || ')',
          jsonb_build_object('type', 'merge', 'from', f.id, 'from_number', v_n_from), t.channel_kind),
         (f.id, f.country, 'out', 'system', 'event', true, 'Unida a la conversación #' || v_n_into || ': sigue allá',
          jsonb_build_object('type', 'merged_into', 'into', t.id, 'into_number', v_n_into), f.channel_kind);
end $$;

revoke all on function public.motor_conversation_use_channel(uuid, uuid, text, text), public.motor_contact_open_conversation(uuid, text, text),
  public.motor_webchat_use_channel(text), kenex_meta.merge_conversation_into(uuid, uuid) from public, anon, authenticated;
grant execute on function public.motor_conversation_use_channel(uuid, uuid, text, text), public.motor_contact_open_conversation(uuid, text, text),
  public.motor_webchat_use_channel(text) to service_role;
grant execute on function public.conversation_use_channel(uuid, text) to authenticated;

-- the duplicates that exist today: the most recent absorbs the older ones
do $$
declare g record; v_into uuid; v_from uuid;
begin
  for g in select contact_id, brand, country from public.conversations where status <> 'resolved'
            group by 1, 2, 3 having count(distinct channel_kind) > 1 loop
    select id into v_into from public.conversations
     where contact_id = g.contact_id and brand is not distinct from g.brand and country = g.country and status <> 'resolved'
     order by coalesce(last_message_at, created_at) desc limit 1;
    for v_from in select id from public.conversations
                   where contact_id = g.contact_id and brand is not distinct from g.brand and country = g.country and status <> 'resolved' and id <> v_into
                     and channel_kind <> (select channel_kind from public.conversations where id = v_into) loop
      perform kenex_meta.merge_conversation_into(v_from, v_into);
    end loop;
  end loop;
end $$;

commit;
