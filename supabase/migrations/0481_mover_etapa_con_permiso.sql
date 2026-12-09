-- 0481 · Mover de etapa con permisos (sigue a 0477): mover exige editar conversaciones y las etapas de cierre
-- exigen el permiso «Cerrar» de Etapas (Gabriel, 9-dic-2026).
begin;
CREATE OR REPLACE FUNCTION public.move_stage(p_conversation_id uuid, p_stage_key text, p_actor text DEFAULT 'user'::text, p_reason text DEFAULT NULL::text, p_vertical text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    if not app.can_see_conversation(c.id) or not app.can(c.country, 'conversaciones', 'edit') then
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

  -- 0481: closing stages (won / lost / closed) need the «cerrar» permission of Etapas
  if v_uid is not null and v_stage.kind <> 'open' and not app.can(c.country, 'etapas', 'close') then
    raise exception 'Tu rol no puede cerrar conversaciones (mover a %).', v_stage.name using errcode = 'insufficient_privilege';
  end if;

  -- a person's decision wins over the AI, also across funnels (0451: Gabriel moves a lead from Garantías to Ventas
  -- and the AI must not take it back on the next turn)
  if v_actor = 'ai' and c.stage_id is not null and c.stage_actor = 'user' then
    return c.stage_id;
  end if;

  select s.key into v_from_key from public.pipeline_stages s where s.id = c.stage_id;

  update public.conversations
     set stage_id = v_stage.id, stage_entered_at = now(), stage_actor = v_actor, vertical = v_vertical
   where id = c.id;
  -- a person moved it to another funnel: it also goes to that funnel's queue (the assignee stays)
  if v_actor = 'user' and v_vertical is distinct from c.vertical then
    update public.conversations x set queue_id = coalesce((
      select q.id from public.queues q
       where q.country = c.country and q.active and (q.brand is null or q.brand = c.brand)
         and q.vertical = v_vertical and (q.channel_kind is null or q.channel_kind = c.channel_kind)
       order by (q.brand is not null) desc, (q.channel_kind is not null) desc limit 1), x.queue_id)
     where x.id = c.id;
  end if;

  insert into public.stage_events (conversation_id, country, from_stage, to_stage, from_key, to_key, actor, actor_id, reason)
  values (c.id, c.country, c.stage_id, v_stage.id, v_from_key, v_stage.key, v_actor, v_uid, p_reason);

  return v_stage.id;
end $function$;
commit;

-- every way of closing (button, bulk action, direct update): resolving needs «Cerrar» too. Nova and the server
-- (no auth.uid()) are not affected.
begin;
create or replace function kenex_meta.trg_close_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'resolved' and old.status is distinct from 'resolved' and auth.uid() is not null
     and not app.is_platform_admin() and not app.can(new.country, 'etapas', 'close') then
    raise exception 'Tu rol no puede cerrar conversaciones.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
drop trigger if exists trg_close_guard on public.conversations;
create trigger trg_close_guard before update of status on public.conversations for each row execute function kenex_meta.trg_close_guard();
commit;
