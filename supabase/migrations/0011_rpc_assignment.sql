-- 0011 · Round robin (PLAN §5b.3): eligibility, assign_conversation, next_eligible, take/reassign.

-- Eligible members of a queue, in round-robin order (oldest last_assigned_at first, then lower load).
-- Eligible = active queue membership + active profile + active membership (agent/supervisor/admin) in the
-- queue's country + presence online with heartbeat < 3 min + inside a shift (country timezone)
-- + no current absence + open load (open/pending assigned) < max_concurrent.
create or replace function kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid default null)
returns table (queue_member_id uuid, user_id uuid, last_assigned_at timestamptz, open_count int, max_concurrent int)
language sql stable
set search_path = ''
as $$
  with loc as (
    select q.id, q.country, (now() at time zone c.timezone) as lt
      from public.queues q join public.countries c on c.code = q.country
     where q.id = p_queue_id and q.active
  ),
  cand as (
    select qm.id as queue_member_id, qm.user_id, qm.last_assigned_at,
           (select count(*) from public.conversations cv
             where cv.assignee_user_id = qm.user_id and cv.status in ('open','pending'))::int as open_count,
           (select m.max_concurrent from public.memberships m
             where m.user_id = qm.user_id and m.active and m.role in ('agent','supervisor','admin')
               and (m.country = loc.country or m.country is null)
             order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role)
             limit 1) as max_concurrent
      from loc
      join public.queue_members qm on qm.queue_id = loc.id and qm.active
      join public.profiles p on p.id = qm.user_id and p.active
      join public.user_presence up on up.user_id = qm.user_id
                                  and up.status = 'online'
                                  and up.last_seen_at > now() - interval '3 minutes'
     where (p_exclude_user is null or qm.user_id <> p_exclude_user)
       and exists (
         select 1 from public.shifts s
          where s.user_id = qm.user_id
            and (   (s.start_time < s.end_time
                     and s.weekday = extract(dow from loc.lt)::int
                     and loc.lt::time >= s.start_time and loc.lt::time < s.end_time)
                 or (s.start_time > s.end_time          -- overnight shift
                     and (   (s.weekday = extract(dow from loc.lt)::int and loc.lt::time >= s.start_time)
                          or (s.weekday = (extract(dow from loc.lt)::int + 6) % 7 and loc.lt::time < s.end_time)))))
       and not exists (
         select 1 from public.absences a
          where a.user_id = qm.user_id and now() >= a.starts_at and now() < a.ends_at)
  )
  select queue_member_id, user_id, last_assigned_at, open_count, max_concurrent
    from cand
   where max_concurrent is not null and open_count < max_concurrent
   order by last_assigned_at asc nulls first, open_count asc, user_id
$$;
revoke all on function kenex_meta.eligible_members(uuid, uuid) from public;

-- Best queue for a conversation: explicit queue_id > most specific active queue matching
-- (country, brand, vertical, channel) > inbox default queue.
create or replace function kenex_meta.resolve_queue(p_conversation_id uuid)
returns uuid
language sql stable
set search_path = ''
as $$
  select coalesce(
    c.queue_id,
    (select q.id from public.queues q
      where q.country = c.country and q.active
        and (q.brand is null or q.brand = c.brand)
        and (q.vertical is null or q.vertical = c.vertical)
        and (q.channel_kind is null or q.channel_kind = c.channel_kind)
        and (q.brand is not null or q.vertical is not null or q.channel_kind is not null)
      order by ((q.vertical is not null)::int * 4 + (q.brand is not null)::int * 2 + (q.channel_kind is not null)::int) desc,
               q.created_at
      limit 1),
    (select i.queue_id from public.inboxes i where i.id = c.inbox_id))
  from public.conversations c where c.id = p_conversation_id
$$;
revoke all on function kenex_meta.resolve_queue(uuid) from public;

-- ---------------------------------------------------------------------------
-- assign_conversation: returns the assigned user id, or null when it stays queued.
-- Callers: service role (AI handoff / new conversation without AI / idle reassignment) and
-- supervisors/admins of the conversation's country.
-- p_reason (optional): ai_handoff | new | reassign_idle | shift_end | manual. Default derived:
--   current assignee present -> reassign_idle (current assignee excluded); handled_by = 'ai' -> ai_handoff; else new.
-- Step 1 prefers the contact's previous agent (last 60 days) when eligible (event reason 'returning').
-- ---------------------------------------------------------------------------
create or replace function public.assign_conversation(p_conversation_id uuid, p_reason text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  c         public.conversations%rowtype;
  v_reason  text;
  v_exclude uuid;
  v_queue   uuid;
  v_prev    uuid;
  v_count   int := 0;
  v_user    uuid;
  v_qm      uuid;
  r         record;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then
    raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found';
  end if;
  if v_uid is not null and not (app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])) then
    raise exception 'not allowed to assign conversations in %', c.country using errcode = 'insufficient_privilege';
  end if;

  v_reason := coalesce(p_reason,
                       case when c.assignee_user_id is not null then 'reassign_idle'
                            when c.handled_by = 'ai' then 'ai_handoff'
                            else 'new' end);
  if v_reason not in ('ai_handoff','new','reassign_idle','manual','shift_end') then
    raise exception 'invalid reason %', v_reason using errcode = 'invalid_parameter_value';
  end if;
  if v_reason in ('reassign_idle','shift_end') then
    v_exclude := c.assignee_user_id;
  end if;

  begin
    v_queue := kenex_meta.resolve_queue(c.id);
    if v_queue is null then
      update public.conversations
         set assignee_user_id = null, assigned_at = null, handled_by = 'human'
       where id = c.id;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, null, null, v_reason, 'queued', 0, v_uid, jsonb_build_object('note', 'no queue matches'));
      return null;
    end if;

    -- one assignment at a time per queue
    perform pg_advisory_xact_lock(hashtextextended('kenex.queue:' || v_queue::text, 0));

    select count(*) into v_count from kenex_meta.eligible_members(v_queue, v_exclude);

    select c2.assignee_user_id into v_prev
      from public.conversations c2
     where c2.contact_id = c.contact_id and c2.id <> c.id and c2.assignee_user_id is not null
       and coalesce(c2.last_message_at, c2.created_at) > now() - interval '60 days'
     order by coalesce(c2.last_message_at, c2.created_at) desc
     limit 1;

    for r in
      select e.* from kenex_meta.eligible_members(v_queue, v_exclude) e
       order by (e.user_id = v_prev) desc nulls last, e.last_assigned_at asc nulls first, e.open_count asc, e.user_id
    loop
      perform 1 from public.queue_members qm where qm.id = r.queue_member_id for update skip locked;
      continue when not found;
      -- the same user may be getting a conversation from another queue right now
      continue when not pg_try_advisory_xact_lock(hashtextextended('kenex.user:' || r.user_id::text, 0));
      continue when (select count(*) from public.conversations cv
                      where cv.assignee_user_id = r.user_id and cv.status in ('open','pending')) >= r.max_concurrent;
      v_user := r.user_id;
      v_qm   := r.queue_member_id;
      exit;
    end loop;

    if v_user is not null then
      update public.conversations
         set assignee_user_id = v_user, queue_id = v_queue, handled_by = 'human', assigned_at = now()
       where id = c.id;
      update public.queue_members set last_assigned_at = now() where id = v_qm;
      update public.handoffs set taken_by = v_user, taken_at = now()
       where conversation_id = c.id and taken_at is null;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, v_queue, v_user,
              case when v_user = v_prev and v_reason in ('ai_handoff','new') then 'returning' else v_reason end,
              'assigned', v_count, v_uid,
              jsonb_build_object('previous_assignee', c.assignee_user_id, 'previous_agent_60d', v_prev));
    else
      update public.conversations
         set assignee_user_id = null, assigned_at = null, queue_id = v_queue, handled_by = 'human'
       where id = c.id;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, v_queue, null, v_reason, 'queued', v_count, v_uid,
              jsonb_build_object('previous_assignee', c.assignee_user_id));
    end if;
    return v_user;
  exception when others then
    -- nothing above is kept (no turn consumed); record the failure
    insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
    values (c.id, c.country, v_queue, null, v_reason, 'failed', v_count, v_uid,
            jsonb_build_object('error', sqlerrm, 'sqlstate', sqlstate));
    return null;
  end;
end $$;

-- Read-only preview: next p_n agents of a queue, same logic as the real assignment.
create or replace function public.next_eligible(p_queue_id uuid, p_n int default 3)
returns table (pos int, user_id uuid, full_name text, open_count int, max_concurrent int, last_assigned_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare v_country text;
begin
  select q.country into v_country from public.queues q where q.id = p_queue_id;
  if v_country is null then return; end if;
  if auth.uid() is not null and not (app.is_platform_admin() or app.has_role(v_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select x.pos, x.user_id, x.full_name, x.open_count, x.max_concurrent, x.last_assigned_at
      from (select (row_number() over (order by e.last_assigned_at asc nulls first, e.open_count asc, e.user_id))::int as pos,
                   e.user_id, p.full_name, e.open_count, e.max_concurrent, e.last_assigned_at
              from kenex_meta.eligible_members(p_queue_id) e
              join public.profiles p on p.id = e.user_id) x
     order by x.pos
     limit greatest(coalesce(p_n, 3), 0);
end $$;

-- Agent takes an unassigned conversation from one of their queues (or a supervisor takes any in their country).
create or replace function public.take_conversation(p_conversation_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_sup boolean;
begin
  if v_uid is null then raise exception 'user session required' using errcode = 'insufficient_privilege'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  v_sup := app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor']);
  if not v_sup and not (app.has_role(c.country, array['agent'])
                        and c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())) then
    raise exception 'not allowed to take this conversation' using errcode = 'insufficient_privilege';
  end if;
  if c.assignee_user_id = v_uid then return v_uid; end if;

  update public.conversations
     set assignee_user_id = v_uid, handled_by = 'human', assigned_at = now()
   where id = c.id;
  update public.queue_members set last_assigned_at = now()
   where queue_id = c.queue_id and user_id = v_uid;
  update public.handoffs set taken_by = v_uid, taken_at = now()
   where conversation_id = c.id and taken_at is null;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, c.queue_id, v_uid, 'take', 'assigned', 0, v_uid,
          jsonb_build_object('previous_assignee', c.assignee_user_id));
  return v_uid;
end $$;

-- Supervisor/admin assigns to a specific user (p_user_id null = back to the queue, unassigned).
create or replace function public.reassign_conversation(p_conversation_id uuid, p_user_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if v_uid is not null and not (app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_user_id is not null and not exists (
       select 1 from public.memberships m join public.profiles p on p.id = m.user_id
        where m.user_id = p_user_id and m.active and p.active
          and m.role in ('agent','supervisor','admin')
          and (m.country is null or m.country = c.country)) then
    raise exception 'user % cannot handle conversations in %', p_user_id, c.country using errcode = 'invalid_parameter_value';
  end if;

  update public.conversations
     set assignee_user_id = p_user_id,
         assigned_at = case when p_user_id is null then null else now() end,
         handled_by = 'human'
   where id = c.id;
  if p_user_id is not null then
    update public.queue_members set last_assigned_at = now()
     where queue_id = c.queue_id and user_id = p_user_id;
  end if;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, c.queue_id, p_user_id, 'manual',
          case when p_user_id is null then 'queued' else 'assigned' end, 0, v_uid,
          jsonb_build_object('previous_assignee', c.assignee_user_id));
  return p_user_id;
end $$;

revoke all on function public.assign_conversation(uuid, text) from public, anon;
revoke all on function public.next_eligible(uuid, int) from public, anon;
revoke all on function public.take_conversation(uuid) from public, anon;
revoke all on function public.reassign_conversation(uuid, uuid) from public, anon;
grant execute on function public.assign_conversation(uuid, text) to authenticated, service_role;
grant execute on function public.next_eligible(uuid, int) to authenticated, service_role;
grant execute on function public.take_conversation(uuid) to authenticated, service_role;
grant execute on function public.reassign_conversation(uuid, uuid) to authenticated, service_role;
