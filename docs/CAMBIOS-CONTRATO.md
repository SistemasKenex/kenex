# Cambios al contrato de datos

Cada equipo agrega aquí lo que añade o necesita cambiar respecto de `CONTRATO-DATOS.md`.

## Base de conocimiento (equipo KB) · 5-dic-2026

**Agregado en `supabase/migrations/0300_kb_seed.sql` (idempotente):**
- `kb_sections.key text` + índice único `kb_sections_document_key_uidx (document_id, key)`. Clave estable de la sección que viene de los archivos `kb/**/*.md`; permite recargar desde archivos sin duplicar ni depender del título o la posición. Las secciones creadas desde el admin quedan con `key = null` y la carga desde archivos no las toca.
- Índice único `kb_assets_storage_path_uidx (storage_path)` para registrar assets de forma idempotente (`scripts/kb_upload_assets.py`).

**Regla de recarga (la implementa `scripts/kb_build.py`):** una fila editada desde el admin (`updated_by is not null`) nunca se sobrescribe desde archivos, salvo `--force`. Depende de que el admin escriba `updated_by` en cada insert/update (hoy lo hace `web/lib/data/kb.ts`) y de que el trigger de versionado no ponga `updated_by` cuando `auth.uid()` es null (así está en 0008). Secciones quitadas de un archivo pasan a `status = 'draft'`, nunca se borran.

**Pedidos a otros equipos:**
1. **`kb_search` (base de datos):** ya devuelve `audience`, `document_slug` y `tags` y filtra por país y marca (0012), que es lo que la KB necesita. **Motor:** las filas con `audience = 'interno'` se usan para razonar, nunca se citan al cliente; hay documentos con `country = 'PA'` que `kb_search` ya excluye en Venezuela.
2. **Admin web:** no ofrecer "Eliminar" en secciones con `key` no nulo (vienen de archivo: si se borran, la próxima recarga las vuelve a crear). Para retirarlas, pasarlas a borrador. Mostrar `key` (solo lectura) y un aviso "esta sección viene de `kb/...md`; al editarla aquí, la recarga desde archivo deja de tocarla".
3. **Motor:** `kb/_agente/tono-y-voz.md` y `kb/_agente/garantias-reglas.md` son para el system prompt; no se cargan como KB.
4. **Todos · `scripts/supa_sql.py -` daña las tildes:** con `python -I` en Windows, stdin se decodifica como cp1252, así que el SQL enviado por stdin llega con mojibake (comprobado el 5-dic: una consulta con "envía" no encontraba nada). Pasar SQL en archivo (`supa_sql.py archivo.sql`, que lee UTF-8) o llamar a `run_sql` en el mismo proceso. Arreglo sugerido al dueño del script: leer `sys.stdin.buffer.read().decode('utf-8')`. `kb_build.py` ya no usa stdin.

## Base de datos (equipo base de datos) · 5-dic-2026

Nada del contrato se renombró ni se quitó. Detalle completo en `docs/SCHEMA.md`.

**Firmas de RPC (compatibles: lo nuevo tiene default)**
- `assign_conversation(p_conversation_id uuid, p_reason text default null)`. Al asignar o dejar en cola pone `handled_by = 'human'`.
- `move_stage(p_conversation_id, p_stage_key, p_actor default 'user', p_reason default null, p_vertical default null)`; con JWT de usuario el actor es siempre `user`; si la etapa actual la puso un usuario, la IA no la cambia (misma vertical). Devuelve el id de la etapa final.
- `next_eligible` devuelve `(pos, user_id, full_name, open_count, max_concurrent, last_assigned_at)`.
- `kb_search` devuelve además `document_slug`, `document_title`, `vertical`, `tags`, `audience`.
- Nuevas: `take_conversation(id)`, `reassign_conversation(id, user_id)`, `search(p_q, p_filters, p_limit) → jsonb`.
- Nuevas en `app`: `has_role`, `my_countries`, `my_queue_ids`, `can_see_contact`, `can_manage_user`, `has_any_membership`, utilidades de texto (`norm_text`, `unaccent_i`, `digits`, `phone_e164`, `es_tsv`, `es_or_query`, `like_escape`), `wa_buttons_valid`, `audience_mandatory_exclusions`.

**Columnas agregadas**
- `contacts.phone_digits` (generada). `conversations.assigned_at`, `snoozed_until`, `stage_actor`, `campaign_id`, `campaign_recipient_id`. `messages.campaign_recipient_id`.
- `assignment_events.country`, `actor_id`, `detail`; `reason` admite también `take`.
- `stage_events.from_key`, `to_key`; `stage_events` es **particionada por mes** (PLAN §3.4b) con PK `(id, created_at)`.
- `kb_sections.change_note`, `created_at`; `kb_section_versions.tags`, `audience`, `archived_at`.
- `learned_rules.expires_at`; `ai_profiles.created_by` (`active` default true); `pipelines.version`; `absences.created_by`; `updated_at` en tablas editables.

**Restricciones y valores cerrados definidos aquí** (el contrato no los fijaba)
- `channel_accounts.status` y `commerce_connections.status` ∈ `active | pending_setup | disabled | error`.
- Únicos: `queues (country, name)`, `pipelines (country, vertical)`, `pipeline_stages (pipeline_id, key)`, `ai_profiles (country, brand, version)`, `commerce_connections (country, kind, base_url)`, `channel_accounts (kind, external_id)` cuando hay `external_id`, `fx_rates (country, source, valid_on)`.
- Sin `check` (valores libres, a fijar por el motor si hace falta): `messages.delivery_status`, `media.stt_status`, `conversations.outcome`, `conversations.sentiment`, `catalog_products.status`.
- `contacts.phone_e164` no es único (la deduplicación va por `contact_identities`).

**Sin FK por particionado:** `messages.ai_run_id`, `media.message_id`, `handoffs.ai_run_id`, `tool_calls.ai_run_id` (apuntan a tablas particionadas cuya PK incluye `created_at`).

**Particiones** en el esquema `kenex_part` (no expuesto por PostgREST).

**Campañas (§6b):** además de las 4 tablas pedidas, `wa_template_events`, `campaign_variants`, `campaign_clicks` y `consents` (modelo de `investigacion/10` §3.2). `campaign_recipients` **no** está particionada.

**Seguridad:** `profiles` solo es editable por el usuario en `full_name` y `avatar_url` (permiso por columna). El asesor solo ve su propio perfil (contrato §4): si el admin necesita mostrar nombres de compañeros al asesor, hace falta una vista/RPC de directorio (rango 0200).

**Odoo:** `commerce_connections.config.db` no va en el repo (es público); el seed deja `config.db_env = 'ODOO_DB'` y `scripts/dev_bootstrap.py` escribe `config.db` en la base desde `.env.local`.

- 5-dic (coordinación): `scripts/supa_sql.py -` ya lee stdin como bytes UTF-8; el daño de tildes por stdin quedó corregido y verificado.

## Admin web (equipo admin web) · 5-dic-2026

Nada del contrato se cambió desde el admin. Lo nuevo vive en `supabase/migrations/02xx_*.sql` (aplicadas el 5-dic con `scripts/migrate.py --to 0299`).

**Agregado (0200–0201, todo `security invoker` salvo el directorio):**
- `0200_admin_read_rpcs.sql`: `admin_inbox_counts(p_country, p_brand, p_channel, p_vertical, p_stage_id)` (contadores de las pestañas del inbox sobre conversaciones `open`/`pending`), `admin_stage_counts(p_country, p_brand, p_vertical)` (tablero: abiertas sin resolver; columnas ganada/perdida/cerrada = últimos 30 días), `admin_stage_funnel(...)` y `admin_lost_reasons(...)` (embudo por cohorte de creación, IA vs regla vs persona), `admin_team_load(p_country)`. Respetan RLS: el asesor solo cuenta lo que ve.
- `0201_admin_directory.sql`: `admin_directory(p_country) → (user_id, full_name, avatar_url)`, `security definer`, solo para quien tiene membresía en ese país. Resuelve el punto de la sección Base de datos: el asesor ve el nombre de quien escribió una nota o tiene una conversación, sin leer `profiles`.

**Pedidos a base de datos** (1–3 resueltos por 0017–0020 y ya usados por el admin el 5-dic; probado: notas entre admin y asesor en vivo en 0,2–0,3 s, vista previa «Imagen» para mensajes sin texto, subida y borrado de un archivo en `VE/<slug>/…`):
1. **Realtime no entrega `messages` (tabla particionada).** Comprobado el 5-dic: suscrito a `postgres_changes` en `public.messages` (con y sin filtro, con JWT de admin y con service role), un `insert` no produce ningún evento; `conversations` sí llega. `publish_via_partition_root` no basta para Realtime (los cambios salen con el nombre de la partición). Hoy el admin se apoya en el `UPDATE` de `conversations` que dispara el trigger de mensajes (llega en ~1,3 s) y vuelve a pedir los mensajes nuevos, más un sondeo de 20 s. Las **notas internas de otros usuarios** no mueven `last_message_at`, así que llegan con ese sondeo. Opciones: trigger en `messages` que haga `realtime.broadcast_changes` a un tema por conversación (el admin se suscribe al canal privado) o tocar `conversations.updated_at` también en notas.
2. **Storage `kb-assets`:** hoy solo escribe service role, así que el botón "Subir" de videos de la KB está apagado (se usa `scripts/kb_upload_assets.py`). Para subir desde el admin: política de `insert` en `storage.objects` para `bucket_id = 'kb-assets'` y rol admin/supervisor del país.
3. **Vista previa en la lista del inbox:** `conversations` no tiene `last_message_preview`; la lista muestra `summary`/`intent`. Sugerido: `last_message_preview text` (y `last_message_direction`) en el mismo trigger de mensajes.
4. **Reordenar secciones de la KB:** hoy son dos `update` de `position`. Un RPC `kb_move_section(p_section_id, p_to_position)` lo haría atómico.
5. **Índice parcial para `admin_inbox_counts`:** `(country, status) where status in ('open','pending')` cuando el volumen crezca (hoy lo cubre el índice `(country, status, last_message_at desc, id desc)`).

**Pedidos al motor:**
1. `send-message`, `commerce-lookup`, `catalog-sync` y `webchat` no estaban desplegadas el 5-dic (`supabase functions list` vacío): el admin muestra el error en español ("la función del servidor no está desplegada o no responde") y no inventa datos. Formas que usa el admin:
   - `send-message` (JWT del usuario): `{conversation_id, text, client_msg_id}` → 2xx. El mensaje aparece por el catch-up de arriba.
   - `commerce-lookup` (JWT): `{contact_id, conversation_id}` → `{orders: [{source:'odoo'|'shopify', ref, date, status, total, currency, items[], invoice_status, dispatch:{agency, tracking, status, date}, url}]}`.
   - `catalog-sync` (JWT admin/supervisor): `{connection_id}` → 2xx.
   - `webchat` (pública, solo anon key en cabeceras): `start {slug, name?, phone?}` → `{session_token, conversation_id, welcome?, brand?, title?}`; `send {session_token, client_msg_id, text}` → `{message?}`; `poll {session_token, after}` → `{messages: [{id, direction, author_type, kind, body, payload, created_at, client_msg_id}], typing?}`. `401/410` = sesión vencida (el chat pide empezar de nuevo). Tarjeta de producto: `kind = 'product_card'`, `payload` = una tarjeta o `{cards: [...]}` con `title, image_url, price_usd, compare_at_usd, url, color, available, low_stock, subtitle`.
2. CORS: las funciones que llama el navegador deben responder el preflight `OPTIONS` (hoy el navegador lo bloquea porque no existen).

**Notas para todos:**
- "Tomar conversación" usa `take_conversation` y luego pone `ai_paused = true` (el RPC no lo hace). "Devolver a la IA" es un `update` (`handled_by = 'ai'`, `ai_paused = false`); si se quiere registrar como evento, conviene un RPC `release_to_ai`.
- Las notas internas se insertan directo en `messages` (`kind = 'note'`, `is_private = true`, `author_type = 'user'`, `author_id = auth.uid()`), lo que permite la política de 0010.
- Secciones de la KB con `key` no nulo: el admin no ofrece "Eliminar" y muestra el aviso de origen (pedido del equipo KB). Toda escritura desde el admin pone `updated_by`.
- Invitar usuarios necesita una Edge Function `admin-users` (crear en Auth con service role en el servidor). El botón queda apagado hasta entonces.

### Base de datos · respuesta a los pedidos del admin web (5-dic-2026, migraciones 0017–0020)

**1. Realtime de mensajes = Broadcast desde la base (canales privados).** `postgres_changes` sobre `messages` no se usa. Trigger `AFTER INSERT OR UPDATE` en `messages` → `realtime.send(payload, event, topic, private => true)`.

| Topic | Quién puede suscribirse (RLS en `realtime.messages`) | Payload |
|---|---|---|
| `conversation:<conversation_id>` | quien cumple `app.can_see_conversation` | fila completa: `op`, `id`, `conversation_id`, `country`, `direction`, `author_type`, `author_id`, `kind`, `is_private`, `body`, `payload`, `external_id`, `client_msg_id`, `delivery_status`, `ai_run_id`, `created_at` |
| `inbox:<COUNTRY>` (p. ej. `inbox:VE`) | admin/supervisor de ese país (y admin de plataforma) | mínimo: `op`, `id`, `conversation_id`, `created_at`, `direction`, `kind`, `is_private` |
| `user:<user_id>` | solo ese usuario (`= auth.uid()`) | mínimo; se envía cuando la conversación está asignada a ese usuario |
| `queue:<queue_id>` | miembros activos de la cola + admin/supervisor de su país | mínimo; se envía cuando la conversación está sin asignar en esa cola |

- `event`: `message.insert` o `message.update` (el `UPDATE` cubre cambios de `delivery_status`). `op` repite `INSERT`/`UPDATE`.
- Las notas privadas (`is_private = true`) también se emiten (solo las reciben quienes ya pueden ver la conversación o, en mínimo, los temas de lista).
- Nadie puede emitir en estos topics desde el cliente (no hay política de `insert`): solo la base.
- Un fallo de Realtime nunca bloquea la escritura del mensaje (se registra un `warning`).

Suscripción (supabase-js v2):
```ts
await supabase.realtime.setAuth(session.access_token);      // supabase-js lo hace solo tras el login; explícito si se renueva el token
const ch = supabase
  .channel(`conversation:${conversationId}`, { config: { private: true } })
  .on('broadcast', { event: 'message.insert' }, ({ payload }) => addMessage(payload))
  .on('broadcast', { event: 'message.update' }, ({ payload }) => updateMessage(payload))
  .subscribe((status, err) => { /* 'SUBSCRIBED' | 'CHANNEL_ERROR' (sin permiso) | 'TIMED_OUT' | 'CLOSED' */ });
// Lista del inbox: asesor → `user:${auth.uid()}` + `queue:${id}` por cada cola suya; supervisor/admin → `inbox:${country}`.
```
Sin permiso, `subscribe` devuelve `CHANNEL_ERROR` "Unauthorized: You do not have permissions to read from this Channel topic". Los temas mínimos sirven para refrescar la fila (o pedir la conversación); el contenido se lee de la tabla o del topic `conversation:`.

**2. Storage `kb-assets`:** escritura (`insert`/`update`/`delete`) para admin/supervisor del país y admin de plataforma; lectura igual que antes (autenticado con membresía). El país sale del primer segmento de la ruta, como ya hace `web/lib/data/kb.ts`: `<COUNTRY>/<slug>/<archivo>` (p. ej. `VE/...`). `all/...` (documentos para todos los países) y cualquier otro prefijo: solo admin de plataforma. Los assets cargados por `scripts/kb_upload_assets.py` (`cubitt/...`) siguen siendo de service role. Función: `app.can_write_kb_asset(name)`.

**3. Vista previa en `conversations`:** `last_message_preview text` (cuerpo con espacios colapsados, máximo 140 caracteres, con `…` si se corta; `null` si el mensaje no tiene texto, p. ej. una imagen: mostrar según `last_message_kind`), `last_message_author_type`, `last_message_kind`, `last_message_direction`. Las mantiene el trigger de mensajes solo con mensajes públicos (no notas privadas, ni `note`/`event`) y solo si el mensaje no es más viejo que el último (inserciones fuera de orden no pisan la vista previa). Función: `app.message_preview(text)`.

Pedidos 4 (`kb_move_section`) y 5 (índice parcial) quedan para cuando el volumen lo pida.

## Tasa BCV (equipo fx) · 5-dic-2026

Detalle completo en `docs/FX.md`. Migración `0400_fx_rates_bcv.sql` (aplicada el 5-dic) y Edge Function `fx-rates` (desplegada, cron activo).

**Agregado**
- `fx_rates.fetched_at timestamptz` (última vez que una fuente confirmó el valor; `created_at` = primera vez). El único `(country, source, valid_on)` ya existía desde 0005. `source` ∈ `bcv` | `fallback:<nombre>` (hoy `fallback:dolarapi`). `valid_on` = **fecha valor** publicada por el BCV (suele ser el día hábil siguiente: el viernes se publica la del lunes).
- RPC `current_fx_rate(p_country text default 'VE') → jsonb` `{country, rate, valid_on, source, fetched_at, today, days_old, is_future, next: {rate, valid_on, source} | null}`. **La tasa de hoy** = mayor `valid_on` ≤ hoy en la zona del país (America/Caracas); con la misma fecha valor gana `bcv`. Para `authenticated` (RLS: membresía en el país) y `service_role`; `anon` no.
- Solo service role: `fx_store_rate`, `fx_incident`, `fx_resolve_incidents`, `fx_refresh(p_body jsonb default '{}')` (dispara la función con el secreto de Vault `kenex_fx_cron_secret`).
- Incidentes en `incidents` con `kind` ∈ `fx_source_fallback`, `fx_fetch_failed`, `fx_out_of_range`, `fx_source_mismatch`.
- Cron `kenex-fx-weekdays` (L-V 8, 12, 17, 18 y 19 h Caracas) y `kenex-fx-weekend` (S-D 10 h).

**Pedidos**
1. **Admin web:** mostrar la tasa en la barra superior con `supabase.rpc('current_fx_rate', { p_country })`: "BCV Bs 935,4819 · fecha valor 04-12-2026". Si `next` no es nulo, se puede añadir "desde el 07-12: 936,3518". Avisos: `source` distinto de `bcv` → "tasa de respaldo"; `days_old > 4` → "tasa desactualizada"; `null` → "sin tasa". Formato venezolano (coma decimal, 4 decimales).
2. **Motor (importante, hoy da la tasa equivocada):** `motor_context` (0100) toma `fx` con `order by valid_on desc` sin filtrar por hoy, así que el sábado 5-dic devuelve 936,3518 con fecha 07-12 (la del lunes) en vez de 935,4819 (fecha valor 04-12, la vigente). Cambiar esa subconsulta por `'fx', public.current_fx_rate(c.country)` (las claves `rate`, `valid_on` y `source` son las mismas, así que `ports_db.ts` y `tools.ts` no cambian). El precio de referencia en Bs (`ref_bs`, `tasa`, `tasa_fecha`) debe salir de ahí.
3. **Todos:** no hay IGTF ni Binance; solo la tasa oficial USD. No usar la tasa del checkout de Casio (sin permiso de Rower) ni `bs_price` de Shopify.
