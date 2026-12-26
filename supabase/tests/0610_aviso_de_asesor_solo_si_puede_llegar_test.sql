-- Test of 0610. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0610_…_test.sql [supabase/migrations/0610_….sql]
-- Two waiting WhatsApp cases are assigned: the one outside the 24 h window gets an internal note and nothing is queued to
-- Meta; the one inside gets the usual notice.
do $$
declare
  v_id uuid;
  v_user uuid;
  v_open boolean;
  v_t0 timestamptz;
  m public.messages;
  n int;
begin
  select p.id into v_user from public.profiles p join public.memberships b on b.user_id = p.id where btrim(p.full_name) <> '' limit 1;
  foreach v_open in array array[false, true] loop
    select c.id into v_id
      from public.conversations c join public.inboxes i on i.id = c.inbox_id
     where c.channel_kind = 'whatsapp' and c.status = 'resolved' and i.ai_mode = 'auto' and c.created_at < now() - interval '3 days'
       and not exists (select 1 from public.conversations o where o.contact_id = c.contact_id and o.id <> c.id)
     order by c.created_at desc limit 1;
    if v_id is null then raise exception 'FAIL 0: no case to test'; end if;
    update public.conversations set status = 'open', resolved_at = null, handled_by = 'human', assignee_user_id = null, human_replied_at = null where id = v_id;
    delete from public.messages where conversation_id = v_id and payload->>'type' = 'assignment_notice';
    update public.conversations set last_meta_inbound_at = case when v_open then now() - interval '1 hour' else now() - interval '30 hours' end where id = v_id;
    if (select window_expires_at > now() from public.conversations where id = v_id) is distinct from v_open then
      update public.conversations set window_expires_at = case when v_open then now() + interval '23 hours' else now() - interval '6 hours' end where id = v_id;
    end if;
    v_t0 := clock_timestamp();
    update public.conversations set assignee_user_id = v_user where id = v_id;
    select count(*) into n from public.messages where conversation_id = v_id and payload->>'type' = 'assignment_notice' and created_at >= v_t0;
    if n <> 1 then raise exception 'FAIL 1 (window open %): % notices', v_open, n; end if;
    select * into m from public.messages where conversation_id = v_id and payload->>'type' = 'assignment_notice' and created_at >= v_t0;
    select count(*) into n from kenex_motor.outbox where conversation_id = v_id and message_id = m.id;
    if v_open and (m.is_private or m.kind <> 'text' or n <> 1) then raise exception 'FAIL 2: inside the window the notice must go out (private %, kind %, queued %)', m.is_private, m.kind, n; end if;
    if not v_open and (not m.is_private or m.kind <> 'event' or m.payload->>'skipped' <> 'window_closed' or n <> 0) then
      raise exception 'FAIL 3: outside the window it must be an internal note (private %, kind %, queued %)', m.is_private, m.kind, n; end if;
    -- it stays waiting for the advisor
    if not (select awaiting_advisor from public.conversations where id = v_id) then raise exception 'FAIL 4: no longer waiting for the advisor'; end if;
  end loop;
end $$;
select 'TEST_0610_OK' as result;
