# Kenex · Esquema de base de datos (núcleo 0001–0099)

Resumen navegable de lo que crea el equipo de base de datos en el proyecto Supabase `pfmorgdfdalskqetysax`. Contrato obligatorio: `docs/CONTRATO-DATOS.md`. Lo agregado o cambiado respecto del contrato: `docs/CAMBIOS-CONTRATO.md` (sección "Base de datos").

## Índice
1. [Cómo migrar](#1-cómo-migrar)
2. [Esquemas, extensiones y búsqueda en español](#2-esquemas-extensiones-y-búsqueda-en-español)
3. [Tablas](#3-tablas)
4. [RPC (funciones que llama la app)](#4-rpc)
5. [RLS: quién ve qué](#5-rls-quién-ve-qué)
6. [Particiones, Realtime, Storage y cron](#6-particiones-realtime-storage-y-cron)
7. [Seed de Venezuela y usuarios de desarrollo](#7-seed-de-venezuela-y-usuarios-de-desarrollo)
8. [Verificación](#8-verificación)

---

## 1. Cómo migrar

```
python -I scripts/migrate.py --status     # aplicado / pendiente / MODIFIED / orphan
python -I scripts/migrate.py              # aplica TODO lo pendiente, en orden, se detiene al primer error
python -I scripts/migrate.py --to 0099    # aplica solo hasta el prefijo indicado (inclusive)
python -I scripts/supa_sql.py archivo.sql # consulta suelta (o "-" por stdin; nunca SQL por argv)
python -I scripts/dev_bootstrap.py        # claves en .env.local + usuarios de desarrollo (idempotente)
python -I scripts/supa_sql.py scripts/verify_db.sql   # verificación funcional (todo en una transacción que se revierte)
```

- Cada archivo `supabase/migrations/NNNN_nombre.sql` se envía dentro de `BEGIN … COMMIT` junto con su fila en `kenex_meta.applied_migrations(filename, checksum sha256, applied_at)`. Si falla, no queda nada a medias.
- Un archivo ya aplicado **no se edita**: si cambia su checksum, `--status` lo marca `MODIFIED` y no se vuelve a aplicar. Se corrige con una migración nueva.
- Primera línea `-- migrate:no-transaction` = se envía sin `BEGIN/COMMIT` (para `create index concurrently`).
- Rangos: 0001–0099 base de datos · 0100–0199 motor · 0200–0299 admin web · 0300–0399 KB.

## 2. Esquemas, extensiones y búsqueda en español

| Esquema | Para qué |
|---|---|
| `public` | Tablas de la app (todas con RLS). |
| `app` | Funciones de RLS y utilidades de texto (ejecutables por `authenticated`). |
| `kenex_meta` | Control interno: migraciones, particiones, lógica compartida del reparto. No expuesto. |
| `kenex_part` | Particiones mensuales. No expuesto por PostgREST; RLS se aplica en la tabla padre. |

Extensiones: `pg_trgm`, `unaccent` (en `extensions`), `pg_cron`, `pg_net`, `pgmq` (esquema `pgmq`). `vector` **no** está habilitada.

Búsqueda:
- Configuración FTS `public.es_unaccent` = `spanish` + `unaccent` ("garantía" = "garantia").
- `app.es_tsv(text)` → tsvector en español sin tildes. **Para usar el índice de mensajes, la consulta debe escribirse igual:** `app.es_tsv(m.body) @@ q`.
- `app.es_or_query(text)` → tsquery con OR entre palabras (para ranking tipo "cualquier palabra").
- `app.norm_text(text)` → minúsculas, sin tildes, espacios colapsados (índices trigram de nombres y títulos).
- `app.unaccent_i(text)` (wrapper immutable), `app.digits(text)`, `app.phone_e164(text, cc default '58')`, `app.like_escape(text)`.

## 3. Tablas

Convenciones: PK `uuid` (salvo `countries.code`, `brands.code`), `country` obligatorio en tablas operativas, valores cerrados con `check`, `created_at`/`updated_at` (trigger `kenex_meta.set_updated_at`).

### Configuración
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `countries` | Países y sus interruptores | `code`, `timezone`, `currency`, `locale`, `ai_enabled`, `marketing_enabled`, `active` |
| `brands` | Marcas | `code` (`cubitt`, `casio`), `name` |
| `country_brands` | Marca por país | `store_url`, `store_domain`, `whatsapp_public`, `active` |
| `settings` | Interruptores globales | `key`, `value jsonb` (`ai_global_enabled`) |

### Usuarios y reparto
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `profiles` | Perfil 1:1 con `auth.users` (se crea solo con trigger en `auth.users`) | `is_platform_admin`, `active` |
| `memberships` | Rol por país (`country` null = todos) | `role` admin/supervisor/agent/campaigns, `max_concurrent`, `active` |
| `user_presence` | Latido de presencia | `status` online/away/offline, `last_seen_at` |
| `queues` | Cola = país + filtros | `brand`, `channel_kind`, `vertical` (null = cualquiera), `sla_first_reply_min`; único `(country, name)` |
| `queue_members` | Asesor en cola | `last_assigned_at` (round robin por cola) |
| `shifts` | Turnos por día (0 = domingo, hora local del país; `end < start` = turno nocturno) | `weekday`, `start_time`, `end_time` |
| `absences` | Ausencias/pausas con vencimiento | `starts_at`, `ends_at` |
| `assignment_events` | Registro de cada asignación | `reason` ai_handoff/new/returning/reassign_idle/manual/shift_end/take, `result` assigned/queued/failed, `eligible_count`, `actor_id`, `detail` |

### Canales
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `channel_accounts` | Cuenta WhatsApp/Instagram/webchat | `kind`, `external_id` (phone_number_id / ig_user_id), `waba_id`, `token_secret_name` (nombre del secreto, nunca el token), `status` active/pending_setup/disabled/error |
| `inboxes` | Bandeja por cuenta | `ai_mode` off/shadow/auto, `debounce_ms`, `queue_id` (cola por defecto) |
| `chat_links` | Links públicos `/c/{slug}` | `slug` único, `welcome_text`, `utm`, `prechat` |
| `webchat_sessions` | Sesión del chat web (token propio) | `token_hash` único |

### Contactos y conversaciones
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `contacts` | Persona por país | `phone_e164`, `phone_digits` (generada, búsqueda), `email`, `odoo_partner_id`, `shopify_customer_id`, `merged_into` |
| `contact_identities` | Identidad por canal | único `(channel_account_id, external_id)`, `verified_level` |
| `conversations` | Hilo | `number` (legible, desde 1001), `status`, `handled_by`, `assignee_user_id`, `queue_id`, `vertical`, `stage_id`, `stage_actor`, `order_refs[]`, `labels[]`, `last_message_at`, `last_inbound_at`, `first_reply_at`, `last_message_preview` (≤ 140), `last_message_author_type`, `last_message_kind`, `last_message_direction`, `agent_due_at`, `campaign_id` |
| `messages` | **Particionada por mes**, PK `(id, created_at)` | `direction`, `author_type`, `kind`, `is_private`, `body`, `external_id`, `client_msg_id`, `delivery_status`, `ai_run_id`. Dedupe único `(conversation_id, client_msg_id, created_at)` y `(external_id, created_at)` |
| `media` | Adjuntos y audios (bucket `media`) | `message_id` (sin FK: messages es particionada), `purge_after`, `transcript`, `stt_*` |
| `conversation_followups` | «Posponer» con seguimiento automático (0530): una fila por envío programado | `step`/`total`, `hours` (el intervalo que eligió el asesor), `due_at` (= step × hours), `template_id`, `variables`, `status` (pending → sending → sent · cancelled · failed), `cancel_reason` (cliente_respondio, reactivada, cerrada, reprogramada). Se crea con `snooze_conversation(conv, plantilla, intervalo, variables)`; guardian `followups` envía; el trigger `trg_conversations_followups_unsnooze` cancela al salir de `snoozed`; `kenex_meta.followups_wake_sweep` la reabre tras el último |
| `followup_settings` | Opciones de «Posponer» por país (0530): `interval_hours[]` que elige el asesor (VE: 24, 48, 72) y `max_followups` (VE: 3). Se lee con `followup_options(país)` y se edita en Alertas y SLA (`admin_alert_settings_set`, clave `followup`) |
| `handoffs` | Traspasos IA → humano | `reason`, `summary`, `taken_by`, `taken_at` |

Triggers en `messages`:
- AFTER INSERT: actualiza `conversations.last_message_at` y la vista previa `last_message_*` (si no es nota privada ni `note`/`event`, y si no es más viejo que el último), `last_inbound_at` (si viene del contacto) y `first_reply_at` (primera respuesta pública de IA o usuario). Un `UPDATE` por mensaje.
- AFTER INSERT OR UPDATE: Realtime Broadcast a canales privados (ver §6).

Índices del inbox (pensados para 3.000–4.000 conversaciones/día, paginación keyset por `(last_message_at, id)`): `(country, status, last_message_at desc, id desc)`, `(assignee_user_id, status, last_message_at desc, id desc)`, cola sin asignar `(queue_id, last_message_at desc, id desc) where assignee_user_id is null and status <> 'resolved'`, `(contact_id, …)`, `(inbox_id, …)`, GIN en `order_refs`, `labels`, `products`, FTS de `summary`. Contactos: trigram en `phone_digits`, `app.norm_text(name)` y `lower(email)`.

### Etapas
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `pipelines` | Embudo por país y vertical | único `(country, vertical)` |
| `pipeline_stages` | Etapas | `key` estable (IA y reglas), `name` editable (admin y supervisor), `kind` open/won/lost/closed, `position`; único `(pipeline_id, key)` |
| `stage_events` | **Particionada por mes**. Cada cambio de etapa | `from_stage`, `to_stage`, `from_key`, `to_key`, `actor` ai/rule/user, `reason` |

### Base de conocimiento
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `kb_documents` | Documento (`country`/`brand`/`vertical` null = aplica a todos) | `slug`, `status` draft/published/archived |
| `kb_sections` | Sección versionada | `body_md`, `tags`, `audience` cliente/interno, `status`, `version`, `search_tsv` (trigger: heading A, tags B, body C), `change_note` |
| `kb_section_versions` | Versión anterior de cada edición (trigger BEFORE UPDATE) | `version`, `heading`, `body_md`, `edited_by`, `change_note` |
| `kb_assets` | Videos/imágenes/PDF que el agente puede enviar (bucket `kb-assets`) | `kind`, `storage_path`, `send_caption` |

### Comercio
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `commerce_connections` | Conexión Shopify/Odoo | `secret_prefix` (nombre de variables), `read_only` (check: siempre true), `config` |
| `catalog_products` | Espejo de productos | `product_gid` único, `family_code`, `search_tsv` (trigger: título y códigos de modelo con y sin guiones, p. ej. `GA-2100` → `ga2100`) |
| `catalog_variants` | Variantes | `variant_gid` único, `sku`, `price_usd`, `available` |
| `fx_rates` | Tasas | único `(country, source, valid_on)` |
| `order_lookups` | Auditoría de consultas de pedidos | `query`, `identity_level`, `found` |

### Agente
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `ai_profiles` | Prompt y modelo por país/marca/versión (los crea el motor) | `model` default `claude-haiku-5-5`, `active` |
| `ai_runs` | **Particionada por mes**. Cada turno | tokens, `cost_usd`, `latency_ms`, `outcome` |
| `tool_calls` | **Particionada por mes**. Cada tool | `tool`, `args`, `ok`, `latency_ms` |
| `contact_memory` | Memoria durable del cliente | `facts jsonb`, `summary` |
| `learned_rules` | Dreams | `status` proposed/approved/rejected, `expires_at` |
| `incidents`, `audit_log` | Incidentes y auditoría | |

### Campañas (PLAN §6b)
| Tabla | Para qué | Columnas clave |
|---|---|---|
| `wa_templates` | Plantilla por cuenta e idioma, todo lo que Meta permite | `category` (pedida) y `category_current` (según Meta), `template_type` standard/media_carousel/product_carousel/lto/coupon/catalog/spm/mpm/flow/call_permission/authentication, `parameter_format` positional/named, `header_format` none/text/image/video/document/gif/location, `body_text` ≤ 1.024 (LTO ≤ 600), `footer_text` ≤ 60, `buttons` (validados: ≤ 10, ≤ 2 URL, ≤ 1 teléfono, ≤ 1 copiar código, texto ≤ 25, quick replies agrupados), `cards` (2–10), `lto`, `auth_options`, `var_bindings`, `components` (payload exacto a Meta), `status` (draft + estados de Meta), `quality_rating`, `rejected_reason`, `reason_info`, `recommendation_info` |
| `wa_template_events` | Historial de webhooks de estado/calidad/categoría | |
| `audiences` | Segmento por filtros (`definition` árbol AND/OR) | `mandatory_exclusions` (check: debe contener las 8 obligatorias), `frequency_cap_days`, `count_breakdown`, `estimated_cost_usd` |
| `campaigns` | Campaña | `status` draft/pending_approval/approved/scheduled/sending/paused/done/cancelled/failed; **aprobación**: `approved_by` ≠ `created_by` (check), estados desde `approved` exigen `approved_by` (check), trigger: el aprobador es supervisor/admin del país y es quien llama; plantilla, audiencia y canal congelados tras aprobar |
| `campaign_variants` | A/B por plantilla | `weight_pct` |
| `campaign_recipients` | Estado por destinatario | `status` queued/skipped/sending/accepted/held/sent/delivered/read/failed/replied/clicked/converted/opted_out/holdout, `skip_reason`, `send_path` cloud/mm, `wamid`, `error_code`, `error_es`, `cost_usd`, `click_token`, `conversation_id`, `attributed_order_ref`, `attributed_amount_usd`; único `(campaign_id, contact_id)` |
| `campaign_clicks` | Clics por enlace propio | |
| `consents` | Registro de consentimientos (el último por contacto/marca/propósito manda) | `status` opted_in/opted_out, `source` |

Venezuela **no** está bloqueada para marketing (`countries.marketing_enabled = true`).

## 4. RPC

Todas en `public`, ejecutables por `authenticated` y `service_role` (nunca `anon`).

| Firma | Qué hace | Ejemplo |
|---|---|---|
| `assign_conversation(p_conversation_id uuid, p_reason text default null) → uuid` | Round robin PLAN §5b.3. Devuelve el usuario asignado o `null` (queda en cola). Security definer; solo service role o supervisor/admin del país. | `select assign_conversation('…');` · `supabase.rpc('assign_conversation', {p_conversation_id})` |
| `next_eligible(p_queue_id uuid, p_n int default 3) → table(pos, user_id, full_name, open_count, max_concurrent, last_assigned_at)` | "Le toca": misma lógica, solo lectura. | `select * from next_eligible('…', 3);` |
| `take_conversation(p_conversation_id uuid) → uuid` | El asesor toma una sin asignar de su cola (supervisor: cualquiera de su país). | |
| `reassign_conversation(p_conversation_id uuid, p_user_id uuid) → uuid` | Supervisor asigna a alguien concreto (`null` = vuelve a la cola). | |
| `move_stage(p_conversation_id uuid, p_stage_key text, p_actor text default 'user', p_reason text default null, p_vertical text default null) → uuid` | Mueve por `key`; registra `stage_events`; actualiza `stage_id`, `stage_entered_at`, `stage_actor` y (si se pasa) `vertical`. Con JWT de usuario el actor es siempre `user`. Si la etapa actual la puso un usuario, un movimiento de la IA en la misma vertical se ignora. | `select move_stage(id, 'proposal_sent', 'ai', 'fichas enviadas', 'ventas');` |
| `kb_search(p_country text, p_brand text, p_query text, p_vertical text default null, p_limit int default 6) → table(id, document_id, document_slug, document_title, vertical, heading, body_md, tags, audience, rank)` | Secciones `published` de documentos `published`; documentos con `country`/`brand`/`vertical` null aplican a todos. Sin tildes; cualquier palabra cuenta, todas las palabras suben el ranking. Security invoker. | `select * from kb_search('VE','cubitt','¿cuánto dura la garantia?');` |
| `search(p_q text, p_filters jsonb default '{}', p_limit int default 10) → jsonb` | ⌘K global agrupado `{query, contacts, conversations, messages, products}`. Security invoker (respeta RLS). Teléfonos con o sin `+58`, `0` o separadores; `#1234` = número de conversación; códigos de pedido (`SCU…`, `SCA…`, `S0…`) contra `order_refs`; texto sin tildes. Mensajes: últimos 180 días salvo `date_from`. Snippets marcados con `[[ ]]` (escapar HTML antes de convertir a `<mark>`). Filtros: `country`, `brand`, `status`, `vertical`, `channel_kind`, `date_from`, `date_to`, `types` (array). | `supabase.rpc('search', {p_q: '0424-612.39.69', p_filters: {types: ['contacts','conversations']}})` |

Algoritmo de `assign_conversation`:
1. Cola: `conversations.queue_id` si existe; si no, la cola activa más específica que coincida en país, marca, vertical y canal; si no, `inboxes.queue_id`.
2. `pg_advisory_xact_lock` por cola; candidatos de `kenex_meta.eligible_members` (membresía activa no `campaigns` en el país, en la cola, presencia `online` con latido < 3 min, dentro de un turno en la zona horaria del país, sin ausencia vigente, con la marca y el embudo de la cola dentro de su alcance —`kenex_meta.member_covers_queue`, 0527— Una conversación sin embudo adopta el de la cola que la recibe —`kenex_meta.adopt_queue_vertical`, 0529—, carga `open`+`pending` < `max_concurrent`). **Sin turnos cargados = no elegible.**
3. Primero el asesor previo del contacto (últimos 60 días) si es elegible (evento `returning`); si no, el de `last_assigned_at` más antiguo, desempate por menor carga.
4. Por candidato: `for update skip locked` sobre su `queue_members` y `pg_try_advisory_xact_lock` por usuario (evita pasarse del tope si recibe de dos colas a la vez); se recuenta la carga.
5. Asignado: `assignee_user_id`, `queue_id`, `handled_by = 'human'`, `assigned_at`; `last_assigned_at` de la cola; marca `handoffs` pendientes como tomados; evento `assigned`. Nadie elegible: queda sin asignar en la cola, `handled_by = 'human'`, evento `queued`. Error: se revierte todo (no consume turno) y se registra `failed` con el error en `detail`.
6. Razón por defecto: hay asignado → `reassign_idle` (y se excluye al actual); `handled_by = 'ai'` → `ai_handoff`; si no, `new`.

## 5. RLS: quién ve qué

RLS activo en las 49 tablas de `public` (una migración falla si alguna queda sin RLS). `service_role` la salta. `anon` no tiene permisos sobre ninguna tabla: el chat público habla solo con la Edge Function `webchat`.

Funciones (`app.*`, security definer, `stable`, `search_path = ''`): `is_platform_admin()`, `has_country(country)`, `role_in(country)` (admin > supervisor > agent > campaigns), `has_role(country, roles[])`, `my_countries(roles[])`, `my_queue_ids()`, `can_see_conversation(id)`, `can_see_contact(id)`, `can_manage_user(user_id)`, `has_any_membership()`. Las políticas las llaman como `(select app.fn())` para que se evalúen una vez por consulta.

| Rol | Ve | Escribe |
|---|---|---|
| Admin de plataforma (`profiles.is_platform_admin` o membresía `admin` con país null) | Todo | Todo |
| Admin de país | Todo su país | Configuración de su país (colas, inboxes, canales, conexiones, perfiles IA, fx), membresías no-admin de su país |
| Supervisor | Todo su país: conversaciones, mensajes, contactos, métricas, perfiles y turnos de su gente | Reasignar, turnos/ausencias, miembros de colas, nombres de etapas, KB de su país, aprobar dreams, campañas |
| Asesor | Conversaciones asignadas a él + sin asignar en sus colas; mensajes, adjuntos, eventos, contactos y memoria de esas conversaciones; configuración de su país (colas, inboxes, etapas, KB, catálogo); su propio perfil, turno y presencia | Mensajes salientes y notas (`author_type = 'user'`, `author_id = auth.uid()`) en lo que ve; actualizar esas conversaciones; su presencia |
| Campañas | Plantillas, audiencias, campañas, destinatarios, canales y consentimientos de su país. **No** conversaciones ni contactos | Plantillas, audiencias, campañas (la aprobación exige supervisor distinto del creador) |

- `profiles`: cada usuario solo puede cambiar `full_name` y `avatar_url` (permiso por columna); `is_platform_admin`/`active` se cambian con service role.
- Datos de conversación (`messages`, `media`, `handoffs`, `stage_events`, `ai_runs`, `tool_calls`, `order_lookups`, `assignment_events`) heredan la regla de la conversación.
- Storage: lectura de los buckets privados para usuarios autenticados con al menos una membresía activa; escritura solo service role, salvo `kb-assets` (admin/supervisor del país por ruta `<COUNTRY>/…`).
- Realtime Broadcast: RLS en `realtime.messages` decide quién se suscribe a cada topic (ver §6).

## 6. Particiones, Realtime, Storage y cron

- `messages`, `ai_runs`, `tool_calls`, `stage_events`: `partition by range (created_at)` mensual, particiones `kenex_part.<tabla>_yYYYYmMM` + `<tabla>_default` de seguridad. `kenex_meta.ensure_partitions(months_ahead int default 3, months_back int default 0)` crea el mes actual + N siguientes (para importar historial, usar `months_back`). Hoy existen dic-2026 a mar-2027.
- `kenex_meta.partition_health`: filas que cayeron en DEFAULT (debe ser 0; si no, crear la partición correcta exige mover esas filas antes).
- pg_cron: `kenex-ensure-partitions` diario a las 03:15 UTC.
- Realtime `postgres_changes`: publicación `supabase_realtime` con `conversations`, `handoffs`, `assignment_events` (y `messages` con `publish_via_partition_root = true`, pero **Realtime no entrega la tabla particionada**).
- Realtime **Broadcast** de mensajes (0017/0020), canales privados autorizados por RLS en `realtime.messages`, eventos `message.insert` / `message.update`:
  - `conversation:<id>` (fila completa) → quien puede ver la conversación;
  - `inbox:<COUNTRY>` (mínimo) → admin/supervisor del país;
  - `user:<user_id>` (mínimo, conversación asignada) → ese usuario;
  - `queue:<queue_id>` (mínimo, conversación sin asignar) → miembros de la cola y supervisores.
  Suscripción: `supabase.channel(topic, { config: { private: true } }).on('broadcast', { event: 'message.insert' }, …)`. Contrato completo en `docs/CAMBIOS-CONTRATO.md`.
- Storage: buckets privados `media`, `kb-assets`, `kb-sources`. En `kb-assets` escriben admin/supervisor del país según el primer segmento de la ruta (`VE/<slug>/<archivo>`); `all/...` solo admin de plataforma (0018).

## 7. Seed de Venezuela y usuarios de desarrollo

`0050_seed_ve.sql` (idempotente; nunca pisa ediciones del admin):
- `countries` VE (activo), PA y CO (inactivos); `brands` cubitt, casio; `country_brands` VE; `settings.ai_global_enabled = true`.
- Colas: "VE · Cubitt · Ventas", "VE · Casio · Ventas", "VE · Pedidos y postventa", "VE · Garantías", "VE · Información general" (SLA sin definir: a acordar con Kenex).
- Canales e inboxes: webchat Cubitt VE y Casio VE (`active`, ai `auto`, debounce 2.000 ms); WhatsApp Cubitt VE (+58 424-6123969) y Casio VE (+58 424-6360154) y Instagram de ambas en `pending_setup` (ai `auto`, debounce 8.000 ms). Cola por defecto de cada inbox: ventas de su marca.
- `chat_links` `cubitt-ve` y `casio-ve`.
- `commerce_connections`: Shopify Cubitt VE, Shopify Casio VE, Odoo VE (`rower.odoo.com`), todas `read_only`. El nombre de la base de Odoo **no** está en el repo: `config.db_env = 'ODOO_DB'` y `scripts/dev_bootstrap.py` lo escribe en `config.db` desde `.env.local`.
- Embudos VE: ventas `new → advising → proposal_sent → link_sent → won | lost`; pedidos `inquiry → verifying_identity → answered → escalated → resolved`; garantías `request → collecting_data → in_review → approved_awaiting_device → device_received → replacement_sent → closed_approved | closed_rejected`; info `inquiry → answered`.
- `ai_profiles` vacío (lo llena el motor).

Usuarios de desarrollo (`scripts/dev_bootstrap.py`, credenciales solo en `.env.local`): `admin@kenex.test` (admin de plataforma, membresía admin país null) y `asesor.ve@kenex.test` (agent VE, colas de ventas Cubitt y Casio). `.env.local` recibe `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `KENEX_ADMIN_EMAIL/PASSWORD`, `KENEX_AGENT_EMAIL/PASSWORD`. Para que el asesor reciba asignaciones hay que cargarle turnos (`shifts`) y ponerlo `online`.

## 8. Verificación

Resultado real del 5-dic-2026 (`scripts/verify_db.sql`, todo dentro de una transacción revertida; la base quedó sin datos de prueba):

| Prueba | Resultado |
|---|---|
| Migraciones 0001–0020 y 0050 | aplicadas (`--status`) |
| Tablas de `public` sin RLS / sin políticas | ninguna (49 tablas) |
| Particiones | 4 tablas × (dic-2026…mar-2027 + default); cron diario activo |
| Realtime | 4 tablas, `publish_via_partition_root = true` |
| Insertar mensajes | `last_message_at`, `last_inbound_at`, `first_reply_at` actualizados |
| RLS asesor | ve 2 de 4 conversaciones (la suya y la sin asignar de su cola); no ve la de otro asesor ni la de otra cola, ni sus mensajes ni su contacto; ve 1 perfil (el suyo); 0 campañas; no puede hacerse admin; puede dejar nota en la suya; insertar en la ajena, llamar `assign_conversation` o `move_stage` ajeno → 42501 |
| `assign_conversation` | asigna al único elegible (evento `assigned`, eligible 1); cola sin miembros → `queued`; mismo contacto → `returning`; asesor ausente → `queued`; asesor en su tope → `queued` |
| `next_eligible` | devuelve al asesor en posición 1 con su carga y tope |
| `move_stage` | IA `advising` → usuario `proposal_sent` → IA intenta `link_sent` y se ignora |
| `kb_search` | "cuanto dura la garantia" y "¿Cuánto dura la garantía?" encuentran la sección; marca Casio la excluye; editar sección → versión 2 y 1 versión archivada |
| `search` | `0424-600.00.01` y `+58 424 6000001` encuentran el contacto; "maria perez" encuentra "María Pérez"; `scu-12345` encuentra la conversación por `order_ref`; "garantia" encuentra el mensaje con "garantía"; `ga2100` y "analogico" encuentran "G-Shock GA-2100-1A1 Analógico"; `#número` encuentra la conversación; el asesor no encuentra al contacto de otro asesor |
| Realtime Broadcast (supabase-js con JWT real) | asesor: recibe en `conversation:<suya>`, `user:<él>` y `queue:<su cola>` (sin asignar); `conversation:<ajena>`, `inbox:VE`, `user:<otro>` y `queue:<otra cola>` → CHANNEL_ERROR Unauthorized y 0 eventos. Admin: `inbox:VE`, conversación ajena y cola ajena suscritos y recibiendo |
| Storage `kb-assets` | asesor no sube; supervisor VE sube/lista/borra en `VE/…` y no en `all/…`; admin de plataforma sube y borra en `all/…`; nadie sube a `media` |
| Vista previa | texto largo → 140 caracteres con `…`; nota privada no cambia la vista previa; imagen → `null` con `kind = image`; mensaje fuera de orden no la pisa |
| Campañas | botones mal agrupados, autoaprobación del creador, aprobación por un asesor, programar sin aprobar y audiencia sin exclusiones obligatorias → rechazados |

ESTADO: APLICADO 2026-12-05 18:40 -04 (America/Caracas)
