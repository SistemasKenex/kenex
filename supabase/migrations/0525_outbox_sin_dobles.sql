-- 0525 · Envíos que se quedaban «Enviando…» y mensajes repetidos (Gabriel, 9-dic-2026: Jeyker envía, da Enter, el botón
-- se queda en «Enviando» y tiene que refrescar).
-- Causas encontradas:
-- 1) send-message esperaba a vaciar las 5 salidas MÁS VIEJAS de la cola (no la suya) una por una: con cola acumulada,
--    el asesor esperaba los envíos de otros (y de la IA). Ahora reclama solo su propio mensaje y lo manda en segundo
--    plano: responde al instante.
-- 2) motor_outbox_claim daba por «colgada» una salida 'sending' según su created_at (> 2 min), no según cuándo la tomó
--    un trabajador: con cola de más de 2 min, varios trabajadores tomaban a la vez la misma salida mientras otro la
--    estaba enviando (attempts subía a 5 sin error; posibles dobles a clientes: 210 salidas con 5 intentos en 6 h).
--    Ahora cuenta desde claimed_at y espera 3 min.
-- 3) Las que llegaban a 5 intentos sin respuesta se quedaban 'sending' para siempre (ni enviadas ni fallidas): ahora
--    pasan a 'failed' y el mensaje muestra «No entregado».
alter table kenex_motor.outbox add column if not exists claimed_at timestamptz;

create or replace function public.motor_outbox_claim(p_limit integer default 20)
returns setof kenex_motor.outbox language plpgsql security definer set search_path = '' as $$
begin
  -- 5 attempts without an answer: give up, so the advisor sees «No entregado» instead of «…» forever
  with dead as (
    update kenex_motor.outbox o set status = 'failed', last_error = coalesce(o.last_error, 'Sin confirmación de Meta tras 5 intentos')
     where o.status = 'sending' and o.attempts >= 5 and coalesce(o.claimed_at, o.created_at) < now() - interval '5 minutes'
    returning o.message_id, o.message_created_at
  )
  update public.messages m set delivery_status = 'failed'
    from dead d where m.id = d.message_id and m.created_at = d.message_created_at and m.delivery_status = 'pending';

  return query
  update kenex_motor.outbox o set status = 'sending', attempts = attempts + 1, claimed_at = now()
   where o.id in (select id from kenex_motor.outbox
                   where status = 'pending'
                      or (status = 'sending' and coalesce(claimed_at, created_at) < now() - interval '3 minutes' and attempts < 5)
                   order by created_at limit p_limit for update skip locked)
  returning o.*;
end $$;

-- claim exactly these messages (send-message: the advisor's own message, nothing else)
create or replace function public.motor_outbox_claim_messages(p_message_ids uuid[])
returns setof kenex_motor.outbox language sql security definer set search_path = '' as $$
  update kenex_motor.outbox o set status = 'sending', attempts = attempts + 1, claimed_at = now()
   where o.id in (select id from kenex_motor.outbox where message_id = any (p_message_ids) and status = 'pending' for update skip locked)
  returning o.*;
$$;
revoke all on function public.motor_outbox_claim_messages(uuid[]) from public, anon, authenticated;
grant execute on function public.motor_outbox_claim_messages(uuid[]) to service_role;

-- order inside a conversation: a worker does not take rows of a conversation another worker is sending right now
-- (the bubbles of one reply must arrive in order); it takes them on the next pass
create or replace function public.motor_outbox_claim(p_limit integer default 20)
returns setof kenex_motor.outbox language plpgsql security definer set search_path = '' as $$
begin
  with dead as (
    update kenex_motor.outbox o set status = 'failed', last_error = coalesce(o.last_error, 'Sin confirmación de Meta tras 5 intentos')
     where o.status = 'sending' and o.attempts >= 5 and coalesce(o.claimed_at, o.created_at) < now() - interval '5 minutes'
    returning o.message_id, o.message_created_at
  )
  update public.messages m set delivery_status = 'failed'
    from dead d where m.id = d.message_id and m.created_at = d.message_created_at and m.delivery_status = 'pending';

  return query
  update kenex_motor.outbox o set status = 'sending', attempts = attempts + 1, claimed_at = now()
   where o.id in (select x.id from kenex_motor.outbox x
                   where (x.status = 'pending'
                          or (x.status = 'sending' and coalesce(x.claimed_at, x.created_at) < now() - interval '3 minutes' and x.attempts < 5))
                     and not exists (select 1 from kenex_motor.outbox y
                                      where y.conversation_id = x.conversation_id and y.id <> x.id and y.status = 'sending'
                                        and coalesce(y.claimed_at, y.created_at) >= now() - interval '3 minutes')
                   order by x.created_at limit p_limit for update skip locked)
  returning o.*;
end $$;

create or replace function public.motor_outbox_claim_messages(p_message_ids uuid[])
returns setof kenex_motor.outbox language sql security definer set search_path = '' as $$
  update kenex_motor.outbox o set status = 'sending', attempts = attempts + 1, claimed_at = now()
   where o.id in (select x.id from kenex_motor.outbox x
                   where x.message_id = any (p_message_ids) and x.status = 'pending'
                     and not exists (select 1 from kenex_motor.outbox y
                                      where y.conversation_id = x.conversation_id and y.id <> x.id
                                        and (y.status = 'sending' and coalesce(y.claimed_at, y.created_at) >= now() - interval '3 minutes'
                                             or (y.status = 'pending' and y.created_at < x.created_at)))
                   for update skip locked)
  returning o.*;
$$;
create index if not exists outbox_conv_status on kenex_motor.outbox (conversation_id, status);

-- the sweep drains the outbox through send-message ({flush}), apart from agent-turn (AI turns can take a minute)
create or replace function public.motor_sweep()
returns integer language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.conversations set agent_due_at = null
   where agent_due_at is not null and not app.ai_active(handled_by, ai_paused, human_replied_at, status);
  select count(*) into n from public.conversations
   where agent_due_at is not null and agent_due_at <= now() and (agent_lock_until is null or agent_lock_until < now())
     and app.ai_active(handled_by, ai_paused, human_replied_at, status);
  if exists (select 1 from kenex_motor.outbox where status = 'pending'
                or (status = 'sending' and coalesce(claimed_at, created_at) < now() - interval '3 minutes')) then
    perform public.motor_call('send-message', jsonb_build_object('flush', true, 'limit', 30), 60000);
  end if;
  if n > 0 or exists (select 1 from kenex_motor.webhook_events where processed_at is null and created_at < now() - interval '30 seconds') then
    perform public.motor_call('agent-turn', jsonb_build_object('sweep', true, 'due', n));
  end if;
  return n;
end $$;

-- everything a send needs (recipient, channel account), for a whole batch in one call: each PostgREST round trip from
-- the edge costs ~0.7 s, and a send used to make four of them before reaching Meta
create or replace function public.motor_outbox_targets(p_ids uuid[])
returns table (outbox_id uuid, account_id uuid, kind text, external_id text, token_secret_name text, status text, recipient text)
language sql stable security definer set search_path = '' as $$
  select o.id, a.id, a.kind, a.external_id, a.token_secret_name, a.status,
         (select ci.external_id from public.contact_identities ci where ci.contact_id = c.contact_id and ci.channel_account_id = a.id limit 1)
    from kenex_motor.outbox o
    join public.conversations c on c.id = o.conversation_id
    join public.inboxes i on i.id = c.inbox_id
    join public.channel_accounts a on a.id = i.channel_account_id
   where o.id = any (p_ids);
$$;
revoke all on function public.motor_outbox_targets(uuid[]) from public, anon, authenticated;
grant execute on function public.motor_outbox_targets(uuid[]) to service_role;
notify pgrst, 'reload schema';

-- agent-turn asks for a drain in a fresh send-message call instead of sending from its own (busy) isolate
create or replace function public.motor_outbox_kick()
returns void language sql security definer set search_path = '' as $$
  select public.motor_call('send-message', jsonb_build_object('flush', true, 'limit', 30), 60000);
$$;
revoke all on function public.motor_outbox_kick() from public, anon, authenticated;
grant execute on function public.motor_outbox_kick() to service_role;
notify pgrst, 'reload schema';
