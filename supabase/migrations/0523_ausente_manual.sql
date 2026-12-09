-- 0523 · «Ausente» es manual y se mantiene (Gabriel, 9-dic-2026: «está en línea y se pone ausente… refresca la página y
-- se vuelve a poner en línea. Que ausente sea algo manual, que él se pueda poner en línea otra vez, y si está ausente que
-- no entre en el round robin»).
-- Antes: el estado vivía en memoria del navegador (arrancaba en «en línea») y el latido de 30 s lo escribía; al refrescar
-- o con otra pestaña abierta, «ausente» volvía a «en línea». Ahora el estado vive en la base: el latido solo toca
-- last_seen_at y devuelve el estado guardado; solo presence_set lo cambia. Cerrar sesión no borra un «ausente».
-- El reparto (kenex_meta.eligible_members) ya exige status = 'online', así que un ausente no recibe ni por reparto ni
-- por reordenamiento.
create table if not exists public.presence_log (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  status text not null,
  source text not null,            -- manual | login | logout
  at timestamptz not null default now()
);
create index if not exists presence_log_user_at on public.presence_log (user_id, at desc);
alter table public.presence_log enable row level security;
grant select on public.presence_log to authenticated;
drop policy if exists presence_log_select on public.presence_log;
create policy presence_log_select on public.presence_log for select to authenticated
  using (user_id = (select auth.uid()) or app.can_view_user(user_id));
comment on table public.presence_log is 'Cambios de estado de presencia (manual, entrada, salida). 0523.';

-- heartbeat: keeps the stored status; a signed-out user (offline) comes back online on login; a new user starts online
create or replace function public.presence_beat()
returns text language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text;
begin
  if v_uid is null then return null; end if;
  select status into v_status from public.user_presence where user_id = v_uid for update;
  if v_status is null or v_status = 'offline' then
    insert into public.user_presence (user_id, status, last_seen_at) values (v_uid, 'online', now())
    on conflict (user_id) do update set status = 'online', last_seen_at = now();
    insert into public.presence_log (user_id, status, source) values (v_uid, 'online', 'login');
    return 'online';
  end if;
  update public.user_presence set last_seen_at = now() where user_id = v_uid;
  return v_status;
end $$;
grant execute on function public.presence_beat() to authenticated;

create or replace function public.presence_set(p_status text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if p_status not in ('online', 'away') then raise exception 'estado inválido' using errcode = '22023'; end if;
  insert into public.user_presence (user_id, status, last_seen_at) values (v_uid, p_status, now())
  on conflict (user_id) do update set status = excluded.status, last_seen_at = now();
  insert into public.presence_log (user_id, status, source) values (v_uid, p_status, 'manual');
  return p_status;
end $$;
grant execute on function public.presence_set(text) to authenticated;

-- sign out: offline unless the person left themselves away (then it stays away for the next login)
create or replace function public.presence_sign_out()
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  update public.user_presence set status = case when status = 'away' then 'away' else 'offline' end,
         last_seen_at = now() - interval '10 minutes'
   where user_id = v_uid;
  insert into public.presence_log (user_id, status, source)
  select v_uid, status, 'logout' from public.user_presence where user_id = v_uid;
end $$;
grant execute on function public.presence_sign_out() to authenticated;
notify pgrst, 'reload schema';
