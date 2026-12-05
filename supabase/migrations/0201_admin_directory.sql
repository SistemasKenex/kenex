-- 0201 · Admin web · team directory (display names only).
-- Owner: equipo admin web. The agent role only sees its own row in public.profiles (contract §4), but the
-- inbox needs to show who wrote a note or who holds a conversation. This SECURITY DEFINER function returns
-- just id + name + avatar of people with an active membership in a country the caller belongs to.
-- No email, no flags, no memberships: nothing beyond what a teammate already sees in the UI.

create or replace function public.admin_directory(p_country text)
returns table (user_id uuid, full_name text, avatar_url text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct p.id, coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)), p.avatar_url
  from public.profiles p
  join public.memberships m on m.user_id = p.id and m.active
  where p.active
    and (m.country = p_country or m.country is null)
    and (select app.is_platform_admin() or app.has_country(p_country));
$$;

revoke all on function public.admin_directory(text) from public, anon;
grant execute on function public.admin_directory(text) to authenticated;
