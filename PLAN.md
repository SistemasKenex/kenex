# Kenex · Plan maestro · Módulo 1: Customer Service

Versión 2 · 5-dic-2026 · Boosty Digital
Fuentes: `investigacion/01` a `08`. Prototipo visual: `prototipo/index.html`.
Este documento reemplaza la v1 del mismo día.

---

## 0. Decisiones tomadas

| Tema | Decisión |
|---|---|
| Cliente | Grupo Kenex (Kenex Trading, Panamá; Distribuidora Rower = Venezuela). Marcas: Cubitt (propia) y Casio (representada). |
| Estructura | Plataforma **separada por país**. Arranca **Venezuela**; luego Panamá, Colombia y los demás. |
| Canales | WhatsApp Cloud API e Instagram **directo con Meta**, con apps en el Business/Developer de Kenex. Chat web por link. Sin Kommo ni Mercately. |
| Verticales v1 | **Ventas** (Shopify) · **Pedidos y postventa** (Odoo) · **Garantías y servicio técnico** · **Información general**. |
| Ventas | El agente responde con el catálogo de Shopify, envía **fotos**, precio y disponibilidad, y cierra con **link al carrito prellenado** (ver §6.1: hay que validarlo con el checkout propio de Cubitt). |
| Postventa | Odoo en **solo lectura**. |
| Agente IA | **Autónomo en todo**, con traspaso a humano por reglas. Modelo: **Claude Haiku 5.5** para todo. |
| Notas de voz | **AssemblyAI** (Sync API como ruta principal). |
| Memorias y dreams | Sí, construidos en Kenex (patrón Pocholin). |
| Datos | **Prioridad data**: todo se clasifica, se indexa y se encuentra en segundos. Texto y transcripciones **para siempre**; audios originales **12 meses**. |
| Volumen objetivo | 3.000–4.000 conversaciones/día con todos los países. Venezuela hoy ≈ 270/día. |
| Números | **Migrar los mismos números** desde Mercately. |
| Infraestructura | Repo `github.com/SistemasKenex/kenex`. Supabase de Kenex ya existente (`pfmorgdfdalskqetysax`, us-east-1, Postgres 17, vacío). Front en **Vercel**. |
| Diseño | Inspirado en cubittofficial.com, sin copiar marca (§10). |

---

## 1. Principios de construcción

1. **El inbox es la fuente de verdad** de toda conversación. Shopify y Odoo son fuentes de verdad de su dominio y se consultan, nunca se modifican desde Kenex en v1.
2. **Data primero.** Cada mensaje, turno de IA, consulta a Odoo o Shopify y traspaso deja un registro estructurado, con país, marca, canal, vertical e intención. Si no se puede filtrar, no existe.
3. **Cero duplicados.** Preferimos un mensaje que quizás no llegó, con alerta, a uno duplicado.
4. **La IA no inventa datos.** Todo estado, precio, guía o fecha que el agente menciona salió de una tool en ese turno; un verificador lo comprueba antes de enviar.
5. **Aislamiento por país.** Ningún usuario, query ni prompt cruza países sin permiso explícito.
6. **Todo se puede apagar.** Sistema, país, canal, vertical y conversación tienen interruptor; el modo sombra existe desde el día 1.
7. **Lo que no se mide se convierte en entusiasmo tecnológico.** Latencia, costo y resultado de cada turno se miden desde la primera conversación.

---

## 2. Arquitectura

```
          Meta (WA / IG)              AssemblyAI (Sync)          Navegador /c/{slug}
               │ webhook firmado             ▲                          │
               ▼                             │                          ▼
┌──────────────────────────── Supabase · proyecto Kenex ─────────────────────────────────┐
│ Edge Functions                                                                          │
│  ingress-meta ─► inbound_events (UNIQUE) ─► cola (pgmq) ─► process-inbound              │
│  ingress-web  ─┘                                              │ contacto · identidad     │
│                                                               │ media → Storage          │
│                                                               │ audio → transcribe ──────┘
│                                                               ▼                          │
│                                     debounce por conversación (espera transcripciones)   │
│                                                               ▼                          │
│  agent-turn ─► contexto ─► Claude Haiku 5.5 + tools ─► verificadores ─► outbox           │
│                     tools: catalog.* (espejo Shopify) · odoo.* (cola + caché) · kb.*     │
│  dispatch ─► claim + write-ahead ─► adaptador WA / IG / web ─► status-meta               │
│                                                                                          │
│  Sync:  shopify-sync (webhooks + resync nocturno) · fx-rates · odoo-health               │
│  Data:  conversation-close → clasificación · memoria · índice de búsqueda · rollups      │
│  Cron:  dreams · auditor · retention (audios 12 m) · health-scan · token-watch           │
│ Postgres: datos particionados por mes · búsqueda (FTS + trigram) · Vault · Realtime      │
└──────────────────────────────────────────────────────────────────────────────────────────┘
               ▲ Realtime (inbox en vivo)
     Next.js (App Router) en Vercel · admin + página pública del chat
```

**Decisiones de arquitectura**
- **Turno del agente por Messages API con Haiku 5.5**, con prompt caching del prefijo por país y marca. Objetivo de latencia (meta propia, a medir): **p50 < 8 s y p95 < 20 s** desde que se cierra el debounce. Pocholin tarda 1,5–2 min con Managed Agents.
- **Managed Agents no se usa:** Dreams oficial no admite Haiku y está en research preview; la memoria oficial por cliente no escala a cientos de miles de contactos; agrega provisión de sandbox por sesión. El motor queda detrás de la interfaz `AgentEngine` para poder cambiarlo.
- **Edge Functions** para todo el camino crítico (2 s de CPU, la espera de red no cuenta; 400 s de pared en Pro). Si F6 mide que no alcanza, `agent-turn` pasa a un worker de larga vida sin cambiar el contrato de la cola.
- **Vercel** solo sirve el front y Server Actions de lectura del admin; ninguna pieza del camino crítico corre ahí.
- **Supabase Pro** obligatorio para producción (el plan gratis pausa por inactividad y no da el cómputo para este volumen). Hay que confirmar el plan actual del proyecto.

---

## 3. Arquitectura de datos y búsqueda ("data primero")

### 3.1 Volumen esperado
4.000 conversaciones/día × ~16 mensajes ≈ **64.000 mensajes/día ≈ 23 millones/año**, más ~48.000 turnos de IA/día. Postgres lo maneja con particiones y los índices correctos; lo que no escala son los `count(*)` y los `ILIKE '%…%'` sin índice.

### 3.2 Modelo
Jerarquía **organización → país → marca → inbox**. Toda tabla operativa lleva `org_id` y `country_id` NOT NULL; RLS por pertenencia al país.

**Configuración**
```
organizations · countries(code, timezone, currency, locale, fx_source)
brands · memberships(user_id, country_id NULL=todos, role[admin|supervisor|agent], max_concurrent)
teams · team_members · business_hours(country_id, brand_id, day, open, close)
channel_accounts(country_id, brand_id, kind[whatsapp|instagram|webchat], waac_id,
                 messaging_account_id, waba_id, phone_number_id, ig_user_id, token_ref, quality, status)
inboxes(country_id, brand_id, channel_account_id, ai_enabled, ai_rollout_pct, debounce_ms, assignment_policy)
chat_links(inbox_id, slug, source, campaign, owner_user_id, utm, prechat, active)
commerce_connections(country_id, brand_id, kind[shopify|odoo], base_url, db, creds_ref, read_only, status)
ai_profiles(country_id, brand_id, version, model, prompt, verticals jsonb, handoff_rules, active)
kb_documents(country_id, brand_id, vertical, title, body, version, active)
fx_rates(country_id, source, rate, valid_on)
```

**Operación** (particionadas por mes donde se indica)
```
contacts(country_id, name, phone_e164, email, doc_last4, type, attrs, merged_into)
contact_identities(contact_id, channel_account_id, external_id, verified_level)  UNIQUE(channel_account_id, external_id)
conversations(country_id, brand_id, inbox_id, contact_id, number, status, priority,
              handled_by[ai|human], assignee_user_id, team_id, chat_link_id,
              vertical, intent, outcome, sentiment, products text[], order_refs text[],
              first_reply_at, waiting_since, resolved_at, window_expires_at, labels text[],
              cost_meta_usd, cost_ai_usd, cost_stt_usd)
messages            PARTITION BY RANGE (created_at)  -- mensual
  (conversation_id, direction, kind, is_private, author_type, author_id, body, payload,
   external_id, delivery_status, meta_category, meta_billable, ignored_reason, created_at)
  UNIQUE(channel_account_id, external_id, created_at)
media(message_id, storage_path, mime, bytes, duration_s, purge_after, transcript, transcript_lang,
      transcript_confidence, stt_model, stt_status, stt_ms)
ai_runs             PARTITION BY RANGE (created_at)
  (conversation_id, profile_version, model, vertical, intent, tokens_in, tokens_cache, tokens_out,
   cost_usd, latency_ms, tools jsonb, outcome[answered|handoff|silent|blocked], guard_flags)
tool_calls          PARTITION BY RANGE (created_at)
  (ai_run_id, tool, connection_id, args_hash, ok, latency_ms, result_summary)
order_lookups(conversation_id, connection_id, query, identity_level, found, at)   -- auditoría
handoffs(conversation_id, reason, summary, from_ai_run_id, taken_by, taken_at)
contact_memory · learned_rules · audit_log · incidents
```

**Espejos**
```
catalog_products(connection_id, product_gid, handle, title, type, vendor, tags, status, url,
                 description_text, specs jsonb, related_gids, search_tsv, updated_at)
catalog_variants(product_id, variant_gid, legacy_id, sku, options jsonb, color_es, price_usd,
                 compare_at_usd, available bool, low_stock bool, image_url_jpg, updated_at)
odoo_cache(connection_id, model, key, payload, fetched_at, ttl_s)   -- caché corta de consultas
```

### 3.3 Búsqueda
- **Extensiones:** `unaccent`, `pg_trgm`, configuración FTS `spanish` propia sin tildes.
- **Índice unificado** `search_index(entity_type, entity_id, country_id, brand_id, title, body_tsv, keys_trgm, facets jsonb, occurred_at)`, mantenido por triggers y por `conversation-close`. Tipos: contacto, conversación, mensaje (incluye transcripciones), pedido Odoo, pedido Shopify, producto.
- **Claves exactas** (teléfono E.164, `SCU…`/`SCA…`, `S0…` de Odoo, guía de MRW/Zoom/Tealca, email) con índices B-tree y trigram: respuesta en < 100 ms.
- **Texto libre:** GIN sobre `tsvector` con ranking y resaltado (`ts_headline`).
- **⌘K:** una sola RPC `search(q, filters, cursor)` que devuelve resultados agrupados por tipo, con permisos por país aplicados en la base.
- **Filtros combinables** como chips: país, marca, canal, estado, vertical, intención, resultado de IA, agente, etiqueta, sentimiento, producto, rango de fechas, costo. **Vistas guardadas** por usuario y compartidas por equipo.
- **Paginación keyset** en todas las listas; contadores desde rollups, nunca `count(*)` sobre tablas que crecen sin techo.
- **Semántica (v2):** embeddings con pgvector para "conversaciones parecidas a esta". Anthropic no ofrece embeddings; requiere elegir proveedor.

### 3.4 Clasificación de cada conversación
- En cada turno, el agente devuelve en su salida estructurada `vertical`, `intent`, `products`, `order_refs` y `handoff`. Datos sin costo extra.
- Al cerrar la conversación, Haiku (Batch API, 50 % menos) completa `outcome`, `sentiment` y un resumen de 2 líneas, que se indexa.
- **Taxonomía de intenciones v1** (editable por país): ventas.recomendacion · ventas.precio · ventas.disponibilidad · ventas.compatibilidad · ventas.metodos_pago · pedido.estado · pedido.factura · pedido.cambio · garantia.requisitos · garantia.estado · garantia.reclamo · info.tiendas · info.horarios · info.envios · otro.

### 3.4b Etapas y embudo
El **estado** (abierta, pendiente, pospuesta, resuelta) dice si alguien tiene que actuar; la **etapa** dice en qué punto del proceso de negocio va la conversación. Son dos ejes distintos.

**Etapas por vertical** (editables por país):
| Vertical | Etapas abiertas | Cierre |
|---|---|---|
| Ventas | Nuevo → Asesorando → Propuesta enviada → Link de compra enviado | Ganada · Perdida (sin respuesta 48 h, sin stock, precio, eligió tienda física, otro) |
| Pedidos y postventa | Consulta → Verificando identidad → Respondida → Escalada a humano | Resuelta |
| Garantías | Solicitud → Recolectando datos → En revisión (gerencia) → Aprobada, esperando equipo → Equipo recibido → Reemplazo enviado | Cerrada (aprobada / rechazada) |
| Información general | Consulta | Respondida |

**Quién mueve la etapa**
- **La IA**, en su salida estructurada de cada turno (`stage` junto a `vertical` e `intent`).
- **Reglas automáticas:** fichas enviadas → Propuesta; link enviado → Link de compra; pedido nuevo en Shopify del mismo teléfono o email dentro de 7 días → **Ganada** (detección por contacto, porque los checkouts propios no traen UTM); 48 h sin respuesta del cliente → Perdida.
- **Las personas**, arrastrando en el tablero o desde el hilo. Su cambio manda sobre la IA.

**Modelo**
```
pipelines(country_id, vertical, version)
pipeline_stages(pipeline_id, position, key, name, kind[open|won|lost|closed], sla_minutes, color)
conversations.stage_id, conversations.stage_entered_at
stage_events(conversation_id, from_stage, to_stage, actor[ai|rule|user], actor_id, reason, at)  -- particionada por mes
```
`stage_events` alimenta el embudo, el tiempo en cada etapa y la comparación IA vs humano.

**Vistas** (en el prototipo, `#/etapas`)
- **Matriz:** vertical × etapa con conteos y antigüedad (< 1 h, 1–24 h, 1–3 d, > 3 d). Responde de un vistazo "tengo 800 abiertas, ¿dónde están?". Cada celda abre el inbox filtrado.
- **Tablero:** columnas por etapa con conteo, valor potencial (ventas) y tiempo mediano; tarjetas paginadas (nunca 800 a la vez); arrastrar para mover.
- **Embudo:** conversión entre etapas, motivos de pérdida y comparación IA vs humano, por periodo, marca y canal.
- En el inbox, chip de etapa en cada fila y barra de etapas en el hilo.

### 3.5 Analítica
- **Rollups** horarios y diarios (`stats_hourly`) por país × marca × canal × vertical × resultado, con conteos, tiempos y costos. Los tableros leen rollups, no tablas crudas.
- **Atribución de ventas:** link con UTM `utm_content={conversation_id}`; se cruza con pedidos de Shopify. Depende de que el checkout propio conserve los UTM (§6.1).
- **Exportación** CSV de cualquier vista filtrada (asíncrona para > 50.000 filas).

### 3.6 Retención
- Texto, transcripciones, clasificación y métricas: para siempre.
- Audio original: `purge_after = created_at + 12 meses`; un cron lo borra de Storage y deja la transcripción.
- Borrado de un cliente a pedido (derecho de supresión): anonimiza contacto, mensajes y memoria, conserva métricas.

---

## 4. Verticales del agente

Un solo agente por país y marca, con instrucciones por vertical y las mismas tools disponibles (prefijo estable = mejor caché). Las tools de datos personales se habilitan según el nivel de identidad.

### 4.1 Ventas · fuente: Shopify (espejo)
- **Qué resuelve:** recomendar por uso ("para correr", "para mi mamá"), comparar modelos, precio, colores, disponibilidad, compatibilidad de bandas, métodos de pago (Pago Móvil, Cashea, débito inmediato), envíos.
- **Tools:** `catalog.search(q, filtros)` (sin tildes, sinónimos y colores traducidos), `catalog.product(id)`, `catalog.related(id)`, `catalog.live_check(variant)` (stock y precio en vivo antes de enviar), `catalog.cart_link(variants)`.
- **Ficha que envía:** foto en JPEG (CDN con `format=pjpg`, subida a WhatsApp como media), nombre, color, precio en USD, referencia en Bs a la tasa del día con fecha, 2–3 especificaciones, "hay disponibilidad" / "quedan pocas unidades" (nunca cantidades), link con UTM.
- **Reglas:** solo anuncia ofertas con precio tachado visible; no promete montos en Bs para otro día; no lee notas de pedidos ni fichas de clientes.
- **Traspasa:** compras corporativas o al mayor, descuentos especiales, cliente que quiere pagar por un medio no publicado.

### 4.2 Pedidos y postventa · fuente: Odoo (solo lectura)
- **Qué resuelve:** dónde está mi pedido, cuándo llega, agencia y guía, si ya está facturado.
- **Tools:** `odoo.identify(phone|doc_last4)`, `odoo.orders(partner)`, `odoo.order_by_ref(SCU…|SCA…|S0…)`, `odoo.dispatch(order)` (`logistics.dispatch`: agencia, guía, estado), `odoo.invoice_status(order)` (vía `pos.order` → `account.move`).
- **Identidad:** nivel 1 (número de WhatsApp que coincide con un solo contacto) para estado, agencia y guía; nivel 2 (pedido + últimos 4 de la cédula) para montos, facturas y en Instagram o web.
- **Reglas:** fechas de entrega solo desde la tabla de tiempos por agencia que dé Kenex (Odoo no guarda fecha estimada); nunca muestra dirección, correo ni cédula completa.
- **Traspasa:** pedido no encontrado tras dos intentos, cambio o cancelación, reclamo de entrega, pago no reflejado.

### 4.3 Garantías y servicio técnico · fuente: KB + Odoo
- **Qué resuelve:** política (Cubitt: 12 meses; devolución en 15 días; reemplazo, no reparación), requisitos, cómo enviar el equipo, estado "recibido el / reenviado el".
- **Tools:** `kb.search(vertical='garantias')`, `odoo.warranty_moves(partner)` (traslados al almacén de garantías y despachos de soporte).
- **Traspasa siempre** que el cliente abre un reclamo: el agente recoge modelo, fecha de compra, falla y fotos, y deja un resumen fijado para el humano. La aprobación de cambios la da la gerencia regional.

### 4.4 Información general · fuente: KB
- Tiendas físicas, horarios, métodos de pago, zonas y costos de envío, redes, cómo comprar en la web.
- **Tool:** `kb.search`. Si la KB no tiene la respuesta, lo dice y traspasa; no improvisa.

### 4.5 Fuera de alcance
Política de WhatsApp (15-ene-2026): no es asistente de uso general. Rechaza con amabilidad temas ajenos a las marcas y reconduce.

---

## 5. Agente: turno, guardas y traspaso

### 5.1 Turno
1. **Debounce** por conversación: WhatsApp 8 s, Instagram 8 s, web 2 s (configurable). Espera transcripciones en curso hasta 20 s.
2. **Contexto en orden estable para caché:** tools → system del país y marca (identidad, tono, verticales, políticas) → KB resumida → reglas aprendidas aprobadas ‖ sin caché: memoria del cliente → nivel de identidad → historial reciente → mensajes nuevos.
3. **Haiku 5.5**, thinking adaptativo con `effort` bajo, máximo 4 iteraciones de tools, tools paralelas.
4. **Salida estructurada:** `{respuesta | sin_respuesta, fichas[], vertical, intent, products[], order_refs[], handoff{reason,summary}}`. El parser falla cerrado.
5. **Verificadores deterministas:** cada precio, estado, guía y fecha del texto debe existir en los resultados de tools de ese turno; los datos personales se enmascaran; la longitud y el formato se ajustan al canal.
6. **Outbox** con *write-ahead*; si entra un mensaje nuevo antes de enviar, el borrador se descarta y se recalcula.

### 5.2 Traspaso a humano
Disparadores: pide una persona · enojo o reclamo · garantía más allá del estado · pago no reflejado · cambio o cancelación de pedido · identidad no verificada tras 2 intentos · fuera de alcance repetido · verificador bloquea 2 veces · nota de voz ininteligible 2 veces · Haiku devuelve `refusal` (Haiku 5.5 no tiene fallback automático).
Al traspasar: resumen fijado como nota interna, conversación a "Esperando humano", asignación round robin con tope de carga y respeto del horario; fuera de horario el cliente recibe el horario de atención. Cuando un humano escribe, la IA se pausa; botón "devolver a IA".

### 5.3 Salida a producción
Eval con 300 conversaciones reales exportadas de Mercately (anonimizadas), con calificación por vertical → modo sombra (la IA redacta, el humano envía, se mide la coincidencia) → 10 % → 50 % → 100 % por inbox.

---

## 5b. Usuarios, visibilidad y round robin

### 5b.1 Inicio de sesión y roles
- Supabase Auth con email + contraseña y magic link; 2FA (TOTP) obligatorio para admin y supervisor. SSO de Google Workspace o Microsoft después, si Kenex lo usa.
- Sesión por usuario con registro de accesos (`audit_log`) y cierre remoto desde el admin.

| Rol | Ve | Puede |
|---|---|---|
| **Asesor** | Sus conversaciones asignadas + la cola "Sin asignar" de sus colas (país, marca, canal, vertical) + conversaciones donde lo mencionaron | Responder, notas, mover etapa, tomar de su cola, ponerse en línea/ausente |
| **Supervisor** (por país) | Todo lo de su país y sus colas | Reasignar, pausar asesores, aprobar dreams, editar respuestas rápidas, ver métricas del equipo |
| **Admin** | Todo | Usuarios, colas, canales, integraciones, agente IA, campañas |
| **Campañas** (opcional) | Plantillas, audiencias y resultados; no conversaciones | Crear plantillas y campañas (el envío lo aprueba un supervisor) |

- **"Solo ve lo que le corresponde" se aplica en la base (RLS), no solo en la pantalla:** `conversations` visible si `assignee_user_id = auth.uid()`, o si está sin asignar en una cola del usuario, o si el usuario es supervisor del país. Mensajes, contactos, pedidos y búsqueda heredan la misma regla. ⌘K solo devuelve lo que el usuario puede ver.
- Datos personales enmascarados por rol (el asesor ve el teléfono completo solo de sus conversaciones).

### 5b.2 Colas y elegibilidad
- **Cola** = país + filtros (marca, canal, vertical). Ej.: "VE · Cubitt · Ventas", "VE · Garantías (ambas marcas)". Cada asesor pertenece a una o más colas (habilidades).
- **Presencia:** en línea / ausente / desconectado, con latido cada 30 s desde la app; si se pierde el latido 3 min → desconectado.
- **Turnos** por día de la semana y zona horaria, más **ausencias** con fecha de inicio y fin (vacaciones, reposo). Lección de Pocholin: el reparto de fin de semana caía en asesoras que no trabajaban y la pausa era una lista manual sin vencimiento.
- **Tope de conversaciones simultáneas** por asesor (`max_concurrent`), configurable.

### 5b.3 Algoritmo
Una sola función en la base, `assign_conversation(conversation_id)`, que usan el traspaso de la IA, la llegada de una conversación sin IA y la reasignación:
1. **Vuelve con su asesor previo** si atendió a ese contacto en los últimos 60 días y es elegible ahora (en línea, en turno, bajo su tope, en la cola).
2. Si no, entre los elegibles de la cola elige a **quien lleva más tiempo sin recibir** (`last_assigned_at`): round robin estable aunque alguien entre o salga del turno; con desempate por menor carga.
3. **Atómico:** bloqueo por cola (`pg_advisory_xact_lock`) y `FOR UPDATE SKIP LOCKED`; la asignación y su evento se registran en la misma transacción. Dos traspasos simultáneos nunca reciben al mismo asesor por error ni se saltan a nadie.
4. **Nadie elegible:** la conversación queda en "Sin asignar" de la cola con prioridad por antigüedad; el cliente recibe el horario de atención. No se reparte "entre todos" a ciegas.
5. Si la asignación falla, **no consume el turno**.

**Reasignación por inactividad:** si el asesor asignado no responde en N minutos (SLA de primera respuesta por cola), la conversación vuelve a la cola y se reasigna; el supervisor recibe aviso. Al terminar el turno de un asesor, sus conversaciones abiertas sin actividad reciente vuelven a la cola (configurable).

**Registro:** `assignment_events(conversation_id, queue_id, user_id, reason[ai_handoff|new|returning|reassign_idle|manual|shift_end], result[assigned|queued|failed], eligible_count, at)`.

### 5b.4 Widget de round robin (admin y supervisor)
- **"Le toca"**: los próximos 3 asesores por cola, calculados con la misma lógica que la asignación real (función de solo lectura `next_eligible(queue_id)`), para que el panel nunca diga algo distinto de lo que pasa.
- **Equipo en vivo**: cada asesor con presencia, turno de hoy, carga actual / tope, asignadas hoy, primera respuesta mediana, conversaciones en espera.
- **Colas**: en espera sin asignar, la más antigua, SLA en riesgo.
- **Feed** de asignaciones en tiempo real (quién, a quién, por qué).
- **Acciones** del supervisor: pausar o reactivar a un asesor (con vencimiento), cambiar tope, reasignar, saltar turno.

## 6. Conexiones

### 6.1 Shopify (ventas)
- **Cubitt VE:** app "Cubitt Venezuela" (5-dic-2026), conectada y probada. Tiene prácticamente **todos los scopes, incluidos de escritura** (pedidos, clientes, temas, descuentos, inventario). Kenex la usa en solo lectura con lista blanca de queries, pero hay que **reducirla a los scopes de lectura** o crear una app solo para Kenex: si el token se filtra, permite modificar la tienda. La app "Cubitt OS Data Pipeline" (de otro equipo) queda como referencia y no se toca.
- **Casio VE** ("Casio Store by Rower", `casiostore.rower.com.ve`, app "Casio Store Venezuela", también con scopes de escritura): detalle en `investigacion/09`.
  - 3.206 productos, **una variante por producto** (cada color es otro producto): "otro color" = misma familia de modelo (GA-2100-1A1 → GA-2100). El código de modelo está en título y handle.
  - Solo ~24 % de los activos tiene stock online ("Oficina Web"); el stock de tienda física (Sambil Acuario) vive en Odoo. Disponible = `availableForSale` / stock de Oficina Web.
  - Línea en `vendor` (G-Shock, Baby-G, Edifice, Vintage, calculadoras, pianos…); resistencia al agua y funciones solo en la descripción: se extraen al espejo. "Resistencia al agua" sin cifra = nivel básico, **no apto para nadar**.
  - Fotos: un tercio PNG transparente 500×600 donde `format=pjpg` no sirve → el backend compone fondo blanco y convierte a JPEG.
  - Tasa: el checkout de Casio expone la tasa BCV (936,3518 hoy) → fuente candidata de `fx_rates` (pedir permiso a Rower).
  - Búsqueda nativa inservible para el lenguaje del cliente ("GA2100", "f91w", "reloj hombre", "natación" → 0): la capa propia es obligatoria (sin tildes, códigos sin guiones, sinónimos, filtros por línea/color/género/precio, agotados al final).
  - Pedidos SCA cuadran con Odoo (386 de 387); checkout propio en Heroku **sin fuente ni UTM** → atribución imposible sin cambios en ese checkout. Guías `mrw_`/`zoom_` en tags coinciden con Odoo: sirven para dar la guía, no el estado.
  - Un proceso de Rower reescribe el precio en Bs de todo el catálogo a las 00 UTC → ~3.200 webhooks diarios que el espejo debe descartar si solo cambia ese campo.
  - Espejo completo: ~1,5–2 min (límite de API 10× menor que Cubitt Plus).
- **Descuentos:** se leen (hay códigos personales de influencers y clientes). El agente **nunca revela códigos**; solo anuncia precios tachados visibles en la tienda.
- **Inventario:** una sola location activa ("Cubitt Web", Caracas) para la tienda online.
- **Scopes:** `read_products`, `read_inventory`, `read_locations`, `read_discounts`, `read_orders` (atribución), `read_customers` solo si se usa para identidad.
- **Token** por client credentials, vence a las 24 h; renovación automática con margen.
- **Espejo del catálogo:** carga inicial (Cubitt VE: 74 productos, 459 variantes, ~7 s), webhooks `products/*` e `inventory_levels/update`, resincronización nocturna y verificación en vivo de la variante antes de enviar una ficha.
- **Normalización:** colores en inglés → español ("Obsidian Black" → negro), sinónimos ("audífonos", "cornetas"), productos homónimos ("Banda Clásica" por modelo compatible), especificaciones extraídas de la descripción.
- **Fotos:** WEBP en origen; se piden en JPEG progresivo (`format=pjpg`), se suben a WhatsApp como media y se cachean por variante.
- **Precio en Bs:** lo calcula Kenex con `fx_rates` del día (fuente a confirmar: BCV USD o la del checkout); el texto `bs_price` de Shopify no se usa.
- **Carrito prellenado — validar:** casi todos los pedidos entran por un checkout propio ("checkout-app"). Hay que confirmar con quien lo mantiene que el link `/cart/{variant}:{qty}` lleva a ese checkout y que conserva los UTM. Si no, el agente envía el link del producto con la variante seleccionada.
- **Casiolandia VE:** pendiente de credenciales; repetir la exploración.

### 6.2 Odoo (postventa, solo lectura)
- **Conector por instancia** (`commerce_connections`), con lista blanca de métodos (`search_read`, `read`, `search_count`, `fields_get`) que aborta cualquier otro. Venezuela: Odoo 17 Enterprise por JSON-RPC; Panamá: Odoo 16 multi-compañía; preparado para JSON-2 (las APIs RPC se retiran en 2027–2028).
- **Cola por instancia** a 1–2 req/s con caché corta (60–300 s según modelo) y timeouts; nunca consultas sin `limit` ni campos explícitos.
- **Usuario dedicado "Agente IA – solo lectura"** con acceso a ventas, despachos, PdV y facturas; sin nómina. La clave actual es de un administrador real y queda solo para desarrollo.
- **Identidad:** normalización E.164 y búsqueda por el teléfono normalizado de Odoo (~0,2 s); detección de números compartidos (los hay usados por cientos de contactos).
- **Mapa de consultas** en `investigacion/06` §11 (pedido, despacho, factura, garantía, disponibilidad).

### 6.3 Meta
- **WhatsApp:** una app en el Business de Kenex, una cuenta de WhatsApp por país, System User con token permanente en Vault, webhook firmado y deduplicado, ventana de 24 h visible, plantillas para fuera de ventana, media descargada al recibir (la URL vive 5 min), leído + "escribiendo".
- **Business Verification** de Kenex: sin ella, 2 números y 250 contactos/día fuera de ventana.
- **Migración desde Mercately:** confirmar de quién es cada WABA; retirar a Mercately o migrar el número entre WABAs; recrear plantillas si cambia de WABA; corte coordinado y exportación del historial. Sin coexistencia: el número deja de funcionar en Mercately y en la app WhatsApp Business.
- **Instagram:** API con Instagram Login en la misma app si la prueba de compatibilidad lo permite; prueba de Standard Access con un usuario sin rol en la semana 1; `human_agent` para responder hasta 7 días.
- **Costo:** mensajes de servicio cobrados desde el 1.001 por número y mes (desde 1-oct-2026). Medidor por conversación.

### 6.4 AssemblyAI (notas de voz)
- **Sync API** (Universal-3.6 Pro, USD 0,30/h): acepta el Ogg/Opus de WhatsApp sin convertir, ~0,5 s en la prueba. Ruta asíncrona con webhook (STT-3.7, USD 0,21/h) solo como respaldo y para audios > 20 min.
- **Vocabulario obligatorio** por país (hasta 100 términos): Cubitt, Casio, G-Shock, modelos, Cashea, MRW, Zoom, Tealca, Pago Móvil. Sin él, la prueba escribió "Cubit" y "Kaseya".
- **Modelo fijado en código** (AssemblyAI cambia el default el 8-dic-2026).
- **Privacidad:** cuenta de pago con exclusión de entrenamiento antes de mandar audio real; actualizar la política de IA de Kenex, que hoy menciona solo a OpenAI para voz e imágenes.
- **Costo estimado:** ~USD 240/mes con todos los países (supuestos en `investigacion/08` §3.9).

---

## 6b. Campañas y plantillas de WhatsApp

Detalle verificado contra la documentación de Meta (5-dic-2026) en `investigacion/10`.

### 6b.0 Bloqueante para Venezuela (confirmado en la documentación)
- La página de la **Marketing Messages API** incluye a **Venezuela entre las regiones sancionadas** desde el 15-may-2026: "Businesses in these regions are not eligible to onboard, and messages cannot be sent to a WhatsApp user in these regions", y dice que aplica a todas las APIs, Cloud API incluida. La página de soporte de Cloud API **no** lista a Venezuela: la documentación se contradice.
- **Cloud API deja de enviar marketing el 13-oct-2027** (y las cuentas de mensajería creadas desde el 13-abr-2027 ya no pueden). Desde entonces, marketing solo por Marketing Messages API.
- Lectura: hoy hay números +58 operando servicio por Cloud API (Mercately, y proyectos de Boosty), pero **las campañas de marketing a +58 pueden no estar permitidas, y desde octubre de 2027 casi seguro no por ninguna vía**. Además, si "negocios en Venezuela" no pueden registrarse, el portafolio de Meta debería ser de **Kenex Trading (Panamá)**.
- **Acciones en F0:** ticket a Meta Direct Support pidiendo confirmación escrita; crear las cuentas de mensajería de todos los países antes del 13-abr-2027; prueba controlada de una plantilla de marketing a un número +58 propio.
- Utility (avisos de pedido, garantía), authentication y servicio no están afectados por el cambio de 2027.

### 6b.1 Plantillas: todo lo que Meta permite hoy
| Tipo | Componentes | Límites clave | Categoría |
|---|---|---|---|
| Estándar | header (texto, imagen, video, documento, ubicación), body, footer, botones | header 60 · body 1.024 · footer 60 · hasta 10 botones (10 quick reply, 2 URL, 1 teléfono, 1 copiar código) · texto de botón 25 | Marketing / Utility |
| Carrusel de media | body + 2–10 tarjetas (imagen o video, 2 botones c/u) | componentes idénticos en todas las tarjetas | Marketing |
| Carrusel de productos | body + tarjetas de catálogo | hasta 10 | Marketing |
| Oferta por tiempo limitado | media, body, contador, URL (+ copiar código) | body 600, sin footer, no se ve en WhatsApp Web | Marketing |
| Cupón | body + copiar código | código 20 | Marketing |
| Catálogo / producto / multiproducto | miniatura, body, botón Ver | multiproducto: 30 productos en 10 secciones | Marketing |
| Flows (formularios) | botón Flow | — | Marketing / Utility |
| Permiso de llamada | body + solicitud | no se combina con otros botones | Marketing / Utility |
| Authentication | biblioteca + OTP (copiar, un toque, cero toques) | sin URL, media ni emojis | Authentication |

- Variables posicionales `{{1}}` o nombradas `{{nombre}}`, ejemplo obligatorio por variable; idioma `es` (no existe `es_VE`); varios idiomas por plantilla.
- **Las plantillas de catálogo y carrusel de productos exigen un catálogo de Meta** (Commerce Manager), no basta Shopify: hay que sincronizar Shopify → catálogo de Meta si se quieren usar.
- Límites: 100 plantillas por hora, 6.000 por cuenta verificada; edición de una aprobada 1 vez cada 24 h y 10 cada 30 días; pausas por baja calidad (3 h, 6 h, luego deshabilitada).

### 6b.2 Constructor de plantillas
- Editor por pasos con **vista previa tipo teléfono**, validación local de todas las reglas de Meta antes de enviar a revisión, sugerencia de categoría con IA (advierte, no decide), subida de media de ejemplo, estado sincronizado por webhook (pendiente, aprobada, rechazada con motivo y recomendación, pausada) y calidad (verde, amarilla, roja).
- Plantillas por país (cada cuenta de mensajería tiene las suyas) con "copiar a otro país".
- Variables enlazadas a datos de Kenex (nombre del contacto, producto, pedido, guía) con valor por defecto.

### 6b.3 Audiencias
- Segmentos por filtros AND/OR sobre: contacto (marca, ciudad, etiquetas), conversaciones (vertical, intención, **etapa**, resultado, última interacción), pedidos de Shopify/Odoo (compró producto o línea, monto, última compra) y respuesta a campañas anteriores. También carga de CSV.
- **Exclusiones obligatorias** que el usuario no puede quitar: sin consentimiento de marketing, bajas (propias y de Meta), error de límite por usuario en 24 h, números inalcanzables, números de EE. UU., países sancionados, tope propio de frecuencia (sugerido 1 marketing cada 7 días sumando ambas marcas) y contactos con una conversación abierta con un asesor.
- Vista previa con el conteo por exclusión y el **costo estimado por país** antes de enviar (marketing entregado: Venezuela y Panamá US$0,074; Colombia US$0,0125).

### 6b.4 Envío
- Flujo: borrador → **aprobación de un supervisor** → programada → enviando → terminada (o pausada).
- La audiencia se **congela** al aprobar; cada destinatario queda en `campaign_recipients` con su estado.
- Worker por número con control de velocidad (20–40 msg/s, empezando con lotes pequeños), en horario permitido por zona horaria, ruteo por categoría (`/messages` o `/marketing_messages`) y **corte automático** si Meta pausa la plantilla, baja la calidad o aparecen errores de límite.
- A/B de plantillas con grupo de control opcional; campañas recurrentes (cumpleaños, reactivación).
- Consentimientos (`consents`) con su origen y evidencia; botón "No quiero promociones" propio en cada plantilla de marketing.

### 6b.5 Resultados: "a quién se le mandó y qué pasó"
- Embudo por campaña y variante: destinatarios → excluidos (por motivo) → enviados → entregados → leídos → clic → respondieron → compraron → monto.
- **Tabla por destinatario** filtrable y exportable: estado, error con explicación en español, clic, respuesta y enlace a la conversación.
- Clics por persona con un **enlace propio de redirección** con token (Meta solo da totales diarios por plantilla en Cloud API).
- La conversación que abre una respuesta **hereda la campaña**: la ve el agente IA (sabe qué promoción recibió el cliente), el asesor, la etapa y la venta atribuida.
- Costo real por campaña, por respuesta y por venta.

## 7. Memorias y dreams

### 7.1 Memoria del cliente (`contact_memory`)
- **Qué guarda:** hechos durables del cliente: equipos comprados y fecha, talla o color preferido, método de pago habitual, garantía abierta, idioma o tono, ciudad. Nunca datos del negocio (precios, horarios, promos), que cambian.
- **Cómo se escribe:** al cerrar la conversación, un job en Batch propone cambios con evidencia (id de mensaje); se aplican si pasan validación de esquema y no contradicen datos de Odoo o Shopify. El agente no escribe memoria directamente.
- **Cómo se usa:** se inyecta compacta (≤ 400 tokens) después del prefijo cacheado. Visible y editable en el contacto 360.
- **Higiene:** caducidad por tipo de hecho, fusión al unir contactos, borrado con el contacto.

### 7.2 Dreams (`learned_rules`)
- **Qué son:** reglas de **conducta** aprendidas, nunca datos. Ej.: "cuando preguntan por bandas, preguntar primero el modelo de reloj".
- **Ciclo nocturno por país y marca:** Haiku revisa conversaciones del día, traspasos, correcciones de los humanos y respuestas bloqueadas por los verificadores → propone reglas con evidencia → **un supervisor las aprueba o rechaza** en el admin → las aprobadas entran al prompt en la siguiente versión del perfil.
- **Auditor:** contrasta reglas contra las fuentes oficiales (prompt, KB, horarios, políticas) y avisa contradicciones; vence reglas no reconfirmadas en 30 días.
- **Señales que alimentan:** respuestas que el humano corrigió en modo sombra, traspasos evitables, búsquedas de catálogo sin resultado (sinónimos nuevos), preguntas sin respuesta en la KB (sugerencias de KB).

---

## 8. Seguridad y cumplimiento
- RLS por país en todas las tablas; test que falla si una tabla nueva no tiene política.
- Secretos en Supabase Vault; tokens nunca en el prompt ni en logs.
- Datos personales enmascarados en UI por rol, en búsqueda y en logs; auditoría de cada consulta de pedido.
- Webhooks: firma de Meta sobre el cuerpo crudo; secreto + HMAC por media para AssemblyAI; Turnstile y rate limit en el chat web.
- Repo **privado** (hoy es público).
- Aviso de privacidad en el chat web y en el primer mensaje de WhatsApp; política de IA actualizada (Anthropic y AssemblyAI como procesadores).

---

## 9. Fases

Cada fase cierra con su criterio de salida verificado. Las fases 4 y 5 pueden correr en paralelo con la 3.

### F0 · Fundaciones y accesos
- **Repo:** acceso de escritura y pasarlo a privado; monorepo `apps/web` (Next.js), `supabase/` (migraciones y funciones), `packages/core` (tipos, prompts, guardas compartidas); `.gitattributes eol=lf`; CI con lint, typecheck, tests y `verify:sql`.
- **Supabase:** confirmar plan Pro, regiones, backups (PITR), extensiones (`pgmq`, `pg_cron`, `pg_net`, `unaccent`, `pg_trgm`, `vector`).
- **Vercel:** proyecto, dominios (`app.` admin y `chat.` público), variables.
- **Meta:** Business Verification, app de prueba WA + IG, inventario de números en Mercately.
- **Shopify:** app propia de Kenex con scopes de ventas en Cubitt VE y Casiolandia VE.
- **Odoo:** usuario bot de solo lectura en Venezuela.
- **AssemblyAI:** cuenta de pago con exclusión de entrenamiento.
- **Anthropic:** nivel de la cuenta y límite de gasto.
- **Eval:** exportación de 300 conversaciones reales de Mercately.
- **Salida:** checklist §12 al 80 %, CI verde con un hola mundo desplegado en Vercel y Supabase.

### F1 · Núcleo de datos y seguridad
- Migraciones del modelo §3.2 con particiones mensuales y creación automática de las siguientes.
- RLS por país, roles, auth (email + magic link; SSO después), auditoría.
- Infraestructura de búsqueda §3.3 (extensiones, `search_index`, RPC `search`) con datos sintéticos de 5 millones de mensajes para medir.
- Vault, configuración tipada por país, interruptores.
- **Salida:** `verify:sql` aplica todo dos veces; RLS con cobertura 100 %; búsqueda por clave < 100 ms y por texto < 400 ms p95 sobre 5 M mensajes.

### F2 · Motor de mensajería + WhatsApp + notas de voz
- `ingress-meta` (firma, dedupe, 200 inmediato), cola, `process-inbound`, `dispatch` con claim y write-ahead, `status-meta`.
- Texto, imágenes, audio, documentos, ubicación, reacciones; ventana de 24 h y plantillas.
- Notas de voz: Storage → AssemblyAI Sync con vocabulario → transcripción indexada; respaldo asíncrono; política de "no te escuché".
- `health-scan`, incidentes y alertas a Telegram; vigilante externo.
- **Salida:** número de prueba enviando y recibiendo; prueba de carga de 50 mensajes/s sin duplicados ni pérdidas; nota de voz transcrita en < 2 s p95.

### F3 · Inbox y búsqueda (admin)
- Inbox de 3 columnas con Realtime, tabs, chips de filtro, vistas guardadas, asignación manual y round robin con tope, notas internas, @menciones, respuestas rápidas, snooze, detección de colisión, atajos de teclado.
- ⌘K global, explorador en tabla, contacto 360 con línea de tiempo unificada.
- PWA con notificaciones push.
- Usuarios, roles, RLS por usuario, colas, presencia, turnos, ausencias, `assign_conversation` y widget de round robin (§5b).
- Etapas (§3.4b): pipelines por vertical, matriz, tablero con arrastre y barra de etapas en el hilo. El embudo con conversión llega con la analítica (F8).
- **Salida:** el equipo de prueba atiende de punta a punta solo con Kenex; encuentra cualquier conversación por teléfono, pedido, guía o texto en < 3 s; ve en la matriz dónde está cada conversación abierta.

### F4 · Instagram + chat web por link
- DMs de Instagram (y respuestas a historias); `human_agent`.
- Chat links con fuente, campaña y vendedor; página pública `/c/{slug}` por marca; formulario opcional; "seguir por WhatsApp" que vincula identidades; Turnstile.
- **Salida:** lead que entra por link y por IG aparece con su origen y se responde desde el admin.

### F5 · Conexiones de comercio
- Shopify: app propia, espejo del catálogo, normalización, fotos JPEG, verificación en vivo, `fx_rates`, link al carrito (validado) o al producto.
- Odoo VE: conector con lista blanca, cola, caché, identidad, mapa de consultas.
- Sidebar del inbox con pedidos de Odoo y productos vistos de Shopify.
- **Salida:** búsqueda de catálogo con "audifonos", "banda negra" y colores en español devuelve lo correcto; pedido real encontrado por teléfono y por `SCU/SCA` en < 2 s.

### F6 · Agente IA y verticales
- `agent-turn` con Haiku 5.5, tools por vertical, identidad por niveles, salida estructurada, verificadores, traspaso, modo sombra.
- Perfiles versionados por país y marca; KB inicial de las 4 verticales.
- Eval de 300 conversaciones: exactitud de datos 100 % (cero datos inventados), traspaso correcto, tono.
- **Salida:** eval aprobado por Kenex; p95 de latencia dentro del objetivo; cero duplicados en carga.

### F7 · Memorias, clasificación y dreams
- `conversation-close`: clasificación, resumen, indexación; `contact_memory`; ciclo de dreams con cola de aprobación y auditor.
- **Salida:** primer ciclo de dreams aprobado por un supervisor; 100 % de conversaciones cerradas clasificadas.

### F8 · Analítica y costos
- Rollups, tableros (volumen, % IA, primera respuesta, resolución, traspasos y motivos, carga por agente, verticales e intenciones, ventas atribuidas), costo por conversación (Meta + IA + transcripción), exportaciones.
- **Salida:** los tableros cuadran con conteos de control; costo del mes estimado con error < 5 % contra facturas.

### F8b · Campañas y plantillas de WhatsApp
- Constructor de plantillas con validación y vista previa, sincronización de estado y calidad, consentimientos, audiencias, aprobación, worker de envío con control de velocidad, tabla por destinatario, enlace de clics, atribución y costos (§6b).
- Sincronización Shopify → catálogo de Meta solo si se usarán plantillas de catálogo o carrusel de productos.
- **Condición previa:** respuesta escrita de Meta sobre marketing a Venezuela (§6b.0). Si no se permite, el módulo arranca con utility en Venezuela y marketing en Panamá y Colombia.
- **Salida:** campaña piloto a 200 contactos con consentimiento, conciliada contra los totales de Meta y con atribución de respuestas y ventas.

### F9 · Piloto Venezuela
- Migración de los números desde Mercately con ventana de corte; Instagram de ambas marcas; chat links activos.
- Sombra (1 semana) → 10 % → 50 % → 100 % por inbox; revisión diaria de traspasos y reglas.
- **Salida:** 2 semanas al 100 % sin incidentes graves.

### F10 · Expansión por país
- Panamá: Odoo 16 multi-compañía, Shopify Casio PA y Cubitt PA, números e IG, KB y tiempos de entrega locales.
- Colombia y demás, con el mismo procedimiento. Inglés para EE. UU. si aplica.
- **Salida por país:** igual que F9.

---

## 10. Sistema visual
Detalle en `investigacion/04` y prototipo en `prototipo/index.html`.
- DM Sans; fondo gris perla, tarjetas blancas, texto casi negro, índigo propio como acento y violeta solo para lo que hace la IA.
- App densa: filas de 40 px, cabeceras de 11 px, inputs de 36 px, columnas separadas por bordes; modo oscuro propio.
- El chat web público usa el estilo de escaparate completo de cada marca.
- No se copia logo, colores exactos, degradados, fotos ni CSS de Cubitt.

---

## 11. Costos de operación (estimados, a recalcular con datos reales)

| Línea | Venezuela hoy (~8.000 conv/mes) | Todos los países (90.000–120.000 conv/mes) | Fuente |
|---|---|---|---|
| Claude Haiku 5.5 | ≈ US$50/mes | ≈ US$560–750/mes | `investigacion/03` §7.5 |
| AssemblyAI | ≈ US$20/mes | ≈ US$240/mes (rango 120–480) | `investigacion/08` §3.9 |
| Mensajes de Meta | por calcular | por calcular; probablemente la línea mayor | Rate card de Meta vigente |
| Supabase Pro + cómputo, Vercel, Storage | por dimensionar | por dimensionar | — |

---

## 12. Pendientes del cliente
1. Acceso de escritura al repo `SistemasKenex/kenex` y pasarlo a privado.
2. Plan del proyecto de Supabase (Pro para producción).
3. Credenciales de Vercel.
4. Business Verification del portafolio de Meta y estructura de cuentas de WhatsApp por país.
5. Dueño de las WABA actuales en Mercately, contrato y fecha de salida.
6. Números e Instagram por marca y país. Las webs publican +58 424-6123969 (Cubitt) y +58 424-6360154 (Casio): confirmar si son los que hoy están en Mercately y se migran.
6b. Tiendas físicas (`kb/ve/*/tiendas.md`): horarios de las tiendas Casio, teléfono de Sambil La Candelaria (ambas marcas), si alguna tienda hace retiro de pedidos web o recibe garantías.
7. Reducir la app "Cubitt Venezuela" a scopes de lectura (o app solo para Kenex) y credenciales de Casiolandia VE.
8. Quién mantiene los checkouts propios ("checkout-app" de Cubitt y "checkout-casio" en Heroku): ¿aceptan links de carrito, conservan UTM y aplican descuentos de Shopify? Sin UTM no hay atribución de ventas al agente. Permiso para usar el endpoint de tasa del checkout de Casio.
9. Fuente oficial de la tasa (BCV USD o la del checkout).
10. Usuario bot de solo lectura en Odoo Venezuela.
11. Tiempos de entrega por agencia y zona.
12. Políticas para la KB: garantías, devoluciones, envíos, horarios, métodos de pago, tiendas.
13. Horario de atención humana por país y quién atiende los traspasos.
14. Cuenta de AssemblyAI en plan de pago con exclusión de entrenamiento.
15. Nivel y límite de gasto de la cuenta de Anthropic.
16. Responsable del cliente que aprueba el modo autónomo y las reglas de traspaso.

---

## 13. Riesgos

| Riesgo | Mitigación |
|---|---|
| **Meta lista a Venezuela como región sancionada en la Marketing Messages API** y Cloud API deja de enviar marketing el 13-oct-2027: las campañas de marketing a +58 pueden no estar permitidas | Ticket a Meta en F0; portafolio a nombre de Kenex Trading (Panamá); campañas de utility en Venezuela; marketing en otros países; prueba controlada |
| El borrador del manual de procesos de Kenex limita la IA a picos y pide que no parezca automatizada | Aprobación formal del responsable (§12.16), modo sombra, traspaso visible y tono humano |
| Haiku en casos complejos | Eval por vertical, reglas de traspaso conservadoras, garantías siempre a humano |
| Credenciales de Shopify de otro equipo | App propia de Kenex antes de producción |
| Checkout propio sin carrito por link ni UTM | Validar en F0; respaldo con link al producto |
| Datos débiles en Odoo VE (teléfonos, despachos recientes, "Entregado" casi sin uso) | Identidad por niveles, respuestas solo con lo que devuelve la tool |
| Clave de Odoo de un administrador | Usuario bot dedicado; lista blanca de métodos |
| Corte al migrar desde Mercately | Ventana coordinada, número de prueba hasta F8, exportación del historial |
| Repo público | Pasarlo a privado antes del primer commit |
| Crecimiento de datos (23 M mensajes/año) | Particiones, rollups, keyset, sin `count(*)` sobre tablas grandes |
| Cambios fijos de Meta (WABA 2027–28) y Odoo (RPC 2027–28) | Modelo y conectores preparados desde F1 |
| Material de la consultoría confidencial y superposición con el copiloto propuesto en Rower | Alinear con la PM y el cliente |
