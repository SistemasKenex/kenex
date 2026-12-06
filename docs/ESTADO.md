# Kenex Customer Service — estado y pendientes

Corte: 6-dic-2026 (segunda sesión). Último commit en `main`: ver `git log`; esta sesión agregó `d1bf410`…`6305ee2`.
Este documento es el punto de partida de la próxima sesión. El detalle técnico vive en `docs/CONTRATO-DATOS.md`, `docs/CAMBIOS-CONTRATO.md`, `docs/MOTOR.md`, `docs/FX.md`, `web/README.md` y `kb/README.md`.

## 1. Qué está en producción

| Pieza | Dónde | Estado |
|---|---|---|
| Admin web (Next.js 16.5) | https://kenex.vercel.app · Vercel team `kenextrading`, proyecto `kenex`, Root Directory `web` | Cada push a `main` despliega solo |
| Chat web público | `/c/cubitt-ve`, `/c/casio-ve` | Texto, carrito, notas de voz, fotos (cámara/galería) |
| Base de datos | Supabase `pfmorgdfdalskqetysax` (us-east-1, PG17) | Migraciones 0001–0110, 0200–0204, 0300–0308, 0400, 0410, 0430–0433 aplicadas |
| Edge Functions | webchat, agent-turn, meta-webhook (sin JWT); send-message, commerce-lookup, catalog-sync, admin-users (con JWT); fx-rates (sin JWT + `x-kenex-cron`) | agent-turn, webchat, meta-webhook y send-message redesplegadas el 6-dic; el resto, 5-dic |
| Agente | "Nova", Claude Haiku 5.5, Messages API, prompt `2026-12-05.9`+ | ~4–6 s p50 de motor, ~USD 0,001 por turno |
| Repo | https://github.com/SistemasKenex/kenex (PÚBLICO por decisión de Gabriel) | Nunca subir secretos |

### Nuevo el 6-dic (probado en producción)
- **Consumo IA en /agente** (pedido de Gabriel 6-dic, 0444): sección arriba del módulo Agente IA (`components/admin/ConsumoIA.tsx`, RPC `admin_ai_usage(p_country, p_brand, p_days)`; `p_days` null = mes en curso; días cortados en `countries.timezone`; security invoker con el RLS de `ai_runs`). Tarjetas: gasto de hoy (y ayer), gasto del mes, proyección al cierre (gasto del mes + gasto por día con datos × días que faltan; espera a tener 1 día de datos, `active_days`), costo por conversación y por 1.000. Periodo 7/30/90 días/este mes: gráfico de gasto por día (o tabla), modelo, tokens (entrada, caché lectura/escritura, salida, % de caché), latencia promedio y p90, resultados y marca. El costo es el que calcula el agente por turno (`agent/pricing.ts`); la factura oficial está en la Claude Console. `ai_runs` arranca el 5-dic 6:37 p. m. (hora de Caracas): no hay datos anteriores.
- **Nombres regionales de Venezuela** (pedido de Gabriel 6-dic, 0443, 2a9fb92): documento KB `ve-nombres-regionales` (`kb/ve/nombres-regionales.md`, interno, con fuentes) + `REGIONAL_TERMS` y categorías en `catalog.ts` + lista en el prompt. filtro (Zulia) y pocillo → termo; pitillo → sorbete/Tumbler; corneta/parlante → bocina; cachucha → gorra; koala/riñonera → Belt Bag; morral/mochila → Backpack; marusa/busaca → Tote Bag; pesa → báscula; órgano/organeta → teclado. Koala, pesa y órgano sin diccionario: los confirmó Gabriel. «café» tras «para/de» ya no es el color marrón. Probado en vivo («¿tienen filtros?» → Tumbler; «koala negro» → Belt Bag).
- **Buscador: describir sin el nombre** (caso #1146, 6a5103c): «pitillo/pajita/popote/sorbete/tipo Stanley» suma los términos `sorbete` y `tumbler` (solo `sorbete` si es para niños); «grande/pequeño» ordena por capacidad en oz (`ounces`, título, viñetas o descripción); infantiles (`isKids`: Jr., Kids, Teens, Hero, o la página habla de niños o control parental; NO el tag «CT Jr. + Teens», que también tiene el Mini Tumbler) restan 2 salvo que pidan niños (y al revés); la palabra genérica de la categoría («termo», «reloj») ya no da bono de título; una variante del color exacto suma 2 y es la que se muestra. La página del Tumbler Spill-Free no dice que trae pitillo (se ve en la foto): está en el prompt; sugerido a Kenex agregarlo en Shopify.
- Visto en pruebas, sin arreglar: Nova a veces llama `cart_update` con `items: []` (devuelve error y sigue) y algunos turnos hacen 1–2 reintentos por `empty_or_invalid_output` (más latencia).
- **Reparto automático de la cola** (Gabriel 6-dic: "Si automático", 0442, f93caa7): cron `kenex-assign-queued` cada minuto → `kenex_meta.assign_queued_sweep()` asigna las conversaciones humanas sin asesor a quien siga en el round robin, solo si su cola tiene alguien elegible en ese momento (así no escribe un `assignment_event` vacío por minuto); excluye la etiqueta `test`. «Repartir pendientes» sigue disponible. Primera pasada 6-dic 9:18 a. m.: asignó la que estaba en cola.
- **Producto ambiguo y carrito** (caso #1137, c868695): si el cliente no nombra el producto, manda el tema de su último mensaje y si no está claro Nova pregunta; `cart_update` solo con pedido claro (preguntar precio por cantidad no lo es). El verificador acepta precio unitario de la evidencia × una cantidad que escribió el cliente (`customerQuantities`, 2–100, cifras o palabras).
- **El carrito se ve en cada cambio** (pedido de Gabriel 6-dic, e79ec67): cuando el carrito cambia en el turno (`cart_update` o botón de la ficha), la respuesta de Nova lleva el resumen del carrito con el link a la página del carrito de la tienda (`cart_checkout` con `stage: "cart"`, `cartSummary` en `engine.ts`). Chat web: tarjeta «Tu carrito» con botón «Ver carrito» (el pago final sigue siendo «Tu pedido / Ir a pagar»). WhatsApp e Instagram: «Tu carrito: <link>» al final del texto. Inbox: «Carrito · link para verlo». Nova no escribe el link en el texto. Probado en vivo.
- **Novedades** (pedido de Gabriel 6-dic, 0441): módulo en Configuración (`/novedades`, `NovedadesView.tsx`, tabla `announcements`) para cargar promociones, eventos y situaciones con fechas (desde, hasta opcional), marca (una o ambas) y un interruptor. Estado por día en Caracas: vigente, próxima, terminada, apagada. Nova las recibe en cada turno (`_shared/agent/announcements.ts`, `loadAnnouncements` en `turn.ts`: ventana +120 / −45 días; las apagadas solo si se tocaron en los últimos 45 días): lo vigente lo usa, lo próximo dice desde cuándo, lo terminado o apagado sabe que ya no aplica. Sus fechas y textos entran como evidencia del verificador y los códigos de descuento escritos en una promoción vigente quedan permitidos (`allowedCodes`). Escriben admin, supervisor y campañas; los asesores la ven en solo lectura. Probado en vivo con una promo terminada de prueba (respondió las fechas y que ya no aplica, sin bloqueos) y la pantalla en producción con el admin de pruebas (crear y borrar); ambas novedades de prueba borradas.
- **Nova lee la página completa del producto** (pedido de Gabriel 6-dic, 92dd002): el espejo del catálogo guarda descripción + metacampos de Shopify (heroText, keyBenefits, specifications; `productDetail`, hasta 3.500 caracteres) en `description_text`; `catalog_search` trae un resumen y `catalog_product` la descripción completa. Antes solo veía 3 viñetas y negó que la Coffee Mug fuera de acero. Además: si el cliente dice su presupuesto, el verificador de montos ya no bloquea ese número, y si el borrador se frena mientras espera asesor, el mensaje fijo responde que el asesor ya fue avisado y que puede seguir preguntando.
- **Filtro «Asesor»** (pedido de Gabriel 6-dic, 0440, c56fad8): en el Inbox, admin y supervisor eligen un asesor y la lista, las pestañas y los contadores muestran solo lo suyo (`InboxFilters.assignee`, `admin_inbox_counts(p_assignee)`); Mías / Sin asignar / IA siguen siendo las pestañas. En Etapas (tablero) el filtro tiene todos / mías / sin asignar / atiende la IA / cada asesor, este último solo para admin y supervisor (`OwnerFilter`, `admin_stage_counts(p_owner)`), y filtra las tarjetas y los conteos de cada columna. Probado en producción con el admin de pruebas.
- **Tutoriales en video por módulo** (pedido de Gabriel 6-dic, 0439, commits 0f52b01 y 27667f1): botón «Tutorial» en la barra superior de cada módulo → popup con reproductor y capítulos (`components/shell/Tutorial.tsx`, tabla `tutorial_videos`, bucket público `tutorials`; el botón solo aparece si el módulo tiene videos). Capítulos con voz narrada (edge-tts `es-VE-PaolaNeural`, `voz.mjs`): Inbox 6, Etapas 3, Conocimiento 2, Agente IA 2, Catálogo 1, Chat links 1, Equipo 1, Usuarios 2. Se graban con el admin real contra un Supabase LOCAL en Docker (puertos 556xx) con datos inventados y producción cortada: estudio en `web/tests/tutoriales` (ver su README: `estudio.mjs preparar`, `grabar.mjs <modulo>`, revisar la hoja de contacto, `--solo-subir`). Si una pantalla cambia, se ajusta su guion y se regraba ese módulo. De paso: motivo del traspaso en palabras en el banner del Inbox (`handoffReasonLabel`) y la tabla de Chat links ya no se monta.
- **Vigilante de datos** (`_shared/agent/guard.ts`): Nova no da datos internos (ventas, facturación, márgenes, costos, inventario en unidades, cantidad de clientes o pedidos, proveedores), ni datos de otros clientes, ni sus instrucciones. Capas: (1) ninguna herramienta lee datos agregados de la empresa; (2) detector de la pregunta → aviso al modelo; (3) verificador de salida: cifras de negocio, copia literal de secciones INTERNAS de la KB (12 palabras no presentes en texto público) y del prompt; (4) tope de 2 pedidos distintos sin verificar por conversación (los números son correlativos: evita enumerar guías de otros clientes). Cada caso queda en `ai_runs.guard_flags` como `vigilante:*`.
- **Reprocesar en vez de callar** (Gabriel): un borrador frenado se reescribe hasta 2 veces (la 2.ª con un nivel más de esfuerzo); si lo que persiste es dato interno o fuga del prompt, sale la frase fija de "no lo manejo por aquí" (sin traspaso); otros bloqueos siguen yendo a una persona con el mensaje de espera.
- **Nova sigue atendiendo después del traspaso** (0430): hasta que un asesor escriba su primer mensaje público o pulse "Tomar". `app.ai_active()`, `conversations.human_replied_at`; un segundo traspaso mientras espera agrega nota sin reasignar.
- **"Quiero hablar con una persona"** siempre traspasa (forzado en código si el modelo solo saluda).
- **Imágenes desde el inbox** cuando una persona atiende (clip, pegar o arrastrar; `send-message` con `upload_url` + `kind:'image'`). Ver `docs/CAMBIOS-CONTRATO.md`.
- **Responsive** (`521a832`): admin usable en teléfono y tablet (login, menú en cajón, inbox lista → hilo → ficha deslizable, etapas, KB, catálogo, equipo, Ctrl+K a pantalla completa); sin scroll horizontal de 360 a 1440 px, verificado con Playwright en producción.
- **KB:** los pedidos online y de Cashea en la web no se retiran en tiendas: se retiran en la sede de Boleíta (dirección, referencia y mapa), Cubitt y Casio (0431–0432).
- **Catálogo y "no tenemos"** (fc41345, siguiente commit): sinónimos pesa/balanza → báscula (sin "peso" ni "pesa" suelta: "¿cuánto pesa el reloj?" sigue siendo de relojes); si no hay disponibles, `catalog_search` devuelve los agotados marcados como agotados; verificador `denied_without_catalog` (decir "no tenemos/no vendemos" sin buscar fuerza buscar y rehacer); lista de productos por marca completada en el prompt. Espejo del catálogo cada 30 min (0434), antes 1 vez al día.
- **Esperan asesor** (0435, 80a26ed): `conversations.awaiting_advisor` (columna generada: handled_by human, abierta/pendiente, sin respuesta humana desde el traspaso o el cliente escribió último). Pestaña "Esperan asesor" del inbox (antes contaba solo `status = pending` y daba 0), barra naranja + chip "Espera asesor · tiempo" en la lista, borde y chip en la tarjeta del tablero, "N esperan asesor" en la cabecera de cada columna. Realtime no manda columnas generadas: el cliente usa `awaitingAdvisor()` de `web/lib/labels.ts`.

- **Eliminar leads** (0436, c851cea): `admin_delete_contacts(uuid[])` (solo admin del país, máx. 200) borra contacto + conversaciones + mensajes + eventos y deja `audit_log contacts.delete`; el cliente borra los archivos del bucket `media`. En el inbox: "Seleccionar" (selección múltiple) y papelera en la ficha del contacto.
- **Round robin como widget** (0437, c851cea): botón "Reparto" en la barra superior (supervisor/admin) → ventana con quién sigue, posición, carga, estado y switch por asesor (`admin_round_robin`, `admin_set_round_robin`), y "Repartir pendientes" (`admin_assign_queued`). Causa de que no repartiera: nadie tenía turnos; ahora sin turnos cargados cuenta como en turno (`kenex_meta.in_shift`). Cuentas `@kenex.test` fuera del reparto.
- **Accesorios de instrumentos Casio** (0438, 1e2021b): guía oficial por modelo `kb/ve/casio/accesorios-instrumentos.md` (53 modelos: adaptador, pilas, pedales, bases, audífonos, fuentes de Casio) + regla del prompt (la guía manda sobre `compatible_con` del catálogo). El catálogo expone `compatible_con` leído de la descripción y `accesorios_compatibles` en `catalog_product`; exclusión oficial SP-34 ≠ CDP-S100/S110. Probado en vivo (CDP-S110+SP-34 = no; LK-S250 = AD-E95100L; CT-S500 = AD-A12150LW, no lo vendemos). Por validar con Kenex: códigos del catálogo que no son de Casio o no sirven a modelos actuales (AD-12U, AD-1, AD-A95100L, CB-7WE, CS-001DF, CS-4BD, CS-410P, CS-65P, CS-67WE, HY-*); no venden AD-A12150LW (12 V) ni AD-E24250LW (24 V), que usan todos los pianos.

### Funciona hoy (probado en producción)
- **Conversación:** chat web → Nova responde con fichas de producto (Shopify Cubitt VE), precio en USD y en Bs a tasa BCV, carrito conversacional y enlace de compra (`/cart/...?storefront=true` + UTM). Si no hay producto o color, ofrece alternativas.
- **Pedidos (Odoo, solo lectura):** con el número de orden basta (SCU/SCA/S… o número Cashea por `sale.order.csh_order_id`). La cédula (últimos 4) solo para datos sensibles. Si no aparece, pide verificar; al segundo intento traspasa.
- **Cashea API (solo lectura, GET):** herramienta `cashea_order_status`; responde desde Supabase (sin bloqueo por IP, verificado 5-dic).
- **Traspasos:** garantías siempre a «VE · Garantías»; «compré por error»/cancelaciones a «VE · Pedidos y postventa» **directo, sin pedir cédula** (decisión de Gabriel 5-dic: el asesor verifica). Quejas: nunca da la razón ni admite culpa, proactivo + traspaso. Horario humano VE: L-V 9–17, sáb 9–14, dom sin atención.
- **Notas de voz** (AssemblyAI) e **imágenes** (visión de Claude) en el chat web. Si el audio es ruido dos veces, traspasa.
- **Inbox:** realtime, píldora de etapa junto a «Resolver», ficha del contacto editable y plegable (tecla `]`), carrito, medios firmados, resumen del traspaso, costo de IA.
- **Etapas:** Tablero + Embudo, nombres editables.
- **KB:** editable y versionada por sección (manuales de Gabriel + FAQs de cubitt.com.ve), métodos de pago en lista cerrada (sin IGTF, sin Binance).
- **Tasa BCV:** actualización automática diaria (BCV + respaldo DolarApi), visible en la barra superior, vigente hasta su fecha valor.
- **Usuarios:** invitar (correo por Resend o «Copiar enlace»), o crear con contraseña de una vez («Ponerle contraseña ahora», solo cuentas nuevas); «Cambiar mi contraseña» en el menú de usuario; reenviar, cancelar, desactivar/reactivar, restablecer. Enlace de invitación vence en **1 hora** (decisión de Gabriel). Registro público de Auth **apagado**.

## 2. Pendiente de construir (en orden sugerido)

**Orden decidido por Gabriel (6-dic): primero conectar WhatsApp e Instagram (punto 4); Marketing (punto 7) queda en pendiente para después.**

1. **Verificación completa con Playwright:** corrida el 6-dic; resultado en la sección 6.
2. **Adjuntos por país:** la política de lectura del bucket `media` deja a cualquier miembro ver adjuntos de cualquier país. Firmar URLs respetando el país (antes de abrir Panamá/Colombia).
3. ~~Responder con imagen desde el inbox~~ hecho el 6-dic. Falta probar el envío de imágenes por WhatsApp/Instagram con Meta real.
4. **WhatsApp e Instagram:** el camino está hecho (`meta-webhook`, `send-message`), sin probar. Falta que Gabriel entregue los tokens de Meta (apps en el Business del cliente) y migrar los números desde Mercately.
5. **Casio VE en Shopify** (casiolandia-v): faltan credenciales; hoy el catálogo es Cubitt VE.
6. **Cashea → Odoo (autocompletar datos del cliente):** investigación en `investigacion/11-cashea-odoo-autocompletado.md`. El portal de Cashea tiene reCAPTCHA Enterprise (no se puede automatizar el login). Camino propuesto: API de Cashea + cola manual + pedir a Cashea un endpoint con datos del cliente. **Escribir en Odoo requiere autorización explícita de Gabriel.**
7. **Marketing WA (campañas):** solo en el prototipo, no existe en el admin (confirmado por Playwright el 6-dic); Gabriel confirmó que en Venezuela sí se envía (no re-argumentar).
8. **Memoria/dreams del agente** (consolidación de memorias de cliente al cerrar conversaciones) y paneles de calidad.
9. Nueva prueba de producción del motor tras los cambios del 5-dic (latencia, respuestas vacías corregidas con reintento).

## 3. Esperando respuesta de Gabriel

- Qué sistema creaba los pedidos Cashea con datos reales (uid 14 en Odoo) antes del conector Mercatech (3-dic).
- Si las cuentas de pago cruzadas entre marcas (Cubitt/Casio) en la web son correctas.
- Confirmar que el sábado se abre a las 9:00 (hoy asumido).
- Horario de retiro en la sede de Boleíta (hoy Nova pide escribir con el número de pedido antes de ir; no da horario).
- **2FA:** no existe (no hay activación ni se exige). La frase del login que lo prometía se quitó el 6-dic por decisión de Gabriel. Si se quiere, construir activación TOTP obligatoria para admin y supervisión.
- Vigilante con un segundo modelo (juez) además del determinista: más cobertura a cambio de ~1–2 s y un costo extra por turno. Hoy no está.
- Regla: ¿Nova dicta números de cuenta para pagos o no?
- Dominio verificado en Resend (luego: `npx supabase secrets set RESEND_FROM=...`, sin redesplegar).
- Tokens de Meta; credenciales Shopify Casio VE; usuario bot de solo lectura en Odoo (hoy se usa la clave de un admin real).
- Contacto en Cashea; SLAs y turnos; logística de garantías VE.

### Cobro por método de pago (decidido por Gabriel 6-dic, en producción)
`cart_checkout(metodo, cliente)` (`_shared/agent/tools.ts`, `PAY_METHODS`). Nova pregunta cómo paga y:
- **Pago Móvil, transferencia en Bs, Cashea, efectivo en divisas** → traspaso `pago_asistido` (lo hace la herramienta, con carrito, subtotal y datos en el resumen): el asesor envía datos y pide el comprobante, genera el link manual de Cashea o coordina el efectivo (solo Caracas).
- **Débito inmediato, tarjeta nacional** → `bsCheckoutLink`: `/cart/clear?return_to=/cart/add?items[n][id]…&return_to=/pages/checkout` (vacía el carrito viejo y cae en el checkout en Bs de checkout-app). Esa página no acepta datos por URL: el cliente los llena.
- **PayPal, Zelle/Venmo/Banesco Panamá, tarjeta en divisas y depósito (solo Casio)** → `usdCheckoutLink`: permalink sin `storefront=true` + `checkout[email]` y `checkout[shipping_address][…]` (correo, nombre, apellido, dirección, ciudad, estado → zona, código postal de 4 dígitos, teléfono). Probado en las dos tiendas: llegan todos los campos.
- El link va en el payload `cart_checkout` (botón en la web; WhatsApp e Instagram lo agregan al final del texto). Si el modelo omite correo o teléfono se toman de lo que escribió el cliente; si omite la dirección se le pide que la copie. `tool_calls.args.cliente` guarda solo qué campos llegaron.
- Shopify sigue en solo lectura (no se crean borradores). Pruebas automatizadas seguidas contra las tiendas disparan un 429 "Your connection needs to be verified" de Shopify por un rato.

## 4. Reglas que no cambian

- **Odoo: SOLO LECTURA** (search_read/read/search_count/fields_get). **Shopify: solo lectura**; nunca usar `SHOPIFY_CUBITT_VE_PIPELINE_*` (app de otro equipo). **Cashea: solo GET.**
- Secretos solo en `Kenex/.env.local` (gitignored) y en Supabase secrets (cargados con archivo temporal que se borra). Nunca imprimirlos ni commitearlos.
- No usar ni modificar la cuenta de Gabriel para pruebas; usar `admin@kenex.test` / `asesor.ve@kenex.test` (credenciales en `.env.local`).
- Datos de prueba: etiqueta `test` y conversación resuelta; usuarios de prueba se borran al terminar.
- Push a `main` autorizado (Vercel despliega). Las Edge Functions NO se despliegan con el push: `npx supabase functions deploy <fn> --project-ref pfmorgdfdalskqetysax --yes` (agent-turn, webchat, meta-webhook con `--no-verify-jwt`).
- SQL siempre por archivo o stdin (`python -I scripts/supa_sql.py -`), nunca por argv (Windows daña las tildes). Migraciones con `python -I scripts/migrate.py` (`--status`).

## 5. Recomendación de seguridad al cerrar

Gabriel compartió por chat tokens y claves (Vercel, Supabase `sbp_`, Resend, Cashea, contraseña del portal Cashea y la suya de admin). Conviene rotarlos cuando la plataforma esté estable y actualizar `.env.local` y Supabase secrets.

## 6. Verificación con Playwright (6-dic)

Corrida contra producción con los 4 roles (usuarios temporales borrados al terminar). **Todo PASS salvo Marketing**, que no está construido en el admin (solo en el prototipo).

- PASS: login/logout por rol, contraseña equivocada, cambiar contraseña; menú y visibilidad por rol (asesor solo su cola); chats Cubitt y Casio con fichas, USD/Bs, carrito e «Ir a pagar»; imagen del cliente; inbox en tiempo real, píldora de etapa, ficha editable y `]`, carrito, Tomar, texto e imagen del asesor, IA callada tras escribir el asesor, Devolver a la IA; traspaso + IA sigue respondiendo; vigilante; Tablero/Embudo y renombrar etapa; KB; catálogo; invitar/cancelar; desactivar/reactivar; Ctrl+K; consola sin errores.
- Corregido (`4038d73`): el rol campañas caía en «Sin acceso» en /inbox; el banner de espera ahora dice que la IA sigue respondiendo.
- Menores sin tocar: lo escrito en el login antes de que cargue se pierde; una invitación cancelada sigue en «Usuarios y roles» como «Asesor · Desconectado»; «Devolver a la IA» deja al asesor asignado.

Después de la corrida (Gabriel por Telegram): Nova recuerda los números de pedido que el cliente ya dio (línea de contexto + regla) y Cashea en la web = 3 cuotas sin reducción de inicial (0433).
