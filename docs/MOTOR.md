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

### Notas de voz e imágenes (0110)
Contrato en `docs/CAMBIOS-CONTRATO.md` (sección Adjuntos webchat). Webchat: `upload_url` (subida firmada a `media/webchat/<conv>/<uuid>.<ext>`, imagen ≤ 8 MB jpeg/png/webp, audio ≤ 3 min y ≤ 10 MB webm/mp4/ogg) → PUT → `send` con `kind` + `storage_path` (`motor_webchat_send_media` valida ruta, tamaño y tipo reales en `storage.objects`). WhatsApp usa el mismo camino (`processWhatsAppMedia`: baja de Graph, sube a `media/whatsapp/...`).
- Audio: `motor_claim` no toma la conversación mientras haya un audio `stt_status='pending'` de menos de 25 s; al terminar AssemblyAI (sync, 0,2–0,4 s en pruebas) `wakeAgentNow` despierta el turno. Confianza < 0,3 → `unintelligible`. El agente recibe `[nota de voz] <texto>`; si falló, pide que escriba o repita; 2 fallos seguidos → traspaso `nota_de_voz_ininteligible` (forzado en código). `purge_after` +12 meses.
- Imagen: va a Haiku como bloque de imagen solo en el turno en que llega (máx. 4; o la anterior si el cliente la señala dentro de 30 min). Producto → identificar y ofrecer del catálogo; pantalla rota + garantía → traspaso con la foto citada en el resumen; capture de pago → nunca confirma, traspasa; ajena → reconduce. Nunca afirma lo que no se ve.
- `poll` devuelve `media_url` firmada (1 h), `mime`, `duration_s`, `transcript`; nunca `storage_path`.

### Reglas de identidad (en código, no en el prompt)
- Con número de pedido (SCU…, SCA…, S… o número de Cashea) se busca de inmediato, sin pedir cédula ("pedido conocido"): estado, despachado o no, agencia y guía. Montos, factura, datos personales y cambios piden los últimos 4 (nivel 2). No encontrado → pide verificar; a la segunda (`identity.lookupMisses`) → traspaso `pedido_no_encontrado`.
- Cashea: `odoo_order_by_ref` busca también `sale.order.csh_order_id` (`= X` o `=like X-%`, sufijo de tienda). Si no está en Odoo, `cashea_order_status` (solo GET `{CASHEA_API_HOST}/orders/merchant/{Cubitt|Casio}`, pagina las órdenes recientes; sin montos ni datos del comprador). Interruptor `CASHEA_TOOL_DISABLED=true`.
- "Compré por error" / cancelar / cambiar: se busca el pedido, se explica que lo gestiona un asesor, se pide el motivo y se traspasa `cambio_o_cancelacion` → "VE · Pedidos y postventa" (los motivos de pedidos fuerzan la vertical `pedidos`). Sin prometer reembolso ni anulación; el asesor verifica identidad.
- Nivel 1 (solo WhatsApp: número verificado por Meta que coincide con un único contacto): estado, agencia y guía de SUS pedidos. Sin montos ni facturas.
- Nivel 2 (pedido + últimos 4 de cédula/RIF del titular): montos y facturación de ese pedido. Obligatorio en web e Instagram. 2 intentos fallidos → traspaso `identidad_no_verificada`; 3 → bloqueado.
- La cédula nunca se devuelve ni se registra (en `tool_calls.args` queda `****`).
- Verificado por un asesor (0109): si `conversations.identity_level = 2` está por encima de lo que verificó el motor, la conversación queda `humanVerified` (persistido en `conversation_state.identity`) con el `odoo_partner_id` del contacto: estado, montos y facturas de los pedidos de ese cliente.

### Verificadores deterministas (antes de enviar)
Montos, links, códigos/guías, fechas y estados deben salir de herramientas del turno; sin correos, teléfonos o cédulas que no estén en la evidencia; sin códigos de descuento; sin nombres de sistemas internos; sin admitir culpa ni darle la razón a un reclamo ("tienes razón", "fue un error nuestro", "lamentamos el mal servicio", disculpas por fallas…); sin "voy a buscar" sin haber llamado una herramienta; largo por canal (WA/IG 900, web 1.200). Falla → una reescritura con los motivos; falla otra vez → mensaje seguro ("Déjame confirmar ese dato con una persona del equipo…") + traspaso `verificador_bloqueo`. Salida vacía, inválida o solo un saludo cuando el cliente preguntó algo → reintento con herramientas; si vuelve a fallar, segundo reintento (cita al cliente, nombra `catalog_search`/`kb_search`, esfuerzo medium); refusal → traspaso.

### Traspasos
`handoff_to_human` traspasa de verdad (la IA deja de responder): el modelo no puede usar el motivo `otro` y una llamada de "prueba" ("no se necesita traspaso todavía") se ignora (`isNoopHandoff`). Mencionar a una persona del equipo o "el sistema" sin traspaso real es un fallo del verificador (`team_mention_without_handoff`, `internal_leak`) → reescritura.
Fuera del horario de atención, el resultado de `handoff_to_human` le da al agente la próxima atención ("el lunes 7 de diciembre a partir de las 9:00 a. m.") y el horario, y lo cita tal cual. Garantías: las tramita una persona; las preguntas de política (cuánto dura, qué cubre, si incluye la correa) las responde Nova desde la KB sin traspasar y ofrece pasar con un asesor; con intención de trámite (hacer válida, pedir o reclamar la garantía, cambio o reemplazo, "no sirve", "defectuoso", "dañado", falla + pedido de solución por garantía o cambio, seguimiento de un caso) el turno termina en `garantia_reclamo` → "VE · Garantías" (si el modelo no traspasa, el código lo fuerza: `forced_handoff_warranty`, detector `mentionsWarrantyClaim`). Solo una ayuda rápida con pasos de la KB si el cliente pregunta cómo resolver una falla sin pedir garantía.
Un `handoff_to_human` "suelto" (la salida dice `handoff.needed=false`, el texto no menciona traspaso y el motivo no es obligatorio) se descarta (`ignored_stray_handoff:<motivo>`). Todo traspaso fuera de horario sin la próxima atención en el texto la agrega (`appended_next_open`); la frase de garantía no se duplica.
`handoff_to_human` o `handoff.needed` en la salida → `handoffs` + nota privada con el resumen para el asesor + cola por vertical (garantía → "VE · Garantías") + `assign_conversation(id, 'ai_handoff')` (asignado o en cola; `handled_by='human'`).

## 4. Interruptores (kill switches)
- `settings.ai_global_enabled = false` → toda la IA apagada.
- `countries.ai_enabled = false` → país apagado.
- `inboxes.ai_mode`: `off` (personas), `shadow` (la IA corre y deja su respuesta como nota privada "Sugerencia de la IA"), `auto`.
- Por conversación: `ai_paused = true` o `handled_by = 'human'`.
- Cron: `select cron.unschedule('kenex-motor-sweep');` detiene el barrido.

## 5. Base de datos del motor (0100–0110)
- Esquema privado `kenex_motor`: `conversation_state` (identidad, fallos), `inbound_events` (dedupe), `outbox`, `webhook_events`, `rate_limits`.
- RPC (solo `service_role`): `motor_webchat_start/session/send/poll`, `motor_ingest`, `motor_claim`, `motor_context`, `motor_save_turn`, `motor_release`, `motor_outbox_claim/done/enqueue`, `motor_webhook_store/pending/done`, `motor_catalog_upsert/finish`, `motor_rate_hit`, `motor_call`, `motor_sweep`.
- Cron: `kenex-motor-sweep` (10 s) y `kenex-catalog-sync` (07:00 UTC). El secreto `kenex_internal_secret` está en Vault (nunca en SQL versionado).
- `ai_profiles` v1 para VE/cubitt y VE/casio.
- Adjuntos (0110): `media` + `kind`, `source`, `stt_confidence`, `stt_error`; `media_limits_ok`, `motor_webchat_send_media`; `motor_webchat_poll`, `motor_claim` (espera transcripción ≤ 25 s) y `motor_context` (media del turno) redefinidas.
- Horario de atención de personas (0107): `business_hours(country, brand null, weekday ISO 1–7, open_time, close_time)` y `business_holidays(country, date, name)`; RLS lectura por país, escritura admin. VE (ambas marcas): lunes a viernes 9:00–17:00, sábados 9:00–14:00, domingo sin atención. RPC `is_business_open(country, brand, at)`, `next_business_open(country, brand, at)` y `business_hours_info(...)`; `motor_context.hours`. El reparto (round robin) sigue usando los turnos de cada asesor; este horario solo define qué se le dice al cliente.
- Tasa en Bs (0106): `motor_context.fx` = `motor_fx_rate(país)` = `current_fx_rate` del equipo FX (la vigente: mayor fecha valor ≤ hoy). Con `settings.fx_use_next_when_published = true` usaría la próxima apenas se publica; Gabriel decidió `false` (la tasa espera su fecha valor). Tasa con más de 4 días → sin Bs, solo USD. Texto y ficha: "Bs 70.896,62 a tasa BCV del 04/12/2026" (`ref_bs_texto` en las herramientas, `bs_label` en la ficha y en el pie de WhatsApp/Instagram).
- `motor_call` (0105) manda también `Authorization: Bearer` con la clave anon guardada en Vault (`kenex_gateway_jwt`): catalog-sync, send-message y commerce-lookup se despliegan con verificación de JWT y el cron nocturno recibía 401 sin ella. La función sigue exigiendo `x-kenex-secret`.
- **Envíos y llamadas asíncronas (0525–0526, 9-dic):**
  - `send-message` del asesor guarda el mensaje y responde al instante; lo manda a Meta en segundo plano con `flushOutbox(1, {messageIds:[id]})`. Ya no vacía la cola ajena. Con secreto interno + `{flush:true, limit}` vacía la cola (lo llama `motor_sweep` aparte de `agent-turn`; `agent-turn` solo llama `motor_outbox_kick` tras responder).
  - `motor_outbox_claim`: reclama de nuevo solo si `claimed_at` tiene más de 3 min (antes era `created_at` y causaba envíos dobles); salta conversaciones con un envío en curso (orden de burbujas); `sending` con 5 intentos y más de 5 min → `failed` y el mensaje queda «No entregado». `flushOutbox` agrupa por conversación, 4 en paralelo, tope de 20 s por llamada a Meta.
  - `motor_call` manda `x-kenex-async: 1` y timeout ≤ 15 s: pg_net despacha en tandas y espera a la más lenta, así que una sincronización de 60–120 s frenaba todo. Las funciones (agent-turn, guardian, analytics-jobs, catalog-sync, send-message) usan `_shared/async_call.ts` (`asyncIfAsked`): con ese header responden 202 y trabajan en segundo plano con candado en `kenex_motor.locks` (`motor_lock_try/release`). Llamadas manuales sin el header siguen siendo síncronas.
  - El navegador corta a los 20 s: si el `client_msg_id` quedó guardado limpia la caja; si no, avisa y conserva el texto.

## 6. Desplegar

```
python -I scripts/migrate.py --to 0199
# secretos (archivo temporal, se borra después; nunca los *_PIPELINE_*):
npx supabase secrets set --project-ref pfmorgdfdalskqetysax --env-file <tmp>
#   ANTHROPIC_API_KEY ODOO_URL ODOO_DB ODOO_USER ODOO_API_KEY SHOPIFY_CUBITT_VE_SHOP/CLIENT_ID/CLIENT_SECRET
#   SHOPIFY_CASIO_VE_SHOP/CLIENT_ID/CLIENT_SECRET ASSEMBLYAI_API_KEY KENEX_INTERNAL_SECRET
#   CASHEA_API_HOST CASHEA_API_KEY_CUBITT_VE CASHEA_API_KEY_CASIO_VE (opcional: CASHEA_TOOL_DISABLED=true)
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

| Producción `e2e_prod2` (17 turnos, antes de los arreglos de vacío/saludo) | Motor p50 5,7 s / p95 9,8 s; percibida p50 9,2 s / p95 13,0 s; USD 0,00085 por turno; 2 respuestas vacías (arregladas con el segundo reintento) |

### Adjuntos y pedidos (5-dic-2026, código nuevo en local contra la base real)
| Escenario | Resultado |
|---|---|
| Audio TTS "Hola, quiero el Aura Pro dos en negro, ¿cuánto cuesta?" (webm y m4a) | STT 180–420 ms, confianza ≈ 0,91, transcripción exacta; ficha del Aura Pro 2; percibida ≈ 7 s |
| Audio de ruido ×2 | 1.º pide repetir o escribir; 2.º traspaso `nota_de_voz_ininteligible` |
| Foto de reloj del catálogo | Ofrece modelos parecidos del catálogo sin inventar (no identificó el modelo exacto); percibida ≈ 9,8 s, ≈ USD 0,0015 |
| Pantalla rota + garantía | Traspaso `garantia_reclamo` con la foto citada en el resumen |
| Envío duplicado / límites | Idempotente; errores de tamaño y tipo en español |
| Orden Cashea real (260182162) | Encontrada en Odoo por `csh_order_id` (S75231), estado sin pedir cédula |
| Orden inexistente (249577174) | Dice que no aparece y pide verificar (2 fallos → traspaso: prueba unitaria) |
| "Compré por error" | `cambio_o_cancelacion` → "VE · Pedidos y postventa" |
| Cashea API desde la máquina local | GET OK (≈ 0,7–2 s para 300 órdenes); desde la función desplegada sin probar (lista blanca de IP) |
| Métricas | Motor p50 ≈ 4,2 s / p95 ≈ 6,8 s; ≈ USD 0,001 por turno |

Datos de prueba: contactos con `attrs.test = true`, conversaciones con etiqueta `test`, ya resueltas.

## 8. Riesgos y pendientes
- Cashea: la API puede tener lista blanca de IP; si la función desplegada recibe 401/403, `CASHEA_TOOL_DISABLED=true` y queda pendiente pedir a Cashea que acepte las IP de Supabase. La búsqueda en Odoo por `csh_order_id` no depende de esto.
- Storage: la política `kenex_storage_read` deja a cualquier miembro leer adjuntos de cualquier país (no filtra por país); el admin debería firmar por `media_select` (RLS por país).
- Pruebas locales compiten con el barrido de pg_cron, que llama a la función desplegada: hasta desplegar, un turno puede responderlo el código viejo.
- Identificación de productos por foto: aproximada; ofrece parecidos del catálogo, no garantiza el modelo exacto.
- Desplegar `agent-turn`, `webchat` y `meta-webhook` (`--no-verify-jwt`) para publicar prompt 2026-12-05.11: adjuntos (voz e imágenes), regla de pedido conocido, Cashea, cancelaciones, reintentos y guardas de traspaso. Lo corre el coordinador con `--yes`, junto con los secretos de Cashea.
- `catalog-sync` de Casio: 3.153 productos en ~50 s desplegado; si el catálogo crece mucho, partir la carga por cursor.
- Carrito: el permalink `?storefront=true` se verificó con Playwright el 5-dic (cae en la página del carrito con los dos botones y conserva UTM). Confirmar periódicamente que sigue llevando al checkout propio de cada tienda (bolívares) y que el tema de Shopify no cambie ese comportamiento; confirmar con analítica que la UTM llega a la orden.
- WhatsApp/Instagram listos en código, sin probar con tokens reales. Imágenes PNG de Casio: en WhatsApp se envían como texto con link hasta aplanarlas a JPEG.
- `messages` no llega por Realtime (tabla particionada): el admin usa el UPDATE de `conversations`.
