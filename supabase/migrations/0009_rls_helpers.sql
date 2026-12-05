-- 0009 · RLS helper functions (contract §4). All: security definer, stable, search_path = ''.
-- Roles (precedence): admin > supervisor > agent > campaigns. membership.country null = all countries.

create or replace function app.is_platform_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    exists (select 1 from public.profiles p
             where p.id = auth.uid() and p.active and p.is_platform_admin)
    or exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id
                where m.user_id = auth.uid() and m.active and p.active
                  and m.role = 'admin' and m.country is null),
    false)
$$;

-- Countries where the caller holds one of p_roles (all countries for platform admins / null-country memberships).
create or replace function app.my_countries(p_roles text[] default array['admin','supervisor','agent','campaigns'])
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct c.code), '{}')
    from public.countries c
   where app.is_platform_admin()
      or exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id
                  where m.user_id = auth.uid() and m.active and p.active
                    and m.role = any (p_roles)
                    and (m.country is null or m.country = c.code))
$$;

create or replace function app.has_country(p_country text)
returns boolean
language sql stable security definer
set search_path = ''
as $$ select p_country is not null and p_country = any (app.my_countries()) $$;

create or replace function app.has_role(p_country text, p_roles text[])
returns boolean
language sql stable security definer
set search_path = ''
as $$ select p_country is not null and p_country = any (app.my_countries(p_roles)) $$;

-- Highest role of the caller in a country ('admin' for platform admins), or null.
create or replace function app.role_in(p_country text)
returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when app.is_platform_admin() then 'admin'
    else (select m.role
            from public.memberships m join public.profiles p on p.id = m.user_id
           where m.user_id = auth.uid() and m.active and p.active
             and (m.country is null or m.country = p_country)
           order by array_position(array['admin','supervisor','agent','campaigns'], m.role)
           limit 1)
  end
$$;

-- Active queues of the caller.
create or replace function app.my_queue_ids()
returns uuid[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(qm.queue_id), '{}')
    from public.queue_members qm
    join public.queues q on q.id = qm.queue_id and q.active
   where qm.user_id = auth.uid() and qm.active
$$;

-- Conversation visibility (PLAN §5b.1):
--   admin: all · supervisor/admin of the country: all of it
--   agent: assigned to them, or unassigned in one of their queues
create or replace function app.can_see_conversation(p_conversation_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select app.is_platform_admin()
        or app.has_role(c.country, array['admin','supervisor'])
        or (app.has_role(c.country, array['agent'])
            and (c.assignee_user_id = auth.uid()
                 or (c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids()))))
      from public.conversations c
     where c.id = p_conversation_id), false)
$$;

-- Contact visibility: supervisors/admins of the country, or an agent who can see one of its conversations.
create or replace function app.can_see_contact(p_contact_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select app.is_platform_admin()
        or app.has_role(k.country, array['admin','supervisor'])
        or (app.has_role(k.country, array['agent'])
            and exists (select 1 from public.conversations c
                         where c.contact_id = k.id
                           and (c.assignee_user_id = auth.uid()
                                or (c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())))))
      from public.contacts k
     where k.id = p_contact_id), false)
$$;

-- Caller may manage (see/edit shifts, absences, memberships of) another user:
-- platform admin, or admin/supervisor of a country where the target has a membership.
create or replace function app.can_manage_user(p_user_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_platform_admin()
      or exists (select 1 from public.memberships m
                  where m.user_id = p_user_id and m.active and m.country is not null
                    and m.country = any (app.my_countries(array['admin','supervisor'])))
$$;

revoke all on all functions in schema app from public, anon;
grant execute on all functions in schema app to authenticated, service_role;
