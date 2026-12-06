-- 0448 · Encuesta de satisfacción al cierre (Gabriel, 6-dic-2026: A1, B2, C1, D1 + módulo de resultados).
-- A1: se dispara cuando la conversación pasa a una etapa de cierre (Ganada, Perdida, Resuelta, Cerrada · aprobada /
--     rechazada: pipeline_stages.kind won | lost | closed) o se marca resuelta. Una vez por conversación y como máximo
--     una por cliente cada 7 días (settings.csat_cooldown_days).
-- B2: una pregunta de 0 a 10 («¿qué tan probable es que nos recomiendes?», NPS) más un comentario opcional.
-- C1: sale a los 10 minutos del cierre (settings.csat_delay_minutes); si en ese rato la reabren, no sale.
-- D1: también a las ventas perdidas.
-- Canales: chat web (botones 0-10 dentro del chat), WhatsApp e Instagram (enlace a /s/<token>), solo dentro de la
-- ventana de 24 h de Meta (fuera de ella haría falta una plantilla aprobada).
-- Datos: csat_surveys (una fila por conversación). La leen admin y supervisor del país (con el alcance de marca, 0446);
-- nadie escribe desde el cliente: el disparo es un trigger, el envío un cron y la respuesta pasa por la Edge Function
-- webchat con el token de la encuesta (csat_get / csat_submit, solo service_role).

insert into public.settings (key, value) values
  ('csat_enabled', 'true'::jsonb),
  ('csat_delay_minutes', '10'::jsonb),
  ('csat_cooldown_days', '7'::jsonb),
  ('public_app_url', '"https://kenex.vercel.app"'::jsonb)
on conflict (key) do nothing;

create table if not exists public.csat_surveys (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  country text not null,
  brand text,
  channel_kind text not null,
  contact_id uuid,
  assignee_user_id uuid references public.profiles(id) on delete set null,
  handled_by text,
  close_kind text not null check (close_kind in ('won', 'lost', 'closed', 'resolved')),
  stage_key text,
  stage_name text,
  token text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  status text not null default 'pending' check (status in ('pending', 'sent', 'answered', 'cancelled', 'skipped')),
  skip_reason text,
  due_at timestamptz not null,
  sent_at timestamptz,
  answered_at timestamptz,
  score smallint check (score between 0 and 10),
  comment text check (char_length(comment) <= 1000),
  message_id uuid,
  is_test boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists csat_surveys_conversation_uq on public.csat_surveys (conversation_id);
create index if not exists csat_surveys_country_created_idx on public.csat_surveys (country, created_at desc);
create index if not exists csat_surveys_pending_idx on public.csat_surveys (due_at) where status = 'pending';
create index if not exists csat_surveys_contact_idx on public.csat_surveys (contact_id, sent_at desc);

alter table public.csat_surveys enable row level security;
drop policy if exists csat_surveys_read on public.csat_surveys;
create policy csat_surveys_read on public.csat_surveys for select to authenticated
  using (app.is_platform_admin() or (app.has_role(country, array['admin', 'supervisor']) and app.brand_ok(country, brand)));
revoke all on public.csat_surveys from anon, authenticated;
grant select on public.csat_surveys to authenticated;

-- ---------- trigger: a conversation closes → schedule its survey ----------
create or replace function kenex_meta.csat_on_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_close text;
  v_kind text;
  v_key text;
  v_name text;
  v_delay int;
begin
  if new.status = 'resolved' and old.status is distinct from 'resolved' then
    v_close := 'resolved';
  end if;
  if new.stage_id is not null then
    select s.kind, s.key, s.name into v_kind, v_key, v_name from public.pipeline_stages s where s.id = new.stage_id;
    if new.stage_id is distinct from old.stage_id and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;
    elsif v_close is not null and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;  -- resolved while already in a closing stage: keep the stage's kind (won/lost) for the analytics
    end if;
  end if;
  if v_close is null then return null; end if;
  if new.last_inbound_at is null then return null; end if;               -- the customer never wrote
  if new.channel_kind not in ('webchat', 'whatsapp', 'instagram') then return null; end if;
  if exists (select 1 from public.csat_surveys x where x.conversation_id = new.id) then return null; end if;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_delay_minutes'), 10) into v_delay;
  insert into public.csat_surveys (conversation_id, country, brand, channel_kind, contact_id, assignee_user_id, handled_by,
                                   close_kind, stage_key, stage_name, due_at, is_test)
  values (new.id, new.country, new.brand, new.channel_kind, new.contact_id, new.assignee_user_id, new.handled_by,
          v_close, v_key, v_name, now() + make_interval(mins => greatest(v_delay, 0)), coalesce('test' = any(new.labels), false))
  on conflict (conversation_id) do nothing;
  return null;
end $$;

drop trigger if exists trg_conversations_csat on public.conversations;
create trigger trg_conversations_csat after update of status, stage_id on public.conversations
  for each row execute function kenex_meta.csat_on_close();

-- ---------- cron: send the surveys that are due ----------
create or replace function public.csat_dispatch(p_limit int default 50)
returns int
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
  v_kind text;
  v_key text;
  v_name text;
  v_enabled boolean;
  v_cooldown int;
  v_base text;
  v_url text;
  v_brand text;
  v_body text;
  v_msg uuid;
  v_at timestamptz;
  v_skip text;
  n int := 0;
begin
  select coalesce((select (value #>> '{}')::boolean from public.settings where key = 'csat_enabled'), true) into v_enabled;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_cooldown_days'), 7) into v_cooldown;
  select coalesce((select value #>> '{}' from public.settings where key = 'public_app_url'), 'https://kenex.vercel.app') into v_base;
  for r in
    select s.id, s.token, s.conversation_id, s.close_kind, s.contact_id, c.country, c.status, c.stage_id, c.channel_kind,
           c.window_expires_at, c.last_inbound_at, c.brand, c.assignee_user_id, c.handled_by
      from public.csat_surveys s join public.conversations c on c.id = s.conversation_id
     where s.status = 'pending' and s.due_at <= now()
     order by s.due_at
     limit greatest(1, least(p_limit, 200))
     for update of s skip locked
  loop
    v_kind := null; v_key := null; v_name := null; v_skip := null;
    if r.stage_id is not null then
      select st.kind, st.key, st.name into v_kind, v_key, v_name from public.pipeline_stages st where st.id = r.stage_id;
    end if;
    if not (r.status = 'resolved' or v_kind in ('won', 'lost', 'closed')) then
      update public.csat_surveys set status = 'cancelled', skip_reason = 'reabierta' where id = r.id;
      continue;
    end if;
    if not v_enabled then
      v_skip := 'desactivada';
    elsif r.contact_id is not null and exists (
        select 1 from public.csat_surveys x
         where x.contact_id = r.contact_id and x.id <> r.id and x.status in ('sent', 'answered')
           and x.sent_at > now() - make_interval(days => v_cooldown)) then
      v_skip := 'enviada_hace_poco';
    elsif r.channel_kind = 'whatsapp' and (r.window_expires_at is null or r.window_expires_at <= now()) then
      v_skip := 'fuera_ventana_24h';
    elsif r.channel_kind = 'instagram' and (r.last_inbound_at is null or r.last_inbound_at <= now() - interval '24 hours') then
      v_skip := 'fuera_ventana_24h';
    end if;
    if v_skip is not null then
      update public.csat_surveys set status = 'skipped', skip_reason = v_skip where id = r.id;
      continue;
    end if;

    v_brand := case r.brand when 'casio' then 'Casio Store' else 'Cubitt' end;
    v_url := rtrim(v_base, '/') || '/s/' || r.token;
    v_body := '¡Gracias por escribirnos! ¿Qué tan probable es que recomiendes ' || v_brand || ' a un amigo o familiar? '
           || case when r.channel_kind = 'webchat' then 'Califícanos del 0 al 10 aquí abajo.'
                   else 'Califícanos del 0 al 10 en este enlace: ' || v_url end
           || ' Si quieres, déjanos también un comentario: tu opinión se toma en cuenta para mejorar cada vez más el servicio'
           || ' y es muy importante para nosotros.';
    insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
    values (r.conversation_id, r.country, 'out', 'system', 'text', false, v_body,
            jsonb_build_object('type', 'csat', 'token', r.token, 'url', v_url))
    returning id, created_at into v_msg, v_at;
    if r.channel_kind in ('whatsapp', 'instagram') then
      perform public.motor_outbox_enqueue(r.conversation_id, v_msg, v_at, r.channel_kind,
                                          jsonb_build_object('kind', 'text', 'body', v_body, 'payload', jsonb_build_object('type', 'csat')));
    end if;
    update public.csat_surveys
       set status = 'sent', sent_at = now(), message_id = v_msg,
           close_kind = case when v_kind in ('won', 'lost', 'closed') then v_kind else close_kind end,
           stage_key = coalesce(v_key, stage_key), stage_name = coalesce(v_name, stage_name),
           assignee_user_id = coalesce(r.assignee_user_id, assignee_user_id), handled_by = coalesce(r.handled_by, handled_by)
     where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.csat_dispatch(int) from public, anon, authenticated;
grant execute on function public.csat_dispatch(int) to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'kenex-csat-dispatch';
select cron.schedule('kenex-csat-dispatch', '* * * * *', 'select public.csat_dispatch(50)');

-- ---------- answering (Edge Function webchat, by survey token) ----------
create or replace function public.csat_get(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare s record;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{36}$' then return jsonb_build_object('error', 'not_found'); end if;
  select cs.status, cs.score, cs.comment, cs.sent_at, cs.answered_at, cs.brand into s from public.csat_surveys cs where cs.token = p_token;
  if not found or s.status not in ('sent', 'answered') then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('status', s.status, 'score', s.score, 'comment', s.comment, 'brand', s.brand,
                            'brand_name', case s.brand when 'casio' then 'Casio Store' else 'Cubitt' end,
                            'expired', s.sent_at < now() - interval '14 days',
                            'editable', s.status = 'sent' or s.answered_at > now() - interval '24 hours');
end $$;

create or replace function public.csat_submit(p_token text, p_score int, p_comment text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s record;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
begin
  if p_token is null or p_token !~ '^[0-9a-f]{36}$' then return jsonb_build_object('error', 'not_found'); end if;
  if p_score is null or p_score < 0 or p_score > 10 then return jsonb_build_object('error', 'bad_score'); end if;
  v_comment := left(v_comment, 1000);
  select * into s from public.csat_surveys where token = p_token for update;
  if not found or s.status not in ('sent', 'answered') then return jsonb_build_object('error', 'not_found'); end if;
  if s.sent_at < now() - interval '14 days' then return jsonb_build_object('error', 'expired'); end if;
  if s.status = 'answered' and s.answered_at <= now() - interval '24 hours' then return jsonb_build_object('error', 'closed'); end if;
  update public.csat_surveys set status = 'answered', score = p_score, comment = v_comment, answered_at = now() where id = s.id;
  -- the team sees it in the thread (private event: never reaches the customer)
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
  values (s.conversation_id, s.country, 'in', 'system', 'event', true,
          'Encuesta de satisfacción: ' || p_score || '/10' || coalesce(' · «' || left(v_comment, 200) || '»', ''),
          jsonb_build_object('type', 'csat_answer', 'score', p_score, 'survey_id', s.id));
  return jsonb_build_object('ok', true, 'score', p_score);
end $$;

do $$
declare f text;
begin
  foreach f in array array['csat_get(text)', 'csat_submit(text,int,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------- analytics (security invoker: RLS of csat_surveys decides what each person sees) ----------
create or replace function public.csat_stats(p_country text, p_brand text default null, p_days int default 30, p_include_test boolean default false)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tz text;
  v_from date;
  v_to date;
begin
  select coalesce(timezone, 'UTC') into v_tz from public.countries where code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_to := (now() at time zone v_tz)::date;
  v_from := case when p_days is null then date_trunc('month', v_to)::date else v_to - (greatest(p_days, 1) - 1) end;
  return (
    with base as (
      select s.*, (coalesce(s.answered_at, s.sent_at, s.created_at) at time zone v_tz)::date as d
        from public.csat_surveys s
       where s.country = p_country
         and (p_brand is null or p_brand = 'all' or s.brand = p_brand or s.brand is null)
         and (p_include_test or not s.is_test)
         and s.status in ('sent', 'answered', 'skipped')
         and (coalesce(s.answered_at, s.sent_at, s.created_at) at time zone v_tz)::date between v_from and v_to
    ),
    ans as (select * from base where status = 'answered'),
    agg as (
      select count(*) filter (where b.status in ('sent', 'answered')) as sent,
             count(*) filter (where b.status = 'answered') as answered,
             count(*) filter (where b.status = 'skipped') as skipped,
             count(*) filter (where b.status = 'answered' and b.score >= 9) as promoters,
             count(*) filter (where b.status = 'answered' and b.score between 7 and 8) as passives,
             count(*) filter (where b.status = 'answered' and b.score <= 6) as detractors,
             count(*) filter (where b.status = 'answered' and b.comment is not null) as comments,
             round(avg(b.score) filter (where b.status = 'answered'), 2) as avg_score
        from base b
    )
    select jsonb_build_object(
      'tz', v_tz, 'from', v_from, 'to', v_to,
      'sent', a.sent, 'answered', a.answered, 'skipped', a.skipped, 'comments', a.comments,
      'promoters', a.promoters, 'passives', a.passives, 'detractors', a.detractors, 'avg_score', a.avg_score,
      'nps', case when a.answered > 0 then round(100.0 * (a.promoters - a.detractors) / a.answered) end,
      'response_rate', case when a.sent > 0 then round(100.0 * a.answered / a.sent, 1) end,
      'days', (select coalesce(jsonb_agg(jsonb_build_object('d', g.d::date, 'n', coalesce(x.n, 0), 'nps', x.nps, 'avg', x.avg) order by g.d), '[]'::jsonb)
                 from generate_series(v_from, v_to, interval '1 day') as g(d)
                 left join (select ans.d, count(*) as n,
                                   round(100.0 * (count(*) filter (where score >= 9) - count(*) filter (where score <= 6)) / count(*)) as nps,
                                   round(avg(score), 1) as avg
                              from ans group by ans.d) x on x.d = g.d::date),
      'scores', (select coalesce(jsonb_agg(jsonb_build_object('score', g.v, 'n', (select count(*) from ans where ans.score = g.v)) order by g.v), '[]'::jsonb)
                   from generate_series(0, 10) as g(v)),
      'by_assignee', (select coalesce(jsonb_agg(t order by t.n desc), '[]'::jsonb) from (
                        select ans.assignee_user_id as user_id,
                               coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1), case when ans.handled_by = 'ai' then 'Nova (IA)' else 'Sin asesor' end) as name,
                               count(*) as n, round(avg(ans.score), 1) as avg,
                               round(100.0 * (count(*) filter (where ans.score >= 9) - count(*) filter (where ans.score <= 6)) / count(*)) as nps
                          from ans left join public.profiles p on p.id = ans.assignee_user_id
                         group by 1, 2) t),
      'by_channel', (select coalesce(jsonb_agg(t order by t.n desc), '[]'::jsonb) from (
                       select ans.channel_kind as key, count(*) as n, round(avg(ans.score), 1) as avg,
                              round(100.0 * (count(*) filter (where ans.score >= 9) - count(*) filter (where ans.score <= 6)) / count(*)) as nps
                         from ans group by 1) t),
      'by_close', (select coalesce(jsonb_agg(t order by t.n desc), '[]'::jsonb) from (
                     select ans.close_kind as key, count(*) as n, round(avg(ans.score), 1) as avg,
                            round(100.0 * (count(*) filter (where ans.score >= 9) - count(*) filter (where ans.score <= 6)) / count(*)) as nps
                       from ans group by 1) t),
      'by_brand', (select coalesce(jsonb_agg(t order by t.n desc), '[]'::jsonb) from (
                     select ans.brand as key, count(*) as n, round(avg(ans.score), 1) as avg,
                            round(100.0 * (count(*) filter (where ans.score >= 9) - count(*) filter (where ans.score <= 6)) / count(*)) as nps
                       from ans group by 1) t),
      'skip_reasons', (select coalesce(jsonb_object_agg(t.k, t.n), '{}'::jsonb) from (
                         select coalesce(skip_reason, 'otro') as k, count(*) as n from base where status = 'skipped' group by 1) t)
    ) from agg a
  );
end $$;
revoke all on function public.csat_stats(text, text, int, boolean) from public, anon;
grant execute on function public.csat_stats(text, text, int, boolean) to authenticated;

create or replace function public.csat_responses(p_country text, p_brand text default null, p_days int default 30, p_include_test boolean default false)
returns table (id uuid, conversation_id uuid, conversation_number bigint, contact_name text, assignee_name text, handled_by text,
               channel_kind text, brand text, close_kind text, stage_name text, score smallint, comment text, answered_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.conversation_id, c.number, ct.name,
         coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)), s.handled_by,
         s.channel_kind, s.brand, s.close_kind, s.stage_name, s.score, s.comment, s.answered_at
    from public.csat_surveys s
    left join public.conversations c on c.id = s.conversation_id
    left join public.contacts ct on ct.id = s.contact_id
    left join public.profiles p on p.id = s.assignee_user_id
   where s.country = p_country and s.status = 'answered'
     and (p_brand is null or p_brand = 'all' or s.brand = p_brand or s.brand is null)
     and (p_include_test or not s.is_test)
     and s.answered_at >= case when p_days is null
                               then date_trunc('month', now() at time zone coalesce((select timezone from public.countries where code = p_country), 'UTC'))
                                    at time zone coalesce((select timezone from public.countries where code = p_country), 'UTC')
                               else now() - make_interval(days => greatest(p_days, 1)) end
   order by s.answered_at desc
   limit 500;
$$;
revoke all on function public.csat_responses(text, text, int, boolean) from public, anon;
grant execute on function public.csat_responses(text, text, int, boolean) to authenticated;

-- ---------- AI analysis of the comments (cached; written by the Edge Function csat-insights) ----------
create table if not exists public.csat_insights (
  id uuid primary key default gen_random_uuid(),
  country text not null,
  brand text not null default 'all',
  days int,
  n_comments int not null,
  result jsonb not null,
  model text,
  cost_usd numeric,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists csat_insights_lookup_idx on public.csat_insights (country, brand, days, created_at desc);
alter table public.csat_insights enable row level security;
drop policy if exists csat_insights_read on public.csat_insights;
create policy csat_insights_read on public.csat_insights for select to authenticated
  using (app.is_platform_admin() or (app.has_role(country, array['admin', 'supervisor']) and (brand = 'all' or app.brand_ok(country, brand))));
revoke all on public.csat_insights from anon, authenticated;
grant select on public.csat_insights to authenticated;

notify pgrst, 'reload schema';
