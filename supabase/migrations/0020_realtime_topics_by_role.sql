-- 0020 · Narrow the list-level Realtime topics so an agent never learns about conversations they cannot see.
-- Per message the database now broadcasts (private channels, events 'message.insert' | 'message.update'):
--   'conversation:<conversation_id>'  full message row        -> whoever can see the conversation
--   'inbox:<COUNTRY>'                  minimal payload          -> admins/supervisors of the country
--   'user:<assignee_user_id>'          minimal payload          -> that user (only when the conversation is assigned)
--   'queue:<queue_id>'                 minimal payload          -> queue members + admins/supervisors of its country
--                                                                  (only when the conversation is unassigned)

create or replace function app.can_watch_queue(p_queue_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    p_queue_id = any (app.my_queue_ids())
    or exists (select 1 from public.queues q where q.id = p_queue_id
                and app.has_role(q.country, array['admin','supervisor'])),
    false)
$$;
revoke all on function app.can_watch_queue(uuid) from public, anon;
grant execute on function app.can_watch_queue(uuid) to authenticated, service_role;

create or replace function kenex_meta.messages_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event    text := case when tg_op = 'INSERT' then 'message.insert' else 'message.update' end;
  v_min      jsonb;
  v_assignee uuid;
  v_queue    uuid;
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
      v_event, 'conversation:' || new.conversation_id::text, true);

    v_min := jsonb_build_object(
      'op', tg_op, 'id', new.id, 'conversation_id', new.conversation_id, 'created_at', new.created_at,
      'direction', new.direction, 'kind', new.kind, 'is_private', new.is_private);

    perform realtime.send(v_min, v_event, 'inbox:' || new.country, true);

    select c.assignee_user_id, c.queue_id into v_assignee, v_queue
      from public.conversations c where c.id = new.conversation_id;
    if v_assignee is not null then
      perform realtime.send(v_min, v_event, 'user:' || v_assignee::text, true);
    elsif v_queue is not null then
      perform realtime.send(v_min, v_event, 'queue:' || v_queue::text, true);
    end if;
  exception when others then
    raise warning 'kenex messages_broadcast failed: %', sqlerrm;
  end;
  return null;
end $$;

drop policy if exists kenex_realtime_receive on realtime.messages;
create policy kenex_realtime_receive on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and case split_part((select realtime.topic()), ':', 1)
          when 'conversation' then app.can_see_conversation(app.try_uuid(split_part((select realtime.topic()), ':', 2)))
          when 'inbox'        then app.has_role(split_part((select realtime.topic()), ':', 2), array['admin','supervisor'])
          when 'user'         then app.try_uuid(split_part((select realtime.topic()), ':', 2)) = (select auth.uid())
          when 'queue'        then app.can_watch_queue(app.try_uuid(split_part((select realtime.topic()), ':', 2)))
          else false
        end
  );
