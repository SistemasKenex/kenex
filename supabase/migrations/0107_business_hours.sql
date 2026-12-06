-- 0107 · Human service hours (Gabriel, 5-dic-2026): VE, both brands, Mon–Fri 9:00–17:00, Sat 9:00–14:00 (Caracas),
-- Sunday closed. Optional holidays. Used by the agent (context + business_hours tool + handoff result) to tell the
-- customer when a person will answer. Assignment (round robin) keeps using each advisor's own shifts.
-- weekday = ISO day of week: 1 = Monday … 7 = Sunday. brand null = every brand of the country; rows for a specific
-- brand replace the country rows for that brand.

create table if not exists public.business_hours (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  brand       text references public.brands(code),
  weekday     smallint not null check (weekday between 1 and 7),
  open_time   time not null,
  close_time  time not null,
  created_at  timestamptz not null default now(),
  check (close_time > open_time)
);
create unique index if not exists business_hours_uniq
  on public.business_hours (country, coalesce(brand, ''), weekday, open_time);

create table if not exists public.business_holidays (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  date        date not null,
  name        text not null,
  created_at  timestamptz not null default now(),
  unique (country, date)
);

alter table public.business_hours enable row level security;
alter table public.business_holidays enable row level security;

drop policy if exists business_hours_select on public.business_hours;
create policy business_hours_select on public.business_hours for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists business_hours_ins on public.business_hours;
create policy business_hours_ins on public.business_hours for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin']))::text[]));
drop policy if exists business_hours_upd on public.business_hours;
create policy business_hours_upd on public.business_hours for update to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));
drop policy if exists business_hours_del on public.business_hours;
create policy business_hours_del on public.business_hours for delete to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists business_holidays_select on public.business_holidays;
create policy business_holidays_select on public.business_holidays for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists business_holidays_ins on public.business_holidays;
create policy business_holidays_ins on public.business_holidays for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin']))::text[]));
drop policy if exists business_holidays_upd on public.business_holidays;
create policy business_holidays_upd on public.business_holidays for update to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));
drop policy if exists business_holidays_del on public.business_holidays;
create policy business_holidays_del on public.business_holidays for delete to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]));

grant select, insert, update, delete on public.business_hours, public.business_holidays to authenticated;
grant all on public.business_hours, public.business_holidays to service_role;

-- seed VE (both brands)
insert into public.business_hours (country, brand, weekday, open_time, close_time)
select 'VE', null, d, '09:00', '17:00' from generate_series(1, 5) d
on conflict do nothing;
insert into public.business_hours (country, brand, weekday, open_time, close_time)
values ('VE', null, 6, '09:00', '14:00')
on conflict do nothing;

-- rows that apply to (country, brand): the brand's own rows if it has any, otherwise the country rows
create or replace function public.business_hours_rows(p_country text, p_brand text)
returns setof public.business_hours
language sql stable security definer set search_path = '' as $$
  select h.* from public.business_hours h
   where h.country = p_country
     and ((p_brand is not null and h.brand = p_brand)
          or (h.brand is null and not exists (select 1 from public.business_hours b
                                               where b.country = p_country and p_brand is not null and b.brand = p_brand)))
$$;

create or replace function public.is_business_open(p_country text, p_brand text default null, p_at timestamptz default now())
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_local timestamp;
begin
  select timezone into v_tz from public.countries where code = p_country;
  v_local := p_at at time zone coalesce(v_tz, 'America/Caracas');
  if exists (select 1 from public.business_holidays where country = p_country and date = v_local::date) then
    return false;
  end if;
  return exists (select 1 from public.business_hours_rows(p_country, p_brand) h
                  where h.weekday = extract(isodow from v_local)::int
                    and v_local::time >= h.open_time and v_local::time < h.close_time);
end $$;

-- next moment a person is on duty (p_at itself when open now); null if nothing in the next 21 days
create or replace function public.next_business_open(p_country text, p_brand text default null, p_at timestamptz default now())
returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_local timestamp; v_day date; i int; r record;
begin
  if public.is_business_open(p_country, p_brand, p_at) then return p_at; end if;
  select coalesce(timezone, 'America/Caracas') into v_tz from public.countries where code = p_country;
  v_tz := coalesce(v_tz, 'America/Caracas');
  v_local := p_at at time zone v_tz;
  for i in 0..21 loop
    v_day := v_local::date + i;
    continue when exists (select 1 from public.business_holidays where country = p_country and date = v_day);
    for r in select h.open_time from public.business_hours_rows(p_country, p_brand) h
              where h.weekday = extract(isodow from v_day)::int order by h.open_time loop
      if i > 0 or r.open_time > v_local::time then
        return (v_day + r.open_time) at time zone v_tz;
      end if;
    end loop;
  end loop;
  return null;
end $$;

-- everything the agent needs in one object
create or replace function public.business_hours_info(p_country text, p_brand text default null, p_at timestamptz default now())
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_next timestamptz;
begin
  select coalesce(timezone, 'America/Caracas') into v_tz from public.countries where code = p_country;
  v_tz := coalesce(v_tz, 'America/Caracas');
  if not exists (select 1 from public.business_hours_rows(p_country, p_brand)) then return null; end if;
  v_next := public.next_business_open(p_country, p_brand, p_at);
  return jsonb_build_object(
    'timezone', v_tz,
    'open_now', public.is_business_open(p_country, p_brand, p_at),
    'next_open', v_next,
    'next_open_local', to_char(v_next at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
    'schedule', (select jsonb_agg(jsonb_build_object('weekday', h.weekday, 'open', to_char(h.open_time, 'HH24:MI'), 'close', to_char(h.close_time, 'HH24:MI'))
                                  order by h.weekday, h.open_time)
                   from public.business_hours_rows(p_country, p_brand) h),
    'holidays', coalesce((select jsonb_agg(jsonb_build_object('date', d.date, 'name', d.name) order by d.date)
                            from public.business_holidays d
                           where d.country = p_country and d.date between (p_at at time zone v_tz)::date and (p_at at time zone v_tz)::date + 30), '[]'::jsonb));
end $$;

revoke all on function public.business_hours_rows(text, text) from public, anon;
revoke all on function public.is_business_open(text, text, timestamptz) from public, anon;
revoke all on function public.next_business_open(text, text, timestamptz) from public, anon;
revoke all on function public.business_hours_info(text, text, timestamptz) from public, anon;
grant execute on function public.business_hours_rows(text, text) to authenticated, service_role;
grant execute on function public.is_business_open(text, text, timestamptz) to authenticated, service_role;
grant execute on function public.next_business_open(text, text, timestamptz) to authenticated, service_role;
grant execute on function public.business_hours_info(text, text, timestamptz) to authenticated, service_role;

-- motor_context gains 'hours' (same definition as 0106 plus that key)
create or replace function public.motor_context(p_conversation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  select max(created_at) into v_last_out from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'vertical', c.vertical, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs) from public.contacts ct where ct.id = c.contact_id),
    'wa_id', v_wa,
    'memory', (select cm.summary from public.contact_memory cm where cm.contact_id = c.contact_id),
    'state', (select to_jsonb(s) from kenex_motor.conversation_state s where s.conversation_id = c.id),
    'inbox', (select jsonb_build_object('ai_mode', i.ai_mode, 'debounce_ms', i.debounce_ms, 'channel_account_id', i.channel_account_id)
                from public.inboxes i where i.id = c.inbox_id),
    'switches', jsonb_build_object(
       'global', coalesce((select (value)::text::boolean from public.settings where key = 'ai_global_enabled'), true),
       'country', (select co.ai_enabled from public.countries co where co.code = c.country),
       'timezone', (select co.timezone from public.countries co where co.code = c.country)),
    'profile', (select to_jsonb(p) from public.ai_profiles p
                 where p.country = c.country and p.brand is not distinct from c.brand and p.active
                 order by p.version desc limit 1),
    'fx', public.motor_fx_rate(c.country),
    'hours', public.business_hours_info(c.country, c.brand, now()),
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private and kind not in ('note','event') and author_type <> 'system'
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('message_id', md.message_id, 'transcript', md.transcript, 'stt_status', md.stt_status,
                'duration_s', md.duration_s)), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $$;

revoke all on function public.motor_context(uuid) from public, anon, authenticated;
grant execute on function public.motor_context(uuid) to service_role;
