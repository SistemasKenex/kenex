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

### Admin web · tanda carrito + ficha editable + notas de voz e imágenes (5-dic-2026, migraciones 0202–0204)

**Ficha del contacto editable (0202 `contact_edit`, 0203 `conversation_meta_lenient`, 0204 `update_contact_fix`, aplicadas con `migrate.py`):**
- Columna nueva `contacts.doc_number text` (cédula/RIF normalizada, `^[VEJPG]?[0-9]{5,10}$`, sin puntos ni guiones) con índice. El últimos-4 se deriva (`right(doc_number, 4)`); no hay columna aparte.
- **Privilegio por columna:** `authenticated` ya no tiene `SELECT`/`UPDATE` de tabla sobre `contacts`; tiene `SELECT` de todas las columnas **menos** `doc_number`. Consecuencia para todos: con JWT de usuario **nunca** `select('*')` sobre `contacts` (da 42501); listar columnas explícitas (el admin usa `CONTACT_COLS` en `lib/data/conversations.ts`). El service role no cambia. El `UPDATE` directo quedó revocado: toda edición pasa por el RPC.
- `contact_private(p_contact_id) → {can_edit, doc_number}` (`security definer`): devuelve la cédula completa solo a quien puede editar (admin/supervisor del país o el asesor asignado a una conversación abierta del contacto); a los demás, `doc_number = null` (el admin muestra `•••• 5678`).
- `update_contact(p_contact_id, p_patch jsonb)` (`security definer`; versión vigente en 0204). Claves opcionales (JSON `null` borra): `name, phone, email, doc_number, customer_type ('lead'|'cliente'), city, state, notes, tags (text[]), verified (bool), verify_conversation_id (uuid, junto con verified=true), memory_summary (text), memory_facts (text[]), allow_duplicate_phone (bool)`. Normaliza (teléfono a E.164 con el código del país del contacto; VE `0414…` → `+58414…`), valida, **no permite cambiar el país** y escribe `audit_log` con antes/después (la cédula enmascarada). Devuelve `{ok:true, contact, changed[]}` o, si el teléfono ya es de otro contacto, `{ok:false, conflict:{id, name, phone_e164}}` sin guardar nada (salvo `allow_duplicate_phone = true`). Errores: 42501 sin permiso, 22023 dato inválido. Ciudad, estado, notas, etiquetas y verificación viven en `contacts.attrs` (`city`, `state`, `notes`, `tags`, `verified:{by, by_name, at}`). Memoria del cliente (hechos y resumen) también se edita aquí (`contact_memory`).
- **Para el motor:** marcar «Datos verificados por el asesor» guarda quién y cuándo en `contacts.attrs.verified` y, como el admin manda `verify_conversation_id`, sube `identity_level` a **2** solo en **esa** conversación (abierta y del mismo contacto), y solo cuando el asesor marca la casilla explícitamente. Editar datos sin marcarla no cambia el nivel; desmarcarla borra `attrs.verified` pero no baja el nivel ya alcanzado.
- `request_contact_merge(p_contact_id, p_other_id, p_note)`: el asesor no fusiona; crea un `incidents` con `kind = 'contact_merge_request'` (uno abierto por par) y deja rastro en `audit_log`. La fusión real la hace un supervisor (pendiente: pantalla/RPC de fusión).
- `update_conversation_meta(p_conversation_id, p_patch jsonb)` con `{products?: text[], labels?: text[]}`: escribe `conversations.products` y `conversations.labels`. Desde 0203 descarta en silencio los productos que no son títulos activos del catálogo espejo y los devuelve en `dropped` (así «Cashea» y similares ya no aparecen). Permisos: admin/supervisor del país o el asesor asignado con la conversación sin resolver.

**Carrito (usa el contrato del motor «Carrito conversacional»):**
- Chat público: «Agregar al carrito» en cada ficha (optimista, operaciones en cola para no perder cambios), contador en el encabezado, hoja «Tu carrito» (+/−, quitar, subtotal USD y Bs, `unavailable`, `payment_note`, «Ir a pagar» con `checkout_url`), y el mensaje con `payload.cart_checkout` se muestra como resumen del pedido (se oculta la burbuja de texto si solo trae el link). Si `cart_get` responde 400 («Acción no válida») el carrito se apaga y las fichas vuelven al botón «Comprar».
- Inbox: bloque «Carrito» en el panel derecho, en vivo por Broadcast `cart.update` en `conversation:<id>`; eventos de carrito discretos en el hilo (`kind = 'event'`, `payload.cart`) y tarjeta del checkout. Lee `conversation_cart_items` con RLS.

**Notas de voz e imágenes en el chat web (contrato `upload_url` → PUT → `send` con `storage_path`):**
- Chat público: micrófono cuando el campo está vacío (MediaRecorder, webm/opus o mp4 según `isTypeSupported`), indicador con tiempo y onda, cancelar/enviar, tope de 3 min, mensaje claro si se niega el micrófono. Adjuntar: «Tomar foto» (`capture="environment"`) o «Elegir de la galería»; se reduce a JPEG ≤ 1600 px en el navegador, tope 8 MB, vista previa con comentario, barra de progreso y «Reintentar» sin duplicar (mismo `client_msg_id`). Burbuja de audio con reproductor y «Ver transcripción» plegable; burbuja de imagen con vista ampliada.
- Mientras llega la transcripción, el sondeo pide con un `after` anterior a la nota de voz más antigua sin `transcript` (máx. 3 min), así el mismo mensaje vuelve con `payload.transcript`. **Supuesto para el motor:** `poll` filtra por `created_at > after` (como dice el contrato). Si usa otro cursor, avisar: el cliente solo vería la transcripción al recargar.
- Inbox: audio con reproductor + transcripción e imágenes con miniatura y vista ampliada, con URL firmada (1 h) del bucket `media`.
- **Siguiente paso (no hecho):** adjuntar imagen desde el inbox al responder. `send-message` no acepta medios; haría falta `{conversation_id, client_msg_id, kind:'image', storage_path, text?}` y una política de `insert` en `storage.objects` (bucket `media`) para el asesor de la conversación, o un `upload_url` autenticado.

**Errores del chat web:** el admin muestra el `error` que manda el servidor (p. ej. 429 «Demasiados chats nuevos desde esta conexión. Intenta más tarde.») y usa su texto genérico solo si no viene. Si `start` falla por red, 429 o 5xx, reintenta solo una vez a los 4 s y conserva lo que el cliente escribió.

**Hilo del inbox:** la barra grande de etapas se cambió por una píldora en el encabezado («● Propuesta enviada ▾»): lista las etapas de la vertical (nombres de `pipeline_stages`, color de `pipeline_stages.color` o por avance), mueve con `move_stage` al elegir y «Marcar perdida…» pide el motivo. La ve como menú quien tiene rol admin, supervisor o asesor (el RPC sigue validando visibilidad); el rol de campañas la ve de solo lectura. El panel de la ficha se puede plegar (flecha en el borde o tecla `]`), la preferencia se guarda por usuario en `localStorage` y arranca plegado bajo 1280 px. La franja «La IA está atendiendo» y la del canal quedaron en una sola línea delgada.

**Aviso de versión nueva:** `GET /api/version → {sha}` (pública, dinámica; `VERCEL_GIT_COMMIT_SHA`). El admin compara con el sha con que se construyó y muestra «Hay una versión nueva de Kenex · Recargar» (revisa cada 5 min y al volver a la pestaña).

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

## Carrito conversacional (equipo motor) · 5-dic-2026

Migración `0108_conversation_cart.sql` (aplicada). Shopify sigue en solo lectura: el carrito vive en Kenex y se convierte en un permalink de la tienda.

**Tabla `public.conversation_cart_items`**
`id, conversation_id, country, brand, connection_id, variant_gid, legacy_id bigint, product_title, variant_title, image_url, qty int (1–10), price_usd numeric(12,2), added_by ('contact'|'ai'|'user'), created_at, updated_at`, único `(conversation_id, variant_gid)`. RLS de lectura = `app.can_see_conversation(conversation_id)`. Sin escritura directa desde el cliente: todo pasa por RPC de service role (`motor_cart_change`, `motor_cart_items`, `motor_cart_variant`).

**Realtime (Broadcast)**: topic `conversation:<id>`, evento `cart.update`, payload `{op: 'INSERT'|'UPDATE'|'DELETE', conversation_id, variant_gid, qty (0 si se quitó), added_by, product_title, variant_title, price_usd, at}`. El admin vuelve a leer la tabla o aplica el cambio.

**Webchat** (`POST /functions/v1/webchat`, mismas reglas de sesión: 401 sin sesión, 410 vencida; límite 40 cambios/min por sesión)
- `{action:'cart_add', session_token, variant_gid, qty?, client_op_id?}`: suma `qty` (por defecto 1; máx. 10 por producto).
- `{action:'cart_set_qty', session_token, variant_gid, qty, client_op_id?}`: fija la cantidad; `qty: 0` quita el producto.
- `{action:'cart_get', session_token}`: verifica precio y stock en vivo en Shopify.
- Respuesta de las tres: `{items:[{variant_gid, title, variant_title, image_url, qty, price_usd, available}], subtotal_usd, bs_label, checkout_url, unavailable:[texto], payment_note}` (+ `duplicate` en add/set). `subtotal_usd` y `checkout_url` solo cuentan lo disponible; `unavailable` lista lo agotado (se excluye del link). `bs_label` = "Bs X a tasa BCV del dd/mm/aaaa" o `null`. `payment_note` = "En el carrito eliges si pagas en bolívares (Pago Móvil, débito inmediato, tarjeta o Cashea) o en divisas." `cart_add`/`cart_set_qty` devuelven el carrito sin re-verificar en vivo (rápido); `cart_get` sí verifica.
- `client_op_id` (opcional, recomendado): idempotencia del clic; el mismo valor dos veces no cambia nada (`duplicate: true`).
- Errores: 400 datos o cantidad inválidos, 404 variante que no es de esta tienda, 409 no se pudo actualizar, 429 límite.

**`checkout_url`**: `https://<dominio público>/cart/{legacy_id}:{qty},{legacy_id}:{qty}?storefront=true&utm_source=kenex&utm_medium=chat&utm_content=<conversation_id>`. Con `storefront=true` el cliente cae en la PÁGINA DEL CARRITO de la tienda, con los botones "Pago en bolívares" y "Pago en divisas" (verificado el 5-dic con Playwright en cubitt.com.ve y casiostore.rower.com.ve: ítems y cantidades correctos, UTM conservado). Sin `storefront=true` el permalink salta directo al checkout de Shopify (divisas) y se salta la opción en bolívares.

**Mensajes**
- Cada cambio del cliente inserta un mensaje `kind:'event'`, `author_type:'contact'`, `direction:'in'`, `body` legible ("Agregó al carrito: AURA Pro 2 · negro (cantidad 1)") y `payload {cart:{op:'add'|'set'|'remove', variant_gid, qty, title, variant_title}}`, y agenda un turno de la IA con el debounce normal (3 clics rápidos = 1 turno). El `poll` del webchat NO devuelve eventos (el front pinta el carrito con `cart_get`); el admin sí los ve en `messages`.
- Fichas (`kind:'product_card'`): `payload` trae además `variant_gid` y `legacy_id` para el botón "Agregar al carrito".
- Link final del agente: mensaje `kind:'text'` con `payload {cart_checkout:{url, items:[{variant_gid, title, variant_title, qty, price_usd, image_url}], subtotal_usd, bs_label, unavailable, payment_note}}` → el front lo pinta como resumen de orden con botón "Ir a pagar" (`url`). El `body` trae el mismo link en texto.

**Agente**: herramientas `cart_view`, `cart_update` (`items[{variant_id, qty}]`, `mode add|set`) y `cart_checkout`. Reemplazan a `catalog_cart_link`.

**WhatsApp** (sin probar hasta tener tokens): la ficha sale como mensaje interactivo con botón de respuesta "Agregar al carrito" (id `cart_add:<variant_gid>`); `meta-webhook` lo convierte en `cart_add` (idempotente por `wamid`).

## Adjuntos webchat (equipo motor) · 5-dic-2026

Migración `0110_media_attachments.sql` (aplicada). Notas de voz e imágenes del cliente en el chat web; WhatsApp usa el mismo procesamiento.

**1. Pedir dónde subir** — `POST /functions/v1/webchat`
`{action:'upload_url', session_token, kind:'audio'|'image', mime, bytes, duration_s?}` → `{upload_url, storage_path, content_type, expires_in: 7200}`
- `storage_path` = `webchat/<conversation_id>/<uuid>.<ext>` en el bucket privado `media`.
- Límites: imagen ≤ 8 MB (`image/jpeg`, `image/png`, `image/webp`; el front convierte HEIC y otros a JPEG y reduce a ≤ 1600 px). Audio ≤ 10 MB y ≤ 3 min (`audio/webm` o `video/webm` con opus de Chrome/Android, `audio/mp4`, `audio/x-m4a` o `audio/aac` de Safari/iOS, `audio/ogg`, `audio/mpeg`). El `mime` puede traer `;codecs=…`.
- Errores 400 con texto en español listo para mostrar ("Formato de imagen no admitido. Envía una foto JPG, PNG o WebP.", "La imagen pesa más de 8 MB…", "La nota de voz dura más de 3 minutos…"). 429 si pasa de 10 subidas/min o 60/hora por sesión. 401/410 de sesión como siempre.

**2. Subir el archivo**: `PUT <upload_url>` con el binario como cuerpo y `Content-Type: <content_type>`, sin otros encabezados. El servidor toma el tamaño y el tipo de lo que quedó en Storage, no de lo que declaró el navegador.

**3. Enviar el mensaje**
`{action:'send', session_token, client_msg_id, kind:'audio'|'image', storage_path, text?, duration_s?}` → `{message, duplicate}` (`message` ya trae `payload.media_url`).
- Inserta el mensaje (`kind` audio o image, `body` = `text` o null) y su fila en `media` (`storage_path, mime, bytes, duration_s, kind, source='webchat'`; audio con `purge_after` = +12 meses y `stt_status='pending'`).
- Idempotente por `client_msg_id` (reintento = `duplicate: true`, no duplica).
- Errores 400: "Ese archivo no pertenece a este chat." (ruta de otra conversación), "El archivo no terminó de subir. Intenta de nuevo." (no está en Storage), límites de formato, tamaño o duración.
- Audio: la transcripción (AssemblyAI, modelo fijado `universal-3-6-pro`, español, palabras clave de marcas y modelos) corre al recibir el `send`. El turno de la IA **espera la transcripción** (hasta 25 s; `motor_claim` no toma la conversación mientras haya un audio `pending`) y se despierta en cuanto termina.

**4. Leer** — `poll` devuelve en los mensajes audio/image: `payload.media_url` (URL firmada de lectura, 1 h), `payload.mime`, `payload.bytes`, `payload.duration_s`, `payload.transcript` (cuando exista) y `payload.stt_status` (`pending`, `done`, `unintelligible`, `empty`, `failed`). `storage_path` no se expone. `poll` sigue filtrando por `created_at > after`: re-pedir con un `after` anterior al audio devuelve la transcripción cuando llega.

**Inbox (admin)**: lee `public.media` con su JWT (RLS `media_select`: admin/supervisor del país o quien ve la conversación) y firma con su propio JWT `storage.from('media').createSignedUrl(storage_path, 3600)` (política `kenex_storage_read`: cualquier usuario con membresía activa; ojo, no filtra por país). Columnas útiles: `kind, source, storage_path, mime, bytes, duration_s, transcript, transcript_lang, stt_status, stt_confidence, stt_model, stt_ms`.

**Qué hace la IA**
- Nota de voz: recibe el texto transcrito marcado como nota de voz y responde como a un texto (con confianza baja confirma datos críticos). Si no se entiende (vacía, ruido o confianza < 0.3), pide con amabilidad que lo escriba o lo repita; a la segunda seguida pasa a una persona (`nota_de_voz_ininteligible`).
- Imagen: va a Claude Haiku 5.5 como bloque de imagen (base64 desde Storage; por URL firmada si pasa de 7 MB) **solo en el turno donde llega** (y la última anterior si el cliente la señala: "¿y ese cuánto cuesta?", hasta 30 min). Foto de reloj → estilo y lo más parecido del catálogo con ficha, sin afirmar modelos que no se lean; pantalla rota o falla con pedido de garantía → traspaso `garantia_reclamo` y el resumen menciona la foto; captura de pago → no confirma pagos, traspasa a pedidos; imagen sin relación → reconduce.

**WhatsApp**: `meta-webhook` guarda la nota de voz o la imagen en `media` (`whatsapp/<conversation_id>/<uuid>.<ext>`), crea la misma fila (audio `pending` → transcripción) y despierta al agente; mismo comportamiento de la IA.

## Usuarios e invitaciones (equipo usuarios) · 5-dic-2026

Migración `0410_user_invitations.sql` (aplicada) y Edge Function `admin-users` (desplegada **con** verificación de JWT). Correo por Resend desde `supabase/functions/_shared/email/` (`templates.ts`: invitación y restablecer contraseña, HTML + texto; `resend.ts`: envío con `Idempotency-Key`).

**Tabla `public.user_invitations`**: `id, email (minúsculas), full_name, user_id → profiles (cascade), invited_by, country (null = todos), role, queues uuid[], max_concurrent, link_type ('invite'|'recovery'), status ('sent'|'email_pending'|'failed'|'accepted'|'revoked'), sent_at, link_issued_at, accepted_at, resend_id, error, attempts, created_at, updated_at`. RLS: lectura para admin de plataforma y admin/supervisor del país; escritura solo service role. **El enlace no se guarda** (es una credencial): se genera uno nuevo cada vez y el anterior deja de servir.

**`POST /functions/v1/admin-users`** (JWT del usuario; errores `{error}` en español; CORS con `_shared/http.ts`). Todas aceptan `app_url` (origen de la app; solo `kenex.vercel.app`, previews `kenex-*-kenextrading.vercel.app` y localhost; por defecto `KENEX_APP_URL` o `https://kenex.vercel.app`).
| `action` | Cuerpo | Respuesta |
|---|---|---|
| `invite` | `email, full_name, country (null solo admin de plataforma + rol admin), role, queue_ids[], max_concurrent (0–50), dry_run?` | `{invitation, user_id, email_status, email_message, invite_url?, link_ttl?, email_preview? (dry_run)}` |
| `resend_invite` | `invitation_id` | `{email_status, email_message, invite_url?}` (enlace nuevo) |
| `invite_link` | `invitation_id` | `{invite_url, link_ttl}` ("Copiar enlace de invitación"; no envía correo) |
| `revoke_invite` | `invitation_id` | quita la membresía/colas que dio; si la cuenta nunca entró, la bloquea |
| `deactivate` / `reactivate` | `user_id` | `profiles.active` + bloqueo en Auth (`ban_duration`) |
| `update` | `user_id, country, role?, max_concurrent?, queue_ids?` | una membresía por país; `queue_ids` reemplaza las colas activas de ese país |
| `send_reset` | `user_id, dry_run?` | correo "Restablece tu contraseña"; `reset_url` solo para admin de plataforma si el correo no salió |
| `list_invitations` | `country, include_closed?` | `{invitations[] (+ invited_by_name, link_expired), link_ttl}`; marca como aceptadas las que ya entraron |
| `accept` | — | lo llama la página de aceptación; solo toca las invitaciones del propio usuario |

Permisos: admin de plataforma todo. Admin de país y supervisor: solo su país, nunca rol admin, y no pueden tocar cuentas con rol admin ni con acceso en otros países (desactivar, restablecer o copiar el enlace de una cuenta existente equivale a entrar como esa persona). Nadie se desactiva ni cambia su propio rol. Todo queda en `audit_log` (`user.invite`, `user.invite_resent`, `user.invite_link_copied`, `user.invite_revoked`, `user.update`, `user.deactivate`, `user.reactivate`, `user.password_reset_sent`, `user.invite_accepted`).

**Enlace**: `auth.admin.generateLink` (`invite` para cuentas nuevas o sin confirmar; `recovery` para cuentas existentes) y el correo apunta a `https://kenex.vercel.app/login/bienvenida?token_hash=…&type=invite|recovery`. La página (`web/app/login/bienvenida`) llama `verifyOtp` **al enviar el formulario** (los escáneres de enlaces que abren la página no queman el token), pide la contraseña (mínimo 10, letras y números), llama `accept` y entra a `/inbox`. También acepta `?code=` y `#access_token` por si llega un enlace de Supabase directo. Está bajo `/login`, que el proxy ya trata como pública: no se tocó `proxy.ts`.

**Vigencia del enlace: 1 hora** (`mailer_otp_exp = 3600` en Auth del proyecto, verificado por Management API el 5-dic). El correo lo dice; si se cambia en Auth, cargar `KENEX_AUTH_LINK_TTL_MIN` con el mismo valor en minutos. No hizo falta cambiar la configuración de Auth (`site_url` y `uri_allow_list` ya cubren la ruta).

**Remitente (pendiente de Gabriel).** Secrets: `RESEND_API_KEY` (cargada) y `RESEND_FROM` (hoy `Kenex Service <onboarding@resend.dev>`, remitente de pruebas de Resend que solo entrega al dueño de la cuenta). Mientras no haya dominio verificado, la invitación se crea igual, queda `email_pending` ("Correo pendiente: remitente sin verificar") y el admin muestra "Copiar enlace de invitación" para mandarlo por otro medio. Para activarlo:
1. En Resend → Domains: agregar el dominio (p. ej. `kenextrading.com` o un subdominio como `mail.kenextrading.com`), cargar los registros DNS (SPF/DKIM, y DMARC recomendado) y esperar a "Verified".
2. `npx supabase secrets set --project-ref pfmorgdfdalskqetysax "RESEND_FROM=Kenex Service <no-reply@DOMINIO>"` (con `SUPABASE_ACCESS_TOKEN` en el entorno).
3. Listo: la función lee el secreto en cada invocación, **no hace falta redesplegar**. Las invitaciones pendientes se mandan con "Reenviar".

## Imágenes desde el inbox (motor + admin web) · 5-dic-2026

La persona que atiende (conversación tomada, IA en pausa) puede responder con una imagen: botón de clip, pegar (Ctrl+V) o arrastrar al compositor. El navegador la reduce a JPEG ≤ 1600 px (`prepareImage`, el mismo del chat público); el texto del compositor va como comentario opcional.

**`send-message` (JWT del usuario; RLS decide si ve la conversación, igual que el texto):**
- `{action:'upload_url', conversation_id, mime, bytes}` → `{upload_url, storage_path, content_type, expires_in}`. Solo imágenes JPG/PNG/WebP ≤ 8 MB (`checkUpload`). La URL firmada la crea el service role **después** de comprobar acceso; no se abrió ninguna política de `insert` en Storage. Ruta: `inbox/<PAÍS>/<conversation_id>/<uuid>.<ext>` (con país, pensando en las firmas por país del pendiente 2).
- `{conversation_id, client_msg_id, kind:'image', storage_path, text?}` → `{message}`. Valida que la ruta sea exactamente de esa conversación y país, que el objeto exista en Storage y su tamaño/mime **según Storage** (no lo que dice el navegador). Inserta `messages` (`kind='image'`, `body` = comentario o null, `payload.media = {mime, bytes}`) y la fila `media` (`source='inbox'`), la misma forma que las imágenes del cliente: el inbox la muestra por `media_select` y el chat público por `poll` (`payload.media_url` firmada).
- Reintento: el admin conserva `client_msg_id` y `storage_path`; un segundo envío devuelve `{duplicate:true}` sin subir ni insertar de nuevo. Errores en español en `error` (400 ruta ajena/formato, 409 no subida, 413 comentario > 1.000 o > 8 MB).
- `{conversation_id, client_msg_id, text}` (texto) no cambia.

**WhatsApp / Instagram (`flushOutbox`):** el outbox guarda `{kind:'image', body, payload:{storage_path}}`, no una URL; la firma (24 h) se crea al enviar, así un reintento nunca manda un link vencido. WhatsApp: `type:'image'` con `caption`. Instagram: adjunto `image` y, si hay comentario, un segundo mensaje de texto (IG no admite pie de foto). Sin probar con Meta real (faltan tokens). Las funciones que también vacían el outbox (`meta-webhook`, `agent-turn`) deben redesplegarse con este `_shared/meta.ts` antes de activar los canales.

## Pendientes del 22-dic (0592–0596) · 22-dic-2026

- `business_hours_info.holidays[]` suma `open` y `close` (`"HH:MM"` o null). Ambos null = cerrado todo el día.
- `motor_save_turn(p)` acepta `p.wholesale` (boolean): etiqueta el chat `mayor` antes de asignarlo.
- `print_jobs_list` devuelve `label_status`, `label_status_at` y `label_status_by`. RPC `print_job_set_label_status(p_odoo_id int, p_status text)` con `pending`, `in_labeling` o `labeled`.
- RPC `contact_cases(p_contact_id uuid)`: casos del contacto que la persona puede leer, con `handoff_reason`. Reemplaza la lectura directa de `conversations` + `handoffs` en el hilo y la ficha.
- `messages`, `media` y los archivos del bucket `media` se leen también por `app.held_history_ids()`; `conversations` no cambia.

## «Ganada» con su orden (0611) · 26-dic-2026

- `move_stage` y `close_conversation` devuelven error P0001 con `hint = 'order_required'` si una persona pasa a una etapa `won` una conversación de VE sin orden `manual` o `auto` en `conversation_orders`.

## Cerrar sin responder y motivo de pérdida (0612) · 26-dic-2026

- Nuevas RPC: `close_check(p_conversation_ids uuid[])` → `conversation_id, body, kind, created_at, n` y `confirm_no_reply(p_conversation_id)` (evento privado `payload.type = 'no_reply_needed'`).
- `move_stage` y `close_conversation` devuelven P0001 con `hint = 'reason_required'` si una persona pasa a `lost` sin motivo. «Otro» viaja como `Otro: comentario`.
