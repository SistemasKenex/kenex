# Kenex · Autocompletar en Odoo los datos del cliente de los pedidos de Cashea

**Fecha de corte:** 5-dic-2026 · **Método:** solo lectura. Odoo con `scripts/odoo_ro.py` (lista blanca), Shopify con `scripts/shopify_ro.py` (solo queries), API externa de Cashea solo con `GET` y pocas filas, y una sola prueba de inicio de sesión en el portal de comercios. No se escribió nada en Cashea, Odoo ni Shopify. Los datos personales se enmascaran: `9` = dígito, `a` = letra. Las credenciales no aparecen en este documento.

---

## 0. Resumen para decidir (leer primero)

1. **El hueco existe y está acotado al marketplace de Cashea (canal `IN_APP`).** Desde el 3-dic los pedidos del marketplace vuelven a entrar a Odoo por el conector **Mercatech** (webhook, usuario "Public user"). Traen **nombre y cédula**, pero el teléfono queda en `ND`, el correo en `nocashea@email.com` y la calle en `Dirección del Cliente`. Entre el 3 y el 5 de diciembre entraron 460 pedidos por esa vía, con **291 clientes nuevos** con esos datos de relleno. A unos 285 de esos contactos alguien les completó el teléfono y el correo después: en 9 casos en menos de 5 minutos, en 68 casos más de un día después. La dirección real solo quedó en 83.
2. **La API oficial de Cashea funciona con las dos claves y sirve para detectar y confirmar pedidos, pero no trae teléfono, correo ni dirección.** `GET /orders/merchant/{Cubitt|Casio}` devuelve, por cada orden, el número (`identifierNumber`), el estado, el canal, la tienda, el monto, las cuotas, los productos y el envío (tipo, agencia), más **nombre y cédula** del comprador. No tiene webhooks ni filtro por fecha documentados.
3. **El portal de comercios sí maneja esos datos.** Su propio código público (el JavaScript que se descarga sin iniciar sesión) define el detalle de una orden con `buyer.phoneNumber`, `buyer.email` y `shipment.userAddress` (calle, estado, municipio, teléfono y coordenadas). El dato existe en Cashea y el comercio tiene derecho a verlo. Lo que falta es que la API externa lo exponga.
4. **No se pudo entrar al portal de forma automatizada.** El único intento, con un navegador headless, fue rechazado por el proveedor de identidad (HTTP 401 en `signInWithPassword`) y la pantalla no mostró ningún mensaje de error. El login está protegido con **reCAPTCHA Enterprise invisible** y Firebase/Identity Platform, y el portal pide **MFA** para acciones sensibles (cancelar, cierres, reportes). Me detuve ahí, sin reintentar ni intentar evadir la protección. No sé si el rechazo vino del reCAPTCHA o de la clave: hay que comprobar a mano que la credencial funciona en un navegador normal.
5. **Hallazgo que hay que aclarar antes de construir:** entre octubre y el 3-dic, unos **11.800 pedidos de Cashea en 30 días** no los creó Mercatech, sino la clave de API de la cuenta de un usuario interno (uid 14). Esos pedidos entraron con **teléfono móvil y correo reales**, más la dirección de relleno `Pick up - Cashea`. Algo o alguien en Kenex ya obtenía esos datos de Cashea de forma masiva (2.189 pedidos el 27-nov, uno cada ~20 s). **Hay que preguntar qué es antes de construir nada:** puede ser una herramienta interna que ya resuelve la mitad del problema.
6. **Recomendación:** combinar **API oficial para detectar y verificar** con una **solicitud formal a Cashea** para que la API exponga teléfono, correo y dirección (o un webhook con esos datos). Mientras tanto, una **cola de pendientes en el admin de Kenex**, con enlace directo a la orden del portal y a la de Odoo, para que la persona complete en segundos y no busque a ciegas. **No recomiendo automatizar el portal con un navegador headless**: lo protege un reCAPTCHA, usa la cuenta personal de una empleada, sus términos no son públicos y cualquier cambio de la interfaz lo rompe. Para escribir en Odoo propongo **extender el módulo que Kenex ya tiene para Shopify** (`rower_sale_customer_data`) en vez de que Kenex escriba directo en `res.partner` (§5).

---

## 1. Cómo entran hoy los pedidos de Cashea a Odoo

### 1.1 Piezas involucradas

| Pieza | Qué es |
|---|---|
| `mercatech.token` "Sync Cashea" | Configuración del conector Mercatech (módulos `mercatech_base*`). Para Cashea: `csh_online = true`, `csh_create_new_partner = true` (crea el contacto con lo que manda el canal), `csh_auto_confirm_sale = true`, almacén "(0114) ONLINE", origen "CASHEA" y un "cliente por defecto". Última modificación: 3-dic-2026, el mismo día en que volvió a entrar tráfico por esta vía. El mismo modelo tiene secciones para MercadoLibre, Sambil Online y Shopify. |
| `sale.order.csh_order_id` / `csh_order_email` | ID de la orden de Cashea y correo recibido. Hay 48.283 pedidos con `csh_order_id` en total y **12.591 en los últimos 30 días** (incluye el pico de Black Friday). |
| `sale.order.online_order_customer_data` | Texto con lo que llegó del canal (un dict de Python). En los pedidos de Mercatech es siempre `{nickname: '', email: 'nocashea@email.com', id: <cédula>, name: <nombre completo>, phone: 'ND'}`. |
| `logistics.dispatch` (módulo `rower_logistics_dispatch`) | Despacho; copia del contacto el nombre, la cédula, el teléfono, el correo y la dirección. Canal `cashea`, agencia "MRW CASHEA". |
| `rower_sale_customer_data` (Marlon Mora, instalado el 27-nov) | Completa la cédula, el teléfono y el móvil del cliente **a partir de la nota de los pedidos de Shopify** (SCU/SCA). Solo llena campos vacíos, nunca sobrescribe y deja un aviso en el chatter si hay conflicto o si el contacto es el "cliente por defecto" del conector. **Es el precedente correcto para Cashea** (§5). |
| `pos.order.ordeCashea` / `numSeqOrden` | Campos de una integración anterior en el PdV. Sin uso en los últimos 30 días. |

No hay ningún módulo con "cashea" en el nombre, ni cron ni acción automática de Cashea en Odoo. Los diarios y métodos de pago "CASHEA …" por tienda son para cobrar en las tiendas físicas.

### 1.2 Las dos vías de entrada (30 días, pedidos con `csh_order_id`)

| Vía | Quién crea el pedido | `source_id` | Formato de `csh_order_id` | Datos del cliente con los que llega | 30 d |
|---|---|---|---|---|---|
| **A. Webhook Mercatech** | "Public user" (uid 4) | CASHEA (algunos CASHEA CUBITT/CASIO) | `999999999-999`: el número de Cashea + un sufijo de tienda (`628` en "Casio Marketplace", y por los datos `638` sería el de Cubitt) | Nombre + cédula. Teléfono `ND`, correo `nocashea@email.com`, calle `Dirección del Cliente`, sin ciudad ni estado | 509 (todos desde el 3-dic; esta vía funcionó de feb a ago, a finales de oct y otra vez desde el 3-dic) |
| **B. Clave de API del usuario interno** | uid 14, por XML-RPC | CASHEA CUBITT / CASHEA CASIO | `999999999` (solo el número de Cashea) | Nombre + cédula + **móvil real + correo real**. Dirección `Pick up - Cashea`, ciudad Caracas, estado Distrito Capital (relleno) | ≈11.800 (de oct al 3-dic; desde el 4-dic baja a 15-48 por día) |
| Manual | Vendedores, "Facturación Web" | CASHEA CUBITT, "Cashea link …" o vacío | `999999999` | Lo que tipea la persona | ≈280 |

Volumen por día (vías A + B, creación): 120-230 entre el 20 y el 25-nov, 977 / 2.189 / 1.374 / 1.377 del 26 al 29-nov (Black Friday) y 150-250 en un día normal de diciembre. **Estados (30 d):** 10.140 `sale`, 2.014 `cancel` y 437 `draft`. Los intentos cancelados también entran, como ya estaba documentado.

### 1.3 Cómo se ve un pedido "completado a mano"

Se edita el **contacto** (`res.partner`), no el pedido. Campos que se llenan: `mobile` (y a veces `phone`), `email`, `street`, `city`, `state_id` y `country_id`. `vat` (cédula) y `name` ya vienen de Cashea. Muestra de los 291 contactos nuevos del 3 al 5-dic:

| Indicador | Valor |
|---|---|
| Con teléfono/correo completados | ≈285 (los completaron sobre todo la cuenta uid 14 y "Facturación Web") |
| Con dirección real | 83 |
| Tiempo entre la creación y la última edición del contacto | <5 min: 9 · <30 min: 63 · <2 h: 61 · <8 h: 33 · <24 h: 51 · >24 h: 68 |
| Sin completar | 46 (27 `sale`, 11 `cancel`, 8 `draft`) |
| Otro contacto con la misma cédula y teléfono real | 0: Mercatech ya reutiliza el contacto por cédula, así que los nuevos son clientes realmente nuevos y no hay "atajo" dentro de Odoo |

Para los envíos `CASHEA_ENVIOS` / `PICK_UP`, Cashea retira el producto en la tienda y lleva la dirección del cliente por su lado, así que `Pick up - Cashea` es una decisión de negocio y no un error. **El dato que más falta hace es el teléfono y el correo** (atención al cliente, seguimiento y match por WhatsApp del agente de Kenex). La dirección importa sobre todo cuando el envío es `MERCHANT_ENVIOS` (lo despacha el comercio).

> Efecto secundario: el cron "ActiveCampaign - Sincronización compras pendientes" corre cada 10 min sobre contactos. Hay que verificar si está mandando `nocashea@email.com` a ActiveCampaign.

---

## 2. API externa de Cashea (oficial)

Documentos leídos: "Cashea Inventarios y órdenes: Documentación" (v1.1, 16 págs.) y "API Docs – Inventory external API" (v2.0.1, 8-sep-2026, 17 págs.).

### 2.1 Qué ofrece

| Área | Endpoints | Notas |
|---|---|---|
| Autenticación | Header `Authorization: ApiKey <clave>` | Una clave por comercio; cada clave queda limitada a su merchant y sus tiendas. La v1.1 menciona una **lista blanca de IP**. Las llamadas de hoy respondieron desde la red de esta máquina: hay que confirmar con Cashea si la van a exigir, porque las Edge Functions de Supabase no tienen IP de salida fija. |
| Inventario v2 (`{host}/v2/inventory`) | `GET /categories`, `GET /categories/:uuid`, `GET /commercial-brands`, `POST /products/search` (consulta), `GET /products/:sku`, `POST /products/bulk/async`, `POST /products/bulk-update/async`, `GET /jobs/:jobId` | Las cargas son asíncronas por job. Límite de 200 por página. |
| Inventario v1.1 | `upload-products`, `upload-stock`, `products`, `categories`, `PATCH /products/update/{merchant}` | Hoy lo cubre Mercatech (cron "Ejecución de operaciones Mercatech" cada 5 min). |
| **Órdenes** | `GET {host}/orders/merchant/{merchantName}?limit=&offset=` | Único endpoint de órdenes. **No hay webhook, ni filtro por fecha o estado, ni detalle por ID documentados.** |

**Pruebas hechas (solo `GET`, pocas filas, en producción):**
- `GET /v2/inventory/categories?limit=1` → 200 con las dos claves.
- `GET /v2/inventory/commercial-brands` → "Cubitt" con una clave y "Casio" con la otra.
- `GET /orders/merchant/Cubitt` y `/orders/merchant/Casio` → 200. La respuesta es `[ [órdenes], n ]`, donde `n` es la cantidad devuelta en la página (no el total). El orden es del más reciente al más antiguo.
- `/v2/orders`, `/v2/inventory/orders` y `/v1/orders/...` → 404.
- No se llamó ningún endpoint de escritura. `POST /products/search` es de consulta, pero no hizo falta usarlo.

### 2.2 Qué trae una orden (estructura real, valores enmascarados)

```
identifierNumber: 999999999           ← número de orden Cashea (clave de cruce)
createdAt / billingDate: ISO UTC
status.name: OPEN | IN_PROGRESS | CANCELLED
deliveryStatus: TO_DELIVER | DELIVERED
channel: IN_STORE | IN_APP | WEB_CHECKOUT
store.name: "Casio Marketplace" | "Cubitt Marketplace" | "Casio Web" | "Ecommerce Cubitt" | tiendas físicas
store.merchant.name: Cubitt | Casio
amount: 999.99
paymentDetails.user.fullName: "aaaaa aaaaa"       ← nombre
paymentDetails.user.identificationNumber: "99999999"  ← cédula
paymentDetails.installmentPlan.data.installmentsAmount: 4 | 7
orderProducts[]: product.name, product.externalId (SKU), quantity, price
data.userIdentificationNumber, data.checkoutVersion, data.metadata.cartUuid
data.metadata.deliveryType: SHIPMENT | AGREE_WITH_STORE
data.metadata.shipment: channel CASHEA_ENVIOS | MERCHANT_ENVIOS, type PICK_UP, agencyId, amount
data.metadata.externalClientId (solo en WEB_CHECKOUT)
data.cancellationReason / cancelledBy / canceledAtMilliseconds (si se canceló)
```

**No trae:** teléfono, correo, dirección del comprador, guía del envío ni datos de la agencia.

**Mezcla de canales (550 órdenes recientes, unas 2 h del viernes por la noche):** 492 `IN_STORE` (ventas en las tiendas físicas, que Kenex no necesita), 56 `IN_APP` (marketplace) y 2 `WEB_CHECKOUT` (botón de pago de las webs). Por el volumen de las tiendas, el sondeo tiene que paginar hasta el último `identifierNumber` ya visto. Con 50 por página y cada 2-5 minutos alcanza; en Black Friday hará falta más de una página por ciclo.

---

## 3. Portal de comercios (merchants.cashea.app)

### 3.1 Lo que se pudo ver sin iniciar sesión (código público del portal)

| Tema | Hallazgo |
|---|---|
| Arquitectura | SPA (React) sobre `https://core.api.cashea.app/merchant-web` (y `/merchant-web/v2` como BFF). Identidad con Firebase/Identity Platform (`signInWithPassword` → ID token Bearer de 1 h, renovable con el refresh token). |
| Protección del login | **reCAPTCHA Enterprise invisible** (clave de sitio configurada y el iframe de reCAPTCHA se carga en `/login`), más LaunchDarkly, Sentry y session replay. |
| MFA | Flujos `mfa` / OTP y la cabecera `X-MFA-TOKEN` para **cancelar órdenes, hacer el cierre diario y entrar a reportes** ("reports-2fa"). |
| Endpoints de órdenes (lectura) | `GET /v2/orders` (lista con filtros por query string), `GET /merchant-web/v2/orders/details/{id}` (detalle), `GET /v2/orders/last?posUuid=` y `GET /merchant-web/reports`. |
| Endpoints de escritura (no tocar) | cancelar (`/orders/v2/{id}/cancel`, `/v2/orders/{id}/cancel`), facturas (`PATCH /v2/orders/{id}/invoices`), estado de entrega (`PUT /merchant-web/orders/delivery-status`), devoluciones y restauración, conciliación diaria, empleados. |
| **Campos del detalle de una orden** | `buyer: { fullName, identificationNumber, phoneNumber, email }` y `shipment: { userAddress: { firstName, lastName, phoneNumber, street, streetNumber, description, state, municipality, latitude, longitude }, agency: { name, address, providerName, openingHours }, externalGuide, trackingNumber, status, history }`, además de `downPaymentAmount`, `financedAmount`, `invoiceId` y `employeeName`. |
| Secciones (rutas) | `/orders`, `/entregas`, `/daily-conciliation`, `/movements`, `/reports`, `/reports-hub`, `/monthly-report`, `/inventory` (con cargas por Excel), `/promotions`, `/cashback`, `/stores`, `/account` y `/documentation/cashea-web-checkout-sdk`. Hay reportes y plantillas Excel de inventario. **No consta un exporte de órdenes con datos del comprador:** está por verificar, y los reportes piden 2FA. |

### 3.2 Prueba de inicio de sesión

- Un solo intento, con Playwright headless y un filtro que bloqueaba cualquier `POST/PUT/PATCH/DELETE` hacia las APIs de Cashea salvo el de identidad.
- Resultado: `identitytoolkit … accounts:signInWithPassword` respondió **401**, el portal siguió en `/login` y no mostró ningún mensaje. No hubo pantalla de OTP.
- Interpretación: lo más probable es que el reCAPTCHA Enterprise o App Check haya rechazado el navegador automatizado. No se descarta un problema con la credencial. **Me detuve ahí** para no arriesgar la cuenta de la empleada (bloqueo por intentos) y no intentar evadir el captcha.
- Pendiente: que la titular (o Gabriel) confirme en un navegador normal que la credencial funciona y que el detalle de una orden `IN_APP` muestra el teléfono, el correo y la dirección.

### 3.3 Términos

Los términos para aliados no son públicos: el portal los hace aceptar por entidad legal (`/legal-entities/{id}/terms-acceptance`). Los términos públicos de Cashea son para compradores. **Antes de cualquier automatización sobre el portal hay que pedir a Cashea el contrato de aliado y su visto bueno por escrito.** Además, se trata de datos personales de clientes de Cashea que Cashea comparte con el comercio para cumplir la venta.

---

## 4. Claves de cruce

| De → a | Clave | Verificado |
|---|---|---|
| API ↔ Odoo (marketplace, vía Mercatech) | `identifierNumber` = parte antes del guion de `sale.order.csh_order_id` (`csh_order_id =like '<id>-%'`) | Sí: 30 de 30 órdenes "Casio Marketplace" recientes |
| API ↔ Odoo (vía B, uid 14) | `csh_order_id = '<id>'` | Sí: 8 órdenes "Casio Marketplace" |
| API ↔ Odoo (búsqueda única) | `['|', ('csh_order_id','=',X), ('csh_order_id','=like',X+'-%')]` | Sí |
| API ↔ Shopify (WEB_CHECKOUT) | tag `cashea_order_<identifierNumber>` (y `cashea_store_order_…`) → pedido `SCA####`/`SCU#####` | Sí en Casio. La de Cubitt todavía no estaba en Shopify (en curso) |
| Shopify ↔ Odoo | `sale.order.client_order_ref = SCA…/SCU…` | Sí (documento 07/09) |
| API ↔ portal | `identifierNumber` (ruta `/orders/:orderNumber`); falta confirmar si `details/{id}` usa ese número o un ID interno | Por verificar con sesión |
| Comprador | `paymentDetails.user.identificationNumber` = `res.partner.vat` (cédula, solo dígitos) | Sí; Mercatech ya lo usa para reutilizar el contacto |
| Respaldo sin ID | monto + fecha (±10 min) + tienda + cédula | No hizo falta |

Los pedidos `WEB_CHECKOUT` ya traen la cédula y el teléfono en la nota de Shopify, y `rower_sale_customer_data` los aplica. **El hueco real son los `IN_APP` (marketplace).** Una orden reciente `IN_PROGRESS` todavía no estaba en Odoo al momento de la prueba: el verificador también sirve para detectar pedidos que no llegaron.

---

## 5. Opciones

| | a) API/webhook oficial con datos del comprador | b) Endpoints internos del portal con sesión | c) Navegador headless programado | d) Exporte periódico + importación |
|---|---|---|---|---|
| Cómo | Cashea agrega `buyer.phoneNumber`, `buyer.email` y `shipment.userAddress` a `/orders/merchant/{m}` (o un `GET /orders/{id}`), idealmente con webhook `order.created/updated` | Login Firebase + `GET /merchant-web/v2/orders/details/{id}` con el Bearer | Playwright inicia sesión y lee el detalle de cada orden | Una persona (o un robot) descarga un reporte y Kenex lo importa |
| Pros | Estable, contractual, sin captcha ni cuentas personales; Kenex ya tiene las claves y el código de lectura | JSON limpio, ya tiene los campos | No depende de entender la API interna | Simple, auditable |
| Contras | Depende de los tiempos de Cashea | **El login requiere reCAPTCHA Enterprise** (el headless falló); API no documentada, cambia sin aviso; posible violación de términos; MFA en reportes | Mismo captcha; frágil ante cambios de interfaz; necesita Chromium fuera de las Edge Functions | No consta un exporte de órdenes con teléfono; los reportes piden 2FA; no es en tiempo real |
| Riesgo | Bajo | Alto (bloqueo de la cuenta, términos, datos personales) | Alto | Medio (dato personal en archivos sueltos) |
| Esfuerzo Kenex | 2-3 días después de que Cashea lo entregue | 3-5 días + mantenimiento continuo | 4-6 días + mantenimiento continuo | 1-2 días si el reporte trae los campos |
| Costo de infraestructura | Ninguno extra (Edge Function + cron en el Supabase de Kenex; consumo dentro del plan, **por verificar**) | Igual que (a), salvo que Cashea exija IP fija (entonces, un proxy o VPS pequeño, **por verificar**) | Worker con navegador: VPS pequeño, GitHub Actions programado (mínimo 5 min y sin puntualidad garantizada; minutos gratis limitados en repos privados) o servicio de navegador gestionado. **Todos por verificar** | Ninguno |

**Escritura en Odoo (aplica a cualquier opción).** Hoy Kenex tiene Odoo en **solo lectura** por decisión de Gabriel, y así sigue. Para el día que se habilite:
1. **Usuario técnico dedicado** ("Kenex – datos de clientes Cashea") con su propia clave de API. No la clave del usuario uid 14, que tiene permisos de administrador (incluida Nómina) y ya mueve integraciones.
2. **Superficie mínima.** Kenex no escribe `res.partner` directamente. Publica la propuesta en el pedido (por ejemplo, `message_post` con un bloque estructurado, o un campo de texto propio tipo "datos del cliente Cashea"). Un **módulo en Odoo, gemelo de `rower_sale_customer_data`**, la aplica con las mismas reglas: tratar como vacíos `ND`, `nocashea@email.com` y `Dirección del Cliente`, no sobrescribir datos reales, no tocar el "cliente por defecto" y avisar en el chatter si hay conflicto (otra cédula, otro contacto con el mismo teléfono). Así la lista blanca de escritura de Kenex se reduce a un método sobre `sale.order`, sin borrar ni confirmar nada.
3. **Modo propuesta primero.** El admin de Kenex muestra la cola "Cashea sin datos" con lo que propone y un botón "aprobar". Se automatiza del todo solo después de 2-4 semanas sin errores.
4. **Auditoría.** Cada propuesta y cada aplicación se registran (quién, cuándo, qué campos y el valor anterior enmascarado) en Supabase y en el chatter.
5. **Dónde corre.** Sondeo de la API + cruce con Odoo + cola: **Edge Function con `pg_cron`** en el Supabase de Kenex, cada 2-5 minutos. Si algún día hace falta un navegador (opción c), las Edge Functions no pueden correr Chromium: se necesitaría un worker aparte (VPS pequeño o servicio de navegador gestionado, costo por verificar). No lo recomiendo hoy.

**Privacidad.**
- Son datos personales de clientes de Cashea.
- Guardar en Supabase solo el mínimo (número de orden, estado del cruce, hash de la cédula y la propuesta mientras esté pendiente) y **borrar la propuesta al aplicarla o a los 30 días**. El dato vive en Odoo, que ya es el sistema de registro.
- Ningún dato personal en logs.
- Las claves de Cashea van en los secretos de Supabase, nunca en el repo.
- Confirmar con Cashea que el contrato de aliado cubre ese uso (atención y despacho del propio pedido).

**Continuidad de la cuenta.** La credencial del portal es de una empleada de Cubitt VE. Si cambia la clave, se va de la empresa o activa la verificación por correo, cualquier automatización sobre el portal se cae y además queda registrada a su nombre. Hay que pedir a Cashea **un usuario de servicio** (rol de solo lectura de órdenes) por comercio. Lo mismo para las claves de API: que estén a nombre de Kenex/Rower y no de una persona.

---

## 6. Recomendación y plan

**Recomendación:** (a) + verificador ahora, y una cola de apoyo humano mientras Cashea responde. No hacer (b) ni (c) sin la autorización escrita de Cashea.

| Paso | Qué | Quién | Esfuerzo |
|---|---|---|---|
| 0 | **Preguntar qué crea los pedidos de la vía B** (uid 14, con móvil y correo reales, unos 11.800 en 30 días hasta el 3-dic). Si es una herramienta interna que ya trae los datos de Cashea, se evalúa reutilizarla antes de construir. | Gabriel → TI de Kenex | 1 llamada |
| 1 | Solicitud formal a Cashea (a través del KAM o atencionaliado@cashea.com): (i) agregar a `GET /orders/merchant/{m}` el teléfono, el correo y la dirección o agencia del comprador, (ii) `GET /orders/{identifierNumber}`, (iii) filtros `createdFrom`/`status`/`channel`, (iv) webhook de orden creada/cambiada, (v) usuario de servicio de solo lectura en el portal, (vi) si exigen lista blanca de IP, (vii) contrato de aliado y su visto bueno sobre el uso de esos datos. También preguntar a **Mercatech** si su webhook puede mapear esos campos cuando Cashea los envíe. | Gabriel / Kenex | 1 correo; el tiempo de respuesta depende de Cashea |
| 2 | **Verificador** (solo lectura): Edge Function cada 2-5 min. Sondea las dos claves, filtra `IN_APP` y `WEB_CHECKOUT`, pagina hasta el último número visto, cruza con Odoo (§4) y marca "llegó / no llegó / llegó sin datos / cancelada en Cashea pero viva en Odoo". Alerta si una orden `IN_PROGRESS` no aparece en Odoo a los 15 min. | Boosty | 2-3 días |
| 3 | **Cola en el admin de Kenex:** "Cashea sin teléfono/correo", con el número de orden, la tienda, el monto, la cédula enmascarada, el enlace al pedido en Odoo y el enlace a la orden en el portal. La persona completa en Odoo como hoy, pero sin buscar. Se mide el tiempo entre la entrada y la completitud (hoy, 68 de 285 tardan más de un día). | Boosty | 1-2 días |
| 4 | Cuando Cashea exponga los datos: la Edge Function genera la propuesta y el módulo de Odoo la aplica (§5) en **modo propuesta** con aprobación de un clic. | Boosty + desarrollador Odoo de Kenex (módulo gemelo de `rower_sale_customer_data`) | 3-4 días |
| 5 | Usuario técnico de Odoo con permisos mínimos y una lista blanca de escritura separada de `odoo_ro.py`. Se automatiza del todo tras 2-4 semanas sin errores. | Kenex (alta de usuario) + Boosty | 1 día |

**Lo que hace falta de Gabriel/Kenex/Cashea:**
- La respuesta del paso 0.
- La confirmación manual de que la credencial del portal funciona y de que el detalle de una orden `IN_APP` muestra el teléfono, el correo y la dirección.
- El contacto del KAM de Cashea y la autorización para enviar la solicitud del paso 1.
- La decisión de habilitar escritura acotada en Odoo con un usuario técnico (hoy no está autorizada).
- Saber quién mantiene los módulos `rower_*` (Marlon Mora figura como autor de `rower_sale_customer_data`).

---

## Anexo · Fuentes

- Odoo (lectura): `mercatech.token`, `sale.order` (campos `csh_*`, `online_order_customer_data`), `res.partner`, `logistics.dispatch`, `mail.message`/`mail.tracking.value`, `ir.cron` e `ir.module.module`.
- API externa de Cashea: dos PDF entregados por Gabriel y `GET` a producción con las dos claves.
- Portal: código JavaScript público de `merchants.cashea.app` (configuración de entorno, `OrderDetailMapper` y repositorio de órdenes) y un intento de login.
- Web: [Cashea Web Checkout SDK (README)](https://unpkg.com/cashea-web-checkout-sdk@1.1.8/README.md), [FAQ de aliados sobre Cashea Link](https://intercom.help/aliados-cashea/es/articles/11778198-que-preguntas-frecuentes-hay-sobre-cashea-link) y [Términos y privacidad de Cashea (compradores)](https://intercom.help/cashea/es/articles/6203665-cual-es-la-politica-de-privacidad-y-terminos-y-condiciones-de-cashea). No se encontró documentación pública de webhooks ni de una API de órdenes con datos del comprador.
