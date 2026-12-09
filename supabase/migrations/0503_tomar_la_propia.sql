-- 0503: «Tomar conversación» on a conversation already assigned to me failed with «no tienes permiso».
CREATE OR REPLACE FUNCTION public.take_conversation(p_conversation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_sup boolean;
begin
  if v_uid is null then raise exception 'user session required' using errcode = 'insufficient_privilege'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  -- 0503: already mine (assigned by the round robin, Nova still covering): «Tomar» only pauses Nova; it used to fail
  -- because the check below asks for an unassigned conversation (Gustavo Hernández, #2498, 9-dic)
  if c.assignee_user_id = v_uid then return v_uid; end if;
  v_sup := app.is_platform_admin() or app.can(c.country, 'conversaciones', 'see_others');
  if not v_sup and not ((app.can(c.country, 'conversaciones', 'edit') and app.can_see_conversation(c.id))
                        and c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())) then
    raise exception 'not allowed to take this conversation' using errcode = 'insufficient_privilege';
  end if;
  if not app.brand_ok(c.country, c.brand) then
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
end $function$;
