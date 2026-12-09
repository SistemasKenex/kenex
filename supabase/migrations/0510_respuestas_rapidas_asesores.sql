-- 0510 · Los asesores crean sus propias respuestas rápidas (Gabriel, 9-dic-2026: «que puedan hacer todas las plantillas que
-- quieran de respuestas rápidas»). Crean, y editan o borran las que ellos mismos crearon; las del resto del equipo siguen
-- siendo de quien tiene «respuestas.edit/delete» (supervisión, administración).
update public.roles set permissions = jsonb_set(permissions, '{respuestas}', coalesce(permissions->'respuestas', '{}'::jsonb) || '{"view":true,"create":true}'::jsonb)
 where key = 'agent';
alter policy quick_replies_update on public.quick_replies
  using ((select app.can(quick_replies.country, 'respuestas', 'edit')) or (created_by = (select auth.uid()) and (select app.can(quick_replies.country, 'respuestas', 'create'))))
  with check ((select app.can(quick_replies.country, 'respuestas', 'edit')) or (created_by = (select auth.uid()) and (select app.can(quick_replies.country, 'respuestas', 'create'))));
alter policy quick_replies_delete on public.quick_replies
  using ((select app.can(quick_replies.country, 'respuestas', 'delete')) or (created_by = (select auth.uid()) and (select app.can(quick_replies.country, 'respuestas', 'create'))));
-- who wrote it (the advisor can then edit or delete their own)
alter table public.quick_replies alter column created_by set default auth.uid();
