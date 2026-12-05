-- 0006 · WhatsApp templates and campaigns (PLAN §6b, investigacion/10 §3.2).
-- Venezuela is NOT blocked for marketing (countries.marketing_enabled = true, decision 5-dic).

-- Button array validator (Meta rules: <=10 buttons, <=2 url, <=1 phone, <=1 copy_code,
-- text <= 25 chars, quick replies grouped contiguously).
create or replace function app.wa_buttons_valid(p jsonb)
returns boolean
language plpgsql immutable parallel safe
set search_path = ''
as $$
declare
  b jsonb; t text; prev_qr boolean; switches int := 0;
  n_url int := 0; n_phone int := 0; n_copy int := 0;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 10 then return false; end if;
  for b in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(b) <> 'object' then return false; end if;
    t := lower(b ->> 'type');
    if t is null or t not in ('quick_reply','url','phone_number','copy_code','flow','catalog','mpm','spm',
                              'otp','voice_call','call_permission_request') then
      return false;
    end if;
    if char_length(coalesce(b ->> 'text', '')) > 25 then return false; end if;
    if t = 'url' then n_url := n_url + 1; end if;
    if t = 'phone_number' then n_phone := n_phone + 1; end if;
    if t = 'copy_code' then n_copy := n_copy + 1; end if;
    if prev_qr is not null and prev_qr <> (t = 'quick_reply') then switches := switches + 1; end if;
    prev_qr := (t = 'quick_reply');
  end loop;
  return n_url <= 2 and n_phone <= 1 and n_copy <= 1 and switches <= 1;
end $$;
grant execute on function app.wa_buttons_valid(jsonb) to authenticated, service_role;

create table if not exists public.wa_templates (
  id                  uuid primary key default gen_random_uuid(),
  country             text not null references public.countries(code),
  brand               text references public.brands(code),
  channel_account_id  uuid not null references public.channel_accounts(id),
  name                text not null check (name ~ '^[a-z0-9_]{1,512}$'),
  language            text not null default 'es',
  category            text not null check (category in ('marketing','utility','authentication')),  -- requested
  category_current    text check (category_current in ('marketing','utility','authentication')),   -- per Meta (may be recategorized)
  sub_category        text,
  template_type       text not null default 'standard'
                      check (template_type in ('standard','media_carousel','product_carousel','lto','coupon',
                                               'catalog','spm','mpm','flow','call_permission','authentication')),
  parameter_format    text not null default 'positional' check (parameter_format in ('positional','named')),
  header_format       text not null default 'none'
                      check (header_format in ('none','text','image','video','document','gif','location')),
  header_text         text check (char_length(header_text) <= 60),
  header_example      jsonb,
  header_media_path   text,                 -- sample media in Storage
  header_media_handle text,                 -- Meta resumable-upload handle
  body_text           text not null check (char_length(body_text) <= 1024),
  body_examples       jsonb,                -- ["Ana","GA-2100"] or {"nombre":"Ana"}
  footer_text         text check (char_length(footer_text) <= 60),
  buttons             jsonb not null default '[]'::jsonb check (app.wa_buttons_valid(buttons)),
  cards               jsonb check (cards is null or (jsonb_typeof(cards) = 'array' and jsonb_array_length(cards) between 2 and 10)),
  lto                 jsonb,                -- {"text": "...", "has_expiration": true}
  auth_options        jsonb,                -- {"otp_type":"copy_code","code_expiration_minutes":10,...}
  ttl_seconds         int,
  var_bindings        jsonb not null default '{}'::jsonb,  -- {"nombre":{"source":"contact.name","fallback":"cliente"}}
  components          jsonb,                -- exact components payload sent to Meta
  meta_template_id    text,
  status              text not null default 'draft'
                      check (status in ('draft','pending','approved','rejected','paused','disabled','in_appeal',
                                        'pending_deletion','deleted','archived','limit_exceeded')),
  quality_rating      text check (quality_rating in ('green','yellow','red','unknown')),
  rejected_reason     text,
  reason_info         text,
  recommendation_info text,
  pause_count         smallint not null default 0,
  submitted_at        timestamptz,
  decided_at          timestamptz,
  last_synced_at      timestamptz,
  last_edited_at      timestamptz,          -- Meta: 1 edit / 24 h, 10 / 30 days
  copied_from_id      uuid references public.wa_templates(id),
  created_by          uuid references public.profiles(id) default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (channel_account_id, name, language),
  check (header_format <> 'text' or header_text is not null),
  check (template_type <> 'lto' or (char_length(body_text) <= 600 and footer_text is null)),
  check (category <> 'authentication' or header_format = 'none'),
  check (template_type not in ('media_carousel','product_carousel') or cards is not null)
);
create index if not exists wa_templates_scope_idx on public.wa_templates (country, brand, status);
create index if not exists wa_templates_meta_idx on public.wa_templates (meta_template_id) where meta_template_id is not null;

create table if not exists public.wa_template_events (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.wa_templates(id) on delete cascade,
  kind        text not null check (kind in ('status','quality','category','components')),
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists wa_template_events_tpl_idx on public.wa_template_events (template_id, created_at desc);

-- Mandatory exclusions the user cannot remove (PLAN §6b.3).
create or replace function app.audience_mandatory_exclusions()
returns text[]
language sql immutable parallel safe
set search_path = ''
as $$ select array['no_marketing_consent','opted_out','meta_per_user_limit_24h','unreachable',
                   'us_numbers','sanctioned_countries','frequency_cap','open_human_conversation']::text[] $$;
grant execute on function app.audience_mandatory_exclusions() to authenticated, service_role;

create table if not exists public.audiences (
  id                   uuid primary key default gen_random_uuid(),
  country              text not null references public.countries(code),
  brand                text references public.brands(code),
  name                 text not null,
  description          text,
  kind                 text not null default 'dynamic' check (kind in ('dynamic','static','upload')),
  definition           jsonb not null default '{}'::jsonb check (jsonb_typeof(definition) = 'object'),  -- AND/OR filter tree
  mandatory_exclusions text[] not null default app.audience_mandatory_exclusions()
                       check (mandatory_exclusions @> app.audience_mandatory_exclusions()),
  extra_exclusions     jsonb not null default '[]'::jsonb,
  frequency_cap_days   int not null default 7 check (frequency_cap_days between 1 and 90),
  csv_path             text,
  estimated_count      int,
  count_breakdown      jsonb,               -- counts per exclusion reason
  estimated_cost_usd   numeric(12,4),
  last_counted_at      timestamptz,
  created_by           uuid references public.profiles(id) default auth.uid(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists audiences_scope_idx on public.audiences (country, brand);

create table if not exists public.campaigns (
  id                   uuid primary key default gen_random_uuid(),
  country              text not null references public.countries(code),
  brand                text references public.brands(code),
  channel_account_id   uuid not null references public.channel_accounts(id),
  audience_id          uuid references public.audiences(id),
  template_id          uuid references public.wa_templates(id),
  name                 text not null,
  objective            text check (objective in ('sales','reactivation','launch','info')),
  status               text not null default 'draft'
                       check (status in ('draft','pending_approval','approved','scheduled','sending','paused',
                                         'done','cancelled','failed')),
  send_mode            text not null default 'now' check (send_mode in ('now','scheduled','recurring')),
  scheduled_at         timestamptz,
  recurrence           jsonb,
  timezone             text,
  quiet_hours          jsonb,               -- {"from":"21:00","to":"08:00"}
  rate_limit_mps       int not null default 20 check (rate_limit_mps between 1 and 80),
  max_recipients       int check (max_recipients > 0),
  budget_usd           numeric(12,2),
  est_cost_usd         numeric(12,4),
  actual_cost_usd      numeric(12,4) not null default 0,
  holdout_pct          numeric(5,2) not null default 0 check (holdout_pct between 0 and 50),
  attribution_window_h int not null default 168 check (attribution_window_h between 1 and 2160),
  var_bindings         jsonb not null default '{}'::jsonb,
  stats                jsonb not null default '{}'::jsonb,  -- cached funnel counters
  created_by           uuid not null references public.profiles(id) default auth.uid(),
  submitted_at         timestamptz,
  approved_by          uuid references public.profiles(id),
  approved_at          timestamptz,
  rejection_reason     text,
  audience_frozen_at   timestamptz,
  started_at           timestamptz,
  finished_at          timestamptz,
  paused_reason        text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  -- approval by a supervisor different from the creator
  constraint campaigns_approver_not_creator check (approved_by is null or approved_by <> created_by),
  constraint campaigns_approved_required check (
    status in ('draft','pending_approval','cancelled','failed') or approved_by is not null)
);
create index if not exists campaigns_scope_idx on public.campaigns (country, brand, status, created_at desc);
create index if not exists campaigns_scheduled_idx on public.campaigns (scheduled_at) where status = 'scheduled';

create table if not exists public.campaign_variants (
  id            uuid primary key default gen_random_uuid(),
  campaign_id   uuid not null references public.campaigns(id) on delete cascade,
  template_id   uuid not null references public.wa_templates(id),
  label         text not null default 'A',
  weight_pct    numeric(5,2) not null default 100 check (weight_pct between 0 and 100),
  var_overrides jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  unique (campaign_id, label)
);

create table if not exists public.campaign_recipients (
  id                    uuid primary key default gen_random_uuid(),
  campaign_id           uuid not null references public.campaigns(id) on delete cascade,
  variant_id            uuid references public.campaign_variants(id),
  country               text not null references public.countries(code),
  contact_id            uuid not null references public.contacts(id),
  phone_e164            text,
  wa_id                 text,
  bsuid                 text,
  status                text not null default 'queued'
                        check (status in ('queued','skipped','sending','accepted','held','sent','delivered','read',
                                          'failed','replied','clicked','converted','opted_out','holdout')),
  skip_reason           text,               -- one of mandatory/extra exclusion keys
  send_path             text check (send_path in ('cloud','mm')),
  wamid                 text unique,
  message_id            uuid,
  error_code            int,                -- Meta error code (131049, 131050, 131026, ...)
  error_title           text,
  error_detail          text,
  error_es              text,               -- explanation in Spanish for the UI
  pricing_category      text,
  billable              boolean,
  cost_usd              numeric(12,6),
  variables             jsonb not null default '{}'::jsonb,
  click_token           text unique,
  clicks                int not null default 0,
  first_click_at        timestamptz,
  replied_at            timestamptz,
  conversation_id       uuid references public.conversations(id),
  attributed_order_ref  text,
  attributed_amount_usd numeric(12,2),
  attributed_at         timestamptz,
  attempts              smallint not null default 0,
  next_attempt_at       timestamptz,
  sent_at               timestamptz,
  delivered_at          timestamptz,
  read_at               timestamptz,
  failed_at             timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (campaign_id, contact_id)
);
create index if not exists campaign_recipients_status_idx on public.campaign_recipients (campaign_id, status);
create index if not exists campaign_recipients_contact_idx on public.campaign_recipients (contact_id, sent_at desc);
create index if not exists campaign_recipients_next_idx on public.campaign_recipients (next_attempt_at) where status = 'queued';
create index if not exists campaign_recipients_conv_idx on public.campaign_recipients (conversation_id) where conversation_id is not null;

create table if not exists public.campaign_clicks (
  id           uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.campaign_recipients(id) on delete cascade,
  url          text,
  ua_hash      text,
  created_at   timestamptz not null default now()
);
create index if not exists campaign_clicks_recipient_idx on public.campaign_clicks (recipient_id, created_at);

-- Consent log: latest row per (contact, brand, purpose) is the current state; never deleted.
create table if not exists public.consents (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  contact_id  uuid not null references public.contacts(id) on delete cascade,
  brand       text references public.brands(code),
  channel     text not null default 'whatsapp' check (channel in ('whatsapp','instagram','webchat')),
  purpose     text not null default 'marketing' check (purpose in ('marketing','utility')),
  status      text not null check (status in ('opted_in','opted_out')),
  source      text not null check (source in ('web_form','checkout','chat','in_store','import','meta_user_pref',
                                              'quick_reply','keyword','admin')),
  evidence    jsonb not null default '{}'::jsonb,
  text_shown  text,
  captured_by uuid,
  created_at  timestamptz not null default now()
);
create index if not exists consents_contact_idx on public.consents (contact_id, brand, purpose, created_at desc);

-- Conversation inherits the campaign it was opened from (PLAN §6b.5).
alter table public.conversations add column if not exists campaign_id uuid references public.campaigns(id);
alter table public.conversations add column if not exists campaign_recipient_id uuid references public.campaign_recipients(id);
create index if not exists conv_campaign_idx on public.conversations (campaign_id) where campaign_id is not null;

-- Approval guard: approver must be supervisor/admin of the campaign country (or platform admin),
-- must be the caller when a user JWT is present, and template/audience freeze after approval.
create or replace function kenex_meta.campaigns_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
  if tg_op = 'UPDATE' and old.approved_by is not null
     and (new.template_id is distinct from old.template_id
          or new.audience_id is distinct from old.audience_id
          or new.channel_account_id is distinct from old.channel_account_id)
     and new.status not in ('draft','pending_approval','cancelled') then
    raise exception 'campaign % is approved: template, audience and channel are frozen (send it back to draft first)', old.id
      using errcode = 'check_violation';
  end if;

  if tg_op = 'UPDATE' and new.status in ('draft','pending_approval') and old.status not in ('draft','pending_approval') then
    new.approved_by := null; new.approved_at := null; new.audience_frozen_at := null;
  end if;

  if new.approved_by is not null and (tg_op = 'INSERT' or new.approved_by is distinct from old.approved_by) then
    if v_uid is not null and new.approved_by <> v_uid then
      raise exception 'approved_by must be the approving user' using errcode = 'insufficient_privilege';
    end if;
    if not exists (
      select 1 from public.profiles p where p.id = new.approved_by and p.active and p.is_platform_admin
    ) and not exists (
      select 1 from public.memberships m
      where m.user_id = new.approved_by and m.active
        and m.role in ('admin','supervisor')
        and (m.country is null or m.country = new.country)
    ) then
      raise exception 'approver must be a supervisor or admin of country %', new.country
        using errcode = 'insufficient_privilege';
    end if;
    new.approved_at := coalesce(new.approved_at, now());
  end if;

  if new.status = 'pending_approval' and (tg_op = 'INSERT' or old.status <> 'pending_approval') then
    new.submitted_at := now();
  end if;
  return new;
end $$;

drop trigger if exists trg_campaigns_guard on public.campaigns;
create trigger trg_campaigns_guard before insert or update on public.campaigns
  for each row execute function kenex_meta.campaigns_guard();

do $$
declare t text;
begin
  foreach t in array array['wa_templates','audiences','campaigns','campaign_recipients'] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$I', t);
    execute format('create trigger trg_%1$s_updated_at before update on public.%1$I
                    for each row execute function kenex_meta.set_updated_at()', t);
  end loop;
end $$;
