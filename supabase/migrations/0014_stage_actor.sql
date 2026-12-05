-- 0014 · conversations.stage_actor: who set the current stage (ai | rule | user).
-- move_stage uses it for "a user's move wins over the AI" (O(1), no dependence on event ordering).

alter table public.conversations add column if not exists stage_actor text
  check (stage_actor in ('ai','rule','user'));

create or replace function public.move_stage(
  p_conversation_id uuid,
  p_stage_key text,
  p_actor text default 'user',
  p_reason text default null,
  p_vertical text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  c          public.conversations%rowtype;
  v_actor    text := coalesce(p_actor, 'user');
  v_vertical text;
  v_stage    public.pipeline_stages%rowtype;
  v_from_key text;
begin
  if v_actor not in ('ai','rule','user') then
    raise exception 'invalid actor %', v_actor using errcode = 'invalid_parameter_value';
  end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if v_uid is not null then
    if not app.can_see_conversation(c.id) then
      raise exception 'not allowed' using errcode = 'insufficient_privilege';
    end if;
    v_actor := 'user';
  end if;

  v_vertical := coalesce(p_vertical, c.vertical);
  if v_vertical is null then
    raise exception 'conversation % has no vertical; pass p_vertical', c.id using errcode = 'invalid_parameter_value';
  end if;

  select s.* into v_stage
    from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
   where p.country = c.country and p.vertical = v_vertical and p.active
     and s.key = p_stage_key and s.active;
  if not found then
    raise exception 'stage % not found for %/%', p_stage_key, c.country, v_vertical using errcode = 'invalid_parameter_value';
  end if;

  if v_stage.id = c.stage_id then
    return c.stage_id;
  end if;

  -- a user's decision wins over the AI within the same vertical
  if v_actor = 'ai' and c.stage_id is not null and c.stage_actor = 'user' and v_vertical = c.vertical then
    return c.stage_id;
  end if;

  select s.key into v_from_key from public.pipeline_stages s where s.id = c.stage_id;

  update public.conversations
     set stage_id = v_stage.id, stage_entered_at = now(), stage_actor = v_actor, vertical = v_vertical
   where id = c.id;

  insert into public.stage_events (conversation_id, country, from_stage, to_stage, from_key, to_key, actor, actor_id, reason)
  values (c.id, c.country, c.stage_id, v_stage.id, v_from_key, v_stage.key, v_actor, v_uid, p_reason);

  return v_stage.id;
end $$;

revoke all on function public.move_stage(uuid, text, text, text, text) from public, anon;
grant execute on function public.move_stage(uuid, text, text, text, text) to authenticated, service_role;
