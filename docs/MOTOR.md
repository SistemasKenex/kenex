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
- Herramientas: `business_hours`, `cart_view`, `cart_update`, `cart_checkout`, `catalog_search`, `catalog_product`, `odoo_identify`, `odoo_orders`, `odoo_order_by_ref`, `odoo_dispatch`, `odoo_invoice_status`, `odoo_warranty`, `kb_search`, `kb_send_asset`, `request_identity`, `handoff_to_human`, `set_stage`. Descripciones en español (el cliente, la KB y el catálogo están en español).
- Las fichas las arma el motor con datos de la herramienta de ese turno, con verificación en vivo en Shopify (precio y stock), imagen JPEG (`format=pjpg`) y link con UTM `utm_source=kenex&utm_medium=chat&utm_content={conversation_id}`.
- Prompt base versionado en código (`prompt.ts`, `PROMPT_VERSION`). Lo editable por tienda vive en `ai_profiles`: `system_prompt` (indicaciones extra), `settings.persona_name` (Nova), `settings.effort`, `settings.kb_digest`, `settings.human_hours`, `settings.learned_rules`.
- Voz: Nova tutea, se presenta como asistente virtual de Cubitt / Casio Store y nunca lo niega. El saludo del primer mensaje y la minúscula tras coma se aseguran en código (`polishReply`, después de los verificadores; no agrega datos).

### Ventas (reglas de Gabriel, 5-dic)
- Primero lo que SÍ hay; nunca abrir con "no tenemos". Agotado → otros colores del mismo modelo o equivalentes, con ficha, en el mismo mensaje; una sugerencia breve de algo más (banda, accesorio, modelo superior) cuando tenga sentido.
- Agua (`waterLabelEs`, siempre metros y ATM): 30 m (3 ATM) o WR sin cifra = salpicaduras y lluvia; 50 m (5 ATM) = piscina y natación ligera; 100 m (10 ATM) = natación y snorkel; 200 m (20 ATM) = natación y buceo superficial. Búsqueda "para nadar" = mínimo 50 m; snorkel 100; buceo 200. Nunca "para nadar se necesitan 100 m".
- Dudas de confianza antes de comprar (p. ej. el caso de un familiar): respuesta positiva y breve (distribuidor oficial, garantía de 12 meses respaldada por el equipo técnico, tiendas físicas, pagos seguros, seguimiento), sin letra pequeña, sin traspasar y reconduciendo a la compra.
- `products[]` de la salida solo guarda productos del catálogo vistos en el turno, en el carrito o en fichas ya enviadas (`catalogProductsOnly`); "Cashea" y similares se descartan.

### Carrito conversacional (0108)
Contrato completo en `docs/CAMBIOS-CONTRATO.md` (sección Carrito). `conversation_cart_items` + Broadcast `cart.update`; webchat `cart_add` / `cart_set_qty` / `cart_get`; cada clic = mensaje `kind:'event'` con `payload.cart` que agenda un turno (debounce: varios clics = un turno) y el agente responde corto. `cart_checkout` devuelve el permalink `/cart/{id}:{qty},…?storefront=true&utm…` (cae en la página del carrito con "Pago en bolívares" y "Pago en divisas"; verificado con Playwright en ambas tiendas) y el mensaje lleva `payload.cart_checkout`. WhatsApp: ficha interactiva con botón "Agregar al carrito" (`cart_add:<variant_gid>`), sin probar.

### Reglas de identidad (en código, no en el prompt)
- Nivel 0: no se consulta Odoo por un pedido (no hay oráculo de existencia); la herramienta devuelve "pide número de pedido + últimos 4 de la cédula".
- Nivel 1 (solo WhatsApp: número verificado por Meta que coincide con un único contacto): estado, agencia y guía de SUS pedidos. Sin montos ni facturas.
- Nivel 2 (pedido + últimos 4 de cédula/RIF del titular): montos y facturación de ese pedido. Obligatorio en web e Instagram. 2 intentos fallidos → traspaso `identidad_no_verificada`; 3 → bloqueado.
- La cédula nunca se devuelve ni se registra (en `tool_calls.args` queda `****`).
- Verificado por un asesor (0109): si `conversations.identity_level = 2` está por encima de lo que verificó el motor, la conversación queda `humanVerified` (persistido en `conversation_state.identity`) con el `odoo_partner_id` del contacto: estado, montos y facturas de los pedidos de ese cliente.

### Verificadores deterministas (antes de enviar)
Montos, links, códigos/guías, fechas y estados deben salir de herramientas del turno; sin correos, teléfonos o cédulas que no estén en la evidencia; sin códigos de descuento; sin nombres de sistemas internos; sin admitir culpa ni darle la razón a un reclamo ("tienes razón", "fue un error nuestro", "lamentamos el mal servicio", disculpas por fallas…); sin "voy a buscar" sin haber llamado una herramienta; largo por canal (WA/IG 900, web 1.200). Falla → una reescritura con los motivos; falla otra vez → mensaje seguro ("Déjame confirmar ese dato con una persona del equipo…") + traspaso `verificador_bloqueo`. Salida vacía o inválida → un reintento con herramientas; refusal → traspaso.

### Traspasos
`handoff_to_human` traspasa de verdad (la IA deja de responder): el modelo no puede usar el motivo `otro` y una llamada de "prueba" ("no se necesita traspaso todavía") se ignora (`isNoopHandoff`). Mencionar a una persona del equipo o "el sistema" sin traspaso real es un fallo del verificador (`team_mention_without_handoff`, `internal_leak`) → reescritura.
Fuera del horario de atención, el resultado de `handoff_to_human` le da al agente la próxima atención ("el lunes 7 de diciembre a partir de las 9:00 a. m.") y el horario, y lo cita tal cual. Garantías: las tramita una persona; las preguntas de política (cuánto dura, qué cubre, si incluye la correa) las responde Nova desde la KB sin traspasar y ofrece pasar con un asesor; con intención de trámite (hacer válida, pedir o reclamar la garantía, cambio o reemplazo, "no sirve", "defectuoso", "dañado", falla + pedido de solución por garantía o cambio, seguimiento de un caso) el turno termina en `garantia_reclamo` → "VE · Garantías" (si el modelo no traspasa, el código lo fuerza: `forced_handoff_warranty`, detector `mentionsWarrantyClaim`). Solo una ayuda rápida con pasos de la KB si el cliente pregunta cómo resolver una falla sin pedir garantía.
`handoff_to_human` o `handoff.needed` en la salida → `handoffs` + nota privada con el resumen para el asesor + cola por vertical (garantía → "VE · Garantías") + `assign_conversation(id, 'ai_handoff')` (asignado o en cola; `handled_by='human'`).

## 4. Interruptores (kill switches)
- `settings.ai_global_enabled = false` → toda la IA apagada.
- `countries.ai_enabled = false` → país apagado.
- `inboxes.ai_mode`: `off` (personas), `shadow` (la IA corre y deja su respuesta como nota privada "Sugerencia de la IA"), `auto`.
- Por conversación: `ai_paused = true` o `handled_by = 'human'`.
- Cron: `select cron.unschedule('kenex-motor-sweep');` detiene el barrido.

## 5. Base de datos del motor (0100–0109)
- Esquema privado `kenex_motor`: `conversation_state` (identidad, fallos), `inbound_events` (dedupe), `outbox`, `webhook_events`, `rate_limits`.
- RPC (solo `service_role`): `motor_webchat_start/session/send/poll`, `motor_ingest`, `motor_claim`, `motor_context`, `motor_save_turn`, `motor_release`, `motor_outbox_claim/done/enqueue`, `motor_webhook_store/pending/done`, `motor_catalog_upsert/finish`, `motor_rate_hit`, `motor_call`, `motor_sweep`.
- Cron: `kenex-motor-sweep` (10 s) y `kenex-catalog-sync` (07:00 UTC). El secreto `kenex_internal_secret` está en Vault (nunca en SQL versionado).
- `ai_profiles` v1 para VE/cubitt y VE/casio.
- Horario de atención de personas (0107): `business_hours(country, brand null, weekday ISO 1–7, open_time, close_time)` y `business_holidays(country, date, name)`; RLS lectura por país, escritura admin. VE (ambas marcas): lunes a viernes 9:00–17:00, sábados 9:00–14:00, domingo sin atención. RPC `is_business_open(country, brand, at)`, `next_business_open(country, brand, at)` y `business_hours_info(...)`; `motor_context.hours`. El reparto (round robin) sigue usando los turnos de cada asesor; este horario solo define qué se le dice al cliente.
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
- Desplegar `agent-turn`, `webchat` y `meta-webhook` (`--no-verify-jwt`) para publicar prompt 2026-12-05.9: horario de atención, garantías, Bs con la tasa vigente, carrito, reglas de venta y de traspaso. Lo corre el coordinador con `--yes`.
- `catalog-sync` de Casio: 3.153 productos en ~50 s desplegado; si el catálogo crece mucho, partir la carga por cursor.
- Carrito: el permalink `?storefront=true` se verificó con Playwright el 5-dic (cae en la página del carrito con los dos botones y conserva UTM). Confirmar periódicamente que sigue llevando al checkout propio de cada tienda (bolívares) y que el tema de Shopify no cambie ese comportamiento; confirmar con analítica que la UTM llega a la orden.
- WhatsApp/Instagram listos en código, sin probar con tokens reales. Imágenes PNG de Casio: en WhatsApp se envían como texto con link hasta aplanarlas a JPEG.
- `messages` no llega por Realtime (tabla particionada): el admin usa el UPDATE de `conversations`.
