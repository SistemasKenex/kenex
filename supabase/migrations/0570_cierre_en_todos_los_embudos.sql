-- 0570 · Cierre automático en todos los embudos (Gabriel, 13-dic-2026: «el cierre automático debe ser en todos los
-- embudos»). Hasta ahora close_quiet_sweep solo cerraba Pedidos, Información y las que no tienen embudo; Ventas y
-- Garantías quedaban abiertas para siempre (≈640 en Ventas el 13-dic).
--  · Misma regla para todas: sin respuesta del cliente en 3 h (o 24 h si quedó una pregunta nuestra), sin asesor
--    pendiente, sin pausa de la IA. Pedidos e Información siguen pasando a su etapa de cierre; Ventas y Garantías se
--    cierran conservando su etapa (no se marcan Ganada/Perdida ni aprobada/rechazada por silencio).
--  · motor_ingest: si el cliente vuelve a escribir en una conversación cerrada en una etapa abierta, se reabre en esa
--    misma etapa; solo vuelve a la primera etapa si se había cerrado en una etapa de cierre (como antes).
--  · El rezago de hoy se cierra una sola vez sin encuesta (kenex.skip_csat, igual que la limpieza de 0469).
-- Aplicar por archivo (python -I scripts/supa_sql.py - < este archivo); va en una sola transacción.
begin;

create or replace function kenex_meta.close_quiet_sweep()
 returns integer
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
  v_hours int := coalesce((select (value #>> '{}')::int from public.settings where key = 'quiet_close_hours'), 3);
  v_wait  int := coalesce((select (value #>> '{}')::int from public.settings where key = 'waiting_customer_close_hours'), 24);
  r record;
  v_n int := 0;
begin
  for r in
    select c.id, c.vertical, c.handled_by, c.status
      from public.conversations c
      left join public.pipeline_stages s on s.id = c.stage_id
     where c.status in ('open', 'pending')
       and (c.last_message_direction = 'out'
            -- 0568: the customer wrote last but Nova read it and chose not to reply («gracias», a sticker, «ok»)
            or (c.handled_by = 'ai' and exists (
                  select 1 from (select ar.outcome, ar.created_at from public.ai_runs ar
                                  where ar.conversation_id = c.id order by ar.created_at desc limit 1) lr
                   where lr.outcome = 'silent' and lr.created_at >= c.last_message_at)))
       and c.last_message_at < now() - make_interval(hours => case when c.status = 'pending' then v_wait else v_hours end)
       and c.agent_due_at is null
       and not c.awaiting_advisor
       -- 0570: every funnel (before: only pedidos, info and none)
       and (coalesce(s.kind, 'open') = 'open' or c.stage_actor = 'ai')
       and ((c.handled_by = 'ai' and not coalesce(c.ai_paused, false))
            or (c.handled_by = 'human' and c.human_replied_at is not null))
     order by c.last_message_at
     limit 500
  loop
    begin
      if r.status = 'open' and kenex_meta.last_public_is_question(r.id) then
        update public.conversations set status = 'pending' where id = r.id and status = 'open';
        continue;
      end if;
      -- Pedidos and Información have a closing stage for this; Ventas and Garantías keep theirs (silence is neither won
      -- nor lost) and the conversation alone is closed.
      if r.vertical in ('pedidos', 'info') then
        perform public.move_stage(r.id,
          case when r.handled_by = 'human' and r.vertical = 'pedidos' then 'resolved' else 'answered' end,
          'rule', format('sin respuesta del cliente en %s h', case when r.status = 'pending' then v_wait else v_hours end));
      end if;
      update public.conversations set status = 'resolved', resolved_at = now() where id = r.id and status <> 'resolved';
      v_n := v_n + 1;
    exception when others then
      null;
    end;
  end loop;
  return v_n;
end $function$;

CREATE OR REPLACE FUNCTION public.motor_ingest(p_conversation_id uuid, p_source text, p_external_key text, p_kind text, p_body text, p_payload jsonb DEFAULT NULL::jsonb, p_client_msg_id text DEFAULT NULL::text, p_external_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_debounce int;
  v_ai_mode text;
  v_id uuid;
  v_at timestamptz;
  v_prev kenex_motor.inbound_events%rowtype;
  v_due timestamptz;
  v_kind text;
  v_pipe uuid;
  v_back text;
  v_back_user uuid;
  v_attended boolean;
begin
  insert into kenex_motor.inbound_events (source, external_key, conversation_id)
  values (p_source, p_external_key, p_conversation_id)
  on conflict do nothing;
  if not found then
    select * into v_prev from kenex_motor.inbound_events where source = p_source and external_key = p_external_key;
    return jsonb_build_object('duplicate', true, 'message_id', v_prev.message_id);
  end if;

  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id; end if;
  select debounce_ms, ai_mode into v_debounce, v_ai_mode from public.inboxes where id = c.inbox_id;

  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, client_msg_id, external_id)
  values (c.id, c.country, 'in', 'contact', coalesce(p_kind, 'text'), left(p_body, 4000), p_payload, p_client_msg_id, p_external_id)
  returning id, created_at into v_id, v_at;
  update kenex_motor.inbound_events set message_id = v_id where source = p_source and external_key = p_external_key;

  if c.status = 'resolved' then
    -- 0469 (Gabriel, 8-dic): the customer came back. The conversation opens again in the first stage of its funnel
    -- (Consulta / Nuevo / Solicitud) and Nova attends it; if Nova passes it to a person, assign_conversation prefers
    -- the advisor of the last 60 days. Never fails the ingest.
    begin
      select s.kind, s.pipeline_id into v_kind, v_pipe from public.pipeline_stages s where s.id = c.stage_id;
      -- 0570 (Gabriel, 13-dic): only a case that was closed in a closing stage starts over; one closed by silence in an
      -- open stage (Ventas «Link de compra enviado», a warranty in review) keeps its stage.
      if v_pipe is not null and v_kind is distinct from 'open' then
        select s.key into v_back from public.pipeline_stages s
         where s.pipeline_id = v_pipe and s.kind = 'open' and s.active order by s.position limit 1;
        if v_back is not null then
          perform public.move_stage(c.id, v_back, 'rule', 'el cliente volvió a escribir',
                                    (select p.vertical from public.pipelines p where p.id = v_pipe));
        end if;
      end if;
    exception when others then
      null;
    end;
    update public.conversations set status = 'open', snoozed_until = null, resolved_at = null where id = c.id;
    -- 0501 (Gabriel, 9-dic): the advisor who last answered gets it back if active in the round robin; Nova covers until
    -- that person writes (same as a handoff). Otherwise, as before: Nova attends.
    begin
      v_back_user := kenex_meta.reopen_to_last_advisor(c.id);
    exception when others then
      v_back_user := null;
    end;
    -- 0557 (PEN-15681): the last advisor is not available but a person had answered this case: another eligible advisor
    -- of the same queue takes it (or it waits in the queue as human-handled); never Nova. Never fails the ingest.
    v_attended := false;
    if v_back_user is null then
      begin
        v_attended := kenex_meta.reopen_attended_case(c.id);
      exception when others then
        v_attended := false;
      end;
    end if;
    if v_back_user is not null or v_attended then
      c.handled_by := 'human';
      c.ai_paused := false;
      c.human_replied_at := null;
    elsif v_ai_mode <> 'off' then
      update public.conversations
         set handled_by = 'ai', ai_paused = false, assignee_user_id = null, assigned_at = null, human_replied_at = null
       where id = c.id;
      c.handled_by := 'ai';
      c.ai_paused := false;
      c.human_replied_at := null;
    end if;
    c.status := 'open';
  elsif c.status in ('snoozed', 'pending') then
    -- 0556: a case waiting for the customer («Esperando al cliente») opens again when the customer writes;
    -- same assignee and same handler, nothing else changes
    update public.conversations set status = 'open', snoozed_until = null where id = c.id;
    c.status := 'open';
  end if;

  if app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and v_ai_mode <> 'off' then
    v_due := now() + make_interval(secs => coalesce(v_debounce, 2000) / 1000.0);
    update public.conversations set agent_due_at = v_due where id = c.id;
  end if;

  return jsonb_build_object('duplicate', false, 'message_id', v_id, 'created_at', v_at, 'due_at', v_due,
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by,
                            'ai_active', app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and v_ai_mode <> 'off');
end $function$;

-- the backlog: closed once, without surveys for chats that went quiet days ago
select set_config('kenex.skip_csat', 'on', true);
select kenex_meta.close_quiet_sweep() as backlog_1;
select kenex_meta.close_quiet_sweep() as backlog_2;
select set_config('kenex.skip_csat', 'off', true);

commit;
