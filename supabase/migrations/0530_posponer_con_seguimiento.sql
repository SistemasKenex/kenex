-- 0530: «Posponer» a WhatsApp conversation with an automatic follow-up (Kenex, 9-dic-2026): inside the conversation the
-- advisor chooses HOW OFTEN the follow-up goes out (the client's options: every 24, 42 or 72 h) and the approved template.
--
-- Nothing is fixed in code: the interval options and how many follow-ups at most live per country in
-- public.followup_settings (Configuración → Alertas y SLA); the text is the template the advisor picks. The conversation
-- goes to status 'snoozed' (out of the active inbox and of the advisor's cap) and one follow-up per repetition is queued
-- (every N hours). guardian {action:"followups"} sends the due ones (_shared/followups.ts). They are cancelled as soon as
-- the conversation stops being snoozed: the customer writes (motor_ingest reopens it), someone reactivates or closes it.
-- After the last one it wakes up (open) for its advisor.
begin;

create table if not exists public.conversation_followups (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  country text not null,
  step smallint not null check (step between 1 and 10),
  total smallint not null check (total between 1 and 10),
  hours smallint not null check (hours between 1 and 168),
  due_at timestamptz not null,
  template_id uuid not null references public.wa_templates(id),
  variables jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'cancelled', 'failed')),
  cancel_reason text check (cancel_reason in ('cliente_respondio', 'reactivada', 'cerrada', 'reprogramada')),
  attempts smallint not null default 0,
  claimed_at timestamptz,
  sent_at timestamptz,
  wamid text,
  message_id uuid, -- messages is partitioned (no single-column key to reference)
  error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists conversation_followups_due_idx on public.conversation_followups (due_at) where status in ('pending', 'sending');
create index if not exists conversation_followups_conv_idx on public.conversation_followups (conversation_id, step);

alter table public.conversation_followups enable row level security;
drop policy if exists conversation_followups_read on public.conversation_followups;
create policy conversation_followups_read on public.conversation_followups for select to authenticated
  using (app.can_see_conversation(conversation_id));
revoke all on public.conversation_followups from anon, authenticated;
grant select on public.conversation_followups to authenticated;

-- Per country: the interval options the advisor can choose and how many follow-ups at most.
create table if not exists public.followup_settings (
  country text primary key,
  interval_hours int[] not null check (cardinality(interval_hours) between 1 and 6 and 1 <= all(interval_hours) and 168 >= all(interval_hours)),
  max_followups smallint not null check (max_followups between 1 and 10),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.followup_settings enable row level security;
revoke all on public.followup_settings from anon, authenticated;

-- What «Posponer» offers in this country (null = not configured).
create or replace function public.followup_options(p_country text)
returns jsonb
language sql stable security definer set search_path to ''
as $$
  select jsonb_build_object('interval_hours', to_jsonb(f.interval_hours), 'max_followups', f.max_followups)
    from public.followup_settings f where f.country = p_country and auth.uid() is not null
$$;
revoke all on function public.followup_options(text) from public, anon;
grant execute on function public.followup_options(text) to authenticated;

-- Posponer: validates the interval (one of the country's options) and the template (approved, same WhatsApp number as
-- the conversation), replaces pending follow-ups, snoozes until the last one and leaves a private note with the plan.
create or replace function public.snooze_conversation(p_conversation_id uuid, p_template_id uuid, p_interval_hours int, p_variables jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  c public.conversations%rowtype;
  t record;
  cfg public.followup_settings%rowtype;
  v_account uuid;
  v_until timestamptz;
  i int;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation not found' using errcode = 'no_data_found'; end if;
  if not app.can_update_conversation(c.id) or not app.can(c.country, 'plantillas', 'send') then
    raise exception 'Tu rol no puede posponer con seguimiento' using errcode = 'insufficient_privilege';
  end if;
  select * into cfg from public.followup_settings where country = c.country;
  if not found then raise exception 'El seguimiento automático no está configurado en este país' using errcode = '22023'; end if;
  if p_interval_hours is null or not (p_interval_hours = any(cfg.interval_hours)) then
    raise exception 'Ese intervalo no está entre las opciones configuradas' using errcode = '22023';
  end if;
  if c.channel_kind <> 'whatsapp' then raise exception 'El seguimiento automático es solo por WhatsApp' using errcode = '22023'; end if;
  if c.status not in ('open', 'pending', 'snoozed') then raise exception 'La conversación está cerrada' using errcode = '22023'; end if;
  select i2.channel_account_id into v_account from public.inboxes i2 where i2.id = c.inbox_id;
  select w.id, w.name, w.status, w.country, w.brand, w.channel_account_id into t from public.wa_templates w where w.id = p_template_id;
  if t.id is null or t.status <> 'approved' then raise exception 'La plantilla no está aprobada por Meta' using errcode = '22023'; end if;
  if t.country <> c.country or (c.brand is not null and t.brand is distinct from c.brand) or t.channel_account_id is distinct from v_account then
    raise exception 'Esa plantilla es de otra marca o de otro número' using errcode = '22023';
  end if;
  if not exists (select 1 from public.contact_identities ci where ci.contact_id = c.contact_id and ci.channel_account_id = v_account) then
    raise exception 'El cliente no tiene WhatsApp en este número' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_variables, '{}'::jsonb)) <> 'object' then raise exception 'Variables inválidas' using errcode = '22023'; end if;

  update public.conversation_followups set status = 'cancelled', cancel_reason = 'reprogramada'
   where conversation_id = c.id and status = 'pending';
  for i in 1 .. cfg.max_followups loop
    insert into public.conversation_followups (conversation_id, country, step, total, hours, due_at, template_id, variables, created_by)
    values (c.id, c.country, i, cfg.max_followups, p_interval_hours, now() + make_interval(hours => i * p_interval_hours), t.id,
            coalesce(p_variables, '{}'::jsonb), auth.uid());
  end loop;
  v_until := now() + make_interval(hours => cfg.max_followups * p_interval_hours);
  update public.conversations set status = 'snoozed', snoozed_until = v_until where id = c.id;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'user', auth.uid(), 'note', true,
          format('Pospuesta con seguimiento automático cada %s h (hasta %s veces) con la plantilla «%s». Si el cliente responde, se cancela.',
                 p_interval_hours, cfg.max_followups, t.name),
          jsonb_build_object('snooze', jsonb_build_object('interval_hours', p_interval_hours, 'times', cfg.max_followups, 'template', t.name, 'until', v_until)));
  return jsonb_build_object('ok', true, 'interval_hours', p_interval_hours, 'times', cfg.max_followups, 'until', v_until);
end $$;
revoke all on function public.snooze_conversation(uuid, uuid, int, jsonb) from public, anon;
grant execute on function public.snooze_conversation(uuid, uuid, int, jsonb) to authenticated;

-- Leaving 'snoozed' by any path (customer reply, «Reactivar», close) clears the date and cancels what is pending.
create or replace function kenex_meta.followups_on_unsnooze()
returns trigger
language plpgsql security definer set search_path to ''
as $$
begin
  new.snoozed_until := null;
  update public.conversation_followups
     set status = 'cancelled',
         cancel_reason = case when new.status = 'resolved' then 'cerrada'
                              when new.last_inbound_at is distinct from old.last_inbound_at then 'cliente_respondio'
                              else 'reactivada' end
   where conversation_id = new.id and status = 'pending';
  return new;
end $$;
revoke all on function kenex_meta.followups_on_unsnooze() from public, anon, authenticated;
drop trigger if exists trg_conversations_followups_unsnooze on public.conversations;
create trigger trg_conversations_followups_unsnooze before update of status on public.conversations
  for each row when (old.status = 'snoozed' and new.status <> 'snoozed') execute function kenex_meta.followups_on_unsnooze();

-- guardian: due follow-ups of conversations still snoozed (a 'sending' older than 5 min is taken again).
create or replace function public.motor_followups_claim(p_limit int default 30)
returns table (id uuid, conversation_id uuid, country text, step smallint, total smallint, template_id uuid, variables jsonb,
               channel_account_id uuid, wa_id text, attempts smallint)
language plpgsql security definer set search_path to ''
as $$
begin
  return query
  with due as (
    select f.id from public.conversation_followups f join public.conversations c on c.id = f.conversation_id
     where c.status = 'snoozed' and f.due_at <= now()
       and (f.status = 'pending' or (f.status = 'sending' and f.claimed_at < now() - interval '5 minutes'))
     order by f.due_at limit greatest(1, least(p_limit, 100)) for update of f skip locked
  ), upd as (
    update public.conversation_followups f set status = 'sending', claimed_at = now(), attempts = f.attempts + 1
      from due where f.id = due.id returning f.*
  )
  select u.id, u.conversation_id, u.country, u.step, u.total, u.template_id, u.variables, i.channel_account_id, ci.external_id, u.attempts
    from upd u join public.conversations c on c.id = u.conversation_id
    join public.inboxes i on i.id = c.inbox_id
    left join public.contact_identities ci on ci.contact_id = c.contact_id and ci.channel_account_id = i.channel_account_id;
end $$;
revoke all on function public.motor_followups_claim(int) from public, anon, authenticated;
grant execute on function public.motor_followups_claim(int) to service_role;

create or replace function public.motor_followup_record(p_id uuid, p_status text, p_wamid text default null, p_message_id uuid default null,
                                                        p_error text default null, p_retry_at timestamptz default null)
returns void
language plpgsql security definer set search_path to ''
as $$
begin
  if p_status not in ('sent', 'failed', 'pending') then raise exception 'estado inválido' using errcode = '22023'; end if;
  update public.conversation_followups
     set status = p_status, wamid = p_wamid, message_id = p_message_id, error = left(p_error, 300),
         sent_at = case when p_status = 'sent' then now() else sent_at end,
         due_at = coalesce(p_retry_at, due_at), claimed_at = null
   where id = p_id and status = 'sending';
end $$;
revoke all on function public.motor_followup_record(uuid, text, text, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.motor_followup_record(uuid, text, text, uuid, text, timestamptz) to service_role;

-- After the last follow-up (nothing pending or being sent) the conversation is back in its advisor's inbox.
create or replace function kenex_meta.followups_wake_sweep()
returns int
language plpgsql security definer set search_path to ''
as $$
declare v_n int;
begin
  update public.conversations c set status = 'open'
   where c.status = 'snoozed' and c.snoozed_until <= now()
     and not exists (select 1 from public.conversation_followups f where f.conversation_id = c.id and f.status in ('pending', 'sending'));
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function kenex_meta.followups_wake_sweep() from public, anon, authenticated;

-- Alertas y SLA: the follow-up options of the country next to the other times.
create or replace function public.admin_alert_settings(p_country text)
returns jsonb
language plpgsql stable security definer set search_path to ''
as $function$
declare
  v jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'configuracion', 'view')) then
    raise exception 'Sin permiso para ver la configuración' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'watchdog_enabled', coalesce((select (value #>> '{}')::boolean from public.settings where key = 'watchdog_enabled'), true),
    'watchdog_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'watchdog_minutes'), 3),
    'advisor_idle_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_idle_minutes'), 30),
    'advisor_inactive_release_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_inactive_release_minutes'), 60),
    'followup', (select jsonb_build_object('interval_hours', to_jsonb(f.interval_hours), 'max_followups', f.max_followups)
                   from public.followup_settings f where f.country = p_country),
    'default_sla', 15,
    'queues', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'brand', q.brand, 'sla_first_reply_min', q.sla_first_reply_min) order by q.name)
                          from public.queues q where q.country = p_country), '[]'::jsonb)
  ) into v;
  return v;
end $function$;

create or replace function public.admin_alert_settings_set(p_country text, p_values jsonb)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  v_n int;
  q jsonb;
  v_hours int[];
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'configuracion', 'edit')) then
    raise exception 'Solo administración cambia estos tiempos' using errcode = '42501';
  end if;
  if p_values ? 'watchdog_enabled' then
    if jsonb_typeof(p_values -> 'watchdog_enabled') <> 'boolean' then raise exception 'Vigilante: sí o no' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('watchdog_enabled', p_values -> 'watchdog_enabled', now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'watchdog_minutes' then
    v_n := (p_values ->> 'watchdog_minutes')::int;
    if v_n is null or v_n < 1 or v_n > 60 then raise exception 'Vigilante: entre 1 y 60 minutos' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('watchdog_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'advisor_idle_minutes' then
    v_n := (p_values ->> 'advisor_idle_minutes')::int;
    if v_n is null or v_n < 5 or v_n > 480 then raise exception 'Asesor sin responder: entre 5 y 480 minutos' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('advisor_idle_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'advisor_inactive_release_minutes' then
    v_n := (p_values ->> 'advisor_inactive_release_minutes')::int;
    if v_n is null or v_n < 0 or v_n > 480 or (v_n > 0 and v_n < 10) then
      raise exception 'Devolver al reparto: entre 10 y 480 minutos, o 0 para apagarlo' using errcode = '22023';
    end if;
    insert into public.settings (key, value, updated_at) values ('advisor_inactive_release_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'followup' then
    select array_agg(h::int order by ord) into v_hours
      from jsonb_array_elements_text(p_values #> '{followup,interval_hours}') with ordinality as x(h, ord);
    v_n := (p_values #>> '{followup,max_followups}')::int;
    if coalesce(cardinality(v_hours), 0) not between 1 and 6
       or exists (select 1 from unnest(v_hours) with ordinality u(h, k) where h < 1 or h > 168 or (k > 1 and h <= v_hours[k - 1])) then
      raise exception 'Seguimiento: de 1 a 6 intervalos, de menor a mayor, entre 1 y 168 horas' using errcode = '22023';
    end if;
    if v_n is null or v_n < 1 or v_n > 10 then raise exception 'Seguimiento: entre 1 y 10 envíos' using errcode = '22023'; end if;
    insert into public.followup_settings (country, interval_hours, max_followups, updated_at, updated_by)
    values (p_country, v_hours, v_n, now(), auth.uid())
    on conflict (country) do update set interval_hours = excluded.interval_hours, max_followups = excluded.max_followups,
                                       updated_at = now(), updated_by = auth.uid();
  end if;
  for q in select * from jsonb_array_elements(coalesce(p_values -> 'queues', '[]'::jsonb)) loop
    v_n := nullif(q ->> 'sla_first_reply_min', '')::int;
    if v_n is not null and (v_n < 1 or v_n > 1440) then raise exception 'SLA: entre 1 y 1440 minutos (vacío = 15)' using errcode = '22023'; end if;
    update public.queues set sla_first_reply_min = v_n where id = (q ->> 'id')::uuid and country = p_country;
  end loop;
end $function$;
revoke all on function public.admin_alert_settings(text) from public, anon;
revoke all on function public.admin_alert_settings_set(text, jsonb) from public, anon;
grant execute on function public.admin_alert_settings(text) to authenticated;
grant execute on function public.admin_alert_settings_set(text, jsonb) to authenticated;

-- Venezuela: the options the client asked for (every 24, 42 or 72 h); 3 follow-ups at most. Editable in Alertas y SLA.
insert into public.followup_settings (country, interval_hours, max_followups) values ('VE', array[24, 42, 72], 3) on conflict (country) do nothing;

-- Every minute: wake the finished ones and, only when something is due, call guardian.
select cron.unschedule('kenex-followups') where exists (select 1 from cron.job where jobname = 'kenex-followups');
select cron.schedule('kenex-followups', '* * * * *', $c$select kenex_meta.followups_wake_sweep();
select public.motor_call('guardian', '{"action":"followups"}'::jsonb, 60000)
 where exists (select 1 from public.conversation_followups f join public.conversations c on c.id = f.conversation_id
                where c.status = 'snoozed' and f.status in ('pending', 'sending') and f.due_at <= now())$c$);

commit;
