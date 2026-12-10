-- 0542 · People who attend conversations, for the «Asesor» filter of the Inbox and Etapas (Kenex, 10-dic-2026).
-- «Asesor Especial» (base role supervisor) sees other advisors' conversations (conversaciones.see_others) and can reassign
-- them, but has no usuarios/equipo permission, so RLS on memberships only shows its own row: the «Asesor» filter listed
-- only themselves and the board could not be split by advisor. This function returns only what that filter needs
-- (id, name, role, brands) to whoever can see other advisors' conversations; memberships RLS is unchanged and a regular
-- advisor (no see_others) is refused.
begin;

create or replace function public.conversation_advisors(p_country text)
returns table (user_id uuid, full_name text, role text, role_name text, brands text[])
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = 'insufficient_privilege';
  end if;
  if not (app.is_platform_admin() or app.can(p_country, 'conversaciones', 'see_others')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select distinct on (p.id)
      p.id,
      coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)),
      m.role::text,
      coalesce(r.name, m.role::text),
      m.brands
    from public.memberships m
    join public.profiles p on p.id = m.user_id and p.active
    left join public.roles r on r.id = m.role_id
    where m.active
      and (m.country = p_country or m.country is null)
      and m.role::text in ('admin', 'supervisor', 'agent')
    order by p.id, (m.country is null);  -- the country membership wins over a global one
end;
$$;

revoke all on function public.conversation_advisors(text) from public, anon;
grant execute on function public.conversation_advisors(text) to authenticated, service_role;

commit;
