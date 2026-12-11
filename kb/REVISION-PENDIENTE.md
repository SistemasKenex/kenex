# KB · Revisión pendiente para Gabriel (actualizado 5-dic-2026, 3.ª pasada)

Inconsistencias, datos de otro país, contenido sensible y huecos que salieron al convertir los manuales y la web de Venezuela. Fuentes: `kb/_fuentes/` (manuales y copia de texto de la web en `_fuentes/web-2026-12-05/`), webs consultadas el 5-dic-2026: `cubitt.com.ve` (FAQ, políticas de devolución, reembolso, envío, garantía, términos) y `casiostore.rower.com.ve` (términos, reembolso, envío, Cashea, reparaciones, tiendas).

**Regla de precedencia (Gabriel):** en Venezuela, lo publicado en la web manda sobre los manuales regionales. Los choques se resolvieron con el criterio de la sección "Conciliaciones hechas (5-dic)".

## Resuelto por Gabriel (5-dic-2026)

- **R1 · Devolución en Venezuela.** Manda la web: **30 días desde la fecha de envío, empaque original sin abrir**, con el texto exacto de cubitt.com.ve. Publicado en `ve-cubitt-devoluciones / politica-devolucion`. La sección regional `cubitt-garantia-politica / devolucion-insatisfaccion` (15 días) sigue en **borrador** con una nota que remite al documento VE, para no imponerla a Panamá y otros países.
- **R2 · Reclamo de garantía (en parte).** El agente **siempre traspasa** a la cola **"VE · Garantías"**: explica la política y los requisitos, recoge modelo, fecha y lugar de compra, factura, falla y fotos, video o log, y nunca aprueba ni rechaza. En Venezuela el contacto es este mismo chat o WhatsApp, atendido por personas; nunca el +507 de Panamá. Publicado en `ve-cubitt-garantia`, `ve-casio-garantia` y `_agente/garantias-reglas.md`.
- **R3 · Persona del agente.** "**Nova**, asistente virtual de Cubitt" y "**Nova**, asistente virtual de Casio Store", con las mismas reglas: se presenta como Nova, nunca niega ser asistente virtual y no finge ser persona (`_agente/tono-y-voz.md`, reglas 1–3).
- **R4 · App.** La app es **Cubitt Pro**, no VeryFit (`cubitt-soporte-tecnico`).
- **R5 · Quejas, reclamos e insultos.** No darle la razón al cliente ni admitir culpa o fallas; calma y proactividad ("Estamos aquí para ayudarte", "Ya estoy revisando tu caso", "Te daremos respuesta a la brevedad"); pedir datos, decir el siguiente paso y traspasar con resumen; no prometer compensaciones ni plazos fuera de la KB; ante insultos, ni el mismo tono ni sermones. **Esta regla manda sobre la disculpa de la Guía de Comunicación**: el agente no la usa (`_agente/tono-y-voz.md`, reglas 13–17; nota en `guia-comunicacion-corporativa`).
- **R6 · Contenido de las webs de Venezuela.** Pasado a documentos VE con `source_file` = URL: Cubitt (devoluciones, garantía, pagos, envíos, pedidos, FAQ de productos) y Casio (garantía, pagos y compras, reparaciones).
- **R7 · Nova tutea, en ambas marcas.** **La Guía de Comunicación Corporativa usa "usted" en todos sus ejemplos, pero Gabriel decidió el tuteo.** Saludo: "¡Buen día! Recibe un cordial saludo del Team Cubitt. Te habla Nova, asistente virtual de Cubitt." Se ajustaron `_agente/tono-y-voz.md` (reglas 3, 4, 9 y 14), las secciones de cara al cliente (soporte técnico, uso de relojes, envío de log, FAQ VE, garantía, devoluciones, envíos, pedidos y Panamá) y los textos de envío de los dos videos de log. Las secciones internas y la guía quedan como estaban, con una nota. El texto de la política de devolución de la web se conserva literal (está en usted); encima va un resumen en tú.
- **R8 · Cashea.** Se puede comprar con Cashea **en el portal de Cashea o en las tiendas físicas**, en ambas marcas. Corregido en `ve-cubitt-pagos / cashea`, `ve-casio-pagos-y-compras / cashea` y en los datos generales de las dos páginas de tiendas. La FAQ de cubitt.com.ve y la página de Cashea de Casio dicen "solo en tiendas físicas": Kenex debería corregirlas.

## Conciliaciones hechas (5-dic)

Contradicciones que resolvimos nosotros, con el criterio que nos dio Gabriel: **(a)** en VE, página específica y más reciente de la web > FAQ genérica > manual regional; **(b)** si no se puede saber cuál es correcta y el dato compromete (plazos, porcentajes, teléfonos), la formulación más prudente; **(c)** lo regional de otro país (Panamá, PSE de Colombia) no va en VE; **(d)** garantía Cubitt: regla interna de reemplazo, pero el agente no promete ni reparación ni reemplazo; **(e)** batería para actualizar: el valor más alto. Si Kenex no está de acuerdo con alguna, se revierte en el archivo indicado y se recarga.

| # | Dato | Versiones encontradas | Decisión en la KB | Criterio · dónde quedó | Qué debería corregir Kenex |
|---|---|---|---|---|---|
| C1 | Plazo de devolución (Cubitt VE) | FAQ de cubitt.com.ve: 15 días desde la recepción. Política de devolución y Política de reembolso: 30 días desde la fecha de envío, sin abrir. Manual Regional: 15 días desde la recepción. | **30 días desde la fecha de envío, empaque original sin abrir.** | Decisión de Gabriel + (a). `ve-cubitt-devoluciones / politica-devolucion`; la regional, en borrador. | La FAQ (`/pages/faq`) todavía dice 15 días. |
| C2 | Tiempo de entrega (Cubitt VE) | Política de envío: despacho en 24 horas hábiles, Caracas al día siguiente, interior de 1 a 5 días hábiles. Términos: Caracas de 1 a 2 días hábiles, interior o promociones de 2 a 5. FAQ: nacional de 3 a 5 días hábiles, lunes a viernes, Caracas a las 10 a. m. y 3 p. m. Aviso en tiendas: 3 a 5 días hábiles por alto volumen. | Despacho en las primeras **24 horas hábiles** tras confirmar el pago (única versión). **Caracas: de 1 a 2 días hábiles. Interior: de 3 a 5 días hábiles.** Lunes a viernes sin feriados; puede variar por mensajería, destino y temporada alta. "Con el número de guía te confirmamos el tiempo exacto." | (b): no se sabe cuál página es la más reciente y es un plazo comprometedor; se tomó el rango más largo publicado, que cubre todas las versiones. `ve-cubitt-envios / tiempo-entrega`. | Unificar los plazos en la Política de envío, la FAQ, los Términos y el aviso de tiendas. |
| C3 | Métodos de pago (ambas marcas) | FAQ y Términos de cada web, con listas distintas (y "botón PSE" en los Términos de Cubitt). | **Reemplazado por la verificación en vivo de la pantalla de pago** (ver la sección siguiente): lista cerrada por marca. | La pantalla de pago es lo más específico y reciente (a). `ve-cubitt-pagos / metodos-pago`, `ve-casio-pagos-y-compras / formas-pago`. | Alinear la FAQ y los Términos con lo que ofrece la pantalla de pago. |
| C4 | Cashea (ambas marcas) | FAQ de Cubitt y página de Cashea de Casio: solo en tiendas físicas. Fichas de producto de cubitt.com.ve: "Paga en cuotas con Cashea". Tiendas: mínimo USD 10, inicial y cuotas según el nivel. Página de Casio: inicial más 3 cuotas cada dos semanas, sin intereses. | **Portal de Cashea o tiendas físicas** (Gabriel). Mínimo USD 10; inicial y cuotas según el nivel en Cashea. En Casio se mantiene "3 cuotas cada dos semanas, sin intereses", de su página específica. | Decisión de Gabriel + (a). `ve-cubitt-pagos / cashea`, `ve-casio-pagos-y-compras / cashea`, tiendas. | Actualizar la FAQ de Cubitt y la página de Cashea de Casio. |
| C5 | Batería mínima para actualizar el firmware | FAQ VE: más de 50 %. Manual Regional y "Motivos": 40 %. | **Más de 50 %** en todas las secciones, también en las regionales (`cubitt-soporte-tecnico`: táctil y cohete o flecha) y en `_agente/garantias-reglas.md`. | (e). Como las secciones regionales también salen en VE, se dejó una sola cifra para todos los países. | Si en Panamá rige 40 %, avisar y se separa por país. |
| C6 | Reparación o reemplazo en la garantía Cubitt | FAQ VE: "¿Cómo inicio el proceso de reparación?". Página de garantía VE: no lo dice. Manual Regional: reemplazo (no reparación). | Regla interna: reemplazo. **De cara al cliente: "la solución depende del diagnóstico técnico"**; no se promete ni reparación ni reemplazo. También se quitó "aprobar un cambio" de la cobertura regional. | (d). `ve-cubitt-garantia / como-reclamar` y `reglas-agente-garantia`, `cubitt-garantia-politica / cobertura`. Casio no cambia: su web sí ofrece reparaciones, pero el reclamo de garantía también se traspasa. | La FAQ VE habla de "reparación"; alinearla con la política. |
| C7 | Registro del reloj para la garantía (Cubitt VE) | Página de garantía: "si quieres registrarlo para activar la garantía, llena el formulario" (el formulario no carga). FAQ: "Te recomendamos registrar tu Cubitt" para un soporte completo. Manual: no lo pide; basta la factura. | La garantía cuenta desde la fecha de compra, con factura o comprobante; **registrar es una recomendación, no un requisito para reclamar.** | (a): la propia página de garantía lo plantea como opcional ("si quieres") y la FAQ como recomendación; exigirlo dejaría sin garantía a clientes con factura. `ve-cubitt-garantia / cobertura-web-ve`. | Arreglar el formulario de registro o quitarlo. |
| C8 | Resistencia al agua de los relojes | Manual: sumergibles hasta 1,5 m de 30 a 60 minutos (todos los relojes). FAQ regional: dos párrafos que se contradicen. FAQ VE: según el modelo, 3 ATM, 5 ATM, IP68 o IPX7; el vapor deteriora los sellos. | **Depende del modelo**: revisar la certificación en la ficha antes de nadar o sumergirlo; el vapor daña los sellos. Se quitó la cifra genérica de 1,5 m y 30 a 60 minutos. | (a) + (b). `cubitt-uso-relojes / resistencia-agua` (coincide con `ve-cubitt-faq-productos / agua-pantalla`). | Publicar la certificación en cada ficha de producto. |
| C9 | Reinicio tras actualizar el táctil | Manual: "reiniciar el reloj de fábrica" (borra datos). "Motivos": "reiniciar el dispositivo". | **Reiniciar (apagar y encender), sin restablecer de fábrica**; si sigue igual, se va a garantía con traspaso. | (b): lo menos riesgoso para los datos del cliente. `cubitt-soporte-tecnico / tactil-no-responde`. | Confirmar si soporte necesita el restablecimiento de fábrica. |
| C10 | Plazo de devolución en Panamá | Política de devoluciones de Panamá: 15 días. Otra respuesta del FAQ de Panamá: "plazo de 30 días". | **15 días** (solo documento PA). | (a) aplicado a Panamá. `pa-cubitt-devoluciones-y-garantia / danado-fuera-de-plazo`. | Corregir el FAQ de Panamá. |
| C11 | Teléfono de reclamos de Casio | Términos y políticas: "0212 203211" (incompleto). Página de tiendas, ventas al mayor: 0212-2032111. | **No se da ningún teléfono**: el reclamo va por este chat y la sección queda interna. | (b). `ve-casio-garantia / reclamos-web-reglas`. | Corregir el número en la web. |
| C12 | Datos de Panamá y de Colombia en VE | FAQ de Panamá (atencion@cubittofficial.com, USD 3,99 / 6,50, solo tarjeta), contactos +507 de la Gerencia Regional y "botón PSE". | Fuera de VE: los documentos de Panamá llevan `country = PA`, los contactos regionales son internos y PSE no se menciona. | (c). | — |

## Formas de pago verificadas en vivo (5-dic-2026)

Cómo se verificó: con Playwright se agregó un producto al carrito y se abrieron las dos pantallas de pago de cada tienda sin llenar datos ni enviar pedidos. Se revisaron también el pie de página, la ficha de producto y el carrito, y se agregaron los nombres de pasarela y las etiquetas de los últimos 300 pedidos de cada tienda en Shopify, en solo lectura, sin datos personales. Capturas en `C:\Users\gabri\AppData\Local\Temp\claude\s\187479141098\scratchpad\kenex\pagos-*.png`.

El carrito de las dos tiendas tiene dos botones: **"Pago en bolívares"** abre la pantalla de pago propia (`/pages/checkout`, app en Heroku), que muestra la "Tasa del día" y el total en Bs; **"Pago en divisas"** abre la pantalla de pago de Shopify, que cobra en USD.

| Método | Cubitt VE: dónde se ve | Casio VE: dónde se ve | Condiciones |
|---|---|---|---|
| Pago Móvil | Pago en bolívares | Pago en bolívares; también dentro de "Depósito bancario" en divisas | Bs a tasa BCV. Con referencia bancaria (Cubitt: validación automática; Casio: manual). En Casio, por "Depósito bancario", solo de lunes a jueves de 9 a 5 y viernes de 9 a 3. Es el método más usado (unos 2 de cada 3 pedidos de la muestra). |
| Débito inmediato | Pago en bolívares | Pago en bolívares | Bs; clave de pago del banco. |
| Tarjeta de débito o crédito nacional | Pago en bolívares | Pago en bolívares | Bs (procesador "access_commerce" en las etiquetas de los pedidos). |
| Cashea | Pago en bolívares (lleva al portal oficial de Cashea), ficha de producto ("Paga en cuotas con Cashea"), tiendas físicas | Ídem; además, enlace "Paga con Cashea" en el pie de página | Mínimo USD 10 (página de tiendas); la inicial se paga con Pago Móvil o débito inmediato (etiquetas). Está en unos 2 de cada 3 pedidos de la muestra. |
| PayPal | Pago en divisas | Pago en divisas; ícono en el pie de página | USD; redirige a PayPal. |
| Zelle, Venmo, Banesco Panamá | Pago en divisas ("Pago con divisas electrónicas") | Pago en divisas ("Pago con divisas electrónicas" y "Depósito bancario") | USD; confirmación por WhatsApp. |
| Efectivo en divisas contra entrega | Pago en divisas ("Pago con divisas efectivo") | Pago en divisas ("Pago con divisas efectivo" y "Pago contra entrega") | Solo Caracas. |
| Sigma Pay (tarjeta de crédito o débito) | **No aparece** (sí en la FAQ y los Términos) | Pago en divisas | USD; hay que pedir al banco emisor el código de autorización. |
| Depósito o transferencia bancaria en Bs | **No aparece** (la FAQ nombra Banco Mercantil) | Pago en divisas, "Depósito bancario": Banco Plaza, cuenta corriente, a nombre de Distribuidora Rower, C.A. | Tasa BCV. |
| American Express | **No aparece** (los Términos dicen "solo en tiendas") | No aparece | — |
| Binance, USDT o cripto | No aparece | No aparece | No se acepta (Gabriel). |

**Lo que no se pudo confirmar:**
- **Pagos en tiendas físicas:** solo se confirma Cashea. American Express, punto de venta, efectivo en Bs, etc. no se pueden ver en la web. En la KB: "las demás formas de pago en tienda las confirma un asesor".
- **Sigma Pay, Banco Mercantil y transferencias nacionales en Cubitt:** los nombran la FAQ y los Términos, pero no aparecen en la pantalla de pago. Quedaron fuera de la lista cerrada de Cubitt: ¿se eliminan de la web o faltan en la pantalla de pago?
- **Cuentas cruzadas entre marcas:** la pantalla de pago en divisas de **Cubitt** muestra Zelle `cliente@casiolandia.com`, PayPal `paypal@casiolandia.com` y el WhatsApp de confirmación +58 424-6360154 (el de Casio); la de **Casio** muestra Venmo `@cubittofficial`. ¿Es correcto? En la pantalla de pago en bolívares de Cubitt aparece otro contacto: +58 424-6123969 y cubittstore@cubittofficial.com.
- **Nova no dicta datos de cuenta** (correos de Zelle o PayPal, cuentas, teléfono de Pago Móvil): lo pusimos así por prudencia, porque los datos aparecen en la pantalla de pago y pueden cambiar. Confirmar si Gabriel prefiere que los dé.
- **"Depósito bancario" de Casio** está en la pantalla de pago en divisas, pero incluye opciones en Bs (Banco Plaza, Pago Móvil). Conviene que Kenex lo ordene.
- **Cashea:** la FAQ de Cubitt y la página "Paga con Cashea" de Casio siguen diciendo "solo en tiendas físicas", pero las dos pantallas de pago ofrecen Cashea en la web. No se llegó al portal de Cashea, porque pide datos personales; el mínimo de USD 10 sale de la página de tiendas.
- **Plazos de envío otra vez distintos:** la pantalla de pago en bolívares de Cubitt dice "Caracas: normalmente al día siguiente. Interior: 1-5 días hábiles". La KB mantiene la versión prudente (C2).
- **Configuración de pasarelas en Shopify:** la API de solo lectura no expone la lista de pasarelas activas; se infirió de las pantallas de pago y de los pedidos.

## Preguntas abiertas que más pesan

1. **Repositorio público y material interno.** El Manual Regional se declara "de uso interno" y trae nombres de aprobadores, `patrick@cubittofficial.com`, el enlace del formulario de Lark y la operación de kioscos. Todo eso está en `kb/_fuentes/` y en `kb/global/cubitt/*`. No hacer push mientras el repo remoto sea público, o sacar `kb/_fuentes/` del repo (los originales ya están en el bucket privado `kb-sources`). ¿Cuál prefieres?
2. **Garantía en VE: lo que falta para que el asesor cierre el caso.** ¿Dónde entrega el cliente el equipo (tienda, taller, envío por agencia)? ¿Quién paga el envío? ¿Cuánto tarda? ¿Quién aprueba en VE? ¿Qué pasa si no hay stock para el reemplazo? ¿Qué tiendas reciben garantías? *Mientras tanto:* el agente recoge datos y traspasa sin dar plazos ni lugar de entrega.
3. **¿Correo o chat para devoluciones, cambios de pedido y problemas de entrega?** La web manda a escribir a **customerservice@cubittvenezuela.com**. La KB cita el correo tal cual y añade que también se puede gestionar por este chat con un asesor. ¿Lo dejamos así, solo chat o solo correo? Falta además el **nombre de la cola** de devoluciones y postventa (en `garantias-reglas.md` dice "nombre por confirmar").
4. **Videos de log.** No tienen audio, muestran la app en inglés y están grabados en Android. ¿Hay versión en español o de iPhone? ¿Qué debe pedir el agente después de que el cliente envía el reporte (correo de la cuenta, hora) y quién lo revisa?

## Sin datos en la web (no hay qué conciliar)

5. **Casio · sin política de devoluciones ni de envíos:** las páginas "Política de reembolso" y "Política de envío" repiten el texto de la garantía. *Mientras tanto:* el agente traspasa esas preguntas.
6. **Casio · nombre viejo en la web:** los términos dicen "Casiolandia Venezuela y Casiolandiavenezuela.com" y el correo es info@casiolandia.com. Citado tal cual, con la aclaración.
7. **Casio · horarios:** solo hay horario publicado para las 3 tiendas de reparación (CCCT, Centro de Caracas, Sambil La Candelaria).
8. ~~**Pagos:** Binance, IGTF y tasa.~~ **Resuelto por Gabriel (5-dic):** no se cobra IGTF; no se acepta Binance; los precios en Bs se calculan a la tasa oficial BCV del dólar del día, que el agente obtiene por herramienta (la cifra no va en la KB). Publicado en `ve-cubitt-pagos / metodos-pago` y `ve-casio-pagos-y-compras / formas-pago`.

## Pendientes de los manuales (sin fuente para conciliar)

9. **Lotes con humedad en pantalla.** Números de lote ambiguos entre "Motivos" y el Manual; es interno. ¿Cómo ve el cliente el lote? ¿CT2P2 es CT2 Pro Series 2?
10. **Manual incompleto:** el .docx empieza en la sección 2 y repite la 2.4; faltan los "canales oficiales de postventa" que cita la investigación. ¿Hay una versión completa?
11. **Enlaces rotos en el FAQ regional:** las dos opciones de "¿Cómo compartir comentarios en la app?" apuntan al mismo GIF. Usamos los videos.

## Contenido que el agente no debe decir (ya marcado)

12. `audience: interno`: aprobadores y nota de crédito, contactos de Panamá, criterios de reemplazo y diagnóstico de taller, toda la Guía de Comunicación, reglas de tiendas, reglas del agente en garantía VE y el teléfono de reclamos de Casio.
13. `status: draft`: formulario de Lark, grabado de termos con LaserPecker y la devolución regional de 15 días. Grabado: Odoo VE tiene el motivo "Grabado láser faltante". ¿Lo ofrecemos por el agente? Faltan tiendas, precio y plazo.

## Huecos que siguen sin respuesta en la KB de Venezuela

14. ~~Envíos: agencias y retiro~~ Resuelto 6-dic y corregido el 11-dic (PEN-15693): MRW, ZOOM, TEALCA o DOMESA para la web de Cubitt y Casio (la tarifa de Shopify que se leyó el 6-dic era solo la de TEALCA/DOMESA; MRW y ZOOM son tarifas aparte); retiro solo en la sede de Boleíta. **Cambia el 9-dic (Kenex, Amanda):** los pedidos de la web no tienen retiro (solo delivery o envío nacional); el retiro en la sede de Boleíta queda solo para compras de la app de Cashea («acordar con la tienda»), Cubitt y Casio: así lo ofrecen las plantillas aprobadas de Kenex `confirmacion_de_pedido` y `orden_recibida_casio`, activas en el aviso de pedido recibido desde el 8-dic.
15. Cambio por talla o color y cancelación de pedido en la web (la web solo dice "escribir al correo"). Resuelto en parte el 6-dic: en Cashea no hay cambio por color elegido por error; factura fiscal por correo.
16. Garantía de accesorios (cables, correas) y de termos; precio de un cable de repuesto.
17. Compras hechas en otro país (Panamá, Colombia) que se reclaman en VE.
18. Horario de atención humana para los traspasos fuera de horario (PLAN §12.13).
19. Casio: ajuste de correa, tarjeta de garantía internacional, resistencia al agua por modelo.
20. Modelos vigentes: ¿siguen a la venta o en garantía todos los que nombran el FAQ y la Guía (CT2 Series 2 y 3, CT2 Pro Max, CT4, Viva, Aura)?

## Documentos de Kenex «VENTAS SHOPIFY IA» y «CASHEA AI» (6-dic-2026)

Gabriel los pasó para completar la KB. Lo nuevo quedó en `ve-cubitt-envios`, `ve-cubitt-pagos`, `ve-cubitt-pedidos`, `ve-cubitt-devoluciones` y `ve-cubitt-tiendas`. Choques y cómo se resolvieron:

| # | Tema | Qué dice cada fuente | Qué quedó en la KB | Pendiente |
|---|---|---|---|---|
| D1 | Delivery en Caracas (web, pedido < USD 100) | Doc: USD 4. KB anterior y FAQ de la web: USD 3. Shopify (tarifa real del checkout): USD 4. | **USD 4** (Shopify manda). Nacional USD 5; gratis desde USD 100. | Corregir la FAQ de cubitt.com.ve (dice USD 3). |
| D2 | Despacho de pedidos web | Doc y nombre de la tarifa en Shopify: 24 a 72 h. Política de envío de la web: primeras 24 h hábiles. | **24 a 72 horas hábiles.** | Unificar la Política de envío. |
| D3 | Delivery el mismo día en Caracas | Doc: mismo día si el pago se confirma antes de las 4:00 p. m. KB anterior (Términos): 1 a 2 días hábiles. | **Mismo día antes de las 4:00 p. m.; si no, al día siguiente con prioridad.** | — |
| D4 | Factura | Doc: factura fiscal por correo. Términos de la web: con el producto despachado. | **Por correo.** | Actualizar los Términos. |
| D5 | ¿Cuenta obligatoria para comprar? | Doc: «Sí. Te recomendamos crear una cuenta si deseas…» (se contradice). Shopify: el checkout no exige iniciar sesión. | **No es obligatoria; se recomienda.** | Corregir la respuesta del documento. |
| D6 | Número de orden de Cashea | Doc: # seguido de 8 números. Odoo: 50 de 50 órdenes tienen 9 dígitos (más un sufijo de tienda). | KB sin cifra («# seguido de los números»); el agente ya reconoce 8 a 10 dígitos. | Corregir el documento (9 dígitos). |
| D7 | Devoluciones de compras con Cashea | Doc: compras definitivas; «en Cubitt no aceptamos devoluciones por motivos ajenos a fallas técnicas o disponibilidad de stock». Política de la web: 30 días, sin abrir. | Se aplicó **solo a compras con Cashea**; las compras web siguen con la política de 30 días. | **Gabriel/Kenex:** ¿la frase vale para todas las compras o solo Cashea? |
| D8 | Tiendas que aceptan Cashea | Doc: 9 tiendas. Web y KB: 14 tiendas y «Cashea en tiendas físicas». | Sección con las 9; para las otras 5, un asesor confirma. | Confirmar si Sambil Acuario, Caracas Outlet, La Candelaria 2, Sambil Margarita y Sambil Valencia (A-29) aceptan Cashea o cerraron. |
| D9 | Tienda de Barquisimeto | Doc: Isla, planta baja, kiosko K-17. Web: local L-10. Mismo teléfono. | Se dejó la de la web, con nota interna. | Confirmar con Kenex. |
| D10 | Garantía en tiendas | Doc (Cashea): se puede canalizar en atención online o en sedes físicas, con la factura original obligatoria. KB: el reclamo va por este chat; no prometer recepción en tienda; basta factura o comprobante. | Sin cambios (decisión de Gabriel del 5-dic). | ¿Las tiendas reciben garantías? ¿Factura original obligatoria? |
| D11 | Pago de la inicial de Cashea | Doc: Pago Móvil o transferencia, no efectivo. Etiquetas de pedidos: Pago Móvil o débito inmediato. | **Pago Móvil o transferencia; no efectivo** (los datos los da la app). | — |
| D12 | Tiempos de Cashea | Doc: salida del almacén de 3 a 5 días hábiles y, en otra respuesta, entrega de 3 a 5 días hábiles después de activarse la guía. | Ambos, cada uno en su etapa. | Confirmar el tiempo total. |
| D13 | Nombre del edificio de la sede | Docs: Jezuryn. KB anterior: Jeszuryn. | **Jezuryn** (las dos fuentes de Kenex coinciden). | — |
| D14 | Métodos de pago web | Doc: Zelle, PayPal, efectivo; tarjetas; Pago Móvil, Cashea, débito inmediato. Pantalla de pago (5-dic): además Venmo y Banesco Panamá. | Se mantiene la lista verificada en la pantalla de pago. | — |
| D15 | Promociones por canal | Doc: «el 85 % de nuestras promociones son exclusivas». | «La mayoría»: el agente no da la cifra. | — |

