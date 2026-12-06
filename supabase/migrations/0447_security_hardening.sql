-- 0447 · Endurecimiento de seguridad (auditoría del 6-dic-2026, aprobado por Gabriel: "si avanza con esos").
-- 1) Tope de gasto de la IA: presupuesto diario por país (settings.ai_daily_budget_usd) y tope de turnos de la IA por
--    conversación en 24 h (settings.ai_conv_turns_24h). Lo consulta agent-turn con motor_ai_budget antes de llamar al
--    modelo; si se pasa, la conversación va a una persona (no se gasta más). Así el chat web público no puede quemar
--    el presupuesto de Anthropic.
-- 4) conversations: authenticated ya no puede editar cualquier columna. Solo las que cambia la pantalla directo
--    (status, resolved_at, handled_by, ai_paused, snoozed_until); lo demás pasa por RPC (move_stage,
--    update_conversation_meta, take/reassign). Antes un asesor podía escribir order_refs o contact_id y consultar
--    pedidos o datos de otros clientes.
-- 5) Adjuntos de clientes (bucket media): cada quien solo lee los de conversaciones que puede ver
--    (webchat/<conv>/…, whatsapp/<conv>/…, inbox/<país>/<conv>/…). Antes cualquier miembro listaba y leía todo.
-- Bajo: anon sin permisos de tabla (ninguna política lo dejaba leer: se cierra también el permiso), sin TRUNCATE para
--    anon/authenticated (TRUNCATE no pasa por RLS), y el nombre del secreto de Meta de
--    channel_accounts limitado a secretos de Meta.

-- ---------- 1) AI budget ----------
insert into public.settings (key, value) values ('ai_daily_budget_usd', '20'::jsonb) on conflict (key) do nothing;
insert into public.settings (key, value) values ('ai_conv_turns_24h', '60'::jsonb) on conflict (key) do nothing;

create or replace function public.motor_ai_budget(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c record;
  v_tz text;
  v_day_start timestamptz;
  v_budget numeric;
  v_cap int;
  v_spent numeric;
  v_turns int;
begin
  select cv.id, cv.country, cv.channel_kind into c from public.conversations cv where cv.id = p_conversation_id;
  if not found then return null; end if;
  select coalesce(co.timezone, 'UTC') into v_tz from public.countries co where co.code = c.country;
  v_day_start := ((now() at time zone v_tz)::date)::timestamp at time zone v_tz;
  select coalesce((select (value #>> '{}')::numeric from public.settings where key = 'ai_daily_budget_usd'), 20) into v_budget;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'ai_conv_turns_24h'), 60) into v_cap;
  select coalesce(sum(a.cost_usd), 0) into v_spent from public.ai_runs a where a.country = c.country and a.created_at >= v_day_start;
  select count(*) into v_turns from public.ai_runs a
   where a.conversation_id = c.id and a.created_at >= now() - interval '24 hours' and a.model is not null;
  return jsonb_build_object('budget_usd', v_budget, 'spent_today_usd', v_spent, 'over_budget', v_budget > 0 and v_spent >= v_budget,
                            'conv_turns_24h', v_turns, 'conv_cap', v_cap, 'over_conv_cap', v_cap > 0 and v_turns >= v_cap,
                            'channel', c.channel_kind);
end $$;
revoke all on function public.motor_ai_budget(uuid) from public, anon, authenticated;
grant execute on function public.motor_ai_budget(uuid) to service_role;

-- ---------- 4) conversations: column-level update ----------
revoke update on public.conversations from authenticated;
grant update (status, resolved_at, handled_by, ai_paused, snoozed_until) on public.conversations to authenticated;

-- ---------- 5) customer media: per conversation ----------
create or replace function app.can_read_media(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p1 text := split_part(p_name, '/', 1);
  v_conv text;
begin
  v_conv := case p1 when 'inbox' then split_part(p_name, '/', 3)
                    when 'webchat' then split_part(p_name, '/', 2)
                    when 'whatsapp' then split_part(p_name, '/', 2)
                    else null end;
  if v_conv ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app.can_see_conversation(v_conv::uuid);
  end if;
  -- any other path in the media bucket: country admins and supervisors only
  return app.is_platform_admin() or cardinality(app.my_countries(array['admin','supervisor'])) > 0;
end $$;
grant execute on function app.can_read_media(text) to authenticated;

drop policy if exists kenex_storage_read on storage.objects;
drop policy if exists kenex_kb_read on storage.objects;
drop policy if exists kenex_media_read on storage.objects;
create policy kenex_kb_read on storage.objects for select to authenticated
  using (bucket_id in ('kb-assets', 'kb-sources') and (select app.has_any_membership()));
create policy kenex_media_read on storage.objects for select to authenticated
  using (bucket_id = 'media' and app.can_read_media(name));

-- ---------- low ----------
-- anon: no table privileges in public (no policy ever let it read; the webchat goes through Edge Functions)
revoke all on all tables in schema public from anon;
alter default privileges for role postgres in schema public revoke all on tables from anon;
-- TRUNCATE skips RLS: nobody but the server
revoke truncate on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke truncate on tables from anon, authenticated;
-- pg_net: its functions belong to supabase_admin and were granted to PUBLIC by that role, so postgres cannot revoke them
-- (a revoke here is a silent no-op). Not reachable anyway: PostgREST only exposes public and graphql_public, and the
-- public wrappers (fx_refresh, motor_call) are not executable by anon/authenticated (checked 6-dic-2026).
-- the Meta token secret name can only point at a Meta secret
alter table public.channel_accounts drop constraint if exists channel_accounts_token_secret_name_chk;
alter table public.channel_accounts add constraint channel_accounts_token_secret_name_chk
  check (token_secret_name is null or token_secret_name ~ '^(META|WA|WHATSAPP|IG|INSTAGRAM)_[A-Z0-9_]+$');

notify pgrst, 'reload schema';
