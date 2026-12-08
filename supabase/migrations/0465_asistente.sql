-- 0465 · Asistente de análisis para administradores (Managed Agent con Opus 5.5, widget flotante; Gabriel, 7-dic).
--
-- El agente vive en Anthropic; la función `asistente` es el plano de datos y ejecuta sus herramientas propias. Las
-- consultas a la base corren con la sesión de quien pregunta (SECURITY INVOKER): la RLS de cada tabla aplica, así que
-- un admin de un país solo ve su país. Todo es de solo lectura.
--
--  * asistente_sesiones: las conversaciones de cada admin con el agente. Cada persona ve solo las suyas; la función
--    las guarda con la clave de servicio.
--  * asistente_puede(): admin de plataforma o con rol admin activo en algún país.
--  * asistente_consultar(sql, limite): una consulta SELECT/WITH envuelta en un SELECT, revisada antes con
--    asistente_revisar_consulta (sin funciones de la aplicación ni esquemas internos, sin columnas con secretos) y
--    ejecutada en una transacción de solo lectura.
--  * asistente_esquema(tablas): columnas, comentarios y filas aproximadas, para que el agente no adivine.

begin;

create table if not exists public.asistente_sesiones (
  session_id text primary key check (session_id like 'sesn_%'),
  user_id uuid not null references auth.users(id) on delete cascade,
  titulo text not null default '',
  ultimo_contexto text,
  created_at timestamptz not null default now(),
  ultimo_uso timestamptz not null default now()
);
create index if not exists asistente_sesiones_user on public.asistente_sesiones (user_id, ultimo_uso desc);
alter table public.asistente_sesiones enable row level security;
revoke all on public.asistente_sesiones from anon, authenticated;
grant select on public.asistente_sesiones to authenticated;
drop policy if exists asistente_sesiones_own on public.asistente_sesiones;
create policy asistente_sesiones_own on public.asistente_sesiones for select to authenticated
  using (user_id = (select auth.uid()));
comment on table public.asistente_sesiones is 'Conversaciones de cada administrador con el asistente (Managed Agent). Solo las propias. 0465.';

create or replace function public.asistente_puede()
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.is_platform_admin() or exists (
    select 1 from public.memberships m join public.profiles p on p.id = m.user_id
     where m.user_id = auth.uid() and m.active and p.active and m.role = 'admin'), false)
$$;
revoke all on function public.asistente_puede() from public, anon;
grant execute on function public.asistente_puede() to authenticated;

-- Columnas que el asistente nunca lee: enlaces de un solo uso y referencias a secretos.
create or replace function public.asistente_columnas_ocultas()
returns table (tabla text, columna text)
language sql immutable set search_path = '' as $$
  values ('webchat_sessions', 'token_hash'), ('campaign_recipients', 'click_token'), ('csat_surveys', 'token'),
         ('commerce_connections', 'secret_prefix'), ('channel_accounts', 'token_secret_name'),
         ('contacts', 'doc_number')
$$;
revoke all on function public.asistente_columnas_ocultas() from public, anon;
grant execute on function public.asistente_columnas_ocultas() to authenticated;

-- Revisión con el plan (SECURITY DEFINER para planear sin las policies: así aparecen solo las tablas que escribió la
-- persona). EXPLAIN sin ANALYZE no ejecuta nada.
create or replace function public.asistente_revisar_consulta(p_envuelta text, p_original text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  v_plan jsonb;
  v_texto text;
  v_sql text;
  v_nodo jsonb;
  v_rel text;
  v_esq text;
  v_alias text;
  v_raiz text;
  v_col text;
  v_fn text;
  v_prohibidas text[] := array['set_config', 'current_setting', 'query_to_xml', 'query_to_xml_and_xmlschema',
    'query_to_xmlschema', 'cursor_to_xml', 'cursor_to_xmlschema', 'table_to_xml', 'table_to_xml_and_xmlschema',
    'table_to_xmlschema', 'schema_to_xml', 'schema_to_xml_and_xmlschema', 'schema_to_xmlschema', 'database_to_xml',
    'database_to_xml_and_xmlschema', 'database_to_xmlschema', 'dblink', 'dblink_exec', 'lo_import', 'lo_export',
    'lo_get', 'lo_from_bytea', 'pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'pg_stat_file', 'pg_sleep',
    'pg_sleep_for', 'pg_sleep_until', 'pg_terminate_backend', 'pg_cancel_backend', 'pg_advisory_lock',
    'pg_advisory_xact_lock', 'pg_try_advisory_lock', 'pg_notify', 'nextval', 'setval', 'txid_current',
    'pg_current_xact_id', 'http', 'http_get', 'http_post'];
begin
  if not public.asistente_puede() then
    raise exception 'El asistente es solo para administradores' using errcode = '42501';
  end if;
  -- Funciones: en el texto que escribió la persona, sin comentarios
  v_sql := regexp_replace(regexp_replace(p_original, '/\*.*?\*/', ' ', 'g'), '--[^\n]*', ' ', 'g');
  if v_sql ~* 'u&["'']' then
    raise exception 'SIN_PERMISO: no se admiten identificadores con escapes Unicode (U&)';
  end if;
  foreach v_fn in array v_prohibidas loop
    if v_sql ~* ('(^|[^a-z0-9_])"?' || v_fn || '"?\s*\(') then
      raise exception 'SIN_PERMISO: la función % no está permitida en el asistente', v_fn;
    end if;
  end loop;
  select p.proname into v_fn
    from pg_catalog.pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace, 'kenex_meta'::regnamespace)
     and v_sql ~* ('(^|[^a-z0-9_])"?' || p.proname || '"?\s*\(')
   limit 1;
  if v_fn is not null then
    raise exception 'SIN_PERMISO: la función % es interna de la aplicación; consulta las tablas directamente', v_fn;
  end if;
  if v_sql ~* '(^|[^a-z0-9_])"?(net|vault|extensions|graphql|graphql_public|supabase_functions|cron|pgsodium|auth|storage|realtime|pg_catalog|information_schema|app|kenex_meta|partman)"?\s*\.' then
    raise exception 'SIN_PERMISO: solo se pueden consultar las tablas de la aplicación (esquema public)';
  end if;

  begin
    execute 'EXPLAIN (VERBOSE, FORMAT JSON) ' || p_envuelta into v_plan;
  exception when others then
    raise exception 'La consulta no es válida: %', sqlerrm;
  end;
  v_texto := v_plan::text;

  for v_nodo in select jsonb_path_query(v_plan, 'strict $.** ? (exists(@."Relation Name"))') loop
    v_rel := v_nodo->>'Relation Name';
    v_esq := coalesce(v_nodo->>'Schema', 'public');
    v_alias := coalesce(v_nodo->>'Alias', v_rel);
    -- Una partición cuenta como su tabla madre (messages y similares)
    select r.relname into v_raiz
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      join pg_catalog.pg_class r on r.oid = coalesce(pg_catalog.pg_partition_root(c.oid), c.oid)
     where n.nspname = v_esq and c.relname = v_rel and r.relnamespace = 'public'::regnamespace;
    if v_raiz is null then
      raise exception 'SIN_PERMISO: no se puede consultar %.%: solo las tablas de la aplicación', v_esq, v_rel;
    end if;
    if v_raiz = 'asistente_sesiones' then
      raise exception 'SIN_PERMISO: asistente_sesiones es de uso interno';
    end if;
    for v_col in select o.columna from public.asistente_columnas_ocultas() o where o.tabla = v_raiz loop
      if v_texto ~ ('(^|[^a-z0-9_])"?' || v_alias || '"?\.\*') then
        raise exception 'SIN_PERMISO: % tiene columnas ocultas (%); pide las columnas por nombre', v_raiz, v_col;
      end if;
      if v_texto ~ ('(^|[^a-z0-9_])"?' || v_alias || '"?\."?' || v_col || '"?([^a-z0-9_]|$)') then
        raise exception 'SIN_PERMISO: la columna %.% está oculta para el asistente', v_raiz, v_col;
      end if;
    end loop;
  end loop;
end;
$$;
revoke all on function public.asistente_revisar_consulta(text, text) from public, anon;
grant execute on function public.asistente_revisar_consulta(text, text) to authenticated;

-- La consulta: SECURITY INVOKER a propósito (la RLS de quien pregunta aplica). El tope de tiempo es el del rol
-- authenticated (8 s): consultas grandes hay que filtrarlas por fecha o agregarlas.
create or replace function public.asistente_consultar(p_sql text, p_limite integer default 500)
returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare
  v_sql text := regexp_replace(btrim(coalesce(p_sql, '')), ';\s*$', '');
  v_lim integer := least(greatest(coalesce(p_limite, 500), 1), 2000);
  v_envuelta text;
  v_filas jsonb;
  v_n integer;
begin
  if v_sql = '' then raise exception 'La consulta está vacía'; end if;
  -- Se revisa y se ejecuta EXACTAMENTE este texto, dentro de un SELECT: un INSERT/UPDATE/DELETE (ni un WITH que
  -- modifique datos) no entra en una subconsulta, y EXECUTE no admite varias sentencias.
  v_envuelta := 'SELECT coalesce(jsonb_agg(to_jsonb(q)), ''[]''::jsonb) FROM (SELECT * FROM (' || v_sql
                || E'\n) AS consulta LIMIT ' || (v_lim + 1) || ') AS q';
  perform public.asistente_revisar_consulta(v_envuelta, v_sql);
  perform set_config('transaction_read_only', 'on', true);
  execute v_envuelta into v_filas;
  v_n := jsonb_array_length(v_filas);
  return jsonb_build_object(
    'filas', case when v_n > v_lim
                  then (select jsonb_agg(x order by i) from jsonb_array_elements(v_filas) with ordinality e(x, i) where i <= v_lim)
                  else v_filas end,
    'cantidad', least(v_n, v_lim),
    'truncado', v_n > v_lim);
end;
$$;
revoke all on function public.asistente_consultar(text, integer) from public, anon;
grant execute on function public.asistente_consultar(text, integer) to authenticated;

-- Esquema: sin tablas pedidas, la lista de tablas con su descripción y filas aproximadas; con tablas, sus columnas.
create or replace function public.asistente_esquema(p_tablas text[] default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.asistente_puede() then
    raise exception 'El asistente es solo para administradores' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'tabla', c.relname,
             'filas_aprox', greatest(c.reltuples, 0)::bigint,
             'descripcion', pg_catalog.obj_description(c.oid, 'pg_class'))
           || case when p_tablas is null then '{}'::jsonb else jsonb_build_object('columnas',
                (select jsonb_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
                                  || coalesce(' -- ' || pg_catalog.col_description(c.oid, a.attnum), '') order by a.attnum)
                   from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and not exists (select 1 from public.asistente_columnas_ocultas() o
                                     where o.tabla = c.relname and o.columna = a.attname))) end
           order by c.relname), '[]'::jsonb)
      from pg_catalog.pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
       and not c.relispartition and c.relname <> 'asistente_sesiones'
       and (p_tablas is null or c.relname = any (p_tablas)));
end;
$$;
revoke all on function public.asistente_esquema(text[]) from public, anon;
grant execute on function public.asistente_esquema(text[]) to authenticated;

commit;
