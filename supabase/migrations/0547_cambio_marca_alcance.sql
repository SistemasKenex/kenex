-- 0547 · conversation_change_brand: a supervisor with assign permission may only move chats of a brand they see
-- (gate parity with conversation_transfer_targets, 0546). Before, a Casio-only supervisor could move a Cubitt chat
-- by id. The current assignee keeps passing it on.

begin;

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
  -- 0547: assign permission only over the brands the caller sees (same gate as conversation_transfer_targets);
  -- the advisor who holds the chat may always pass it on
  if v_uid is not null and not (app.is_platform_admin()
                                or coalesce(c.assignee_user_id = v_uid, false)
                                or (app.can(c.country, 'conversaciones', 'assign') and app.brand_ok(c.country, c.brand))) then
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
