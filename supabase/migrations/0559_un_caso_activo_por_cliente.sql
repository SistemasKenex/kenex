-- 0559: one active conversation per customer and inbox (PEN-15679, «un solo hilo por cliente").
-- Since 9-dic, messages that arrive together (several webhooks at the same time) each looked for an open conversation,
-- found none and created their own: 143 duplicates in two days (up to 7 for one customer, same second). The lookup in the
-- edge functions is select-then-insert, so the guarantee belongs to the database:
--  * a BEFORE INSERT trigger serializes inserts per (contact, inbox) with a transaction advisory lock and refuses a second
--    active conversation (unique_violation); the callers read the existing one back.
--  * the active duplicates that already exist are merged into one conversation per customer and inbox: messages and
--    media move to the conversation that keeps the case (the one a person answered, else the assigned one, else the latest
--    activity); the others are resolved quietly (no survey) with a private event explaining the merge.

create or replace function kenex_meta.one_active_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'resolved' or new.contact_id is null or new.inbox_id is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('active_conv:' || new.contact_id::text || ':' || new.inbox_id::text, 0));
  if exists (select 1 from public.conversations c
              where c.contact_id = new.contact_id and c.inbox_id = new.inbox_id and c.status <> 'resolved') then
    raise exception 'active conversation already exists for this contact and inbox' using errcode = 'unique_violation';
  end if;
  return new;
end $$;
revoke all on function kenex_meta.one_active_conversation() from public, anon, authenticated;

drop trigger if exists trg_conversations_one_active on public.conversations;
create trigger trg_conversations_one_active
  before insert on public.conversations
  for each row execute function kenex_meta.one_active_conversation();

-- Merge the duplicates that already exist.
do $$
declare
  g record;
  v_keep uuid;
  v_keep_number bigint;
  v_dups uuid[];
  v_numbers text;
  v_last record;
begin
  for g in
    select contact_id, inbox_id from public.conversations
     where status <> 'resolved' and contact_id is not null and inbox_id is not null
     group by 1, 2 having count(*) > 1
  loop
    select c.id, c.number into v_keep, v_keep_number from public.conversations c
     where c.contact_id = g.contact_id and c.inbox_id = g.inbox_id and c.status <> 'resolved'
     order by (c.human_replied_at is not null) desc, (c.assignee_user_id is not null) desc,
              c.last_message_at desc nulls last, c.created_at
     limit 1;
    select array_agg(c.id), string_agg('#' || c.number, ', ' order by c.number) into v_dups, v_numbers
      from public.conversations c
     where c.contact_id = g.contact_id and c.inbox_id = g.inbox_id and c.status <> 'resolved' and c.id <> v_keep;

    update public.messages set conversation_id = v_keep where conversation_id = any (v_dups);
    update public.media set conversation_id = v_keep where conversation_id = any (v_dups);

    -- the 24 h window and the list preview come from the merged history
    select m.body, m.author_type, m.kind, m.direction, m.created_at into v_last from public.messages m
     where m.conversation_id = v_keep and not m.is_private and m.kind not in ('note', 'event')
     order by m.created_at desc limit 1;
    update public.conversations k
       set last_message_at = coalesce(v_last.created_at, k.last_message_at),
           last_message_preview = coalesce(app.message_preview(v_last.body), k.last_message_preview),
           last_message_author_type = coalesce(v_last.author_type, k.last_message_author_type),
           last_message_kind = coalesce(v_last.kind, k.last_message_kind),
           last_message_direction = coalesce(v_last.direction, k.last_message_direction),
           last_inbound_at = (select max(x) from unnest(array[k.last_inbound_at] ||
                               array(select d.last_inbound_at from public.conversations d where d.id = any (v_dups))) x),
           last_meta_inbound_at = (select max(x) from unnest(array[k.last_meta_inbound_at] ||
                               array(select d.last_meta_inbound_at from public.conversations d where d.id = any (v_dups))) x)
     where k.id = v_keep;

    update public.conversations
       set status = 'resolved', resolved_at = now(), snoozed_until = null,
           summary = 'Duplicada: unida a la conversación #' || v_keep_number
     where id = any (v_dups);
    -- a merged duplicate is not a closed case: no survey for it
    delete from public.csat_surveys where conversation_id = any (v_dups) and sent_at is null;

    insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
    select v_keep, k.country, 'out', 'system', 'event', true,
           'Se unieron en esta conversación otras conversaciones del mismo cliente creadas por error al mismo tiempo (' || v_numbers || ').',
           jsonb_build_object('type', 'merge_duplicates', 'merged', to_jsonb(v_dups))
      from public.conversations k where k.id = v_keep;
  end loop;
end $$;
