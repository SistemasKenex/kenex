# 01 · Agente Pocholin: buenas prácticas y errores a no repetir en Kenex

Investigación de solo lectura, 5-dic-2026. Fuentes: repo `Agente Pocholin` (`main` en `116b235`, 626 commits), carpeta local `Template-Agent-kommo` (`02f35ee`, 13-jul-2026) y la referencia `template/main` que vive dentro del repo de Pocholin (`5f81873`, 20-oct-2026). No se tocó código, base, deploys ni APIs externas. De los `.env` solo se citan nombres de variables.

Rutas abreviadas: `P/` = `C:/Users/gabri/OneDrive/Escritorio/APPS Github/Agente Pocholin/`, `T/` = `.../Template-Agent-kommo/`, `fn/` = `P/supabase/functions/`, `sh/` = `fn/_shared/`.

---

## 0. Resumen ejecutivo

1. **El pipeline está bien pensado y probado en producción:** cola en Postgres, funciones encadenadas que responden 202 y trabajan en `waitUntil`, barrido de pg_cron como red, y reclamos atómicos con `FOR UPDATE SKIP LOCKED` en cada punto donde podía salir una respuesta duplicada. Es el núcleo que conviene heredar.
2. **Casi todo lo valioso nació de un incidente medido:** respuestas triplicadas (0082), WhatsApp duplicado por el reintento de publicación (0098), 2.107 mensajes duplicados por reentregas (CLAUDE.md:115), caída total de la base por una purga sin índice (BITACORA:263) y un lead con 554 mensajes que dejó sin respuesta a todos durante 1 h (BITACORA:240). Kenex debería nacer con esas defensas, no ganarlas a golpes.
3. **Es single-tenant de punta a punta** (singletons, credenciales únicas, un solo Agent y un solo par de Memory Stores, IDs de etapas de Kommo en el código). La plantilla también lo es («un clon = un cliente»). Para Kenex no basta con «agregar `tenant_id`»: hay que rediseñar config, credenciales, memoria y colas.
4. **Acoplamiento a Kommo muy alto:** 121 de 250 archivos de Edge Functions, 109 de 165 migraciones y 146 de 400 archivos del front nombran Kommo. El envío al cliente ni siquiera es directo: se escribe un custom field y se dispara un salesbot. Kenex no puede reutilizar esa capa: necesita adaptadores de canal propios.
5. **Riesgos de seguridad que no hay que copiar:**
   - El agente se declara con **todo** el `agent_toolset_20260401` encendido (`P/web/src/lib/agent-prompt.ts:151`, `default_config: { enabled: true }`), o sea `bash`, `web_fetch` y `web_search` en un agente que lee texto no confiable de clientes.
   - Un **único Memory Store de leads, montado read_write** en cada sesión: el agente puede leer y escribir la ficha de cualquier otro cliente. Lo único que lo impide es una instrucción (`sh/memory-instructions.ts:30`).
   - **`consultar_pedido` no verifica que el pedido sea de quien pregunta**: basta el número de pedido, un email o un teléfono que escribe el propio cliente (`fn/generate-response/index.ts:1106`, `sh/shopify.ts:1255`). En un customer service de pedidos, este es el riesgo central de datos personales.
6. **Deuda técnica visible:** `generate-response` tiene 5.396 líneas y `process-inbound` 2.907. `response-guard.ts` suma 3.253 líneas de verificadores con regex, casi todos específicos del catálogo de calzado. `CLAUDE.md` pesa 185 KB y hay varios archivos «copia byte a byte» entre `web/` y `supabase/`, sostenidos por tests de paridad.
7. **La latencia no sirve tal cual para customer service:** debounce de 45 s más 60 a 80 s de sesión CMA (CLAUDE.md:93-95), o sea respuestas de 1,5 a 2 minutos. Esto hay que medirlo y decidirlo antes de copiar la arquitectura de Managed Agents.
8. **Lo más reutilizable no está en la carpeta de la plantilla, sino en `P/supabase/functions/_shared/`:** la plantilla local está atrasada 205 commits respecto de `template/main`, y Pocholin evolucionó más allá de ambas.

---

## 1. Arquitectura real

### 1.1 Flujo de un mensaje entrante → agente → respuesta → traspaso

```
Cliente (WhatsApp / IG / onlinechat)
   │  el canal lo recibe KOMMO, no el sistema
   ▼
Kommo ──webhook form-urlencoded──► kommo-webhook (PÚBLICA, ?token= en la URL)
   │  responde 200 de inmediato; en waitUntil: valida token, persiste
   │  (3 intentos de 5 s), alerta inbound_dropped si se pierde
   ▼
inbound_queue (pending | processing | done | failed, not_before, attempts,
               processing_failures, waiting_refs, signed)
   │  trigger coalescido (≤1 cada 2 s) + pg_cron cada minuto
   ▼
process-inbound (202 + drainQueue en waitUntil)
   ├─ claim_inbound_batch (SKIP LOCKED + reaper 10 min–24 h)
   ├─ resuelve lead (talk → lead si onlinechat llega sin lead), upsert leads
   ├─ dedupe por messages.kommo_message_id (índice único 0089)
   ├─ adjuntos: audio → Whisper, imagen/documento → descripción; media_status
   ├─ gates que marcan ignored_reason SIN gastar modelo:
   │    backlog_stale · repetido · agent_off · channel:<x> · stage:<id>
   │    traspasado:<asesora> · asesora_activa · perdido_motivo_bloqueado
   │    spam_idioma · rule:<id> · vertical:<slug>
   ├─ clasifica (CLASSIFY_MODEL, structured output): vertical, intent,
   │    urgency, toxicity, requires_human_review
   └─ dispara generate-response en MODO COLA (sin message_id)
   ▼
generate-response (202 inmediato; el agente corre en waitUntil)
   ├─ gates: system_halted, agent_enabled, techo de gasto, cooldown,
   │    máx. respuestas por lead, etapa en vivo, modo acompañante
   ├─ debounce por lead: response_debounce_seconds (45 s por defecto)
   │    de silencio, medido con greatest(created_at, inserted_at)
   ├─ pickLeadBatch: hasta 15 mensajes (MAX_BATCH), ráfaga = 1 respuesta
   ├─ inserta draft pending(generating) → claim_messages_for_draft (SKIP LOCKED);
   │    si otro ya reclamó o entró un mensaje nuevo: borra el draft y aborta
   ├─ sesión CMA nueva por respuesta: Agent + Environment + 2 Memory Stores
   │    (master read_only, leads read_write); stream ANTES de enviar
   ├─ user.message = [CONTEXTO] armado en el código (historial, promos,
   │    horario, aprendizajes, clasificación, mensajes saneados)
   ├─ loop de eventos: custom tools (search_kb, CRM, Shopify, BCV, http)
   │    + ~25 verificadores que piden reescritura EN LA MISMA SESIÓN
   └─ cierre por protocolo: <respuesta>…</respuesta> | <sin_respuesta>motivo</sin_respuesta>
   ▼
drafts: pending → approved → publishing → sent / auto_sent
        (o skipped / failed / rejected)
   ▼
publish-to-kommo (202 + waitUntil)
   ├─ claim_draft_for_publish (lease 10 min, publish_owner)
   ├─ chequeo de último momento: ¿escribió una asesora? → rejected
   ├─ guard final (fuga, voseo, links, catálogo) → blocked_dm = pending
   ├─ PATCH del custom field + mark_draft_publish_sending (write-ahead)
   │    + salesbot (Kommo envía al canal) + fotos de producto
   └─ recover_dead_draft_publishes: con marca nunca reenvía; confirma por /events
   ▼
evaluate-outcomes (graders LLM y automáticos) · dreams-run (nocturno)

TRASPASO A HUMANO (tres caminos):
 a) el agente llama a la tool mover_etapa → etapa de traspaso de Kommo +
    siguienteHumano() (round robin con cursor HANDOFF_RR_CURSOR, asesoras en
    pausa excluidas) + responsable del lead Y del contacto + etiqueta + nota
    + lead_stage_events(is_handoff)
 b) traspaso-vigilante (cron por hora): un modelo relee las conversaciones
    quietas con el mismo criterio del prompt y traspasa las que el agente no pasó
 c) gate de hechos: si un dato no se pudo verificar → «Déjame confirmarte ese
    dato…» y traspaso, o nota + tarea a la asesora
DESPUÉS DEL TRASPASO: «modo acompañante». Si una asesora escribió en las
últimas 24 h, el agente calla (ignored_reason=asesora_activa) y le deja nota
+ tarea; asesoras-vigilante avisa si la clienta espera más de 30 o 60 min.
```

Fuentes: CLAUDE.md:59-116, 157-171, 211-225, 394-417; `fn/generate-response/index.ts:1285` (MAX_BATCH), `:1288` (STALE 8 min), `:2238` (`[CONTEXTO]`), `:2540-2575` (sesión, stream primero), `:2806` (custom tools), `:3780` (debounce), `:3871` (claim), `:5380` (waitUntil); `fn/process-inbound/index.ts:1777-2438` (gates con `ignored_reason`).

### 1.2 Edge Functions (23)

| Función | Qué hace |
|---|---|
| `kommo-webhook` | Única pública sin firma del proveedor: 200 inmediato, valida `?token=` y encola en `inbound_queue`. |
| `process-inbound` | Drena la cola: lead, mensajes, adjuntos, dedupe, gates con `ignored_reason`, clasificación. |
| `generate-response` | Debounce y lote por lead, sesión CMA, tools, verificadores, draft. |
| `publish-to-kommo` | Reserva el draft y lo publica vía custom field + salesbot, con write-ahead y recuperación. |
| `evaluate-outcomes` | Corre graders LLM y automáticos sobre lo enviado; idempotente por `(draft_id, grader_id)`. |
| `follow-up-scan` | Seguimientos automáticos (plantilla o texto libre) con sesión CMA en «modo seguimiento». |
| `stage-timeout-scan` | Mueve a la etapa de seguimiento los leads que llevan N horas sin escribir. |
| `traspaso-vigilante` | Revisa cada hora las conversaciones quietas y traspasa las que tienen interés concreto. |
| `asesoras-vigilante` | Avisa si una clienta de una asesora lleva más de 30 o 60 min sin respuesta (Telegram apagado por defecto). |
| `asesoras-auditor` | Auditoría nocturna de lo que escribieron las asesoras contra los datos oficiales. |
| `etiqueta-atender` | Pone o quita la etiqueta ATENDER en Kommo según quién espera respuesta. |
| `kommo-historial` | Trae de la API de chats de Kommo los mensajes de las asesoras (otro token). |
| `sync-pipelines` | Espejo local de pipelines, etapas y leads de Kommo (recorrido con lease). |
| `dreams-run` | Destila aprendizajes de las conversaciones y reconstruye el digest sin modelo. |
| `dreams-consolidate` | Funde los aprendizajes sueltos en reglas por categoría (lo dispara GitHub Actions). |
| `memoria-auditor` | Cada 15 min contrasta reglas aprendidas y fichas de leads contra las fuentes oficiales. |
| `alerts-scan` | Cada 5 min crea alertas (silencio de ingesta, drafts fallidos, regresión, presupuesto) y las entrega al webhook. |
| `health-scan` | Cada minuto: incidentes de plataforma (webhook caído, token, ingesta muda, cola atascada, registro abierto). |
| `embed` | Embeddings gte-small de 384 dims para la KB (`Supabase.ai`). |
| `metricas-mensuales` | Métricas mes a mes desde Kommo, la base y Shopify. |
| `wa-despachar` | Campañas de plantillas por la WhatsApp Cloud API de Meta, con cupo y freno por fallos. |
| `wa-contactos` | Sincroniza contactos y teléfonos de Kommo para las audiencias. |
| `wa-meta-webhook` | Webhook de Meta con firma `X-Hub-Signature-256` fail-closed (estados de envío y respuestas). |

Todas con `verify_jwt = false` (`P/supabase/config.toml:414-486`) y, salvo los dos webhooks públicos, con el gate `x-internal-secret` (`sh/auth.ts:66`).

### 1.3 Tablas principales

| Grupo | Tablas | Para qué |
|---|---|---|
| Núcleo conversacional | `leads`, `messages`, `drafts`, `inbound_queue` | Lead (espejo del de Kommo), mensajes entrantes (`messages` solo guarda lo que escribe el cliente), respuestas del agente con su máquina de estados, cola de webhooks. |
| Config | `runtime_config` (clave-valor, DB-first/env-fallback, TTL 60 s), `kommo_publish_config` (singleton de switches y gates), `follow_up_config`, `alert_config`, `_app_secrets` | Todo se cambia sin redeploy. |
| Conocimiento | `kb_documents`, `kb_chunks` (pgvector 384d + FTS español), `voice_samples`, `verticals` (categorías con su prompt y reglas consolidadas), `promotions` (promos y «situaciones»), `agent_tools`, `agent_skip_rules` | Lo que el agente consulta o recibe en el contexto. |
| Calidad y costo | `graders`, `outcomes`, `draft_fact_checks`, `usage_events`, `dream_consolidations` | Evaluación, fact-check en modo observe, costo por llamada (base del techo de gasto). |
| Operación | `alerts`, `system_incidents`, `lead_stage_events`, `follow_ups`, `handoff_tag_pools`, `handoff_tag_events`, `traspaso_vigilante_*`, `asesoras_*` | Alertas, incidentes, historial de movimientos y traspasos, seguimientos con reserva. |
| Espejo de Kommo | `kommo_pipelines`, `kommo_stages`, `kommo_mensajes`, `kommo_contactos`, `kommo_usuarios`, `kommo_backfill`, `lead_position_seen`, `lead_move_claims`, `kommo_atender`, `kommo_webhook_auth`, `kommo_credentials` | Todo esto desaparece en Kenex (allí el dueño de los datos es Kenex). |
| Lectura rápida | `lead_inbox_summary` (mantenida por triggers), `inbox_stats_cache`, `analiticas_cache`, `metricas_mensuales` | Inbox paginado en la base; caché porque las consultas en vivo pasaban el `statement_timeout` de 8 s. |
| WhatsApp directo | `wa_config`, `wa_plantillas`, `wa_campanas`, `wa_envios`, `wa_lotes`, `wa_bajas`, `wa_eventos` | Campañas por la Cloud API (salida en lote, no conversación). |

---

## 2. Cómo se invoca a Claude

| Aspecto | Qué hace Pocholin | Evidencia |
|---|---|---|
| Superficie | **Managed Agents** para responder (`generate-response`) y para seguimientos (`follow-up-scan`). **Messages API** directa para clasificador, graders, Dreams, consolidación, auditorías y respuesta a comentarios. | CLAUDE.md:242-253; `fn/dreams-run/index.ts` («Messages API directo, no CMA, porque es un job batch») |
| SDK | `npm:@anthropic-ai/sdk@0.95.1`, siempre a través de `createAnthropicClient`, que envuelve `fetch` para detectar falta de crédito y abrir o cerrar la alerta | `sh/anthropic-client.ts:13-52` |
| Modelo | Defaults del código: `claude-haiku-5-5` en todo. **En producción `runtime_config` tenía `claude-haiku-4-5`** y DB-first gana: el código y lo que corre no coincidían | CLAUDE.md:244; `sh/models.ts:5-7` |
| Effort y thinking | Perfiles por llamada (classify low/4096, grader medium/4096, dreams medium/16000…). Nunca lee `content[0]`; errores tipados para `refusal`, `max_tokens` y respuesta vacía. Sin `temperature` | CLAUDE.md:247 |
| Structured output | Todos los `json_schema` en `sh/llm-schemas.ts` con `additionalProperties:false`; un test rechaza esquemas abiertos | CLAUDE.md:248 |
| Agent y system prompt | El prompt vive en `runtime_config.SYSTEM_PROMPT`. `composeSystem()` le suma un `CORE_SCAFFOLD` y la lista de tools, y `agents.update` sube la versión. El sync compara un hash contra el agente vivo para no pisar ediciones hechas fuera del panel (409 con diff) | CLAUDE.md:298-307, 473-479 |
| Tools del agente | `search_kb`, `mover_etapa`, `actualizar_lead`, `actualizar_contacto`, `buscar_producto`, `ver_categorias`, `catalogo_por_talla`, `consultar_pedido`, `crear_borrador_orden`, `tasa_bcv`, http tools configurables y el toolset nativo `agent_toolset_20260401`. Solo se declaran las tools con su gate encendido (ahorra tokens y evita llamadas alucinadas). Una tool nueva hay que tocarla en 4 sitios | `fn/generate-response/index.ts:479, 873-884`; `P/web/src/lib/agent-prompt.ts:64-96, 151`; CLAUDE.md:437-438 |
| Secretos en tools | Se resuelven en el host, atados a hosts declarados, con un parser único y sin redirects; el probador del panel nunca resuelve secretos guardados | CLAUDE.md:509-517 |
| Armado del contexto | Un único `user.message` con `[CONTEXTO]`: fecha y hora, horario, promos, situaciones, anuncio de origen, clasificación, instrucciones y reglas de la categoría, aprendizajes transversales, digest de Dreams, historial determinista desde `messages` + `drafts` (ya no se lee de la memoria) y los mensajes nuevos como `<turno rol="lead">` saneados | `fn/generate-response/index.ts:2166-2268` |
| Prompt caching | No hay `cache_control` explícito: en CMA el caché es automático (system + tools del Agent). Se registran `cache_creation`/`cache_read` en `usage_events`. El contexto variable (incluido el digest de aprendizajes) va en el mensaje de usuario, que cambia en cada sesión | `sh/usage.ts:24-106`; `fn/generate-response/index.ts:4159` |
| Memoria por lead | Store `leads` read_write con `/<lead_id>/learnings.md`, solo datos duraderos, nunca datos del negocio. El historial salió del store porque era el mayor costo en tokens. Store `master` read_only con dreams y archivo | CLAUDE.md:256-261; `sh/memory-instructions.ts:25-45` |
| Sin duplicados | (1) dedupe del webhook por `kommo_message_id` (índice único 0089); (2) `claim_messages_for_draft` con SKIP LOCKED (0082); (3) borrado del draft si entra un mensaje nuevo antes de llamar al agente (costo cero); (4) reserva de publicación con write-ahead (0098); (5) reserva de seguimiento por lead y paso (0099) | CLAUDE.md:96, 115, 124, 211-225, 497-505 |
| Debounce y agrupación | 45 s de silencio configurables; lote de hasta 15; mensaje idéntico en 15 min = `repetido`; páginas de 200 con salto de leads no atendibles (hasta 4) | CLAUDE.md:95-97; `sh/rafaga.ts`, `sh/debounce-lote.ts` |
| Idempotencia del webhook | 200 primero; `stripOrderMarkers`; `isActionable` fail-open; reintento de upsert ante 23505; `created_at` sellado con la llegada real | `sh/kommo-webhook-handler.ts:135, 259`; CLAUDE.md:109-116 |
| Colas | `inbound_queue` en Postgres + trigger directo + barrido de pg_cron cada minuto; `not_before` con backoff (5/10/30/60/120/180 s); reaper; `processing_failures` separado de `attempts` | CLAUDE.md:113, 163-169 |
| Reintentos | Transitorios (429/529/5xx/red) no consumen intentos; recover de clasificación con tope de 5 fallas de contenido; drafts `generating` de más de 8 min se dan por muertos; el salesbot nunca se reintenta a ciegas | CLAUDE.md:96, 123, 220 |
| Techo de gasto | `MONTHLY_BUDGET_USD` sobre `usage_events`: al 100 % deja de generar, al 110 % deja de clasificar, nunca frena la ingesta; fail-open | CLAUDE.md:228-236 |

**Verificado contra la documentación de Managed Agents** (skill `claude-api`, dic-2026):
- El prompt caching de las sesiones es automático.
- Un Memory Store se monta entero en `/mnt/memory/<store>/`, con hasta 8 stores por sesión. No hay forma de montar solo una ruta: el aislamiento entre clientes se logra con stores separados.
- `agent_toolset_20260401` acepta `configs` por tool (`bash`, `read`, `write`, `edit`, `glob`, `grep`, `web_fetch`, `web_search`) con `enabled` y `permission_policy`. La guía recomienda empezar con las web tools apagadas.
- Las sesiones cobran tiempo de ejecución además de los tokens y conservan el historial hasta que se borra.

---

## 3. Guardrails

| Guardrail | Cómo está resuelto | Juicio para Kenex |
|---|---|---|
| **stop_ai / apagado** | Cuatro niveles: `system_halted` (corta todo gasto de IA, consulta aparte y fail-open), `agent_enabled`, `publishing_enabled` (modo shadow) y `bypass_review`. Además `leads.agent_off` por lead | Copiar la jerarquía. En Kenex: por tenant, por canal y por conversación (`stop_ai` en la conversación al tomarla un humano) |
| **Traspaso** | Tool `mover_etapa` + round robin con asesoras en pausa (`sh/handoff-rotation-core.ts`) + vigilante horario + gate de hechos + modo acompañante (el agente calla 24 h tras un mensaje de asesora) + chequeo de último momento antes de publicar | La idea es excelente; la implementación vive en etapas y usuarios de Kommo. En Kenex: estado propio de la conversación (`bot`, `pending_human`, `human`, `closed`), asignación atómica en la base y SLA |
| **Horario** | `sh/business-hours.ts` por día ISO y zona (default `America/Caracas`); la línea de horario del contexto prohíbe prometer «el lunes» | Reutilizable casi tal cual; la zona debe ser del tenant |
| **Datos personales** | Texto del cliente saneado antes de cualquier prompt (`sh/untrusted.ts:49-70, 165`); alertas y errores sin texto del cliente; Dreams semanal anonimiza; la memoria del lead no guarda datos del negocio; captura determinista del teléfono +58 | **Hueco:** `consultar_pedido` sin verificar la propiedad del pedido; un store de leads compartido read_write; sin política de retención ni de borrado de `messages` (CLAUDE.md:154, a propósito) |
| **Alucinaciones** | «Shopify es la fuente de la verdad»: ningún prompt, dream ni chunk describe productos (CLAUDE.md:127-150). Verificadores deterministas (precio sin respaldo, talla sin respaldo, handle inexistente, links ajenos, «ya te pasé» sin envío, hechos de la tienda) con reescritura en la misma sesión y, si persiste, recorte o respuesta segura con traspaso (CLAUDE.md:420-426). Fact-checker LLM en modo observe | El principio es la mejor práctica del repo. Para pedidos: todo número de pedido, estado, fecha o tracking del texto debe aparecer en el resultado de una tool de ese turno. No copiar los 3.253 líneas de regex de calzado |
| **Protocolo de salida** | `<respuesta>` / `<sin_respuesta>`, parser fail-closed contra confusables, un rescate nunca se auto-envía, tope de 2 «no responder» seguidos (CLAUDE.md:196-209) | Copiar tal cual (`sh/agent-output.ts`) |
| **Fuga interna** | `writeClientText` es el único camino hacia el cliente y pasa por `detectInternalLeak` (`sh/outbound.ts:95`, `sh/response-guard.ts:86`); un test AST falla si aparece otro camino | Copiar el patrón: un solo `sendToCustomer()` por adaptador, vigilado por test |
| **KB** | `search_kb` híbrido (vector 0.7 + FTS 0.3). La KB guarda solo lo que la tienda no sabe. Editar `raw_text` no re-embebe (gotcha, CLAUDE.md:443). Dreams nunca fija datos de negocio y `memoria-auditor` descarta reglas que chocan con las fuentes oficiales | Copiar la regla «los aprendizajes son conducta, no datos» |
| **Prompt injection** | Turnos de una línea con el rol en un atributo, escape de `<`/`>`, NFKC, sin bidi ni surrogates; avisos distintos para conversación y evaluación; las referencias del grader se declaran material sin autoridad | Copiar `untrusted.ts` + `text-safe.ts` |
| **Costo** | Techo mensual, cooldown por lead, máximo de respuestas, tope de skips, tope de recover, techo de dreams | Copiar, por tenant. Valorar también los presupuestos por sesión de Managed Agents |

---

## 4. Observabilidad

- **Incidentes de plataforma** (`system_incidents` + `health-scan` cada minuto): a lo sumo uno abierto por tipo (índice único parcial), se cierran solos con evidencia y un humano solo puede silenciarlos 1 h (CLAUDE.md:282-296). Detección inmediata en el catch de cada llamada a Anthropic (`sh/incidents.ts:57, 131`). Nacieron de un apagón de ~24 h con todo «en verde».
- **Alertas** (`alerts` + `alerts-scan`): registro único de tipos con severidad y si notifican (`sh/alert-kinds.ts`); entrega atómica al webhook con rate limit, dedupe y agregación anti-inundación (CLAUDE.md:492-526). Telegram a los grupos de Boosty (`sh/telegram.ts`).
- **Vigilante externo** en GitHub Actions cada 5 min (`P/.github/workflows/vigilante.yml`, `P/scripts/vigilante.mjs`): existe porque el 2-nov la base se cayó y se llevó consigo al monitoreo interno. GitHub apaga los workflows programados tras 60 días sin actividad.
- **Trazabilidad por mensaje:** `ignored_reason`, `media_status`/`media_error`, `classification.error` con prefijos (`recover:`, `budget:`), `agent_metadata` del draft (`session_id`, `guard_history`, `fact_guard`, `no_reply_reason`, `cancel_reason`), `lead_stage_events` con actor y resultado del traspaso, y `sent_media`.
- **Calidad:** graders por draft con reintento de errores; regresión 24 h vs 7 días comparando solo el mismo juez (CLAUDE.md:249-251); `draft_fact_checks`; auditorías nocturnas (`memoria-auditor`, `asesoras-auditor`, `traspaso-vigilante`).
- **Costo:** `usage_events` por llamada, con modelo real, caché y llamadas fallidas (que también se cobran).
- **Documentación operativa:** `P/docs/RUNBOOK.md` (diagnóstico por síntoma) y `P/docs/BITACORA.md` (qué se rompió, por qué y qué regla quedó). Respaldos antes de cada cambio de prompt o de datos en `P/docs/respaldos/`.
- **Tests:**
  - 113 tests Deno en `_shared/` y 41 del front.
  - 32 archivos en `P/supabase/tests/` (SQL de RLS, privilegios, reclamos y concurrencia con N sesiones reales).
  - `npm run verify:sql` (`P/scripts/verify-sql.sh`) levanta un Postgres de Supabase efímero en Docker, aplica todas las migraciones **dos veces** como `postgres` (prueba que son idempotentes) y exige al menos un `ok:` por archivo.
  - Guardias AST que hacen fallar el build: `gate-coverage`, `outbound-parity`, `api-body-guard`, `config-access`, `alert-kinds`, `tuteo-guard`, `rls_coverage`, `rls_initplan` y `check-scopes`.
- **Hueco reconocido:** «los logs de una Edge Function no son consultables» (CLAUDE.md:110). Todo lo importante se persiste en tablas porque no hay logs estructurados ni trazas.

---

## 5. Qué haríamos igual, distinto y qué se reutiliza

### 5.1 Igual (heredar como principio, y en varios casos como código)

1. Webhook que responde 200 primero y persiste en segundo plano; cola en Postgres; barrido de cron como red; `waitUntil` para todo lo lento.
2. Reclamos atómicos con `SKIP LOCKED` en cada transición que envía algo; estado `publishing` con dueño, lease y write-ahead. **«Preferimos un mensaje que quizás no llegó, con alerta, a uno duplicado»** (CLAUDE.md:218).
3. Debounce y lote por conversación, deduplicación de ráfagas y orden de llegada sellado en el webhook.
4. `ignored_reason` explícito en cada mensaje que no se responde: el «¿por qué no contestó?» se resuelve con una consulta.
5. Protocolo `<respuesta>`/`<sin_respuesta>` con parser fail-closed y un solo camino de salida hacia el cliente.
6. Texto no confiable saneado en un único módulo; recortes por grafema (un surrogate suelto tumba la request entera).
7. Datos vivos desde el sistema fuente (Shopify u Odoo) y verificadores deterministas que contrastan la respuesta con lo que devolvieron las tools en ese turno.
8. Jerarquía de apagado (`system_halted` → agente → publicación → conversación) y modo shadow para salir a producción.
9. Incidentes que se cierran solos y no se pueden descartar, vigilante externo, registro tipado de alertas y techo de gasto fail-open.
10. Migraciones idempotentes probadas dos veces en Postgres efímero; RLS desde el día 1 con la tabla clasificada en `rls_coverage`; `anon` sin privilegios; policies con `(select auth.uid())` (InitPlan, CLAUDE.md:357).
11. Historial determinista en el contexto (no en la memoria del agente) y memoria por cliente solo para datos duraderos.
12. Dreams como conducta, nunca como datos, con auditor contra las fuentes oficiales.
13. `PostgREST max_rows` = 1000 silencioso: paginar con keyset (`sh/keyset-pages.ts`, CLAUDE.md:577).
14. Bitácora y runbook vivos.

### 5.2 Distinto

**Acoplamiento a Kommo (eliminar)**
- En Pocholin el canal llega «prestado»: el texto de las asesoras no llegaba a la base (hubo que construir `kommo-historial` con otro token), la etapa en cache se atrasa y obliga a releer en vivo (CLAUDE.md:436), el envío pasa por custom field + salesbot y la confirmación de entrega es inferida por `/events`.
- En Kenex el inbox **es** la fuente de verdad: `conversations`, `messages` en ambas direcciones (bot, humano y cliente en una sola tabla con `author_type`), asignación y estado propios.
- Adaptadores por canal: WhatsApp Cloud API (ventana de 24 h, plantillas fuera de ella), Instagram Messaging (también con ventana; verificar las reglas vigentes de etiquetas humanas) y chat web (Supabase Realtime o websocket propio). Estados de entrega reales por webhook (`wamid` → `sent/delivered/read/failed`), como ya hace `wa-meta-webhook`.

**Superficie del agente (cerrar)**
- Si se usa Managed Agents: `configs` con `bash`, `web_fetch` y `web_search` apagados (hoy todo encendido, `P/web/src/lib/agent-prompt.ts:151`). Verificar el `networking` del environment, que no está en el repo porque se aprovisionó con el wizard ya borrado.
- Memoria por cliente fuera del store compartido: en Postgres, inyectada en el contexto (Pocholin ya sacó el historial del store por costo). El store queda por tenant y read_only para conocimiento y aprendizajes. Alternativa: un store por cliente final; verificar el costo y los límites antes de elegirla.

**Consulta de pedidos (rediseñar)**
- Ningún dato de pedido sin verificar la identidad: el teléfono del canal WhatsApp coincide con el del pedido, o email + código.
- Respuestas con datos mínimos.
- Auditoría de cada consulta (quién, qué pedido, resultado).

**Latencia y superficie Claude (decidir con un spike)**
- Pocholin tarda debounce + 60-80 s por respuesta.
- Comparar con datos dos opciones para el camino caliente: (a) Managed Agents con toolset recortado, o (b) Messages API con loop propio en la Edge Function, prompt caching explícito y tools propias (Shopify, Odoo, KB, handoff).
- La skill recomienda Managed Agents por defecto para agentes; el costo de runtime de sesión, la latencia y no ser elegible para ZDR son los criterios que pueden inclinar hacia (b).
- Debounce más corto y configurable por canal (en el chat web se esperan segundos, no 45 s).

**Código y documentación**
- Partir los monolitos (`generate-response` 5.396 líneas, `process-inbound` 2.907, `response-guard` 3.253) en módulos por responsabilidad: `context/`, `tools/`, `guards/`, `channels/`, `handoff/`.
- Paquete compartido en un monorepo en lugar de archivos «copia byte a byte» entre `web/` y `supabase/` con tests de paridad (`draft-text`, `text-safe`, `ai-pricing`, `http-tool-keys`, `handoff-rotation-core`…).
- `CLAUDE.md` corto con invariantes, más ADRs por decisión (185 KB no se leen enteros en una sesión).

**Config**
- `runtime_config` clave-valor con texto plano y sin tipos hizo posible el «código dice Haiku 5.5, producción corre Haiku 4.5» (CLAUDE.md:244).
- En Kenex: config tipada por tenant (columnas o JSON con esquema), con versión y auditoría.
- Secretos por tenant cifrados con una clave fuera de la base (Pocholin difirió el cifrado porque la clave viviría en la misma base, CLAUDE.md:545; con varios clientes el radio de daño ya no lo justifica).

**Deploy**
- Pocholin despliega todo a mano desde sesiones de Claude, con migraciones por Management API y orden de deploy documentado en prosa.
- Kenex: CI con `verify` obligatorio, entorno de staging, migraciones con `supabase db push` o equivalente desde CI y funciones desplegadas por pipeline.
- Lección de la bitácora: «una sesión redesplegó un process-inbound viejo» (BITACORA:473+).

**Colas**
- `inbound_queue` causó dos incidentes graves: la purga sin índice que tumbó la base (BITACORA:263) y el `statement timeout` con la cola inflada (RUNBOOK:86).
- Evaluar Supabase Queues (pgmq) o, como mínimo, nacer con índices parciales por estado, retención y la regla «nunca `count` sobre tablas que crecen sin techo» (CLAUDE.md:293).

**Gotchas de Windows a dejar resueltos desde el día 1**
- `.gitattributes` con `eol=lf`: con CRLF el hash del scaffold no coincide con el del panel y dos tests fallan (CLAUDE.md:449).
- `MSYS_NO_PATHCONV=1` en Git Bash para `verify:sql`.
- SQL por stdin y no por argv, porque argv daña las tildes (memoria del proyecto).
- No dejar que `deno` cree `node_modules` automáticamente: rompe el `node_modules` del front.

### 5.3 Plantilla `Template-Agent-kommo`: qué se reutiliza

**Advertencia:** la carpeta local está en `02f35ee` (13-jul-2026, 192 commits), con Next 14, Sonnet 4.6, `conversation.md` en memoria y RLS «authenticated = todo». La versión actual es `template/main` (`5f81873`, 20-oct-2026, 397 commits), visible en `git log template/main` dentro del repo de Pocholin. Y Pocholin ya superó a ambas en seguridad y robustez. **No copiar de la carpeta local.**

| Reutilizable tal cual | Con adaptación | No aplica a Kenex |
|---|---|---|
| `T/EMBED-SETUP-PROMPT.md`: dejar el panel de Kenex embebible y con auto-login en el Boosty Hub (CSP `frame-ancestors`, cookies CHIPS) | `T/agent/system-prompt.example.md`: estructura (voz, flujo antes de redactar, formato de salida, reglas), quitando la lectura de `/dreams/` y `conversation.md`, que Pocholin ya descartó | Wizards `/first-run` y `/setup` y el codegen que embebe migraciones (provisioner por cliente; Pocholin los eliminó; en multi-tenant hay un solo deploy) |
| Desde Pocholin, no desde la plantilla: `sh/untrusted.ts`, `sh/text-safe.ts`, `sh/agent-output.ts`, `sh/auth.ts` (gate interno), `sh/keyset-pages.ts`, `sh/llm.ts` + `sh/llm-schemas.ts`, `sh/alert-kinds.ts`, `sh/keep-alive.ts`, `scripts/verify-sql.sh` y los tests SQL genéricos (`rls_coverage`, `function_execute`, `rls_initplan`) | `sh/business-hours.ts`, `sh/budget.ts`, `sh/usage.ts` + `ai-pricing.ts`, `sh/draft-publish.ts` (claim + write-ahead, cambiando Kommo por adaptador de canal), `sh/incidents.ts` + `health-scan`, `sh/whatsapp-meta.ts` + `wa-meta-webhook` (firma de Meta), `sh/shopify.ts` (consultas con verificación de propiedad agregada), Dreams, graders y `memoria-auditor` | `kommo-*`, `publish-to-kommo`, `sync-pipelines`, `stage-timeout-scan`, `etiqueta-atender`, campos y salesbots, `agent/from-n8n.md` |
| `T/SETUP-WITH-CLAUDE.md` como formato (fases con preguntas, acciones y checkpoint) para el onboarding de un tenant | Dashboard Next.js: inbox paginado en la base (`lead_inbox_summary` + RPC keyset), roles por alcance en `app_metadata`, `check-scopes`, `readJson`/`readForm` con zod | Modelo de verticales de venta y seguimientos de plantilla tal como están (útiles como idea, no como esquema) |

---

## 6. Multi-tenant

### 6.1 Pocholin es single-tenant: evidencia

- `README.md`: «Proyecto de un solo cliente. No es un template». La plantilla dice «single-tenant: un clon = un cliente» (`T/CLAUDE.md`).
- Singletons: `kommo_publish_config` con `is_active=true` (CLAUDE.md:99); índice único `kommo_credentials_one_active` (`P/supabase/migrations/0001_init.sql`); `verticals.slug` único global.
- Shopify con token de app personalizada «single-tenant → NO OAuth» (`0029_shopify_tools.sql:5`).
- Un solo `ANTHROPIC_AGENT_ID`, `ANTHROPIC_ENVIRONMENT_ID` y un par de Memory Stores (`fn/generate-response/index.ts:4007-4008`).
- Valores del cliente en el código: `pocholin.shop` (`fn/generate-response/index.ts:2584`), `DEFAULT_TIMEZONE = "America/Caracas"`, IDs de etapas y pipelines de Kommo en reglas (CLAUDE.md:414, 448), tuteo venezolano vigilado por test.
- Ninguna tabla tiene `tenant_id`; RLS por alcance de usuario, no por organización.
- La WABA de Pocholin usa un `override_callback_uri` propio para no mezclarse con otros clientes de la misma app de Meta (`fn/wa-meta-webhook/index.ts`, encabezado).

### 6.2 Qué cambiar para servir a varias marcas

1. **Modelo de datos:** `tenants` → `brands` (una empresa con varias marcas) → `channel_accounts` (WABA + `phone_number_id`, cuenta de IG, widget web), `integrations` (Shopify, Odoo, con credencial cifrada y estado), `agents` (configuración versionada por marca). `tenant_id` (y `brand_id` donde aplique) **NOT NULL** en todas las tablas operativas, con índices compuestos que lo encabecen.
2. **RLS por pertenencia:** claim del tenant en el JWT (`app_metadata.tenant_ids` o tabla `memberships` leída en InitPlan) más el alcance por rol. Test de cobertura que falle si una tabla nueva no filtra por tenant. Las Edge Functions con service role filtran explícitamente por tenant, y conviene un helper obligatorio vigilado por test, como hace `gate-coverage`.
3. **Ruteo de webhooks:** un endpoint por proveedor; el tenant sale del identificador del payload (`phone_number_id`, IG account id, `site_key` del widget), nunca del cuerpo libre. Firma de Meta validada antes de encolar. Dedupe con un índice único `(channel_account_id, provider_message_id)`.
4. **Equidad en la cola:** el incidente de la ráfaga (un lead bloqueó a todos durante 1 h) en multi-tenant se convierte en «un tenant bloquea a todos». Hace falta reclamo por tenant (round robin o cupo por corrida), límites de tasa por tenant y por conversación, y un techo de gasto por tenant.
5. **Claude por tenant:** un Agent por marca (system y tools versionados) o un loop propio con system por request. Memoria: store por tenant como mínimo; nunca un store de clientes finales compartido entre tenants. `usage_events` con `tenant_id` para facturar. Decidir si cada tenant usa su API key (aislamiento de costo y crédito) o la de Boosty con prorrateo.
6. **Integraciones:**
   - Shopify: app con OAuth por tienda en lugar del token de app personalizada por tienda (verificar el modelo de distribución vigente de Shopify).
   - Odoo: URL, base, usuario y API key por tenant; solo lectura de pedidos y clientes; timeouts y caché por tenant.
   - Las tools resuelven credenciales por `brand_id` en el host, nunca en el prompt.
7. **Config tipada por tenant** (horario, zona horaria, idioma y registro, debounce por canal, reglas de traspaso, plantillas de WhatsApp) en lugar de `runtime_config` global con caché de 60 s por instancia.
8. **Observabilidad por tenant:** incidentes y alertas con `tenant_id`, enrutadas a destinos por tenant más un canal global de Boosty; `health-scan` por `channel_account` (token de Meta vencido, número con calidad baja, webhook sin tráfico).
9. **Humanos:** `human_agents` por tenant con presencia y turnos (la «asesora en pausa» de Pocholin como dato de primera clase), asignación round robin atómica en la base, SLA y vigilante de espera.
10. **Retención y borrado por tenant:** política de purga, exportación y borrado de un cliente final (incluida la memoria; los Memory Stores tienen redacción de versiones para PII).

---

## 7. Flancos abiertos y verificaciones pendientes

- **Environment de Pocholin:** el `networking` del environment de Managed Agents no está en el repo; no se pudo verificar si las web tools pueden salir a internet.
- **Gate de `consultar_pedido`:** no se sabe si está encendido en producción (vive en `kommo_publish_config`, en la base, que no se consultó). Si lo está, el riesgo de exposición de pedidos es actual en Pocholin, no solo una lección para Kenex.
- **Costo real por respuesta:** Pocholin tiene `usage_events` con todo lo necesario. Antes de elegir la superficie de Claude para Kenex conviene medir costo y latencia p50/p90 por respuesta con datos de Pocholin (consulta de solo lectura que requiere autorización).
- **Plantilla:** la carpeta local está desactualizada; si Kenex se apoya en ella, primero hay que decidir si se toma `template/main` o directamente los módulos de Pocholin.

## Anexo · Variables de entorno (solo nombres)

- `P/.env.example`: `NEXT_PUBLIC_APP_URL`, `KOMMO_WEBHOOK_SECRET`.
- `P/.env.local` (gitignored): `NETLIFY_ACCESS_TOKEN`, `NETLIFY_AUTH_TOKEN`, `NETLIFY_SITE_ID`, `OPENAI_API_KEY`, `PROJECT_ANTHROPIC_KEY`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `SHOPIFY_SHOP_DOMAIN`, `SUPABASE_SECRET_KEY`, `SUPABASE_PROJECT_REF`, `KOMMO_CHATS_TOKEN`.
- Irreducibles del host: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. Todo lo demás vive en `runtime_config` (en Pocholin, en texto plano y legible solo por `service_role`).
