-- 0441 · Novedades: promociones, eventos y situaciones (Gabriel, 6-dic-2026).
--
-- One module where the team writes what is going on: a promotion from day X to day Y, a brand event, or a situation
-- (holiday, earthquake, outage). Nova gets the list in every turn with its status for that day (vigente, próxima,
-- terminada, apagada) and answers with it; turned off or past items stay in context marked as no longer valid.
-- Advisors read it; admin, supervisor and campaigns write it.

create table if not exists public.announcements (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  brand       text check (brand in ('cubitt', 'casio')),          -- null = both brands
  kind        text not null check (kind in ('promocion', 'evento', 'situacion')),
  title       text not null check (char_length(btrim(title)) between 3 and 120),
  details     text not null check (char_length(btrim(details)) between 3 and 2000),
  starts_on   date not null,
  ends_on     date,                                                -- null = no end date
  active      boolean not null default true,
  created_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  updated_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint announcements_dates check (ends_on is null or ends_on >= starts_on)
);
comment on table public.announcements is
  'Novedades (promociones, eventos, situaciones) that Nova keeps in context with their status for the day (0441).';
create index if not exists announcements_country_idx on public.announcements (country, starts_on desc);

drop trigger if exists announcements_updated_at on public.announcements;
create trigger announcements_updated_at before update on public.announcements
  for each row execute function kenex_meta.set_updated_at();

create or replace function kenex_meta.announcements_touch_author()
returns trigger language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null then new.updated_by := auth.uid(); end if;
  return new;
end $$;
drop trigger if exists announcements_author on public.announcements;
create trigger announcements_author before update on public.announcements
  for each row execute function kenex_meta.announcements_touch_author();

alter table public.announcements enable row level security;
drop policy if exists announcements_select on public.announcements;
create policy announcements_select on public.announcements for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists announcements_write on public.announcements;
create policy announcements_write on public.announcements for all to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

grant select, insert, update, delete on public.announcements to authenticated;
revoke all on public.announcements from anon;

-- The tutorial popup can hold videos for the new module too.
alter table public.tutorial_videos drop constraint if exists tutorial_videos_module_check;
alter table public.tutorial_videos add constraint tutorial_videos_module_check
  check (module in ('inbox','etapas','conocimiento','agente','catalogo','chat-links','equipo','usuarios','novedades'));
