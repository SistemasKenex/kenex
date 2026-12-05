# Kenex · Exploración de la tienda Shopify de Cubitt Venezuela (vertical de ventas)

**Fecha de corte:** 5-dic-2026 · **Ventana "últimos 30 días":** 5-nov a 5-dic-2026 · **Método:** Admin GraphQL API **2026-10** (última estable; 2027-01 responde pero sigue como *release candidate* hasta enero) con `scripts/shopify_ro.py`. El script solo hace un POST de escritura, el del token (*client credentials grant*), y rechaza antes de enviarlo cualquier documento que contenga `mutation` o `subscription`, que no empiece por `query`/`{` o que pida `first/last > 50`. No se escribió nada en Shopify. Los datos personales se reportan solo como forma (`+99999…13` = prefijo y largo).

---

## 0. Hallazgos que cambian el diseño (leer primero)

1. **Las credenciales son de una app ajena al proyecto, con scopes mínimos.** La app se llama **"Cubitt OS Data Pipeline"** y solo tiene `read_orders`, `read_all_orders`, `read_products` y `read_customers`. **Faltan** `read_inventory`, `read_locations`, `read_discounts`, `read_draft_orders`, `read_markets`, `read_locales` y `read_publications`. Si se cambian los scopes o se rota el secreto, se toca el pipeline de datos de otro equipo. Recomendación: **una app propia de Kenex CS** en el Dev Dashboard, con los scopes de la §9.
2. **El catálogo es pequeño:** 74 productos (69 activos) y 459 variantes. Cabe completo en 5 consultas (unos 7 s). **El espejo local sale casi gratis**, y el resync completo no necesita *bulk operations*, que además son una mutación.
3. **El 99 % de las fotos están en WEBP** (1.363 de 1.380 imágenes), y **WhatsApp no acepta WEBP como imagen**. El CDN negocia el formato por el encabezado `Accept`: `&format=jpg` **no basta** (con `Accept: image/webp` sigue devolviendo WEBP). **`&format=pjpg` fuerza JPEG siempre.** Ninguna imagen original pasa de 1,73 MB.
4. **El precio en Bs ya existe en Shopify, pero a nivel de producto, no de variante:** el metafield `custom.bs_price` es un texto ("Bs. 148,879.94") que se recalculó hoy con la tasa 936,35 en 71 de 74 productos. Tiene desfases: uno quedó con la tasa del 27-nov y otro calcula el precio sobre la variante más cara. **El precio en Bs debe calcularlo Kenex** con la tasa del día, no leerse de ese texto.
5. **Casi ningún pedido pasa por el checkout de Shopify:** 296 de los 300 pedidos más recientes entran por una app de checkout propia (`sourceName = 353588248577`, app "checkout-app"), sin pasarela (`paymentGatewayNames = [""]`). El método de pago va en *tags* (`pago_movil`, `cashea`, `debito_inmediato`) y la tasa usada va en otro tag (p. ej. `936.3518`). Los datos fiscales y bancarios (RIF, teléfono, referencia, tasa BCV, total en Bs, ids de Cashea, guías de MRW/Zoom) viajan **como texto libre en `note`**. Esa nota es dato personal.
6. **El número de pedido coincide con Odoo:** desde el 2-ene-2026 es `SCU#####` (el primero fue `SCU22163`). Antes era `#NNNNN` (el último, `#22162`, del 29-dic-2025). En los últimos 30 días hubo **2.124 pedidos**, frente a los 2.138 `SCU` contados en Odoo en una ventana equivalente. **El seguimiento no está en Shopify:** los pedidos FULFILLED no traen `trackingInfo`, así que la postventa queda en Odoo/`logistics.dispatch`, como se había decidido.
7. **El stock está en 0 en la mitad de las variantes:** 237 de 459 (52 %). De los 69 productos activos, 23 no tienen ninguna variante disponible (entre ellos el AURA). La disponibilidad (`availableForSale`) es coherente con la cantidad: con política DENY no hay ninguna variante disponible con stock ≤ 0. **No pudimos ver el stock por location** (hay 2 locations, sin scope para leerlas) ni quién lo sincroniza.

---

## 1. Tienda, scopes y datos protegidos

| Punto | Resultado |
|---|---|
| Tienda | "Cubitt Venezuela", `cubitt-venezuela.myshopify.com` |
| Dominio público | `https://cubitt.com.ve` (SSL) |
| Plan | **Shopify Plus** (`shopifyPlus: true`). Throttle observado: 20.000 puntos, que se reponen a 1.000/s. |
| Moneda | **USD** (única moneda de presentación). Formato `${{amount}}`. |
| Zona horaria / país | America/Caracas · facturación en Caracas, VE · envía solo a `VE` |
| Impuestos | `taxesIncluded` = true en los pedidos y `totalTax` = 0 en los 50 más recientes: **el precio publicado es el final**. El envío se cobra aparte (37 de 50 pedidos, p. ej. $5). |
| Idiomas / markets / publicaciones | **Sin acceso** (`read_locales`, `read_markets`, `read_publications`). La tienda y el catálogo están en español. |
| Token | `POST https://{shop}/admin/oauth/access_token` con `grant_type=client_credentials`, `client_id` y `client_secret` en form-urlencoded. Responde `access_token`, `scope` y `expires_in` ≈ 86.400 s: **dura 24 h y hay que renovarlo.** |
| Clientes | `customersCount` = **92.398**. **No hay restricción de datos protegidos:** en 50 clientes con pedidos vienen `email` (50/50), `phone` (40/50, formato E.164 `+99999…13`, es decir +58 y 10 dígitos), nombre (50/50) y ciudad (50/50). Para ventas no hace falta: conviene que la app de Kenex **no** pida `read_customers`, o que lo use solo para identificar al cliente por teléfono. |

## 2. Catálogo

### 2.1 Conteos

| Métrica | Valor |
|---|---|
| Productos | **74** · ACTIVE 69 · DRAFT 3 · ARCHIVED 2 · publicados en la tienda online 68 |
| Variantes | **459** (entre 1 y 28 por producto; mediana ≈ 5) |
| Colecciones | **53** (en su mayoría *smart*) |
| Vendor | Solo "Cubitt Venezuela". **No sirve para separar marcas.** |

**Tipos de producto:** Reloj 16 · Termo 14 · Banda 11 · Audífonos 7 · Bocina 7 · Bolso 3 · Cargador 3 · Gorra 3 · Báscula 2 · y uno de cada uno de Bandas de Resistencia, Medias, Protector, Scrunchies, Belt, Tote Bag, `PPLR_HIDDEN_PRODUCT` y sin tipo.

**Excluir del agente:** "Item Personalization" (`PPLR_HIDDEN_PRODUCT`, cargo de personalización de $5 con 999.998.420 unidades ficticias y sin seguimiento de inventario), "Yummy Test - Banda Terra" (DRAFT, $0,01), los DRAFT/ARCHIVED y "Wireless Earbuds Gen2", que está ACTIVE con stock pero sin `onlineStoreUrl` (no publicado en la tienda online, así que no hay link que mandar).

**Tags frecuentes:** líneas (Aura, Aura Pro, Viva, Viva pro, Terra, Hero, CT4, CT4GPS, CT2pro…), categorías (Reloj, Relojes, Smartwatches, Banda, Termo, Audio, Bocina, Audífonos), segmentos (Jr, Teens, Jr. + Teens, Lifestyle, Performance, Collabs, New) y GPS. Hay duplicados de mayúsculas y plural ("Reloj"/"Relojes", "cargador"). Los tags de **compatibilidad de bandas** (CT2proS2, CT2pro Serie3, CT2Pro MAX…) son clave para recomendar accesorios.

**Colecciones (tamaño):** Products 72 · Productos 71 · Productos arriba de $15 54 · **Kores15%** 51 · Accesorios y bandas 40 · Productos (sin bandas) 38 · Halloween – sin rebaja 34 · Regalos por menos de $30 31 · Accesorios 26 · Regalos por menos de $75 24 · Mejor vendidos 17 · Todo para niños 17 · Jr. + Teens 15 · Smartwatch Essentials 15 · **BF-15 14 · BF-20 5 · BF-25 16 · BF-30 16 · BF-10 1** · Audio 14 · Termos Cubitt 14 · Power's 12 · Bandas 11 · Regalos por menos de 140$ 8 · Termos para niños 8 · Kids collabs 8 · Audífonos 7 · Bocinas 7 · Ofertas 6 · Smartwatches 6 · Smartwatches new 6 · Headphone's Powers 5 · Gear 5 · Reloj Inteligente para niños 5 · Aura's 4 · Viva's 4 · New Arrivals 4 · Relojes Cubitt Jr. 4 · Smartwatch Gen1 4 · Termos Jr. x Disney 4 · y otras de 1 a 3 productos (promos puntuales como "Hero Gen4 + gorra Jr. por $5" y "Viva Pro 2 + Earbuds"). Las colecciones BF-xx y Kores15% parecen **agrupar descuentos por porcentaje** (Black Friday y un convenio). No se pudo confirmar sin `read_discounts`.

### 2.2 Estructura de un producto

- **Título y descripción:** la descripción en texto plano mide entre 30 y 959 caracteres (mediana 405) y ninguna está vacía. Las bandas traen descripciones mínimas ("Compatible con CT2pro Series2.").
- **Títulos repetidos:** hay **cinco productos "Banda Clásica"** con handles distintos (uno por modelo de reloj compatible). El agente tiene que desambiguar por compatibilidad, no por título.
- **Opciones:** casi siempre una sola. Color en 65 productos, Title (default) en 8, Talla en 1 y Modelo en 1. **Los colores de relojes, termos y audio están en inglés** ("Obsidian Black", "Deepest Blue", "Rose Gold"); los de las bandas, en español ("Negra Clásica", "Camuflaje Gris").
- **SKU y código de barras:** presentes en el 100 % de las variantes. Siguen el patrón `CT-AURA1`, `CT-VIVAP2-1`, `CTHB24-1` o `S23-1`, donde el sufijo numérico codifica el color (1 = Black, 2 = Blue, 5 = Rose, 8 = Gray, 9 = Brown).
- **Precio:** en USD, entre $5 y $207 (mediana $25). `compareAtPrice` > precio en 25 variantes, es decir, ofertas visibles (p. ej. Power Go Gen2 a $63 en vez de $84). Todas las variantes de un mismo producto suelen tener el mismo precio.
- **Inventario:** 458 de 459 variantes con `tracked = true` y política `DENY`. `inventoryQuantity` = `sellableOnlineQuantity` en todas. Distribución: 237 en 0, 25 en 1, 19 en 2 y 86 por encima de 20.
- **Media:** 1.421 elementos (1.380 imágenes y 41 videos). Entre 1 y 82 por producto (mediana ≈ 20). Todos los productos tienen imagen, 451 de 459 variantes tienen imagen propia y el 99 % de las imágenes tiene `alt`. Medidas típicas: 1000×1000 (máximo 2.251 px de ancho). Formatos originales: webp 1.363, jpeg 8, png 8, gif 1. Peso máximo 1,73 MB, mediana 0,17 MB.
- **URL:** `onlineStoreUrl` = `https://cubitt.com.ve/products/{handle}`. Acepta `?variant={id}` y UTM sin problema (HTTP 200).
- **Metafields útiles para el agente:**
  | Metafield | Cobertura | Contenido |
  |---|---|---|
  | `custom.bs_price` (texto) | 74/74 | "Bs. 88,017.07". Ver la §0.4. |
  | `custom.spec_1/2/3` | 66/74 | Tres especificaciones cortas ("AMOLED 1.85\"", "GPS", "10 días", "5ATM"). |
  | `custom.specifications` (rich text JSON) | 55/74 | Ficha técnica: pantalla, Bluetooth, sensores, resistencia al agua, batería. |
  | `custom.key_benefits` (rich text) | 56/74 | Beneficios con argumento de venta. |
  | `product.specifications` / `product.function` (HTML) | 21–23/74 | Formato heredado: carcasa, ATM, mAh, compatibilidad con iOS y Android. |
  | `custom.badges` | 54/74 | ["GPS","VITA AI"], ["Personalizable"]… |
  | `reviews.rating` / `rating_count`, `okendo.*`, `stamped.*` | 39–52/74 | Reseñas (útiles como prueba social). |
  | `shopify--discovery--product_recommendation.related_products` / `complementary_products` | 59–64/74 | **Recomendaciones de venta cruzada que la tienda ya curó.** |
  | `custom.separate_variant_as_product` | 68/74 | El tema muestra cada color como si fuera un producto. |
  | Atributos de la taxonomía de Shopify (`shopify.smart-watch-features`, `watch-display`, `connectivity-technology`…) | 7–45/74 | Referencias a metaobjetos. Requieren otra consulta para resolverlos. |
- **Cobertura de especificaciones que preguntará el cliente**, contando descripción y metafields de los productos activos: batería en 31 productos (mAh en 23), compatibilidad en 46, iOS en 32, Android en 16, ATM/IP68 en 11 y 8, **garantía solo en 10**. La política de garantía tiene que salir de la base de conocimiento, no de Shopify.

### 2.3 Tres productos de ejemplo (resumidos)

| | VIVA Pro 2 | Hydro Bottle | Power Go Gen2 |
|---|---|---|---|
| Tipo / tags | Reloj · GPS, Reloj, VIVAPro | Termo · Accesorios, Termo | Bocina · Audio, Bocina |
| URL | cubitt.com.ve/products/viva-pro-2 | …/hydro-bottle | …/power-go-gen2 |
| Descripción | 766 car. ("pantalla AMOLED HD de 1.85”, GPS integrado de una banda, barómetro y brújula…") | 391 car. | 371 car. |
| Opciones | Color × 5 (Obsidian Black, Deepest Blue, Rose Gold, Wolf Gray, Mocha Brown) | Color × **28** | Color × 5 |
| Precio | $159 (sin compareAt) · bs_price Bs. 148.879,94 | $35 · Bs. 32.772,31 | **$63, antes $84** · Bs. 58.990,16 |
| Stock | 842 en total (73 a 249 por color, todos disponibles) | 383 en total, varios colores en 0 | 26 en total: Black 0, Blue 24, Silver 1, Lilac 0 |
| SKU | CT-VIVAP2-1…9 | CTHB24-1, CTHB2400M-18… | CT-PWGO2-1…7 |
| Media | 31 | 82 | 22 |
| Specs | AMOLED 1.85" / GPS / 10 días · badges GPS, VITA AI | badge Personalizable · ★5,0 (42 reseñas) | Potencia 16 W / 9 h / Resiste al agua |

## 3. Locations e inventario

- `locationsCount` = **2**. Los nombres no se pueden leer (falta `read_locations`) ni el desglose por location (`inventoryLevels` exige `read_inventory`).
- Lo que sí se puede leer con `read_products` es `variant.inventoryQuantity` (total de todas las locations), `sellableOnlineQuantity` y `availableForSale`. Las tres coinciden y la política DENY impide vender sin stock.
- **¿Es confiable para decir "disponible"?** Es confiable para lo que vende *la tienda online*: es exactamente lo que el checkout dejará comprar. Lo que no sabemos es: (a) cada cuánto se sincroniza con Odoo, que tiene almacenes por tienda física; (b) si una de las 2 locations es una tienda física cuyo stock no debería ofrecerse online. Por ahora el agente debería decir "disponible en la tienda online" y **nunca prometer cantidades**. Por encima de 0 basta con "hay disponibilidad"; con 1 o 2 unidades, "quedan pocas unidades".
- 72 de 74 productos tienen `updatedAt` = hoy. Coincide con un proceso diario que reescribe `bs_price`, y quizá también el stock. **Consecuencia:** `products/update` se disparará para todo el catálogo al menos una vez al día.

## 4. Pedidos

| Métrica | Valor |
|---|---|
| `ordersCount` total | 29.060 (el primero, `#1001`, es de jun-2020) |
| Últimos 30 días | **2.124** · open 1.532 · cancelled 48 · unfulfilled (unshipped) 1.579 · shipped 545 · paid 2.050 · pending 26 |
| Formato de `name` | `SCU#####` desde el 2-ene-2026 (`SCU22163`); antes `#NNNNN`. Rango de los 300 más recientes: SCU29766–SCU30065. **Coincide con `client_order_ref` en Odoo**, salvo los pedidos de 2025 y anteriores, que en Shopify se llaman `#NNNNN`. |
| Canal (`sourceName`) | Muestra de 300: 296 con `353588248577` (app "checkout-app", checkout propio) y 4 con `web` (Online Store). En 30 días: 59 por `web`. |
| Pasarela | Muestra de 300: 296 vacías. Las 4 de `web`: "Pago con divisas electrónicas" (manual) y "Pago con divisas efectivo". |
| Método de pago (tags, 30 días) | `pago_movil` 1.566 · `cashea` 1.502 · `debito_inmediato` 443 (no son excluyentes: Cashea lleva inicial por Pago Móvil). Zelle y Binance: 0. |
| Envío (tags y `shippingLine`, 30 días) | `delivery_caracas` 807 · `mrw` 612 · `zoom` 576 · `yummy` 21. Títulos: "Delivery en Caracas", "MRW retiro en agencia", "ZOOM Retiro en agencia", "TEALCA o DOMESA…". |
| Estados (muestra de 300) | Financiero: PAID 295, VOIDED 3, PENDING 2 · Fulfillment: UNFULFILLED 297 |
| Seguimiento | **0 pedidos con `trackingInfo`**. Los FULFILLED tampoco traen empresa ni URL. Algunas notas incluyen "guia zoom/mrw" y "etiqueta zoom/mrw" como texto. |
| Descuentos en pedidos | 0 de 300 con código o monto de descuento. Las promos se aplican vía `compareAtPrice` o colección. |
| Ticket | Mediana $61,25 · máximo $418 (muestra de 300) |
| `note` (296/300) | Etiquetas que contiene (sin valores): rif cliente, telefono cliente, rif pagador, telefono pagador, referencia, proveedor bancario, tasa bcv / tasa del bs, total en bs, precio total en bs, cupon, descuento, envio, costo envio, cashea_order_id, cashea_down_payment, cashea_financed_amount, agencia, guia/etiqueta zoom/mrw. **Es dato personal y financiero.** |
| Draft orders | Sin acceso (`read_draft_orders`) |

Para la vertical de ventas, los pedidos solo sirven para dos cosas: (a) medir conversión con UTM; (b) validar en la postventa que el `SCU` existe. **La postventa sigue en Odoo.**

## 5. Descuentos y promociones

`codeDiscountNodes`, `automaticDiscountNodes` y `discountNodes` devuelven **ACCESS_DENIED** (falta `read_discounts`). Las promos que sí se ven son:
- `compareAtPrice` en 25 variantes, la forma confiable de decir "antes $84, ahora $63".
- Colecciones BF-10/15/20/25/30, Kores15%, "Ofertas", "Halloween – sin rebaja" y combos ("Hero Gen4 + gorra Jr. por $5"). Probablemente son la condición de descuentos automáticos o de códigos.
- **Regla para el agente:** sin `read_discounts`, no debe anunciar descuentos que no estén reflejados en `compareAtPrice`. Con el scope, puede leer los automáticos vigentes y sus colecciones.

## 6. Búsqueda y latencia

`products(first: 5, query: …)` desde Caracas: **mediana 0,27 s, máximo 0,35 s** (11 consultas). `productVariants(query:)`: entre 0,33 y 0,37 s. La descarga completa del catálogo, en 5 páginas de 15, tarda entre 1,2 y 1,5 s por página y cuesta entre 170 y 200 puntos por página (el bucket es de 20.000).

| Consulta | Resultado |
|---|---|
| `title:*aura*` | AURA, AURA Pro, Cargador Viva's y Aura's, AURA 2, AURA Pro 2 ✔ |
| `aura` | Mezcla relojes y accesorios (protector, banda) ✔ |
| `reloj gps` | VIVA Pro, AURA Pro, VIVA Pro 2, VIVA 2, AURA 2 ✔ (cruza el tipo y el tag GPS) |
| `sku:CT-AURA1` | AURA ✔ |
| `status:active inventory_total:>0 product_type:Bocina` | Power Pro Gen2, Power Go Gen2 ✔ (filtra por stock) |
| **`audifonos`** (sin tilde) | **0 resultados** ✘ · `Audífonos` sí devuelve resultados |
| **`banda negra`** | Encuentra bandas por "banda", pero **"negra" no casa con los colores en inglés** ✘ |
| `option1:Black` (variantes) | Funciona, pero solo en inglés |
| `search(...)` de Admin | No existe en `QueryRoot`. `shop.search` (deprecado) responde con resultados mezclados. |

**Conclusión:** la búsqueda de Admin es rápida y sirve para filtros exactos (SKU, tipo, tag, stock), pero **distingue tildes y no tiene sinónimos ni traducción de colores**, y el lenguaje del cliente por WhatsApp es justamente ese. Hace falta una capa de búsqueda propia.

## 7. Webhooks para mantener un espejo (solo documentado; no se creó ni consultó nada)

| Topic | Scope | Uso |
|---|---|---|
| `products/create`, `products/update`, `products/delete` | `read_products` | Título, precio, variantes, media, status y metafields (los metafields no vienen completos en el payload: hay que releer el producto por GraphQL al recibir el evento). |
| `inventory_levels/update` (y `connect`/`disconnect`) | `read_inventory` | Stock por location en tiempo casi real. |
| `inventory_items/update` | `read_inventory` | Cambios de SKU o de seguimiento. |
| `collections/create|update|delete` | `read_products` | Colecciones de promo (BF, Kores15%). |
| `discounts/create|update|delete` (o el equivalente vigente en 2026-10) | `read_discounts` | Promos vigentes. |
| `app/uninstalled` | — | Higiene. |

Notas: (a) en una app del Dev Dashboard, las suscripciones se declaran en `shopify.app.toml` y se publican con la CLI; no hace falta crearlas por API; (b) Shopify no garantiza la entrega ni el orden de los webhooks, así que hacen falta **idempotencia por `updated_at` y un resync nocturno**; (c) el proceso diario que reescribe `bs_price` hará que lleguen unos 74 `products/update` diarios, una carga trivial. El guard del script bloquea la palabra `subscription`, por eso no se consultó `webhookSubscriptions`, que en todo caso solo mostraría las de la app del pipeline.

## 8. Recomendación de diseño

### 8.1 Espejo local, no consulta en vivo

**Espejo en Postgres (Supabase) del catálogo vendible**, actualizado por webhooks, con resync completo cada noche y otro resync de stock cada 15 minutos mientras no haya `inventory_levels/update`. Las razones:
- El catálogo es mínimo (74/459): el resync completo cuesta 5 consultas y menos de 10 s.
- La búsqueda nativa falla justo donde falla el cliente (tildes, colores en inglés, sinónimos como "reloj inteligente", "smartwatch", "audífonos" o "cornetas"). En local se puede usar `unaccent` + `pg_trgm` + un diccionario de colores ES↔EN y sinónimos, y opcionalmente embeddings (pgvector) sobre título, descripción, specs y key_benefits.
- Latencia: unos 10 ms en local frente a 0,3 s por llamada, con varias llamadas por turno.
- Se desacopla de los scopes y de la app del pipeline.

**Consulta en vivo solo como verificación previa a mandar la ficha:** `productVariant(id) { availableForSale inventoryQuantity price compareAtPrice }`, unos 0,3 s. Elimina el riesgo de stock desfasado en el momento crítico.

Tablas sugeridas: `shop_products` (handle, title, type, tags, status, published, url, description, specs normalizadas desde los metafields, related/complementary ids), `shop_variants` (sku, color_original, color_es, price_usd, compare_at_usd, available, qty, image_url), `shop_media` (product_id, position, url, alt), `shop_collections`, `fx_rates` (fecha, fuente, tasa) y `shop_sync_log`. Hay que excluir `PPLR_HIDDEN_PRODUCT`, los DRAFT/ARCHIVED y los productos sin `onlineStoreUrl`.

### 8.2 Ficha de venta que envía el agente

1. **Imagen:** la de la variante si existe; si no, `featuredMedia`. URL del CDN más `&width=1000&format=pjpg`, que siempre devuelve JPEG de 30 a 450 KB, muy por debajo de los 5 MB. **No mandar el link del CDN directamente a WhatsApp:** la URL termina en `.webp` y la negociación por `Accept` puede devolver WEBP. El backend descarga el JPEG, verifica los *magic bytes* (`FF D8 FF`) y lo sube a `/{phone_id}/media` o a un bucket propio (Supabase Storage/R2) con extensión `.jpg`, y envía por `media_id`. Se cachea por `image_url + v=`.
2. **Texto (caption):** nombre · variante en español ("Negro Obsidiana", sin dejar de reconocer "Obsidian Black") · **precio en USD** (y "antes $X" si hay compareAt) · **referencia en Bs a la tasa BCV del día, calculada por Kenex** · dos o tres specs (spec_1/2/3) · disponibilidad sin cantidades.
3. **Link:** `https://cubitt.com.ve/products/{handle}?variant={variant_legacy_id}&utm_source=whatsapp|instagram|webchat&utm_medium=agente_ia&utm_campaign=kenex_cs&utm_content={conversation_id}`. Responde 200. Falta confirmar que el checkout propio ("checkout-app") conserve los UTM; sin eso no hay atribución de ventas.
4. **Venta cruzada:** `complementary_products` (bandas compatibles, protector, cargador) y `related_products` ya vienen curados en los metafields.
5. Máximo 3 fichas por mensaje. Para más opciones, un mensaje interactivo de lista con los nombres y la ficha a demanda.
6. **Instagram:** la API de mensajería acepta imágenes por URL (jpeg/png; el límite de tamaño hay que **verificarlo** en la documentación de Meta vigente). Usar la misma URL JPEG del bucket propio.

### 8.3 Riesgos

| Riesgo | Mitigación |
|---|---|
| **USD frente a Bs:** la tienda vende en USD y el cliente paga en Bs a la tasa del día (los tags muestran entre 928,5 y 936,4 en una semana). `bs_price` es texto, por producto y a veces desfasado. | Precio en USD como dato duro; Bs como "referencia a tasa BCV de hoy", calculado por Kenex con la tasa de `fx_rates` y su fecha. Nunca prometer un monto en Bs para otro día. Hay que confirmar con el negocio cuál es la tasa oficial del checkout (¿BCV USD? ¿la de Cashea?). |
| Stock desfasado | Verificación en vivo antes de enviar, sin cantidades exactas, y webhook de inventario cuando haya scope. |
| La mitad del catálogo agotado (por ejemplo, el AURA completo) | Regla de alternativa: si la variante está agotada, ofrecer otro color; si todo el producto está agotado, el producto más parecido de la misma línea. Nunca ofrecer un producto agotado como si estuviera disponible. |
| Imágenes WEBP | `format=pjpg` + verificación de magic bytes + resubida. |
| Productos sin imagen | Hoy 0, pero 8 variantes no tienen imagen propia: usar la del producto. |
| Títulos repetidos ("Banda Clásica" ×5) | Desambiguar por tag de compatibilidad y preguntar "¿para qué reloj?". |
| Promos no visibles (sin `read_discounts`) | El agente solo cita `compareAtPrice`. |
| Credencial compartida con "Cubitt OS Data Pipeline" | App propia de Kenex. |
| Datos personales en `note` y en clientes | El agente de ventas no los lee. Si se usan para identificar al cliente, que sea con un minimizador del lado del servidor. |
| El checkout propio puede descartar los UTM | Validarlo con quien mantiene "checkout-app" antes de prometer atribución. |

## 9. Scopes recomendados para la app de Kenex (ventas)

`read_products`, `read_inventory`, `read_locations`, `read_discounts` y `read_publications` (para saber qué está publicado en la tienda online). `read_orders` solo si se quiere medir conversión por UTM; `read_customers` no hace falta. Todo de solo lectura. El token del *client credentials grant* dura 24 h, así que hay que renovarlo con un job.

## 10. Pendientes

1. Crear la app propia o pedir los scopes de la §9 (decisión del dueño o del equipo del pipeline).
2. Confirmar quién sincroniza el stock de Shopify, con qué frecuencia y qué son las 2 locations.
3. Confirmar la tasa oficial del checkout y quién escribe `bs_price`.
4. Confirmar que "checkout-app" conserva los UTM.
5. Repetir esta exploración en la tienda de **Casio VE** (las credenciales `SHOPIFY_CASIO_VE_*` ya están en `.env.local`).
