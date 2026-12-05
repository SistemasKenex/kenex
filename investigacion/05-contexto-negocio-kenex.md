# 05 · Contexto de negocio de Kenex para la plataforma de customer service

> Fecha: 5-dic-2026. Investigación **solo lectura** sobre el material del Proyecto Rower (carpeta `APPS Github/Rower`). Uso interno: contiene nombres de personas tal como aparecen en los documentos.
> ⚠️ El material de origen está rotulado «confidencial, uso interno del equipo consultor» (`RM:5`, `CL:11`). Ver §7 antes de reutilizarlo en Kenex.
> No se hizo `git pull`, no se llamó a ninguna API y no se leyó ningún secreto (de `.env` solo nombres de variables, ver §8).

## Leyenda de fuentes

Rutas relativas a `C:/Users/gabri/OneDrive/Escritorio/APPS Github/Rower/`. Formato de cita: `ABREV:línea`.

| Abrev. | Archivo |
|---|---|
| RM | `proyectorower/README.md` |
| CL | `proyectorower/CLAUDE.md` |
| BIT | `proyectorower/BITACORA.md` |
| F1 | `proyectorower/informe/fase1/informe-diagnostico-fase1.html` (informe de diagnóstico de la Fase 1) |
| ASIS | `proyectorower/informe/fase2/manual-asis.js` (manual de procesos As-Is; 4111 = proceso 11.1, 5269 = 11.6, 18555 = 10.6, 20170 = 10.13) |
| MC | `proyectorower/informe/fase2/manual-contenido.js` (manual To-Be, **borrador**) |
| TEC | `proyectorower/informe/fase2/ia/tecnico-datos.js` (documento técnico de arquitectura de IA, borrador) |
| POL | `proyectorower/informe/fase2/ia/politica-datos.js` (política de adopción de IA, borrador) |
| CAS | `proyectorower/informe/fase2/ia/casos-datos.js` (78 casos de uso de IA) |
| MAPA | `proyectorower/Insumos/mapa-procesos-kennex-v18.json` |
| E-nn / SC-nn | `proyectorower/Insumos/Entrevistas_dialogo_limpio/E-nn_*.txt` / `SC-nn_*.txt` |
| LK/… | `analisis-macros-14-15/lark-texto/Documentación/…` (texto extraído de los documentos de Lark del cliente) |
| BLUE | `LK/Panama/Sistemas/Blueprint Odoo16 Kenex Trading.pdf.txt` |
| MRP | `LK/Panama/Servicio al Cliente/ManualRegionaldePOSTVENTA.docx.txt` |
| GCC | `LK/Panama/e-commerce/Guía de Comunicación Corporativa.pdf.txt` |
| LARK | `analisis-macros-14-15/extractos/LARK.md` (síntesis de los 164 documentos de Lark) |
| T07 | `analisis-macros-14-15/extractos/T07.md` |
| R1 / R3 | `ia-fase2/investigacion/R1-odoo-ebs-canales.md` / `R3-legal-marcos.md` |
| PLAN | `ia-fase2/PLAN.md` |
| STACK | `analisis-circuito-27sep/arquitectura/tecnico-odoo-stack.md` |
| DSIS | `analisis-circuito-27sep/mejoras-30sep/D-sistemas.md` |
| INV | `analisis-circuito-27sep/arquitectura/inventario-manual-alterno.md` |

---

## 0. Correcciones a la premisa del encargo

1. **Kenex no es solo distribuidor de Casio y Cubitt.** Casio es marca **representada**; Cubitt es marca **propia** del grupo (`CL:7`, `F1:933`). El grupo se llama «Grupo Kenex» y Kenex Trading (Panamá) es la casa matriz (`F1:873`).
2. **Rower no es «otra empresa del grupo» en paralelo:** Distribuidora Rower C.A. es la operación de **Venezuela** y el origen histórico del grupo (`F1:848`, `F1:882`).
3. **La consultoría Rower figura como de UCAB Consultores**, no de Boosty (`RM:3`, `CL:7`). Gabriel aparece en el equipo como responsable técnico (`CL:396`). Conviene tenerlo claro antes de reutilizar material (§7).
4. **La herramienta actual de atención no es Kommo, es Mercately.** Kommo no aparece ni una vez en todo el material de Rower (búsqueda en todo el árbol).

---

## 1. El grupo: estructura, países, marcas y canales

### 1.1 Qué es

- Holding familiar (familia Roizental) de distribución de electrónica: Casio (representada) y Cubitt (propia); opera en VE, PA, CO, CR, GT y US (`CL:7`). Más de 400 colaboradores (`F1:846`).
- Perímetro societario familiar de 35–40 sociedades, de las que 8 son del negocio de distribución (`F1:918`).
- Casio y Cubitt son «negocios de naturaleza distinta»; la junta formuló: administración, logística y almacén pueden ser comunes, **lo comercial es completamente distinto** (`F1:933`).
- Cubitt: del orden de **100.000 usuarios activos** de la app (`F1:923`); la app es de un tercero en China, no del grupo (`F1:860`, `F1:933`). La fábrica tiene un tablero con **31.380 relojes activos** (`E-58:180`).

### 1.2 Entidades y modelo por país

| País | Entidad | Modelo | Datos clave |
|---|---|---|---|
| Panamá (HQ) | Kenex Trading (Zona Libre de Colón), Basaida(i), Casiolandia; en Odoo además Distribuidora 7770, Inversiones Obarrio, Parw | Operación propia, casa matriz | ~60 % de la facturación; Kenex Trading no puede vender dentro de Panamá; Casiolandia: 9 tiendas al detal y mayor local (`F1:879-881`, `F1:892`, `BLUE:814-836`) |
| Venezuela | Distribuidora Rower C.A. | Operación propia | ~30 % de la facturación, 20 tiendas, mayor plantilla (`F1:882`, `F1:891`) |
| Colombia | Deltadir SAS | Operación propia con razón social separada | 2 tiendas; cadenas Falabella, Éxito, Panamericana; servicios compartidos desde Panamá (`F1:883`, `F1:893`) |
| EE. UU. | Kenex USA (Miami) | Operación propia | E-commerce y marketplaces; QuickBooks, fuera de Odoo (`F1:884`, `F1:894`) |
| Costa Rica | Importbel S.A. | Sociedad 50/50 con socio local | Sistemas propios, sin Odoo ni Lark; compra a Kenex Trading como cliente (`F1:885`, `F1:895`) |
| Guatemala | Ix Comercio | Tercerizada (fee ~10 %) | Inventario en bodega del operador; comunicación por WhatsApp (`F1:896`) |
| México, Nicaragua, Ecuador, R. Dominicana, Honduras, resto LatAm | — | Distribuidores, presencia mínima, franquicias, clientes al mayor | Ecuador: una persona local de atención; RD: distribuidor + franquicias Casio; los reclamos de esos mercados llegan igual a la operación propia (`F1:897-902`, `F1:861`) |

Flujo troncal: compra centralizada (Casio desde Panamá, Cubitt desde Miami/China) → Zona Libre de Colón → filiales y clientes → venta local por país (retail, mayor, e-commerce) (`F1:906`).

### 1.3 Canales de venta

- **Shopify (webs propias):**
  - **Panamá:** una web Casio y una web Cubitt, despachadas desde Casiolandia e **integradas con Odoo 16** (stock y precio bajan a la web; las órdenes suben a Odoo, se facturan y se cobran allí) (`E-07:70`, `F1:1824`). Dominio de venta Cubitt: cubitt.com.pa (`LK/Panama/Finanzas/Contabilidad/Manual Conciliaciones Bancarias Casiolandia v1.docx.txt:28`).
  - **Venezuela:** «las dos webs hechas en Shopify» (Cubitt y Casio) (`E-16:50`); catálogo público en cubitt.com.ve y casiostore.rower.com.ve (`proyectorower/sistema/datos/catalogo.js:7`). Las fichas las carga una persona remota con carga masiva (`E-16:112`).
  - **Colombia:** Shopify como web propia (`E-11:56`).
  - **Guatemala:** web lanzada en 2026 junto con Ix Comercio; el WhatsApp de atención lo conserva el grupo (`E-02:133`, `E-58:36`).
  - **EE. UU.:** Shopify + marketplaces; las órdenes de Target entran por Shopify (`F1:1832-1833`, `T07:21`).
  - Cubitt: «una cuenta/dominio por país (cubitt.com.pa, .ve, .gt, .ec, .co, etc.)» (`LK/Panama/Marketing/Gerente de Paid Media & Performance Marketing - Cubitt Regional/Manuales/Manual-04-Tecnico-y-Accesos.pdf.txt:247`). El grupo habla de «nueve páginas web» y la misma página por país con precios propios (`T07:21`).
- **Marketplaces:** MercadoLibre VE (ambas marcas, venta «muy poca»), sincronizado vía Mercatech (`E-16:50`, `E-07:170`); **Cashea** VE (marketplace + botón de pago en la web; el canal más grande en VE) (`E-16:52-53`, `E-41:64`); Colombia en MercadoLibre + 9 marketplaces (`E-11:56-58`); EE. UU. en ~12 e-commerce/marketplaces (Amazon, Target, Best Buy) (`T07:21`).
- **Venta por chat (WhatsApp):** canal propio. En VE en abril de 2026 WhatsApp facturó ~USD 37.000 frente a ~USD 30.000 de la web Cubitt (`E-16:139`, `F1:1469`).
- **Retail propio:** VE 20 tiendas, PA 9 tiendas/kioscos, CO 2, CR 3 (`F1:880-885`).
- **Mayor:** Kenex Trading desde Zona Libre a LatAm; 41 clientes mayoristas reportan sell-out por correo en 41 formatos (`F1:879`, `F1:1848`). Venta corporativa en PA y CO (termos rotulados, alianzas) (`E-58:92`).

---

## 2. Cómo funciona hoy la atención al cliente

### 2.1 Organización

- **Gerencia regional de Customer Service / Postventa en Panamá** (Patrick Corujo): atención, postventa, garantías y soporte técnico de las marcas propias, para 9+ países (`F1:1472`, `F1:1122`). Equipo de 14–15 personas sumando países (`E-58:118`). En Panamá: 12 personas en el proceso de servicio, «bastante controlado» (`F1:1472`, `F1:1486`).
- **Por país:** VE, PA y CO con agentes propios; Ecuador un agente externo; Guatemala atendido por freelance en Venezuela; RD por el distribuidor; México, Brasil, Argentina y Chile desde Panamá; Costa Rica por WhatsApp sin registro (`ASIS:4111`, `E-02:38`).
- **Venezuela es distinta:** atención y venta son **el mismo equipo y el mismo chat**, bajo la Gerencia de Ventas Web, no bajo Customer Service (`ASIS:20170`, `E-02:84`). Patrick dejó el e-commerce de VE y se concentra en soporte técnico (`E-58:114`).
- **Servicio técnico Casio:** centralizado en Venezuela para todos los países, en una persona con conocimiento no documentado («nadie más sabe cómo hacerlo») (`F1:1145`, `E-02:200`).
- En la estructura To-Be (propuesta, no aprobada) la unidad se llama **Postventa** (corporativa y por país) y lleva garantías, devoluciones, servicio técnico y atención (`BIT:881`, `BIT:899`).

### 2.2 Canales y herramientas

- **Mercately** (omnicanal centrado en WhatsApp), tercera generación de herramienta: desarrollo propio «Hibo» → Freshworks (descartado por estar pensado para EE. UU.) → Mercately desde mediados de 2026 (`E-02:22`, `E-02:48`, `ASIS:4111`, `F1:1832`).
  - Botonera de entrada: comprar / soporte / Cashea; el chat cae en la cola de ventas o soporte del país (`E-02:78`, `E-41:104`, `ASIS:4111`).
  - Activo en **VE y PA**; CO y CR tienen licencias pero no lo usan; Ecuador sigue en WhatsApp (`E-64:74`, `ASIS:20170`, `ASIS:5269`).
  - Mercately también trae conversaciones de Messenger e Instagram por API (`R1:537`), pero en VE **Instagram y Facebook los atiende la community manager de Mercadeo**, no el equipo de chat (`E-41:95-96`, `ASIS:20170`).
- **Canales oficiales de postventa Cubitt (manual regional, jun-2026):** «HiBot / WhatsApp», «Live Chat / Shopify» y correo (`MRP:14-18`). Contacto oficial de soporte: WhatsApp/teléfono de Panamá y `customerservice@cubittofficial.com` (`MRP:57-58`).
- **Lark:** formularios y Base de garantías, wiki de Customer Service (manuales, FAQ, trivias), tablas de casos con la fábrica (`E-02:232`, `E-58:98`, `MRP:100-118`, `E-64:85-87`). Odoo para traslados de garantía (`E-58:48`).
- **WhatsApp personal y grupos:** muchos vendedores usan su propio teléfono (`TEC:5113`); Guatemala y tiendas reportan casos por grupos de WhatsApp (`E-02:172`).
- **Herramientas fuera del perímetro corporativo:** el gerente regional mide SLA, sentimiento y ortografía con un panel propio conectado a Mercately y un asistente de IA que paga él (`ASIS:4111`, `E-58:72`, `INV:136`). Un colaborador de Panamá montó un chatbot de producto («Vita») sobre Shopify con OpenAI y Vercel (`SC-08:246-247`).

### 2.3 Volúmenes (con sus inconsistencias)

| Dato | Valor | Fuente |
|---|---|---|
| Chats VE | «yo recibo como 6 mil mensual, o sea, global todo» | `E-16:136` |
| Chats VE (manual As-Is) | ~6.000/mes Cubitt **y** ~2.000/mes Casio, 6 asesores dedicados | `ASIS:18555` |
| Chats (caso de IA 68) | «~1.500 conversaciones al día y hasta 6.000 en promoción» | `CAS:5569` (caso 68), `INV:135` |
| Origen del «1.500» | Lo dijo el equipo consultor en la presentación a la Junta, no el cliente | `E-26:599` |
| Pedidos e-commerce VE | 120–150/día; 350/día en diciembre 2025; 150–200 envíos/día | `E-41:307`, `E-41:163` |
| Pedidos VE julio 2026 | 5.063 órdenes | `CAS:3738` (caso 35) |
| Cashea VE | ~3.000 pedidos/mes Cubitt, ~1.000 Casio | `E-16:126-127` |
| Garantías Panamá | 20–25 casos/día en Obarrio; ~30 con las tiendas | `E-64:83` |
| Tiempo de atención por chat | 7–10 min según la «normativa de calidad»; noviembre +33 %, diciembre +160 % | `E-41:277` |
| Equipo e-commerce VE | 11 personas: 6 de chat, 2 almacén, 2 logística, cajera | `E-16:130`, `E-16:139` |

⚠️ **El «1.500 al día» no se sostiene con la evidencia del cliente** (6.000–8.000 al mes ≈ 200–270 al día). No usarlo para dimensionar ni en una propuesta.

### 2.4 Tipos de consulta frecuentes

- **Estado del pedido:** «si estoy teniendo 130 órdenes, son 130 personas que escriben para saber sobre el pedido», aunque Cashea ya les confirmó (`F1:1965`, `ASIS:20170`).
- **Preventa:** disponibilidad, precio, forma de pago, Cashea (`F1:1468`, `ASIS:18555`).
- **Compra cerrada en el chat:** link de Cashea o pedido montado directo en Odoo (`E-16:64-66`).
- **Incidencias de entrega:** envío errado o incompleto, guía de MRW que no avanza, paquete abierto o perdido (`ASIS:20170`, `E-41:110`, `E-16:87-89`).
- **Garantía / soporte técnico:** «no enciende», defectos; se transfiere a soporte dentro de Mercately (`E-41:170-175`, `ASIS:20170`). Configuración, notificaciones, app, actualizaciones, correas, resistencia al agua (FAQ oficial en `MRP:141-163`, `GCC:121-220`).
- **Garantías internacionales:** clientes en tránsito (Tocumen) que reclaman desde Brasil, Argentina, Chile; compras en PA/CO reclamadas en VE (`ASIS:5269`, `E-58:136`).

No hay una distribución medida por intención en ningún documento.

### 2.5 Dolores detectados

1. **No existe el dato de estado del pedido en un solo sitio.** «No tengo en Odoo panel de despacho… a través de Odoo no puedo saber si algo salió», el asesor busca en el Excel de Cashea, el de guías y grupos de Lark (~1 h al día por asesor) (`E-16:146`, `ASIS:20170`, `INV:133`). El propio diagnóstico concluye que **la automatización no depende de la herramienta conversacional sino de exponer pedido, inventario y disponibilidad por API** (`F1:1972`).
2. **Saturación:** con una persona «o respondo chat o monto las órdenes»; se mandaba el link de la tienda y se perdían ventas (`E-16:132`, `E-16:136`, `F1:1965`).
3. **Validación de pagos manual en VE:** la gerente de Ventas Web entra al banco y confirma en un grupo de Lark «Confirmaciones», incluso domingos (`ASIS:18555`, `E-41:44`, `E-41:60`).
4. **Pedidos de Cashea «basura» en Odoo** (intentos y cancelados entran como pedido) (`E-41:198`).
5. **Sin KPIs ni reportería formal:** «Los KPI no existen en esta organización» (`E-58:192`); meta de tiempo de respuesta solo grupal (`E-41:261`); reporte informal en Lark (`E-41:257`).
6. **Rotación de herramientas sin criterio de selección** (3 plataformas) (`F1:1832`).
7. **Garantías:** Colombia llegó a 30 días por caso (`E-58:214`); VE se queda sin stock para reemplazos (`E-58:128`); el servicio técnico de VE vivió en Syscore/NAV sin integración ni trazabilidad (`F1:1831`, `T07:23`); en VE un cambio toca cuatro sistemas (`BIT:364`).
8. **Reclamos de mercados sin operación** sin política de alcance; DHL desde Panamá (`F1:861`, `ASIS:5269`).
9. **Resistencia a la IA en el equipo de atención** (§5.1).

---

## 3. Odoo y Shopify

### 3.1 Instancias de Odoo (no es un multi-company regional único)

| País | Versión / host | Partner | Notas | Fuente |
|---|---|---|---|---|
| Panamá | **Odoo 16 Enterprise en Odoo.sh**, `kenextrading.odoo.com`; **multicompañía con 6 compañías** (Kenex Trading, Casiolandia, Basaidai, Distribuidora 7770, Inversiones Obarrio, Parw), todas en USD; 71 usuarios | Pragmatic/Pragma | Responsable funcional y técnica: Gerente Regional de Sistemas | `BLUE:160-187`, `BLUE:814-836`, `LARK:623` |
| Venezuela | **Odoo 17**, `rower.odoo.com`, en producción desde ene-2026 (incluida nómina); «implementación traumática» | Logiciel | Residuos de NAF; WMS de tablet «pegado» a Odoo; versión real (17 o 19) **por confirmar** | `LARK:624`, `F1:1810`, `F1:1824`, `DSIS:85`, `TEC:5103` |
| Colombia | Instancia propia (la primera, 2023) | Pragmatic | Recibe productos de Panamá con el módulo `kenex_sync_server` | `LARK:625`, `BLUE:557-559`, `T07:18` |
| EE. UU., CR, GT | Sin Odoo (QuickBooks / ERP propio / sistema del operador) | — | — | `F1:1810` |

- Son **tres instancias que no se hablan** entre sí (`DSIS:660`); se discute unificar (decisión 5) (`TEC:5105`).
- **Módulos en producción (PA):** sale, purchase, stock, account, **website_sale (integración Shopify)**, POS; CRM fuera de alcance del blueprint (`BLUE:138-152`, `BLUE:305-333`). Unas **143 personalizaciones** (`TEC:200`).
- **Integraciones PA:** Shopify (conector XML-RPC, tiempo real, unidireccional: pedidos, catálogo, inventario, clientes, precios), WMS/EBS por API REST, WebPOS (factura electrónica), Lark (notificaciones), ActiveCampaign, Invupos, Power BI (`BLUE:935-990`). Módulo propio `kenex_shopify_pos_wms` que identifica las órdenes de Shopify para el WMS (`BLUE:548-549`).
- **Flujo del pedido web PA:** Shopify → EBS/WMS → Odoo; factura sin intervención manual; «el patrón a replicar» (`F1:1848`, `SC-03:185-189`). Panamá además procesa pedidos de Shopify, WhatsApp y venta directa en el sistema de facturación (`LK/Panama/e-commerce/Manual de Procesos_ Pedidos E-Commerce Bodega Obarrio.pdf.txt:18`).
- **Flujo VE:** el pedido del chat se monta en Odoo, pasa a la tablet del almacén, luego factura; cada pedido lleva **origen por canal** (`E-16:66`, `E-16:72`). Cashea integrado a Odoo (llegan incluso los cancelados) (`E-41:198`). Shopify VE ↔ Odoo figura como integrado en el análisis de sistemas (`DSIS:87`, `E-07:170`), pero **no está verificado en documento técnico**.
- **Garantías y reparaciones en Odoo:** no hay módulo de reparaciones ni helpdesk documentado. La garantía se registra como **traslado** de bodega a bodega de garantía/desecho en Odoo + formulario en Lark + conciliación mensual (`E-58:48`, `F1:1831`, `SC-03:50`). El taller VE usa NAV + Syscore (APEX), no Odoo (`T07:23`). `helpdesk.ticket` existiría solo en Enterprise (`STACK:322`, `TEC:5103`).
- **Serialización:** no existía; entró en producción por la PMO (`E-58:166`); la decisión 16 recomienda serial o QR de fábrica en Cubitt (`TEC:5130`).
- **Soporte de versiones:** v16 y v17 fuera de soporte estándar; recargo del 25 % anual; API keys sin vencimiento en v16/17; tope de 1 llamada/s en la nube de Odoo salvo hosting dedicado (`R1:20-44`, `TEC:5103`).

### 3.2 Shopify: lo que se sabe y lo que no

- Webs confirmadas: PA (Casio, Cubitt), VE (Cubitt, Casio), CO, GT, US (§1.3).
- Desde el 1-ene-2026 no se pueden crear *custom apps* «legacy» desde el admin; se crean en el Dev Dashboard (`STACK:596`).
- Panamá usa «Live Chat / Shopify» como canal de soporte (`MRP:17`).
- **No se conocen** el plan de Shopify de cada tienda, si cada país tiene tienda propia o una tienda con mercados, ni quién es el dueño técnico de cada una.

---

## 4. Personas clave para customer service

(Nombres tal como aparecen; uso interno.)

| Persona | Rol relevante | Fuente |
|---|---|---|
| Patrick Corujo | Gerente regional de Customer Service / Postventa (corporativo), Panamá; aprueba cambios de garantía; dueño de Mercately | `F1:1122`, `MRP:32`, `E-41:255` |
| Jesús Arratia | Coordinador regional de soporte técnico; propuesto Postventa PA | `E-02:40`, `BIT:691` |
| Eloy Morcillo | Atención y garantías Panamá; carga casos en Lark | `F1:992`, `F1:1081`, `E-64:83` |
| «Rogmarc/Rockmar», «Aaron» | Soporte PA; aprobadores de cambios junto con Patrick | `MRP:19`, `MRP:29`, `MRP:32` |
| Reinaldo Méndez / Luis Peroza | Ventas e-commerce y corporativas Cubitt / Casio (PA) | `F1:993`, `E-02:36` |
| Jesmir Flores | Gerente de Ventas Web VE (webs, Cashea, MercadoLibre, WhatsApp, corporativo); usuaria avanzada de IA | `F1:1005`, `F1:1091`, `E-16` |
| Ricardo Castillo | Supervisor de operaciones e-commerce VE (valida pagos, mensajería) | `LK/Venezuela/e-commerce/Descripción de Cargo Supervisor de operaciones - Ricardo Castillo.docx.txt`, `E-41:44` |
| Jeyker («Jaker») Martínez | Monta todos los pedidos (Cashea) en Odoo, VE | `E-41:202`, `MAPA:1623` (10.7) |
| Asesores VE | Casio: Luis Soler, Kevin Padovani · Web Cubitt: Anllielys Vallinote, Keiver González · Cashea: Elillis López, Barbara Tovar | nombres de archivo en `LK/Venezuela/e-commerce/` |
| Alexandra Gil | Facturación ventas web VE | `LK/Venezuela/e-commerce/Descripción de cargo facturación - Alexandra Gil .docx.txt` |
| Juseth («Josep») González, Gilbert Vargas | Gerente y subgerente de Servicio Técnico VE (Casio para todos los países) | `F1:1096`, `F1:1145` |
| Johan Lucena, Gustavo Hernández, Jailis Medina | Soporte técnico Cubitt VE | `F1:1007`, `E-02:38` |
| Gabriel Otamendi, Valentina | Atención/soporte Colombia; Gabriel propuesto Postventa CO | `F1:1020`, `E-11:130`, `BIT:691` |
| Andrés Mendoza | CS de EE. UU. (freelance desde Venezuela) | `F1:1033` |
| Fabián Jaimes | Atención Ecuador | `F1:1049` |
| Isabella Roizental | Operación Kenex USA (listings, envíos, devoluciones) | `F1:1032`, `MAPA:1623` (10.5) |
| Mariela Castro | Gerente Regional de Sistemas (Odoo PA/VE/CO) | `BLUE:185-187`, `F1:1126` |
| César Rivodó | Seguridad/redes; credenciales | `F1:1071`, `LARK:671` |
| Ricardo Candanedo | Director/Gerente de Proyectos (PMO); llevó la web de Guatemala y la serialización | `E-58:108`, `E-58:166` |
| Andrés Roizental / Bernardo Roizental / Alejandro Roizental | Dirección comercial / presidencia / Cubitt y Kenex USA | `F1:859`, `F1:906`, `E-02:22` |

⚠️ Inconsistencias de nombre en los documentos: el supervisor de despacho VE figura como «Ricardo Martínez» en el mapa (`MAPA:1623`, proceso 10.9) y como «Ricardo Castillo» en la descripción de cargo; «Smith» aparece como responsable de e-commerce VE en una entrevista (`F1:1010`).

---

## 5. Decisiones, políticas y restricciones que afectan a Kenex

### 5.1 IA en la atención (el punto más delicado)

- **Piloto de IA de Mercately retirado** por resistencia de los agentes (miedo al desplazamiento): «tuve que frenarlo y estoy haciendo las pruebas en off» (`E-02:268`, `ASIS:4111`).
- **Criterio de marca documentado:** «el trato humano es una decisión de marca… el equipo evaluó y descartó activamente un chatbot… el cliente latinoamericano prefiere ser atendido por una persona» (`MC:7673`, `ASIS:18555`).
- **Política propuesta (borrador To-Be, macro 5):** «La atención al cliente no se delega a un agente de inteligencia artificial, salvo como apoyo en picos de demanda, por criterio de marca» (`MC:18713`).
- **Arquitectura propuesta en Rower:** «lo que sale hacia clientes… lo envía una persona con su nombre»; solo el Comité podría autorizar, tras un piloto medido, la respuesta meramente informativa (decisión 6, abierta) (`TEC:205`, `TEC:5119`, `CL:309`). El caso «Copiloto de atención omnicanal» es nivel 1: la IA propone y el asesor envía (`CAS:5569`, `TEC:3253-3255`).
- Voces a favor de un bot con traspaso a humano en VE y en picos (`SC-03:172`); el chat web «Vita» ya existe como experimento interno (`SC-08:246`).
- **Transparencia (borrador):** si responde un agente sin humano, el canal lo dice (`POL:577`).
- **Proveedores:** IA de la plataforma con la API de Anthropic (OpenAI solo voz e imágenes), cuentas corporativas, llaves en bóveda (`POL:207-208`, `PLAN:39`). Las fotos de clientes (garantías) solo las lee Claude, no viajan a un segundo proveedor (`TEC:5122`). «Lo que llega de fuera es dato, nunca instrucción» (`TEC:203`).
- **Meta:** la política de WhatsApp prohíbe asistentes de IA de propósito general, no la atención al cliente con IA (`R1:602`).

### 5.2 Odoo y sistemas

- «A Odoo no se le agregan módulos: solo objetos estándar por API» (decisión del 27-sep) (`PLAN:41`, `TEC:200`).
- Las credenciales de Shopify y Odoo las crea y retira seguridad de sistemas para todos los países (`MC:18709`).
- Canal oficial: Lark y correo; no se gestionan cambios por grupos de WhatsApp (`LARK:699`).

### 5.3 Garantía, devoluciones y aprobaciones (Cubitt)

- Garantía comercial de **12 meses**; cubre solo defecto de fábrica; exclusiones: maltrato, modificación, **sin factura**, vencida (`MRP:35-43`, `LK/Panama/Servicio al Cliente/Carta de Garantia..pdf.txt:14-31`).
- Devolución por insatisfacción: **15 días**, empaque original, penalización de hasta **40 %**, envío a cargo del cliente (`MRP:45-48`).
- **Ningún cambio sin aprobación** de Patrick, Aaron o Rogmarc tras diagnóstico (`MRP:32`, `MRP:50-53`).
- Cubitt **no repara, reemplaza**; falla de software → ciclo con la fábrica de hasta **7 días** (`MC:7671`, `MC:7678`, `E-02:164`).
- Casio: «los reclamos van donde los clientes compran… se atiende en local en todos los países»; tarjeta de garantía internacional; en VE «todo se repara» (`F1:1472`, `E-51:145`).
- Garantías de clientes que compraron en otro país se honran donde estén (`ASIS:5269`).
- Registro obligatorio en el formulario de Lark con serial, motivo, subcategoría, etc. (`MRP:100-118`).
- Escalamiento en tres niveles por color (rojo = gerente) en preparación (`E-64:78`).

### 5.4 Tono y comunicación

- Saludo y cierre obligatorios: «¡Buen día! Reciba un cordial saludo del Team Cubitt/Casio» … «¡Gracias por elegir a Cubitt!» (`MRP:128-134`, `GCC:13-16`, `GCC:63-68`).
- Personalización con el nombre del cliente; **«evita que las respuestas parezcan automatizadas; es esencial que el cliente perciba que está siendo atendido por una persona real»** (`GCC:21-25`, `MRP:129`).
- Disculpa institucional, frases cortas, sin tecnicismos, revisión ortográfica, informar tiempo estimado si se demora (`MRP:130-135`, `GCC:39-55`).
- Plantillas oficiales por canal (`MRP:136-140`, `GCC:81-120`). La guía se titula «Kenex/Rower» y separa Team Cubitt y Team Casio (`GCC:6`, `GCC:84-94`).

### 5.5 Horarios, monedas, idiomas y datos personales

- **Horario de soporte técnico (Panamá):** lunes a viernes, 8:00–17:00 (`MRP:59`, `LK/…/Carta de Garantia..pdf.txt:35-36`). VE: el equipo web no labora fines de semana (`E-41:60`). Corte de despacho same-day en Panamá ~14:00 (`SC-03:176`).
- **Monedas:** regla del proyecto «no existe cifra sin moneda y sin tasa fechada» (`CL:311`). PA en USD (`BLUE:814-836`); VE en bolívares y dólares con tasa BCV, IGTF, «Cuadro Multitasas» (`LARK:710`, `LARK:650`, `E-41:299`); pagos VE: pago móvil, tarjetas y débito inmediato con Banco Plaza, Cashea, Zelle (`E-41:322-324`, `LARK:719`).
- **Idiomas:** todo el material está en español; **no hay ninguna regla sobre inglés** para EE. UU.
- **Datos personales:** Panamá Ley 81/2019 (consentimiento trazable, brechas en 72 h, derecho a no ser objeto de decisiones solo automatizadas); Colombia Ley 1581/2012 (consentimiento expreso, RNBD ante la SIC, brechas 15 días hábiles); Venezuela sin ley ni autoridad (jurisprudencia); Costa Rica Ley 8968 (consentimiento expreso y escrito); Guatemala sin ley; Florida FIPA (`R3:42-84`, `R3:664-676`, `LARK:712`).
- **Reglas de material para cliente:** roles, no nombres; nada de pagos entre países, salarios ni nóminas paralelas; despersonalizar hallazgos (`PLAN:33-36`, `CL:336`).

### 5.6 Hechos técnicos ya investigados que condicionan el diseño

- **Mercately:** API REST con `api-key`; desde jul-2026 webhooks de clientes y órdenes, **no de mensajes**; conversaciones se leen cliente por cliente; no exporta conversaciones en bloque; su IA (MIA) no se integra con sistemas externos (`R1:531-560`, `STACK:636`).
- **Un número de WhatsApp tiene un solo proveedor de Cloud API a la vez**; opciones: seguir en Mercately, pedirle webhooks, o migrar números a la Cloud API directa (`STACK:637-642`, `TEC:5112`).
- **Números corporativos:** hoy cada vendedor usa su teléfono; recomendación: verificar el negocio en Meta y números por país a nombre de Kenex (`TEC:5113`).
- Precios de WhatsApp por plantilla; PA, VE, CR y GT en «Rest of Latin America», Colombia con tarifa propia; tarifas exactas no verificadas (`R1:562-600`).

---

## 6. Huecos: lo que no está y hay que preguntar

1. **Relación con el Proyecto Rower.** ¿Kenex es la implementación del «Copiloto de atención omnicanal» que la consultoría ya propuso (mismo stack, Haiku/Sonnet, nivel 1), o un producto separado? Quién es el dueño, quién lo contrata y si el comité de IA del cliente tiene que aprobarlo (`TEC:3253`, `CAS:5569`).
2. **Autonomía del agente:** decisión 6 abierta. ¿Quién del cliente (Junta, Andrés Roizental, Patrick) autoriza que el agente responda solo, y en qué intenciones (estado de pedido, disponibilidad, precio publicado)? Sin eso, el agente nace como copiloto.
3. **Mercately:** contrato, plan, vencimiento, propiedad de los números, si se reemplaza o se integra; si concede el evento de mensaje.
4. **Kommo:** cero menciones. ¿De dónde sale? ¿Hay intención de migrar a Kommo?
5. **Inventario de Shopify:** tiendas por marca y país, plan (¿Plus?), dueño técnico, si Shopify VE y CO están integrados con Odoo y cómo (conector, versión), uso de Shopify Inbox/Live Chat.
6. **Odoo:** versión real de VE (17 o 19), hosting de cada base, plan Custom (API externa), usuario de integración, edición Enterprise en VE/CO, acceso de prueba (`R1:701-721`, `TEC:5103`).
7. **Estado del pedido:** dónde vive la verdad del despacho en VE (Excel de guías, Lark, MRW/Zoom/Tealca/Yummy) y si los couriers tienen API (`LK/Venezuela/e-commerce/PROCESOS ACTIVOS .pdf.txt:11-30`).
8. **Volumen real por país y por intención** (chats/día, % estado de pedido vs garantía vs preventa); resolver la discrepancia 6.000/mes vs 1.500/día.
9. **Garantías:** dónde se consultará el estado de un caso (Lark Base, Google Sheets «Sistema RMA Cubitt», Syscore) (`LARK:641-649`); si hay serial por unidad.
10. **Instagram:** ¿pasa a Kenex o sigue en Mercadeo? ¿Qué cuentas por país?
11. **Chat web:** ¿reemplaza el Live Chat de Shopify o el chatbot «Vita»?
12. **Idioma inglés** para EE. UU. y si Kenex USA entra en alcance (sin Odoo).
13. **Horario objetivo** del agente (¿24/7?) frente al L-V 8-17 actual y fines de semana sin personal en VE.
14. **Avisos de privacidad y consentimiento** en los canales actuales (ninguno documentado); registro RNBD en Colombia.
15. **Pagos:** ¿el agente puede confirmar pagos? Hoy los valida una persona fuera del chat (VE) o Contabilidad (PA) (`ASIS:18555`).
16. **Costa Rica, Guatemala, Ecuador, RD:** si entran en Kenex y bajo qué marca/número.

---

## 7. Riesgos y flancos para Gabriel

1. **Choque directo con el criterio documentado del cliente.** Un «agente de IA que atiende» contradice el principio de marca del macro 11 (`MC:7673`), la política borrador (`MC:18713`), la guía de comunicación (`GCC:24-25`) y la arquitectura que el propio equipo consultor firmó (`TEC:205`). Si Kenex se vende como agente autónomo, el cliente puede leerlo como incoherencia. La salida limpia es la que ya está escrita: copiloto en nivel 1 con métrica de aciertos y subida de nivel por decisión del Comité.
2. **Resistencia del equipo:** el piloto anterior murió por miedo al desplazamiento (`E-02:268`). Conviene presentarlo como alivio de picos y de búsqueda de pedidos, no como reemplazo.
3. **«Venezuela primero» es el país con el dato más débil:** Odoo 17 recién implantado, sin panel de despacho, Cashea con pedidos basura, pagos validados a mano (`F1:1972`, `E-41:198`). Panamá tiene la cadena integrada (`F1:1848`) pero menos volumen de chat (`E-02:36`, `E-58:160`). El volumen está en VE; el dato limpio, en PA.
4. **Confidencialidad y propiedad:** el material es de una consultoría de UCAB Consultores, rotulado confidencial para el equipo consultor (`RM:5`, `CL:11`). Reutilizarlo en un producto de Boosty requiere el visto bueno de la PM y del cliente.
5. **Cifra sin sustento:** el «1.500 conversaciones al día» salió de la presentación del equipo consultor (`E-26:599`) y ya está en el caso 68; no repetirlo.
6. **Dependencia de terceros sin API:** Mercately sin webhook de mensajes, EBS sin API pública, Cashea solo con SDK de checkout (`R1:58-66`, `TEC:5114`).

---

## 8. Nota sobre secretos

`proyectorower/.env` contiene solo estas variables (valores no leídos): `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `ANTHROPIC_API_KEY`, `CLOUDFLARE_API_TOKEN`, `ROWER_CORREO`, `ROWER_CLAVE`, `AGENTE_ID`, `AGENTE_ENTORNO_ID`. Existe `proyectorower/scripts/.qa_creds` (no se abrió). Ninguna credencial de Shopify, Odoo, Mercately ni Meta en el material revisado.
