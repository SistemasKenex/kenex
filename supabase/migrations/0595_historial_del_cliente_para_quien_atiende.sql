-- 0595 · The advisor who attends a chat reads the customer's earlier cases (Andrés, PEN-15846, 21-dic-2026; conv. 18868):
-- «No deja consultar el historial de lo que señala el cliente». The customer quoted messages of a case that belonged to
-- another advisor, so whoever had the new one could not read them.
-- Read only and narrow: while the person holds an open conversation, the EARLIER cases of the same customer, country and
-- brand, once that customer has written in it (creating an empty chat for someone does not open their history). What was
-- said with the customer, its files and the list of cases; internal notes and events stay with who sees the case.
-- conversations keeps its policy (inbox lists, counts and every write
-- check do not change), and the access ends when the chat is closed or passed on.

begin;
-- the policies lock messages for an instant: give up instead of queueing the whole inbox behind a long query
set local lock_timeout = '5s';

create or replace function app.held_history_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select distinct old.id
    from public.conversations mine
    join public.conversations old on old.contact_id = mine.contact_id and old.id <> mine.id
                                 and old.country = mine.country and old.brand is not distinct from mine.brand
                                 and old.created_at < mine.created_at
   where auth.uid() is not null
     and mine.assignee_user_id = auth.uid() and mine.status in ('open', 'pending', 'snoozed')
     and app.can(mine.country, 'conversaciones', 'view') and app.brand_ok(mine.country, mine.brand)
     -- only the channels write inbound messages: nobody can fake this from the app
     and exists (select 1 from public.messages i where i.conversation_id = mine.id and i.direction = 'in')
$$;
revoke all on function app.held_history_ids() from public, anon;
grant execute on function app.held_history_ids() to authenticated, service_role;

-- same expressions as before plus the history (the set is computed once per query)
alter policy messages_select on public.messages using (
  (country = any ((select app.countries_see_all())::text[]))
  or app.can_see_conversation_with((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), conversation_id)
  or (not is_private and kind <> 'note' and conversation_id in (select app.held_history_ids())));
alter policy media_select on public.media using (
  (country = any ((select app.countries_see_all())::text[]))
  or app.can_see_conversation_with((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), conversation_id)
  -- its message must be readable too: files of internal notes stay out
  or (conversation_id in (select app.held_history_ids()) and exists (select 1 from public.messages m where m.id = media.message_id)));

CREATE OR REPLACE FUNCTION app.can_read_media(p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  p1 text := split_part(p_name, '/', 1);
  v_conv text;
begin
  v_conv := case p1 when 'inbox' then split_part(p_name, '/', 3)
                    when 'webchat' then split_part(p_name, '/', 2)
                    when 'whatsapp' then split_part(p_name, '/', 2)
                    else null end;
  if v_conv ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app.can_see_conversation(v_conv::uuid) or (v_conv::uuid in (select app.held_history_ids())
      and not exists (select 1 from public.media md join public.messages m on m.id = md.message_id
                       where md.conversation_id = v_conv::uuid and md.storage_path = p_name and (m.is_private or m.kind = 'note')));
  end if;
  -- any other path in the media bucket: people who see the whole country's conversations
  return app.is_platform_admin() or cardinality(app.countries_can('conversaciones', 'see_others')) > 0;
end $function$;

-- cases of a customer the caller may read: the ones of their inbox plus the history above
create or replace function public.contact_cases(p_contact_id uuid)
returns table (id uuid, number bigint, status text, created_at timestamptz, last_message_at timestamptz, channel_kind text,
               intent text, summary text, assignee_user_id uuid, handled_by text, handoff_reason text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.number::bigint, c.status, c.created_at, c.last_message_at, c.channel_kind, c.intent, c.summary, c.assignee_user_id, c.handled_by,
         (select h.reason from public.handoffs h where h.conversation_id = c.id order by h.created_at desc limit 1)
    from public.conversations c
   where auth.uid() is not null and c.contact_id = p_contact_id
     and ((app.can_see_conversation(c.id) and app.brand_ok(c.country, c.brand)) or c.id in (select app.held_history_ids()))
   order by c.created_at desc
   limit 100
$$;
revoke all on function public.contact_cases(uuid) from public, anon;
grant execute on function public.contact_cases(uuid) to authenticated;

commit;
