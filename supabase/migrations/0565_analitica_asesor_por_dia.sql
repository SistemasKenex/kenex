-- 0565 · Analítica → Asesores: cuánto atiende cada asesor por día y cuánto deja sin atender el mismo día que le llegó
-- (Gabriel, 11-dic-2026: «que salga también cuánto logra atender el asesor por día, y que se vea cuánto deja de atender
-- ese mismo día que le llegó»).
--   · atendidas: conversaciones distintas en las que el asesor escribió al cliente ese día (sin notas internas).
--   · recibidas: conversaciones que el reparto le asignó ese día (assignment_events 'assigned'; varias el mismo día = una).
--   · atendidas el mismo día: de las recibidas, en las que escribió ese mismo día, después de recibirla.
--   · sin atender el mismo día = recibidas − atendidas el mismo día; «pasaron a otro» = de ellas, las que el reparto
--     le dio a otra persona ese mismo día (reasignación por inactividad, SLA, ausencia o transferencia).
-- Días cortados en la zona horaria del país, como el resto de Analítica. Consulta aparte de analytics_build (0549) para
-- no hacerla más lenta.
begin;

create or replace function public.analytics_advisor_days(p_country text, p_brand text, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz     text;
  v_brands text[];
  v_d0     date := least(p_from, p_to);
  v_d1     date := greatest(p_from, p_to);
  v_t0     timestamptz;
  v_t1     timestamptz;
  v_out    jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'analitica', 'view')) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if v_d1 - v_d0 > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := v_d0::timestamp at time zone v_tz;
  v_t1 := (v_d1 + 1)::timestamp at time zone v_tz;

  with ok_conv as (
    select cv.id from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  asg as (  -- una fila por asesor, conversación y día: la primera asignación de ese día
    select a.user_id, a.conversation_id, (a.created_at at time zone v_tz)::date as d, min(a.created_at) as t
      from public.assignment_events a join ok_conv o on o.id = a.conversation_id
     where a.result = 'assigned' and a.user_id is not null and a.created_at >= v_t0 and a.created_at < v_t1
     group by 1, 2, 3
  ),
  asg2 as (
    select g.*,
      exists (select 1 from public.messages m
               where m.conversation_id = g.conversation_id and m.author_id = g.user_id and m.author_type = 'user'
                 and m.direction = 'out' and not coalesce(m.is_private, false)
                 and m.created_at >= g.t and m.created_at < (g.d + 1)::timestamp at time zone v_tz) as same_day,
      exists (select 1 from public.assignment_events a2
               where a2.conversation_id = g.conversation_id and a2.result = 'assigned' and a2.user_id is distinct from g.user_id
                 and a2.created_at > g.t and a2.created_at < (g.d + 1)::timestamp at time zone v_tz) as moved
      from asg g
  ),
  rec as (
    select user_id, d, count(*) as received, count(*) filter (where same_day) as same_day,
           count(*) filter (where not same_day and moved) as moved
      from asg2 group by 1, 2
  ),
  att as (  -- conversaciones en las que escribió ese día, le hayan llegado ese día o antes
    select m.author_id as user_id, (m.created_at at time zone v_tz)::date as d, count(distinct m.conversation_id) as attended,
           count(*) as msgs
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.author_type = 'user' and m.direction = 'out' and not coalesce(m.is_private, false)
       and m.author_id is not null and m.created_at >= v_t0 and m.created_at < v_t1
     group by 1, 2
  ),
  cells as (
    select coalesce(r.user_id, a.user_id) as user_id, coalesce(r.d, a.d) as d,
           coalesce(a.attended, 0) as attended, coalesce(a.msgs, 0) as msgs, coalesce(r.received, 0) as received,
           coalesce(r.same_day, 0) as same_day, coalesce(r.received, 0) - coalesce(r.same_day, 0) as unattended,
           coalesce(r.moved, 0) as moved
      from rec r full join att a on a.user_id = r.user_id and a.d = r.d
  )
  select jsonb_build_object(
    'tz', v_tz, 'from', v_d0, 'to', v_d1,
    'rows', coalesce(jsonb_agg(jsonb_build_object(
        'user_id', x.user_id, 'name', coalesce(nullif(btrim(pr.full_name), ''), 'Sin nombre'),
        'days_active', x.days_active, 'attended', x.attended, 'received', x.received, 'same_day', x.same_day,
        'unattended', x.unattended, 'moved', x.moved, 'days', x.days) order by x.attended desc), '[]'::jsonb))
    into v_out
    from (select c.user_id,
                 count(*) filter (where c.attended > 0) as days_active,
                 sum(c.attended) as attended, sum(c.received) as received, sum(c.same_day) as same_day,
                 sum(c.unattended) as unattended, sum(c.moved) as moved,
                 jsonb_agg(jsonb_build_object('d', c.d, 'attended', c.attended, 'msgs', c.msgs, 'received', c.received,
                                              'same_day', c.same_day, 'unattended', c.unattended, 'moved', c.moved) order by c.d) as days
            from cells c group by c.user_id) x
    join public.profiles pr on pr.id = x.user_id
   where coalesce(pr.email, '') not ilike '%@kenex.test';
  return v_out;
end $$;
revoke all on function public.analytics_advisor_days(text, text, date, date) from public, anon;
grant execute on function public.analytics_advisor_days(text, text, date, date) to authenticated, service_role;

commit;
