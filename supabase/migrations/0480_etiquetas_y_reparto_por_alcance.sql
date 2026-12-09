-- 0480 · Etiquetas automáticas y reparto según el alcance (sigue a 0477–0479; Gabriel, 9-dic-2026)
-- Postventa es un solo embudo dividido con etiquetas: Cashea (pedido pagado con Cashea), Web / WhatsApp (pedido de la
-- tienda web o de WhatsApp) y Al mayor (más de 20 unidades por SKU, intent ventas.mayor de Nova).
-- El reparto automático y las transferencias solo ofrecen asesores cuyo alcance (marcas, embudos, etiquetas) cubre
-- la conversación: un asesor de postventa Cashea no recibe un pedido web.
begin;

-- the label an order gives, by its number: 'cashea' | 'web' | null
create or replace function kenex_meta.order_label(p_ref text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when q.cashea_order_id is not null or q.channel like 'cashea%' then 'cashea' else 'web' end
       from public.order_queue q
      where upper(q.odoo_name) = upper(trim(p_ref)) or upper(q.client_ref) = upper(trim(p_ref))
      order by q.ordered_at desc nulls last limit 1),
    case
      when trim(p_ref) ~ '^\d{7,12}$' then 'cashea'
      when upper(trim(p_ref)) ~ '^SC[UA]\d' then
        case when exists (select 1 from public.shopify_order_refs s where upper(s.name) = upper(trim(p_ref)) and s.cashea_order_id is not null)
             then 'cashea' else 'web' end
      when upper(trim(p_ref)) ~ '^S\d' then 'web'
    end)
$$;

-- adds the label of an automatic rule if the country has it defined and active
create or replace function kenex_meta.add_auto_label(p_conversation_id uuid, p_rule text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_key text;
begin
  if p_rule is null then return; end if;
  select d.key into v_key from public.conversation_label_defs d join public.conversations c on c.country = d.country
   where c.id = p_conversation_id and d.auto_rule = p_rule and d.active limit 1;
  if v_key is null then return; end if;
  update public.conversations set labels = array_append(coalesce(labels, '{}'), v_key)
   where id = p_conversation_id and not (v_key = any (coalesce(labels, '{}')));
end $$;

create or replace function kenex_meta.trg_order_link_label() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform kenex_meta.add_auto_label(new.conversation_id, kenex_meta.order_label(new.ref));
  return null;
end $$;
drop trigger if exists trg_order_link_label on public.conversation_orders;
create trigger trg_order_link_label after insert on public.conversation_orders for each row execute function kenex_meta.trg_order_link_label();

create or replace function kenex_meta.trg_tool_label() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.conversation_id is not null and new.tool = 'cashea_order_status' and coalesce(new.ok, true) then
    perform kenex_meta.add_auto_label(new.conversation_id, 'cashea');
  end if;
  return null;
end $$;
drop trigger if exists trg_tool_label on public.tool_calls;
create trigger trg_tool_label after insert on public.tool_calls for each row execute function kenex_meta.trg_tool_label();

create or replace function kenex_meta.trg_intent_label() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_key text;
begin
  if new.intent = 'ventas.mayor' and new.intent is distinct from old.intent then
    select d.key into v_key from public.conversation_label_defs d where d.country = new.country and d.auto_rule = 'mayor' and d.active limit 1;
    if v_key is not null and not (v_key = any (coalesce(new.labels, '{}'))) then
      new.labels := array_append(coalesce(new.labels, '{}'), v_key);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_intent_label on public.conversations;
create trigger trg_intent_label before update of intent on public.conversations for each row execute function kenex_meta.trg_intent_label();

-- does this person's scope (role + brands + funnels + labels) cover the conversation? (routing and transfers)
create or replace function kenex_meta.user_scope_ok(p_user uuid, p_country text, p_brand text, p_vertical text, p_labels text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
     where m.user_id = p_user and m.active and (m.country is null or m.country = p_country)
       and coalesce((r.permissions->'conversaciones'->>'view')::boolean, false)
       and (m.brands is null or r.key = 'admin' or p_brand is null or p_brand = any (m.brands))
       and (m.verticals is null or p_vertical = any (m.verticals))
       and (m.labels is null or m.labels && coalesce(p_labels, '{}')))
$$;

-- backfill: open conversations with linked orders get their labels now
do $$ declare r record; begin
  for r in select co.conversation_id, co.ref from public.conversation_orders co join public.conversations c on c.id = co.conversation_id
            where c.status <> 'resolved' or c.created_at > now() - interval '30 days' loop
    perform kenex_meta.add_auto_label(r.conversation_id, kenex_meta.order_label(r.ref));
  end loop;
end $$;

-- assign_conversation and transfer targets: scope of the person (generated from the live definitions)
CREATE OR REPLACE FUNCTION public.assign_conversation(p_conversation_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if v_uid is not null and not (app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')) then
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

    select count(*) into v_count from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
     where kenex_meta.user_scope_ok(e.user_id, c.country, c.brand, c.vertical, c.labels);

    select c2.assignee_user_id into v_prev
      from public.conversations c2
     where c2.contact_id = c.contact_id and c2.id <> c.id and c2.assignee_user_id is not null
       and coalesce(c2.last_message_at, c2.created_at) > now() - interval '60 days'
     order by coalesce(c2.last_message_at, c2.created_at) desc
     limit 1;

    for r in
      select e.* from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
       order by (e.user_id = v_prev) desc nulls last, e.last_assigned_at asc nulls first, e.open_count asc, e.user_id
    loop
      perform 1 from public.queue_members qm where qm.id = r.queue_member_id for update skip locked;
      continue when not found;
      -- 0480: only people whose scope (brands, funnels, labels) covers this conversation
      continue when not kenex_meta.user_scope_ok(r.user_id, c.country, c.brand, c.vertical, c.labels);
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
end $function$;

CREATE OR REPLACE FUNCTION public.conversation_transfer_targets(p_conversation_id uuid)
 RETURNS TABLE(user_id uuid, full_name text, role text, online boolean, absent boolean, open_count integer, is_current boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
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
     and (kenex_meta.user_scope_ok(p.id, c.country, c.brand, c.vertical, c.labels) or p.id = c.assignee_user_id)
   order by 2;
end $function$;

commit;
