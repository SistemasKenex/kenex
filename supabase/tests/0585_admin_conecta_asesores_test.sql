-- Test of 0585 (PEN-15800). Runs inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0585_admin_conecta_asesores_test.sql [supabase/migrations/0585_admin_conecta_asesores.sql]
-- An administrator connects / disconnects an advisor; a disconnected advisor gets no new conversations.

do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  -- an advisor of VE with an active queue membership
  v_agent uuid;
  v_queue uuid;
  -- a supervisor of VE (has equipo.edit, not equipo.presence)
  v_sup uuid := (select m.user_id from public.memberships m join public.profiles p on p.id = m.user_id
                  where m.country = 'VE' and m.active and m.role = 'supervisor' and p.active and not p.is_platform_admin
                    and not exists (select 1 from public.memberships x where x.user_id = m.user_id and x.role = 'admin')
                  limit 1);
  v_failed boolean := false;
  v_st text;
  v_seen timestamptz;
  v_n int;
begin
  select qm.user_id, qm.queue_id into v_agent, v_queue
    from public.queue_members qm
    join public.queues q on q.id = qm.queue_id and q.active and q.country = 'VE'
    join public.memberships m on m.user_id = qm.user_id and m.active and m.role = 'agent' and m.country = 'VE'
    join public.profiles p on p.id = qm.user_id and p.active
   where qm.active
   limit 1;
  if v_agent is null or v_sup is null or v_admin is null then
    raise exception 'SETUP: no agent / supervisor / platform admin to test with';
  end if;

  -- 1. anon cannot execute it; PUBLIC neither
  if has_function_privilege('anon', 'public.admin_set_presence(text, uuid, text)', 'execute') then
    raise exception 'FAIL 1: anon can execute admin_set_presence';
  end if;

  -- 2. no session → refused
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    perform public.admin_set_presence('VE', v_agent, 'away');
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 2: admin_set_presence answered without a session'; end if;

  -- 3. a supervisor (equipo.edit but no equipo.presence) is refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_sup, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_set_presence('VE', v_agent, 'away');
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 3: a supervisor changed someone else''s presence'; end if;

  -- 4. an advisor cannot disconnect a colleague either
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_set_presence('VE', v_sup, 'away');
    v_failed := true;
  exception when insufficient_privilege then null;
  end;
  if v_failed then raise exception 'FAIL 4: an advisor changed someone else''s presence'; end if;

  -- 5. the Administrador role has the new permission and the supervisor role does not
  if not coalesce((select (permissions->'equipo'->>'presence')::boolean from public.roles where key = 'admin'), false) then
    raise exception 'FAIL 5a: role admin lacks equipo.presence';
  end if;
  if coalesce((select (permissions->'equipo'->>'presence')::boolean from public.roles where key = 'supervisor'), false) then
    raise exception 'FAIL 5b: role supervisor got equipo.presence';
  end if;
  if not (app.permission_catalog() @> '[{"key":"equipo","extra":{"presence":"Conectar y desconectar a otros asesores"}}]'::jsonb) then
    raise exception 'FAIL 5c: equipo.presence missing from the permission catalog';
  end if;

  -- the advisor has Kenex open and is online
  insert into public.user_presence (user_id, status, last_seen_at) values (v_agent, 'online', now())
  on conflict (user_id) do update set status = 'online', last_seen_at = now();
  select last_seen_at into v_seen from public.user_presence where user_id = v_agent;

  -- 6. the administrator disconnects them → away, heartbeat untouched, logged with the actor
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_st := public.admin_set_presence('VE', v_agent, 'away');
  if v_st <> 'away' or (select status from public.user_presence where user_id = v_agent) <> 'away' then
    raise exception 'FAIL 6a: disconnect left status % (returned %)', (select status from public.user_presence where user_id = v_agent), v_st;
  end if;
  if (select last_seen_at from public.user_presence where user_id = v_agent) <> v_seen then
    raise exception 'FAIL 6b: disconnect changed last_seen_at';
  end if;
  if not exists (select 1 from public.presence_log where user_id = v_agent and source = 'admin' and status = 'away' and actor_id = v_admin) then
    raise exception 'FAIL 6c: no presence_log row with the administrator as actor';
  end if;
  if not exists (select 1 from public.audit_log where actor_id = v_admin and action = 'presence.away' and entity_id = v_agent::text) then
    raise exception 'FAIL 6d: no audit_log row';
  end if;

  -- 7. a disconnected advisor gets no new conversations by automatic assignment
  if exists (select 1 from kenex_meta.eligible_members(v_queue) e where e.user_id = v_agent) then
    raise exception 'FAIL 7: a disconnected advisor is still eligible for the round robin';
  end if;

  -- 8. their own heartbeat keeps the disconnect (a reload does not bring them back)
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  if public.presence_beat() <> 'away' then
    raise exception 'FAIL 8: the heartbeat brought a disconnected advisor back online';
  end if;

  -- 9. the administrator connects them while they have Kenex open → online
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if public.admin_set_presence('VE', v_agent, 'online') <> 'online' then
    raise exception 'FAIL 9: connect did not put a live advisor online';
  end if;

  -- 10. connecting someone without Kenex open never fakes a heartbeat: offline until they open it, then online
  update public.user_presence set status = 'away', last_seen_at = now() - interval '1 hour' where user_id = v_agent;
  v_st := public.admin_set_presence('VE', v_agent, 'online');
  if v_st <> 'offline' or (select last_seen_at from public.user_presence where user_id = v_agent) > now() - interval '50 minutes' then
    raise exception 'FAIL 10a: connect of an advisor without Kenex open returned % / faked the heartbeat', v_st;
  end if;
  if exists (select 1 from kenex_meta.eligible_members(v_queue) e where e.user_id = v_agent) then
    raise exception 'FAIL 10b: an advisor without Kenex open became eligible';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  if public.presence_beat() <> 'online' then
    raise exception 'FAIL 10c: opening Kenex after being connected did not put the advisor online';
  end if;

  -- 11. the advisor can still change their own status (0523 unchanged)
  if public.presence_set('away') <> 'away' or public.presence_set('online') <> 'online' then
    raise exception 'FAIL 11: presence_set no longer works for the advisor';
  end if;

  -- 12. invalid status and people outside the country are refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_set_presence('VE', v_agent, 'offline');
    v_failed := true;
  exception when sqlstate '22023' then null;
  end;
  if v_failed then raise exception 'FAIL 12a: status offline accepted'; end if;
  begin
    perform public.admin_set_presence('VE', gen_random_uuid(), 'away');
    v_failed := true;
  exception when sqlstate '22023' then null;
  end;
  if v_failed then raise exception 'FAIL 12b: unknown user accepted'; end if;

  raise notice 'OK 0585: all checks passed';
end $$;

select 'OK 0585' as result;
