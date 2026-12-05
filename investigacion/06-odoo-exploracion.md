# Kenex · Exploración del Odoo para el agente de atención al cliente

**Fecha de corte:** 5-dic-2026 · **Ventana "últimos 30 días":** 5-nov a 5-dic-2026 · **Método:** API de solo lectura con `scripts/odoo_ro.py` (lista blanca de métodos, `limit ≤ 50`, campos explícitos). No se escribió nada en Odoo. Los ejemplos están anonimizados: los dígitos se enmascaran con `#` y las formas de los datos se muestran con `9` (dígito) y `a` (letra).

---

## 0. Hallazgos que cambian el diseño (leer primero)

1. **El Odoo es de DISTRIBUIDORA ROWER, C.A., una sola compañía, solo Venezuela.** URL `rower.odoo.com`, moneda base Bs., RIF de la compañía cargado. No aparece Panamá ni Colombia: o operan en otro Odoo o base de datos, o no usan Odoo. Hay que confirmarlo antes de prometer cobertura multipaís.
2. **No hay conector de Shopify instalado, pero los pedidos de Shopify sí entran:** se crean con el usuario "Administrador Web", con el número de Shopify como `name` **y** como `client_order_ref` (`SCU#####` para la tienda de Cubitt y `SCA####` para la de Casio), y con un texto `marketplace_note` que empieza por `Shopify Order No:`.
3. **El rastreo de envíos NO vive en `stock.picking`.** El módulo `delivery` no está instalado, así que no existen `carrier_id` ni `carrier_tracking_ref`. El rastreo está en un modelo propio, `logistics.dispatch` (módulo `rower_logistics_dispatch`), que existe **solo desde noviembre de 2026**.
4. **La facturación de los pedidos online pasa por el Punto de Venta.** El pedido de venta se liquida en el PdV "(0114) ONLINE" (`pos_sale` con impresora fiscal) y la factura cuelga del `pos.order`, no del `sale.order`. Por eso `sale.order.invoice_ids` viene vacío aunque `invoice_status = invoiced`.
5. **No existe Helpdesk ni Reparaciones.** Las garantías se manejan con traslados de inventario a almacenes de garantía y con despachos marcados como "Garantía". No hay número de caso ni estado de reparación que el agente pueda consultar.
6. **La credencial del `.env.local` es la de una persona real con privilegios amplios** (86 grupos, entre ellos *Administration / Access Rights*, *Payroll / Administrator* y los administradores de Contabilidad, Ventas e Inventario). En los últimos 30 días ese mismo usuario creó **11.791 pedidos**, el patrón de una integración (Cashea) que usa esa misma credencial. El agente **no** debe salir a producción con esta clave (ver §6).

---

## 1. Versión, alojamiento y protocolo de API

| Punto | Resultado |
|---|---|
| `common.version` | `server_version = 17.0+e` (Enterprise), `protocol_version = 1` |
| Alojamiento | Lo más probable es **Odoo.sh**, no Odoo Online. Lo indican la base `<ODOO_DB>` (patrón proyecto-rama-build de Odoo.sh) y los módulos Python a medida instalados (`rower_*`, `mercatech_*`, Lark), que Odoo Online no permite. Conviene confirmarlo con el integrador. |
| Autenticación | `common.authenticate` funcionó con la clave **tal cual**, sin prefijo `api-` (uid 14). |
| JSON-2 (`/json/2/...`) | **No responde (HTTP 404).** JSON-2 llega con Odoo 19, y esta instancia es 17. |
| Protocolo recomendado | **JSON-RPC (`/jsonrpc`) o XML-RPC (`/xmlrpc/2/object`) con `execute_kw`.** Para un backend Node/Python, JSON-RPC sale más cómodo. Al migrar a 19 o una versión posterior habrá que pasar a JSON-2, porque la documentación de Odoo 19 marca XML-RPC y JSON-RPC como deprecados (la fecha de retiro hay que verificarla en ese momento). |

Latencias medidas por consulta (una sola llamada, búsquedas exactas): de 0,08 a 0,56 s. Un `ilike` sobre `res.partner` (≈272 mil registros) tarda de 0,6 a 0,9 s.

## 2. Compañías

- `res.company`: **1** registro, "DISTRIBUIDORA ROWER, C.A.", con país Venezuela y moneda Bs. No tiene compañía padre.
- Compañías permitidas al usuario: `company_ids = [1]`. Tiene el grupo *Multi Companies*, pero no hay otras compañías visibles.
- Monedas activas: Bs., USD y EUR. Los pedidos de los últimos 30 días están en Bs. (16.614) o en USD (280).
- La marca **no** se separa por compañía. Se distingue por almacén o tienda (p. ej. "CASIO SAMBIL ACUARIO", "CUBITT MARACAIBO"), por `product.brand` y por el campo `brand` del despacho.
- Clientes por país: 243.059 en Venezuela, 16.745 sin país y casos sueltos en otros países (2 en Panamá, 2 en Colombia). **Este Odoo no atiende Panamá ni Colombia.**

## 3. Módulos relevantes (317 instalados)

| Instalado | No instalado |
|---|---|
| `sale`, `sale_management`, `sale_stock`, `stock`, `account`, `account_accountant`, `crm` (0 leads), `point_of_sale`, `pos_sale`, `pos_settle_due`, `pos_online_payment`, `loyalty`/`sale_loyalty`, `purchase`, `sms`, `portal`, `payment`, `l10n_ve` y unos 45 módulos de localización venezolana (IGTF, retenciones, impresora fiscal The Factory, factura digital UniDigital, guía de despacho) | `website`, `website_sale`, `helpdesk`, `repair`, `delivery`/`stock_delivery`, `whatsapp`, cualquier conector de Shopify o MercadoLibre |

Módulos a medida que importan para el agente:
- **`rower_logistics_dispatch`** ("Rower Logistics Dispatch"): modelos `logistics.dispatch`, `logistics.agency`, `logistics.tracking.status` y `logistics.followup.reason`. **Es la fuente del rastreo.**
- **`mercatech_base`/`mercatech_base_product`**: tokens, operaciones API y precios Mercatech. Es una integración de catálogo y precios con un tercero.
- `rower_lark_integration`, `rower_sales_lark_notification`, `rower_lark_yummy_notification`: notificaciones a Lark.
- `l10n_ve_edi_stock(_rower)`: guía de despacho fiscal (`stock.delivery.guide`). No es rastreo de paquetería.
- Campos `x_studio_*` en `sale.order`: hay cuatro, con nombres genéricos ("Nuevo Fecha", "Nuevo Texto"...). Parecen pruebas de Studio y no los usamos.

## 4. Pedidos (`sale.order`)

**Volumen:** 78.339 pedidos en total y **16.894 en los últimos 30 días**. El pico de Black Friday fue de 2.648 pedidos el 27-nov, contra 220 a 440 por día a inicios de diciembre.

| Estado (30 d) | n | | Facturación (30 d) | n | | Entrega `delivery_status` (30 d) | n |
|---|---|---|---|---|---|---|---|
| `sale` | 14.074 | | `invoiced` | 11.537 | | vacío | 13.936 |
| `cancel` | 2.167 | | `no` | 4.752 | | `pending` | 2.255 |
| `draft` | 653 | | `to invoice` | 605 | | `full` | 702 |

El estado extra `presale` ("Preventa") existe y está en 0. `delivery_status` vacío es la norma porque la entrega de los pedidos que se liquidan en el PdV sale como "Orden de PdV" y no queda ligada al pedido. **No sirve para decir "entregado".**

**Origen del pedido (cómo se identifica):**

| Canal | Cómo reconocerlo | 30 d |
|---|---|---|
| Shopify Cubitt | `name =like 'SCU%'`; `client_order_ref = name`; `create_uid` = Administrador Web; `marketplace_note` empieza con `Shopify Order No:` | 2.138 |
| Shopify Casio | `name =like 'SCA%'` (mismas señales) | 395 |
| Yummy (a través de Shopify Cubitt) | `marketplace_note` contiene `canal: Yummy` | incluido en SCU |
| Cashea | `name = S#####`, lista de precios "MI Cashea (Bs.)", creado por el usuario de la API (uid 14) | ≈11.231 |
| Venta asistida / WhatsApp / mayoristas | `name = S#####`, creado por vendedores; mayoristas en almacén (0101) con listas MA/MB/MC | resto |
| "Public user" | 463 pedidos creados por el usuario público, probablemente un endpoint o enlace de pago (pendiente de confirmar) | 463 |

El canal **confiable** está en `logistics.dispatch.channel` (`cashea`, `shopify`, `whatsapp`, `yummy`, `mercadolibre`, `other`) y en `source_id` (p. ej. "SHOPIFY CUBITT", "CASHEA CASIO", "Whatsapp Cubitt", "Cashea link Cubitt"). En `sale.order` no se usan `tag_ids` (`crm.tag` tiene URGENTE, REGULAR y CASO ESPECIAL, pero no hay pedidos etiquetados) ni equipos de venta por canal (16.720 de los 16.894 pedidos están en el equipo "Sales"). `origin` solo está lleno en 41 pedidos.

**Campos útiles para el agente:** `name`, `client_order_ref`, `partner_id`, `state`, `invoice_status`, `amount_total`, `currency_id`, `date_order`, `warehouse_id`, `pricelist_id`, `picking_ids`, `pos_order_line_ids`, `it_dispatch_ids`/`it_dispatch_id`, `marketplace_note` (trae cédula, teléfono, agencia y forma de envío de Shopify; **es dato personal**) y `brand_ids` (marcas del pedido).

**Ejemplos anonimizados:**

```
SCU30###  · Shopify Cubitt (canal Yummy) · sale / to invoice / pending · Bs. 20.599,74
          · nota: "Shopify Order No:SCU30### · shipment_option: Yummy Delivery · invoice_nit: V#####233"
          · 1 despacho
SCA92##   · Shopify Casio · sale / no / pending · Bs. 216.496,32 · lista MI BS
          · nota: "envio: MRW retiro en agencia (agencia: VALENCIA NORTE) · cedula/RIF: V#####692 · telefono: ########…"
          · despacho: agencia MRW, seguimiento "Pendiente"
S7515#    · Cashea · sale / no / pending · Bs. 60.488,33 · lista MI Cashea
          · despacho DSP/2026/127##: MRW CASHEA, guía "aa-9999…(29 car.)", "Pendiente"
S749##    · mayorista (0101) · sale / invoiced / full · Bs. 91.247,50 · lista MA 10% Bs.
S7514#    · Cashea liquidado en PdV · sale / invoiced · Bs. 161.988,55
          → PdV "(0114) ONLINE C1 /45###" → factura 14-C1/2026/34### (pagada)
```

## 5. Entregas y rastreo

**`stock.picking`** (489.570 en total). En los últimos 30 días hubo unos 75.700 de salida: 59.832 `done`, 13.642 `cancel` y 2.212 `assigned`.
- Las salidas de pedidos online son `0114/OUT/#####` con `sale_id` y `origin = nombre del pedido`.
- Las tiendas físicas generan "Órdenes de PdV" por almacén.
- Campos disponibles: `state`, `scheduled_date`, `date_done`, `date_deadline` y `sale_id`. **No hay** `carrier_id` ni `carrier_tracking_ref`.

**`logistics.dispatch`** (despachos; 12.625 registros desde noviembre de 2026):

| Campo | Uso para el agente |
|---|---|
| `name` (`DSP/2026/#####`), `date`, `sale_order_id`, `picking_id` | Enlace con el pedido (12.328 de 12.625 tienen pedido) |
| `channel`, `source_id`, `brand` (casio/cubitt/garantia), `department` (web/support) | Canal y marca |
| `agency_id` | MRW CASHEA 7.830 · MRW 1.519 · Yummy 1.128 · ZOOM 848 · Interno (2 mensajeros) 959 · TEALCA 18 |
| `category_id` | Nacional 10.206 · Delivery 2.298 · Garantías 23 |
| `tracking_code` | Guía de la agencia (10.927 con guía) |
| `tracking_status_id` | Pendiente 3.044 · Enviado 9.536 · En ruta 6 · **Entregado 32** · Devuelto 2 · (Recibido y Recibido en agencia sin uso) |
| `shipped` (10.160), `paid`, `urgent`, `trip_type` (todo "delivery" por ahora), `followup_ids`/`followup_reason_id` (Producto equivocado, Grabado láser faltante, Garantía, Otro) | Retiros y reenvíos |
| `customer_name`, `customer_vat`, `phone`, `email`, `delivery_address`, `maps_url`, `latitude`/`longitude`, `label_image` | **Datos personales: el agente no debe exponerlos** |

Implicaciones:
- En la práctica el estado final que se registra es **"Enviado"**: solo 32 despachos llegaron a "Entregado". El agente debe responder "salió el [fecha] por [agencia], guía [código]" y no afirmar que ya se entregó.
- Los pedidos anteriores a noviembre de 2026 no tienen despacho. Para ellos solo queda el estado del picking.

## 6. Facturas (`account.move`)

- Últimos 30 días: **12.372 facturas de cliente**, todas `posted`. Por estado de pago: `paid` 11.298, `not_paid` 805, `in_payment` 171, `partial` 53 y `reversed` 45.
- Diarios: "(0114) C1/C2 – FACTURA DE VENTAS POS" suma 11.310 y "Customer Invoices" 1.062. **El 91 % de las facturas sale del PdV.**
- La ruta del pedido a la factura es `sale.order.pos_order_line_ids → pos.order (state = invoiced, account_move) → account.move (name, payment_state)`. `invoice_origin` guarda el nombre del pedido de PdV, no el del pedido de venta.
- En las ventas del canal mayorista (0101) la ruta estándar `sale.order.invoice_ids` sí aplica.
- Factura fiscal digital: existe `l10n_ve_uni_system_reference` (UniDigital), vacío en las muestras.

## 7. Clientes (`res.partner`) y match desde WhatsApp

- 271.768 contactos, de los cuales 259.849 son clientes (`customer_rank > 0`). Entre los clientes hay 246.956 con `mobile`, 101.203 con `phone`, 259.246 con `email` y 255.250 con `vat`.
- **Formatos de teléfono observados (enmascarados):**
  - `0414#######`: 11 dígitos locales, el formato dominante en clientes de Shopify.
  - `+58 414-#######`, `+58 414 ###-####` y `+58414#######`.
  - Un valor de relleno de 2 letras en `phone`, en unos 15.900 contactos.
  - Números repetidos: un mismo número local está en 1.097 contactos y otros en 546, 283... Son teléfonos de tienda o de relleno.
- **`phone_sanitized`** (E.164, `+58…`) está **almacenado e indexado**. Odoo lo calcula del `mobile` y, si falta, del `phone`. Una búsqueda exacta tarda unos 0,2 s. Hay valores de `phone_sanitized` compartidos por hasta 284 contactos.
- `phone_mobile_search` funciona con `ilike` sobre los últimos 10 dígitos (unos 0,2 s) y cubre los casos en que el número está en `phone` y no en `mobile`.
- **Cédula/RIF (`vat`):** la cédula suele estar solo en dígitos, sin "V" (7 u 8 dígitos). Las empresas aparecen como `J#########`, `#########` o `########-#`, sin un formato único. No hay tipo de identificación LATAM en uso. Hay un mismo `vat` repetido en hasta 6 contactos.
- Para Cashea y Shopify se crea un contacto por cliente. Los pedidos de Shopify **también** traen la cédula y el teléfono dentro de `marketplace_note`, y el despacho los copia en `customer_vat` y `phone`.
- Match recomendado desde WhatsApp: `wa_id` (`58414…`) → `+58414…` → `phone_sanitized = ` → si no hay resultado, `phone_mobile_search ilike <últimos 10>` → si hay 0 o más de 1 contacto, pedir un segundo factor (§9).

## 8. Garantías y servicio técnico

- `helpdesk.ticket` y `repair.order` **no existen**, y `crm.lead` tiene 0 registros.
- Las garantías se registran así:
  - Traslados internos al almacén **"(3737) GARATIAS CUBITT ROWER"**: 2.746 traslados, de ellos 2.617 `done` y 27 `assigned`, con contacto pero sin `origin`.
  - "(0202GT) GARANTÍAS CASIO C.C.C.T.": 1 traslado.
  - Almacén "(01MT) MESA TALLER".
  - Despachos con `department = support` / `brand = garantia` (193 a 198) y motivo de seguimiento "Garantía".
- No hay número de caso, diagnóstico ni estado de reparación. **El agente no puede responder "¿cómo va mi garantía?" desde Odoo.** Puede ubicar el traslado o despacho más reciente del cliente hacia o desde un almacén de garantía y, con eso, pasar el caso a una persona.

## 9. Productos

- 10.050 plantillas (10.026 vendibles), todas sin seguimiento por lote o serie (`tracking = none`), así que **no hay seriales para validar garantía**.
- Marca: el campo **`it_brand_id` → `product.brand`** da CASIO 6.222, Q&Q 2.442, CUBITT 1.166, AIMANT 4, LASERPECKER 3, TELSTAR 1, y 212 sin marca. También existen MAXELL, SONY, GP y "OTRAS MARCAS", sin productos. En el pedido, `brand_ids` resume las marcas.
- Categorías por tipo de producto (correas, calculadoras, audífonos, displays, merchandising).
- El `name` es el código de modelo (p. ej. "AP-S450BN") y `default_code` viene vacío en las muestras. `list_price = 1,0` en las muestras: **los precios viven en las listas de precios** (MI BS, MI Cashea, MA/MB/MC por descuento) y en Mercatech. El agente no debe citar `list_price`.

## 10. Permisos del usuario de la API

`check_access_rights('read')` devolvió `true` para sale.order, sale.order.line, stock.picking, account.move, res.partner, product.template, product.category, pos.order, crm.lead y res.company. `helpdesk.ticket`, `repair.order` y `delivery.carrier` respondieron "el objeto no existe".

El usuario también tiene permiso de **escritura** de administrador en Ventas, Inventario, Contabilidad, Compras y Nómina, y puede administrar permisos. El script de solo lectura lo bloquea del lado cliente, pero la clave en sí no está limitada.

---

## 11. Mapa "pregunta del cliente → consulta Odoo"

Antes de cualquier consulta de pedido hay que verificar la identidad (§13).

| Pregunta | Consulta (solo lectura) | Qué responde el agente |
|---|---|---|
| **¿Dónde está mi pedido?** | 1) `sale.order.search_read([('partner_id','=',P)], fields=[name,state,date_order,amount_total,currency_id,brand_ids], order='date_order desc', limit=5)` o `[('name','=',N)]`. 2) `logistics.dispatch.search_read([('sale_order_id','=',SO)], fields=[name,date,agency_id,category_id,tracking_code,tracking_status_id,shipped,urgent], limit=5)`. 3) Si no hay despacho: `stock.picking.search_read([('sale_id','=',SO),('picking_type_code','=','outgoing')], fields=[name,state,scheduled_date,date_done], limit=5)` | Estado del despacho, agencia y guía (con el enlace de rastreo de MRW, ZOOM o Tealca si lo hay). Si está "Pendiente": en preparación. Para Yummy o mensajero interno: entrega local. |
| **¿Ya me facturaron?** | `sale.order.invoice_status`. Si es `invoiced`: `pos_order_line_ids → pos.order.read([account_move,state])` → `account.move.read([name,payment_state,invoice_date])`. Si no hay PdV: `sale.order.invoice_ids` | "Facturado el [fecha], factura [número], pagada / pendiente". **No** se envía el PDF por el agente sin un flujo aparte. |
| **¿Cuándo llega?** | Despacho: `date`, `shipped`, `agency_id`, `category_id` (Delivery o Nacional) + `stock.picking.scheduled_date` | Una ventana según la agencia y el tipo de envío, con una regla de negocio que Kenex debe dar (p. ej. Delivery Caracas 24-48 h, Nacional MRW X días). **No** se inventan fechas: Odoo no guarda una fecha estimada de entrega. |
| **Mi pedido de Shopify #SCU…** | `sale.order.search_read([('client_order_ref','=','SCU…')], limit=1)` (0,11 s; mejor que buscar por `name`) | Igual que "¿Dónde está?". |
| **Garantía** | Contacto → `stock.picking.search_read([('partner_id','=',P),'|',('location_dest_id','child_of',GARANTIA),('location_id','child_of',GARANTIA)], fields=[name,state,date_done,scheduled_date], limit=5)` + `logistics.dispatch.search_read([('partner_id','=',P),('department','=','support')], limit=5)` | Solo "recibimos tu equipo el [fecha]" o "se te reenvió el [fecha] por [agencia]". Todo lo demás pasa a una persona. El diagnóstico y la política de garantía salen de la base de conocimiento, no de Odoo. |
| **¿Tienen el modelo X?** (fuera de pedidos) | `product.template` por `name ilike` + `it_brand_id`, y existencias por almacén con `stock.quant` (por validar) | Disponibilidad sin precio, o con el precio de la lista que aplique según el canal. |

## 12. Riesgos

**Rendimiento**
- La carga es alta: unos 17 mil pedidos al mes en pico, 61 mil órdenes de PdV en 30 días y más de 3 millones de asientos.
- Se evitan los `ilike` sobre `marketplace_note`, `vat` o nombres en las tablas grandes. Se busca por campos exactos e indexados (`client_order_ref`, `name`, `phone_sanitized`, `partner_id`, `sale_order_id`), con `limit` y campos explícitos.
- Hace falta caché por conversación y un límite de llamadas por minuto, sobre todo en días de campaña: el Black Friday multiplicó el volumen por 8.
- Odoo.sh no ofrece réplica de lectura. Si el volumen del agente crece, conviene una capa intermedia (API propia o MCP) con caché o sincronización incremental de pedidos, despachos y estado de factura.

**Multi-compañía y multipaís**
- Este Odoo solo cubre Venezuela. Panamá y Colombia no están aquí, y el agente necesita un enrutamiento por país o tienda hacia la fuente correcta. **Riesgo comercial:** prometer "consulta de pedidos" en los tres países sin tener la fuente.

**Datos personales**
- `res.partner`, `logistics.dispatch` (dirección, coordenadas, cédula, foto de la etiqueta térmica) y `marketplace_note` concentran datos personales.
- El agente debe leer con una **lista blanca de campos por modelo** y no devolver dirección, cédula completa, correo ni teléfono, ni siquiera al titular: puede confirmarlos enmascarados ("termina en 692").

**Credencial**
- La clave actual es de una persona con permisos de administrador (incluida Nómina) y probablemente la comparte una integración de Cashea.
- Revocarla o rotarla rompería esa integración. Usarla en el agente mezcla la auditoría y deja todo el ERP a una sola fuga de distancia.
- **Recomendación:** pedir un usuario interno dedicado, "Agente IA – solo lectura", con lectura en Ventas, Inventario, PdV, Facturación y Contactos más el modelo de despachos, sin Nómina ni Administración, y con su propia clave de API. Además, mantener la lista blanca del lado cliente.

**Calidad de datos**
- Contactos duplicados por teléfono o cédula, teléfonos de relleno y formatos de RIF mezclados.
- `delivery_status` no es confiable y el despacho rara vez llega a "Entregado".
- No hay despachos antes de noviembre de 2026.

**Versión**
- Odoo 17. Cuando migren, cambia el protocolo de la API (JSON-2) y posiblemente los modelos propios. El conector del agente tiene que quedar aislado en una sola capa.

## 13. Recomendación de verificación de identidad

Hay tres niveles. Ninguna búsqueda devuelve datos mientras no se cumpla el nivel requerido.

1. **Nivel 1 – WhatsApp con un solo contacto.**
   - El número de WhatsApp (verificado por Meta) se normaliza a E.164 y se busca con `phone_sanitized = `.
   - Si aparece **exactamente un** contacto y el número no es compartido (`search_count = 1`), el agente puede listar los pedidos de ese contacto con su estado, agencia y guía.
   - No muestra montos de factura ni datos de entrega.
2. **Nivel 2 – Segundo factor**, obligatorio en cualquiera de estos casos:
   - 0 contactos o más de 1;
   - el cliente pregunta por un pedido de otro contacto;
   - el canal es Instagram o el chat web, donde no hay teléfono verificado;
   - la pregunta es por facturas o montos.

   El factor pedido es el **número de pedido (SCA/SCU/S#####) + los últimos 4 dígitos de la cédula o RIF**. Se comparan con los dígitos normalizados de `partner.vat` o, en su defecto, de `logistics.dispatch.customer_vat`. Si fallan 3 intentos, se bloquea la consulta por 1 hora y se pasa a una persona.
3. **Nunca:**
   - buscar pedidos solo con una cédula, porque en Venezuela las cédulas circulan con facilidad;
   - confirmar si una cédula o un teléfono "es cliente";
   - leer en voz alta dirección, correo o cédula completa;
   - cambiar nada en Odoo (direcciones, cancelaciones). Esas solicitudes pasan a una persona.

Cada consulta queda registrada en el lado del agente: quién preguntó, con qué canal, qué factor usó, qué registros leyó y la fecha.

---

## Anexo: script

`scripts/odoo_ro.py` lee `.env.local` sin imprimirlo y nunca muestra la clave.

Reglas que impone:
- Lista blanca de métodos: `common.version`, `common.authenticate` y, en `execute_kw`, `search`, `search_count`, `search_read`, `read`, `read_group`, `fields_get`, `name_search` y `check_access_rights`. Cualquier otro método aborta con código 2; se probó con `write`.
- `limit` entre 1 y 50 en los métodos de búsqueda, y campos explícitos en `search_read` y `read`.

Uso:
- `python -I scripts/odoo_ro.py version | login | json2probe`
- `python -I scripts/odoo_ro.py call <modelo> <método> '<args JSON>' '<kwargs JSON>'`

Preguntas abiertas para Kenex:
1. ¿Panamá y Colombia usan otro Odoo, otra base o ningún ERP?
2. ¿La credencial actual la usa la integración de Cashea?
3. ¿Qué tiempos de entrega se prometen por agencia y tipo de envío?
4. ¿Las garantías se registran en otro sistema (Lark, hojas de cálculo)?
