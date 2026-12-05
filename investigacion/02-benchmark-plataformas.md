# Kenex · Benchmark de plataformas de customer service / inbox omnicanal con agente de IA

**Fecha de corte:** 5-dic-2026 · **Alcance:** Respond.io, Chatwoot, Intercom (Fin), Gorgias, Zendesk, Trengo, Kommo, Leadsales, Callbell, Treble.ai, Wati, Tidio (Lyro), Freshchat + Crisp (añadida por su chat por link) · **Objetivo:** definir qué debe tener Kenex (WhatsApp Cloud API + Instagram directos, inbox compartido, agente Claude con traspaso a humanos, varias tiendas Shopify + Odoo, chat web compartible por URL).

## Cómo leer este documento

- Los **precios** se tomaron de la página oficial de cada proveedor el 5-dic-2026 (URL al lado de cada cifra). Si la página no publica el dato, lo decimos; no hay cifras estimadas.
- Las funciones vienen de documentación oficial cuando la hubo. Cuando la única fuente es un blog de un competidor (eesel, Macha, Ringly, Kayako, Featurebase, Hiver, etc.), se marca como **fuente secundaria**.
- "No verificado" significa que no encontramos fuente primaria en esta ronda; no significa que la función no exista.

---

## 0. Resumen ejecutivo

1. **El mercado se divide en tres familias:** (a) helpdesks globales con IA cobrada por resultado (Intercom, Zendesk, Gorgias, Freshchat); (b) plataformas de mensajería conversacional centradas en WhatsApp (Respond.io, Wati, Trengo, Treble, Callbell); (c) CRM de ventas por chat populares en LatAm (Kommo, Leadsales). Chatwoot es la referencia open source que cruza (a) y (b).
2. **Nadie trae Odoo nativo para que el agente de IA consulte pedidos.** Lo que existe son módulos de terceros en la tienda de Odoo que sincronizan contactos con Chatwoot o Respond.io, o flujos por Zapier/Make ([Odoo Apps: chatwoot_base](https://apps.odoo.com/apps/modules/19.0/chatwoot_base), [Odoo Apps: respond.io](https://apps.odoo.com/apps/modules/19.0/ywt_odoo_respondio_chat_integration), [Zapier Odoo + respond.io](https://zapier.com/apps/odoo/integrations/respondio)). Ese hueco es el diferenciador más claro de Kenex.
3. **La referencia en Shopify es Gorgias:** pedidos, gasto total y etiquetas en el sidebar, con cancelar, reembolsar (total o parcial), duplicar y editar dirección desde el ticket o desde macros. Su propia documentación admite fallas cuando un cliente existe en **más de una tienda** ([Gorgias docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)). Para Kenex, con varias tiendas por cliente, eso es una oportunidad.
4. **El modelo de cobro de IA es la queja número uno:** pago por resolución o resultado (Intercom USD 0,99, Zendesk USD 1,50–2,00, Gorgias USD 0,90–1,00 + ticket), créditos (Respond.io, Kommo, Wati, Chatwoot) o recargo por conversación (Trengo €0,25–0,30). Las reseñas hablan de facturas impredecibles y cobros por resoluciones "asumidas".
5. **El chat compartible por URL no es estándar.** Lo tienen Crisp, LiveChat y Tawk.to. Zendesk solo lo tiene en su widget Classic, y Tidio no lo documenta. Ninguno lo trata como una "captura de lead con atribución que cae al inbox": el patrón está libre.
6. **Contexto Meta que cambia el caso de negocio (verificado en la documentación de Meta):**
   - Desde el **1-oct-2026**, Meta cobra los mensajes de servicio después de **1.000 gratis al mes por número**, y cobra los de utilidad aunque se envíen dentro de la ventana de atención ([Meta pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)).
   - Desde el **15-ene-2026**, WhatsApp prohíbe los asistentes de IA de propósito general. Los bots de atención al cliente siguen permitidos ([TechCrunch](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/)).
   - Desde el **3-jun-2026**, Meta ofrece **Meta Business Agent**, gratis por ahora, para WhatsApp, Instagram y Messenger ([Meta Newsroom](https://about.fb.com/news/2026/06/meta-business-agent/)). Es competencia directa en el segmento pyme.

---

## 1. Contexto de plataforma (Meta) que condiciona el diseño de Kenex

| Tema | Qué dice la fuente | Implicación para Kenex | Fuente |
|---|---|---|---|
| Precio WhatsApp desde 1-oct-2026 | Todos los mensajes que envía la empresa se cobran por mensaje entregado. Cada número tiene 1.000 mensajes de servicio gratis al mes y Meta cobra desde el 1.001. Los de utilidad dentro de la ventana de atención se cobran (fueron gratis del 1-jul-2025 al 1-oct-2026). Los mensajes que envía el usuario no se cobran. | Kenex debe medir el costo Meta por conversación y por categoría. Para clientes con mucho volumen, un agente de IA que contesta en varios mensajes cortos cuesta más que uno que contesta en uno. | [developers.facebook.com/.../whatsapp/pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) |
| Meta Business Agent (categoría de mensaje) | Categoría introducida el 1-jul-2026. Se cobra por token: USD 2,00 por millón de tokens. | Es el agente propio de Meta. Kenex no usa esa categoría (usa Claude), pero el cliente comparará precios. | Misma fuente |
| Política "AI Providers" | Vigente desde el 16-feb-2026 (actualizada el 12-may-2026). Las actualizaciones del 1-oct-2026 sobre mensajes de servicio "do not apply to AI Providers". | Hay que confirmar que Kenex (un negocio que usa IA para su propia atención) **no** queda clasificado como "AI Provider". Está pendiente leer el texto completo de la política. | [AI Providers pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers) |
| Prohibición de chatbots de propósito general (15-ene-2026) | Se prohíben los asistentes generales. La IA usada en la atención al cliente de una empresa sigue permitida. Meta se reserva la discreción de calificar. | El agente de Kenex debe estar **acotado al negocio**, con guardrails de tema y una negativa explícita a funcionar como asistente general. | [TechCrunch](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/), [respond.io blog](https://respond.io/blog/whatsapp-chatbot-policy-2026) |
| Meta Business Agent (producto) | Lanzado el 3-jun-2026. Responde preguntas, recomienda productos, agenda citas, califica leads y traspasa a una persona. Gratis por ahora, con suscripción de pago anunciada. | Es el competidor "gratis" contra el que se comparará a Kenex. El diferencial tiene que estar en integración profunda (Odoo, multi-tienda), en el control y en un inbox de equipo. | [Meta Newsroom](https://about.fb.com/news/2026/06/meta-business-agent/), [TechCrunch](https://www.techcrunch.com/2026/06/03/metas-ai-agent-for-whatsapp-business-is-now-available-globally/) |
| Instagram: ventana de mensajería | Ventana estándar de 24 h. Con la etiqueta `human_agent` un humano puede responder hasta 7 días después del último mensaje del usuario. Toda app de mensajería de IG **debe tener ruta de escalamiento a humano**. | El traspaso a humano es un requisito de Meta, no un extra. El inbox debe mostrar la ventana restante por canal y usar `human_agent` solo en respuestas humanas. | [Instagram Messaging API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api), [Política Messenger/IG](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview) |
| Instagram: anuncios Click-to-Direct | La ventana puede extenderse hasta 7 días si la conversación nace de un anuncio. | Hay que guardar el origen (anuncio o no) en la conversación para calcular bien la ventana. | [Messenger changelog](https://developers.facebook.com/documentation/business-messaging/messenger-platform/changelog) |
| App Review | Chatwoot documenta que en las instalaciones self-hosted el permiso HUMAN_AGENT requiere pasar App Review. | Kenex necesita su propia app de Meta con App Review para los permisos de IG y WhatsApp. Hay que calcular el tiempo de calendario. | [Chatwoot: Instagram app review](https://developers.chatwoot.com/self-hosted/instagram-app-review) |

---

## 2. Fichas por plataforma

### 2.1 Respond.io

- **Propuesta:** plataforma de conversación con clientes para ventas y soporte por mensajería, con fuerte foco en WhatsApp. Cobra por plan más contactos activos al mes (MAC).
- **Precios (5-dic-2026):**
  - Starter: USD 99/mes (USD 79 en anual), 5 usuarios, 5.000 créditos de IA.
  - Growth: USD 199 (USD 159 en anual), 10 usuarios, desde 1.000 MAC y 10.000 créditos.
  - Advanced: USD 349 (USD 279 en anual), 10 usuarios, 20.000 créditos y peticiones HTTP en Workflows.
  - Enterprise: a medida.
  - MAC extra: USD 12 por cada 100 (Growth) o USD 15 por cada 100 (Advanced). Créditos de IA extra: USD 15 por cada 1.000, con tope del 200 %. Las tarifas de WhatsApp no están incluidas: Meta las cobra por saldo prepagado ([respond.io/pricing](https://respond.io/pricing)).
- **Inbox:** asignación, cierre y reapertura (abrir una conversación cerrada crea una nueva). El snooze tiene prioridad sobre el autocierre, y los mensajes de IA o Workflows no reinician el temporizador de autocierre ([help: conversations](https://respond.io/help/workspace-settings/conversations.md), [help: assignment](https://respond.io/help/inbox/assigning-and-closing-a-conversation)). Permite fusionar contactos y conservar los canales de ambos perfiles ([blog merge](https://respond.io/blog/merge-contacts)). No verificamos round robin nativo con fuente primaria.
- **Agente IA:**
  - Las fuentes de conocimiento solo admiten páginas web y archivos estáticos. Hay una solicitud abierta para fuentes dinámicas ([roadmap](https://roadmap.respond.io/feature-request/p/ai-agent-make-http-calls)).
  - Acciones: asignar a agente, equipo u otro agente de IA, y la skill "Make HTTP requests" para llamar APIs externas, con máximo 10 acciones HTTP por agente ([help: HTTP requests](https://respond.io/help/ai-skills/ai-skill-make-http-requests.md), [help: AI agent actions](https://respond.io/help/ai-agent-actions)).
  - Se cobra en créditos de IA.
- **E-commerce/ERP:** la integración Shopify documentada es **vía Zapier** ([help Shopify vía Zapier](https://respond.io/help/zapier/e-commerce-integration-shopify)). Odoo solo vía Zapier, Make o un módulo de terceros.
- **Chat web:** widget por script y widget "omnicanal" que deja elegir canal, por ejemplo saltar a WhatsApp ([help widget](https://respond.io/help/website-chat-widget/website-chat-widget), [blog omnichannel widget](https://respond.io/blog/omnichannel-widget)).
- **Reportes:** reportes de conversaciones, contactos y equipo (no detallados en esta ronda).

### 2.2 Chatwoot (open source, referencia de modelo de datos)

- **Propuesta:** alternativa open source a Intercom y Zendesk. Se puede usar en la nube o self-hosted.
- **Licencia:** el núcleo es MIT. Todo lo que está en `enterprise/` usa una licencia comercial que exige suscripción para producción ([LICENSE](https://github.com/chatwoot/chatwoot/blob/develop/LICENSE), [enterprise/LICENSE](https://github.com/chatwoot/chatwoot/blob/develop/enterprise/LICENSE)). **Captain (IA), SLA, roles personalizados y límites de capacidad viven en `enterprise/`** ([enterprise/app/models](https://github.com/chatwoot/chatwoot/tree/develop/enterprise/app/models)).
- **Precios cloud (5-dic-2026, por agente al mes):**
  - Hacker: USD 0 (2 agentes, 500 conversaciones al mes).
  - Startups: USD 19 (300 créditos Captain).
  - Business: USD 39 (500 créditos, equipos, reglas de automatización).
  - Enterprise: USD 99 (800 créditos, SSO y logs de auditoría).
  - Créditos Captain extra: USD 20 por cada 1.000. La página de precios no publica el precio self-hosted ([chatwoot.com/pricing](https://www.chatwoot.com/pricing)).
- **Inbox:** estados `open / resolved / pending / snoozed`, prioridad `low / medium / high / urgent`, equipos, etiquetas, notas privadas (mensajes con `private = true`), @menciones, respuestas predefinidas (`short_code`), macros, reglas de automatización, round robin ([docs round robin](https://chatwoot.com/docs/product/inbox/routing-conversations-round-robin)), horario laboral por inbox, CSAT y políticas de SLA (enterprise).
- **Agente IA (Captain):**
  - Asistentes con documentos (que sincronizan enlaces externos), FAQ con embeddings, "escenarios" (instrucción más herramientas), guardrails y guías de respuesta.
  - **Custom tools** HTTP (GET/POST, plantilla de request y response, autenticación) y **servidores MCP**.
  - Las custom tools están en plan Business o superior, con timeout de 30 s y tope de 15 por cuenta ([help custom tools](https://chatwoot.com/hc/user-guide/articles/1775045339-v2-_-how-to-set-up-custom-tools-for-captain), [lesson AI actions](https://chatwoot.com/hc/user-guide/articles/1777328078-lesson-5-ai-actions)).
  - Traspaso: se asigna o desasigna el asistente desde el selector de asignado ([Captain intro](https://www.chatwoot.com/hc/user-guide/articles/1738101283-captain-_-introduction)).
- **E-commerce/ERP:** sin Shopify ni Odoo nativos con acciones (no verificado). Hay módulos de terceros para Odoo ([chatwoot_base](https://apps.odoo.com/apps/modules/19.0/chatwoot_base)).
- **Chat web:**
  - Widget con `website_token`, formulario previo al chat y **validación de identidad por HMAC**: se envía `identifier_hash = HMAC-SHA256(identifier)` con el secreto del inbox ([docs identity validation](https://www.chatwoot.com/docs/website-sdk/identity-validation)).
  - `continuity_via_email` para seguir la conversación por correo, `allowed_domains`, y `reset()` al cerrar sesión.
  - No verificamos un "link directo" oficial.
- **Detalle del modelo de datos:** sección 5.

### 2.3 Intercom (Fin)

- **Propuesta:** helpdesk con IA primero. Fin también se vende suelto sobre otros helpdesks.
- **Precios (5-dic-2026):**
  - Essential: USD 29 por asiento al mes (USD 19 para clientes nuevos). Advanced: USD 85. Expert: USD 132. La página muestra precios con pago anual.
  - **Fin: USD 0,99 por "outcome"**, cobrado como máximo una vez por conversación. No se cobra si Fin no puede responder o si el cliente pide un humano.
  - Usado sobre otro helpdesk, Fin exige un mínimo mensual (la FAQ pone de ejemplo 50 outcomes).
  - Copilot: USD 29 por agente al mes (anual) o USD 35 (mensual) ([intercom.com/pricing](https://www.intercom.com/pricing)).
  - La ayuda de Intercom cuenta como outcome cobrable el "Procedure handoff": Fin completa un procedimiento que termina en traspaso ([Fin pricing help](https://www.intercom.com/help/en/articles/8205718-fin-ai-agent-pricing)).
- **Inbox:**
  - Round robin (recomendado para ventas; no respeta límites de carga) y **balanced assignment** (solo en Expert). Este último prioriza primero lo marcado como prioritario, luego lo cercano a vencer SLA y luego lo de mayor espera ([round robin](https://www.intercom.com/help/en/articles/6512504-round-robin-deep-dive), [balanced](https://www.intercom.com/help/en/articles/6553774-balanced-assignment-deep-dive)).
  - Los SLA están en Expert. Tiene snooze y bandejas por equipo.
- **Agente IA:**
  - Procedures, guía de escalamiento y reglas ([escalation](https://www.intercom.com/help/en/articles/10589769-manage-fin-ai-agent-s-escalation-guidance-and-rules)).
  - Data connectors sin código hacia cualquier API.
  - **Fin for Ecommerce** con integración nativa con Shopify: catálogo, pedidos y suscripciones. Según la ayuda, la integración nativa es solo para Shopify y por ahora no cubre email, social, voz ni Slack ([Fin for ecommerce help](https://www.intercom.com/help/en/articles/14997821-fin-for-ecommerce-explained), [fin.ai ecommerce](https://fin.ai/en/solutions/ecommerce)).
- **Chat web:** Messenger con verificación de identidad. Intercom deprecó el `user_hash` (HMAC) y ahora recomienda **JWT con `user_id` obligatorio y expiración** ([migración a JWT](https://www.intercom.com/help/en/articles/10807823-migrating-from-identity-verification-to-messenger-security-with-jwts)). No verificamos un link compartible.
- **Reportes:** reportes prediseñados en Essential. El add-on "Pro" ofrece análisis de conversaciones desde USD 100 por workspace al mes ([pricing](https://www.intercom.com/pricing)).

### 2.4 Gorgias (referencia en Shopify)

- **Propuesta:** helpdesk de e-commerce para Shopify que cobra por ticket. Su agente de IA vende y atiende.
- **Precios (5-dic-2026, según el JSON-LD de la página):**

  | Plan | Precio/mes | Tickets incluidos | Extra por ticket | Interacciones IA incluidas |
  |---|---|---|---|---|
  | Starter | USD 10 | 50 | USD 0,40 | 30 |
  | Basic | USD 50 (anual) / 60 (mensual) | 300 | USD 0,40 | 30 |
  | Pro | USD 300 / 360 | 2.000 | USD 0,36 | 190 |
  | Advanced | USD 750 / 900 | 5.000 | USD 0,36 | 530 |

  - Agente de IA: USD 0,90 por interacción automatizada (anual) o USD 1,00 (mensual). La página también menciona USD 1,50 por interacción sobre lo incluido.
  - **La misma página trae un segundo bloque con precios distintos** (Basic USD 77, Pro USD 471, Advanced USD 1.227). Hay que confirmar con ventas ([gorgias.com/pricing](https://www.gorgias.com/pricing)).
- **Sidebar Shopify:**
  - Muestra historial de pedidos, gasto total del cliente (lifetime spend), etiquetas, estado de fulfillment y notas del pedido.
  - Desde el ticket permite **reembolsar y cancelar**, crear códigos de descuento de un solo uso y **editar la dirección de envío** ([docs Shopify](https://docs.gorgias.com/en-US/shopify-81814)).
  - Acciones disponibles en macros: cancelar el último pedido o uno específico, **duplicar** el último pedido, editar la dirección del último pedido, reembolso total, parcial o solo del envío. El modal de cancelación permite elegir cantidades, envío y monto personalizado.
  - Los borradores de pedido no se pueden editar en Gorgias.
  - **Las acciones pueden fallar si el cliente tiene perfil en más de una tienda conectada** ([docs acciones](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)).
  - Multitienda: cada tienda es una integración aparte. Los canales se asignan por tienda y se pueden filtrar vistas por tienda. Las notas no se sincronizan para clientes en varias tiendas ([docs Shopify](https://docs.gorgias.com/en-US/shopify-81814)).
- **Agente IA:**
  - Clasifica la intención y aplica una "skill" o su conocimiento: centro de ayuda, sitio web, productos, documentos y "guidance".
  - **Solo comparte datos del pedido después de verificar con quién habla.**
  - Acciones: cancelar, editar dirección, devoluciones y consultas a 3PL como ShipStation o ShipHero. Sin acciones configuradas no puede modificar pedidos.
  - Traspasa a humano por baja confianza, tema sensible, frustración del cliente o pedido explícito. **Deja de responder cuando un humano contesta.**
  - Canales: email, chat, SMS, IG, Messenger y WhatsApp ([AI Agent explained](https://docs.gorgias.com/en-US/ai-agent-101-497772)).
  - Para editar una dirección, verifica que el pedido no esté despachado y pide confirmación. No calcula el impacto en impuestos ni en envío, y **los cambios no llegan a 3PL ni a apps de fulfillment**. Se puede condicionar por antigüedad del pedido, por ejemplo menos de 2 h ([docs AI actions](https://docs.gorgias.com/en-US/ai-agent-action-cancel-an-order-in-shopify-757792)).

### 2.5 Zendesk

- **Propuesta:** suite de servicio empresarial con ticketing, mensajería, voz y agentes de IA.
- **Precios (5-dic-2026, por agente al mes, anual):**
  - Suite Team: USD 55, con 5 resoluciones automáticas por agente al mes.
  - Suite Professional: USD 115, con 10 resoluciones por agente.
  - Enterprise: a cotizar.
  - Resolución extra: USD 1,50 (comprometida) o USD 2,00 (pago por uso).
  - Copilot: USD 50 por agente al mes, en Professional o superior ([zendesk.com/pricing](https://www.zendesk.com/pricing/)).
- **Agente IA:** acciones sobre sistemas de negocio con un action builder que incluye Shopify (según la página de e-commerce de Zendesk) ([Zendesk e-commerce AI](https://www.zendesk.com/service/ai/top-ai-agent-tools-for-e-commerce/)). Fuentes secundarias señalan que la resolución se descuenta solo cuando un modelo verifica que se resolvió ([Hiver](https://hiverhq.com/blog/zendesk-ai-agents), fuente secundaria).
- **E-commerce:** la app oficial "Shopify for Zendesk" muestra pedidos en el sidebar. Cruza al solicitante por **email o teléfono** y permite **reembolsos y cancelaciones** desde el ticket ([Zendesk help Shopify](https://support.zendesk.com/hc/en-us/articles/4408837984026-Using-the-Shopify-integration-in-Support-and-Chat)).
- **Chat web:**
  - Autenticación por **JWT con external_id**. Al autenticarse, la conversación anónima previa **se fusiona** con la autenticada. Respeta `exp` y ofrece `logoutUser` ([help auth messaging](https://support.zendesk.com/hc/en-us/articles/4411666638746-Understanding-and-setting-up-end-user-authentication-for-messaging)).
  - El link directo a un chat en popout existe solo en el widget Classic ([help direct link](https://support.zendesk.com/hc/en-us/articles/4408845624602-Can-I-create-a-direct-link-to-a-live-chat-popout-window-instead-of-using-the-widget)).

### 2.6 Trengo

- **Propuesta:** bandeja omnicanal para pymes europeas, con un agente de IA para e-commerce que vende como "Dessa".
- **Precios (5-dic-2026, EUR):**
  - Base: €119 (anual) / €149 (mensual), 3 usuarios, 1.200 conversaciones al año.
  - Boost: €299 / €349, 10 usuarios, 6.000 conversaciones.
  - Pro: €499 / €599, 20 usuarios, 18.000 conversaciones.
  - **Recargo de IA:** €0,25 (anual) o €0,30 (mensual) por conversación de WhatsApp o SMS que atiende el agente de IA. Conversaciones extra: €15–18 por cada 100. Las acciones de IA vía API están disponibles en Boost y Pro ([trengo.com/pricing](https://trengo.com/pricing)).
- **Agente IA:** en "Capabilities" se agrega una acción de Shopify o WooCommerce para responder estado de pedido y envío, con reglas de traspaso que pasan el contexto completo ([help WISMO](https://help.trengo.com/article/automating-wismo-questions-with-ai-agent)). El inbox muestra el pedido junto a cada conversación ([Trengo e-commerce](https://trengo.com/industries/b2c-ecommerce)).
- **Inbox:** reglas de workflow para etiquetar y asignar ([Trengo e-commerce LP](https://trengo.com/lp/ai-in-ecommerce)).

### 2.7 Kommo (antes amoCRM)

- **Propuesta:** CRM de ventas por mensajería con pipeline, Salesbot y agente de IA. Muy usado en LatAm.
- **Precios (5-dic-2026):**
  - Base: USD 25 por usuario al mes, 750 créditos de IA por usuario.
  - Advanced: USD 35, 1.250 créditos, hasta 3 agentes de IA.
  - Pro: USD 45, 2.250 créditos, hasta 50 agentes de IA.
  - **Período mínimo de 6 meses, sin pago mensual** ([kommo.com/pricing](https://www.kommo.com/pricing/)).
- **Agente IA:**
  - Fuentes de conocimiento por URL, DOC, PDF o texto, más acciones.
  - El traspaso a humano es configurable: cuándo hacerse a un lado, qué mensaje enviar, si incluir un resumen, y frases gatillo como "hablar con una persona" o "reembolso" ([Kommo AI agent](https://support.kommo.com/docs/kommo-ai-agent), [AI agent assist](https://support.kommo.com/docs/ai-agent-assist), [fuentes](https://support.kommo.com/docs/add-and-manage-ai-knowledge-sources.md)).
  - La documentación de Kommo es contradictoria sobre si el agente es add-on o viene incluido en el plan.
- **E-commerce/ERP:** no verificado con fuente primaria en esta ronda.

### 2.8 Leadsales (México/LatAm)

- **Propuesta:** CRM por embudos para WhatsApp, Messenger, IG y TikTok (beta).
- **Precios (5-dic-2026):**
  - Básico: USD 97/mes (USD 77,60 en anual), 3 usuarios, WhatsApp por QR (no es la API oficial).
  - Profesional: USD 133 (USD 106,40 en anual), 4 usuarios, API oficial y USD 10 de saldo WA.
  - Avanzado: USD 247 (USD 197,60 en anual), 5 usuarios.
  - **Lead Agent** (agente de IA para WhatsApp): primer mes gratis; luego USD 87, 297 o 793 al mes según el nivel.
  - Incluye conexión MCP con Claude, ChatGPT y otros, y widget web "Leadclick" ([leadsales.io/precios](https://www.leadsales.io/precios)).
- **Nota:** el plan Básico conecta WhatsApp por QR, que no es la API oficial. Ese es un flanco de cumplimiento que Kenex evita al ir directo a la Cloud API.

### 2.9 Callbell (Italia/LatAm)

- **Propuesta:** chat multiagente para WhatsApp e IG con cobro por agente.
- **Precios (5-dic-2026, EUR, mensuales):**
  - Multi-agent chat: €14 por agente. Plus: €18 por agente (API, integraciones, analítica avanzada). Enterprise: desde 50 agentes.
  - Cada cuenta de WhatsApp, IG, etc. suma €20 al mes. El bot builder avanzado cuesta €59 al mes. Campañas WhatsApp: €0,02 por contacto.
  - La integración con ChatGPT solo está en Enterprise.
  - **El ejemplo de la calculadora de la página no cuadra** (muestra €62 donde la suma da €133) ([callbell.eu/en/pricing](https://www.callbell.eu/en/pricing/)).
- **Agente IA:** la página no publica precio. Shopify no aparece en la página de precios.

### 2.10 Treble.ai (LatAm)

- **Propuesta:** BSP oficial de WhatsApp con chatbots (builder de arrastrar y soltar), campañas masivas segmentadas, agente de IA (FAQ desde base de conocimiento, calificación de leads, resumen y "Treble Boost" para redactar) y bandeja multiagente con traspaso desde la automatización ([treble.ai](https://treble.ai)).
- **Integraciones:** HubSpot y Salesforce nativas; Zoho, Google Sheets y API. **Su FAQ dice que por ahora no incluye Instagram** ([treble.ai](https://treble.ai)).
- **Precios:** **no publica precios**; hay que pedir demo ([treble.ai](https://treble.ai); confirmado por [hackceleration](https://hackceleration.com/es/labs/treble-precio), fuente secundaria).

### 2.11 Wati

- **Propuesta:** plataforma de WhatsApp para pymes, con el agente de IA "Astra".
- **Precios (5-dic-2026, pago anual):**
  - Growth: USD 59, 3 usuarios, 1 agente Astra, 2.000 créditos.
  - Pro: USD 119, 5 usuarios, 2 agentes, 5.000 créditos, usuario extra USD 39.
  - Business: USD 279, agentes ilimitados, 20.000 créditos, usuario extra USD 89.
  - Créditos extra: USD 30 al mes por bloque. Integración Shopify: USD 4,99 al mes. Número de WhatsApp adicional: USD 29 al mes ([wati.io/pricing](https://www.wati.io/pricing/)).
- **Agente IA:** traspaso a humano o equipo en el Team Inbox con historial sincronizado. Conectar Astra al inbox requiere el plan Pro o Business ([support Wati](https://support.wati.io/en/articles/13193160)). No verificamos acciones nativas sobre pedidos de Shopify.

### 2.12 Tidio (Lyro)

- **Propuesta:** chat y agente de IA para pymes y e-commerce.
- **Precios (5-dic-2026):**
  - Starter: USD 33 al mes, 50 conversaciones (IA y humanas), 3 Smart Actions y 3 herramientas MCP.
  - Growth: desde USD 63, de 50 a 1.000 conversaciones.
  - Plus: desde USD 300 más uso.
  - Premium: a cotizar, con "50 % de resolución garantizada" y **pago por resolución por acuerdo**.
  - **Lyro y los humanos comparten la misma cuota de conversaciones.** La página no publica precio unitario de Lyro ([tidio.com/pricing](https://www.tidio.com/pricing/)).
- **Agente IA:**
  - La acción "Get order status from Shopify" está disponible incluso en el plan gratis. **Verifica al cliente con email y número de pedido** (opcionalmente código postal o teléfono) antes de dar datos ([Tidio Shopify order status](https://www.tidio.com/integrations/get-order-status-from-shopify/)).
  - Smart Actions para datos externos ([Lyro Actions](https://help.tidio.com/hc/en-us/articles/20344365583132-Lyro-Actions)).
  - Reglas de traspaso por defecto y personalizadas ([help handoff](https://help.tidio.com/hc/en-us/articles/23091021128732)).
- **Chat web:** el widget se abre desde un botón o un link **dentro del sitio** ([help](https://help.tidio.com/hc/en-us/articles/5464856955932-Opening-the-Chat-Widget-from-a-custom-button-or-a-link)). No encontramos un link de chat independiente del sitio.

### 2.13 Freshchat (Freshworks)

- **Propuesta:** mensajería omnicanal con Freddy AI.
- **Precios (5-dic-2026, por agente al mes, anual):**
  - Free: hasta 10 agentes. Growth: USD 19. Pro: USD 49. Enterprise: USD 79.
  - **Freddy AI Agent: 500 sesiones gratis una sola vez por cuenta; luego USD 49 por cada 100 sesiones.**
  - Copilot: USD 29 por agente al mes (Pro y Enterprise).
  - Varias políticas de SLA y ruteo inteligente desde Pro; ruteo por habilidades en Enterprise ([freshworks.com/live-chat-software/pricing](https://www.freshworks.com/live-chat-software/pricing/)).
- **E-commerce:** app gratuita "Shopify for AI Agents" con acciones de detalle de pedido, reembolsos y cancelaciones ([Freshworks marketplace](https://www.freshworks.com/apps/shopify_for_ai_agents/)). Freshworks afirma que el agente procesa reembolsos y actualiza pedidos conectado a sistemas de backend ([Freddy AI Agent](https://www.freshworks.com/freshdesk/omni/freddy-ai-agent/)).

### 2.14 Crisp (añadida: referencia de chat por link)

- **Por qué se incluye:** documenta un **link directo al chat** con el patrón `https://go.crisp.chat/chat/embed/?website_id=…`. Acepta email, nickname y locale como parámetros de URL, sirve como `src` de un iframe para una página de soporte independiente, y advierte no poner datos sensibles en la URL ([Crisp help](https://help.crisp.chat/en/article/how-to-create-and-customize-a-direct-link-to-your-crisp-chatbox-174pche/), [Crisp iframe](https://help.crisp.chat/en/article/how-can-i-embed-the-crisp-chatbox-in-an-external-link-bkfh98)).
- LiveChat ([direct chat link](https://www.livechat.com/help/direct-chat-link/)) y Tawk.to ([Direct Chat Link](https://docs.tawk.help/article/direct-chat-link)) tienen lo mismo.
- Precios de Crisp: no verificados en esta ronda.

---

## 3. Tabla comparativa

Leyenda: ✔ documentado · ~ parcial, por add-on o de terceros · ✖ no lo ofrece según su propia fuente · ? no verificado.

| Plataforma | Foco | WA Cloud / IG / Web | Inbox: asignación auto · SLA · notas · snooze | Agente IA: acciones · traspaso | Cobro IA | Shopify | Odoo | Chat por link | Precio de entrada publicado (5-dic-2026) |
|---|---|---|---|---|---|---|---|---|---|
| Respond.io | Mensajería WA, ventas + soporte | ✔ / ✔ / ✔ | ? · ? · ✔ · ✔ | HTTP (máx. 10) · asigna a humano/equipo | Créditos (USD 15/1.000 extra) | ~ Zapier | ~ Zapier/Make/3.º | ~ widget multicanal | USD 79–99/mes, 5 usuarios ([fuente](https://respond.io/pricing)) |
| Chatwoot | Open source omnicanal | ✔ / ✔ / ✔ | ✔ RR · ✔ (ent.) · ✔ · ✔ | HTTP custom tools + MCP · por asignación | Créditos (USD 20/1.000) | ? | ~ módulos 3.º | ? | Cloud USD 0–99/agente ([fuente](https://www.chatwoot.com/pricing)) |
| Intercom Fin | Helpdesk IA-first | ? / ? / ✔ Messenger | ✔ RR y balanced (Expert) · ✔ Expert · ✔ · ✔ | Procedures + data connectors · reglas de escalamiento | **USD 0,99/outcome** | ✔ nativo (Fin for Ecommerce) | ~ data connector | ? | USD 29/asiento (19 nuevos) ([fuente](https://www.intercom.com/pricing)) |
| Gorgias | Helpdesk Shopify | ✔ / ✔ / ✔ | ? · ? · ✔ · ? | Cancelar, editar dirección, devoluciones, 3PL · para cuando el humano responde | USD 0,90–1,00/interacción + ticket | ✔✔ (multitienda con fallas) | ? | ? | USD 10–60/mes ([fuente](https://www.gorgias.com/pricing)) |
| Zendesk | Suite enterprise | ~ / ~ / ✔ | ✔ · ✔ · ✔ · ? | Action builder (incl. Shopify) | 5–10 incl./agente; USD 1,50–2,00 extra | ✔ app oficial (reembolso/cancelación) | ? | ~ solo Classic | USD 55/agente ([fuente](https://www.zendesk.com/pricing/)) |
| Trengo | Omnicanal pyme UE | ✔ / ✔ / ✔ | ✔ reglas · ? · ? · ? | Shopify/Woo WISMO + API actions | **€0,25–0,30/conv. IA** | ✔ | ? | ? | €119–149/mes ([fuente](https://trengo.com/pricing)) |
| Kommo | CRM ventas chat (LatAm) | ✔ / ✔ / ✔ | ? · ? · ? · ? | Fuentes + acciones · traspaso por frases | Créditos por usuario | ? | ? | ? | USD 25/usuario, **mín. 6 meses** ([fuente](https://www.kommo.com/pricing/)) |
| Leadsales | CRM embudos (MX) | ✔ (Pro+) / ✔ / ✔ Leadclick | ? | Lead Agent | USD 87–793/mes add-on | ? | ? | ? | USD 77,60–97/mes ([fuente](https://www.leadsales.io/precios)) |
| Callbell | Chat multiagente | ✔ / ✔ / ✔ (€20) | ? | ChatGPT solo Enterprise | No publicado | ✖ en precios | ? | ? | €14/agente + €20/canal ([fuente](https://www.callbell.eu/en/pricing/)) |
| Treble | BSP WhatsApp LatAm | ✔ / **✖** / ? | Bandeja multiagente | FAQ, calificación, resumen | No publicado | ? | ? | ? | **No publica** ([fuente](https://treble.ai)) |
| Wati | WhatsApp pyme | ✔ / ? / ? | ? | Astra · traspaso al Team Inbox | Créditos | ~ add-on USD 4,99 | ? | ? | USD 59/mes, 3 usuarios ([fuente](https://www.wati.io/pricing/)) |
| Tidio | Chat + IA pyme | ~ / ~ / ✔ | ? | Smart Actions + MCP; estado de pedido con verificación | Cuota compartida; por resolución en Premium | ✔ estado de pedido | ? | ✖ (solo dentro del sitio) | USD 33/mes ([fuente](https://www.tidio.com/pricing/)) |
| Freshchat | Mensajería Freshworks | ✔ / ✔ / ✔ | ✔ ruteo (Pro) · ✔ (Pro) · ? · ? | Acciones Shopify (app) | **USD 49/100 sesiones** | ✔ app | ? | ? | USD 19/agente ([fuente](https://www.freshworks.com/live-chat-software/pricing/)) |
| Crisp | Chat pyme | ? | ? | ? | ? | ? | ? | **✔** | No verificado |

**Lectura:** ninguna combina en el mismo producto (1) Odoo nativo para el agente, (2) Shopify multitienda bien resuelto por contacto, (3) chat por link con atribución de lead y (4) costo de IA predecible. Gorgias es lo más cercano en Shopify, pero no tiene Odoo, no es LatAm-first y cobra doble (ticket más interacción).

---

## 4. Funciones priorizadas para Kenex

Criterio: v1 incluye lo que un cliente exige para apagar su herramienta actual (Kommo u otra) sin perder operación, más lo que Meta exige. v2 incluye lo que sube la retención y el ticket. Las diferenciadoras son las que justifican elegir Kenex frente a Meta Business Agent (gratis) o una herramienta conocida.

### 4.1 Must-have v1

| # | Función | Justificación (evidencia) |
|---|---|---|
| 1 | **Canales directos:** WhatsApp Cloud API (alta del número, plantillas, estados de entrega, medios) e Instagram (API con Instagram Login) | Es la premisa de Kenex. Evita el flanco de WhatsApp por QR que aún usa Leadsales Básico ([precios Leadsales](https://www.leadsales.io/precios)). |
| 2 | **Ventana de atención visible por conversación** (24 h WA; 24 h IG o 7 días con `human_agent`), con selector de plantilla aprobada cuando la ventana está cerrada | Es una regla de Meta ([IG API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api)). Chatwoot tiene un issue abierto porque permite escribir fuera de la ventana ([GitHub issues](https://github.com/chatwoot/chatwoot/issues)). |
| 3 | **Modelo de datos** cuenta → inbox (canal) → conversación → mensaje, con **contacto unificado** e identidades por canal (wa_id, IG id, email, teléfono, visitante web) y fusión de contactos | Es el patrón probado de Chatwoot (`contacts` + `contact_inboxes.source_id`) y de la fusión de Respond.io ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb), [respond.io merge](https://respond.io/blog/merge-contacts)). Sin él, el sidebar de pedidos no puede cruzar tiendas. |
| 4 | **Inbox compartido:** estados abierta, pendiente, pospuesta (snooze con fecha) y resuelta; asignación manual y **round robin con tope de carga**; equipos; etiquetas; prioridad; vistas "Mías / Sin asignar / Todas / IA" | Es el estándar del mercado (Chatwoot, Intercom). El tope de carga importa: el round robin de Intercom no lo respeta y por eso existe "balanced" ([Intercom](https://www.intercom.com/help/en/articles/6512504-round-robin-deep-dive)). |
| 5 | **Notas internas y @menciones** en el mismo hilo (fondo distinto) y **respuestas rápidas** con `/atajo` y variables ({nombre}, {pedido}) | Es estándar: `messages.private`, `mentions`, `canned_responses.short_code` en Chatwoot ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb)). |
| 6 | **Agente Claude acotado al negocio:** base de conocimiento (documentos, URLs, FAQ), instrucciones por inbox o marca, guardrails de tema, negativa a funcionar como asistente general | Lo exige la política de WhatsApp desde el 15-ene-2026 ([TechCrunch](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/)). |
| 7 | **Herramientas de solo lectura:** buscar pedido en N tiendas Shopify y en Odoo (estado, líneas, despacho, factura), estado de envío y stock | Es el caso WISMO, el que más resuelve la IA en e-commerce según Trengo y Gorgias ([Trengo WISMO](https://help.trengo.com/article/automating-wismo-questions-with-ai-agent)). Empezar en solo lectura baja el riesgo. |
| 8 | **Verificación de identidad antes de dar datos de un pedido** (teléfono de WhatsApp que coincide con el pedido, o email más número de pedido, o un código por WhatsApp o email) | Gorgias y Tidio solo comparten datos del pedido tras verificar ([Gorgias](https://docs.gorgias.com/en-US/ai-agent-101-497772), [Tidio](https://www.tidio.com/integrations/get-order-status-from-shopify/)). |
| 9 | **Traspaso a humano** por pedido explícito, baja confianza, tema sensible, frustración o fuera de alcance, con **resumen automático** como nota interna. **La IA se calla cuando el humano toma la conversación** y hay un botón "devolver a IA". | Meta exige ruta a humano en IG ([política](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview)). Gorgias y Kommo lo resuelven así ([Gorgias](https://docs.gorgias.com/en-US/ai-agent-101-497772), [Kommo](https://support.kommo.com/docs/ai-agent-assist)). |
| 10 | **Sidebar de contexto:** contacto, identidades, etiquetas, conversaciones previas y **pedidos agrupados por tienda + Odoo** | Es el patrón Gorgias y Zendesk ([Gorgias](https://docs.gorgias.com/en-US/shopify-81814), [Zendesk](https://support.zendesk.com/hc/en-us/articles/4408837984026-Using-the-Shopify-integration-in-Support-and-Chat)). |
| 11 | **Chat web por URL:** link público por inbox o campaña (`kenex.../c/{slug}?src=…`), página completa en móvil, formulario opcional (nombre más WhatsApp o email), token persistente en el navegador, y lead que entra al inbox con origen y UTM | Es el requisito de Gabriel. Crisp y LiveChat lo hacen, pero no como captura de lead ([Crisp](https://help.crisp.chat/en/article/how-to-create-and-customize-a-direct-link-to-your-crisp-chatbox-174pche/)). |
| 12 | **Identidad del visitante web firmada** (JWT con `external_id` y `exp`) cuando el link o widget se usa con sesión, y **fusión de la conversación anónima** al identificarse | Es el estándar actual: Zendesk JWT con fusión anónima→autenticada; Intercom pasó de HMAC a JWT ([Zendesk](https://support.zendesk.com/hc/en-us/articles/4411666638746-Understanding-and-setting-up-end-user-authentication-for-messaging), [Intercom](https://www.intercom.com/help/en/articles/10807823-migrating-from-identity-verification-to-messenger-security-with-jwts)). |
| 13 | **Métricas base:** volumen por canal, tiempo de primera respuesta, tiempo de resolución, % resuelto por IA, tasa de traspaso, carga por agente | "Lo que no se mide se convierte en entusiasmo tecnológico". Las columnas `first_reply_created_at` y `waiting_since` de Chatwoot muestran qué hay que guardar desde el día 1 ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb)). |
| 14 | **Medidor de costo por conversación:** mensajes Meta por categoría más tokens de Claude | Desde el 1-oct-2026, servicio (después de 1.000) y utilidad se cobran ([Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)). Además, el costo impredecible es la queja principal del mercado (sección 6). |
| 15 | **Roles** (admin, supervisor, agente), registro de auditoría y PWA con notificaciones | Hay quejas de notificaciones perdidas en Chatwoot ([AWS reviews](https://aws.amazon.com/marketplace/reviews/reviews-list/B09RQBNR3S?page=2)). Los equipos LatAm atienden desde el celular. |

### 4.2 v2

| Función | Justificación |
|---|---|
| **Acciones de escritura con aprobación humana:** cancelar, editar dirección (solo si el pedido no está despachado), reembolso total o parcial, reenvío, duplicar pedido, cupón. La IA propone y una persona aprueba con un clic. | Es el set de Gorgias ([docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)). Va en v2 porque es irreversible. Gorgias advierte que los cambios no llegan a 3PL ([docs](https://docs.gorgias.com/en-US/ai-agent-action-cancel-an-order-in-shopify-757792)); en Kenex se resuelve haciendo de Odoo la fuente de verdad. |
| **Políticas de SLA** (primera respuesta, siguiente respuesta, resolución, solo en horario laboral) con alertas | Es el modelo `sla_policies` de Chatwoot (enterprise) ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb)); SLA en Intercom Expert y Freshchat Pro. |
| **Reglas de automatización** evento → condiciones → acciones (asignar, etiquetar, cambiar estado o prioridad, nota privada, webhook) | Las acciones y condiciones de Chatwoot son una checklist directa ([automation_rule.rb](https://github.com/chatwoot/chatwoot/blob/develop/app/models/automation_rule.rb)). |
| **Macros** (varias acciones en un clic) | Gorgias combina macros con acciones de Shopify ([docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)). |
| **Campañas y broadcast WhatsApp** con plantillas y segmentos | Es la línea comercial fuerte de Treble, Wati y Leadsales. No es crítico para soporte. |
| **CSAT** post-resolución | Existe `csat_survey_responses` en Chatwoot. |
| **QA de IA:** marcar respuestas incorrectas y sugerir FAQs a partir de conversaciones reales | Chatwoot tiene `captain_message_reports` y `captain_faq_suggestions` ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb)); Wati recomienda revisar los traspasos cada semana ([Wati](https://support.wati.io/en/articles/13193160)). |
| **Copiloto para humanos:** borrador sugerido, resumen y traducción | Intercom, Zendesk y Freshchat lo cobran aparte (USD 29–50 por agente) ([Intercom](https://www.intercom.com/pricing), [Zendesk](https://www.zendesk.com/pricing/)). |
| Canales adicionales: Messenger, email, TikTok | Siguen la demanda. |
| API pública, webhooks y servidor MCP de Kenex | Leadsales ya ofrece MCP ([precios](https://www.leadsales.io/precios)). Chatwoot consume MCP en Captain. |

### 4.3 Diferenciadoras

1. **Odoo nativo para el agente y para el humano:** pedidos de venta, facturas, entregas, stock y saldo del cliente en el sidebar y como herramientas del agente. Nadie lo trae nativo (sección 0, punto 2).
2. **Shopify multitienda resuelto por contacto:** un cliente con pedidos en 3 tiendas ve una sola línea de tiempo, y cada acción indica explícitamente en qué tienda se ejecuta. Gorgias documenta fallas justo en este caso ([docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)).
3. **Chat por link como captura de lead con atribución:** cada link lleva fuente, campaña y vendedor. El lead aparece en el admin con su origen y se puede **continuar por WhatsApp** (botón "seguir por WhatsApp" que vincula identidades). El widget multicanal de Respond.io resuelve "elegir canal" ([blog](https://respond.io/blog/omnichannel-widget)), pero no la continuidad del mismo hilo.
4. **Costo predecible y transparente:** tarifa plana por inbox o por volumen, con el costo Meta y Claude mostrado tal cual, sin "outcomes asumidos". Responde a las quejas sobre Fin, Gorgias, Zendesk y Tidio (sección 6).
5. **Acciones con aprobación humana y trazabilidad completa:** cada respuesta de IA muestra fuentes y llamadas a herramientas, y cada acción irreversible exige aprobación. Encaja con "La IA propone, las personas deciden" y con la queja de que la IA "no siguió la lógica configurada" ([Shopify reviews Gorgias](https://apps.shopify.com/reviews/2024083)).
6. **Notas de voz transcritas** y respondidas por la IA. Kommo Pro lo lista como función ([precios](https://www.kommo.com/pricing/)). En LatAm la nota de voz es un patrón de uso dominante (observación de mercado, sin cifra).
7. **Español primero y operación LatAm:** soporte humano rápido y sin permanencias. Kommo exige 6 meses ([precios](https://www.kommo.com/pricing/)) y Kommo y Wati acumulan quejas de soporte (sección 6).

---

## 5. Modelo de datos de Chatwoot (estudiado) → propuesta para Kenex

Fuente: `db/schema.rb` versión `2026_11_25_100456` y los modelos `conversation.rb`, `message.rb`, `contact.rb` y `automation_rule.rb` del repositorio ([schema](https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb), [conversation.rb](https://github.com/chatwoot/chatwoot/blob/develop/app/models/conversation.rb), [message.rb](https://github.com/chatwoot/chatwoot/blob/develop/app/models/message.rb)).

### 5.1 Entidades clave de Chatwoot

| Tabla | Columnas relevantes | Lección para Kenex |
|---|---|---|
| `accounts` | name, locale, status, feature_flags, settings, limits, auto_resolve_duration | El tenant con banderas de función y límites. Equivale al `workspace` de Kenex (RLS por `workspace_id`). |
| `inboxes` | account_id, **channel_type + channel_id (polimórfico)**, enable_auto_assignment, auto_assignment_config, working_hours_enabled, out_of_office_message, timezone, csat_config, lock_to_single_conversation, allow_messages_after_resolved | El inbox es "un canal configurado". El polimorfismo permite tablas por canal. |
| `channel_whatsapp` | phone_number (único), provider, provider_config, business_management_token, message_templates, phone_number_health | Las plantillas y la salud del número se guardan en el canal. |
| `channel_instagram` | instagram_id (único), access_token, expires_at | El token expira y hay que refrescarlo. |
| `channel_web_widgets` | website_token, **hmac_token, hmac_mandatory**, pre_chat_form_enabled/options, **continuity_via_email**, allowed_domains, reply_time | Es el modelo para el chat por link de Kenex: token público, secreto de identidad, formulario previo y continuidad. |
| `channel_api` | identifier, hmac_token, webhook_url, secret | Es un canal genérico por API, útil para fuentes propias. |
| `contacts` | name, email, phone_number, **identifier**, custom_attributes, contact_type (`visitor / lead / customer`), blocked, company_id | El contacto es único por cuenta (email+cuenta e identifier+cuenta son únicos). |
| `contact_inboxes` | contact_id, inbox_id, **source_id** (id del contacto en el canal: wa_id, IG id, uuid del visitante), **pubsub_token**, hmac_verified | **Es la pieza clave:** la identidad por canal. Se reemplaza el pubsub_token por canales de Supabase Realtime. |
| `conversations` | display_id (numeración por cuenta), uuid, inbox_id, contact_id, contact_inbox_id, **status** (`open 0 / resolved 1 / pending 2 / snoozed 3`), **priority** (`low / medium / high / urgent`), assignee_id, **assignee_agent_bot_id + ai_assignee_type** (asignado a IA), team_id, **snoozed_until, waiting_since, first_reply_created_at**, sla_policy_id, campaign_id, custom_attributes, cached_label_list, last_activity_at | Separa "asignado a humano" de "asignado a IA", lo que permite medir. Guarda los tiempos para métricas sin recalcular. |
| `messages` | conversation_id, **message_type** (`incoming / outgoing / activity / template`), **content_type** (text, input_select, cards, form, input_csat…), **private** (nota interna), status (`sent / delivered / read / failed`), **source_id** (id externo de Meta), sender_type + sender_id (polimórfico: contacto, usuario o bot), content_attributes, external_source_ids, sentiment | Una sola tabla para mensajes, notas y eventos ("activity"). El `source_id` es imprescindible para idempotencia de webhooks y para cruzar los estados de entrega. |
| `teams`, `team_members`, `inbox_members` | allow_auto_assign | Quién puede ver y recibir cada inbox. |
| `labels` + `taggings` | title, color, show_on_sidebar | Etiquetas por cuenta aplicadas a conversaciones y contactos. |
| `canned_responses` | short_code, content | Respuestas rápidas. |
| `macros` | actions (jsonb), visibility | Secuencia de acciones con un clic. |
| `automation_rules` | event_name, conditions (jsonb), actions (jsonb), execution_delay (de 10 min a 30 días) | Condiciones: contenido, email, país, estado, tipo de mensaje, idioma, asignado, equipo, referer, ciudad, inbox, teléfono, prioridad, etiquetas, nota privada y condición evaluada por IA. Acciones: enviar mensaje, agregar o quitar etiqueta, email al equipo, asignar equipo o agente, quitar asignación, webhook, silenciar, adjunto, cambiar estado, resolver, abrir, pendiente, posponer, cambiar prioridad, enviar transcripción y agregar nota privada ([automation_rule.rb](https://github.com/chatwoot/chatwoot/blob/develop/app/models/automation_rule.rb)). |
| `assignment_policies` + `inbox_assignment_policies` | assignment_order, conversation_priority, **fair_distribution_limit / window**, exclude_older_than_hours | Round robin "justo" con tope por ventana de tiempo. |
| `agent_capacity_policies`, `inbox_capacity_limits` (enterprise) | — | Tope de conversaciones simultáneas por agente. |
| `sla_policies` + `applied_slas` (enterprise) | first_response, next_response y resolution_time thresholds, only_during_business_hours | Modelo de SLA. |
| `working_hours` | por inbox y día | Horario laboral para el mensaje de fuera de horario y para el SLA. |
| `mentions`, `conversation_participants`, `notes` (notas sobre el contacto) | — | Colaboración. |
| `csat_survey_responses` | rating, feedback, assigned_agent_id | Satisfacción del cliente. |
| `custom_attribute_definitions` | attribute_model (conversación o contacto), tipo, valores, regex | Campos personalizados sin migraciones. |
| `agent_bots`, `agent_bot_inboxes` | outgoing_url, bot_type, secret | Bot externo por webhook (camino alterno si el agente Claude vive aparte). |
| `captain_assistants` | config, response_guidelines, guardrails | Configuración del agente de IA. |
| `captain_documents`, `captain_assistant_responses` | contenido, sync_status, **embedding vector(1536)**, status | Base de conocimiento con FAQs vectorizadas y revisables. |
| `captain_scenarios` | title, instruction, **tools (jsonb)**, enabled | "Skills": instrucción más herramientas permitidas por escenario. |
| `captain_custom_tools` | http_method, endpoint_url, request/response_template, auth_type/config, param_schema | Herramienta HTTP declarativa. |
| `captain_mcp_servers`, `captain_mcp_tools` | url, auth, **approved_definition, approved_digest, review_state** | Las herramientas MCP **se aprueban por versión** (hash). Si la definición cambia, vuelve a revisión. Es una buena práctica de seguridad que conviene copiar. |
| `captain_message_reports`, `captain_faq_suggestions` | report_reason | Bucle de mejora de la IA. |

### 5.2 Propuesta de modelo Kenex (Postgres/Supabase)

Se toma el diseño de Chatwoot y se ajusta a los requisitos de Kenex. Es diseño propio, no copia de código.

```
workspaces(id, name, locale, timezone, settings, limits)
workspace_members(workspace_id, user_id, role[admin|supervisor|agent], max_concurrent)
teams(id, workspace_id, name, auto_assign) · team_members
inboxes(id, workspace_id, name, channel_type[whatsapp|instagram|webchat], channel_id,
        ai_agent_id NULL, auto_assign, assignment_policy, business_hours_id, out_of_office_msg)
channel_whatsapp(id, waba_id, phone_number_id, display_phone, token_ref(vault), templates_cache, quality)
channel_instagram(id, ig_user_id, token_ref(vault), token_expires_at)
channel_webchat(id, public_slug, signing_secret_ref, prechat_form, allowed_origins, continuity[email|whatsapp])
chat_links(id, inbox_id, slug, source, campaign, owner_user_id, utm jsonb, active)      -- links compartibles
contacts(id, workspace_id, name, email, phone_e164, type[visitor|lead|customer], attrs jsonb, merged_into)
contact_identities(id, contact_id, inbox_id, external_id /*wa_id, igsid, web uuid*/, verified_at, UNIQUE(inbox_id, external_id))
conversations(id, workspace_id, number, inbox_id, contact_id, identity_id,
        status[open|pending|snoozed|resolved], priority, snoozed_until,
        assignee_user_id, assignee_ai bool, team_id, chat_link_id NULL,
        window_expires_at, origin[organic|ad|link], first_reply_at, waiting_since, resolved_at, labels text[])
messages(id, conversation_id, direction[in|out|activity], kind[text|media|template|note|event],
        is_private, sender_type[contact|user|ai|system], sender_id, body, payload jsonb,
        external_id UNIQUE /*wamid / ig mid*/, delivery_status, meta_category, meta_billable, error)
ai_runs(id, conversation_id, message_id, model, input_tokens, output_tokens, cost_usd,
        tools_called jsonb, sources jsonb, outcome[answered|handoff|escalated|blocked], confidence)
ai_actions(id, ai_run_id, tool, target[shopify:{store}|odoo], payload, status[proposed|approved|rejected|executed|failed], approved_by)
commerce_connections(id, workspace_id, kind[shopify|odoo], label, base_url, creds_ref(vault), scopes)
contact_commerce_links(contact_id, connection_id, external_customer_id, matched_by[email|phone|manual])
labels · canned_responses(short_code, body, vars) · macros · automation_rules(event, conditions, actions)
sla_policies · business_hours · csat_responses · audit_log
```

Decisiones que este modelo fija:

- `assignee_ai` separado de `assignee_user_id` permite medir la tasa de resolución por IA.
- `ai_runs` guarda el costo y la trazabilidad de cada respuesta. Es la base del diferenciador de costo transparente.
- `ai_actions` con estado `proposed / approved` implementa "la IA propone, las personas deciden".
- `messages.external_id UNIQUE` da idempotencia ante webhooks duplicados de Meta.
- `meta_category / meta_billable` permiten calcular el costo de WhatsApp.
- `contact_commerce_links` cruza un contacto con N tiendas y con Odoo. Es lo que Gorgias no resuelve bien.

---

## 6. Patrones de UX del inbox que conviene adoptar

Se describe el patrón, no la marca ni los assets.

1. **Tres columnas:** a la izquierda la lista de conversaciones con filtros, en el centro el hilo y a la derecha el contexto del cliente. Más una barra mínima de navegación (inboxes, equipos, etiquetas y vistas guardadas, como `show_on_sidebar` en las etiquetas de Chatwoot).
2. **Pestañas de lista:** "Mías · Sin asignar · Todas" más una vista **"Atendidas por IA"** y otra **"Esperando humano"** (traspasos). Cada fila lleva ícono de canal, nombre, extracto, tiempo de espera, chip de prioridad, contador de SLA en ámbar o rojo, avatar del asignado (humano o IA) y no leídos.
3. **Compositor con dos modos:** "Responder" y "Nota interna". La nota interna lleva un fondo distinto e inconfundible, para que nunca se envíe al cliente por error. `/` abre las respuestas rápidas y `@` menciona a un compañero.
4. **Banner de ventana de Meta:** "Ventana abierta: quedan 3 h 12 min". Cuando se cierra, el compositor cambia a "Elegir plantilla aprobada" (en IG se ofrece `human_agent` hasta 7 días).
5. **Estados de IA en el hilo:** los mensajes enviados por la IA llevan un badge y un desplegable con "fuentes y herramientas usadas". Arriba del hilo hay un banner "La IA está atendiendo · [Tomar conversación]". Al traspasar se fija una **nota de resumen** al inicio.
6. **Sidebar de contexto con pedidos:**
   - tarjeta de contacto con identidades vinculadas (WA, IG, web, email);
   - bloque **"Pedidos"** agrupado por tienda (Shopify A, Shopify B) y por Odoo, con los últimos 3 expandibles: estado de pago y despacho, líneas, total, tracking y dirección;
   - en v2, botones de acción por pedido (cancelar, editar dirección, reembolso parcial, reenviar) que abren un **modal de confirmación** con cantidades y montos, como el patrón de Gorgias ([docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667));
   - debajo: gasto total, etiquetas, atributos, conversaciones anteriores y notas del contacto.
7. **Snooze con atajos:** "1 h · mañana 9 a. m. · lunes · fecha". La conversación reaparece sola. Al reaparecer, si el agente está ausente, se reasigna (es un problema reportado en la comunidad de Intercom: [community](https://community.intercom.com/helpdesk-9/handling-conversations-that-become-unsnoozed-while-a-teammate-is-out-of-office-14057)).
8. **Detección de colisión:** "Ana está viendo o escribiendo" en la conversación.
9. **Acciones masivas** en la lista (asignar, etiquetar, resolver) y **atajos de teclado** (J/K para navegar, E para resolver, R para responder, N para nota).
10. **Página de chat por link:** pantalla completa en móvil, encabezado con marca del cliente, formulario mínimo opcional, aviso de privacidad y botón "continuar por WhatsApp". En el admin, el lead llega con el chip "Link: {campaña}".
11. **Vista de costo por conversación** (solo supervisor): mensajes Meta por categoría y tokens de IA. Esto es una diferenciación, no un estándar del mercado.

---

## 7. Quejas frecuentes de usuarios (G2, Capterra, Trustpilot, Shopify App Store) y respuesta de Kenex

| # | Queja | Evidencia | Cómo la resuelve Kenex |
|---|---|---|---|
| 1 | **Costo de IA impredecible** (por resolución o interacción) | Reseñas de Fin en G2: "costs hard to predict at higher volumes"; resoluciones cobradas aunque el cliente abandonó frustrado, sin forma de disputarlas ([G2 Fin](https://www.g2.com/products/fin-by-intercom/reviews)). En Zendesk, el medidor por resolución es la principal fricción ([Richpanel](https://www.richpanel.com/learn/zendesk-review), secundaria). En Tidio, el precio es la queja más repetida en G2 ([G2 Tidio](https://www.g2.com/products/Tidio/reviews)). | Tarifa plana o costo transferido sin margen oculto, más un medidor de costo por conversación (`ai_runs`). Nada de cobrar resoluciones "asumidas". |
| 2 | **Doble cobro** ticket + automatización | Gorgias cobra ticket e interacción de IA en la misma conversación resuelta por IA ([Shopify reviews](https://apps.shopify.com/reviews/1883830), [Macha](https://www.getmacha.com/blog/gorgias-common-complaints-and-problems), secundaria). | Una sola unidad de cobro. |
| 3 | **Upsell constante** | "Nearly every feature is an upsell" ([G2 Fin](https://www.g2.com/products/fin-by-intercom/reviews)). | El copiloto, el sidebar de pedidos y las métricas entran en el plan base. |
| 4 | **Soporte lento o ineficaz** | Kommo: tema "slow and ineffective support" con 44 % de reseñas negativas sobre 81 en Capterra ([Capterra Kommo](https://www.capterra.com/p/120048/Kommo/reviews/)). Wati: G2 resume "poor customer support" ([G2 Wati](https://g2.com/products/wati/reviews?page=2)). | Soporte en español con SLA propio y acceso directo al equipo constructor. |
| 5 | **Desconexiones o mensajes que no se reflejan entre WhatsApp y la plataforma** | Kommo en G2: mensajes que no se espejan ([G2 Kommo](https://g2.com/products/kommo/reviews)). Chatwoot self-hosted: fallas de medios (error 131053) y retrasos de webhooks ([GitHub](https://github.com/orgs/chatwoot/discussions/13517)). | Conexión directa a la Cloud API, idempotencia por `external_id`, reintentos, **panel de salud del canal** (webhook, token, calidad del número) y alerta proactiva. |
| 6 | **Cancelación difícil y cobros después de cancelar** | Wati en Trustpilot: cobros durante más de un año tras cancelar, cancelación difícil, pago anual forzado ([Trustpilot Wati](https://www.trustpilot.com/review/wati.io?page=7)). | Baja autoservicio, mes a mes y sin permanencia mínima (Kommo exige 6 meses). |
| 7 | **Curva de aprendizaje y complejidad** | Zendesk: complejidad y configuración larga ([G2 Zendesk](https://g2.com/products/zendesk-for-customer-service-ac/reviews)). Respond.io y Kommo: "learning curve" ([G2 respond.io](https://www.g2.com/products/respond-io/reviews_and_filters), [G2 Kommo](https://g2.com/products/kommo/reviews)). | Onboarding guiado: conectar el número, conectar la tienda, subir FAQs y probar el agente en un "sandbox". Valores por defecto razonables. |
| 8 | **Integraciones a través de Zapier** (más costo y fragilidad) | Respond.io: Shopify documentado vía Zapier; Magento sin integración nativa ([help](https://respond.io/help/zapier/e-commerce-integration-shopify), [Capterra respond.io](https://www.capterra.com/p/179311/Rocketbots/reviews/)). | Shopify y Odoo nativos. |
| 9 | **Fallas con clientes en varias tiendas** | Gorgias: las acciones fallan si el cliente tiene perfil en más de una tienda, y las notas no se sincronizan ([docs](https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667)). | `contact_commerce_links`, con la tienda explícita en cada acción. |
| 10 | **La IA no respeta la lógica configurada o es imprecisa** | Reseña de Gorgias en la Shopify App Store: la IA dejó de editar o cancelar pedidos ([Shopify reviews](https://apps.shopify.com/reviews/2024083)). Precisión cuestionada ([Ringly](https://www.ringly.io/blog/gorgias-ai-customer-service-reviews), secundaria). | Herramientas deterministas (el modelo decide, la API ejecuta con validaciones de negocio), aprobación humana para escribir y trazabilidad por respuesta. |
| 11 | **Los cambios no llegan a logística** | Gorgias: la cancelación o el cambio de dirección no se propaga a 3PL ni a apps de fulfillment ([docs](https://docs.gorgias.com/en-US/ai-agent-action-cancel-an-order-in-shopify-757792)). | Cuando el cliente usa Odoo para inventario y entregas, la acción se ejecuta o valida también en Odoo. |
| 12 | **Notificaciones perdidas** | Chatwoot: "stopped notifying" ([AWS reviews](https://aws.amazon.com/marketplace/reviews/reviews-list/B09RQBNR3S?page=2)). | PWA con push y sonido, más una alerta de "conversación sin respuesta hace X min". |
| 13 | **Multiusuario limitado sobre un mismo número** | Callbell: una reseña cita la dificultad de tener 2 agentes simultáneos en el mismo número ([Capterra IT Callbell](https://www.capterra.it/software/180550/callbell)). | Es nativo con la Cloud API: N agentes por número. |
| 14 | **Seguridad de cuenta** | Wati en Trustpilot: un tercero envió más de 30.000 mensajes no solicitados desde una cuenta ([Trustpilot Wati](https://ca.trustpilot.com/review/wati.io)). | 2FA obligatorio para admins, límites de envío masivo, auditoría y tokens guardados en bóveda. |

Advertencia metodológica: las reseñas son muestras sesgadas (quien se queja escribe más). Las calificaciones globales siguen siendo altas: Fin ~4,5 en G2 ([G2](https://www.g2.com/products/fin-by-intercom/reviews)), Gorgias 4,6 en G2 y Capterra, Kommo 4,4 en Capterra. Las quejas sirven para detectar dolores, no para medir su prevalencia.

---

## 8. Flancos y decisiones abiertas para Gabriel

1. **Construir o hacer fork de Chatwoot.** El núcleo MIT de Chatwoot ya trae inbox, WhatsApp, IG, widget y automatizaciones. Pero Captain, SLA y capacidad son **licencia enterprise**, el stack es Rails/Vue (no Next.js + Supabase) y adoptarlo implica mantener un fork. Construir desde cero da control y encaja con el stack, pero el inbox estándar (sección 4.1) es mucho trabajo commodity. Conviene decidirlo antes de escribir código.
2. **Meta Business Agent es gratis por ahora.** Para una pyme con un solo número y sin Odoo ni varias tiendas, Kenex compite contra cero. El caso de Kenex es el cliente con varias tiendas, ERP y equipo humano.
3. **Costos Meta desde el 1-oct-2026:** servicio cobrado después de 1.000 al mes por número y utilidad cobrada dentro de la ventana. El modelo financiero de Kenex y de sus clientes debe incluirlo.
4. **Clasificación "AI Provider":** falta leer el texto completo de la política de Meta para descartar que Kenex quede en esa categoría ([AI Providers](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers)).
5. **Conectar el número de cada cliente "sin intermediarios"** exige que Boosty opere como proveedor tecnológico de Meta con app verificada, Embedded Signup y App Review para los permisos de WhatsApp e IG. Hay que confirmar los requisitos y el tiempo de calendario. Ese trámite es la ruta crítica de v1.
6. **Escritura sobre pedidos:** cancelar o reembolsar desde una conversación implica riesgo financiero y de fraude. Por eso va en v2 y siempre con aprobación humana.
7. **Precios de Gorgias y Callbell:** sus propias páginas traen cifras internamente inconsistentes. No conviene citarlos en material comercial sin confirmarlos.

---

## 9. Fuentes principales (consultadas el 5-dic-2026)

**Precios oficiales**
- https://respond.io/pricing
- https://www.chatwoot.com/pricing
- https://www.intercom.com/pricing · https://www.intercom.com/help/en/articles/8205718-fin-ai-agent-pricing
- https://www.gorgias.com/pricing
- https://www.zendesk.com/pricing/
- https://trengo.com/pricing
- https://www.kommo.com/pricing/
- https://www.leadsales.io/precios
- https://www.callbell.eu/en/pricing/
- https://treble.ai
- https://www.wati.io/pricing/
- https://www.tidio.com/pricing/
- https://www.freshworks.com/live-chat-software/pricing/

**Meta**
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api
- https://developers.facebook.com/docs/messenger-platform/policy/policy-overview
- https://about.fb.com/news/2026/06/meta-business-agent/
- https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/

**Chatwoot (código y documentación)**
- https://github.com/chatwoot/chatwoot/blob/develop/db/schema.rb
- https://github.com/chatwoot/chatwoot/blob/develop/app/models/conversation.rb
- https://github.com/chatwoot/chatwoot/blob/develop/app/models/message.rb
- https://github.com/chatwoot/chatwoot/blob/develop/app/models/automation_rule.rb
- https://github.com/chatwoot/chatwoot/blob/develop/LICENSE
- https://www.chatwoot.com/docs/website-sdk/identity-validation
- https://chatwoot.com/hc/user-guide/articles/1775045339-v2-_-how-to-set-up-custom-tools-for-captain

**Gorgias**
- https://docs.gorgias.com/en-US/shopify-81814
- https://docs.gorgias.com/en-US/shopify-and-recharge-actions-433667
- https://docs.gorgias.com/en-US/ai-agent-101-497772
- https://docs.gorgias.com/en-US/ai-agent-action-cancel-an-order-in-shopify-757792

**Zendesk**
- https://support.zendesk.com/hc/en-us/articles/4408837984026-Using-the-Shopify-integration-in-Support-and-Chat
- https://support.zendesk.com/hc/en-us/articles/4411666638746-Understanding-and-setting-up-end-user-authentication-for-messaging

**Intercom**
- https://www.intercom.com/help/en/articles/14997821-fin-for-ecommerce-explained
- https://www.intercom.com/help/en/articles/10807823-migrating-from-identity-verification-to-messenger-security-with-jwts
- https://www.intercom.com/help/en/articles/6553774-balanced-assignment-deep-dive

**Otras plataformas**
- https://respond.io/help/ai-skills/ai-skill-make-http-requests.md · https://respond.io/help/zapier/e-commerce-integration-shopify
- https://help.trengo.com/article/automating-wismo-questions-with-ai-agent
- https://support.kommo.com/docs/ai-agent-assist
- https://support.wati.io/en/articles/13193160
- https://www.tidio.com/integrations/get-order-status-from-shopify/
- https://www.freshworks.com/apps/shopify_for_ai_agents/
- https://help.crisp.chat/en/article/how-to-create-and-customize-a-direct-link-to-your-crisp-chatbox-174pche/
- Odoo Apps (conectores de terceros): https://apps.odoo.com/apps/modules/19.0/chatwoot_base · https://apps.odoo.com/apps/modules/19.0/ywt_odoo_respondio_chat_integration

**Reseñas:** enlaces de G2, Capterra, Trustpilot y Shopify App Store citados en la sección 7.
