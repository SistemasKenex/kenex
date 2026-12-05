# Kenex · Exploración de la tienda Shopify de Casio Venezuela (vertical de ventas)

**Fecha de corte:** 5-dic-2026 · **Ventana "últimos 30 días":** 5-nov a 5-dic-2026 · **Método:** el mismo de `07-shopify-exploracion.md`: Admin GraphQL API **2026-10** con `scripts/shopify_ro.py` (`STORE=CASIO_VE`), que rechaza cualquier documento con `mutation`/`subscription` o con `first/last > 50`. No se escribió nada en Shopify ni en Odoo (el cruce con Odoo se hizo con `scripts/odoo_ro.py`, también de solo lectura). Fuera de la API solo se hicieron GET públicos: la ficha de un producto, el CDN de imágenes y el endpoint de tasa que usa el tema. Los datos personales y los códigos de descuento se reportan solo como forma (`9` = dígito, `a` = letra) o como tipo.

---

## 0. Hallazgos que cambian el diseño (leer primero)

1. **Tres de cada cuatro productos están agotados.** De 3.154 productos activos, solo **756 (24 %)** tienen stock en "Oficina Web". Además, 444 de esos 756 (59 %) tienen 1 o 2 unidades. La búsqueda nativa ordena por relevancia sin mirar el stock, así que los primeros resultados suelen estar agotados (marcados `[0]` en la §5). **El agente tiene que buscar siempre filtrando por disponibles**, y el espejo puede indexar los 3.154 pero recomendar solo de los 756.
2. **No hay variantes:** los 3.206 productos tienen exactamente 1 variante (opción `Title`). **Cada color es un producto distinto** con su propio handle, link y foto (GA-2100-1A1, GA-2100-4A…). "¿Lo tienes en otro color?" se resuelve buscando **productos hermanos de la misma familia de modelo**, no variantes. Hay 1.643 familias; 701 tienen más de un producto y 432 de los 756 disponibles tienen al menos un hermano disponible.
3. **El código de modelo es la llave de todo:** SKU = handle en mayúsculas = sufijo del título (3.204 de 3.206), único, más un EAN-13 en el código de barras. Los clientes lo escriben sin guion ("GA2100", "f91w", "fx991") y **la búsqueda de Admin devuelve 0** en esos casos. Hace falta un índice propio sobre el código normalizado.
4. **Un tercio de las fotos son PNG con transparencia y el truco de Cubitt no sirve para ellas.** Las imágenes principales son JPEG (2.069) o PNG RGBA (1.084), casi todas de **500×600**, y el 67 % de los productos disponibles tiene **una sola foto**. `&format=pjpg` convierte los JPEG, pero **el CDN ignora el parámetro en los PNG**: devuelve WEBP si el cliente acepta WEBP y PNG transparente si no. El backend tiene que **aplanar sobre fondo blanco y recodificar a JPEG**.
5. **No hay ofertas visibles:** `compareAtPrice` está vacío en los 3.206 productos y las colecciones "Ofertas" tienen 0 productos. Hay **3 códigos de descuento activos** (sección 7) que el agente no debe revelar. "Antes $X, ahora $Y" no aplica hoy.
6. **La tasa oficial del checkout es pública y legible:** el tema calcula el precio en Bs desde `checkout-casio-….herokuapp.com/payments/exchange_rate`, que responde `{"source":"BCV","currency":"USD","rate":936.3518,"published_at":"Lunes, 07 Diciembre 2026"}` en 0,3 s. **Es la misma tasa que se etiqueta en los pedidos de hoy** (`936.3518`). Así se cierra el pendiente de Cubitt sobre cuál es la tasa oficial (BCV USD), al menos para Casio. El metafield `custom.bs_price` está en 3.206/3.206 con 936,35, pero es texto y solo sirve como respaldo.
7. **El checkout propio rompe la atribución:** 371 de 387 pedidos (96 %) entran por la app "checkout-casio" (`sourceName 400741990401`), y **ninguno de esos 371 trae `customerJourneySummary.lastVisit`** (ni fuente ni UTM). Solo los 16 del Online Store la tienen. **Si el checkout no guarda `utm_content`, Kenex no podrá atribuir ventas desde Shopify.** Además, 0 de 387 pedidos tienen `discountCodes`, aunque hay códigos activos con usos registrados: hay que confirmar si checkout-casio aplica los descuentos de Shopify.
8. **Las guías MRW y Zoom de los tags son reales y nacen en el checkout:** `mrw_<15 dígitos>` aparece en 127/127 pedidos MRW y `zoom_<10 dígitos>` en 113/116 pedidos Zoom, incluso en pedidos de hoy y sin despachar. Contra `logistics.dispatch.tracking_code` de Odoo coinciden **38 de 39** en MRW y **38 de 39** en Zoom. Sirven como fuente secundaria de la guía, **pero no del estado**: Shopify marca UNFULFILLED a 352 de 387 pedidos y en Odoo esos mismos despachos dicen "Enviado".
9. **La credencial tiene 59 scopes, casi todos de escritura:** la app "Casio Store Venezuela" tiene `write_products`, `write_orders`, `write_customers`, `write_discounts`, `write_inventory`, `write_themes`, `write_theme_code`, `write_script_tags`, `write_pixels`, `write_gift_cards` y más. Si el token se filtra, permite reescribir la tienda y su tema. **No tiene `read_all_orders`**, así que solo se ven pedidos desde el 6-oct-2026 (539).

---

## 1. Tienda, scopes y datos protegidos

| Punto | Resultado |
|---|---|
| Tienda | "Casio Store by Rower", `casiolandia-v.myshopify.com` |
| Dominio público | `https://casiostore.rower.com.ve` |
| Plan | **Shopify (no Plus)**. Throttle observado: **2.000 puntos que se reponen a 100/s** (Cubitt: 20.000 y 1.000/s). Es 10 veces más estrecho y con 40 veces más catálogo. |
| Moneda / zona | USD (única) · formato `${{amount}}` · America/Caracas · facturación en Caracas · envía solo a VE |
| Impuestos | `shop.taxesIncluded = false`, pero los pedidos de checkout-casio vienen con `taxesIncluded = true` y en los 387 pedidos el impuesto es 0. **El precio publicado es el final**; el envío se cobra aparte ($5 o $4 en 250 pedidos). |
| App / credencial | "Casio Store Venezuela" (desarrollador "Casio Store by Rower"). 59 scopes: además de los de escritura del §0.9, `read_reports`, `read_shopify_payments_payouts/disputes`, `read_customer_events` y `unauthenticated_*`. Token por *client credentials*, `expires_in` = 86.399 s (24 h). |
| Locations | 3, ver la §3 |
| Clientes | `customersCount` = 39.706. Hay acceso (write_customers), pero no se consultaron datos de clientes: no hacen falta para la vertical de ventas. |
| Pedidos visibles | 539 (desde SCA8695, 6-oct-2026). Sin `read_all_orders` no se ve el histórico. |

## 2. Catálogo

### 2.1 Conteos

| Métrica | Valor |
|---|---|
| Productos | **3.206** · ACTIVE 3.154 · DRAFT 52 · ARCHIVED 0 · con `onlineStoreUrl` 3.151 |
| Variantes | **3.206** (1 por producto, opción `Title / Default Title`) |
| Disponibles online (Oficina Web > 0) | **756 activos** (24 %) |
| Colecciones | 121 |
| Product types | 6: Relojeria 2.839 · Calculadora 212 · Instrumentos musicales 86 · Etiquetadora 12 · Cronometro 4 · Tarjetas de regalo 1 (activos) |
| Disponibles por tipo | Relojería 579 · Calculadora 130 · Instrumentos 34 · Etiquetadora 9 · Cronómetro 4 |
| Creados | 2020: 1.530 · 2021: 365 · 2022: 286 · 2023: 186 · 2024: 207 · 2025: 193 · 2026: 439. Mucho catálogo histórico descontinuado. |

**Excluir del agente:** "Tarjeta de regalo" (vendor `casiolandia-v`, $10), los 52 DRAFT (2 de ellos con stock), y 3 activos sin `onlineStoreUrl` que tienen stock pero no link: un teclado CT-S200WE y dos G-Shock GWR-B3000.

### 2.2 Vendor = línea o subcategoría (no la marca)

A diferencia de Cubitt, el `vendor` sí sirve: codifica la línea del reloj o el tipo de calculadora o instrumento. Hay 29 valores (activos / disponibles):

| Relojes | Calculadoras y otros | Instrumentos |
|---|---|---|
| CASUAL 1.019 / 166 · GSHOCK 663 / 143 · BABYG 306 / 32 · EDIFICE 231 / 25 · NIÑOS 186 / 83 · DEPORTIVO 176 / 49 · VINTAGE 134 / 44 · DESPERTADOR 75 / 26 · PARED 28 / 10 · PROTREK 19 / **1** · SHEEN 1 · "GSHOCK,BABYG" 1 | ESCRITORIO 97 / 68 · PORTATIL 58 / 27 · CIENTIFICA 42 / 25 · ESTUDIANTE 20 / 12 · CON IMPRESORA 6 / 6 · FINANCIERA 3 · GRAFICADORA 1 / 1 · CRONOMETRO 4 / 4 · ETIQUETADORA 1 · ACCESORIOS 34 / 17 (cintas, tinta, adaptadores, bancos y pedales) | PIANOS PORTATILES 17 / 8 · PIANOS CON MUEBLE 8 · TECLADOS MINI 9 / 3 · PRINCIPIANTE 7 / 4 · SEMI-PRO 5 / 1 · STAGE 2 |

Hay rarezas: el F-91W y el LRW-200H están en "NIÑOS", y hay un producto con vendor `GSHOCK,BABYG`. Las sublíneas de G-Shock (Héroes, G-Squad, Master of G, Mudmaster, Gravitymaster, Rangeman, G-Steel, MTG, Origen, S-serie para mujer) viven en **tags** y en **colecciones**, no en el vendor. Pro Trek solo tiene 1 disponible.

### 2.3 Nomenclatura

- **Título:** plantilla casi fija, "Reloj {Línea} {estilo} correa de {material} {MODELO}". Por ejemplo, "Reloj casual correa de {MAT} {MODELO}" (1.144), "Reloj G-shock correa de…" (508), "Reloj Edifice casual…" (231), "Reloj Baby-G deportivo…" (226), "Calculadora de escritorio {MODELO}" (97), "Reloj despertador {MODELO}" (75) y "Teclado para estudiante {MODELO}" (20). Las mayúsculas y tildes son inconsistentes: "Resina"/"resina", "cientifica"/"científica", "portatil"/"portátil".
- **SKU = código de modelo de Casio** (`GA-2100-1A1`, `MTP-1303D-7BV`, `FX-991LACW`, `CT-S200WE`): coincide con el handle en mayúsculas en 3.204 de 3.206, sin duplicados (1 vacío). **El código de barras es EAN-13** (2 vacíos).
- **Familia de modelo** = SKU sin el último segmento (`GA-2100-1A1` → `GA-2100`). El último segmento es el código de color o versión de Casio. Las familias más grandes: LRW-200H (19 productos, 14 disponibles), MS-20UC (13/10), GA-2100 (12/3), MRW-200H (12/2), LTP-1094Q (12/1), SL-310UC (10/7), MQ-24 (10/9), MS-20YC (10/10). La colección smart "GA-2100" junta 59 productos por título (GA-2100, GAE-2100, GA-B2100).
- **Tags (101):** colores en español (Negro, Plateado, Dorado, Oro rosa…), materiales (Resina, Acero inoxidable, Cuero, Tela, Titanio), público (Para ellos, Para ellas, Para pareja, Unisex, Niños), tipo de pantalla (Digital, Analogo digital), líneas y sublíneas, Tough Solar, Nuevo y Edicion especial. **Hay errores de tipeo y duplicados:** Neuvo/Nuevo, Trnasparente/Transparente, Tronasol/Tornasol, Piano portatil/portátil, Piano con mueble/muebles, niño/Niños, Naranja/Anaranjado y G-lide/G-Lider. El tag "Hidden recommendation." está en 3.050 productos y es de una app del tema.

### 2.4 Metafields

| Metafield | Cobertura | Contenido |
|---|---|---|
| `custom.bs_price` (texto) | 3.206/3.206 | "Bs. 204,124.69" (separadores en formato de EE. UU.), todos con la tasa 936,35. Lo reescribe un proceso nocturno (§4). |
| `custom.genero` | 2.770 (relojes: 2.736/2.839) | Caballero 1.610 · Dama 794 · Niños 186 · Unisex 121 · Pareja 25. **El catálogo nunca dice "hombre" ni "mujer"** (ver §5). |
| `custom.material_correa` | 2.869 (relojes 2.835/2.839) | Resina 1.538 · Acero inoxidable 916 · Cuero 348 · Tela 33 |
| `custom.color_reloj` (lista) | 2.852 (relojes 2.818/2.839) | **En español**: Negro 978 · Plateado 711 · Blanco 196 · Azul 179 · Marrón 141 · Dorado 125 · Rosado 108 · Verde 96 · Gris 92 · Rojo 47… (21 con varios colores). Coincide con el tag de color en 2.801 de 2.817. |
| `custom.tipo_pantalla` | 681 | Solo "Analógico-digital" (391) y "Digital" (272). **No existe el valor "Analógico"**: el 76 % de los relojes queda en null, y entre ellos están casi todos los analógicos. |
| `reviews.rating` / `rating_count` (Judge.me) | 209 | Casi todos con 1 reseña: no sirven como prueba social. |
| `custom.icon_with_text`, `image_with_text`, `mosaic_images` | 263–338 | Bloques del tema (metaobjetos), no especificaciones. |
| `shopify--discovery--product_recommendation.related/complementary_products` | **0** | Definidas pero vacías. En Cubitt venían curadas. **No hay venta cruzada curada.** |
| Taxonomía de Shopify (`shopify.watch-features`, `watch-display`) | 0 | `category` = "Uncategorized" |

**No hay metafields de resistencia al agua, tamaño, batería ni funciones.** Esos datos salen de la descripción.

### 2.5 Descripciones

- Texto plano: mediana de **292 caracteres** (p90 889, máximo 7.533). 1 vacía y 31 con menos de 80 caracteres. Algunos lanzamientos traen un párrafo de marketing largo (la colaboración con Coca-Cola, por ejemplo) y luego la ficha.
- **La ficha viene como lista `<ul><li>`** en los 200 relojes disponibles de la muestra (mediana de 7 viñetas), con rótulos bastante estables: "Material de la carcasa y el marco" (190/200), "Dimensión de la caja" (170 + 28 variantes), "Cristal mineral/de resina" (165), "Resistencia al agua (de N metros)" (164), "Cronómetro de 1/100 s", "Calendario automático", "Luz LED", "Hora mundial/horario mundial/hora dual/hora doble" (sinónimos sin normalizar), "Alarma diaria" y "Temporizador".
- **Resistencia al agua (relojes activos, 2.839):** 200 m 742 · 100 m 750 · 50 m 369 · **"Resistencia al agua" sin número 866** · sin mención 112. Entre los 579 disponibles: 200 m 150 · 100 m 111 · 50 m 81 · sin número 198 · sin mención 39. El texto sin número corresponde al nivel básico de Casio ("Water Resistant"), que no es para nadar. **Un regex simple saca el valor en el 59 % de los disponibles y el resto hay que tratarlo como "no apto para nadar"** (regla de la KB, a confirmar con la tabla oficial de Casio).
- **Tamaño de caja** (`48,5 x 45,4 x 11,8 mm`): se puede extraer en 560 de 579 relojes disponibles. Solar: 27 disponibles. Bluetooth: 36. **Garantía: 0 menciones** (va en la KB).

### 2.6 Imágenes

| | Activos (3.154) | Disponibles (756) |
|---|---|---|
| Sin imagen | 0 | 0 |
| Solo 1 imagen | 1.871 (59 %) | 507 (67 %) |
| Formato de la principal | JPEG 2.069 · **PNG 1.084** · WEBP 1 | JPEG 473 · **PNG 283** |
| Medidas de la principal | 500×600: 2.874 · 720×600: 192 · 1200×600: 68 | 500×600: 601 · 720×600: 114 |
| `alt` | vacío en el producto que se revisó a fondo (no se midió en todo el catálogo) | — |

Los lanzamientos recientes tienen galerías de 2000×2000 en JPEG (originales de hasta ~3 MB), pero la imagen principal sigue siendo el render de 500×600.

**Prueba del CDN** (GET públicos):

| Original | `Accept: image/webp` | `&format=pjpg` + `Accept: image/webp` | `&format=pjpg` sin WEBP en `Accept` |
|---|---|---|---|
| JPEG (A-159W-1) | WEBP 27 KB | **JPEG 33 KB** ✔ | JPEG |
| PNG (HR-150RC, EF-539D) | WEBP 55–60 KB | **WEBP** ✘ (se ignora `format`) | **PNG RGBA 315–355 KB** (transparente) |

`format=jpg`, `jpeg`, `png` y `webp` se comportan igual con los PNG. **Conclusión:** para los PNG, el backend descarga el original, lo aplana sobre blanco, lo recodifica a JPEG (Pillow o sharp), verifica los *magic bytes* y lo sube a WhatsApp o al bucket. **Hay que verificar en un teléfono** cómo muestra WhatsApp un PNG transparente enviado como imagen: en varios clientes el fondo se ve negro. Por eso no conviene mandarlos tal cual.

## 3. Locations e inventario

| Location | Activa | Despacha online | Uso real en Shopify |
|---|---|---|---|
| **Oficina Web** (Caracas) | sí | sí (`fulfillsOnlineOrders`, `shipsInventory`) | **Todo el stock**: nivel de inventario en los 3.154 activos |
| **Sambil Acuario** (Caracas) | sí | **no** | Nivel de inventario en solo **3 productos** (DWN-5600-1/-4/-9), los tres en 0 |
| "Calle 59 con Av Samuel Lewis Piso 10" (Panamá) | **no** | — | Heredada, inactiva |

- **Hoy el stock de la tienda física no está en Shopify** (vive en Odoo, almacén "CASIO SAMBIL ACUARIO"). No hay mezcla: `totalInventory` = disponible en Oficina Web en el 100 % de los activos. `availableForSale` es verdadero exactamente cuando Oficina Web tiene más de 0 (0 discrepancias en ambos sentidos), `inventoryQuantity` = `sellableOnlineQuantity` en todas las variantes, `tracked = true` y la política es `DENY` en las 3.154. Hay 37 niveles con unidades `committed` (comprometidas por pedidos), y "available" ya las descuenta.
- **Cómo decir "disponible online" correctamente:** usar `availableForSale` o la cantidad `available` del nivel de **Oficina Web** (`gid://shopify/Location/36879728725`). **No usar `totalInventory` ni el filtro de búsqueda `inventory_total:>0`**, que suman todas las locations. Hoy dan lo mismo, pero el día que Sambil Acuario cargue stock en Shopify ofrecerían online lo que solo está en la tienda.
- Distribución de "available" en Oficina Web (activos): 0 → 2.398 · 1 → 280 · 2 → 164 · 3 → 89 · 4–5 → 110 · 6–10 → 75 · más de 10 → 38. Con la regla de Cubitt ("quedan pocas unidades" con 1–2), **el 59 % de las fichas diría "pocas unidades"** y el mensaje perdería fuerza. Propuesta: decirlo solo con 1 unidad, o no decirlo nunca. Lo decide Kenex.
- "Disponible en Sambil" no se puede responder desde Shopify. Si se quiere, sale de Odoo por almacén (fuera de alcance en la v1) o se traspasa a una persona.

## 4. Precio

- **USD, 1 precio por producto.** Activos: mínimo $6, mediana $124, máximo $5.562. Disponibles: mediana $86,50, máximo $3.625. Por tramos (disponibles): menos de $50: 196 · $50–100: 222 · $100–200: 122 · $200–500: 185 · $500 o más: 31 (pianos y G-Shock de gama alta). Medianas disponibles por línea: G-Shock $278 · Edifice $361 · Baby-G $178 · Vintage $147,50 · Casual $85,50 · Niños $57 · Científica $35.
- **`compareAtPrice`: 0 productos.** Las colecciones "Ofertas", "Oferta teclado" y "Ofertas Calculadora" (regla `IS_PRICE_REDUCED`) están vacías. La colección **"S/O"** (sin oferta y con stock, 758 productos) es la base de los códigos activos (§7).
- **Precio en Bs:**
  - `custom.bs_price` = precio × 936,35, coherente en los 3.206 productos (a diferencia de Cubitt, sin desfases). Lo reescribe cada noche un proceso externo: **3.114 productos tienen `updatedAt` entre las 00:00 y las 00:59 UTC** (≈ 20:00 hora de Caracas).
  - En la ficha pública, el tema pinta `bs_price` como respaldo y lo **recalcula en el navegador** con `data-rate-url = …herokuapp.com/payments/exchange_rate` y `data-cents` (p. ej. GA-2100-1A1: 21800 → "Bs. 204,124.69").
  - Endpoint (GET público, 0,32 s): `{"success":true,"source":"BCV","currency":"USD","rate":936.3518,"published_at":"Lunes, 07 Diciembre 2026"}`. La tasa del BCV publicada el viernes para el lunes **ya es la que usa el checkout este sábado**: los pedidos del 4 y 5 de diciembre llevan el tag `936.3518`.
  - Tasas en tags de pedidos en 30 días: entre 894,89 y 936,35. El tag de monto en Bs ≈ total × tasa en 339 de 346 pedidos.
  - **Recomendación:** Kenex toma la tasa de ese endpoint, que es la misma fuente que el checkout, la guarda en `fx_rates` con `published_at` y, como respaldo, usa la del BCV. Nunca usa el texto `bs_price`. Hay que pedirle a Rower permiso o un acuerdo para consumir el endpoint: es de su app y puede cambiar sin aviso.

## 5. Búsqueda de Admin y latencia

Todas las consultas con `status:active`. "Total" = `productsCount` y "stock" = con `inventory_total:>0`. Latencia (Caracas → Shopify): **mediana ≈ 0,33 s y máximo 1,01 s** (primera consulta, en frío), en 68 consultas.

| Consulta del cliente | Total / stock | Resultado |
|---|---|---|
| `g shock negro` | 348 / 79 | ✔ amplio, pero **los primeros resultados están agotados** |
| `g shock negra` | 12 / 1 | ✘ **el género gramatical del color rompe la búsqueda** |
| `reloj de mujer dorado` | 6 / 2 | ✘ el catálogo dice "Dama" o "Para ellas"; casan solo 6 descripciones que mencionan "mujer" |
| `reloj dama dorado` | 3 / 1 | ✘ "dama" casi no está en el texto: vive en el metafield `genero` y el tag es "Para ellas" |
| `tag:Dorado tag:'Para ellas'` | 47 / 27 | ✔ con filtros estructurados sí funciona |
| `reloj hombre` | **0** | ✘ se dice "Caballero" o "Para ellos" |
| `casio vintage plateado` | 62 / 18 | ✔ (cruza el tag Vintage con el tag Plateado) |
| `reloj para natación` / `natacion` / `buceo` / `reloj de buceo` | **0** | ✘ no hay sinónimos hacia "resistencia al agua N metros" |
| `resistente al agua` / `200 metros` | 1.107 / 208 · 821 / 174 | ✔ pero sin distinguir 50/100/200 m de la resistencia básica |
| `GA2100` · `title:*GA2100*` · `sku:GA2100*` | **0** | ✘ **sin guion no encuentra nada** |
| `GA-2100` · `ga 2100` · `sku:GA-2100*` | 66 · 69 · 42 | ✔ (el comodín de SKU es el más preciso) |
| `f91w` / `F-91W` | 0 / 21 | ✘ / ✔ |
| `fx991` / `fx-991` | 0 / 8 | ✘ / ✔ |
| `calculadora científica` / `calculadora cientifica` | **3 / 42** | ✘ **distingue tildes** y los títulos mezclan las dos grafías |
| `cronógrafo` | 42 / 5 | ✔ por la descripción |
| `reloj niño` / `niños` | 189 / 85 | ✔ |
| `smartwatch` / `reloj inteligente` / `bluetooth` | 4/0 · 28/11 · 91/37 | parcial: hay que mapear "smartwatch" a Bluetooth |
| `baby g` / `babyg` · `gshock` / `g-shock` | 307 · 664–669 | ✔ |
| `pro trek` / `protrek` | 3 / 19 | ✘/✔ el tag es "Protrek" |
| `reloj barato` | 0 | ✘ esperado: se resuelve con un filtro de precio |
| `barcode:4549526272851` | 1 | ✔ |

**Conclusión:** igual que en Cubitt, la búsqueda nativa es rápida y buena para filtros exactos (SKU con guion, tag, tipo, vendor, stock), pero falla justo en el lenguaje del cliente: códigos sin guion, tildes, hombre/mujer frente a caballero/dama, género gramatical de los colores, usos ("natación") y orden sin stock. Con 3.200 productos, **la capa de búsqueda propia es obligatoria**, no opcional.

## 6. Pedidos

| Métrica | Valor |
|---|---|
| Últimos 30 días | **387** · PAID 368 · VOIDED 11 · PENDING 7 · AUTHORIZED 1 · cancelados 11 · UNFULFILLED 352 · FULFILLED 24 · FULFILLMENT_NOT_REQUIRED 11 |
| `name` | `SCA####`, rango **SCA8848–SCA9235**, con 1 hueco en la secuencia |
| **Cruce con Odoo** | **386 de 387** se encuentran por `sale.order.client_order_ref` (falta 1, PAID, de checkout-casio). Odoo cuenta 396 `SCA%` con `date_order` desde el 5-nov (frente a 395 en la exploración del 06): cuadra, con la diferencia propia de las ventanas. **El número SCA es la llave entre los dos sistemas.** |
| Canal | `400741990401` = app **"checkout-casio"** 371 · `web` (Online Store) 16 |
| Pasarela | 371 vacías (checkout-casio). Las del Online Store: Cash on Delivery 5 · paypal 5 · Pago con divisas efectivo 2 · Bank Deposit 2 · Sigma Pay (tarjeta) 1 · divisas electrónicas 1 |
| Método de pago (tags) | `pago_movil` 313 · `cashea` 268 · `debito_inmediato` 53 · `tarjeta` + `access_commerce` 5. Combinaciones: cashea + pago_movil 232 (la inicial de Cashea se paga por Pago Móvil) · solo pago_movil 81 · cashea + debito_inmediato 36 · solo debito_inmediato 17 · sin tag 16 (los del Online Store). Zelle y Binance: 0. |
| Otros tags (forma) | `reference:999999` (366, únicos) · `cashea_order_999999999` y `cashea_store_order_999999999` (268) · tasa `999.9999` (346) · monto en Bs `99999.99` · `payment_attempt:9` · envío (`mrw`, `mrw_agencia`, `zoom`, `zoom_nacional`, `delivery_caracas`, `standard_venezuela`) · **nombre de la agencia de retiro** como tag en mayúsculas · **guía `mrw_999999999999999` / `zoom_9999999999`** |
| Envío (`shippingLine`) | MRW retiro en agencia 127 · Delivery en Caracas 119 · ZOOM retiro en agencia 116 · Envío local en Caracas 9 · TEALCA/DOMESA 15 (el título incluye un número de WhatsApp de la tienda) |
| Ticket | Mediana $78,95 · máximo $537. 333 de 387 pedidos con una sola línea. |
| Descuentos en pedidos | **0 de 387** con `discountCodes` o con monto de descuento |
| `trackingInfo` | **0** en los 24 fulfillments |
| `note` | 371 con el rótulo "Nota del cliente" (texto libre). En los 5 pagos con tarjeta: payment id, referencia, código de aprobación, trace, terminal, monto aprobado en Bs, banco emisor y tarjeta. **Es dato financiero y personal: el agente no lo lee.** |
| Atribución | 0 de 371 pedidos de checkout-casio con `lastVisit`. Online Store: direct 6 · Google 6 · Instagram 3 (`utm_source=ig`) · ChatGPT 1 |

**Guías en tags como fuente secundaria de rastreo:** de los 50 pedidos MRW más antiguos del período, 45 tienen despacho en Odoo (`logistics.dispatch`, agencia MRW). De esos, 39 tienen `tracking_code` y **38 coinciden exactamente con el tag `mrw_…`**. En Zoom, 42 despachos, 39 con código y **38 iguales al tag `zoom_…`**. En Odoo, 44 de 45 están "Enviado". El tag aparece al crear el pedido, así que es la guía que genera el checkout, no la confirmación de envío. **Uso recomendado:** que la postventa responda la guía desde Odoo (fuente principal) y, si el despacho aún no existe en Odoo, desde el tag. **Nunca se deduce el estado del tag ni del `displayFulfillmentStatus` de Shopify**: la guía existe desde el minuto cero aunque el paquete no haya salido.

## 7. Descuentos (solo tipo; los códigos no se reproducen)

30 descuentos: 18 de código básico, 1 de código BXGY, 1 de código de envío gratis, 5 automáticos básicos y 5 automáticos BXGY. **Activos: 3, todos de código y todos sobre la colección "S/O"** (productos sin oferta y con stock):

| # | Tipo | Valor | Condiciones | Usos | ¿Personal? |
|---|---|---|---|---|---|
| 1 | Código de **cumpleaños** | 10 % | Compra mínima de $50, uno por cliente, desde sep-2024 | 5 | No es nominal, pero **no se revela** (el beneficio se gestiona fuera del chat) |
| 2 | Código de **campaña de marca** (forma `AAAA-AAAAAA99`) | 15 % | Sin límite por cliente, desde jul-2025 | 15 | No es nominal, pero **no se revela** |
| 3 | Código de **campaña de línea** (forma `AAAA-AaaaaaAaa`) | 10 % | Uno por cliente, desde jun-2026 | 0 | No es nominal, pero **no se revela** |

No hay **descuentos automáticos activos**. Los vencidos incluyen códigos con forma de **nombre de persona + dígitos** (`Aaaa99`, `Aaaaaaaaaa99`, `AAAA99`), que parecen de influencers o clientes; tres códigos de **fidelización por segmento de gasto** (15/20/25 % sobre "TODOS SH", dic-2025 a ene-2026); promos por porcentaje sobre "Ofertas" (feb y ago-2026) y BXGY de temporada (Madres, 2x1, Teclado + accesorios, oct-2026). **Regla del agente:** no menciona ni confirma ningún código, ni activo ni vencido. Si el cliente trae uno, la validez la confirma el checkout o una persona. Ofertas solo con precio tachado visible, y hoy no hay ninguna.

## 8. Espejo local: tiempo de carga y diseño de búsqueda

### 8.1 Carga medida

| Consulta | Páginas | Costo real/página | HTTP/página | Total |
|---|---|---|---|---|
| Ligera (campos base, 6 metafields, imagen principal, nivel por location), 50/página | **65 (completa)** | 135 puntos | mediana 0,73 s | **70 s** reales para 3.206 productos. Al final el bucket bajó de 2.000 a 134: **el throttle es el límite.** |
| Completa para el espejo (+ `descriptionHtml`, 10 medias, colecciones), 50/página | 3 medidas | 142–156 puntos | 0,78–0,86 s, ~110 KB | **Estimado ≈ 9.750 puntos → 1,5–2 min** (13 páginas con el bucket lleno y el resto a ~1,5 s/página por la reposición de 100/s), ~7 MB |

Paralelizar no acelera: el cuello es el *leaky bucket* de 100 puntos/s. Las *bulk operations* esquivarían el throttle, pero se inician con `bulkOperationRunQuery`, que es una mutación. El guard del script la bloquea y habría que decidirlo aparte; para 2 minutos no hace falta.

**El proceso nocturno toca todo el catálogo:** los 3.206 productos tienen `updatedAt` de hoy, casi todos a las 00 UTC. Consecuencias: (a) unos **3.200 `products/update` cada noche** (en Cubitt eran 74), así que el consumidor de webhooks debe comparar un hash de los campos relevantes y descartar los cambios que solo tocan `bs_price`; (b) el resync incremental por `updated_at:>X` no sirve después de las 20:00, y el resync nocturno tiene que ser completo (2 minutos, aceptable) y correr **después** de ese proceso. **Pregunta para Rower:** ¿hace falta seguir reescribiendo `bs_price` si el tema ya recalcula con el endpoint?

Stock: webhook `inventory_levels/update` (hay scope de inventario) filtrado por la location Oficina Web, más una verificación en vivo antes de enviar la ficha: `productVariant(id){ availableForSale inventoryItem{ inventoryLevel(locationId: OficinaWeb){ quantities(names:["available"]) } } price }`, que tarda unos 0,3 s.

### 8.2 Búsqueda recomendada (Postgres/Supabase)

1. **Normalización al ingestar** (una fila por producto, porque no hay variantes):
   - `model_code` = SKU; `model_norm` = mayúsculas sin guiones ni espacios (`GA21001A1`); `family_norm` (`GA2100`); `ean`.
   - `line` a partir de vendor y tags: G-Shock (+ sublínea: Héroes, G-Squad, Master of G…), Baby-G, Edifice, Pro Trek, Vintage, Casual, Deportivo, Niños, Sheen, Despertador, Pared; calculadoras (científica, escritorio, portátil, financiera, graficadora, con impresora); instrumentos (piano portátil, piano con mueble, teclado estudiante/mini/principiante/semi-pro/stage); etiquetadora; accesorio.
   - `gender` (de `custom.genero`, con respaldo en los tags Para ellos/ellas): caballero, dama, niños, unisex, pareja.
   - `colors[]` (de `custom.color_reloj`, en minúscula y sin tilde), `material`, `display` (digital/analógico-digital y, si no hay dato, "analógico" solo si el título y la descripción no dicen digital; marcarlo como inferido).
   - `wr_m` (50/100/200, o `basic` si dice "Resistencia al agua" sin número), `solar`, `bluetooth`, `case_mm`.
   - `price_usd`, `available_online`, `qty_bucket`, `image_jpg_url`, `url`, `collections[]` y `is_new` (tag Nuevo).
2. **Índices:** `pg_trgm` + B-tree `text_pattern_ops` sobre `model_norm` y `family_norm`. Cualquier token de la consulta que parezca un código (`^[a-z]{1,5}-?\s?\d{1,4}`) se normaliza y se busca por prefijo; resuelve "GA2100", "f91w", "fx991" y "ga 2100". GIN sobre `tsvector` con la configuración `spanish` + `unaccent` para título, línea, tags y viñetas de la descripción.
3. **Diccionario de sinónimos ES (no hace falta ES↔EN):** hombre ↔ caballero ↔ para ellos · mujer ↔ dama ↔ para ellas · niño/niña ↔ niños · negra → negro, dorada → dorado, plateada → plateado, blanca → blanco, rosada → rosado (lematizar el género del color) · "oro rosa" · smartwatch/inteligente → bluetooth · natación/nadar/piscina/playa → `wr_m >= 100` (o ≥ 50 según la regla que fije la KB, nunca `basic`) · buceo/snorkel → `wr_m >= 200` · "para correr" → deportivo/cronómetro · pila/batería/solar → `solar` · teclado ↔ piano ↔ órgano · "barato"/"económico" → orden por precio.
4. **Filtros que la tool expone a Haiku:** `q`, `line`, `subline`, `gender`, `color`, `material`, `display`, `wr_min`, `solar`, `bluetooth`, `price_min/max`, `category` y `only_available` (verdadero por defecto). El agente convierte "reloj de mujer dorado de menos de $100" en filtros, y la base solo ejecuta.
5. **Orden:** disponible → coincidencia exacta de modelo → rango de texto → popularidad. La popularidad sale de las ventas de 60 días por SKU, que se pueden leer con `read_orders`; es mejor señal que la colección manual "Mejor Vendido".
6. **¿Embeddings?** **No para la v1.** El catálogo es muy estructurado (línea, género, color, material y precio en datos, y la ficha en viñetas), solo 756 productos son vendibles y el modelo ya actúa como parser. Los embeddings ayudarían con consultas de estilo ("algo elegante para una boda", "un regalo para mi papá que es ingeniero"). Conviene medirlo en el eval de §5.3 del PLAN y agregarlos (pgvector sobre título + viñetas) solo si ahí aparecen fallos. Generarlos para 3.200 productos es barato, pero hace falta elegir proveedor, porque Anthropic no ofrece embeddings.

## 9. Diferencias con Cubitt que afectan al agente y a la ficha

| Tema | Cubitt VE | Casio VE | Impacto |
|---|---|---|---|
| Tamaño | 74 productos / 459 variantes | **3.206 / 3.206**, de los cuales 756 son vendibles | Búsqueda propia obligatoria; ofrecer solo disponibles |
| Variantes | Color como variante (hasta 28) | **1 variante; cada color es otro producto** | "Otros colores" = hermanos por `family_norm`, cada uno con su link y su foto |
| Identificador | Nombre comercial (AURA, VIVA Pro 2) | **Código de modelo** (GA-2100-1A1) | Normalizar sin guiones; el cliente cita códigos |
| Colores | En inglés en las variantes | **En español** (metafield y tags) | No hace falta traducir, pero sí lematizar el género (negra/negro) |
| Género | No aplica | Caballero / Dama / Niños / Unisex / Pareja | Sinónimos hombre/mujer y filtro de género |
| Specs | Metafields `spec_1/2/3` y `specifications` | **Viñetas en la descripción** | Parser de viñetas al ingestar (WR, caja, cristal, funciones) |
| Venta cruzada | `related/complementary_products` curados | **Vacíos** | Usar la familia (otros colores), la misma línea y rango de precio y accesorios por compatibilidad (cintas ↔ etiquetadora) |
| Imágenes | 99 % WEBP, muchas por variante | **JPEG/PNG transparente**, casi siempre 1 foto de 500×600 | `pjpg` no sirve con PNG: aplanar en el backend. Una sola foto por ficha; sin galería |
| Ofertas | 25 variantes con `compareAtPrice` | **Ninguna** | El agente no habla de ofertas; 3 códigos activos que nunca revela |
| Bs | `bs_price` con desfases | `bs_price` coherente + **endpoint BCV del checkout** | Tomar la tasa del endpoint, con fecha |
| Stock | 52 % de variantes en 0 | **76 % de productos en 0** y 59 % de los disponibles con 1–2 unidades | Verificación en vivo obligatoria; replantear "pocas unidades" |
| Locations | 2 sin leer | Oficina Web (todo) · Sambil (sin stock en Shopify) | `available` en Oficina Web, nunca `totalInventory` |
| Checkout | "checkout-app" | **"checkout-casio"** (Heroku), 96 % de los pedidos | Validar `/cart/{variant}:1` y la conservación del UTM; hoy 0 pedidos con origen |
| Guías | Solo en `note` | **Tags `mrw_` / `zoom_`**, iguales a Odoo | Fuente secundaria de la guía en postventa |
| Throttle | 20.000 / 1.000 por segundo (Plus) | **2.000 / 100 por segundo** | Espejo obligatorio; nada de búsquedas en vivo por cada turno |
| Rango de precio | $5–207 | **$6–3.625** (disponibles) | Preguntar presupuesto; pianos y gama alta ($500 o más): considerar traspaso o asesoría humana |
| Catálogo mixto | Relojes, audio, termos | Relojes 75 %, calculadoras, pianos y teclados, etiquetadoras | Vocabulario por categoría; las calculadoras se buscan por modelo (FX-991, MS-20UC) |

### 9.1 Ficha de venta para Casio

1. **Imagen:** la `featuredMedia`. Si es JPEG: `&format=pjpg` y validar `FF D8 FF`. Si es PNG: descargarla con `Accept: image/png` (sin WEBP), aplanarla sobre blanco, recodificarla a JPEG con calidad ~85 y cachearla por `url + v=`. Se puede ampliar a 1000×1200 con fondo blanco para que no se vea diminuta, pero sin interpolar agresivamente.
2. **Texto:** nombre comercial corto, construido desde los datos y no desde el título crudo ("G-SHOCK GA-2100-1A1 · negro · resina") · **precio en USD** · **referencia en Bs a la tasa BCV de hoy** (endpoint del checkout, con fecha) · dos o tres specs del parser (resistencia al agua en metros o "uso diario, no apto para nadar", tamaño de caja, solar/Bluetooth/cronómetro) · "disponible para envío" sin cantidades.
3. **Link:** `https://casiostore.rower.com.ve/products/{handle}?utm_source=whatsapp&utm_medium=agente_ia&utm_campaign=kenex_cs&utm_content={conversation_id}` (200 OK en 0,65 s; `?variant=` es opcional porque hay una sola variante). **El carrito prellenado se usa solo después de validar con Rower** que `/cart/{variant_id}:1` termina en checkout-casio y que conserva el `utm_content`. Hoy ningún pedido de checkout-casio muestra el origen.
4. **Alternativas:** si el producto pedido está agotado, (a) hermanos disponibles de la misma familia (otro color), (b) misma línea, género y rango de precio ±20 %. Nunca se ofrece uno agotado.
5. Máximo 3 fichas por mensaje. Más opciones, por lista interactiva.

## 10. Riesgos

| Riesgo | Mitigación |
|---|---|
| Credencial con 59 scopes de escritura (tema, código del tema, pedidos, clientes, descuentos) | App propia de Kenex en solo lectura (§11). Mientras tanto, usar la lista blanca de queries y el token solo del lado del servidor. |
| Recomendar un agotado (76 % del catálogo) | `only_available` por defecto + verificación en vivo antes de enviar |
| PNG transparente con fondo negro en WhatsApp | Aplanado en el backend + prueba en Android e iOS |
| "Reloj para nadar" respondido con un WR básico | Regla de la KB por nivel de resistencia al agua (tabla oficial de Casio) + `wr_m` parseado. Si no hay dato, no se afirma. |
| Atribución imposible (checkout-casio sin journey) | Pedir a Rower que checkout-casio guarde `utm_*` en tags o `customAttributes` del pedido |
| Códigos de descuento filtrados por el agente | El agente no tiene una tool que los lea; si el cliente pregunta por descuentos, KB genérica o traspaso |
| Webhooks: 3.200 actualizaciones cada noche | Hash de campos + cola; descartar los cambios que solo tocan `bs_price` |
| Endpoint de tasa de un tercero (Heroku) | Acuerdo con Rower; respaldo en BCV; guardar `published_at`; si falla, mostrar solo USD |
| Productos activos sin link (3) y DRAFT con stock (2) | Excluir del espejo los que no tengan `onlineStoreUrl` |
| Tags con errores (Neuvo, Trnasparente, Tronasol) | Mapa de corrección al ingestar; no depender de un tag exacto |

## 11. Scopes recomendados para la app de Kenex (Casio)

Los mismos de Cubitt: `read_products`, `read_inventory`, `read_locations`, `read_discounts` (solo para saber que existen promos y no anunciarlas mal), `read_publications`, y `read_orders` (atribución y ventas por SKU para el ranking). Sin `read_customers`. Token de 24 h con renovación automática.

## 12. Pendientes

1. App propia de solo lectura para Kenex o reducción de scopes de "Casio Store Venezuela" (decisión de Rower).
2. Validar con quien mantiene **checkout-casio**: (a) si el carrito prellenado llega a su checkout; (b) si conserva `utm_*`; (c) si aplica los códigos de descuento de Shopify (0 de 387 pedidos los traen); (d) si Kenex puede consumir `/payments/exchange_rate`.
3. Preguntar a Rower si el proceso nocturno de `bs_price` sigue siendo necesario y a qué hora corre exactamente (se observa 00 UTC).
4. Confirmar la regla de resistencia al agua para nadar y bucear (tabla oficial de Casio) y la política de garantía de Casio para la KB.
5. Decidir el umbral de "quedan pocas unidades" (con 1–2 aplicaría al 59 % de los disponibles).
6. Definir si "disponible en Sambil Acuario" entra en la v1 (requiere stock por almacén de Odoo).
7. Probar en un teléfono el envío de un PNG transparente aplanado y sin aplanar.
8. Actualizar `PLAN.md` §6.1: Casio VE ya tiene credenciales y está explorada (este documento).
