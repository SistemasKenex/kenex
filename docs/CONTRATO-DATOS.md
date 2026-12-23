# Kenex · Contrato de datos y de repositorio (v1, 5-dic-2026)

Este archivo es el contrato entre los equipos que construyen en paralelo (base de datos, motor/agente, admin web, base de conocimiento). **Los nombres de tablas, columnas y valores de aquí son obligatorios.** Se pueden AGREGAR columnas, índices, tablas y funciones; no renombrar ni quitar lo de aquí sin avisar en `docs/CAMBIOS-CONTRATO.md`.

Plan de producto completo: `PLAN.md`. Prototipo visual de referencia: `prototipo/index.html`.

## 1. Repositorio

```
Kenex/
  PLAN.md · docs/ · investigacion/ · prototipo/ · kb/ (fuentes de la KB) · scripts/
  supabase/
    config.toml
    migrations/   0001_… a 0099_…  → equipo base de datos (núcleo)
                  0100_… a 0199_…  → equipo motor/agente (edge functions, colas, RPC del agente)
                  0200_… a 0299_…  → equipo admin web (vistas/RPC de lectura para pantallas)
                  0300_… a 0399_…  → base de conocimiento (seed de KB)
    functions/    Edge Functions (Deno, TypeScript). Código compartido en functions/_shared/
  web/            Next.js (App Router, TypeScript) · admin + página pública del chat /c/[slug]
```

- Migraciones: SQL plano, idempotente cuando sea razonable (`if not exists`, `create or replace`). Se aplican con `python -I scripts/migrate.py` (lo crea el equipo de base de datos; registra cada archivo aplicado en `kenex_meta.applied_migrations` y aplica solo los pendientes, en orden). Para consultas sueltas: `python -I scripts/supa_sql.py archivo.sql` o `-` por stdin (nunca SQL por argv: Windows daña las tildes).
- Proyecto Supabase: `pfmorgdfdalskqetysax` (us-east-1, Postgres 17). Token de gestión: `SUPABASE_ACCESS_TOKEN` en `.env.local`.
- CLI: `npx supabase@latest …` con `SUPABASE_ACCESS_TOKEN` en el entorno y `--project-ref pfmorgdfdalskqetysax`.
- **Secretos:** jamás se imprimen, ni se escriben en archivos versionados, ni en logs. `.env.local` está en `.gitignore`. Las Edge Functions los leen de los secrets del proyecto (`Deno.env.get`).
- **Odoo: SOLO LECTURA siempre** (lista blanca `search_read`, `read`, `search_count`, `fields_get`; `limit` ≤ 50; campos explícitos). **Shopify: solo queries de lectura**, nunca mutations. Las variables `SHOPIFY_CUBITT_VE_PIPELINE_*` son de otro equipo: no se usan ni se tocan.
- No hacer `git commit` ni `push` (lo decide Gabriel; el repo remoto es público).
- Idioma: código, nombres técnicos y comentarios en inglés; textos de interfaz y de cara al cliente en español de Venezuela.

## 2. Convenciones

- PK `id uuid default gen_random_uuid()`, salvo `countries.code` y `brands.code` (texto).
- Toda tabla operativa lleva `country text not null references countries(code)`; `brand text references brands(code)` donde aplique (null = ambas marcas o no aplica).
- `created_at timestamptz not null default now()`; `updated_at` donde se edita.
- Valores cerrados con `check` (no enums de Postgres, para poder ampliarlos sin migraciones pesadas).
- `vertical` ∈ `ventas | pedidos | garantias (retail) | garantias_mayor | info` (0604; `kb_documents` y `learned_rules` siguen con cuatro, sin `garantias_mayor`).
- `channel_kind` ∈ `whatsapp | instagram | webchat`.
- Esquema `public` para tablas de la app; `kenex_meta` para control interno; funciones auxiliares de RLS en esquema `app`.

## 3. Tablas núcleo (nombres y columnas obligatorias)

### Configuración
- `countries(code PK, name, timezone, currency, locale, ai_enabled bool default true, marketing_enabled bool default true, active bool)` · seed: `VE` (America/Caracas, USD, es-VE), `PA`, `CO` inactivos.
- `brands(code PK, name)` · seed: `cubitt` (Cubitt), `casio` (Casio).
- `country_brands(country, brand, store_url, store_domain, whatsapp_public, active)` · VE/cubitt `https://cubitt.com.ve`, VE/casio `https://casiostore.rower.com.ve`.
- `settings(key PK, value jsonb, updated_at)` · interruptores globales (`ai_global_enabled`, etc.).

### Usuarios y reparto
- `profiles(id PK = auth.users.id, full_name, email, avatar_url, is_platform_admin bool, active bool)`.
- `memberships(id, user_id, country null=todos, role check in ('admin','supervisor','agent','campaigns'), max_concurrent int default 8, active)`.
- `user_presence(user_id PK, status check in ('online','away','offline'), last_seen_at)`.
- `queues(id, country, name, brand null, channel_kind null, vertical null, sla_first_reply_min int, active)`.
- `queue_members(id, queue_id, user_id, active, last_assigned_at)`.
- `shifts(id, user_id, weekday 0-6, start_time time, end_time time)` · `absences(id, user_id, starts_at, ends_at, reason)`.
- `assignment_events(id, conversation_id, queue_id, user_id, reason, result, eligible_count, created_at)`.
- RPC: `assign_conversation(p_conversation_id uuid) returns uuid` (usuario asignado o null) y `next_eligible(p_queue_id uuid, p_n int default 3)` (solo lectura, misma lógica). Algoritmo: PLAN §5b.3.

### Canales
- `channel_accounts(id, country, brand, kind channel_kind, name, external_id (phone_number_id | ig_user_id | null), waba_id, config jsonb, token_secret_name text, status, created_at)`.
- `inboxes(id, country, brand, channel_account_id, name, ai_mode check in ('off','shadow','auto') default 'auto', debounce_ms int, queue_id, active)`.
- `chat_links(id, inbox_id, country, brand, slug unique, title, welcome_text, source, utm jsonb, prechat jsonb, active, created_by, created_at)`.
- `webchat_sessions(id, chat_link_id, contact_id, conversation_id, token_hash text unique, user_agent, created_at, last_seen_at)`.

### Contactos y conversaciones
- `contacts(id, country, name, phone_e164, email, doc_last4, attrs jsonb, odoo_partner_id int, shopify_customer_id text, merged_into uuid, created_at, updated_at)`.
- `contact_identities(id, contact_id, channel_account_id, external_id, verified_level smallint default 0, unique(channel_account_id, external_id))`.
- `conversations(id, number bigint unique (secuencia legible), country, brand, inbox_id, contact_id, channel_kind, status check in ('open','pending','snoozed','resolved'), handled_by check in ('ai','human'), ai_paused bool default false, assignee_user_id, queue_id, chat_link_id, vertical, intent, stage_id, stage_entered_at, outcome, sentiment, summary, products text[], order_refs text[], labels text[], identity_level smallint default 0, last_message_at, last_inbound_at, agent_due_at, agent_lock_until, window_expires_at, first_reply_at, resolved_at, cost_ai_usd numeric(12,6) default 0, created_at, updated_at)`.
- `messages` **particionada por mes** sobre `created_at`, PK `(id, created_at)`: `(id, conversation_id, country, direction check in ('in','out'), author_type check in ('contact','ai','user','system'), author_id uuid, kind check in ('text','image','audio','video','document','product_card','template','note','event'), is_private bool default false, body text, payload jsonb, external_id text, client_msg_id text, delivery_status, ai_run_id uuid, created_at)`. Dedupe: índice único por `(conversation_id, client_msg_id, created_at)` y por `(external_id, created_at)` donde no son null. Publicación de Realtime con `publish_via_partition_root = true`.
- `media(id, message_id, conversation_id, country, storage_path, mime, bytes, duration_s, purge_after, transcript, transcript_lang, stt_status, stt_model, stt_ms, created_at)`.
- `handoffs(id, conversation_id, country, reason, summary, ai_run_id, created_at, taken_by, taken_at)`.

### Etapas
- `pipelines(id, country, vertical, name, active)` · `pipeline_stages(id, pipeline_id, position int, key text, name text (EDITABLE por admin/supervisor), kind check in ('open','won','lost','closed'), color, sla_minutes, active)` · `stage_events(id, conversation_id, country, from_stage, to_stage, actor check in ('ai','rule','user'), actor_id, reason, created_at)`.
- RPC `move_stage(p_conversation_id, p_stage_key text, p_actor text, p_reason text)`. La IA y las reglas usan `key` (estable); la interfaz muestra `name` (editable). Seed de etapas: PLAN §3.4b.

### Base de conocimiento (editable y versionada)
- `kb_documents(id, country null=todos, brand null=ambas, vertical, slug unique, title, description, source_file, source_kind, status check in ('draft','published','archived'), created_at, updated_at, updated_by)`.
- `kb_sections(id, document_id, position int, heading, body_md, tags text[], audience check in ('cliente','interno') default 'cliente', status check in ('draft','published'), version int default 1, verified_by, verified_at, search_tsv tsvector (spanish sin tildes), updated_at, updated_by)`.
- `kb_section_versions(id, section_id, version, heading, body_md, status, edited_by, edited_at, change_note)` · cada edición de `kb_sections` guarda la versión anterior (trigger).
- `kb_assets(id, document_id, section_id null, kind check in ('video','image','pdf'), title, storage_path (bucket kb-assets), mime, bytes, send_caption, created_at)`.
- RPC `kb_search(p_country text, p_brand text, p_query text, p_vertical text default null, p_limit int default 6)` · solo secciones `published` de documentos `published`; busca sin tildes; devuelve id, documento, heading, body_md, rank.

### Comercio (espejos y conexiones)
- `commerce_connections(id, country, brand null, kind check in ('shopify','odoo'), name, base_url, config jsonb, secret_prefix text (prefijo de las variables, p. ej. SHOPIFY_CUBITT_VE), read_only bool default true check (read_only), status, last_sync_at)`.
- `catalog_products(id, connection_id, country, brand, product_gid unique, handle, title, product_type, vendor, tags text[], status, url, description_text, specs jsonb, family_code text, image_url, search_text text, search_tsv tsvector, updated_at)`.
- `catalog_variants(id, product_id, variant_gid unique, legacy_id bigint, sku, title, options jsonb, color_es text, price_usd numeric(12,2), compare_at_usd numeric(12,2), available bool, low_stock bool, image_url, updated_at)`.
- `fx_rates(id, country, source, rate numeric, valid_on date, created_at)`.
- `order_lookups(id, conversation_id, country, connection_id, query jsonb, identity_level smallint, found bool, created_at)`.

### Agente
- `ai_profiles(id, country, brand, version int, model text default 'claude-haiku-5-5', system_prompt text, settings jsonb, active bool, created_at)`.
- `ai_runs` **particionada por mes**: `(id, conversation_id, country, brand, model, profile_version, vertical, intent, stage_key, tokens_in, tokens_cache_read, tokens_cache_write, tokens_out, cost_usd numeric(12,6), latency_ms, tools jsonb, outcome check in ('answered','handoff','silent','blocked','error','shadow'), guard_flags text[], error text, created_at)`.
- `tool_calls` **particionada por mes**: `(id, ai_run_id, conversation_id, country, tool, args jsonb, ok bool, latency_ms, result_summary text, created_at)`.
- `contact_memory(id, contact_id unique, country, facts jsonb, summary text, updated_at)`.
- `learned_rules(id, country, brand, vertical, rule text, evidence jsonb, status check in ('proposed','approved','rejected'), proposed_at, decided_by, decided_at)`.
- `incidents(id, country, kind, severity, detail jsonb, resolved_at, created_at)` · `audit_log(id, actor_id, action, entity, entity_id, detail jsonb, created_at)`.

### Campañas (PLAN §6b)
- `wa_templates`, `audiences`, `campaigns`, `campaign_recipients` según PLAN §6b. Venezuela **sí** puede recibir marketing (`countries.marketing_enabled = true`, decisión de Gabriel 5-dic).

## 4. Seguridad (RLS)
- RLS activado en TODAS las tablas de `public`. El service role (Edge Functions) la salta.
- Funciones auxiliares en `app`: `app.is_platform_admin()`, `app.has_country(p_country text)`, `app.role_in(p_country text)`, `app.can_see_conversation(p_conversation_id uuid)`.
- Asesor: sus conversaciones + sin asignar de sus colas. Supervisor: todo su país. Admin: todo. Campañas: plantillas, audiencias y campañas; no conversaciones.
- La página pública del chat **no** usa la anon key contra tablas: habla solo con la Edge Function `webchat`.

## 5. Storage
Buckets privados: `media` (adjuntos y audios; audios con `purge_after` 12 meses), `kb-assets` (videos y archivos que el agente puede enviar), `kb-sources` (manuales originales).

## 6. Edge Functions (nombres)
`webchat` (pública, sin JWT; sesión por token propio) · `agent-turn` (interna, protegida por secreto `KENEX_INTERNAL_SECRET`) · `send-message` (JWT del usuario; respuesta manual) · `meta-webhook` (WhatsApp/Instagram; verificación GET y firma) · `catalog-sync` (Shopify → espejo) · `commerce-lookup` (JWT; Odoo/Shopify solo lectura para la ficha del contacto) · `kb-admin` (opcional; subir assets).
