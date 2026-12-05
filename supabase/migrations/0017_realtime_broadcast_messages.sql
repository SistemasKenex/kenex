-- 0017 · Realtime Broadcast for messages (postgres_changes does not deliver the partitioned `messages`).
-- Every INSERT/UPDATE on messages is broadcast from the database on PRIVATE channels:
--   topic 'conversation:<conversation_id>'  event 'message.insert' | 'message.update'  payload = full message row + op
--   topic 'inbox:<COUNTRY>'                 event 'message.insert' | 'message.update'  payload = minimal (ids, timestamps)
-- Subscribing is authorized by RLS on realtime.messages (conversation rule / country membership).

create or replace function app.try_uuid(p text)
returns uuid
language plpgsql immutable parallel safe
set search_path = ''
as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;
revoke all on function app.try_uuid(text) from public, anon;
grant execute on function app.try_uuid(text) to authenticated, service_role;

create or replace function kenex_meta.messages_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event text := case when tg_op = 'INSERT' then 'message.insert' else 'message.update' end;
begin
  begin
    perform realtime.send(
      jsonb_build_object(
        'op', tg_op,
        'id', new.id, 'conversation_id', new.conversation_id, 'country', new.country,
        'direction', new.direction, 'author_type', new.author_type, 'author_id', new.author_id,
        'kind', new.kind, 'is_private', new.is_private, 'body', new.body, 'payload', new.payload,
        'external_id', new.external_id, 'client_msg_id', new.client_msg_id,
        'delivery_status', new.delivery_status, 'ai_run_id', new.ai_run_id,
        'created_at', new.created_at),
      v_event,
      'conversation:' || new.conversation_id::text,
      true);
    perform realtime.send(
      jsonb_build_object(
        'op', tg_op,
        'id', new.id, 'conversation_id', new.conversation_id, 'created_at', new.created_at,
        'direction', new.direction, 'kind', new.kind, 'is_private', new.is_private),
      v_event,
      'inbox:' || new.country,
      true);
  exception when others then
    -- never break a message write because of Realtime
    raise warning 'kenex messages_broadcast failed: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists trg_messages_broadcast on public.messages;
create trigger trg_messages_broadcast after insert or update on public.messages
  for each row execute function kenex_meta.messages_broadcast();

-- Who may receive (join) private broadcast channels.
drop policy if exists kenex_realtime_receive on realtime.messages;
create policy kenex_realtime_receive on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (
      (split_part((select realtime.topic()), ':', 1) = 'conversation'
       and app.can_see_conversation(app.try_uuid(split_part((select realtime.topic()), ':', 2))))
      or
      (split_part((select realtime.topic()), ':', 1) = 'inbox'
       and app.has_country(split_part((select realtime.topic()), ':', 2)))
    )
  );
-- No INSERT policy: clients cannot broadcast on these topics; only the database (trigger) sends.
