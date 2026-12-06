-- 0449 · Satisfaction survey: wait until the conversation goes quiet (Gabriel, 6-dic-2026).
-- Found in production before turning the cron on: Nova moves the conversation to «Respondida» (a closing stage) after
-- its first reply, while the customer keeps writing (conversation 1158). With 0448 the survey would land 10 minutes
-- after that first answer, in the middle of the chat. Now:
--   * csat_dispatch sends only when the conversation is still closed AND nobody has written for csat_delay_minutes
--     (customer or team); if there was activity it moves due_at to last activity + delay instead of sending.
--   * csat_on_close revives a survey that was cancelled because the conversation reopened, when it closes again
--     (still one survey per conversation).
--   * csat_dispatch re-reads the test label when sending (the survey is often created at Nova's first answer, before
--     someone labels the conversation as a test).
--   * A customer who answers the survey in the chat with just a number ("9", "10/10", "8, muy bien") within 24 h gets
--     that score recorded (trigger on messages; anything after the number becomes the comment). Common on WhatsApp.

create or replace function kenex_meta.csat_on_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_close text;
  v_kind text;
  v_key text;
  v_name text;
  v_delay int;
begin
  if new.status = 'resolved' and old.status is distinct from 'resolved' then
    v_close := 'resolved';
  end if;
  if new.stage_id is not null then
    select s.kind, s.key, s.name into v_kind, v_key, v_name from public.pipeline_stages s where s.id = new.stage_id;
    if new.stage_id is distinct from old.stage_id and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;
    elsif v_close is not null and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;  -- resolved while already in a closing stage: keep the stage's kind (won/lost) for the analytics
    end if;
  end if;
  if v_close is null then return null; end if;
  if new.last_inbound_at is null then return null; end if;               -- the customer never wrote
  if new.channel_kind not in ('webchat', 'whatsapp', 'instagram') then return null; end if;
  -- one survey per conversation; a survey cancelled because the conversation reopened comes back when it closes again
  if exists (select 1 from public.csat_surveys x where x.conversation_id = new.id and x.status <> 'cancelled') then return null; end if;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_delay_minutes'), 10) into v_delay;
  insert into public.csat_surveys (conversation_id, country, brand, channel_kind, contact_id, assignee_user_id, handled_by,
                                   close_kind, stage_key, stage_name, due_at, is_test)
  values (new.id, new.country, new.brand, new.channel_kind, new.contact_id, new.assignee_user_id, new.handled_by,
          v_close, v_key, v_name, now() + make_interval(mins => greatest(v_delay, 0)), coalesce('test' = any(new.labels), false))
  on conflict (conversation_id) do update
     set status = 'pending', skip_reason = null, due_at = excluded.due_at, close_kind = excluded.close_kind,
         stage_key = excluded.stage_key, stage_name = excluded.stage_name, contact_id = excluded.contact_id,
         assignee_user_id = excluded.assignee_user_id, handled_by = excluded.handled_by, is_test = excluded.is_test
   where public.csat_surveys.status = 'cancelled';
  return null;
end $$;

create or replace function public.csat_dispatch(p_limit int default 50)
returns int
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
  v_kind text;
  v_key text;
  v_name text;
  v_enabled boolean;
  v_cooldown int;
  v_base text;
  v_url text;
  v_brand text;
  v_body text;
  v_msg uuid;
  v_at timestamptz;
  v_skip text;
  v_delay int;
  v_last timestamptz;
  n int := 0;
begin
  select coalesce((select (value #>> '{}')::boolean from public.settings where key = 'csat_enabled'), true) into v_enabled;
  select greatest(coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_delay_minutes'), 10), 0) into v_delay;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_cooldown_days'), 7) into v_cooldown;
  select coalesce((select value #>> '{}' from public.settings where key = 'public_app_url'), 'https://kenex.vercel.app') into v_base;
  for r in
    select s.id, s.token, s.conversation_id, s.close_kind, s.contact_id, c.country, c.status, c.stage_id, c.channel_kind,
           c.window_expires_at, c.last_inbound_at, c.brand, c.assignee_user_id, c.handled_by, c.labels
      from public.csat_surveys s join public.conversations c on c.id = s.conversation_id
     where s.status = 'pending' and s.due_at <= now()
     order by s.due_at
     limit greatest(1, least(p_limit, 200))
     for update of s skip locked
  loop
    v_kind := null; v_key := null; v_name := null; v_skip := null;
    if r.stage_id is not null then
      select st.kind, st.key, st.name into v_kind, v_key, v_name from public.pipeline_stages st where st.id = r.stage_id;
    end if;
    if not (r.status = 'resolved' or v_kind in ('won', 'lost', 'closed')) then
      update public.csat_surveys set status = 'cancelled', skip_reason = 'reabierta' where id = r.id;
      continue;
    end if;
    -- still talking? (Nova marks «Respondida» after every answer) -> wait for csat_delay_minutes of silence
    select max(m.created_at) into v_last from public.messages m
     where m.conversation_id = r.conversation_id and not m.is_private and m.kind not in ('note', 'event');
    if v_last is not null and v_last > now() - make_interval(mins => v_delay) then
      update public.csat_surveys set due_at = v_last + make_interval(mins => v_delay) where id = r.id;
      continue;
    end if;
    if not v_enabled then
      v_skip := 'desactivada';
    elsif r.contact_id is not null and exists (
        select 1 from public.csat_surveys x
         where x.contact_id = r.contact_id and x.id <> r.id and x.status in ('sent', 'answered')
           and x.sent_at > now() - make_interval(days => v_cooldown)) then
      v_skip := 'enviada_hace_poco';
    elsif r.channel_kind = 'whatsapp' and (r.window_expires_at is null or r.window_expires_at <= now()) then
      v_skip := 'fuera_ventana_24h';
    elsif r.channel_kind = 'instagram' and (r.last_inbound_at is null or r.last_inbound_at <= now() - interval '24 hours') then
      v_skip := 'fuera_ventana_24h';
    end if;
    if v_skip is not null then
      update public.csat_surveys set status = 'skipped', skip_reason = v_skip where id = r.id;
      continue;
    end if;

    v_brand := case r.brand when 'casio' then 'Casio Store' else 'Cubitt' end;
    v_url := rtrim(v_base, '/') || '/s/' || r.token;
    v_body := '¡Gracias por escribirnos! ¿Qué tan probable es que recomiendes ' || v_brand || ' a un amigo o familiar? '
           || case when r.channel_kind = 'webchat' then 'Califícanos del 0 al 10 aquí abajo.'
                   else 'Califícanos del 0 al 10 en este enlace: ' || v_url end
           || ' Si quieres, déjanos también un comentario: tu opinión se toma en cuenta para mejorar cada vez más el servicio'
           || ' y es muy importante para nosotros.';
    insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
    values (r.conversation_id, r.country, 'out', 'system', 'text', false, v_body,
            jsonb_build_object('type', 'csat', 'token', r.token, 'url', v_url))
    returning id, created_at into v_msg, v_at;
    if r.channel_kind in ('whatsapp', 'instagram') then
      perform public.motor_outbox_enqueue(r.conversation_id, v_msg, v_at, r.channel_kind,
                                          jsonb_build_object('kind', 'text', 'body', v_body, 'payload', jsonb_build_object('type', 'csat')));
    end if;
    update public.csat_surveys
       set status = 'sent', sent_at = now(), message_id = v_msg,
           close_kind = case when v_kind in ('won', 'lost', 'closed') then v_kind else close_kind end,
           stage_key = coalesce(v_key, stage_key), stage_name = coalesce(v_name, stage_name),
           assignee_user_id = coalesce(r.assignee_user_id, assignee_user_id), handled_by = coalesce(r.handled_by, handled_by),
           is_test = is_test or coalesce('test' = any(r.labels), false)  -- labelled test after the survey was created
     where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.csat_dispatch(int) from public, anon, authenticated;
grant execute on function public.csat_dispatch(int) to service_role;

-- ---------- the customer answers in the chat with a number ----------
create or replace function kenex_meta.csat_from_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m text[];
  s record;
begin
  if new.direction <> 'in' or new.author_type <> 'contact' or new.kind <> 'text' or new.body is null or length(new.body) > 300 then
    return null;
  end if;
  m := regexp_match(new.body, '^\s*(10|[0-9])(?:\s*(?:/|de)\s*10)?\s*(?:[.,;:!\-]+\s*(.*))?$', 'n');
  if m is null then return null; end if;
  select x.token into s from public.csat_surveys x
   where x.conversation_id = new.conversation_id and x.status = 'sent'
     and x.sent_at > now() - interval '24 hours' and x.sent_at < new.created_at
   limit 1;
  if not found then return null; end if;
  perform public.csat_submit(s.token, m[1]::int, m[2]);
  return null;
end $$;

drop trigger if exists trg_messages_csat_reply on public.messages;
create trigger trg_messages_csat_reply after insert on public.messages
  for each row execute function kenex_meta.csat_from_reply();
