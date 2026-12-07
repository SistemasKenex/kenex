-- 0463 · Reasignación por inactividad (Gabriel, 7-dic-2026, por voz): «si pasan 60 minutos y el usuario no ha dado
-- respuesta a ningún chat, que quiere decir que está totalmente inactivo, los asignados que tiene ese usuario vuelven y
-- entran otra vez en el round robin para que otro usuario los pueda tomar», con los minutos configurables en Equipo.
--
--  * settings.advisor_inactive_release_minutes (60; 0 = apagado). Solo cuenta dentro del horario de atención.
--  * Inactivo = tiene al menos una conversación esperando su respuesta asignada hace más de esos minutos y no ha
--    escrito ningún mensaje público en ningún chat en esos minutos. Entonces todas sus conversaciones abiertas vuelven
--    al reparto (assign_conversation 'reassign_idle', que lo excluye) y queda una marca (advisor_idle_marks) que lo
--    saca del reparto: el latido del navegador reescribe «En línea» cada 30 s, así que la presencia no sirve para eso.
--  * La marca se quita cuando escribe en cualquier chat o pulsa «Volver al reparto» (idle_mark_clear).
--  * admin_team_settings_set: los admins del país cambian estos minutos (settings solo lo escribe el admin de plataforma).
-- Aplicar fuera del registro de migrate.py, como 0440–0462.

create table if not exists public.advisor_idle_marks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  country text not null,
  created_at timestamptz not null default now(),
  minutes int not null,
  released int not null default 0,
  cleared_at timestamptz,
  cleared_by text check (cleared_by in ('mensaje', 'usuario', 'admin'))
);
create unique index if not exists advisor_idle_marks_open on public.advisor_idle_marks (user_id, country) where cleared_at is null;
alter table public.advisor_idle_marks enable row level security;
revoke all on public.advisor_idle_marks from anon, authenticated;

insert into public.settings (key, value) values ('advisor_inactive_release_minutes', '60'::jsonb) on conflict (key) do nothing;

CREATE OR REPLACE FUNCTION kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid, p_brand text)
 RETURNS TABLE(queue_member_id uuid, user_id uuid, last_assigned_at timestamp with time zone, open_count integer, max_concurrent integer)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with loc as (
    select q.id, q.country, coalesce(p_brand, q.brand) as brand from public.queues q where q.id = p_queue_id and q.active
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
       and kenex_meta.in_shift(qm.user_id, loc.country)
       and not exists (
         select 1 from public.absences a
          where a.user_id = qm.user_id and now() >= a.starts_at and now() < a.ends_at)
       -- 0463: out of the round robin after an inactivity release, until they write or press «Volver al reparto»
       and not exists (
         select 1 from public.advisor_idle_marks im
          where im.user_id = qm.user_id and im.country = loc.country and im.cleared_at is null)
       and (loc.brand is null
            or kenex_meta.user_brands(qm.user_id, loc.country) is null
            or loc.brand = any (kenex_meta.user_brands(qm.user_id, loc.country)))
  )
  select queue_member_id, user_id, last_assigned_at, open_count, max_concurrent
    from cand
   where max_concurrent is not null and open_count < max_concurrent
   order by last_assigned_at asc nulls first, open_count asc, user_id
$function$;

CREATE OR REPLACE FUNCTION public.admin_round_robin(p_country text)
 RETURNS TABLE(user_id uuid, full_name text, email text, role text, rr_active boolean, queues_active integer, queues_total integer, online boolean, last_seen_at timestamp with time zone, has_shifts boolean, in_shift boolean, absent boolean, open_count integer, max_concurrent integer, last_assigned_at timestamp with time zone, eligible boolean, next_pos integer, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with team as (
    select p.id, p.full_name, p.email,
           (select m.role from public.memberships m
             where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = p_country or m.country is null)
             order by (m.country is null), array_position(array['admin','supervisor','agent'], m.role) limit 1) as role,
           (select m.max_concurrent from public.memberships m
             where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = p_country or m.country is null)
             order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1) as max_concurrent
      from public.profiles p
     where p.active
  ),
  st as (
    select t.*,
           (select count(*) from public.queue_members qm join public.queues q on q.id = qm.queue_id and q.active and q.country = p_country
             where qm.user_id = t.id and qm.active)::int as queues_active,
           (select count(*) from public.queues q where q.active and q.country = p_country)::int as queues_total,
           (select max(qm.last_assigned_at) from public.queue_members qm join public.queues q on q.id = qm.queue_id and q.country = p_country
             where qm.user_id = t.id) as last_assigned_at,
           coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false) as online,
           up.last_seen_at,
           exists (select 1 from public.shifts s where s.user_id = t.id) as has_shifts,
           kenex_meta.in_shift(t.id, p_country) as in_shift,
           exists (select 1 from public.absences a where a.user_id = t.id and now() >= a.starts_at and now() < a.ends_at) as absent,
           exists (select 1 from public.advisor_idle_marks im where im.user_id = t.id and im.country = p_country and im.cleared_at is null) as idle_out,
           (select count(*) from public.conversations cv where cv.assignee_user_id = t.id and cv.status in ('open','pending'))::int as open_count
      from team t
      left join public.user_presence up on up.user_id = t.id
     where t.role is not null
  ),
  ev as (
    select st.*,
           st.queues_active > 0 as rr_on,
           (st.queues_active > 0 and st.online and st.in_shift and not st.absent and not st.idle_out and st.open_count < coalesce(st.max_concurrent, 0)) as ok
      from st
  )
  select ev.id, ev.full_name, ev.email, ev.role, ev.rr_on, ev.queues_active, ev.queues_total, ev.online, ev.last_seen_at,
         ev.has_shifts, ev.in_shift, ev.absent, ev.open_count, ev.max_concurrent, ev.last_assigned_at, ev.ok,
         case when ev.ok then (row_number() over (partition by ev.ok order by ev.last_assigned_at asc nulls first, ev.open_count asc, ev.id))::int end,
         case when not ev.rr_on then 'Desactivado del reparto'
              when not ev.online then 'Desconectado'
              when ev.idle_out then 'Fuera por inactividad'
              when ev.absent then 'Ausente'
              when not ev.in_shift then 'Fuera de turno'
              when ev.open_count >= coalesce(ev.max_concurrent, 0) then 'Llegó a su tope'
              else null end
    from ev
   order by ev.ok desc, 17 nulls last, ev.rr_on desc, ev.full_name;
end $function$;

create or replace function kenex_meta.release_idle_sweep()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_min int := coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_inactive_release_minutes'), 60);
  u record; cv record; v_mark uuid; v_n int; v_users int := 0; v_convs int := 0; v_cleared int;
begin
  -- marks end when that person writes in any chat
  update public.advisor_idle_marks im set cleared_at = now(), cleared_by = 'mensaje'
   where im.cleared_at is null
     and exists (select 1 from public.messages m where m.author_id = im.user_id and m.direction = 'out' and m.author_type = 'user'
                   and not m.is_private and m.created_at > im.created_at);
  get diagnostics v_cleared = row_count;
  if v_min <= 0 then return jsonb_build_object('enabled', false, 'cleared', v_cleared); end if;

  for u in
    select distinct c.assignee_user_id as user_id, c.country
      from public.conversations c
     where c.status in ('open', 'pending') and c.awaiting_advisor and c.assignee_user_id is not null
       and c.assigned_at < now() - make_interval(mins => v_min)
       and public.is_business_open(c.country, c.brand, now())
       and public.is_business_open(c.country, c.brand, now() - make_interval(mins => v_min))
       and not ('test' = any (coalesce(c.labels, '{}')))
       and not exists (select 1 from public.messages m where m.author_id = c.assignee_user_id and m.direction = 'out'
                         and m.author_type = 'user' and not m.is_private and m.created_at > now() - make_interval(mins => v_min))
  loop
    insert into public.advisor_idle_marks (user_id, country, minutes) values (u.user_id, u.country, v_min)
    on conflict (user_id, country) where cleared_at is null do nothing
    returning id into v_mark;
    if v_mark is null then
      select id into v_mark from public.advisor_idle_marks where user_id = u.user_id and country = u.country and cleared_at is null;
    end if;
    v_n := 0;
    for cv in
      select id from public.conversations
       where assignee_user_id = u.user_id and country = u.country and status in ('open', 'pending')
         and not ('test' = any (coalesce(labels, '{}')))
       order by coalesce(last_inbound_at, created_at)
    loop
      perform public.assign_conversation(cv.id, 'reassign_idle');
      v_n := v_n + 1;
    end loop;
    update public.advisor_idle_marks set released = released + v_n where id = v_mark;
    v_users := v_users + 1; v_convs := v_convs + v_n;
  end loop;
  return jsonb_build_object('usuarios', v_users, 'conversaciones', v_convs, 'cleared', v_cleared);
end $$;
revoke all on function kenex_meta.release_idle_sweep() from public, anon, authenticated;

-- The signed-in user's own mark (banner «Saliste del reparto por inactividad»).
create or replace function public.my_idle_mark()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select jsonb_build_object('id', im.id, 'country', im.country, 'since', im.created_at, 'minutes', im.minutes, 'released', im.released)
                     from public.advisor_idle_marks im where im.user_id = auth.uid() and im.cleared_at is null
                     order by im.created_at desc limit 1), 'null'::jsonb)
$$;
revoke all on function public.my_idle_mark() from public, anon;
grant execute on function public.my_idle_mark() to authenticated;

-- «Volver al reparto»: the user (or an admin of that country) ends the mark.
create or replace function public.idle_mark_clear(p_user_id uuid default null)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare v_user uuid := coalesce(p_user_id, auth.uid()); v_n int;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if v_user <> auth.uid() and not (app.is_platform_admin() or exists (
       select 1 from public.advisor_idle_marks im where im.user_id = v_user and im.cleared_at is null and app.has_role(im.country, array['admin', 'supervisor']))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.advisor_idle_marks set cleared_at = now(), cleared_by = case when v_user = auth.uid() then 'usuario' else 'admin' end
   where user_id = v_user and cleared_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.idle_mark_clear(uuid) from public, anon;
grant execute on function public.idle_mark_clear(uuid) to authenticated;

-- Team minutes from the Equipo module: country admins too (settings is written only by the platform admin).
create or replace function public.admin_team_settings_set(p_key text, p_minutes int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or cardinality(app.my_countries(array['admin'])) > 0) then
    raise exception 'Solo administración cambia estos minutos' using errcode = '42501';
  end if;
  if p_key = 'advisor_inactive_release_minutes' then
    if p_minutes is null or p_minutes < 0 or p_minutes > 480 or (p_minutes > 0 and p_minutes < 10) then
      raise exception 'Entre 10 y 480 minutos, o 0 para apagarlo' using errcode = '22023';
    end if;
  elsif p_key = 'advisor_idle_minutes' then
    if p_minutes is null or p_minutes < 5 or p_minutes > 480 then
      raise exception 'Entre 5 y 480 minutos' using errcode = '22023';
    end if;
  else
    raise exception 'Ajuste no permitido: %', p_key using errcode = '22023';
  end if;
  insert into public.settings (key, value, updated_at) values (p_key, to_jsonb(p_minutes), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;
revoke all on function public.admin_team_settings_set(text, int) from public, anon;
grant execute on function public.admin_team_settings_set(text, int) to authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'kenex-release-idle';
select cron.schedule('kenex-release-idle', '* * * * *', $$select kenex_meta.release_idle_sweep()$$);
