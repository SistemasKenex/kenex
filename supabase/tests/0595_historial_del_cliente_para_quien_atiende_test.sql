-- Test of 0595 (PEN-15846). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0595_historial_del_cliente_para_quien_atiende_test.sql [supabase/migrations/0595_….sql]
create temp table t_ids (k text primary key, id uuid);
grant select on t_ids to authenticated, anon;
do $$
declare
  v_a uuid := (select m.user_id from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
                where r.key = 'agent' and m.active and p.active and not coalesce(p.is_platform_admin, false) and m.brands = array['cubitt'] and m.verticals = array['garantias'] and m.labels @> array['cashea', 'servicio'] limit 1);
  v_b uuid := (select m.user_id from public.memberships m join public.roles r on r.id = m.role_id join public.profiles p on p.id = m.user_id
                where r.key = 'agent' and m.active and p.active and m.brands = array['cubitt'] and m.verticals = array['garantias'] and m.labels = array['mayor'] limit 1);
  v_i uuid := (select id from public.inboxes where country = 'VE' and brand = 'cubitt' limit 1);
  ct uuid; ct2 uuid; x uuid; m uuid;
begin
  insert into public.contacts (country, name) values ('VE', 'ZZT1') returning id into ct;
  insert into public.contacts (country, name) values ('VE', 'ZZT2') returning id into ct2;
  insert into t_ids values ('a', v_a), ('b', v_b), ('ct', ct);
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, vertical, assignee_user_id, handled_by, created_at) values
    ('VE', 'cubitt', v_i, ct, 'webchat', 'resolved', 'garantias', v_b, 'human', now() - interval '4 days') returning id into x; insert into t_ids values ('old', x);
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, vertical, assignee_user_id, handled_by, created_at) values
    ('VE', 'casio', v_i, ct, 'webchat', 'resolved', 'garantias', v_b, 'human', now() - interval '3 days') returning id into x; insert into t_ids values ('casio', x);
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, vertical, assignee_user_id, handled_by, created_at) values
    ('VE', 'cubitt', v_i, ct2, 'webchat', 'resolved', 'garantias', v_b, 'human', now() - interval '3 days') returning id into x; insert into t_ids values ('other', x);
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, vertical, assignee_user_id, handled_by) values
    ('VE', 'cubitt', v_i, ct, 'webchat', 'open', 'garantias', v_a, 'human') returning id into x; insert into t_ids values ('mine', x);
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, vertical, assignee_user_id, handled_by, created_at) values
    ('VE', 'cubitt', v_i, ct, 'webchat', 'resolved', 'garantias', v_b, 'human', now() + interval '1 hour') returning id into x; insert into t_ids values ('later', x);
  for x in select id from t_ids where k in ('old', 'casio', 'other', 'mine', 'later') loop
    insert into public.messages (conversation_id, country, direction, author_type, kind, body) values (x, 'VE', 'in', 'contact', 'image', 'ZZT') returning id into m;
    insert into public.media (message_id, conversation_id, country, kind, storage_path) values (m, x, 'VE', 'image', 'whatsapp/' || x || '/zzt.jpg');
  end loop;
  -- internal note of the old case
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body)
  values ((select id from t_ids where k = 'old'), 'VE', 'out', 'user', v_b, 'note', true, 'ZZT note') returning id into m;
  insert into public.media (message_id, conversation_id, country, kind, storage_path) select m, id, 'VE', 'image', 'whatsapp/' || id || '/note.jpg' from t_ids where k = 'old';
end $$;

create function pg_temp.sees(p_user text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select id from t_ids where k = p_user), 'role', 'authenticated')::text, true);
  set local role authenticated;
  select string_agg(t.k || ':' || (select count(*) from public.messages m where m.conversation_id = t.id) || (select count(*) from public.media m where m.conversation_id = t.id)
                    || (case when app.can_read_media('whatsapp/' || t.id || '/zzt.jpg') then 1 else 0 end)
                    || (select count(*) from public.contact_cases((select id from t_ids where k = 'ct')) c where c.id = t.id)
                    || (select count(*) from public.conversations c where c.id = t.id), ' ' order by t.k)
    into v from t_ids t where t.k in ('old', 'casio', 'other', 'mine', 'later');
  reset role;
  return v;
end $$;

do $$
declare v text; n int;
begin
  -- digits: messages, media rows, file, list of cases, conversations table
  v := pg_temp.sees('a');
  if v <> 'casio:00000 later:00000 mine:11111 old:11110 other:00000' then raise exception 'FAIL 1: who holds the chat reads only the earlier cases of that customer and brand: %', v; end if;
  -- read only: no write path opened
  set local role authenticated;
  update public.conversations set ai_paused = true where id = (select id from t_ids where k = 'old'); get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL 2: the old case can be edited'; end if;
  begin
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body)
    values ((select id from t_ids where k = 'old'), 'VE', 'out', 'user', (select id from t_ids where k = 'a'), 'note', true, 'x');
    raise exception 'FAIL 3: a note was written in the old case';
  exception when insufficient_privilege then null; end;
  begin perform public.move_stage((select id from t_ids where k = 'old'), 'in_review', 'user'); raise exception 'FAIL 4: the old case can be moved';
  exception when insufficient_privilege then null; end;
  if exists (select 1 from public.messages where conversation_id = (select id from t_ids where k = 'old') and is_private) then raise exception 'FAIL 8: internal notes of the old case are open'; end if;
  if app.can_read_media('whatsapp/' || (select id from t_ids where k = 'old') || '/note.jpg') then raise exception 'FAIL 11: files of internal notes are open'; end if;
  -- 0598: a file no visible message carries stays closed
  if app.can_read_media('whatsapp/' || (select id from t_ids where k = 'old') || '/unsent.jpg') then raise exception 'FAIL 12: a file without a message is open'; end if;
  reset role;
  -- a chat where the customer has not written does not open their history
  delete from public.media where conversation_id = (select id from t_ids where k = 'mine');
  delete from public.messages where conversation_id = (select id from t_ids where k = 'mine');
  v := pg_temp.sees('a'); if v not like '%old:00000%' then raise exception 'FAIL 9: an empty chat opens the history: %', v; end if;
  insert into public.messages (conversation_id, country, direction, author_type, kind, body) values ((select id from t_ids where k = 'mine'), 'VE', 'in', 'contact', 'text', 'ZZT');
  v := pg_temp.sees('a'); if v not like '%old:11110%' then raise exception 'FAIL 10: history closed after the customer wrote: %', v; end if;
  -- closed or passed on: the access ends
  update public.conversations set status = 'resolved' where id = (select id from t_ids where k = 'mine');
  v := pg_temp.sees('a'); if v not like '%old:00000%' then raise exception 'FAIL 5: closed chat still opens the history: %', v; end if;
  update public.conversations set status = 'open', assignee_user_id = (select id from t_ids where k = 'b') where id = (select id from t_ids where k = 'mine');
  v := pg_temp.sees('a'); if v not like '%old:00000%' then raise exception 'FAIL 6: passed on, still opens the history: %', v; end if;
  if has_function_privilege('anon', 'public.contact_cases(uuid)', 'execute') or has_function_privilege('anon', 'app.held_history_ids()', 'execute') then raise exception 'FAIL 7: open to anon'; end if;
end $$;
select 'TEST_0595_OK' as result;
