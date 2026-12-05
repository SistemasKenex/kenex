# Kenex · Investigación 03 · APIs de canales, integraciones y agente de IA

**Fecha de corte:** 5-dic-2026. Todo lo afirmado se contrastó contra documentación oficial vigente a esa fecha, con la URL al lado. Lo que no se pudo confirmar en una fuente oficial actual va marcado **SIN VERIFICAR**. Los precios de Anthropic se tomaron de la página oficial de precios ese mismo día, no de memoria.

**Escenario (actualizado por el dueño):**
- **Cliente:** Kenex, distribuidor de Casio y Cubitt, operado **por país** (Venezuela primero; luego Panamá, Colombia y otros). Cada país con sus propios números de WhatsApp, cuentas de Instagram y tienda Shopify. **Un solo Odoo**, probablemente multi-compañía.
- **Meta:** Boosty **no** será Tech Provider. Tiene acceso al Business Manager y a la cuenta de desarrollador de Kenex; las Meta Apps se crean **dentro de la cuenta de Kenex** y los tokens salen de un System User de ese portafolio.
- **Motor IA:** el dueño pidió "lo más potente de Anthropic", con memorias y "dreams", para **3.000–4.000 conversaciones/día**, priorizando rapidez y fluidez.
- **Stack previsto:** Next.js + Supabase (Postgres, Edge Functions, Realtime) en Netlify o Vercel/Cloudflare.

> Nota sobre fuentes de Meta: Meta movió casi toda su documentación a `developers.facebook.com/documentation/business-messaging/...`; muchas URLs viejas dan 404. Se citan las nuevas.

---

## 0. Lo que cambia el diseño (leer primero)

1. **Con app propia del cliente, WhatsApp no necesita App Review.** Texto oficial: "if you are using the API for yourself as a Direct Developer, you do not need Advanced access or app review." https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review.md
2. **Coexistencia (seguir usando la app WhatsApp Business en el mismo número) solo está documentada para Tech Providers y Solution Partners** ("You must already be a Solution Partner or Tech Provider"). Con app directa, un número que hoy vive en la app WhatsApp Business deja de usarse ahí al pasar a Cloud API. https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users.md
3. **WhatsApp volvió a cobrar los mensajes de servicio desde el 1-oct-2026:** 1.000 gratis por número y mes, cobro desde el 1.001; las utility dentro de la ventana también se cobran. Con 3.000–4.000 conversaciones diarias, la cuota gratis se agota en el primer día. Verificado: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
4. **Shopify se simplifica mucho:** las tiendas son de Kenex. Una app creada en el Dev Dashboard **de la organización de Kenex** usa client credentials (misma organización), no requiere aprobación de `read_all_orders` y, según la página de IP allowlist, queda fuera de esa obligación. Requisito: plan **Grow o superior** para datos protegidos de nivel 2. https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant · https://help.shopify.com/en/manual/apps/app-types/custom-apps
5. **Odoo:** si es Odoo Online, la API solo funciona en plan **Custom**; XML-RPC/JSON-RPC mueren en Odoo Online 21.1 (invierno 2027) y Odoo 22 (otoño 2028); en Odoo Cloud la política de uso considera aceptable **1 llamada/s sin paralelismo**. https://www.odoo.com/documentation/19.0/developer/reference/external_api.html · https://www.odoo.com/acceptable-use
6. **"Dreams" existe como función oficial de Anthropic, pero en research preview** (hay que pedir acceso), solo dentro de Managed Agents y sobre memory stores. https://platform.claude.com/docs/en/managed-agents/dreams.md
7. **Costo del modelo a esta escala:** con el modelo tope (Claude Fable 5.2) la estimación da ~US$38.000–51.000/mes; con Opus 5.5 ~US$20.000–27.000; con Sonnet 5.5 ~US$10.000–13.500 (supuestos en 7.5). El tier Build de Anthropic tiene tope de **US$1.000/mes**; hace falta tier Scale (tope US$200.000) antes de producción. https://platform.claude.com/docs/en/api/rate-limits
8. **Netlify Functions: 60 s síncronos no configurables.** El turno del agente no debe correr dentro del request del webhook. https://docs.netlify.com/build/functions/configuration.md

---

## 1. WhatsApp Cloud API (app propia de Kenex)

### 1.1 Qué se necesita en el escenario "Direct Developer"

| Pieza | Detalle | Fuente |
|---|---|---|
| App de Meta | Tipo Business, creada en la cuenta de desarrollador de Kenex y asociada a su portafolio. Las apps Business reciben **Standard Access automáticamente** ("Business apps are automatically approved for Standard Access"). | https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review.md |
| App Review | **No requerido** para activos propios: "you do not need Advanced access or app review". Advanced Access solo hace falta para cuentas "not owned by your business". | misma |
| Token | **System User** del portafolio de Kenex. Meta recomienda System User token para developers directos. Al generarlo se asignan `business_management`, `whatsapp_business_management` y `whatsapp_business_messaging`; el system user necesita "Manage app" sobre la app y acceso a la WhatsApp account y al Messaging account. Admin system users tienen acceso a todas las cuentas por defecto; employee system users necesitan asignación explícita ("Access to the Messaging account alone is not sufficient"). | https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens.md |
| Expiración del token | La página dice "choose a token expiration preference" sin listar opciones. Que exista la opción "Never" en el escenario actual: **SIN VERIFICAR** en la página (es práctica habitual). | misma |
| Modo de la app (Development/Live) | La documentación de WhatsApp consultada **no lo menciona**. Recomendación: pasar la app a Live (exige URL de política de privacidad y de borrado de datos) antes de recibir tráfico real; comportamiento de webhooks en modo Development con usuarios sin rol: **SIN VERIFICAR**. | — |
| Business Verification de Kenex | No es requisito para el acceso a la API propia según la página de App Review (no la menciona), **pero sí condiciona límites**: sin verificar, el portafolio queda en 250 contactos/día fuera de ventana y 2 números registrados; verificado sube a 2.000 contactos y 20 números. | https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers.md |
| Método de pago | Cada Messaging account necesita método de pago; sin él, los mensajes de servicio dejan de entregarse al pasar los 1.000 gratis del mes. | https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md |

**Plazo de Business Verification:** hasta 14 días hábiles según una página de ayuda antigua; **plazo vigente SIN VERIFICAR**. https://www.facebook.com/business/help/2058515294227817

**Por qué no Tech Provider (referencia):** Tech Provider exige Business Verification de Boosty, App Review con Advanced Access y video por permiso; a cambio permite Embedded Signup, coexistencia y un límite de 10→200 incorporaciones semanales. Para un solo cliente (Kenex) no compensa, salvo que la coexistencia sea indispensable. https://developers.facebook.com/docs/whatsapp/solution-providers

### 1.2 Varios países, números y WABAs

- **Modelo de cuentas en transición:** el WABA se está dividiendo en **WhatsApp account (WAAC)**, dueña de los números, y **Messaging account**. Fase 2 (nueva versión de Graph API) en el primer semestre de 2027; fase 3 (uso obligatorio de `messaging_account_id`) en el primer semestre de 2028. El modelo de datos de Kenex debe guardar WAAC, Messaging account y número por separado desde ya. https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/onboarding/
- **Moneda por Messaging account, inmutable:** "Currency selection is part of the Messaging account creation process; once selected, a currency cannot be changed." 16 monedas disponibles. https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
- **Límite de mensajería por portafolio** (compartido entre todos sus números): 250 → 2.000 → 10.000 → 100.000 → ilimitado contactos únicos fuera de ventana en 24 h. https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits.md
- **Tope de números registrados por portafolio:** 2 al inicio, 20 tras verificar o alcanzar 2.000. https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers.md
- **Límite de números por WABA:** **SIN VERIFICAR**.

**Opciones de estructura**

| Opción | Pros | Contras |
|---|---|---|
| A. Un portafolio de Kenex, una WABA/Messaging account **por país** | Una sola verificación de negocio; facturación y moneda por país; plantillas y nombre visible por país; un solo System User | Límite de mensajería y tope de números compartidos entre países |
| B. Un portafolio por país (por entidad legal) | Límites, verificación y facturación totalmente separados | Una verificación por país (documentos de cada entidad) y un System User/app por portafolio |
| C. Una sola WABA para todos los países | Lo más simple | Una moneda para todos; plantillas y calidad mezcladas; no recomendado |

Recomendación preliminar: **A**, salvo que cada país sea una entidad legal distinta y quieran separar facturación ante Meta (entonces B).

### 1.3 Webhooks

- **Firma:** HMAC-SHA256 del **cuerpo crudo** con el app secret, comparado contra `X-Hub-Signature-256` (`sha256=...`). Hashear antes de parsear. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/
- **Verificación del endpoint:** `hub.verify_token` → 200 con `hub.challenge`. TLS válido, sin certificados autofirmados.
- **Estructura:** `entry[].changes[].value` con `metadata.phone_number_id` (identifica país y número), `contacts`, `messages` o `statuses`. Payload hasta 3 MB. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview.md
- **Reintentos:** inmediato y luego con frecuencia decreciente durante **7 días**; deduplicar por `messages[].id` / `statuses[].id`. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/
- **Orden:** sin garantía declarada para WhatsApp (**SIN VERIFICAR** como texto explícito); ordenar por `timestamp`. Responder 200 en < 5 s (criterio documentado en Messenger).
- **Un callback por app**, con overrides por WABA o por número si se quisiera separar países (`override_callback_uri`). https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/override
- mTLS opcional; las IPs de Meta cambian. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview.md

### 1.4 Ventana de 24 h y plantillas

- Ventana de servicio de 24 h desde el último mensaje del usuario; fuera de ella, solo plantillas. https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
- Categorías marketing / utility / authentication; revisión "up to 24 hours"; 250 plantillas por Messaging account sin verificación, 6.000 verificado. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md
- Recategorización automática de plantillas aprobadas: proceso recurrente desde el 1-jul-2024; el 9-abr-2025 pasó a ser el comportamiento por defecto (antes requería `allow_category_change`). https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization.md *(corregido el 5-dic-2026; ver 10 §1.1)*
- Marketing no se entrega a números de EE. UU. https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/per-user-limits.md
- **Nuevo (5-dic-2026):** Cloud API deja de enviar marketing el **13-oct-2027**; los Messaging accounts creados desde el 13-abr-2027 ya no pueden. El marketing pasa a la Marketing Messages API, que lista a **Venezuela como región sancionada** (contradice la página de soporte de Cloud API). Detalle completo de plantillas y campañas en `10-whatsapp-plantillas-campanas.md`. https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview.md · https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/get-started.md

### 1.5 Precios (aplican al portafolio de Kenex)

Fuente: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing.md
- Cobro por mensaje entregado, por categoría y mercado del destinatario. Venezuela, Panamá y República Dominicana están en "Rest of Latin America"; **Colombia y México son mercados propios** (verificado el 5-dic-2026 en la tabla de regiones de la página de precios).
- **Tarifas USD vigentes desde el 1-oct-2026** (marketing / utility = authentication = service): Rest of LatAm 0,0740 / 0,0113 · Colombia 0,0125 / 0,0008 · México 0,0397 / 0,0085. Volume tiers solo en utility y authentication. Detalle en `10-whatsapp-plantillas-campanas.md` §2.5.
- **Desde el 1-oct-2026:** 1.000 mensajes de servicio gratis por número y mes; luego se cobran. Utility dentro de la ventana también se cobra.
- **Free entry point (CTWA / CTA de Página):** la página de desarrolladores dice hasta **7 días**; la comercial (https://whatsappbusiness.com/products/platform-pricing/) aún dice 72 h. Confirmar con Meta.
- Rate card: https://business.whatsapp.com/products/platform-pricing#rates. **Las tarifas ya están arriba (servicio en Venezuela: US$0,0113 por mensaje desde el 1.001 del mes); falta multiplicarlas por el volumen real** (con ~3.500 conversaciones/día × varios mensajes de respuesta, es una línea de costo comparable o mayor que la del modelo de IA).

### 1.6 Throughput, media, leído y typing

- **Throughput:** 80 mps por número por defecto, hasta 1.000 mps con límite ilimitado y calidad aceptable. https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput.md
- **Media:** `GET /<MEDIA_ID>` → `url` válida **5 min**, descarga con bearer token; media IDs de webhook duran 7 días. Imagen 5 MB, audio/video 16 MB, documento 100 MB. Descargar al recibir a almacenamiento propio. https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media.md
- **Leído + typing:** `POST /messages` con `status:"read"`, `message_id`, `typing_indicator:{type:"text"}`; se quita al responder o a los **25 s**. https://developers.facebook.com/docs/whatsapp/cloud-api/typing-indicators/ · https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/mark-message-as-read

### 1.7 Riesgos (WhatsApp)

- Sin coexistencia en app directa: el equipo de Kenex no podrá seguir respondiendo desde la app WhatsApp Business en esos números; todo pasa por la bandeja de Kenex.
- Cobro de servicio desde el primer día de operación a este volumen; hay que presupuestarlo con la rate card.
- Límite de mensajería y tope de números compartidos si todos los países viven en un portafolio.
- Migración obligatoria del modelo de cuentas antes de 2028.
- Si Boosty sale del proyecto, los tokens y apps quedan en la cuenta de Kenex (bueno para Kenex; para Boosty implica depender de los accesos que Kenex mantenga).

---

## 2. Instagram (app propia de Kenex)

### 2.1 Esquema de conexión

| Esquema | Host | ¿Página de Facebook? | Token | Fuente |
|---|---|---|---|---|
| Instagram API with Instagram Login | `graph.instagram.com` | No | Token de usuario IG (60 días, renovable) | https://developers.facebook.com/documentation/instagram-platform/overview.md |
| Instagram API with Facebook Login | `graph.facebook.com` | Sí | Page token | misma |
| Unified Login (Meta lo recomienda para integraciones nuevas) | `graph.facebook.com` | No | System user token del portafolio | https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login.md |

En el escenario de Kenex, **Unified Login** encaja mejor: mismo tipo de token que WhatsApp (system user del portafolio de Kenex), sin renovación cada 60 días, y es donde Meta publica lo nuevo ("New Instagram API features are released only for this setup").

### 2.2 ¿Hace falta App Review?

- La tabla oficial de App Review de Instagram marca **"Not required"** para "My app is only for a business I own or manage" con Standard Access (Instagram Login o sin login). https://developers.facebook.com/documentation/instagram-platform/app-review
- **Lo que no queda claro en la documentación:** si con Standard Access la app puede recibir y responder mensajes de **cualquier** usuario de Instagram (público) o solo de personas con rol en la app. Ni la página de App Review ni la guía "apps for your own business" lo dicen. **SIN VERIFICAR.** https://developers.facebook.com/documentation/business-messaging/instagram-messaging/app-review/apps-for-your-own-business
- Además, Meta tiene una guía de App Review específica para apps de mensajería de negocio propio (screencast mostrando conversación, procesamiento y mensajes no enviados; declarar si es automatizado o custom inbox), lo que sugiere que en algunos esquemas (Facebook Login con `instagram_manage_messages`) sí se revisa. Misma URL.
- **Acción:** probar en la primera semana con una cuenta de Instagram de Kenex y un usuario sin rol. Si no llegan o no se pueden responder los mensajes, presentar App Review (plazo general: < 1 semana, a menudo 2–3 días, https://developers.facebook.com/docs/resp-plat-initiatives/app-review/introduction).
- **Human Agent (7 días):** es un feature que se solicita en App Review en cualquier caso; requiere una custom inbox y justificar por qué un humano puede tardar hasta 7 días. Solo para respuestas humanas.

### 2.3 Permisos

- Instagram Login: `instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`. https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login.md
- Facebook Login: `instagram_basic`, `instagram_manage_messages`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement`, con `business_management` como dependencia; activar "Allow Access to Messages" en la cuenta de IG. https://developers.facebook.com/documentation/business-messaging/instagram-messaging/get-started.md

### 2.4 Ventana, comentarios, historias y límites

- Ventana de 24 h; HUMAN_AGENT extiende a 7 días solo para respuestas humanas. El agente de IA no puede usarlo. https://developers.facebook.com/documentation/business-messaging/instagram-messaging/app-review/apps-for-other-businesses
- **Private replies:** una respuesta privada por comentario, dentro de 7 días. https://developers.facebook.com/documentation/instagram-platform/private-replies.md
- **Story mentions/replies:** webhooks `story_mention` y `reply_to.story` con URL CDN (duración **SIN VERIFICAR**; descargar al recibir). https://developers.facebook.com/documentation/instagram-platform/webhooks/examples
- **Rate limits:** Send API 300 llamadas/s (texto), Private Replies 750/h en posts y reels, Conversations API 2/s. https://developers.facebook.com/documentation/business-messaging/messenger-platform/overview/rate-limiting
- Texto hasta 1.000 bytes; sin grupos; typing y mark_seen disponibles desde sep-2025. https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api.md

### 2.5 ¿Una sola Meta App para WhatsApp e Instagram (y Messenger)?

- La app Business incluye "Messenger, WhatsApp, and Instagram Graph API". https://developers.facebook.com/documentation/development/create-an-app/other-app-types.md
- Con casos de uso se pueden combinar varios "provided they are compatible", y **"Use cases cannot be removed"**. https://developers.facebook.com/documentation/development/create-an-app.md
- **Compatibilidad exacta WhatsApp + Instagram + Messenger: SIN VERIFICAR.** Probar con una app de prueba antes de crear la definitiva. Alternativa segura: una app para WhatsApp y otra para Instagram/Messenger, ambas en la cuenta de Kenex (dos app secrets para verificar webhooks).
- ¿Una app por país o una para todos? Una sola app sirve para todos los países (cada número/cuenta se identifica en el webhook). Separar apps solo si se separan portafolios (opción B de 1.2).

---

## 3. Facebook Messenger (fase posterior)

- Permisos: `business_management`, `pages_messaging`, `pages_show_list`, `pages_manage_metadata`, `public_profile`. https://developers.facebook.com/documentation/development/create-an-app/messenger-use-case.md
- Mismo endpoint de webhook que Instagram vía Facebook Login; responder en ≤ 5 s; si falla 1 hora, Meta desuscribe la app. https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks
- Ventana 24 h; HUMAN_AGENT 7 días. Tags CONFIRMED_EVENT_UPDATE, ACCOUNT_UPDATE y POST_PURCHASE_UPDATE dan error desde el 27-abr-2026. https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages.md
- Para página propia, si Messenger exige Advanced Access para conversar con el público: **SIN VERIFICAR** (misma duda que Instagram).

---

## 4. Shopify (tiendas de Kenex por país)

### 4.1 Cómo conectar

Como todas las tiendas son de Kenex, la vía es **una app creada en el Dev Dashboard de la organización de Kenex**:

- Desde el **1-ene-2026** ya no se pueden crear custom apps desde el admin; se crean en el Dev Dashboard. https://shopify.dev/changelog/posts/legacy-custom-apps-can-t-be-created-after-january-1-2026
- Rol necesario: **App developer** en la organización de Kenex (o Owner/Admin). Boosty necesita ese rol. https://help.shopify.com/en/manual/apps/app-types/custom-apps
- **Autenticación: client credentials grant.** "The client credentials grant only works when the app and the store belong to the same Shopify organization." Tokens de 24 h (`expires_in` 86399); se cachean y renuevan. https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant
- **Requisito de organización:** las tiendas de todos los países deben estar en la misma organización de Shopify ("Owning or installing a store doesn't put it in your org"). Verificar cómo están dadas de alta las tiendas de Kenex.
- **¿Una app para varias tiendas?** La distribución custom permite varias tiendas de la misma organización **Plus**; para organizaciones no Plus **SIN VERIFICAR**. Con 3–6 tiendas, lo seguro es **una app por tienda** (misma base de código). https://shopify.dev/docs/apps/launch/distribution/select-distribution-method
- **IP allowlist:** obligatorio para custom apps instaladas **fuera** de su organización; la página indica que quedan fuera las apps que el propio comercio crea en su Dev Dashboard. https://shopify.dev/docs/apps/build/dev-dashboard/ip-allowlist (confirmar en la práctica al instalar la primera app).
- **`read_all_orders`:** las apps de una organización de comercio no necesitan aprobación (solo las de organización Partner). https://shopify.dev/docs/api/usage/access-scopes
- **Datos protegidos nivel 2** (nombre, email, teléfono, dirección): para apps custom de comercio, disponibles con plan **Grow o superior**; en Basic se pierde el acceso. https://help.shopify.com/en/manual/apps/app-types/custom-apps · https://shopify.dev/docs/apps/launch/protected-customer-data
- Los requisitos de nivel 2 (logs de acceso, backups cifrados, plan de incidentes, separación prueba/producción, etc.) siguen siendo buena práctica obligatoria para Kenex. https://shopify.dev/docs/apps/launch/protected-customer-data

### 4.2 Scopes

- `read_orders` (solo pedidos de los últimos 60 días) + `read_all_orders` (todo el histórico). https://shopify.dev/docs/api/admin-graphql/latest/objects/Order
- `read_customers` (buscar por teléfono), `read_fulfillments` (webhooks de envíos), `read_products` opcional.

### 4.3 GraphQL Admin API

- Versión estable más reciente **2026-10** (disponible hasta el 16-oct-2027). REST es legacy. https://shopify.dev/docs/api/usage/versioning · https://shopify.dev/docs/api/admin-rest
- **Por número:** `orders(first: 5, query: "name:1001")` (si va con `#` o sin él: **SIN VERIFICAR**; probar con `Shopify-Search-Query-Debug=1`). **Por email:** `email:"x@y.com"`. **Por teléfono:** `orders` no filtra por teléfono → `customers(query: "phone:+58...")` y luego `orders(query: "customer_id:<id>")`. https://shopify.dev/docs/api/admin-graphql/latest/queries/orders · https://shopify.dev/docs/api/admin-graphql/latest/queries/customers
- **Trampa:** un filtro inválido se ignora y devuelve **todos** los pedidos. El agente no debe construir queries libres; usar funciones con parámetros validados y comprobar que el resultado coincide. https://shopify.dev/docs/api/usage/search-syntax
- **Tracking:** `displayFulfillmentStatus`, `fulfillments { trackingInfo { company number url } displayStatus estimatedDeliveryAt deliveredAt }`, `statusPageUrl`. https://shopify.dev/docs/api/admin-graphql/latest/objects/Order
- Rate limit: 100 puntos/s Standard, 200 Advanced, 1.000 Plus. https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits

### 4.4 Webhooks

- `orders/create|updated|fulfilled|cancelled`, `fulfillments/create|update`, `fulfillment_events/create`. HMAC `X-Shopify-Hmac-SHA256` con el client secret; 5 s para responder; 8 reintentos en 4 h; deduplicar por `X-Shopify-Webhook-Id`; sin orden ni entrega garantizados → conciliación por `updated_at`. https://shopify.dev/docs/apps/build/webhooks/subscribe/https · https://shopify.dev/docs/apps/build/webhooks/best-practices

### 4.5 Riesgos (Shopify)

- Tiendas fuera de la misma organización (o en plan Basic) rompen el esquema simple.
- Cláusula 2.3.24 de los términos de la API: no usar datos de Shopify para entrenar modelos sin consentimiento; Claude no entrena con datos de la API, pero conviene dejarlo en el acuerdo de tratamiento de datos. https://www.shopify.com/legal/api-terms
- Subir de versión de API al menos una vez al año.

---

## 5. Odoo (instancia única, multi-compañía)

### 5.1 APIs y deprecaciones

| API | Versiones | Estado |
|---|---|---|
| XML-RPC / JSON-RPC | Todas | Deprecadas desde 19; **se eliminan en Odoo Online 21.1 (invierno 2027) y Odoo 22 (otoño 2028)** |
| **JSON-2** (`POST /json/2/<model>/<method>`, `Authorization: bearer <api_key>`) | 19+ | Vigente |

Fuentes: https://www.odoo.com/documentation/19.0/developer/reference/external_api.html · https://github.com/odoo/documentation/blob/20.0/content/developer/reference/external_api.rst

- Cada llamada JSON-2 es su propia transacción; usar `search_read`.
- Odoo 20 ya salió (17-sep-2026); con soporte: 20, 19, 18. https://github.com/odoo/odoo/commits/20.0/odoo/release.py

### 5.2 Autenticación

- API key de un **usuario bot dedicado** (usuario interno = asiento pagado). https://www.odoo.com/pricing-plan
- Desde Odoo 18 las claves de un usuario no administrador caducan a los **90 días** como máximo; rotación programática solo en 19+. https://github.com/odoo/odoo/blob/19.0/odoo/addons/base/models/res_users.py
- Con 2FA activo, solo funcionan API keys.

### 5.3 Multi-compañía (un país = una compañía)

- Sin `allowed_company_ids` en el `context`, la API ve todas las compañías del usuario. https://github.com/odoo/odoo/blob/19.0/odoo/orm/environments.py
- Patrón: el bot tiene acceso a todas las compañías de Kenex; cada llamada envía `context: {"allowed_company_ids": [<compañía del país>]}` y, además, filtra por `company_id` en el `domain`. El país sale del canal por el que entró la conversación (número de WhatsApp, cuenta de IG, slug del chat web), nunca de lo que diga el cliente.
- Clientes (`res.partner`) pueden ser compartidos entre compañías o propios de cada una según configuración: **revisar en la instancia de Kenex**.

### 5.4 Consultas

- `res.partner`: `email`, `phone`; **`mobile` eliminado en 19**; en 19 buscar con `phone_mobile_search`. https://github.com/odoo/odoo/blob/19.0/odoo/addons/base/models/res_partner.py
- `sale.order` por `name`, `client_order_ref` o `('partner_id','child_of',[commercial_partner_id])`; `state`, `invoice_status`, `delivery_status` (con `sale_stock`). https://github.com/odoo/odoo/blob/19.0/addons/sale/models/sale_order.py
- `account.move` con `move_type in ('out_invoice','out_refund')`, `payment_state`, `amount_residual`, `invoice_date_due`. https://github.com/odoo/odoo/blob/19.0/addons/account/models/account_move.py
- `stock.picking` con `picking_type_code='outgoing'`, `origin`, `state`, `date_done`; `carrier_tracking_ref` solo con `stock_delivery`. https://github.com/odoo/odoo/blob/19.0/addons/stock_delivery/models/stock_picking.py

### 5.5 Hosting y límites

| Hosting | API | Límite |
|---|---|---|
| Odoo Online | **Solo plan Custom** | AUP: ~1 llamada/s sin paralelismo; actualizaciones menores forzadas cada ~2 meses |
| Odoo.sh | Custom + hosting | Misma AUP; modo dedicado para más ritmo |
| On-premise | Custom (Enterprise) o libre (Community) | Sin límite contractual; requiere acceso de red |

Fuentes: https://www.odoo.com/pricing-plan · https://www.odoo.com/acceptable-use · https://www.odoo.com/documentation/19.0/administration/upgrade.html

**Implicación de escala:** 3.000–4.000 conversaciones/día con, digamos, 1–2 consultas a Odoo por conversación son ~4.000–8.000 llamadas/día, con picos que pueden pasar de 1/s. En Odoo Online/Odoo.sh hace falta **cola serializada + caché** (y, si no alcanza, réplica de lectura propia sincronizada o modo dedicado). En on-premise no hay tope contractual.

**Webhook saliente** ("Send Webhook Notification", 17+): sin reintentos ni firma; solo para invalidar caché. https://github.com/odoo/odoo/blob/19.0/odoo/addons/base/models/ir_actions.py

---

## 6. Chat web compartible (`kenex.app/c/<slug>`)

- **Slug por país/marca** (ej. `/c/ve-casio`): resuelve compañía de Odoo, tienda Shopify y configuración. Render dinámico (Supabase advierte que el render estático de Next.js puede servir metadata de un anónimo a otro). https://supabase.com/docs/guides/auth/auth-anonymous
- **Identificación:** `signInAnonymously()` con Turnstile; anónimos usan el rol `authenticated` con `is_anonymous: true`; límite por defecto 30 sign-ins anónimos/h por IP; limpieza manual de anónimos. Captura opcional de nombre/teléfono/email y **OTP antes de revelar datos de pedidos** (vinculando la identidad al anónimo). Misma URL.
- **Tiempo real:** **Broadcast en canales privados** con RLS sobre `realtime.messages` (`private: true`, desactivar "Allow public access"); el worker publica por la REST API de Broadcast o con `realtime.broadcast_changes()`. https://supabase.com/docs/guides/realtime/authorization · https://supabase.com/docs/guides/realtime/broadcast
- Evitar Postgres Changes para la bandeja a escala ("authorizes every event against each subscriber", un solo hilo). https://supabase.com/docs/guides/realtime/postgres-changes
- **Límites de Realtime:** Pro con spend cap = **500 conexiones concurrentes** y 500 msg/s; Pro sin spend cap o Team = 10.000 y 2.500 msg/s. A 3.000–4.000 conversaciones diarias (parte por web) más la bandeja humana, operar sin spend cap o en Team. https://supabase.com/docs/guides/realtime/limits
- **Streaming:** v1 sin streaming de tokens (indicador "escribiendo" + mensaje completo), igual que WhatsApp e Instagram; Netlify corta streaming a 60 s. https://docs.netlify.com/build/functions/api.md
- **Anti-spam:** Turnstile (token 300 s, un uso, validar en servidor; gratis hasta 20 widgets y 10 hostnames por widget, irrelevante si el widget es un iframe en kenex.app). https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ · https://developers.cloudflare.com/turnstile/plans/ — más rate limit por IP/conversación y tope diario de tokens por conversación.
- **Widget embebible:** iframe de `kenex.app/c/<slug>?embed=1` con `postMessage` y `Content-Security-Policy: frame-ancestors` con los dominios de cada país.

---

## 7. Motor de IA: lo más potente, memoria, dreams y escala

### 7.1 Qué es "lo más potente" hoy (verificado 5-dic-2026)

Fuente: https://platform.claude.com/docs/en/about-claude/models/overview.md · https://platform.claude.com/docs/en/about-claude/pricing

| Modelo | ID | Descripción oficial | Latencia relativa | Input / Output por MTok | Cache read | Notas |
|---|---|---|---|---|---|---|
| **Claude Fable 5.2** | `claude-fable-5-2` | "For demanding reasoning and long-horizon agentic work" | Moderate | $8 / $40 | $0,20 | El más capaz de disponibilidad general. Thinking siempre activo, effort por defecto `high`. **Covered Model: exige retención de 30 días, sin ZDR.** Fast mode ($16/$80) en Messages API, **no en Managed Agents**. |
| Claude Mythos 5.2 | `claude-mythos-5-2` | Igual que Fable 5.2 | Moderate | $8 / $40 | $0,20 | **Solo organizaciones verificadas** (programas de verificación de Anthropic). No aplica a Kenex. |
| **Claude Opus 5.5** | `claude-opus-5-5` | "For long-running agentic coding and knowledge work". Anthropic: "start with Claude Opus 5.5 for most workloads" | Moderate | $4 / $20 | $0,20 | Effort por defecto `medium`. **Fast mode $8/$40 disponible también en Managed Agents** (hasta 2,5x tokens de salida por segundo). |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | "The best combination of speed and intelligence" | Fast | $2 / $10 | $0,10 | |
| Claude Haiku 5.5 | `claude-haiku-5-5` | "For high-volume, latency-sensitive tasks such as classification, extraction, and routing" | Fastest | $0,10 / $0,50 (≤100K) | $0,01 | |

**Tensión a resolver con el dueño:** "lo más potente" (Fable 5.2) y "rapidez y fluidez" tiran en sentidos opuestos. Fable 5.2 tiene latencia "Moderate", turnos más largos por diseño y no tiene fast mode dentro de Managed Agents. Para atención al cliente, el punto de equilibrio documentado por Anthropic es Opus 5.5 (recomendado por defecto), con fast mode si se necesita más velocidad de salida; Fable 5.2 conviene reservarlo para casos difíciles.

### 7.2 Managed Agents a 3.000–4.000 conversaciones/día

Fuentes: https://platform.claude.com/docs/en/managed-agents/overview.md · https://platform.claude.com/docs/en/managed-agents/reference.md · https://platform.claude.com/docs/en/managed-agents/sessions.md · https://platform.claude.com/docs/en/managed-agents/session-operations.md

| Aspecto | Dato oficial | Lectura para Kenex |
|---|---|---|
| Estado | **Beta** (`managed-agents-2026-04-01`) | Comportamiento puede cambiar entre versiones |
| Rate limits | **300 req/min** en endpoints de creación (agents, sessions, environments) y **1.200 req/min** en lectura (retrieve, list, stream), por organización, más los límites del tier | 4.000 sesiones/día ≈ 2,8/min de media; con picos de 10x sigue lejos de 300/min. Si el envío de eventos cuenta como "create": **SIN VERIFICAR** |
| Sesiones concurrentes | **No documentado** | **SIN VERIFICAR**; preguntar a Anthropic antes de comprometer arquitectura |
| Latencia de arranque | **No documentada.** La doc dice que el sandbox "starts provisioning as soon as the session is created, so the first tool call does not wait on it" | Hay provisión de contenedor por sesión; medir en prueba real |
| Sesión inactiva | Estados `idle`, `running`, `rescheduling`, `terminated`. No hay expiración documentada de sesiones `idle`; persisten hasta borrarlas | Se puede usar una sesión por conversación o por cliente, pero cada una acumula transcript en Anthropic |
| Precio | Tokens a tarifa normal + **US$0,08 por session-hour**, solo mientras está `running` (idle no cuenta). Sin descuento Batch | Ver 7.5 |
| Presupuesto | `budget` por sesión con tope en dólares (pausa con `budget_reached`) | Útil como cortafuegos por conversación |
| Datos | **No elegible para ZDR ni HIPAA**; transcripciones persisten hasta borrarlas | Datos personales de Shopify/Odoo quedan en Anthropic; política de borrado obligatoria |
| Herramientas de Kenex | Custom tools (cada llamada vuelve al backend como `agent.custom_tool_use` → `user.custom_tool_result`) o MCP con vaults | Más saltos de red que el bucle directo en Messages API |

### 7.3 Memory stores (memoria oficial)

Fuente: https://platform.claude.com/docs/en/managed-agents/memory.md
- Beta `agent-memory-2026-07-22`. Cada store se **monta como directorio en el sandbox** (`/mnt/memory/<slug>/`) y el agente lo lee y escribe con su toolset; requiere sesión con entorno.
- **Límites:** memoria individual ≤ 100 kB (~25k tokens); **10.000 memorias por store**; **8 stores por sesión**; `instructions` del store ≤ 4.096 caracteres.
- **Existe un tope de stores por organización** (error `memory_store_org_limit_exceeded` documentado en Dreams), **cifra SIN VERIFICAR**. https://platform.claude.com/docs/en/managed-agents/dreams.md
- **Aislamiento por cliente:** Anthropic sugiere "one for each user, one for shared domain knowledge". Con miles de clientes finales al mes, **un store por cliente final choca con el tope por organización** (cifra desconocida) y multiplica objetos a gestionar. Alternativa: store por país/marca (conocimiento compartido, `read_only` en atención) + perfil del cliente en Postgres de Kenex.
- **Riesgo de seguridad documentado:** con entrada no confiable, "a successful prompt injection could write malicious content into the store. Later sessions then read that content as trusted memory." Para atención al público: stores compartidos en `read_only`; las escrituras solo desde procesos internos revisados.
- Precio específico de almacenamiento de memory stores: **no aparece en la página de precios** (solo tokens y runtime).

### 7.4 "Dreams": existe, en research preview

Fuente: https://platform.claude.com/docs/en/managed-agents/dreams.md
- **Qué hace:** un job asíncrono que toma un memory store existente + **1 a 100 sesiones pasadas** y produce un **nuevo** memory store reorganizado: "duplicates merged, stale or contradicted entries replaced with the latest value, and new insights surfaced". El store de entrada no se modifica (se revisa y se adopta o se descarta).
- **Estado:** **research preview**; hay que pedir acceso (https://claude.com/form/claude-managed-agents). Beta headers `managed-agents-2026-04-01` + `dreaming-2026-04-21`. Solo Claude API.
- **Modelos:** Fable 5.2/5.1/5, Opus 5.5/5, Sonnet 5.5/5, Opus 4.8/4.7, Sonnet 4.6 (no Haiku).
- **Duración:** "typically take minutes to a few hours".
- **Costo:** tokens a tarifa estándar del modelo elegido; escala con número y largo de sesiones.
- **Límites:** rate limits por defecto mientras esté en preview; errores por store de entrada demasiado grande (`input_memory_store_too_large`).
- **Alternativa oficial para construirlo uno mismo:** receta del cookbook "Dreaming with a dynamic workflow" (https://platform.claude.com/cookbook/managed-agents-cma-dreaming-with-a-dynamic-workflow).
- **Para Kenex:** dreams opera sobre **sesiones de Managed Agents**. Si la atención corre en Messages API, las conversaciones no son sesiones y no pueden alimentar un dream oficial; habría que construir la consolidación propia (ver 7.6).

### 7.5 Estimación de costo mensual (modelo)

**Supuestos declarados** (no medidos; recalcular con `usage` real):
- 8 turnos del cliente por conversación; **12 llamadas al modelo** por conversación (4 turnos con una llamada a herramienta).
- Prefijo estable (tools + instrucciones + conocimiento del país) de **8.000 tokens**, cacheado y caliente entre conversaciones por el volumen: 12 lecturas × 8.000 = 96.000 tokens de cache read.
- Historial de la conversación: ~24.000 tokens leídos de caché en total; **~20.000 tokens escritos a caché** (contenido nuevo de cada turno + reescrituras cuando el cliente tarda más de 5 min y expira el caché).
- Salida (texto + thinking) a effort bajo/medio: **~5.000 tokens** por conversación.
- 30 días; 3.000 conversaciones/día = 90.000/mes; 4.000/día = 120.000/mes.
- Precios oficiales (https://platform.claude.com/docs/en/about-claude/pricing): escritura de caché 5 min = 1,25x input; lectura según tabla de 7.1.

| Modelo | Costo por conversación | 90.000 conv/mes | 120.000 conv/mes |
|---|---|---|---|
| **Fable 5.2** (tope) | 120k×$0,20 + 20k×$10 + 5k×$40 = **~$0,42** | **~US$38.000** | **~US$51.000** |
| **Opus 5.5** | 120k×$0,20 + 20k×$5 + 5k×$20 = **~$0,22** | **~US$20.000** | **~US$27.000** |
| Opus 5.5 fast mode | 120k×$0,40 + 20k×$10 + 5k×$40 = **~$0,45** | ~US$40.000 | ~US$54.000 |
| **Sonnet 5.5** (intermedio) | 120k×$0,10 + 20k×$2,50 + 5k×$10 = **~$0,11** | **~US$10.000** | **~US$13.500** |
| Haiku 5.5 (referencia) | **~$0,006** | ~US$560 | ~US$750 |

**Sensibilidad:**
- Si el thinking a effort alto duplica la salida (10.000 tokens), Fable 5.2 sube a ~$0,62/conversación (~US$56.000–74.000/mes) y Opus 5.5 a ~$0,32.
- Usar TTL de caché de 1 h (2x en escritura) reduce reescrituras en conversaciones lentas de WhatsApp; conviene medirlo.
- Las escrituras de caché pesan casi la mitad del costo: mantener el prefijo idéntico entre conversaciones del mismo país es la palanca más grande.

**Costo adicional si se usa Managed Agents:** runtime ~10 s `running` por turno × 8 = ~80 s/conversación ≈ 0,022 h × $0,08 = **~$0,0018/conversación ≈ US$160–215/mes**. Además, el harness agrega sus propias instrucciones y definiciones de herramientas (tokens extra, cifra **SIN VERIFICAR**).

**Dreams:** si se corren por país una vez al día sobre 100 sesiones (~10.000 tokens cada una ≈ 1M tokens de entrada) con Opus 5.5: del orden de US$5–10 por dream, unos US$150–300/mes por país. Estimación gruesa, **no medida**.

**No incluido:** costo de mensajes de Meta (WhatsApp), Supabase, hosting, Odoo Custom y almacenamiento de media.

### 7.6 Arquitectura híbrida recomendada

```
Webhook (Meta / web) ──► Postgres (evento crudo, dedupe) ──► cola ──► Worker de respuesta
                                                                         │
                         ┌───────────────────────────────────────────────┘
                         ▼
        Messages API (camino rápido)
        - Modelo principal: Opus 5.5 (effort low/medium; fast mode si hace falta)
          o Sonnet 5.5 si el eval lo permite
        - Prefijo cacheado por país: tools + instrucciones + catálogo/FAQ
        - Perfil del cliente (memoria) inyectado después del prefijo
        - Tools: Shopify (client credentials), Odoo (cola ≤1 req/s + caché), escalar_a_humano
        - Escalamiento puntual a Fable 5.2 en casos marcados (reclamos complejos, garantías)
                         │
                         ▼
        Postgres de Kenex: conversación, perfil por cliente, auditoría
                         │
          (nocturno)     ▼
        "Dreams" propio: Batch API (50 % de descuento) resume el día por cliente
        → actualiza el perfil (preferencias, equipos comprados, casos abiertos)
        → por país, propone ajustes a FAQ/instrucciones que un humano aprueba
        (Opcional, cuando haya acceso: Managed Agents + memory store por país en read_only
         + Dreams oficial sobre una muestra de sesiones para curar el conocimiento compartido)
```

**Por qué híbrido y no todo en Managed Agents:**
1. **Rapidez:** el camino crítico (mensaje → respuesta) en Messages API evita la provisión de sandbox por sesión (latencia no documentada) y los saltos de eventos de custom tools.
2. **Memoria por cliente a escala:** miles de clientes no encajan bien en un store por cliente (tope por organización desconocido, 8 stores por sesión); un perfil en Postgres escala sin límite y se controla con RLS.
3. **Seguridad:** memoria escrita por procesos internos revisados, no por el agente que habla con el público (riesgo de inyección documentado por Anthropic).
4. **Datos:** Messages API y prompt caching son elegibles para ZDR; Managed Agents no, y guarda transcripciones hasta borrarlas. https://platform.claude.com/docs/en/manage-claude/api-and-data-retention.md
5. **Costo:** el resumen nocturno en Batch API cuesta 50 % menos (no disponible en Managed Agents). https://platform.claude.com/docs/en/about-claude/pricing
6. **Dreams oficial sigue disponible** para lo que sí encaja: curar el conocimiento compartido por país, sin tocar el camino rápido.

**Otros puntos técnicos de Anthropic**
- Prompt caching: mínimo 512 tokens en Opus 5.5/Sonnet 5.5/Haiku 5.5; TTL 5 min (o 1 h a 2x); orden `tools` → `system` → `messages`; cambiar herramientas invalida todo; **cada workspace tiene su propio caché**. https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Rate limits Messages API (tier Start): Opus 5.5 y Sonnet 5.5 4.000 RPM, 2M ITPM, 400k OTPM; Fable 5.2 4.000 RPM, 500k ITPM, **100k OTPM**. Los tokens leídos de caché no cuentan para ITPM. Con ~48.000 llamadas/día y picos de ~100–300 RPM, los límites de Start alcanzan; el bloqueo real es el **tope de gasto mensual del tier**. https://platform.claude.com/docs/en/api/rate-limits
- **Ramp limits:** subidas bruscas de tráfico pueden dar 429 aunque se esté bajo el límite; arrancar el go-live de forma gradual. Misma URL.
- Opus 5.5 y Sonnet 5.5 rechazan `tool_choice` forzado (`any`/`tool`); usar `auto` + `strict: true`. Configurar `fallbacks` ante refusals en producción.

---

## 8. Arquitectura de procesamiento (común a todos los canales)

1. **Endpoint de webhook:** verifica firma sobre el cuerpo crudo → inserta evento crudo con clave única (dedupe) → responde 200 en < 5 s.
2. **Cola:** Supabase Queues (pgmq; estado GA/beta **SIN VERIFICAR**). https://supabase.com/docs/guides/queues
3. **Worker del agente:** límites de cómputo a tener en cuenta:
   - Netlify Functions: 60 s síncrono no configurable; background functions 15 min. https://docs.netlify.com/build/functions/configuration.md
   - Vercel (Fluid compute): 300 s por defecto, Pro hasta 800 s. https://vercel.com/docs/functions/limitations
   - Supabase Edge Functions: wall clock 150 s (Free) / 400 s (Pro+), **2 s de CPU**, 256 MB. https://supabase.com/docs/guides/functions/limits
   - Para 3.000–4.000 conversaciones/día con picos, un worker de larga vida (contenedor en AWS ECS, Fly o similar) consumiendo la cola es más predecible que funciones serverless con tope de 60 s.
4. **Descarga inmediata de media** (URL de WhatsApp vive 5 min).
5. **Jobs programados:** renovación de tokens de Shopify (24 h), conciliación de pedidos por `updated_at`, alerta de API key de Odoo a los 75 días, limpieza de anónimos, "dreams" nocturno.

---

## 9. Bloqueantes y camino crítico

| # | Acción | Por qué | Tiempo (fuente) |
|---|---|---|---|
| 1 | **Business Verification del portafolio de Kenex en Meta** (si no está hecha) | Sin ella: 250 contactos/día fuera de ventana y 2 números; inviable para varios países | Hasta 14 días hábiles (página antigua; **SIN VERIFICAR** vigente) |
| 2 | **Decidir estructura de portafolios/WABAs por país** (1.2) y **moneda de cada Messaging account** | La moneda no se puede cambiar después | Decisión |
| 3 | **Crear app de prueba y comprobar compatibilidad de casos de uso** WhatsApp + Instagram (+ Messenger) | Un caso de uso agregado no se puede quitar | 1 día |
| 4 | **Probar Instagram con Standard Access** con un usuario sin rol | Si no funciona con el público, hay que ir a App Review | Prueba: 1 día; App Review: < 1 semana, a menudo 2–3 días |
| 5 | **Inventariar los números actuales de Kenex**: ¿están en la app WhatsApp Business? | Sin coexistencia en app directa, migrar un número a Cloud API lo saca de la app | Decisión operativa |
| 6 | **Método de pago en cada Messaging account** y presupuesto de mensajes de servicio | Cobro desde el mensaje 1.001 de cada número | Inmediato |
| 7 | **Confirmar que las tiendas Shopify están en la misma organización y en plan Grow o superior**; dar a Boosty rol App developer | Client credentials y datos de nivel 2 dependen de esto | Días |
| 8 | **Confirmar hosting y plan de Odoo** (Online Custom / Odoo.sh / on-premise) y versión; crear usuario bot con acceso a las compañías de cada país | Sin Custom no hay API en Online; el ritmo de 1 llamada/s condiciona el diseño | Decisión comercial |
| 9 | **Subir de tier en Anthropic a Scale** (y fijar spend limits) | Build tiene tope de US$1.000/mes; la estimación va de US$10.000 a US$51.000/mes | Solicitud desde la Console; plazo **SIN VERIFICAR** |
| 10 | **Pedir acceso a Dreams (research preview)** si se quiere usar el oficial | Sin acceso no se puede usar | **SIN VERIFICAR** |
| 11 | **Preguntar a Anthropic** límites de sesiones concurrentes de Managed Agents y tope de memory stores por organización | No están documentados y condicionan el diseño | — |
| 12 | **Eval con conversaciones reales** de Kenex Venezuela (Fable 5.2 vs Opus 5.5 vs Sonnet 5.5, latencia y calidad) | La decisión de modelo mueve el costo entre ~US$10.000 y ~US$51.000/mes | 1–2 semanas |
| 13 | Planes de migración: modelo de cuentas de WhatsApp (2027–2028) y salida de XML-RPC de Odoo (2027–2028) | Fechas fijas de Meta y Odoo | Diseño desde ya |

**Camino crítico para Venezuela en producción:** 1 → 2 → 3/4/5 (Meta) en paralelo con 7 (Shopify), 8 (Odoo) y 9 + 12 (Anthropic).

---

## 10. Decisiones que debe tomar el dueño

1. **Modelo principal:** Fable 5.2 ("lo más potente", ~US$38.000–51.000/mes estimado, latencia moderada, retención obligatoria de 30 días) vs **Opus 5.5** (~US$20.000–27.000, recomendado por Anthropic por defecto, con fast mode) vs Sonnet 5.5 (~US$10.000–13.500, más rápido). Propuesta: Opus 5.5 como principal, Fable 5.2 solo para casos escalados, decidido con eval.
2. **Arquitectura del agente:** híbrida (Messages API para responder + memoria/dreams aparte, recomendada) o todo en Managed Agents (beta, sin ZDR, latencia de arranque no documentada).
3. **Memoria por cliente:** perfil en Postgres de Kenex (recomendado) o memory stores de Anthropic por cliente (tope por organización desconocido).
4. **Dreams:** pedir acceso al oficial para curar conocimiento por país, construir el propio sobre Batch API, o ambos.
5. **Estructura en Meta:** un portafolio con una WABA por país, o un portafolio por país/entidad legal. Moneda de facturación de cada país.
6. **Números actuales en la app WhatsApp Business:** migrarlos a Cloud API (pierden la app) o usar números nuevos. Si la coexistencia es imprescindible, la única vía documentada es Tech Provider.
7. **Una Meta App o dos** (WhatsApp separado de Instagram/Messenger) según la prueba de compatibilidad.
8. **Política de verificación antes de dar datos de pedidos:** ¿basta el teléfono de WhatsApp? ¿OTP en web e Instagram? ¿Se responde a quien solo da un número de pedido?
9. **Hosting del worker:** serverless (límite de 60 s en Netlify) o contenedor de larga vida (AWS/Fly).
10. **Presupuesto de Meta por mensajes de servicio** y quién lo asume en la tarifa a Kenex.
11. **Odoo:** hosting y plan actuales; si el ritmo de 1 llamada/s en Online no alcanza, réplica de lectura propia o cambio a Odoo.sh dedicado/on-premise.
12. **Retención y borrado** de conversaciones, media y (si se usa Managed Agents) sesiones en Anthropic.

---

## Anexo: puntos SIN VERIFICAR

- Meta: plazo vigente de Business Verification; opción de token sin expiración en la página actual; comportamiento de webhooks en modo Development; si Instagram/Messenger con Standard Access permiten conversar con el público; compatibilidad de casos de uso en una sola app; límite de números por WABA; orden y timeout de webhooks de WhatsApp; coexistencia para developers directos (la página solo documenta Tech Provider/Solution Partner); si Venezuela está restringida también en Cloud API (la página de MM API dice que sí; la de soporte de Cloud API no la lista; ver 10 §0.1).
- Shopify: una sola app custom para varias tiendas de una organización no Plus; sintaxis exacta de `name:`; confirmación práctica de la exención de IP allowlist para apps del propio comercio.
- Odoo: hosting y versión de Kenex; configuración de partners compartidos entre compañías; precios en USD.
- Supabase: estado de Queues; costo de excedentes de Realtime.
- Anthropic: sesiones concurrentes y latencia de arranque de Managed Agents; si el envío de eventos cuenta para el límite de creación; tope de memory stores por organización; tokens extra del harness de Managed Agents; plazo de subida de tier y de acceso a Dreams.
