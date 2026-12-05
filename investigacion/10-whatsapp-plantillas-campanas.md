# Kenex · Investigación 10 · Plantillas y campañas de WhatsApp

**Fecha de corte:** 5-dic-2026. Cada afirmación lleva al lado la URL oficial de Meta de donde sale. Lo que no se pudo confirmar en una fuente oficial vigente va marcado **SIN VERIFICAR**.

**Método:** se descargó el markdown crudo de cada página de `developers.facebook.com/documentation/business-messaging/whatsapp/...` (sufijo `.md`) y se leyó el texto literal, sin resúmenes de terceros. Las tarifas salen de los rate cards oficiales (.xlsx enlazados desde la página de precios, vigentes desde el 1-oct-2026). Índice completo de la documentación: https://developers.facebook.com/documentation/business-messaging/whatsapp/llms.txt

**Complementa** la investigación 03 (§1.4–1.5). Lo que cambió respecto a ella está en §4 y ya quedó corregido en el 03.

Base de todas las URLs: `https://developers.facebook.com/documentation/business-messaging/whatsapp/` (abreviada como `…/whatsapp/` en las tablas).

---

## 0. Lo que cambia el diseño (leer primero)

1. **Venezuela aparece como región sancionada para la Marketing Messages API (MM API).** Texto literal: "Cuba, Iran, North Korea, Syria, Venezuela, and three sanctioned regions in the Ukraine… Businesses in these regions are not eligible to onboard, and messages cannot be sent to a WhatsApp user in these regions. The sanctioned-region restriction is not specific to MM API for WhatsApp - it is in place across all Business Messaging APIs (including Cloud API…)". Venezuela se agregó a esa lista el 15-may-2026 (changelog de MM API). https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/get-started.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/changelog.md
   **Contradicción en la documentación de Meta:** la página de soporte de Cloud API, que es a la que remite ese mismo texto, **no** incluye a Venezuela ("Businesses in Cuba, Iran, North Korea, Syria, and three sanctioned regions in Ukraine… are not eligible"), y el rate card sigue cobrando Venezuela en "Rest of Latin America". https://developers.facebook.com/documentation/business-messaging/whatsapp/support.md#country-restrictions
   **Lectura prudente:** hoy Cloud API probablemente entrega a números +58 (la operación de servicio de Kenex depende de eso y hay que probarlo en cuanto esté el número), pero la vía de marketing que Meta deja a futuro (MM API) excluye a Venezuela. Pedir confirmación escrita a Meta por Direct Support antes de comprometer campañas en Venezuela. **Si la restricción es real, el módulo de campañas no sirve para Venezuela**, que es el primer país.
2. **Cloud API deja de enviar marketing el 13-oct-2027.** Los Messaging accounts creados **desde el 13-abr-2027** ya no pueden enviar marketing por Cloud API; los creados antes pueden hasta el 13-oct-2027. Desde entonces, marketing solo por MM API (`POST /<PHONE_NUMBER_ID>/marketing_messages`). Utility, authentication y servicio siguen en Cloud API. https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview.md
   → Kenex tiene que enrutar por categoría desde el día 1 y **crear los Messaging accounts de todos los países antes del 13-abr-2027**.
   → Combinado con el punto 1: si Venezuela no puede usar MM API, desde el 13-oct-2027 Kenex no podría enviar plantillas de marketing a +58 por ninguna API. Es el riesgo principal de este módulo.
3. **El marketing en Venezuela y Panamá cuesta 6 veces lo que en Colombia.** Tarifa por mensaje de marketing **entregado** (USD, desde el 1-oct-2026): Rest of Latin America (VE, PA, DO) **US$0,0740**; Colombia **US$0,0125**; México **US$0,0397**. Una campaña a 10.000 contactos venezolanos cuesta ~US$740 si se entrega todo. El marketing no tiene descuentos por volumen. Fuente: rate card USD enlazado en https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
4. **Cloud API no informa los clics por destinatario.** `template_analytics` da totales diarios por plantilla (enviados, entregados, leídos, clics en botones URL y quick reply), con 90 días hacia atrás. El webhook de clic por mensaje solo existe en MM API y está en "limited availability". Para saber **quién** hizo clic, Kenex necesita su propio redirect con un token por destinatario en la variable del botón URL. https://developers.facebook.com/documentation/business-messaging/whatsapp/analytics.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/track-click-events.md
5. **Meta ya da al usuario un "stop" de marketing**, en el ajuste **Offers and announcements**. Si se le envía marketing después, el mensaje falla con `131050` y el cambio llega por el webhook `user_preferences`. Kenex debe suscribirse a ese webhook y además ofrecer su propia baja por quick reply. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/user_preferences.md
6. **Un portafolio nuevo arranca con pacing de portafolio.** Aplica a los portafolios que llevan menos de 500.000 plantillas enviadas en 365 días: si mandan muchas plantillas en poco tiempo, Meta retiene una parte (`held_for_quality_assessment`), la libera por lotes y, si recibe malas señales, la descarta (error `135000`). Kenex entra en ese grupo al arrancar. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/portfolio-pacing.md
7. **No existe el código de idioma "Spanish (VEN)".** Hay `es`, `es_AR`, `es_CO`, `es_MX`, `es_PA`, `es_DO`, entre otros, pero no `es_VE`. Para Venezuela se usa `es`. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/supported-languages.md
8. **Las plantillas de catálogo (catalog, SPM, MPM y carrusel de productos) necesitan un catálogo de comercio de Meta conectado al WhatsApp account**, no a Shopify. Sincronizar Shopify con un catálogo de Meta (canal "Facebook & Instagram" de Shopify): **SIN VERIFICAR** para las tiendas de Kenex. https://developers.facebook.com/documentation/business-messaging/whatsapp/catalogs/mpm-template-messages.md

---

## 1. Plantillas: inventario de capacidades

### 1.1 Categorías y recategorización

| Tema | Regla vigente | Fuente |
|---|---|---|
| Categorías | `MARKETING`, `UTILITY`, `AUTHENTICATION`. Marketing es "the most flexible" e incluye todo contenido mixto o ambiguo. Utility debe ser "non-promotional" y "user-specific or essential/critical", normalmente disparada por una acción del usuario. | …/whatsapp/templates/template-categorization.md |
| Authentication | Solo plantillas de la Template Library con botón OTP; **sin URLs, media ni emojis**; parámetros de hasta 15 caracteres. | misma |
| Recategorización automática | Proceso recurrente desde el 1-jul-2024 sobre **plantillas ya aprobadas**, incluso si antes pasaron revisión. Utility → marketing con aviso de 1 día; se aplica "on the first day of the next month" cuando `correct_category` difiere. Para cuentas con advertencia (desde el 16-abr-2025) el cambio es sin aviso. Desde el 9-abr-2025 el cambio automático es "the default behavior" (antes requería `allow_category_change`). | misma |
| Authentication mal usada | "As of December 1, 2026, the template status is changed to `REJECTED` 1 day after notice". | misma |
| Sanciones por mala categorización | Error `131064` (rate limit a utility por al menos 7 días); todas las utility aprobadas pasan a marketing y se bloquea crear utility por 7 días (30 si reincide); restricción a nivel de portafolio por 30 días. | misma · …/whatsapp/support/error-codes.md |
| Webhook | `template_category_update` con `previous_category`, `new_category` y `correct_category`. Hay que enrutar por `new_category` y no por `correct_category`. | misma · …/whatsapp/marketing-messages/route-template-messages.md |
| Apelación | Solo desde WhatsApp Manager; plazo de 60 días. | …/whatsapp/templates/template-categorization.md |
| TTL al recategorizar | El TTL personalizado se borra (`null`) y hay que volver a fijarlo dentro del rango de la nueva categoría. | …/whatsapp/templates/time-to-live.md |

**Implicación para Kenex:** la categoría de una plantilla puede cambiar después de aprobada. El sistema no debe guardarla como dato fijo: la actualiza desde el webhook y la vuelve a leer antes de cada envío masivo. Disfrazar una promoción de utility para pagar menos termina en sanción para todo el portafolio, y por tanto para todos los países.

### 1.2 Nombre, idioma y variables

- **Nombre:** regex `^[a-z0-9_]+$`, máximo 512 caracteres. Es único por Messaging account **e idioma** (error `100`, subcode `2388024`: "Content in This Language Already Exists"). Si se borra una plantilla aprobada, su nombre no se puede reutilizar por 30 días. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management.md
- **Varios idiomas:** cada idioma es una plantilla distinta con el mismo nombre, con revisión propia, y cada una cuenta para el límite. Meta no traduce. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md
- **Variables:** `parameter_format` puede ser `named` o `positional` (por defecto `positional`).
  - Las **named** son "unique, single strings, composed of lowercase characters and underscores", por ejemplo `{{first_name}}`, y en el envío pueden ir en cualquier orden.
  - Las **positional** van `{{1}}`, `{{2}}`… en orden.
  - **Cada variable exige un valor de ejemplo** al crear la plantilla. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md
- **Límite de creación:** 100 plantillas por hora por Messaging account. **Límite total:** 250 plantillas si el portafolio no está verificado; 6.000 si está verificado y tiene un número con display name aprobado. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md
- **Archivado automático:** una plantilla sin uso por 12 meses se archiva y se borra a los 28 días. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management.md

### 1.3 Componentes y límites

Fuente principal: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md

| Componente | Obligatorio | Límite | Variables | Notas |
|---|---|---|---|---|
| Header texto | No (máx. 1) | 60 caracteres | 1 | Sin markdown. |
| Header media | No | `IMAGE`, `VIDEO`, `DOCUMENT`, `GIF` | — | La media de ejemplo se sube con Resumable Upload API → `header_handle`. **GIF solo en MM API**: mp4 de hasta 3,5 MB; si pesa más se muestra como video. Formatos y pesos de imagen, video y documento: la página no los lista (**SIN VERIFICAR** para plantillas; para mensajes, ver 03 §1.6). |
| Header location | No | — | Lat/long/nombre/dirección al enviar | Solo en `UTILITY` o `MARKETING`; no admite ubicación en tiempo real. |
| Body | **Sí** (máx. 1) | 1.024 caracteres (600 en LTO) | Varias | Ejemplos obligatorios. |
| Footer | No (máx. 1) | 60 caracteres | No en la plantilla estándar | La plantilla de catálogo admite variables en el footer. LTO no admite footer. |
| Botones | No | **10 en total** | Ver 1.4 | "If a template has more than three buttons, two buttons appear in the delivered message" (cómo se accede al resto: **SIN VERIFICAR**). Con 4 o más botones, o con quick reply combinado con otro tipo, **no se ve en WhatsApp Desktop**. |

Validación de componentes al enviar: desde v23.0 los errores de parámetros devuelven `132018`. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management.md

### 1.4 Botones

| Tipo | Máx. por plantilla | Texto | Otros límites | Fuente |
|---|---|---|---|---|
| Quick reply | 10 | 25 caracteres | El `payload` llega en `messages.button.payload` | …/whatsapp/templates/components.md |
| URL | 2 | 25 caracteres | URL de hasta 2.000 caracteres; **1 variable, solo al final**; ejemplo obligatorio; *percent-encoding* en el envío | misma |
| Phone number | 1 | 25 caracteres | Número de hasta 20 caracteres | misma |
| Copy code (cupón) | 1 | Texto fijo, no editable | Código de hasta 20 caracteres (15 en LTO) | …/whatsapp/templates/marketing-templates/coupon-templates.md |
| OTP (authentication) | — | — | Variantes copy code, one-tap autofill (Android; en iOS 26+ por sugerencias de teclado) y zero-tap (solo Android) | …/whatsapp/templates/authentication-templates/authentication-templates.md |
| Flow | **SIN VERIFICAR** (cuántos por plantilla) | 25 caracteres | `flow_id` / `flow_name` / `flow_json`, `flow_action` (`navigate`/`data_exchange`). Al enviar: `sub_type: flow`, `flow_token`, `flow_action_data`. Un Flow "throttled" admite solo 10 envíos por hora (error `132069`). | …/whatsapp/flows/guides/sendingaflow · …/whatsapp/support/error-codes.md |
| MPM (View items) | — | — | Hasta 30 productos en hasta 10 secciones | …/whatsapp/catalogs/mpm-template-messages.md |
| SPM (View) | — | — | 1 producto del catálogo | …/whatsapp/catalogs/spm-template-messages.md |
| Catalog (View catalog) | — | — | Encabezado y subencabezado fijos | …/whatsapp/catalogs/catalog-template-messages.md |
| Voice call | — | — | Inicia una llamada de WhatsApp al número que envió el mensaje (requiere Calling API) | …/whatsapp/templates/components.md · …/whatsapp/calling/call-button-messages-deep-links.md |
| Call permission request | — | — | Solo `MARKETING` o `UTILITY`; body obligatorio; **no se combina con otros componentes interactivos** | …/whatsapp/templates/marketing-templates/call-permission-request-message-template.md |

**Regla de agrupación:** si hay quick reply junto con otros tipos de botón, van en dos grupos contiguos (todos los quick reply juntos y el resto juntos). "Quick Reply, URL, Quick Reply" es inválido. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md
**Utility** admite: call request, copy code, phone number, quick reply y URL. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/utility-templates/utility-templates.md
**Marketing personalizada** admite 1 header de cualquier tipo y hasta 10 botones de cualquier tipo. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/custom-marketing-templates.md

### 1.5 Tipos especiales

| Tipo | Categoría | Estructura y límites | Requisito | Fuente |
|---|---|---|---|---|
| **Carrusel de media** | Solo marketing | Body de hasta 1.024 caracteres + **2 a 10 tarjetas**. Cada tarjeta: header image o video (recorte automático a formato ancho), body opcional (si una lo tiene, todas) y hasta 2 botones (quick reply, phone, URL). Todas las tarjetas con los mismos componentes. **Se envía exactamente el número de tarjetas aprobado.** Largo máximo del body de tarjeta: **SIN VERIFICAR**. | — | …/whatsapp/templates/marketing-templates/media-card-carousel-templates.md |
| **Carrusel de productos** | Marketing | Body + hasta 10 tarjetas de producto (imagen, título y precio desde el catálogo) con botón View o URL. **Se crea con 2 tarjetas y se envía con hasta 10.** Con View, el pedido se hace dentro de WhatsApp y llega por el webhook `order`; con URL no llega webhook. | Catálogo de Meta | …/whatsapp/catalogs/product-card-carousel-template-messages.md |
| **Limited-time offer (LTO)** | Solo marketing | Body de 600 caracteres; texto de oferta de 16; código de 15; header image o video opcional; **sin footer**; botón URL (y copy code opcional). Expiración como timestamp Unix en ms al enviar; el contador se pone rojo en la última hora. **No se ve en web ni desktop.** | — | …/whatsapp/templates/marketing-templates/limited-time-offer-templates.md |
| **Cupón** | Marketing | 1 botón copy code (código de hasta 20 caracteres), que se puede combinar con quick reply. No se ve en WhatsApp Web. | — | …/whatsapp/templates/marketing-templates/coupon-templates.md |
| **Catálogo** | Marketing | Miniatura de un producto (`thumbnail_product_retailer_id`), body de 1.024, footer de 60 y botón View catalog. | Inventario subido a Meta | …/whatsapp/catalogs/catalog-template-messages.md |
| **SPM** | Marketing | 1 producto (imagen, título y precio del catálogo), body de 160, footer de 60, botón View. WhatsApp 2.22.24 o superior. | Catálogo de Meta | …/whatsapp/catalogs/spm-template-messages.md |
| **MPM** | Marketing | Header de 60 (1 variable), body de 1.024, footer de 60; hasta 30 productos en 10 secciones; no se puede reenviar. | Catálogo de Meta | …/whatsapp/catalogs/mpm-template-messages.md |
| **Flows (formularios)** | En la documentación solo aparece con marketing | Botón FLOW. Requiere negocio verificado y buena calidad. Las plantillas "Forms" de la Template Library solo están disponibles para cuentas con límites de mensajería ya elevados. | Flow publicado | …/whatsapp/flows/guides/sendingaflow · …/whatsapp/templates/template-library.md |
| **Call permission request** | Marketing o utility | Pide permiso para llamar fuera de la ventana; body obligatorio. | Calling API | …/whatsapp/templates/marketing-templates/call-permission-request-message-template.md |
| **Location (header)** | Marketing o utility | Mapa genérico; coordenadas al enviar. | — | …/whatsapp/templates/components.md |
| **Authentication** | Authentication | Library + OTP; *linked device security* (solo llega al dispositivo principal); TTL de 30 s a 15 min. | — | …/whatsapp/templates/authentication-templates/authentication-templates.md |

**Para Kenex (relojes Casio y Cubitt):** los formatos con más valor son el carrusel de media con URL a Shopify (no exige catálogo de Meta), LTO para promociones con fecha, cupón y, si se conecta un catálogo de Meta, SPM y carrusel de productos.

### 1.6 Creación, media, edición y borrado

- **Crear:** `POST /<WABA_ID>/message_templates` con `name`, `language`, `category`, `parameter_format` y `components`. https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md
- **Media de ejemplo:** se sube primero con Resumable Upload API (https://developers.facebook.com/docs/graph-api/guides/upload) y el handle va en `header_handle`. **Al enviar**, la media va por `id` (subida a `/<PHONE_NUMBER_ID>/media`) o por `link`. Meta recomienda los IDs para el throughput alto. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-media.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput.md
- **Editar:**
  - Solo plantillas `APPROVED`, `REJECTED` o `PAUSED`, y solo su categoría, componentes o TTL.
  - Los componentes se reemplazan completos.
  - La categoría de una plantilla aprobada no se puede editar.
  - "Approved templates can be edited up to 10 times in a 30-day window, or 1 time in a 24-hour window"; las rechazadas o pausadas, sin límite.
  - La edición vuelve a pasar por revisión.

  https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management.md
- **Borrar:**
  - Por nombre se borran **todos los idiomas**.
  - Para borrar uno solo: `hsm_id` + `name`. En lote: `hsm_ids`, hasta 100.
  - Si quedaban envíos sin entregar, la plantilla pasa a `PENDING_DELETION` y Meta sigue intentando entregarlos por 30 días.
  - Una plantilla `DISABLED` no se puede borrar.

  misma URL.
- **Duplicar con otro precio máximo (solo MM API):** `source_template_id` crea un clon ya `APPROVED`, sin nueva revisión (changelog de MM API, 17-jul-2026). https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/changelog.md

### 1.7 Revisión, estados y rechazos

- **Tiempo:** "up to 24 hours"; las apelaciones se resuelven en 24 h y deben incluir un ejemplo. El tiempo real (suele ser de minutos) está **SIN VERIFICAR**. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review.md
- **Estados (enum de la API):** `APPROVED`, `ARCHIVED`, `DELETED`, `DISABLED`, `IN_APPEAL`, `LIMIT_EXCEEDED`, `PAUSED`, `PENDING`, `PENDING_DELETION`, `REJECTED`. https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md
  El webhook de estado agrega los eventos `FLAGGED`, `LOCKED`/`UNLOCKED`, `REINSTATED` y `UNARCHIVED`. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_status_update.md
- **Motivos de rechazo (`reason`):** `ABUSIVE_CONTENT`, `INCORRECT_CATEGORY`, `INVALID_FORMAT`, `PROMOTIONAL`, `SCAM`, `TAG_CONTENT_MISMATCH` y `NONE` (pausa); `CATEGORY_NOT_AVAILABLE` está deprecado. Vienen con `reason_info` (explicación) y `recommendation_info` (qué corregir), útiles para mostrarlos tal cual en Kenex. misma URL.
- **Causas comunes de rechazo** (template-review):
  - Llaves descuadradas.
  - Caracteres `# $ %` en los parámetros.
  - Variables fuera de orden ({{1}}, {{2}}, {{5}}).
  - Demasiadas variables para el largo del texto.
  - Plantilla que empieza o termina con una variable.
  - Variables pegadas sin texto entre ellas (ejemplo literal del webhook: "parameters placed next to each other (like {{1}}{{2}})").
  - Infracciones de la Commerce Policy.
  - Pedir identificadores sensibles completos.
  - Tono amenazante.
  - Exceso de largo o de emojis.
  - **Duplicado:** mismo body y footer que otra plantilla.

  https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review.md

### 1.8 Calidad, pausas y pacing

- **Quality rating:** `GREEN`, `YELLOW`, `RED`, `UNKNOWN`, según uso, feedback (bloqueos y reportes) y engagement (lectura). Se consulta en `quality_score` y cambia por webhook `message_template_quality_update` (`previous_quality_score`, `new_quality_score`). https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-quality.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_quality_update.md
- **Pausas automáticas** al llegar a la calidad más baja: 1.ª vez, 3 horas; 2.ª vez, 6 horas; 3.ª vez, **deshabilitada** (`132016`; hay que crear una plantilla nueva). Mientras está pausada, los envíos fallan con `132015`, no se cobran y no cuentan para el límite. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pausing.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes.md
- **Template pacing:** aplica a marketing, y a utility solo si ya hubo una utility pausada. Pasado un umbral no publicado, los mensajes quedan retenidos (`message_status: held_for_quality_assessment` en la respuesta del envío). Con buen feedback se liberan, con malo se descartan (`132015`). Meta apunta a que salgan en menos de 1 hora en el percentil 99. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pacing.md
- **Portfolio pacing:** ver §0.6. El descarte llega con `135000`; durante la revisión el portafolio **no puede enviar ni crear plantillas**. Se está desplegando "gradually over the coming weeks". https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/portfolio-pacing.md

### 1.9 Webhooks de plantillas (suscribir todos)

| Campo | Para qué | Fuente |
|---|---|---|
| `message_template_status_update` | Aprobada, rechazada (con motivo), pausada (`FIRST_PAUSE`, `SECOND_PAUSE`, `RATE_LIMITING_PAUSE`, `UNPAUSE`), deshabilitada, archivada | …/whatsapp/webhooks/reference/message_template_status_update.md |
| `message_template_quality_update` | Cambio de calidad | …/whatsapp/webhooks/reference/message_template_quality_update.md |
| `template_category_update` | Recategorización (anuncio y cambio aplicado) | …/whatsapp/webhooks/reference/template_category_update.md |
| `message_template_components_update` | Cambios de componentes | índice llms.txt |
| `user_preferences` | El usuario detiene o reanuda el marketing | …/whatsapp/webhooks/reference/user_preferences.md |
| `messages` (statuses) | Estado por mensaje y precio | …/whatsapp/webhooks/reference/messages/status.md |
| `account_update` | Por ejemplo `MM_LITE_TERMS_SIGNED` | …/whatsapp/marketing-messages/onboarding.md |
| `business_capability_update` / `account_alerts` | Cambios del límite de mensajería | …/whatsapp/messaging-limits.md |

### 1.10 Template Library, grupos y comparación

- **Template Library:** plantillas de utility y authentication ya redactadas, con texto fijo y parámetros. Se aprueban sin revisión **salvo que se personalicen** ("If you choose Customize template, your template will have to go through review"). Los valores de los parámetros se validan al enviar: si exceden el rango, el envío falla. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-library.md
- **Template groups:** agrupan plantillas (cada una en un solo grupo) para medirlas juntas; sirven para las variantes A/B. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-groups.md
- **Template Comparison API:** compara 2 plantillas de la misma cuenta por tasa de bloqueo, envíos y principal motivo de bloqueo. Exige **al menos 1.000 envíos** de cada una; ventanas de 7, 30, 60 o 90 días. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-comparison.md

### 1.11 TTL (validez del mensaje si el teléfono está apagado)

| Categoría | Por defecto | Rango | Dónde se configura |
|---|---|---|---|
| Authentication | 10 min | 30 s a 15 min | Cloud API |
| Utility | 30 días | 30 s a 12 h | Cloud API |
| Marketing | 30 días | 12 h a 30 días | **Solo MM API** |

Se configura con `message_send_ttl_seconds` en la plantilla. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/time-to-live.md
→ Si una promoción "solo hoy" sale por Cloud API, puede llegar días después. Mientras Kenex use Cloud API, la mitigación es usar LTO con fecha de expiración y no programar ofertas de 24 h cerca de su vencimiento.

---

## 2. Envío de campañas

### 2.1 Marketing Messages API (antes "MM Lite") vs Cloud API

La documentación actual ya no usa el nombre "MM Lite", pero lo conserva en los identificadores: `marketing_lite` en webhooks, `MARKETING_MESSAGES_LITE_API` en analytics y `MM_LITE_TERMS_SIGNED`.

| Aspecto | MM API | Cloud API | Fuente |
|---|---|---|---|
| Estado | GA desde el 19-nov-2025 | Marketing hasta el 13-oct-2027 (ver §0.2) | …/whatsapp/marketing-messages/overview.md |
| Endpoint | `POST /<PHONE_NUMBER_ID>/marketing_messages`; **solo plantillas de marketing** (otras: error `131055` / `134100`) | `POST /<PHONE_NUMBER_ID>/messages` | …/whatsapp/marketing-messages/send-marketing-messages.md · …/whatsapp/support/error-codes.md |
| Fallback | `product_policy`: `CLOUD_API_FALLBACK` (por defecto) o `STRICT` | — | …/whatsapp/marketing-messages/send-marketing-messages.md |
| Entrega | "Quality-based delivery": "up to 9% more messages versus Cloud API" (la cifra viene de una prueba de Meta en India, ene-2025) | Sin optimización | …/whatsapp/marketing-messages/features.md |
| GIF / TTL de marketing | Sí / 12 h a 30 días | No / no | misma |
| Métricas | Enviados, entregados, leídos, clics; **conversiones web/app** (vía Pixel/CAPI/SDK); benchmarks y recomendaciones | Enviados, entregados, leídos, clics (agregados) | misma · …/whatsapp/marketing-messages/view-metrics.md |
| Clic por mensaje (webhook) | Sí, "limited availability", solo mensajes de los últimos 7 días | No | …/whatsapp/marketing-messages/track-click-events.md |
| Precio | Mismo rate card; opcional **max price** (`optimization_spec` con `bid_amount`; open beta desde el 1-oct-2026) | Rate card fijo | …/whatsapp/pricing.md · changelog de MM |
| Requisitos | Messaging account activo en un país elegible, número registrado en Cloud API, plantilla de marketing aprobada, webhook `messages`, aceptar ToS. Al aceptar se crean **ad accounts de solo lectura** en el portafolio. | — | …/whatsapp/marketing-messages/get-started.md · …/whatsapp/marketing-messages/onboarding.md · …/whatsapp/marketing-messages/measure-conversion.md |
| Onboarding directo | App Dashboard → WhatsApp → Quickstart → "Improve ROI with Marketing Messages API" → aceptar ToS. Estado en `GET /<WABA_ID>?fields=marketing_messages_onboarding_status` (`ELIGIBLE` / `ONBOARDED`). Meta estima ~2 semanas para dejar la integración en producción. | — | …/whatsapp/marketing-messages/onboarding.md · overview |
| Ruteo | Elegir endpoint por la **última** categoría. Tras el onboarding, `disable_marketing_messages_on_cloud_api=true` hace que `/messages` rechace marketing con `131063`. | — | …/whatsapp/marketing-messages/route-template-messages.md |

**Conviene MM API para Colombia, Panamá y México:** es la única vía de marketing desde el 13-oct-2027, tiene mejor entrega y métricas, y no cuesta más. **Venezuela:** ver §0.1; mientras no haya confirmación de Meta, Venezuela queda en Cloud API, con fecha de caducidad.
**Cuidado:** si una plantilla de MM API usa `bid_spec`/max price, no se puede enviar a BSUID (`131062`). https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/send-marketing-messages.md

### 2.2 Límites de envío

| Límite | Valor | Fuente |
|---|---|---|
| **Messaging limit** (por portafolio, compartido entre países si están en el mismo) | Usuarios únicos **fuera de la ventana de servicio** en 24 h móviles: 250 → 2.000 → 10.000 → 100.000 → ilimitado. Sube un nivel en ≤ 6 h si la calidad es alta y se usó ≥ 50 % del límite en los últimos 7 días. Se consulta en `whatsapp_business_manager_messaging_limit`. | …/whatsapp/messaging-limits.md |
| Throughput | 80 mps por número (cuenta **entrante y saliente**); 1.000 mps si se escriben ≥ 100.000 usuarios únicos fuera de ventana en 24 h, con calidad YELLOW o mejor y límite ilimitado. Error `130429`. | …/whatsapp/throughput.md |
| Pair rate limit | Demasiados mensajes al mismo usuario en poco tiempo: `131056`. La cifra exacta no está publicada (**SIN VERIFICAR**). | …/whatsapp/support/error-codes.md |
| **Per-user marketing limit** | WhatsApp limita cuántas plantillas de marketing recibe una persona **de todos los negocios**, adaptado a su engagement. No se publica la cifra. Error `131049`; **esperar 24 h** antes de reintentar, porque reintentar antes puede bloquear a ese usuario 24 h. No cuentan las de marketing enviadas dentro de la ventana de servicio. Desde marzo de 2027, en MM API, `131066` reemplaza a `131049` cuando la causa es la calidad o el precio. | …/whatsapp/templates/marketing-templates/per-user-limits.md · changelog de MM (20-nov-2026) |
| **EE. UU.** | No se entrega marketing a números de EE. UU. (+1 con código de área de EE. UU.); error `131049`. **Ojo:** República Dominicana (809/829/849) y Puerto Rico (787/939) también son +1, pero no están bloqueados. | …/whatsapp/templates/marketing-templates/per-user-limits.md · …/whatsapp/pricing.md |
| Experimento de Meta | Un porcentaje pequeño de usuarios no recibe marketing de ningún negocio salvo con ventana de servicio o FEP abierta: `130472`, sin cobro; reintentar da el mismo error. | …/whatsapp/support/experiments.md |
| Países sancionados | Cloud API: Cuba, Irán, Corea del Norte, Siria y regiones de Ucrania. MM API: además **Venezuela**. | …/whatsapp/support.md · …/whatsapp/marketing-messages/get-started.md |
| Spam | `131048`: restricción por mensajes bloqueados o marcados como spam | …/whatsapp/support/error-codes.md |

### 2.3 Opt-in y opt-out

- **Opt-in (política):**
  - Debe decir claramente que la persona acepta recibir mensajes **y el nombre del negocio**.
  - Debe cumplir la ley aplicable.
  - El método es libre (web, SMS, IVR, presencial o en papel).
  - Meta **recomienda** un opt-in separado por categoría.
  - La página no exige guardar evidencia; Kenex debe guardarla igual (cuándo, dónde, con qué texto), porque es la defensa ante un reclamo.

  https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in.md
- **Opt-out que da Meta:** el ajuste **Offers and announcements** permite marcar "Interested"/"Not interested" (afecta el per-user limit y **no** genera webhook) o **detener o reanudar** el marketing (sí genera el webhook `user_preferences`, con `category: marketing_messages`). Si se le envía marketing después: falla con `131050` "This recipient has chosen to stop receiving marketing messages…", y **no se debe reintentar**. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/user_preferences.md
- **Opt-out propio:** Meta sugiere un quick reply para darse de baja ("A common use case is a button that allows your customer to easily opt-out of any marketing messages"). https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md
  Que exista un botón nativo "Detener promociones" creado por Meta en el API vigente: **SIN VERIFICAR** (no aparece en la documentación actual).
- **Cómo lo maneja Kenex:**
  - Cada plantilla de marketing lleva el quick reply "No recibir promociones", con payload `optout:<recipient_id>`.
  - También se reconocen palabras clave entrantes ("BAJA", "STOP", "NO MAS").
  - Con `user_preferences` stop, o con un `131050`, el contacto pasa a `opted_out` para marketing **en esa marca y país**.
  - La baja se aplica antes de armar cualquier audiencia y se confirma al usuario con un mensaje de servicio.
  - Utility y servicio siguen funcionando para ese contacto.

### 2.4 Métricas disponibles

| Métrica | Granularidad | Cómo | Fuente |
|---|---|---|---|
| `sent` / `delivered` / `read` / `failed` (+ `played` en audio) | **Por mensaje** | Webhook de status con `errors[].code`, `pricing.category` (`marketing`, `marketing_lite`, `utility`…), `pricing.type` y `biz_opaque_callback_data`, el valor que se mandó al enviar y que sirve para marcar la campaña | …/whatsapp/webhooks/reference/messages/status.md |
| Retenido por pacing | Por mensaje | `message_status: held_for_quality_assessment` en la respuesta del envío | …/whatsapp/templates/template-pacing.md |
| Respuesta y quick reply | Por mensaje | Webhook `messages` tipo `button`, con `context.id` = wamid de la plantilla tocada y `button.payload` | …/whatsapp/webhooks/reference/messages/button.md |
| Clics en URL y quick reply | **Agregado diario por plantilla** | `GET /<WABA_ID>/template_analytics` (`metric_types`: `SENT`, `DELIVERED`, `READ`, `CLICKED`, `COST` y conversiones solo en MM). Hay que activarlo una vez con `POST /<WABA_ID>?is_enabled_for_insights=true` (**irreversible**). 90 días de historia. Clics solo en marketing y utility. Lecturas y clics se cuentan hasta 7 días después del envío. Se desactiva por plantilla con `cta_url_link_tracking_opted_out`. | …/whatsapp/analytics.md |
| Clic por destinatario | Por mensaje | Solo MM API (webhook con `click_id`, que también se agrega a la URL), en "limited availability". Alternativa: redirect propio. | …/whatsapp/marketing-messages/track-click-events.md |
| Conversiones | Por plantilla | Solo MM API: Meta agrega un click ID (`fbclid`) a las URLs y atribuye compras reportadas por **Pixel, Conversions API o SDK** del mismo portafolio. Los acortadores no deben perder el `fbclid`. No existe una "Conversions API para WhatsApp" aparte: se usan los eventos de Pixel/CAPI web. | …/whatsapp/marketing-messages/measure-conversion.md |
| Benchmarks | Por plantilla | Solo MM API: percentil 75 de lectura y clic de negocios similares (país, industria), con 30 días de historia | …/whatsapp/marketing-messages/view-metrics.md |
| Costo | Diario | `pricing_analytics` (dimensiones `PRICING_CATEGORY`, `PRICING_TYPE`, `TIER`, `COUNTRY`), 1 año de historia | …/whatsapp/analytics.md |

**Limitación de analytics:** no se soportan cuentas de la UE ni de Japón (no afecta a Kenex). misma URL.

### 2.5 Precios (rate card USD vigente desde el 1-oct-2026)

Cobro **por mensaje entregado**, según la categoría y el país del **destinatario** (código de país). "Marketing rates apply across Cloud API and Marketing Messages Lite API" (nota del propio rate card). https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md

| Mercado (destinatario) | Marketing | Utility | Authentication | Service |
|---|---|---|---|---|
| Rest of Latin America (**Venezuela, Panamá**, R. Dominicana, Costa Rica…) | **0,0740** | 0,0113 | 0,0113 | 0,0113 |
| **Colombia** (mercado propio) | **0,0125** | 0,0008 | 0,0008 | 0,0008 |
| México | 0,0397 | 0,0085 | 0,0085 | 0,0085 |
| North America | 0,0250 | 0,0034 | 0,0034 | 0,0034 |
| Brasil | 0,0625 | 0,0068 | 0,0068 | 0,0068 |

- **Dentro y fuera de la ventana:**
  - Las plantillas de marketing y authentication se cobran siempre, salvo en el FEP.
  - Utility dentro de la ventana de servicio **se cobra de nuevo desde el 1-oct-2026**.
  - Los mensajes de servicio (no plantilla) tienen 1.000 gratis por número al mes y se cobran desde el 1.001.
  - Dentro de un **FEP** (respuesta a un usuario que llegó por un anuncio Click-to-WhatsApp, abierto hasta 7 días según la documentación para desarrolladores) no se cobra marketing, utility, authentication ni service.
  - La página comercial sigue diciendo **72 h** (verificado de nuevo el 5-dic-2026: https://whatsappbusiness.com/products/platform-pricing/). Contradicción abierta.

  https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
- **Descuentos por volumen:** **solo en utility y authentication**, por mercado y categoría, sumando todo el portafolio, y se reinician cada mes. Rest of LatAm utility: tarifa de lista hasta 100.000 al mes; −5 % hasta 1 M (0,0107); −10 % hasta 4,5 M; hasta −25 % (0,0085) desde 30 M. **Marketing no tiene volume tiers** (en analytics aparece como `0:MAX`). Rate card USD de volume tiers · https://developers.facebook.com/documentation/business-messaging/whatsapp/analytics.md
- **Max price (MM API):** fija un precio máximo por entrega (Meta cobra ese valor o menos), con multiplicadores por país; open beta desde el 1-oct-2026. Si se usa, puede bajar la entrega. Changelog de MM.
- **1-ene-2027:** Colombia sube utility, authentication y service; hay ajustes cambiarios en USD, INR e IDR. https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
- **Moneda:** el rate card existe en COP y en otras 15 monedas; la moneda del Messaging account no se puede cambiar (ver 03 §1.2).

**Ejemplo de costo por campaña** (10.000 destinatarios, 100 % entregados, marketing): Venezuela o Panamá US$740 · Colombia US$125 · México US$397. Kenex debe mostrar este estimado antes de enviar.

### 2.6 Errores que la plataforma debe manejar distinto

Fuente: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes.md (y páginas citadas arriba)

| Código | Significado | Acción de Kenex |
|---|---|---|
| `131049` / `131066` | Per-user limit o calidad/precio | No reintentar antes de 24 h; marcar `skipped_meta_limit` y solo reintentar si la campaña sigue vigente |
| `131050` | El usuario detuvo el marketing | Baja de marketing para esa marca y país; nunca reintentar |
| `130472` | Experimento de Meta | Excluir de marketing; sin reintento |
| `131026` | El número no tiene WhatsApp, no aceptó los ToS o usa una versión vieja | Marcar el contacto `wa_unreachable`; reintento manual |
| `131047` | Ventana vencida (mensaje que no es plantilla) | No aplica a plantillas |
| `130429` | Throughput | Backoff y bajar la tasa |
| `131056` | Pair rate | Esperar y reintentar con ese usuario |
| `131048` | Spam / calidad | **Pausar la campaña** y alertar |
| `131064` | Sanción por categorías | Pausar todo utility y alertar al admin |
| `132015` / `132016` | Plantilla pausada o deshabilitada | **Detener la campaña**; reprogramar al reanudarse o cambiar de plantilla |
| `132000` / `132012` / `132018` | Parámetros mal | Bug: no reintentar; validar antes |
| `132001` | Plantilla o idioma no aprobado | Volver a sincronizar las plantillas |
| `131063` / `134100` / `131055` | Endpoint equivocado para la categoría | Releer la categoría y reenrutar |
| `134101` | Plantilla sincronizándose (MM API, hasta 10 min) | Reintentar en minutos |
| `135000` | Descartado por pacing de portafolio | Pausar las campañas del portafolio |
| `131042` | Problema de pago | Alertar a finanzas |
| `130497` / `368` / `131031` | Restricción por país o por política | Detener y escalar |

---

## 3. Recomendación de diseño para Kenex

### 3.1 Principios

1. **Meta es la fuente de verdad del estado y la categoría de las plantillas; Kenex lo es del borrador, la audiencia y el resultado por destinatario.**
2. **La plantilla es por país:** cada Messaging account tiene las suyas. Kenex ofrece "copiar a otro país", que crea una plantilla nueva con revisión propia.
3. **El envío lo aprueba un supervisor** (rol "Campañas" del PLAN §6): el creador arma la campaña y el supervisor la aprueba.
4. **Se aplica primero la política de contacto y después se envía:** opt-in, bajas, frecuencia propia y exclusiones van antes que cualquier llamada a Meta.
5. **Dos endpoints desde el día 1** (`/messages` y `/marketing_messages`) y un registro por mensaje de **por cuál salió**.

### 3.2 Modelo de datos (convención del PLAN.md)

```
wa_templates(id, channel_account_id, messaging_account_id, brand_id, country_id,
             name, category_requested, category_current, sub_category, parameter_format,
             kind[standard|media_carousel|product_carousel|lto|coupon|catalog|spm|mpm|flow|call_permission|auth],
             status, quality, rejected_reason, reason_info, recommendation_info,
             meta_template_id, ttl_seconds, link_tracking_opted_out, template_group_id,
             edits_log jsonb, created_by, approved_at, last_synced_at)
  UNIQUE(messaging_account_id, name, language)   -- la versión por idioma vive en wa_template_versions
wa_template_versions(id, template_id, language, components jsonb, examples jsonb, var_bindings jsonb,
             media_handles jsonb, status, submitted_at, decided_at, version_no)
   -- var_bindings: {"first_name": {"source":"contact.name","fallback":"cliente"}, "1": {...}}
wa_template_events(template_id, kind[status|quality|category|components], payload jsonb, at)

audiences(id, country_id, brand_id, name, definition jsonb, kind[dynamic|static|upload], created_by)
audience_snapshots(id, audience_id, computed_at, count, sql_hash)

campaigns(id, country_id, brand_id, channel_account_id, name, objective[sales|reactivation|launch|info],
          status[draft|pending_approval|scheduled|sending|paused|done|cancelled],
          send_mode[now|scheduled|recurring], scheduled_at, tz, quiet_hours jsonb,
          rate_limit_mps, max_recipients, budget_usd, est_cost_usd,
          frequency_cap_days, attribution_window_h, holdout_pct,
          approved_by, approved_at, created_by)
campaign_variants(id, campaign_id, template_version_id, weight_pct, label, var_overrides jsonb)
campaign_recipients  PARTITION BY RANGE (created_at)
  (id, campaign_id, variant_id, contact_id, wa_id, bsuid, phone_e164, dest_market,
   status[queued|skipped|sending|accepted|held|sent|delivered|read|failed|replied|clicked|converted|opted_out|holdout],
   skip_reason, send_path[cloud|mm], wamid, error_code, error_title, pricing_category,
   price_usd_est, click_token, first_click_at, clicks, replied_at, conversation_id,
   order_ref, order_amount, sent_at, delivered_at, read_at, failed_at, attempts, next_attempt_at)
  UNIQUE(campaign_id, contact_id)          -- idempotencia: un destinatario por campaña
  UNIQUE(wamid)
campaign_clicks(recipient_id, token, url, ua_hash, at)
consents(id, contact_id, country_id, brand_id, channel['whatsapp'], purpose[marketing|utility],
         status[opted_in|opted_out], source[web_form|checkout|chat|in_store|import|meta_user_pref|quick_reply|keyword],
         evidence jsonb, text_shown, captured_by, at)
   -- último registro por (contact, brand, purpose) = estado vigente; nunca se borra (auditoría)
contact_marketing_state(contact_id, brand_id, last_marketing_at, marketing_7d, last_131049_at,
                        wa_unreachable_at)     -- caché para filtrar rápido
```

Cambios en tablas existentes del PLAN:
- `conversations`: agregar **`campaign_id`, `campaign_recipient_id`, `attribution[context|payload|window]`**.
- `messages`: agregar **`campaign_recipient_id`** en el mensaje saliente de plantilla.
- `contact_identities`: guardar también el **BSUID** (`user_id`). Desde 2026 un usuario con username puede no traer teléfono, y Meta exige soportar BSUID a todo negocio integrado directamente. https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids.md

### 3.3 Audiencias (segmentos por filtros)

`definition` es un árbol AND/OR sobre fuentes ya espejadas en Kenex:
- **Contacto:** país, marca, etiquetas, ciudad, `type`, fecha de alta, consentimiento.
- **Conversaciones:** última entrante hace X días, vertical, intent, `outcome`, `labels`, **etapa actual o histórica** (`pipeline_stages`, `stage_events`) y asesor.
- **Pedidos (Shopify/Odoo):** compró producto o colección, monto acumulado, última compra hace X días, carrito o pedido sin pagar.
- **Engagement de campañas previas:** leyó, hizo clic o respondió en las últimas N campañas.

Exclusiones que aplica el sistema siempre, sin que el usuario pueda quitarlas:
- Sin opt-in de marketing vigente para la marca.
- Opt-out (propio o de Meta).
- `131049` en las últimas 24 h.
- `wa_unreachable`.
- Números de EE. UU. (+1 con área de EE. UU.; DR y PR sí reciben).
- Países sancionados.
- **Tope de frecuencia propio** (sugerido: 1 marketing cada 7 días por contacto, sumando Casio y Cubitt), porque el límite de Meta es por persona y entre todos los negocios.
- Contactos con conversación abierta en manos de un asesor (para no interrumpir una venta).

Al aprobar la campaña se **congela un snapshot** en `campaign_recipients`; la campaña nunca se recalcula durante el envío. La vista previa muestra el conteo por exclusión ("1.240 sin opt-in, 85 con baja…") y el costo estimado por mercado.

### 3.4 Constructor visual y validación previa

- **Editor por pasos:** tipo → header → body → footer → botones → variables → ejemplos → idioma. **Vista previa tipo teléfono** con los datos de un contacto real o de ejemplo, avisos de "no visible en WhatsApp Desktop o Web" (4 o más botones, quick reply mezclado, LTO, cupón) y truncado a 2 botones cuando hay más de 3.
- **Validación local antes de enviar a revisión** (cada regla viene de §1):
  - Nombre `^[a-z0-9_]{1,512}$`, que no exista en ese idioma ni se haya borrado en los últimos 30 días.
  - Header de texto ≤ 60 caracteres con 1 variable; body ≤ 1.024 (600 en LTO; 160 en SPM); footer ≤ 60; botones ≤ 25.
  - Variables:
    - Named en minúsculas con `_`, sin repetir.
    - Positional consecutivas desde 1.
    - Ninguna al inicio ni al final del body ni dos pegadas.
    - Sin `# $ %` en los ejemplos.
    - Proporción razonable de texto por variable (advertencia).
    - Ejemplo obligatorio para cada una.
  - Botones:
    - ≤ 10 en total; ≤ 2 URL; ≤ 1 phone; ≤ 1 copy code; ≤ 10 quick reply.
    - Agrupación correcta.
    - Variable de URL solo al final.
    - Call permission sin otros interactivos.
    - LTO sin footer.
  - Carrusel: 2 a 10 tarjetas con componentes idénticos (body en todas o en ninguna).
  - Authentication: sin URL, media ni emojis.
  - Utility sin lenguaje promocional (clasificador IA que **sugiere** la categoría y advierte, sin decidir).
  - Anti-duplicado: mismo body y footer que otra plantilla de la cuenta.
- **Media:** subir con Resumable Upload API para crear la plantilla; para enviar, subir con `/media` y reutilizar el ID (o caché).
- **Motivos de rechazo** con `reason_info` y `recommendation_info` en pantalla, y botón "editar y reenviar". Contador de ediciones de plantillas aprobadas (1 cada 24 h, 10 cada 30 días).

### 3.5 Flujo de envío (cola y pacing)

1. **Aprobación** → `scheduled`. A la hora fijada, un job materializa `campaign_recipients` (`queued`/`skipped`) en lotes.
2. **Verificaciones previas:**
   - La plantilla está `APPROVED` y su `category_current` se relee de Meta.
   - Calidad ≠ RED (en YELLOW se pide confirmación).
   - Margen del messaging limit del portafolio: cupo de 24 h menos los únicos ya contactados fuera de ventana, **sumando todos los países y campañas del portafolio**.
   - Saldo y método de pago.
3. **Worker de larga vida por `phone_number_id`** (no Netlify Functions, ver 03 §8), con *token bucket*:
   - Tasa por defecto 20 a 40 mps: deja aire bajo los 80 mps, que también consume el tráfico entrante del agente.
   - Lotes pequeños al principio (por ejemplo 200 a 500) y esperar 15 a 30 minutos los webhooks de calidad antes de acelerar, por el pacing de plantilla y de portafolio.
4. **Ruteo por destinatario:**
   - Marketing + MM API onboarded + destino elegible → `/marketing_messages` con `product_policy=STRICT`.
   - Si no → `/messages`.
   - Se guarda `send_path`.
5. **Idempotencia:** `UNIQUE(campaign_id, contact_id)`; reintento solo ante un fallo confirmado; `biz_opaque_callback_data = cr:<recipient_id>` para conciliar webhooks.
6. **Respuesta:**
   - `accepted` → se guarda el `wamid`.
   - `held_for_quality_assessment` → estado `held`.
   - Error síncrono → política de §2.6.
7. **Webhooks:** actualizan el estado por destinatario (los webhooks pueden llegar en desorden: se ordenan por `timestamp` y nunca se retrocede de `read` a `delivered`).
8. **Corte automático** con `132015`/`132016`, `131048`, `135000`, pausa de plantilla por webhook o calidad que cae a RED: la campaña pasa a `paused` y avisa al supervisor. Botón de **pausa de emergencia** global por portafolio.
9. **Cierre:** a las 72 h se consolidan las métricas y se marcan como `expired` los `sent` sin `delivered`.

### 3.6 Programación por zona horaria

- La campaña se programa en la zona del país (`countries.timezone`: America/Caracas, America/Panama, America/Bogota). Si una campaña cruza países, cada país es una campaña hija, porque sus Messaging accounts y plantillas son distintos.
- **Horario permitido** configurable (sugerido de 9:00 a 20:00 hora local, sin domingos de madrugada). Si el envío no termina dentro de la ventana, se pausa y sigue al día siguiente.
- Recurrentes (por ejemplo, cumpleaños o reactivación a los 90 días): job diario que agrega destinatarios nuevos al mismo `campaign_id`.

### 3.7 A/B de plantillas

- **Variantes** = plantillas distintas (o la misma con distintos valores de variables) en `campaign_variants` con peso. Asignación determinística por `hash(contact_id, campaign_id)`.
- **Holdout** opcional (por ejemplo 5 % sin envío) para medir la venta incremental contra quien no recibió nada.
- Comparar por tasa de lectura, respuesta, clic propio, **pedido atribuido** y tasa de bajas o bloqueos.
- Modo "prueba y ganador": enviar al X % y, a las N horas, mandar la mejor variante al resto.
- Agrupar las variantes en un **template group** y, si cada una supera 1.000 envíos, consultar la **Template Comparison API** (tasa de bloqueo). https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-comparison.md
- Ojo: cada variante es una plantilla aprobada aparte y cuenta para el límite de 6.000.

### 3.8 Enlazar las respuestas a la campaña

Orden de atribución cuando entra un mensaje del contacto:
1. **`context.id`** del mensaje entrante = `wamid` de un `campaign_recipients` → atribución directa (verificado para el tap en quick reply; para respuestas citadas a la plantilla, la documentación del webhook de texto no se revisó en esta investigación). https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/button.md
2. **`button.payload`** con prefijo `cmp:` o `optout:` (en carruseles y en el envío se puede fijar el payload: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/media-card-carousel-templates.md).
3. **Ventana:** primera entrada del contacto dentro de `attribution_window_h` (sugerido 72 h) desde el `delivered` de la campaña más reciente → *last touch*.

La conversación que se abre (o la que ya estaba abierta) guarda `campaign_id`, `campaign_recipient_id` y `attribution`. **La hereda:** la etapa, el agente IA (que recibe el contexto de qué promoción vio el cliente), el asesor y el pedido.

**Clics y ventas:**
- La variable del botón URL lleva un token corto por destinatario, por ejemplo `kenex.app/r/{{1}}`. El redirect registra el clic y manda a Shopify con UTM, **conservando todos los query params** (incluido `fbclid` si se pasa a MM API).
- La venta se atribuye con la regla del PLAN §3.4b: pedido de Shopify u Odoo del mismo teléfono o email dentro de la ventana, porque los checkouts propios no traen UTM.

### 3.9 Panel de resultados de la campaña

- **Embudo por variante y país:** destinatarios → excluidos (por motivo) → enviados → entregados → leídos → clic → respondieron → pedido → monto.
- **Fallos por código**, con texto en español y la acción que se tomó.
- **Costo real:** suma de `pricing` del webhook por mercado, más el costo por respuesta y por pedido.
- **Bajas** generadas por la campaña (las propias + `user_preferences`) y calidad de la plantilla durante el envío.
- **Tabla por destinatario** con filtro ("quién no la recibió y por qué"), exportable, y acceso a la conversación si la hubo (respetando RLS).
- **Conciliación diaria** con `template_analytics` y `pricing_analytics` de Meta (totales) para detectar diferencias.

---

## 4. Correcciones a la investigación 03 (ya aplicadas en ese archivo)

| 03 decía | Hoy (5-dic-2026) | Fuente |
|---|---|---|
| Recategorización automática "desde el 9-abr-2025" | El proceso recurrente existe desde el 1-jul-2024; el 9-abr-2025 lo volvió el comportamiento por defecto (antes requería `allow_category_change`) | …/whatsapp/templates/template-categorization.md |
| Tarifa propia de Colombia: SIN VERIFICAR | **Verificado:** Colombia es mercado propio; Venezuela y Panamá están en Rest of Latin America | …/whatsapp/pricing.md |
| No se calculó el costo por mensaje | Rate card USD del 1-oct-2026 en §2.5 | rate card |
| (no aparecía) | Fin del marketing por Cloud API el 13-oct-2027; Messaging accounts nuevos sin marketing por Cloud API desde el 13-abr-2027 | …/whatsapp/marketing-messages/overview.md |
| (no aparecía) | Venezuela figura como sancionada en MM API (contradicción con la página de Cloud API) | …/whatsapp/marketing-messages/get-started.md |
| FEP: 7 días (dev) vs 72 h (comercial) | Sigue igual: contradicción sin resolver | ambas páginas |

---

## 5. Decisiones del dueño

1. **Venezuela:** ¿abrimos el ticket a Meta (Direct Support) para confirmar si el marketing a +58 funciona hoy y si seguirá después del 13-oct-2027? Sin esa respuesta, las campañas en Venezuela son un riesgo con fecha.
2. **Crear ya** los Messaging accounts de Panamá y Colombia (antes del 13-abr-2027), aunque esos países entren después.
3. **MM API desde el inicio** en Colombia y Panamá (implica aceptar los ToS y que se creen ad accounts de solo lectura en el portafolio de Kenex).
4. **Catálogo de Meta** conectado al WhatsApp account (habilita SPM, MPM, carrusel de productos y pedidos dentro de WhatsApp) o solo carrusel de media con link a Shopify.
5. **Política de contacto:** tope de frecuencia (sugerido 1 cada 7 días por contacto entre las dos marcas), horario permitido y quién aprueba los envíos.
6. **Fuente del opt-in de marketing** para la base actual (Odoo/Shopify): ¿hay consentimiento registrado? Sin él, la base histórica no se debe usar para marketing.
7. **Presupuesto de marketing por país,** con el costo de §2.5 (Venezuela y Panamá a US$0,074 por mensaje entregado).

---

## Anexo: puntos SIN VERIFICAR

- Si Cloud API entrega hoy a números de Venezuela y si lo seguirá haciendo (contradicción entre la página de MM API y la de soporte de Cloud API).
- Formatos y pesos máximos de la media en headers de plantillas (la página de componentes no los lista).
- Largo máximo del body de las tarjetas del carrusel de media (la página no lo muestra; en SPM es 160).
- Cuántos botones FLOW admite una plantilla, en qué categorías y si se combinan con otros botones.
- Que exista hoy un botón nativo de Meta "Detener promociones" (marketing opt-out) creable por API.
- Cifras del per-user marketing limit y del pair rate limit (Meta no las publica).
- Tiempo real de revisión de plantillas (la documentación dice "hasta 24 h").
- Disponibilidad del webhook de clic por mensaje de MM API para Kenex ("limited availability").
- FEP de 7 días (documentación para desarrolladores) frente a 72 h (página comercial).
- Sincronización de Shopify con un catálogo de comercio de Meta para las tiendas de Kenex.
- Si la Business Verification es requisito para MM API (la página de requisitos no la menciona).
