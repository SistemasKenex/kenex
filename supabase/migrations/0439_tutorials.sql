-- 0439 · Video tutorials per admin module ("Ver tutorial" button in the top bar).
--
-- Videos are recorded by the tutorial studio (web/tests/tutoriales) with DEMO data on a local
-- Supabase, never with real customers, and published with `--subir` (service role):
--   storage: public bucket `tutorials`, <module>/<chapter>.mp4 + .jpg (poster)
--   table:   one row per chapter; re-recording replaces the file and updates the row.
-- The bucket is public because the videos only show invented data; the row list needs a session.

create table if not exists public.tutorial_videos (
  id uuid primary key default gen_random_uuid(),
  module text not null check (module in ('inbox','etapas','conocimiento','agente','catalogo','chat-links','equipo','usuarios')),
  position int not null default 1,
  title text not null,
  description text,
  file_path text not null,
  poster_path text,
  duration_s int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (module, file_path)
);

create index if not exists tutorial_videos_module_idx on public.tutorial_videos (module, position);

alter table public.tutorial_videos enable row level security;

drop policy if exists tutorial_videos_read on public.tutorial_videos;
create policy tutorial_videos_read on public.tutorial_videos for select to authenticated using (true);
-- No write policies: only the service role (studio --subir) writes.

grant select on public.tutorial_videos to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tutorials', 'tutorials', true, 104857600, array['video/mp4','image/jpeg'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
