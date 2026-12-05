-- 0102 · Webhook store RPCs (kenex_motor is not exposed by PostgREST) and welcome message handling:
-- the welcome is returned by `start` and marked payload.welcome so `poll` does not return it twice.

create or replace function public.motor_webhook_store(p_source text, p_body jsonb)
returns uuid
language sql volatile security definer set search_path = '' as $$
  insert into kenex_motor.webhook_events (source, body) values (p_source, p_body) returning id;
$$;

create or replace function public.motor_webhook_pending(p_limit int default 20)
returns table (id uuid, body jsonb)
language sql volatile security definer set search_path = '' as $$
  select e.id, e.body from kenex_motor.webhook_events e
   where e.processed_at is null and (e.error is null or e.created_at > now() - interval '1 hour')
   order by e.created_at limit greatest(1, least(p_limit, 100));
$$;

create or replace function public.motor_webhook_done(p_id uuid, p_error text default null)
returns void
language sql volatile security definer set search_path = '' as $$
  update kenex_motor.webhook_events
     set processed_at = case when p_error is null then now() end, error = p_error
   where id = p_id;
$$;

create or replace function public.motor_webchat_poll(p_token_hash text, p_after text default null, p_limit int default 50)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_s jsonb := public.motor_webchat_session(p_token_hash);
  v_conv uuid;
  v_after timestamptz;
  v_msgs jsonb;
  v_typing boolean;
begin
  if v_s ? 'error' then return v_s; end if;
  v_conv := (v_s->>'conversation_id')::uuid;
  if p_after is null or p_after = '' then
    v_after := '-infinity';
  elsif p_after ~ '^[0-9a-f-]{36}$' then
    select created_at into v_after from public.messages where conversation_id = v_conv and id = p_after::uuid;
    v_after := coalesce(v_after, '-infinity');
  else
    v_after := p_after::timestamptz;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'direction', m.direction, 'author_type', m.author_type, 'kind', m.kind,
           'body', m.body, 'payload', m.payload, 'created_at', m.created_at, 'client_msg_id', m.client_msg_id) order by m.created_at, m.id), '[]'::jsonb)
    into v_msgs
    from (select * from public.messages
           where conversation_id = v_conv and created_at > v_after and not is_private and kind not in ('note','event')
             and not coalesce((payload->>'welcome')::boolean, false)
           order by created_at, id limit greatest(1, least(p_limit, 200))) m;
  select (c.handled_by = 'ai' and not c.ai_paused and (c.agent_due_at is not null or c.agent_lock_until > now()))
    into v_typing from public.conversations c where c.id = v_conv;
  return jsonb_build_object('conversation_id', v_conv, 'messages', v_msgs, 'typing', coalesce(v_typing, false));
end $$;

-- mark the welcome message (start inserts it with author_type system)
create or replace function kenex_motor.mark_welcome() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.author_type = 'system' and new.direction = 'out' and new.kind = 'text' and new.payload is null
     and not exists (select 1 from public.messages m where m.conversation_id = new.conversation_id limit 1) then
    new.payload := '{"welcome": true}'::jsonb;
  end if;
  return new;
end $$;
drop trigger if exists messages_mark_welcome on public.messages;
create trigger messages_mark_welcome before insert on public.messages
  for each row when (new.author_type = 'system') execute function kenex_motor.mark_welcome();

create or replace function public.motor_outbox_enqueue(p_conversation_id uuid, p_message_id uuid, p_message_created_at timestamptz,
                                                     p_channel_kind text, p_payload jsonb)
returns uuid
language sql volatile security definer set search_path = '' as $$
  insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
  values (p_conversation_id, p_message_id, p_message_created_at, p_channel_kind, p_payload) returning id;
$$;

do $$
declare f text;
begin
  foreach f in array array['motor_webhook_store(text,jsonb)', 'motor_webhook_pending(int)', 'motor_webhook_done(uuid,text)', 'motor_webchat_poll(text,text,int)',
                           'motor_outbox_enqueue(uuid,uuid,timestamptz,text,jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
