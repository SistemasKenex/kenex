-- 0502: «Pasar a la otra marca» (Gabriel, 9-dic): a Casio advisor who gets a Cubitt conversation (or the reverse) sends it to
-- the other brand; it leaves the advisor, has no queue and the round robin of the other brand assigns it (sweep every minute).
-- Who: the advisor who holds it, or whoever can assign in the country. The channel (WhatsApp number) does not change:
-- replies still go out through the number the customer wrote to.
create or replace function public.conversation_change_brand(p_conversation_id uuid, p_brand text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_by text;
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

  update public.conversations
     set brand = p_brand, assignee_user_id = null, assigned_at = null, queue_id = null, handled_by = 'human',
         human_replied_at = null, ai_paused = false
   where id = c.id;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, null, null, 'manual', 'queued', 0, v_uid,
          jsonb_build_object('brand_from', c.brand, 'brand_to', p_brand, 'previous_assignee', c.assignee_user_id));
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_by from public.profiles p where p.id = v_uid;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', v_uid, 'event', true,
          'Pasada a ' || v_name || coalesce(' por ' || v_by, '') || ': el reparto de ' || v_name || ' la asigna',
          jsonb_build_object('type', 'brand_change', 'from', c.brand, 'to', p_brand, 'by', v_uid));
  -- the round robin sweep (cron, every minute) assigns it; assign_conversation would reject an agent as the caller
end $$;
revoke all on function public.conversation_change_brand(uuid, text) from public, anon;
grant execute on function public.conversation_change_brand(uuid, text) to authenticated;
