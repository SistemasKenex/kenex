-- 0548 · Quoted replies and reactions, like WhatsApp (Kenex, 10-dic-2026). A customer who answers a specific message
-- («Este es el número de orden» quoting «254537820») came in as a loose text: meta-webhook dropped message.context and
-- every reaction (1.462 replies and 423 reactions in 7 days). Now:
--   · messages.payload.reply_to = snapshot of the quoted message {wamid, id, at, author, name, kind, text}, so the inbox
--     and Nova show what the message answers without another query (motor_reply_ref, service_role only).
--   · messages.payload.reactions.customer = the customer's emoji on that message (motor_message_reaction; '' removes it).
--   · Advisors reply quoting a message: send-message stores the same snapshot and the outbox sends context.message_id.
--   · Backfill of the last 35 days from the raw webhooks.
begin;

-- snapshot of the quoted message; only messages of the same contact (a quote may point to an earlier conversation)
create or replace function public.motor_reply_ref(p_conversation_id uuid, p_wamid text)
returns jsonb
language sql
stable
security invoker
set search_path to ''
as $$
  select coalesce(
    (select jsonb_build_object(
              'wamid', p_wamid, 'id', m.id, 'at', m.created_at,
              'author', case when m.direction = 'in' then 'customer' else m.author_type end,
              'name', case when m.direction = 'in' then ct.name
                           when m.author_type = 'user' then coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1))
                      end,
              'kind', m.kind,
              'text', left(coalesce(nullif(btrim(m.body), ''), ''), 240))
       from public.conversations c
       join public.conversations c2 on c2.contact_id = c.contact_id
       join public.messages m on m.conversation_id = c2.id and m.external_id = p_wamid
       left join public.contacts ct on ct.id = c.contact_id
       left join public.profiles p on p.id = m.author_id
      where c.id = p_conversation_id
      order by m.created_at desc
      limit 1),
    jsonb_build_object('wamid', p_wamid));
$$;
revoke all on function public.motor_reply_ref(uuid, text) from public, anon, authenticated;
grant execute on function public.motor_reply_ref(uuid, text) to service_role;

create or replace function public.motor_message_reaction(p_wamid text, p_emoji text)
returns void
language sql
security invoker
set search_path to ''
as $$
  update public.messages
     set payload = case when coalesce(p_emoji, '') = ''
                        then coalesce(payload, '{}'::jsonb) #- '{reactions,customer}'
                        else jsonb_set(coalesce(payload, '{}'::jsonb) || jsonb_build_object('reactions', coalesce(payload->'reactions', '{}'::jsonb)),
                                       '{reactions,customer}', to_jsonb(left(p_emoji, 16)))
                   end
   where external_id = p_wamid
     and created_at > now() - interval '60 days';
$$;
revoke all on function public.motor_message_reaction(text, text) from public, anon, authenticated;
grant execute on function public.motor_message_reaction(text, text) to service_role;

-- backfill: replies
with q as (
  select distinct on (m->>'id') m->>'id' as wamid, m->'context'->>'id' as ctx
    from kenex_motor.webhook_events e,
         lateral jsonb_array_elements(e.body->'entry') en,
         lateral jsonb_array_elements(en->'changes') ch,
         lateral jsonb_array_elements(ch->'value'->'messages') m
   where e.created_at > now() - interval '35 days'
     and m->>'type' <> 'reaction' and m->'context'->>'id' is not null
   order by m->>'id', e.created_at
)
update public.messages t
   set payload = coalesce(t.payload, '{}'::jsonb) || jsonb_build_object('reply_to', public.motor_reply_ref(t.conversation_id, q.ctx))
  from q
 where t.external_id = q.wamid
   and t.direction = 'in'
   and t.created_at > now() - interval '36 days'
   and not (coalesce(t.payload, '{}'::jsonb) ? 'reply_to');

-- backfill: reactions (the last one of each message wins; an empty emoji removed it)
with r as (
  select distinct on (m->'reaction'->>'message_id') m->'reaction'->>'message_id' as wamid, coalesce(m->'reaction'->>'emoji', '') as emoji
    from kenex_motor.webhook_events e,
         lateral jsonb_array_elements(e.body->'entry') en,
         lateral jsonb_array_elements(en->'changes') ch,
         lateral jsonb_array_elements(ch->'value'->'messages') m
   where e.created_at > now() - interval '35 days'
     and m->>'type' = 'reaction'
   order by m->'reaction'->>'message_id', (m->>'timestamp')::bigint desc, e.created_at desc
)
select public.motor_message_reaction(r.wamid, r.emoji) from r where r.emoji <> '';

commit;
