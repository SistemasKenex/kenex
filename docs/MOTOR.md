# Kenex · Motor del agente (equipo motor)

Qué hace el motor, cómo está armado, qué reglas aplica en código y cómo se despliega y se prueba. Código en `supabase/functions/`, migraciones `supabase/migrations/0100–0199`.

## 1. Flujo de un mensaje

```
cliente ─► webchat (start/send/poll)            meta-webhook (WhatsApp/Instagram)
              │ motor_webchat_send                 │ firma X-Hub-Signature-256 → webhook_events (write-ahead) → 200
              ▼                                    ▼ (después de responder)  processMetaBody → motor_ingest
           motor_ingest: dedupe propio (kenex_motor.inbound_events) → messages → agent_due_at = now()+debounce
              │
              ├─ webchat: despierta agent-turn al cerrar el debounce (2 s)
              └─ pg_cron cada 10 s: motor_sweep → pg_net → agent-turn (secreto desde Vault)
                                   │
agent-turn: motor_claim (due, sin lock, handled_by='ai', no pausada; FOR UPDATE SKIP LOCKED; lock 120 s)
            → motor_context (conversación, historial, mensajes nuevos, identidad, perfil, interruptores)
            → interruptores (global / país / bandeja) → si están apagados, traspaso a personas
            → HaikuAgentEngine.runTurn (tools + verificadores)
            → motor_save_turn (UNA transacción): ai_runs, tool_calls, order_lookups, respuestas
              (webchat = entregado; WA/IG = outbox write-ahead), handoffs + nota privada + assign_conversation,
              move_stage (actor 'ai'), estado de identidad. Si llegaron mensajes durante el turno, queda due otra vez.
            → flushOutbox (WA/IG cuando haya token)
```

- **Cero duplicados:** el índice único de `messages` incluye `created_at`, así que no deduplica; el motor deduplica antes de insertar con `kenex_motor.inbound_events (source, external_key)` (webchat: `client_msg_id` por sesión; WhatsApp: `wamid`; Instagram: `mid`).
- **Un turno a la vez por conversación:** `agent_lock_until` + `SKIP LOCKED`. Mensajes seguidos dentro del debounce = un solo turno.
- **El humano manda:** si un asesor toma la conversación mientras la IA piensa, `motor_save_turn` no envía nada (`guard_flags: human_took_over`). Con `handled_by='human'` o `ai_paused=true` la IA no corre.
- **Errores:** fallo técnico = no se envía nada; se reintenta a los 20 s; al 3.er fallo seguido, traspaso `error_sistema`.

## 2. Edge Functions

| Función | Auth | Qué hace |
|---|---|---|
| `webchat` | pública (`--no-verify-jwt`), rate limit por IP y sesión | `start {slug,name?,phone?}` → `{session_token, conversation_id, welcome, brand, title}` · `send {session_token, client_msg_id, text}` → `{message, duplicate}` · `poll {session_token, after}` → `{messages[], typing}`. 401 sesión inexistente, 410 vencida (30 días sin uso). Fichas: `kind='product_card'`, `payload {title, subtitle, image_url, price_usd, compare_at_usd, bs_ref {amount, rate, validOn, source}, bs_label ("Bs X a tasa BCV del dd/mm/aaaa" o null), url, color, available, low_stock, specs}`. |
| `agent-turn` | header `x-kenex-secret` (`--no-verify-jwt`) | Reclama y corre turnos; en barridos procesa webhooks pendientes y la outbox. |
| `send-message` | JWT del usuario (RLS) | Asesor escribe: webchat = insertar; WA/IG = insertar + outbox + Graph API; sin token de Meta → 409 con mensaje claro. Idempotente por `client_msg_id`. |
| `meta-webhook` | firma de Meta (`--no-verify-jwt`) | GET verificación (`META_VERIFY_TOKEN`); POST firma con `META_APP_SECRET`, guarda crudo, 200 inmediato, procesa después. Notas de voz: descarga del medio + AssemblyAI. Sin esos secretos responde 503. |
| `catalog-sync` | secreto interno o JWT admin/supervisor | Espejo completo Shopify (solo lectura) → `catalog_products/variants`; lo que no aparece queda `REMOVED`. Cron diario 03:00 Caracas. |
| `commerce-lookup` | JWT (RLS sobre el contacto) | Ficha del contacto: pedidos de Odoo (solo lectura) por `odoo_partner_id`, teléfono o `order_refs` de la conversación. |

## 3. El agente (`_shared/agent/`)

- Modelo `claude-haiku-5-5`, SDK oficial `npm:@anthropic-ai/sdk`, pensamiento adaptativo con `effort` (perfil, por defecto `low`), salida estructurada (`output_config.format`, JSON schema) y caché del prefijo (tools + system base + bloque de marca + perfil; breakpoint explícito en el último bloque de system y caché automática del tramo del turno).
- Bucle de herramientas: máximo 4 rondas, herramientas en paralelo (las que cambian identidad van primero y en serie); la última llamada prohíbe herramientas.
- Herramientas: `catalog_search`, `catalog_product`, `catalog_cart_link`, `odoo_identify`, `odoo_orders`, `odoo_order_by_ref`, `odoo_dispatch`, `odoo_invoice_status`, `odoo_warranty`, `kb_search`, `kb_send_asset`, `request_identity`, `handoff_to_human`, `set_stage`. Descripciones en español (el cliente, la KB y el catálogo están en español).
- Las fichas las arma el motor con datos de la herramienta de ese turno, con verificación en vivo en Shopify (precio y stock), imagen JPEG (`format=pjpg`) y link con UTM `utm_source=kenex&utm_medium=chat&utm_content={conversation_id}`.
- Prompt base versionado en código (`prompt.ts`, `PROMPT_VERSION`). Lo editable por tienda vive en `ai_profiles`: `system_prompt` (indicaciones extra), `settings.persona_name` (Nova), `settings.effort`, `settings.kb_digest`, `settings.human_hours`, `settings.learned_rules`.
- Voz: Nova tutea, se presenta como asistente virtual de Cubitt / Casio Store y nunca lo niega. El saludo del primer mensaje y la minúscula tras coma se aseguran en código (`polishReply`, después de los verificadores; no agrega datos).

### Reglas de identidad (en código, no en el prompt)
- Nivel 0: no se consulta Odoo por un pedido (no hay oráculo de existencia); la herramienta devuelve "pide número de pedido + últimos 4 de la cédula".
- Nivel 1 (solo WhatsApp: número verificado por Meta que coincide con un único contacto): estado, agencia y guía de SUS pedidos. Sin montos ni facturas.
- Nivel 2 (pedido + últimos 4 de cédula/RIF del titular): montos y facturación de ese pedido. Obligatorio en web e Instagram. 2 intentos fallidos → traspaso `identidad_no_verificada`; 3 → bloqueado.
- La cédula nunca se devuelve ni se registra (en `tool_calls.args` queda `****`).

### Verificadores deterministas (antes de enviar)
Montos, links, códigos/guías, fechas y estados deben salir de herramientas del turno; sin correos, teléfonos o cédulas que no estén en la evidencia; sin códigos de descuento; sin nombres de sistemas internos; sin admitir culpa ni darle la razón a un reclamo ("tienes razón", "fue un error nuestro", "lamentamos el mal servicio", disculpas por fallas…); sin "voy a buscar" sin haber llamado una herramienta; largo por canal (WA/IG 900, web 1.200). Falla → una reescritura con los motivos; falla otra vez → mensaje seguro ("Déjame confirmar ese dato con una persona del equipo…") + traspaso `verificador_bloqueo`. Salida vacía o inválida → un reintento con herramientas; refusal → traspaso.

### Traspasos
`handoff_to_human` o `handoff.needed` en la salida → `handoffs` + nota privada con el resumen para el asesor + cola por vertical (garantía → "VE · Garantías") + `assign_conversation(id, 'ai_handoff')` (asignado o en cola; `handled_by='human'`).

## 4. Interruptores (kill switches)
- `settings.ai_global_enabled = false` → toda la IA apagada.
- `countries.ai_enabled = false` → país apagado.
- `inboxes.ai_mode`: `off` (personas), `shadow` (la IA corre y deja su respuesta como nota privada "Sugerencia de la IA"), `auto`.
- Por conversación: `ai_paused = true` o `handled_by = 'human'`.
- Cron: `select cron.unschedule('kenex-motor-sweep');` detiene el barrido.

## 5. Base de datos del motor (0100–0106)
- Esquema privado `kenex_motor`: `conversation_state` (identidad, fallos), `inbound_events` (dedupe), `outbox`, `webhook_events`, `rate_limits`.
- RPC (solo `service_role`): `motor_webchat_start/session/send/poll`, `motor_ingest`, `motor_claim`, `motor_context`, `motor_save_turn`, `motor_release`, `motor_outbox_claim/done/enqueue`, `motor_webhook_store/pending/done`, `motor_catalog_upsert/finish`, `motor_rate_hit`, `motor_call`, `motor_sweep`.
- Cron: `kenex-motor-sweep` (10 s) y `kenex-catalog-sync` (07:00 UTC). El secreto `kenex_internal_secret` está en Vault (nunca en SQL versionado).
- `ai_profiles` v1 para VE/cubitt y VE/casio.
- Tasa en Bs (0106): `motor_context.fx` = `motor_fx_rate(país)` = `current_fx_rate` del equipo FX (la vigente: mayor fecha valor ≤ hoy). Con `settings.fx_use_next_when_published = true` usaría la próxima apenas se publica; Gabriel decidió `false` (la tasa espera su fecha valor). Tasa con más de 4 días → sin Bs, solo USD. Texto y ficha: "Bs 70.896,62 a tasa BCV del 04/12/2026" (`ref_bs_texto` en las herramientas, `bs_label` en la ficha y en el pie de WhatsApp/Instagram).
- `motor_call` (0105) manda también `Authorization: Bearer` con la clave anon guardada en Vault (`kenex_gateway_jwt`): catalog-sync, send-message y commerce-lookup se despliegan con verificación de JWT y el cron nocturno recibía 401 sin ella. La función sigue exigiendo `x-kenex-secret`.

## 6. Desplegar

```
python -I scripts/migrate.py --to 0199
# secretos (archivo temporal, se borra después; nunca los *_PIPELINE_*):
npx supabase secrets set --project-ref pfmorgdfdalskqetysax --env-file <tmp>
#   ANTHROPIC_API_KEY ODOO_URL ODOO_DB ODOO_USER ODOO_API_KEY SHOPIFY_CUBITT_VE_SHOP/CLIENT_ID/CLIENT_SECRET
#   SHOPIFY_CASIO_VE_SHOP/CLIENT_ID/CLIENT_SECRET ASSEMBLYAI_API_KEY KENEX_INTERNAL_SECRET
#   (cuando lleguen: META_APP_SECRET META_VERIFY_TOKEN y el token de cada canal con el nombre de channel_accounts.token_secret_name)
npx supabase functions deploy webchat agent-turn meta-webhook --no-verify-jwt --project-ref pfmorgdfdalskqetysax
npx supabase functions deploy send-message commerce-lookup catalog-sync --project-ref pfmorgdfdalskqetysax
```
El CLI pide confirmación explícita para tocar producción (`--yes`): la da una persona.

## 7. Probar

```
cd supabase/functions && DENO_NO_PACKAGE_JSON=1 deno test -A _shared/     # 23 pruebas unitarias (sin red)
```
Pruebas reales (scripts fuera del repo, en el scratchpad de la sesión): conectores (Odoo, Shopify, AssemblyAI), humo del agente con 7 turnos y punta a punta por el chat web (local contra la base real o contra lo desplegado). Los datos de prueba quedan con `contacts.attrs.test = true` y la etiqueta `test` en la conversación.

### Resultados reales en producción (5-dic-2026, funciones desplegadas)
| Escenario | Resultado |
|---|---|
| Saludo, venta Cubitt con ficha y link de carrito, Casio "g-shock para nadar" | Fichas con precio y stock verificados en vivo, link de carrito con UTM |
| Pedido sin verificar → con últimos 4 | Pide los 4 dígitos; con nivel 2 da estado, agencia (Yummy) y guía |
| Garantía "no carga" → reclamo | 1.er mensaje: pasos de la KB y pregunta si funcionó; reclamo: traspaso `garantia_reclamo` a "VE · Garantías", sin aprobar ni rechazar |
| Pide persona (sin asesor elegible) / venta al mayor (asesor en turno) | En cola (eligible 0) / asignado (eligible 1) |
| Cliente molesto e insultando | Tono calmado, sin admitir culpa, pide datos, traspaso `enojo_reclamo` |
| Mensajes rápidos + reenvío | 3 entrantes, 1 solo turno de IA, duplicado detectado |
| Humano toma la conversación | La IA no responde; send-message (JWT del asesor) 200 y el mensaje aparece en el chat |
| Barrido pg_cron 10 s | Mensaje ingerido sin despertar a agent-turn: respondido por el barrido en 15,6 s; 149 corridas del cron en 1 h, 0 fallidas |
| Métricas (13 ai_runs) | Motor p50 5,0 s / p95 9,0 s; percibida (con debounce 2 s) p50 7,6 s / p95 12,2 s; costo medio USD 0,00075 por turno |
| catalog-sync desplegado | Casio 3.153 productos (755 disponibles, 50 s, 64 llamadas, cabe en el límite); Cubitt 68 (47 disponibles); 3.592 variantes; igual que la carga local |
| Bs (código nuevo, probado en local contra la base real) | "Bs 161.838,37 a tasa BCV del 04/12/2026" = 173 USD × 935,4819 (tasa vigente) |

Datos de prueba: contactos con `attrs.test = true`, conversaciones con etiqueta `test`, ya resueltas.

## 8. Riesgos y pendientes
- Volver a desplegar `agent-turn` y `meta-webhook` para publicar prompt 2026-12-05.5, Bs con la tasa vigente y `bs_label` (el CLI pide confirmación humana con `--yes`).
- `catalog-sync` de Casio: 3.153 productos en ~50 s desplegado; si el catálogo crece mucho, partir la carga por cursor.
- WhatsApp/Instagram listos en código, sin probar con tokens reales. Imágenes PNG de Casio: en WhatsApp se envían como texto con link hasta aplanarlas a JPEG.
- `messages` no llega por Realtime (tabla particionada): el admin usa el UPDATE de `conversations`.
- Horario de atención humana sin definir (`settings.human_hours = null`).
