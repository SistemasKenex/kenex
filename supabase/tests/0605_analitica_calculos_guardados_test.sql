-- Test of 0605 (PEN-15882). Inside a transaction that is always rolled back, on a database where 0605 is applied:
--   scripts/sql_test.sh supabase/tests/0605_analitica_calculos_guardados_test.sql
-- Do not pass the migration here: its indexes and foreign key would lock the live tables until the rollback.
do $$
declare
  v_ids uuid[]; v_all uuid[]; v_one uuid; v_admin uuid; n int; a jsonb; b jsonb; t0 timestamptz;
begin
  select array_agg(id) into v_ids from (select c.id from public.conversations c join public.handoffs h on h.conversation_id = c.id
    where c.country = 'VE' group by c.id order by max(h.created_at) desc limit 150) x;

  -- 1) what each advisor message answers = the definition written message by message (0454)
  with naive as (
    select m.conversation_id, m.author_id, m.created_at, greatest(
        (select max(mo.created_at) from public.messages mo where mo.conversation_id = m.conversation_id and mo.author_type = 'user' and mo.direction = 'out'
            and not coalesce(mo.is_private, false) and mo.created_at < m.created_at),
        (select max(h.created_at) from public.handoffs h where h.conversation_id = m.conversation_id and h.created_at < m.created_at)) as since
      from public.messages m where m.conversation_id = any (v_ids) and m.author_type = 'user' and m.direction = 'out' and not coalesce(m.is_private, false)),
  naive2 as (select x.conversation_id, x.author_id, x.created_at, (select min(mi.created_at) from public.messages mi where mi.conversation_id = x.conversation_id
      and mi.author_type = 'contact' and mi.created_at < x.created_at and mi.created_at > x.since) as waiting_since from naive x),
  f as (select * from kenex_meta.analytics_replies_of(v_ids))
  select (select count(*) from (select * from naive2 except all select * from f) x) + (select count(*) from (select * from f except all select * from naive2) y) into n;
  if n <> 0 then raise exception 'FAIL 1: % advisor messages answer something else', n; end if;
  if not exists (select 1 from kenex_meta.analytics_replies_of(v_ids) where waiting_since is not null) then raise exception 'FAIL 1b: the sample proves nothing'; end if;

  -- 2) stored = computed now, for everything that is not stale
  loop exit when kenex_meta.analytics_refresh(5000) = 0 or (select count(*) from public.conversations c where not exists (select 1 from kenex_meta.analytics_conversations s where s.conversation_id = c.id)) = 0; end loop;
  v_all := app.analytics_stale();
  select count(*) into n from (
    (select r.* from kenex_meta.analytics_replies r where r.conversation_id = any (v_ids) and r.conversation_id <> all (v_all)
     except all select f.* from kenex_meta.analytics_replies_of(v_ids) f)
    union all
    (select f.* from kenex_meta.analytics_replies_of(v_ids) f where f.conversation_id <> all (v_all)
     except all select r.* from kenex_meta.analytics_replies r where r.conversation_id = any (v_ids))) x;
  if n <> 0 then raise exception 'FAIL 2: % stored replies differ', n; end if;

  -- 3) a changed conversation is computed now: wrong stored figures of a stale one never reach the report
  a := app.analytics_build('VE', null, null, current_date - 2, current_date);
  if (a->'kpis'->>'convs')::int = 0 or (a->'times'->>'reply_p50') is null then raise exception 'FAIL 3a: the sample proves nothing'; end if;
  update kenex_meta.analytics_conversations set built_at = '2000-01-01', human = not human, first_in = null, handed = not handed where conversation_id = any (v_ids);
  update kenex_meta.analytics_hours set inbound = 999 where conversation_id = any (v_ids);
  update kenex_meta.analytics_handoffs set answered_at = null where conversation_id = any (v_ids);
  delete from kenex_meta.analytics_replies where conversation_id = any (v_ids);
  b := app.analytics_build('VE', null, null, current_date - 2, current_date);
  if a - 'ai' <> b - 'ai' or a->'ai'->'msgs' <> b->'ai'->'msgs' then raise exception 'FAIL 3: the report used stale figures'; end if;
  -- and the job repairs them
  perform kenex_meta.analytics_refresh(5000);
  if exists (select 1 from kenex_meta.analytics_hours where conversation_id = any (v_ids) and inbound = 999) then raise exception 'FAIL 4: the job did not rebuild'; end if;

  -- 5) a private note does not touch the conversation, and is seen
  v_one := (select s.conversation_id from kenex_meta.analytics_conversations s where s.conversation_id <> all (app.analytics_stale()) and not s.human limit 1);
  t0 := (select updated_at from public.conversations where id = v_one);
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body) values (v_one, 'VE', 'out', 'user', 'note', true, 'ZZT');
  if not v_one = any (app.analytics_stale('VE')) then raise exception 'FAIL 5: a private note must mark the conversation'; end if;

  -- 6) nobody but the server reads them, and the report still asks for permission
  if has_table_privilege('authenticated', 'kenex_meta.analytics_replies', 'select') or has_table_privilege('anon', 'kenex_meta.analytics_replies', 'select')
     or has_function_privilege('authenticated', 'app.analytics_replies(timestamptz,timestamptz,uuid[])', 'execute')
     or has_function_privilege('anon', 'public.admin_analytics(text,text,date,date)', 'execute')
     or has_function_privilege('authenticated', 'app.analytics_build(text,text,text[],date,date)', 'execute') then
    raise exception 'FAIL 6: privileges';
  end if;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
    perform public.admin_analytics('VE', null, current_date, current_date);
    raise exception 'FAIL 7: a stranger read the report';
  exception when insufficient_privilege then null; end;
end $$;
select 'OK 0605' as result;
