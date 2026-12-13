-- 0568 · Cierre automático también cuando el cliente se despide y Nova no contesta (Gabriel, 13-dic-2026: «arreglar lo
-- del cierre automático, los que terminan en gracias»). close_quiet_sweep solo cerraba si el último mensaje era nuestro;
-- tras un «gracias», un sticker o una respuesta automática de otro negocio Nova decide no responder (ai_runs.outcome =
-- 'silent') y el último mensaje queda del cliente: la conversación seguía abierta para siempre. Ahora un turno silencioso
-- de Nova posterior al último mensaje cuenta como «nuestro turno» y aplica la misma regla de 3 h y los mismos embudos
-- (pedidos, info y sin embudo; Ventas sigue sin cierre automático, como antes).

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
            -- 0568: the customer wrote last but Nova read it and chose not to reply («gracias», a sticker, «ok»): the
            -- turn is ours as much as after an outbound message (seen 13-dic: 12 AI cases open since 10/11-dic).
            or (c.handled_by = 'ai' and exists (
                  select 1 from (select ar.outcome, ar.created_at from public.ai_runs ar
                                  where ar.conversation_id = c.id order by ar.created_at desc limit 1) lr
                   where lr.outcome = 'silent' and lr.created_at >= c.last_message_at)))
       and c.last_message_at < now() - make_interval(hours => case when c.status = 'pending' then v_wait else v_hours end)
       and c.agent_due_at is null
       and not c.awaiting_advisor
       and (c.vertical is null or c.vertical in ('pedidos', 'info'))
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
      if r.vertical is not null then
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
