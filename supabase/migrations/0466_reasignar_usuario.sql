-- 0466 · «Reasignar sus conversaciones» desde el panel Reparto (Gabriel, 7-dic-2026, por voz): «se acaba de inactivar
-- Jesmir pero tiene 50 asignados y podríamos reasignar eso a los que están activos ahorita».
--  * Un admin o supervisor del país saca a una persona del reparto (la misma marca de 0463, minutes = 0 = a mano) y
--    sus conversaciones abiertas vuelven al round robin con assign_conversation 'reassign_idle', que la excluye.
--    Sin nadie disponible quedan en cola y el cron kenex-assign-queued las reparte cuando alguien entre.
--  * Vuelve al reparto cuando escribe en un chat, pulsa «Volver al reparto» o un admin la devuelve (idle_mark_clear).
-- Aplicar con supa_sql.py, fuera del registro de migrate.py, como 0440–0465.

create or replace function public.admin_release_user(p_country text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_mark uuid; cv record; v_to uuid; v_n int := 0; v_ok int := 0;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin', 'supervisor'])) then
    raise exception 'Solo administración o supervisión reasigna conversaciones' using errcode = '42501';
  end if;
  insert into public.advisor_idle_marks (user_id, country, minutes) values (p_user_id, p_country, 0)
  on conflict (user_id, country) where cleared_at is null do nothing
  returning id into v_mark;
  if v_mark is null then
    select id into v_mark from public.advisor_idle_marks where user_id = p_user_id and country = p_country and cleared_at is null;
  end if;
  for cv in
    select id from public.conversations
     where assignee_user_id = p_user_id and country = p_country and status in ('open', 'pending')
     order by coalesce(last_inbound_at, created_at)
  loop
    v_to := public.assign_conversation(cv.id, 'reassign_idle');
    v_n := v_n + 1;
    if v_to is not null then v_ok := v_ok + 1; end if;
  end loop;
  update public.advisor_idle_marks set released = released + v_n where id = v_mark;
  return jsonb_build_object('liberadas', v_n, 'asignadas', v_ok, 'en_cola', v_n - v_ok);
end $$;
revoke all on function public.admin_release_user(text, uuid) from public, anon;
grant execute on function public.admin_release_user(text, uuid) to authenticated;
