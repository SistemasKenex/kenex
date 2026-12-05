-- 0015 · Fix wa_templates.name check: Postgres regex repetition counts are limited to 255,
-- so '{1,512}' failed at runtime. Same rule (Meta: ^[a-z0-9_]+$, max 512 chars), expressed safely.

alter table public.wa_templates drop constraint if exists wa_templates_name_check;
alter table public.wa_templates add constraint wa_templates_name_check
  check (name ~ '^[a-z0-9_]+$' and char_length(name) <= 512);
