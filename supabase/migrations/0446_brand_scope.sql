-- 0446 · Acceso por marca (Gabriel, 6-dic-2026): a un usuario se le pone Casio, Cubitt o ambas. Con una sola marca solo ve
-- esa marca en todo el sistema (conversaciones, mensajes, carrito, turnos de la IA, catálogo, conocimiento, chat links,
-- novedades) y el reparto solo le asigna conversaciones de esa marca. Se aplica en la base (RLS y funciones), no solo en
-- la pantalla.
--   memberships.brands text[]: null = ambas marcas. Los admin del país siempre ven ambas.
--   kenex_meta.user_brands(user, country) / app.my_brands(country): null = todas; si no, la lista.
--   app.brand_ok(country, brand): una fila sin marca (brand null) la ve cualquiera del país.
-- Los contactos no tienen marca: admin y supervisor del país siguen viendo todos; un asesor solo los de conversaciones que
-- puede ver.

alter table public.memberships add column if not exists brands text[];
alter table public.memberships drop constraint if exists memberships_brands_chk;
alter table public.memberships add constraint memberships_brands_chk check (brands is null or cardinality(brands) > 0);
comment on column public.memberships.brands is 'Marcas que ve este usuario en el país (null = ambas). Admin siempre ve ambas.';

-- ---------- scope helpers ----------
create or replace function kenex_meta.user_brands(p_user uuid, p_country text default null)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_all boolean;
  v_b text[];
begin
  if p_user is null then return '{}'; end if;
  if exists (select 1 from public.profiles p where p.id = p_user and p.is_platform_admin) then return null; end if;
  select bool_or(m.role = 'admin' or m.brands is null),
         array(select distinct x from public.memberships m2, unnest(m2.brands) x
                where m2.user_id = p_user and m2.active and (p_country is null or m2.country is null or m2.country = p_country))
    into v_all, v_b
    from public.memberships m
   where m.user_id = p_user and m.active and (p_country is null or m.country is null or m.country = p_country);
  if v_all is null then return '{}'; end if;  -- no membership: the country checks deny anyway
  if v_all then return null; end if;
  return coalesce(v_b, '{}');
end $$;
revoke all on function kenex_meta.user_brands(uuid, text) from public, anon, authenticated;

create or replace function app.my_brands(p_country text default null)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$ select kenex_meta.user_brands(auth.uid(), p_country) $$;

create or replace function app.brand_ok(p_country text, p_brand text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare v text[];
begin
  if p_brand is null then return true; end if;
  v := app.my_brands(p_country);
  return v is null or p_brand = any (v);
end $$;
grant execute on function app.my_brands(text) to authenticated;
grant execute on function app.brand_ok(text, text) to authenticated;

-- ---------- conversation and contact visibility ----------
create or replace function app.can_see_conversation(p_conversation_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select (app.is_platform_admin()
            or app.has_role(c.country, array['admin','supervisor'])
            or (app.has_role(c.country, array['agent'])
                and (c.assignee_user_id = auth.uid()
                     or (c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())))))
           and app.brand_ok(c.country, c.brand)
      from public.conversations c
     where c.id = p_conversation_id), false)
$$;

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
                           and app.brand_ok(c.country, c.brand)
                           and (c.assignee_user_id = auth.uid()
                                or (c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())))))
      from public.contacts k
     where k.id = p_contact_id), false)
$$;

-- ---------- RLS: append the brand condition to the policies of tables with a brand column ----------
-- Idempotent: a policy that already mentions brand_ok is left alone.
do $$
declare
  r record;
  v_using text;
  v_check text;
begin
  for r in
    select p.tablename, p.policyname, p.qual, p.with_check
      from pg_policies p
     where p.schemaname = 'public'
       and (p.tablename, p.policyname) in (
         ('conversations', 'conversations_select'), ('conversations', 'conversations_update'),
         ('ai_runs', 'ai_runs_select'),
         ('catalog_products', 'catalog_products_select'),
         ('chat_links', 'chat_links_select'), ('chat_links', 'chat_links_write_ins'), ('chat_links', 'chat_links_write_upd'), ('chat_links', 'chat_links_write_del'),
         ('announcements', 'announcements_select'), ('announcements', 'announcements_write'),
         ('kb_documents', 'kb_documents_select'), ('kb_documents', 'kb_documents_write_ins'), ('kb_documents', 'kb_documents_write_upd'), ('kb_documents', 'kb_documents_write_del'))
       and coalesce(p.qual, '') || coalesce(p.with_check, '') not like '%brand_ok%'
  loop
    v_using := case when r.qual is not null then format(' using ((%s) and app.brand_ok(country, brand))', r.qual) else '' end;
    v_check := case when r.with_check is not null then format(' with check ((%s) and app.brand_ok(country, brand))', r.with_check) else '' end;
    execute format('alter policy %I on public.%I%s%s', r.policyname, r.tablename, v_using, v_check);
  end loop;
end $$;

-- ---------- round robin: only people who see the conversation's brand ----------
create or replace function kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid, p_brand text)
returns table (queue_member_id uuid, user_id uuid, last_assigned_at timestamptz, open_count int, max_concurrent int)
language sql stable
set search_path = ''
as $$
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
       and (loc.brand is null
            or kenex_meta.user_brands(qm.user_id, loc.country) is null
            or loc.brand = any (kenex_meta.user_brands(qm.user_id, loc.country)))
  )
  select queue_member_id, user_id, last_assigned_at, open_count, max_concurrent
    from cand
   where max_concurrent is not null and open_count < max_concurrent
   order by last_assigned_at asc nulls first, open_count asc, user_id
$$;
revoke all on function kenex_meta.eligible_members(uuid, uuid, text) from public;

-- the 2-argument form keeps working for its callers (next_eligible, widgets) and filters by the queue's brand
create or replace function kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid default null)
returns table (queue_member_id uuid, user_id uuid, last_assigned_at timestamptz, open_count int, max_concurrent int)
language sql stable
set search_path = ''
as $$ select * from kenex_meta.eligible_members(p_queue_id, p_exclude_user, null::text) $$;
revoke all on function kenex_meta.eligible_members(uuid, uuid) from public;

-- assign_conversation (0011) passes the conversation's brand: same body, only the two eligible_members calls change
do $$
declare d text;
begin
  d := pg_get_functiondef('public.assign_conversation(uuid,text)'::regprocedure);
  if position('eligible_members(v_queue, v_exclude, c.brand)' in d) = 0 then
    if (length(d) - length(replace(d, 'kenex_meta.eligible_members(v_queue, v_exclude)', ''))) / length('kenex_meta.eligible_members(v_queue, v_exclude)') <> 2 then
      raise exception 'assign_conversation changed: expected 2 eligible_members calls';
    end if;
    execute replace(d, 'kenex_meta.eligible_members(v_queue, v_exclude)', 'kenex_meta.eligible_members(v_queue, v_exclude, c.brand)');
  end if;
end $$;

-- take_conversation (0011): an agent cannot take a conversation of a brand they don't see
do $$
declare d text;
begin
  d := pg_get_functiondef('public.take_conversation(uuid)'::regprocedure);
  if position('brand_ok' in d) = 0 then
    if position('  if c.assignee_user_id = v_uid then return v_uid; end if;' in d) = 0 then
      raise exception 'take_conversation changed: anchor not found';
    end if;
    execute replace(d, '  if c.assignee_user_id = v_uid then return v_uid; end if;',
      '  if not app.brand_ok(c.country, c.brand) then
    raise exception ''not allowed to take this conversation'' using errcode = ''insufficient_privilege'';
  end if;
  if c.assignee_user_id = v_uid then return v_uid; end if;');
  end if;
end $$;

-- automatic sweep (0442): checks eligibility with the conversation's brand
create or replace function kenex_meta.assign_queued_sweep() returns int language plpgsql security definer set search_path = '' as $$
declare r record; v_queue uuid; v_n int := 0;
begin
  for r in select id, brand from public.conversations
     where handled_by = 'human' and assignee_user_id is null and status in ('open','pending')
       and not ('test' = any (coalesce(labels, '{}')))
     order by coalesce(last_inbound_at, created_at) asc limit 200
  loop
    v_queue := kenex_meta.resolve_queue(r.id);
    continue when v_queue is null;
    continue when not exists (select 1 from kenex_meta.eligible_members(v_queue, null, r.brand));
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;
revoke all on function kenex_meta.assign_queued_sweep() from public, anon, authenticated;

-- ---------- manual transfer (0445): only people who see the conversation's brand ----------
create or replace function public.conversation_transfer_targets(p_conversation_id uuid)
returns table (user_id uuid, full_name text, role text, online boolean, absent boolean, open_count int, is_current boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not ((app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])
           or coalesce(v_uid is not null and c.assignee_user_id = v_uid, false))
          and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  select coalesce(p.email ilike '%@kenex.test', false) into v_test from public.profiles p where p.id = v_uid;
  return query
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)),
         (select m.role from public.memberships m
           where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = c.country or m.country is null)
           order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1),
         coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false),
         exists (select 1 from public.absences a where a.user_id = p.id and now() >= a.starts_at and now() < a.ends_at),
         (select count(*) from public.conversations cv where cv.assignee_user_id = p.id and cv.status in ('open','pending'))::int,
         p.id is not distinct from c.assignee_user_id
    from public.profiles p
    left join public.user_presence up on up.user_id = p.id
   where p.active
     and exists (select 1 from public.memberships m
                  where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin')
                    and (m.country = c.country or m.country is null))
     and (coalesce(v_test, false) or not coalesce(p.email ilike '%@kenex.test', false) or p.id = c.assignee_user_id)
     and (c.brand is null or kenex_meta.user_brands(p.id, c.country) is null or c.brand = any (kenex_meta.user_brands(p.id, c.country))
          or p.id = c.assignee_user_id)
   order by 2;
end $$;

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
  v_to text;
  v_by text;
  v_tb text[];
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  -- admin/supervisor of the country, or the advisor who holds it (to pass it on or send it back to the queue);
  -- coalesce: an unassigned conversation (NULL) must not let any agent through
  if v_uid is not null and not ((app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])
                                 or coalesce(c.assignee_user_id = v_uid, false))
                                and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_user_id is not distinct from c.assignee_user_id then
    return p_user_id;  -- same person: nothing to do
  end if;
  if p_user_id is not null and not exists (
       select 1 from public.memberships m join public.profiles p on p.id = m.user_id
        where m.user_id = p_user_id and m.active and p.active
          and m.role in ('agent','supervisor','admin')
          and (m.country is null or m.country = c.country)) then
    raise exception 'user % cannot handle conversations in %', p_user_id, c.country using errcode = 'invalid_parameter_value';
  end if;
  if p_user_id is not null and c.brand is not null then
    v_tb := kenex_meta.user_brands(p_user_id, c.country);
    if v_tb is not null and not (c.brand = any (v_tb)) then
      raise exception 'user % does not handle brand %', p_user_id, c.brand using errcode = 'invalid_parameter_value';
    end if;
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

  -- event in the thread so the team sees who moved it (private: never reaches the customer)
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_to from public.profiles p where p.id = p_user_id;
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_by from public.profiles p where p.id = v_uid;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', v_uid, 'event', true,
          case when p_user_id is null then 'Devuelta a la cola' else 'Reasignada a ' || coalesce(v_to, 'otro asesor') end
            || coalesce(' por ' || v_by, ''),
          jsonb_build_object('type', 'assignment', 'from', c.assignee_user_id, 'to', p_user_id, 'by', v_uid));
  return p_user_id;
end $$;

notify pgrst, 'reload schema';
