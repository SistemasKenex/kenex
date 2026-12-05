-- 0019 · Last-message preview on conversations for the inbox list, maintained by the existing message trigger.
-- Only public messages count (private notes, kind 'note'/'event' are skipped). Preview = body with whitespace
-- collapsed, cut to 140 chars ('…' appended when cut); null when the message has no text (render by kind).

alter table public.conversations add column if not exists last_message_preview     text;
alter table public.conversations add column if not exists last_message_author_type text;
alter table public.conversations add column if not exists last_message_kind        text;
alter table public.conversations add column if not exists last_message_direction   text;

create or replace function app.message_preview(p_body text)
returns text
language sql immutable parallel safe
set search_path = ''
as $$
  select case
    when p_body is null or btrim(p_body) = '' then null
    when char_length(btrim(regexp_replace(p_body, '\s+', ' ', 'g'))) <= 140
      then btrim(regexp_replace(p_body, '\s+', ' ', 'g'))
    else left(btrim(regexp_replace(p_body, '\s+', ' ', 'g')), 139) || '…'
  end
$$;
grant execute on function app.message_preview(text) to authenticated, service_role;

create or replace function kenex_meta.messages_touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
         first_reply_at  = case when c.first_reply_at is null and new.direction = 'out'
                                     and new.author_type in ('ai','user')
                                then new.created_at else c.first_reply_at end
   where c.id = new.conversation_id;
  return null;
end $$;
