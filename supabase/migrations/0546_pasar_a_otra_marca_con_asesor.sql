-- 0546 · Pass a chat to the other brand AND to a chosen person (Kenex, PEN-15671, 10-dic-2026). When a Casio customer
-- writes to Cubitt (or the reverse), the supervisor sends the chat straight to a Casio advisor instead of the customer
-- having to write again. 0502 only allowed «Pasar a Casio» into the other brand's round robin.
--
-- · conversation_transfer_targets(conv, p_brand): with p_brand, the people who cover THAT brand (the other team),
--   with presence and load like the usual list. Same guard as before (assign permission or the current assignee, and
--   access to the conversation's current brand).
-- · conversation_change_brand(conv, brand, p_user_id): with p_user_id the chat changes brand and is assigned to that
--   person in the same step (validated: active advisor of the country who covers the new brand). Without it, as before:
--   the new brand's round robin assigns it. The channel does not change: replies still go out through the number the
--   customer wrote to.

begin;

drop function if exists public.conversation_transfer_targets(uuid);
create or replace function public.conversation_transfer_targets(p_conversation_id uuid, p_brand text default null)
 returns table(user_id uuid, full_name text, role text, online boolean, absent boolean, open_count integer, is_current boolean)
 language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
  v_brand text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
           or coalesce(v_uid is not null and c.assignee_user_id = v_uid, false))
          and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_brand is not null and p_brand not in ('cubitt', 'casio') then
    raise exception 'marca desconocida: %', p_brand using errcode = 'invalid_parameter_value';
  end if;
  v_brand := coalesce(p_brand, c.brand);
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
     -- 0499: the whole team of the brand (any funnel or label). 0546: of the target brand when passing it on; the
     -- current assignee is only listed for the conversation's own brand.
     and (v_brand is null or kenex_meta.user_brands(p.id, c.country) is null or v_brand = any (kenex_meta.user_brands(p.id, c.country))
          or (p_brand is null and p.id = c.assignee_user_id))
   order by 2;
end $function$;
revoke all on function public.conversation_transfer_targets(uuid, text) from public, anon;
grant execute on function public.conversation_transfer_targets(uuid, text) to authenticated;

drop function if exists public.conversation_change_brand(uuid, text);
create or replace function public.conversation_change_brand(p_conversation_id uuid, p_brand text, p_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_by text;
  v_to text;
  v_tb text[];
  v_name text := case p_brand when 'cubitt' then 'Cubitt' when 'casio' then 'Casio' end;
begin
  if v_name is null then raise exception 'marca desconocida: %', p_brand using errcode = 'invalid_parameter_value'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if v_uid is not null and not (app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
                                or coalesce(c.assignee_user_id = v_uid, false)) then
    raise exception 'Solo quien la tiene asignada o un supervisor puede pasarla a otra marca' using errcode = 'insufficient_privilege';
  end if;
  if c.brand is not distinct from p_brand then return; end if;
  if p_user_id is not null then
    if not exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id
                    where m.user_id = p_user_id and m.active and p.active and m.role in ('agent','supervisor','admin')
                      and (m.country is null or m.country = c.country)) then
      raise exception 'Esa persona no atiende conversaciones en %', c.country using errcode = 'invalid_parameter_value';
    end if;
    v_tb := kenex_meta.user_brands(p_user_id, c.country);
    if v_tb is not null and not (p_brand = any (v_tb)) then
      raise exception 'Esa persona no atiende %', v_name using errcode = 'invalid_parameter_value';
    end if;
  end if;
  update public.conversations
     set brand = p_brand, assignee_user_id = p_user_id, assigned_at = case when p_user_id is null then null else now() end,
         queue_id = null, handled_by = 'human', human_replied_at = null, ai_paused = false
   where id = c.id;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, null, p_user_id, 'manual', case when p_user_id is null then 'queued' else 'assigned' end, 0, v_uid,
          jsonb_build_object('brand_from', c.brand, 'brand_to', p_brand, 'previous_assignee', c.assignee_user_id));
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_by from public.profiles p where p.id = v_uid;
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_to from public.profiles p where p.id = p_user_id;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', v_uid, 'event', true,
          'Pasada a ' || v_name || coalesce(' por ' || v_by, '') ||
            case when p_user_id is null then ': el reparto de ' || v_name || ' la asigna' else ' y asignada a ' || coalesce(v_to, 'otro asesor') end,
          jsonb_build_object('type', 'brand_change', 'from', c.brand, 'to', p_brand, 'by', v_uid, 'assignee', p_user_id));
end $$;
revoke all on function public.conversation_change_brand(uuid, text, uuid) from public, anon;
grant execute on function public.conversation_change_brand(uuid, text, uuid) to authenticated;

commit;
