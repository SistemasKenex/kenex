-- 0410 · User invitations (Edge Function admin-users). Written only by the service role; read by admin/supervisor.
-- The invitation link itself is never stored (it is a credential): admin-users generates a fresh one on demand.

create table if not exists public.user_invitations (
  id             uuid primary key default gen_random_uuid(),
  email          text not null check (email = lower(email) and position('@' in email) > 1),
  full_name      text,
  user_id        uuid references public.profiles(id) on delete cascade,
  invited_by     uuid references public.profiles(id) on delete set null,
  country        text references public.countries(code),                 -- null = all countries (platform admin)
  role           text not null check (role in ('admin','supervisor','agent','campaigns')),
  queues         uuid[] not null default '{}',
  max_concurrent int not null default 8 check (max_concurrent between 0 and 500),
  link_type      text not null default 'invite' check (link_type in ('invite','recovery')),
  -- sent = delivered to Resend · email_pending = not sent (sender not verified / not configured): share the link
  -- by another channel · failed = Resend error · accepted = the person set a password · revoked = cancelled
  status         text not null default 'email_pending' check (status in ('sent','email_pending','failed','accepted','revoked')),
  sent_at        timestamptz,
  link_issued_at timestamptz,
  accepted_at    timestamptz,
  resend_id      text,
  error          text,
  attempts       int not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists user_invitations_country_idx on public.user_invitations (country, created_at desc);
create index if not exists user_invitations_user_idx on public.user_invitations (user_id);
create index if not exists user_invitations_email_idx on public.user_invitations (email);

drop trigger if exists trg_user_invitations_updated_at on public.user_invitations;
create trigger trg_user_invitations_updated_at before update on public.user_invitations
  for each row execute function kenex_meta.set_updated_at();

alter table public.user_invitations enable row level security;

revoke all on public.user_invitations from anon, authenticated;
grant select on public.user_invitations to authenticated;
grant all on public.user_invitations to service_role;

drop policy if exists user_invitations_select on public.user_invitations;
create policy user_invitations_select on public.user_invitations for select to authenticated
  using (
    (select app.is_platform_admin())
    or (country is not null and (select app.has_role(country, array['admin','supervisor'])))
  );
-- No insert/update/delete policies: only the service role (admin-users) writes.
