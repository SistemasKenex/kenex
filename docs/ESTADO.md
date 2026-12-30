# Kenex Customer Service — estado y pendientes

Corte: 13-dic-2026, mediodía, Caracas. Migraciones aplicadas hasta **0570** (0440–0570 con `supa_sql.py`, fuera del registro de `migrate.py`: verificar por objetos). Producción = `main` (ver `/api/version`).
Este documento es el punto de partida de la próxima sesión. El detalle técnico vive en `docs/CONTRATO-DATOS.md`, `docs/CAMBIOS-CONTRATO.md`, `docs/MOTOR.md`, `docs/FX.md`, `web/README.md` y `kb/README.md`.

## 0. Cómo retomar (sesión nueva)

1. Leer primero «Para retomar (cierre del 13-dic, mediodía)», después «Para retomar (cierre del 11-dic, mañana)» y las tres secciones del 11-dic (0563–0565); luego «9-dic, tarde: reparto por alcance de cola…» (0527–0529, otra sesión), «Para retomar (cierre del 9-dic, 3 p. m.)», «Para retomar (cierre del 9-dic, 1:45 p. m.)» y «Para retomar (cierre del 9-dic, 6:30 a. m.)» justo debajo y después «Para retomar (cierre del 7-dic, 10:45 p. m.)»; luego este archivo (secciones 1 «Nuevo el 6-dic», 3 y 5) y `kb/REVISION-PENDIENTE.md` (decisiones de KB D7–D12).
2. `git pull` en `Kenex/`; `.env.local` está en la raíz de `Kenex/` (secretos, nunca imprimir). Verificar despliegue: `https://kenex.vercel.app/api/version`.
3. Probar a Nova en vivo: `node scripts/probar-nova.mjs .env.local "pregunta" ["otra"…]` (chat web cubitt-ve, etiqueta `test`, resuelve al final); capturas con Playwright en `web/tests/tutoriales/out/` (gitignored).
4. Odoo solo lectura: `python -I scripts/odoo_ro.py call <modelo> <método> '[args]' '{kwargs}'` (los args van en lista: un dominio es `'[[...]]'`). Shopify solo lectura: `python -I -X utf8 scripts/shopify_ro.py query CUBITT_VE|CASIO_VE archivo.graphql` (`first` ≤ 50).

### 30-dic: aviso «Saliste del reparto por inactividad» ya se puede cerrar con «×» y distingue usuarios sin colas (0621, PEN-15923) · APLICADA y desplegada el 30-dic

- **Causa (caso Reinaldo):** el banner fijo `.idle-banner` (`TeamPopups.tsx`) solo tenía el botón «Volver al reparto» (sin botón de cerrar `×`) y tragaba errores en silencio. Usuarios que no pertenecen a colas de reparto (como administradores de plataforma: Reinaldo, Mariela, Clara, Andrés) o asesores que todavía no querían volver al reparto quedaban con el aviso fijo bloqueando la pantalla.
- **0621 + `TeamPopups.tsx`:** `public.my_idle_mark()` incluye `in_queues` (si el usuario tiene colas activas en ese país). En `.idle-banner` se agregó botón cerrar (`×`) con estado de carga y toast de error: para usuarios sin colas muestra «Reasignación por inactividad» + «Entendido» / `×` (limpia la marca en BD); para asesores en colas permite cerrar el aviso localmente por `mark.id` sin devolverlos al reparto o pulsar «Volver al reparto».

### 30-dic: «Atascados por confirmar» ya no cuenta traslados en tránsito como stock disponible (0620, PEN-15903) · APLICADA el 30-dic

- **Causa (caso S83604 del 28-dic con CT-PWEP5 y SCU31670 del 30-dic con CT-PWPRO2-2):** `app.order_draft_shortage` comparaba `product_stock.forecast` (`virtual_available = on_hand + incoming - outgoing` en Odoo), que suma traslados entrantes en tránsito `(T.D)` que todavía no llegan a `(0114) ONLINE`. En Odoo, la columna `(E.D)` (`it_available_quantity`) que bloquea la confirmación es `on_hand - outgoing` (sin entrantes): el 28-dic `CT-PWEP5` tenía `(E.D) = -2`, pero un traslado de 80 uds creado el 27-dic (recibido el 29-dic) subía `forecast` a `+78` y ocultaba la orden de «Atascados por confirmar». Lo mismo ocurría en vivo con `SCU31670` (`CT-PWPRO2-2`: `on_hand = 0`, `outgoing = 0`, 4 en tránsito -> `forecast = 4`) y 42 SKUs del catálogo.
- **0620:** `app.order_draft_shortage` compara `coalesce(ps.on_hand - ps.outgoing, ps.forecast) < cantidad` (igual a `(E.D)` de Odoo; usa `forecast` solo como respaldo si `outgoing` es nulo). Al aplicar, `SCU31670` pasó de inmediato a «Atascados por confirmar» con `Falta CT-PWPRO2-2`.
- **Prueba:** `supabase/tests/0620_atascados_por_confirmar_sin_transito_test.sql` (rojo antes, verde con 0620) y `0606_pedidos_yucas_por_confirmar_test.sql`.

### 30-dic: Pedidos carga rápido para todos los perfiles, pestañas, búsquedas y orden por Lead (0619, PEN-15905) · APLICADA y desplegada el 30-dic

- **Causa (4–8 s y 3 errores por timeout de 8 s el 28-dic):**
  1. `warehouse_requests_select` (llamada al cargar `/pedidos` y cada 60 s vía `fetchOpenDeliveryChanges`) evaluaba `app.can_see_conversation(conversation_id)` por fila en su 3.ª rama, recalculando `app.my_scope()` y `app.my_queue_ids()` en cada fila de la otra marca: usuarios de una sola marca con `almacen.create` (ej. `kevin@cubittvenezuela.com`, `repuestos@casiovenezuela.com`, `ventainternet@casiolandia.com`) tardaban **4,8–5,3 s** en BD libre y llegaban al timeout de 8 s en hora pico, mientras el resto abría en milisegundos.
  2. `app.norm_text`, `app.unaccent_i` y `public.order_is_unready_quote` eran `LANGUAGE sql SET search_path = ''`, lo que impide el inlining en Postgres y obligaba a replanificar por cada fila.
  3. Las búsquedas en `orders_queue_page` mezclaban `OR` sin índices (`email`, `tracking_code`, dígitos de teléfono/cédula, `cashea_ref`, `dispatch_labels`) forzando escaneo completo de `order_queue` (~1,8–3,9 s en BD libre), y `product_search_codes` llamaba `app.norm_text` por cada variante (~330 ms).
  4. `orders_queue_summary` (#3 CPU de BD: 828 ms media, 7,9 s máx) evaluaba `service_only_orders()` 3 veces y `order_is_yuca()` hasta 4 veces por fila activa; ordenar pestañas grandes por `Lead` corría `order_queue_conversation()` 20k–26k veces.
  5. En `PedidosView.tsx`, el evento Realtime de `order_queue_meta` cada 60 s recargaba todas las pestañas abiertas (incluso ocultas) en el mismo milisegundo (estampida).
- **0619:** 6 índices de búsqueda creados `CONCURRENTLY` (`order_queue_email_trgm`, `order_queue_cashea_ref_idx`, `order_queue_tracking_trgm`, `order_queue_phone_digits_trgm`, `order_queue_vat_digits_idx`, `dispatch_labels_tracking_idx`); `warehouse_requests_select` pasa `(select app.my_scope())`, `(select auth.uid())`, `(select app.my_queue_ids())` una vez por consulta y `can_see_conversation_with`/`norm_text`/`unaccent_i`/`order_is_unready_quote` pasan a `plpgsql`; `orders_queue_page` usa `UNION` indexado para búsquedas, `order_queue_stage_idx` para pestañas acotadas y hash join set-based al ordenar por `Lead` en pestañas grandes; `product_search_orders` usa GIN para ≤ 40 SKUs y CTE materializado para búsquedas amplias; `orders_queue_summary` materializa `service_only_orders()` y calcula `order_is_yuca()` una vez por fila.
- **Web (`PedidosView.tsx`):** jitter aleatorio de 1–6 s en el refresco Realtime de `order_queue_meta` y pausa cuando la pestaña está oculta (`document.hidden`, recargando una vez al volver).
- **Medición en BD (paridad 100 % verificada antes/después + tests SQL 0583, 0586, 0588, 0596, 0606, 0614 en vivo):** `warehouse_requests` usuarios monomarca **5,3 s → 95 ms** (56×); búsqueda por ref (`S82492`, `276039279`) **3,0 s → 22–24 ms** (114–135×); por nombre (`maria`) **2,6 s → 80 ms** (33×); por producto (`aura` **2,3 s → 139 ms**, `correa` **2,0 s → 263 ms**); `yucas_almacen` **203 → 7 ms** (30×); `office_pickup` **212 → 15 ms** (14×); `sort=lead` en `all`/`shipped` **1,5 s → 412 ms / 1,25 s → 333 ms**; `orders_queue_summary` **74 → 22 ms**.

### 30-dic: Nova no pide confirmar ni cambiar colores tras una compra en Cashea (0618, PEN-15897) · APLICADA y desplegada el 30-dic

- **Causa (caso Pedro, 25-dic):** `motor_context` excluía `author_type = 'system'`, así que Nova nunca veía la plantilla «*Orden recibida* … Recibimos tu pedido Cashea 276039279» cuando el cliente respondió «Hola quiero escoger colores». Lo trató como venta nueva, agregó termos al carrito y luego pidió confirmar los colores de su compra y dijo haberlos anotado. Además `cambiar-pedido` (Cubitt) no aclaraba la excepción de Cashea y `ve-casio-pagos-y-compras/cashea` no mencionaba la política de color.
- **0618:** `motor_context` incluye avisos automáticos salientes (`kind = 'template'` y `csat`) y `turn.ts`/`prompt.ts` los pasan a `<historial>` como `[aviso automático enviado al cliente]` extrayendo el número de orden sin suprimir el primer saludo. Se actualizó la KB en vivo y en repo (`ve-cubitt-pagos/cashea-app-compra`, `ve-cubitt-pedidos/cambiar-pedido`, `ve-casio-pagos-y-compras/cashea`) y `ai_profiles.settings.kb_digest` (VE Cubitt y Casio).
- **Motor (prompt `2026-12-30.1` + `verify.ts`, `agent-turn` desplegada):** regla explícita en prompt y verificador determinista (`post_purchase_color_confirm`) que impide pedir confirmación de colores, decir que los anotó o sugerir cambio de color en compras ya realizadas.
- **Prueba:** `deno test -A _shared/agent/` (104/104) y prueba en vivo con `scripts/probar-nova.mjs`.

### 29-dic: «Yucas» pasa a llamarse «Atascados» en pantalla (0617) · APLICADA el 29-dic

- **Pedido (Gabriel):** cambiar la palabra en Pedidos. Se cambió también en la TV, el Excel, Analítica de almacén y Conexiones, para no tener dos nombres para lo mismo.
- **Solo cambia el texto.** Las reglas y los nombres internos (`order_is_yuca`, `yucas_draft`, `yucas_almacen`) siguen igual. En las notas anteriores de este archivo, «Yucas» = «Atascados».

### 28-dic: sección de Panamá abierta (0616) · APLICADA el 28-dic · WhatsApp SIN conectar

- **Plan, módulos y lo que falta:** `docs/PANAMA.md`. Conexión: `scripts/conectar_wa_panama.py` (bloqueada hasta que «Kenex OS Sync» tenga permiso sobre las dos cuentas).
- **0616:** embudos, colas, horario, etiquetas y dos bandejas `pending_setup` con Nova apagada; teléfonos +507 y documento de Panamá en la ficha. Venezuela no cambia.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0616_panama_seccion_test.sql` y `web/tests/unit/panama.test.ts`.

### 28-dic: los avisos de cancelación se cierran solos a las 24 h (0615) · APLICADA el 28-dic

- **Pedido (Gabriel):** cerrar solos los avisos «cancelado en Odoo — parar despacho» que almacén no cierra (caso S82492) y limpiar el atraso desde el 15-dic.
- **0615:** `kenex_meta.close_stale_cancellations()`, cada 10 minutos (`kenex-close-cancellations`). Cierra como «Ejecutada» y deja un evento «Cerrada automáticamente a las 24 h…». Uno verificado o reabierto a mano tiene 24 h más. Los escritos por una persona no se tocan.
- **No se cierra** si Cashea o Shopify cancelaron, Odoo mantiene el pedido y no ha salido: ese paquete todavía se puede despachar por error (14 el 28-dic, 13 «Listo para despachar»). Se cierra cuando se cancele en Odoo o salga.
- **Ojo en Analítica de almacén:** «ejecutadas» incluye estos cierres automáticos; para separarlos, usar el texto del evento.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0615_cierre_de_avisos_de_cancelacion_test.sql`.

### 28-dic: listas de «Sin despacho» y «En preparación» en la TV, y Yucas de Almacén a 72 h (0614) · APLICADA el 28-dic

- **Pedido (Gabriel):** en `/tv/almacen`, dos pestañas con los pedidos sin despacho y en preparación, de más a menos tiempo; y «Yucas de Almacén» a partir de 72 h en vez de 24.
- **0614:** `order_is_warehouse_yuca` pasa a 72 h para las dos etapas (tarjetas y pestañas de Pedidos, Excel y TV). `tv_almacen_feed` agrega `preparing_orders` y `confirmed_orders`, sin datos del cliente.
- **Las listas llevan la etapa completa** (7 días, con stock), también los que pasan de 72 h, en rojo; por eso su número es mayor que «Prep» y «Desp» del riel, que no cuentan las Yucas. «Entrega en Oficina» ya listos quedan fuera, como antes.
- **Enlaces directos por televisor:** `/tv/almacen?vista=sin-despacho` y `?vista=preparacion`.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0614_tv_listas_de_despacho_y_yucas_72h_test.sql`.
- **Abierto:** los pedidos con más de 7 días en la etapa (464 sin despacho y 7 en preparación el 28-dic) no salen en estas listas. Un pedido cancelado en Odoo (caso S82492) sale de las listas, pero su solicitud «cancelado — parar despacho» seguía en la TV hasta que almacén la cerrara: resuelto en la 0615.

### 26-dic: Nova indica la limpieza de los audífonos antes de pasar a una persona (0613) · APLICADA y desplegada el 26-dic

- **Pedido (Gabriel, con 3 hojas del fabricante):** si unos Power Buds, Earbuds Pro u Open Earbuds no cargan, no encienden o no suenan, Nova da los pasos para limpiar los contactos de carga antes de pasar el caso, aunque el cliente pida la garantía.
- **Regla (`earbudsCleaningDue`, prompt 2026-12-26.1):** una sola vez por conversación. Pasa directo a una persona si ya los limpió, siguen igual, están rotos o mojados, es un caso ya abierto, pide una persona o es mayorista. No aplica a los de diadema ni a los infantiles.
- **Conocimiento (0613):** sección `auriculares-limpieza-contactos` de `cubitt-soporte-tecnico` con una imagen por modelo (`kb/assets.json`); las hojas están en `kb/_fuentes/Limpieza de audífonos/`. Si el cliente dice el modelo, el motor adjunta la imagen aunque el modelo de IA la olvide.
- **Prueba:** `agent_test.ts` («earbuds that do not charge…») y en vivo con `scripts/probar-nova.mjs`.

### 26-dic: cerrar sin haber respondido y motivo de pérdida (0612) · APLICADA el 26-dic

- **Pedido (Gabriel):** si el último mensaje es del cliente y nadie le respondió, al cerrar debe salir «¿Seguro que deseas cerrar?», salvo que sea un «gracias» o una despedida. Y «Perdida» exige elegir el motivo; «Otro» lleva comentario.
- **0612:** `close_check(ids)` devuelve las conversaciones abiertas con mensajes sin responder. No cuentan una cortesía (`kenex_meta.is_courtesy`), un sticker, la nota de la encuesta ni lo que Nova leyó y decidió no contestar. Los avisos automáticos (asesor asignado, fuera de horario) no son una respuesta. Ante la duda, pregunta.
- **Es una confirmación, no un bloqueo:** `confirm_no_reply` deja una nota interna con el nombre del asesor y no se vuelve a preguntar por ese mensaje. Los cierres automáticos no cambian. Con los cierres a mano de 7 días habría preguntado en 134 de 2.897 (4,6 %).
- **Motivo:** `move_stage` rechaza `lost` sin motivo cuando la mueve una persona (`hint = 'reason_required'`). La pantalla ya no trae uno marcado (antes venía «Sin respuesta 48 h», 78 de las 118 perdidas de 14 días: ese dato no es confiable). «Otro: …» suma como «Otro» en Analítica y Etapas; el comentario queda en `stage_events.reason`.
- **Pantalla:** `CloseGuards.tsx` (chat, tablero y cierre en lote) y «No compró» en `WonOrderModal`. En lote se pueden dejar abiertas las que falta responder.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0612_cierre_sin_responder_y_motivo_test.sql` y `web/tests/unit/lostReason.test.ts`.

### 26-dic: en Ventas, «Ganada» pide la orden (0611) · APLICADA el 26-dic

- **Pedido (Gabriel):** todo lo ganado en Ventas debe tener su orden. De 1.814 ganadas a mano en 14 días, 1.266 no tenían.
- **0611:** `move_stage` rechaza una etapa `won` sin orden cuando la mueve una persona (`hint = 'order_required'`); `close_conversation` pasa por ahí. Cuentan las órdenes `manual` y `auto`; una `consulta` no es venta hasta que el asesor la asigna. Solo VE (las órdenes se buscan en su Odoo). Al sistema (`rule`, sin sesión) no se le pide.
- **Pantalla (`WonOrderModal`):** asignar la orden y seguir a «Ganada», o «No era una venta» y cerrarla en otro embudo. Sale en el chat y en el tablero de Etapas; el cierre en lote deja abiertas las que no tienen orden y dice cuántas.
- **Límite:** una orden que todavía no está en Odoo no se puede asignar; el caso queda abierto hasta que aparezca. Las ganadas anteriores no se tocaron.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0611_ganada_con_su_orden_test.sql` y `web/tests/unit/wonOrder.test.ts`.

### 26-dic: «Tu caso ya lo tiene…» solo sale si puede llegar (0610) · APLICADA el 26-dic

- **Causa:** `kenex_meta.notify_assignment` mandaba el aviso como texto aunque el último mensaje del cliente tuviera más de 24 h. WhatsApp lo rechaza (131047). El 26-dic, después del feriado, no llegó a 65 clientes y nadie lo supo.
- **0610:** fuera de la ventana no se envía; el asesor ve una nota interna que dice que hay que escribirle con plantilla. La nota lleva el mismo `payload.type`, así que sigue siendo un solo aviso por traspaso, y el caso sigue esperando al asesor.
- **Clientes afectados:** a los que seguían abiertos sin respuesta se les mandó la plantilla «general» con su motivo (`payload.notice = 'seguimiento_feriado'`, autor `system` para que el caso siga esperando al asesor).
- **Plantilla nueva `seguimiento_solicitud`** (Cubitt y Casio, de servicio): aprobada por Meta el 26-dic. Las de marketing («general», «hola_2») las rechaza Meta con 130472 a los números que tiene en un experimento; las de servicio no entran en él.
- **Prueba:** `scripts/sql_test.sh supabase/tests/0610_aviso_de_asesor_solo_si_puede_llegar_test.sql`.

### 24-dic: Consumo IA, Encuestas y Conexiones sin agotarse (0608, PEN-15889) · APLICADA el 24-dic

Aplicada con `supa_sql.py`, con el índice creado antes; el front (motivos de «No enviadas» en español, PEN-15892) va en `main`.

- **Causa:** las políticas de `ai_runs` y `csat_surveys` calculaban los permisos de la persona en cada fila. `integrations_overview` llamaba `order_is_yuca` en todos los pedidos (cada llamada copia el pedido entero), leía mensajes y envíos una vez por canal y 7 días de avisos de Meta para cifras de 24 h. La API corta a los 8 s. La prueba en vivo de Conexiones (`integrations-check`) llama a la misma función y fallaba igual.
- **0608:** los permisos se calculan una vez por consulta (`app.brand_scope()`, como en 0596) y Conexiones lee cada fuente una vez. Mismas filas y mismas cifras.
- **Medido en transacciones revertidas:** Consumo IA 0,7–1,7 s, Encuestas 0,1–0,2 s, respuestas 0,3–0,6 s, Conexiones 1,2 s (sin el índice nuevo).
- **Límite:** a quien ve una sola marca se le comprueba cada turno de Nova contra su conversación (1 s con 9.400 turnos en Casio); crecerá con el historial.

### 24-dic: Nova no manda a retirar pedidos de la web a Caracas Outlet (PEN-15887, 0609)

- **Causa:** la KB dice desde el 13-dic (0569) «lo más rápido es retirarlo en nuestra sede de Boleíta», sin la dirección. Nova lo ofrecía sin que se lo pidieran (315 respuestas en 4 días) y a veces lo completaba con la tienda «Caracas Outlet (Boleíta)», que es otra dirección (11 respuestas).
- **Regla:** los pedidos de la web van por delivery en Caracas o envío nacional. El retiro no se ofrece; si el cliente lo pide, es solo en la sede de Boleíta (Calle Miraima) y lo confirma un asesor (Gabriel, 13-dic). La app de Cashea conserva su retiro en esa sede. Caracas Outlet se da solo como tienda.
- **Dónde:** prompt `2026-12-24.1` y `_shared/agent/pickup.ts`, que revisa cada respuesta (`pickup_at_outlet`, `pickup_offered`): pide reescribirla y, si insiste, quita esas frases (`vigilante_fallback:pickup_stripped`) sin bloquear la respuesta.
- **KB (0609, APLICADA el 24-dic con `supa_sql.py`):** se quitó «lo más rápido es retirarlo» de `tiempo-entrega` (Cubitt) y `envio-web` (Casio). El texto anterior queda en `kb_section_versions`. `retiro-pedido-online` no cambia: responde cuando el cliente pide retirar.

### 23-dic: clientes de WhatsApp que ocultan su número (0607, PEN-15885) · APLICADA el 23-dic

Aplicada con `supa_sql.py`; desplegadas `meta-webhook`, `agent-turn`, `send-message`, `guardian` y `wa-templates`; front en `main`.

- **Causa:** con nombre de usuario de WhatsApp, Meta no manda `from` ni `wa_id`, solo `from_user_id` («VE.1579…», BSUID). El contacto se creaba con teléfono «+», la base lo rechazaba y el aviso se abandonaba tras 1 hora.
- **Solución (`_shared/wa_identity.ts`):** `contact_identities.external_id` es la dirección a la que se responde (el número si se conoce; si no, el BSUID) y `wa_user_id` guarda siempre el BSUID, así la persona sigue siendo un solo contacto si el número aparece o desaparece. Se envía con `recipient` al BSUID y con `to` al número. Un BSUID nunca se lee como teléfono (`waPhoneE164`): sus dígitos no son un número.
- **Plantillas:** en un chat de WhatsApp sin número visible se deja vacío el campo y la plantilla va a ese mismo chat.
- **Recuperados:** 34 mensajes de 7 personas (`scripts/recuperar_whatsapp_sin_numero.sql`), con su fecha real. `handled_by = 'human'` no calla a Nova hasta que la persona escribe: hace falta `ai_paused`. El aviso «Tu caso ya lo tiene…» y la encuesta se evitan con la nota privada `assignment_notice` y la encuesta `skipped`.
- **Sin probar en vivo:** una respuesta real a un BSUID; está hecha según la documentación de Meta y probada con un simulador. Revisar la primera que envíe un asesor.
- **Límite:** si el número ya era de otro contacto con su propio chat, los mensajes nuevos van a ese y el chat anterior no se une solo.

### 23-dic: Analítica carga cualquier período (0605, PEN-15882) y «Yucas por confirmar» (0606, PEN-15880) · APLICADAS el 23-dic

Aplicadas con `supa_sql.py`; el front de 0606 va en `main`.

- **0605, causa:** cada carga releía el historial de mensajes unas diez veces (sin índice por fecha) y repetía los indicadores para el período anterior. 7 días tardaban 8 s o más y 30 días, 38 s; la API corta a los 8 s.
- **0605, solución:** cinco índices y cuatro tablas en `kenex_meta.analytics_*` con lo que ya no cambia de cada conversación (primeras respuestas, esperas, horas, traspasos). `kenex_meta.analytics_refresh()` las pone al día cada 2 min (cron `kenex-analytics-refresh`). Lo que cambió después de guardarse se calcula al momento (`app.analytics_stale`), así que el informe nunca muestra datos viejos aunque el cron se pare; solo tardaría más. La definición es una sola (`kenex_meta.analytics_*_of`).
- **0605, medido por la API con un usuario real:** 7 días 2,6–3,4 s, 30 días 3,5 s, 90 días 9,8 s (`admin_analytics` admite 30 s). Mismos resultados que antes en 1, 7 y 30 días, comparados campo a campo en la misma foto de los datos.
- **0606:** los pedidos en borrador cuyo inventario pronosticado (`product_stock.forecast`) no cubre lo pedido salen de «Por confirmar» a una tarjeta y pestaña propias de Ventas, «Yucas por confirmar» (`yucas_draft`), con el producto que falta (`app.order_draft_shortage`). También en el Excel y en `/tv/pedidos`; la TV se lee sin sesión y solo dice «Falta inventario», sin códigos. «Yucas (sin stock)» sigue siendo solo de confirmados (0592, PEN-15843) y Almacén no cambia. Las pestañas siguen sumando los pendientes.
- **Ensayos:** crear índices o llaves foráneas sobre tablas vivas dentro de un ensayo revertido las bloquea hasta el final (23-dic: unos 20 s sin poder escribir). Quitarlos del ensayo y crear los índices antes, por partición y con `concurrently`.

### 23-dic: dos embudos de garantías, retail y al mayor (0603–0604, PEN-15838) · APLICADAS el 23-dic

Aplicadas con `supa_sql.py`, front en `main` y `agent-turn`, `admin-users` y `wa-templates` desplegados. Probado con Nova en vivo (dos chats de prueba) y con el caso 18235 en una transacción revertida.

- **Pedido (Andrés, 22-dic):** un embudo «Garantías al mayor» para Johan y uno «Garantías retail» para Jailis. Sustituye la separación por etiqueta de 0594.
- **Embudos:** `garantias` pasa a llamarse «Garantías retail» (mismos casos e historial) y nace `garantias_mayor`, «Garantías al mayor», con las mismas etapas y su cola «VE · Garantías al mayor». 0603 solo amplía las restricciones; 0604 hace el resto.
- **Nova** sigue conociendo un solo tema, `garantias`: `motor_context` se lo da así y `motor_save_turn` elige el embudo (`kenex_meta.warranty_funnel`: si dijo que es de al mayor o lleva la etiqueta «Al mayor»). También cuenta si pide una persona, sin que el motivo sea el reclamo. Repuestos y servicio siguen en retail. Lo que movió una persona no se cambia.
- **Etiqueta puesta a mano:** un caso retail que espera asesor pasa al embudo al mayor en el siguiente barrido (`route_wholesale_warranty`).
- **Equipo:** Johan Lucena solo «Garantías al mayor»; va siempre primero. Respaldo: Juseth Gonzalez y Javier Bellingham, y Gilbert Vargas para Casio (ya las recibía; Johan solo atiende Cubitt). Jailis Medina, Gustavo Hernandez y los tres de respaldo siguen en retail. Queda en `audit_log` con `source: 0604` y el alcance anterior.
- **Base de conocimiento:** sigue con cuatro temas (`KB_TOPICS`); garantías es uno solo.
- **Ensayos:** las pruebas con 0603 bloquean tablas vivas un instante; nunca correr dos a la vez.
- **Hallazgo aparte:** Analítica de 7 días fallaba por el límite de 8 s de la API; corregido en 0605.
- **Pendiente:** el prompt del asistente de administradores (`agents/asistente-kenex/system.md`) ya nombra las dos colas, pero falta subirlo con `scripts/asistente-setup.ts` (pide `ANTHROPIC_API_KEY`, que no está en `.env.local` de esta máquina).

### 23-dic: la sincronización de Pedidos volvía a agotarse por tiempo (0602, PEN-15874) · APLICADA el 23-dic

- **Qué pasaba:** `order_queue_sync_cashea` superaba por ratos los 8 s del rol de la API (22-dic desde las 21:54 UTC: 60 de 60 intentos fallidos entre las 22 y las 23; el 23-dic, 31 de 60 entre las 14 y las 15). Mientras falla no entran pedidos de Cashea que aún no están en Odoo ni cambia su estado; lo de Odoo sí entra.
- **Causa:** `cashea_order_dropped_by_api` buscaba, por cada orden sin refrescar, otra más vieja y refrescada. El índice de 0587 abarataba cada búsqueda, pero no evitaba repetirla: 1,8 millones de páginas por pasada cuando casi ninguna refrescada es más vieja. Varía según qué parte de los 15 días acaba de refrescar el barrido profundo.
- **0602:** la fecha de la orden refrescada más vieja se lee una vez por marca y se compara. Misma regla, mismos resultados. Se elimina `cashea_order_dropped_by_api`, que solo usaba la sincronización y estaba abierta a `anon`. También acelera «Devolver a la cola» (`orders_missing_reopen`).
- **Medido en transacciones revertidas:** 0,17 s con los datos reales y 0,9 s en el peor caso de la prueba.
- Aplicada con `supa_sql.py` (10:13, hora de Ecuador). En 30 minutos de uso real avanzó en cada pasada, sin errores (0,6 s de media, 2,2 s como máximo), y entraron los 3 pedidos que faltaban. No cambian el front ni las funciones.
- La prueba de 0597 falla hoy sin relación con esto: comprueba un cierre único y hay 2 cambios de entrega abiertos de pedidos que figuran como despachados (S72202 y SCU31095).

### 22-dic, tarde: búsqueda, TV y cambios de Odoo (0599–0601, PEN-15859 y PEN-15860) · APLICADAS el 22-dic

Aplicadas con `supa_sql.py` (12:47, hora de Ecuador). Solo base de datos: el front y las funciones no cambian. Las 17 pruebas de `supabase/tests` pasan contra producción.

- **0599, cambios de Odoo** (PEN-15860): `motor_warehouse_odoo_upsert` fallaba al unir un segundo cambio a una solicitud sin mensajes (`array_agg` de cero filas = NULL) y detenía la pasada completa hasta vencer los 20 minutos de `merge_minutes`; entonces el cambio entraba como otra solicitud.
- **0600, búsqueda, TV y avisos** (PEN-15859): los mensajes se buscan por el índice de texto sin RLS (`app.search_message_cands`, solo ids) y los permisos se aplican del más nuevo al más viejo hasta completar el límite; los contactos salen por parecido (`app.search_contact_matches`, reemplaza a `search_contact_cands`, que cortaba en 300 antes de mirar permisos). `order_is_yuca`, `order_is_office_pickup` y `order_is_warehouse_yuca` pasan a plpgsql con las mismas condiciones. Los avisos de pedido cuentan los envíos de 24 h una vez (antes 4.692 veces, 10 s de CPU cada 2 minutos).
- **0601, catálogo**: `catalog_products_select` usa `app.brand_scope()` como 0596. `conversations_select` sigue con `brand_ok`: calcular el alcance cuesta más en las lecturas de una sola fila.
- Medido dentro de transacciones revertidas: búsqueda completa 0,7–1,8 s (antes hasta más de 8), TV 0,15 s (antes 0,5; el límite de `anon` es 3 s), avisos 0,08 s (antes 10).
- Regla: una función SQL con `set search_path` llamada desde otra función SQL se planifica de nuevo en cada fila; si va por fila, en plpgsql.
- La prueba de 0586 sumaba las pestañas sin «Retiro en oficina» (0588); corregida.

### 22-dic: pendientes de Delia, Andrés, Kevin y Jesmir (0592–0596) · y 0597–0598 · APLICADAS el 22-dic

0592 → 0596 aplicadas con `supa_sql.py`, front en `main` y `agent-turn` desplegado (22-dic).

- **0592, Almacén y Pedidos.** «Top quiebres» y el aviso de quiebre solo cuentan pedidos confirmados sin entregar, con tope en lo que Odoo reserva (`app.committed_stock_demand`; PEN-15833). Las bolsas no entran en «Más vendidos» (`app.is_bag_line`; PEN-15837). Una cotización ya no es Yuca: **revierte la decisión de 0573** (PEN-15843). Los cambios de entrega se cierran solos cuando el pedido sale (PEN-15835); los de pedidos que ya habían salido los cerró **0597** (705, con su historial). Rotulación: `print_jobs.label_status` (por entregar → en rotulación → rotulado), historial en `print_job_events`, RPC con permiso `almacen·edit` (PEN-15832).
- **0593, horario por fecha** (PEN-15844): `business_holidays.open_time/close_time`; los dos vacíos = cerrado, uno solo = ese límite cambia y el otro sigue igual. 24-dic hasta las 3 p. m., 25-dic cerrado. Nova lo recibe en `dias_especiales`. En Novedades ya está cargado el aviso (22-dic).
- **0594, reparto** (PEN-15836, PEN-15838): al pasar un chat a una persona, el caso va a su cola y su embudo; el reclamo de garantía sobre un pedido va a Pedidos. Garantía de cliente al mayor: Nova lo detecta (`declaresWholesale`), traspasa, pone la etiqueta `mayor` y el reparto prefiere a quien solo atiende esa etiqueta. **Configuración (22-dic):** Jailis Medina recibe todas las etiquetas menos «Al mayor»; las garantías al mayor van primero a Johan Lucena; si no está disponible pueden recibirlas Juseth Gonzalez o Javier Bellingham (siguen en la cola y su alcance las incluye).
- **0595, historial** (PEN-15846): quien tiene abierto el chat de un cliente lee sus casos anteriores del mismo país y marca, solo si el cliente ya escribió en ese chat, sin notas internas y sin poder editar. Tocar una cita lleva al mensaje aunque esté en un caso anterior.
- **0598** (aplicada): un archivo de un caso anterior solo abre si lo lleva un mensaje visible; sin registro en `media` queda cerrado.
- **0596, listas de Almacén.** Las políticas de `warehouse_requests`, `print_jobs` y `order_queue` recalculaban los permisos en cada fila: a Delia la lista le tardaba 8,9 s y la API corta a los 8. Ahora 16 ms, con las mismas filas visibles. Regla: en una política RLS, toda función de permisos va como `(select …)` sin argumentos de la fila.
- **Inbox** (PEN-15828): hasta 10 archivos por envío; salen en orden, el comentario va con el primero, y si uno falla se detiene ahí y «Enviar» sigue desde ese.
- Pruebas: `scripts/sql_test.sh supabase/tests/059N_….sql supabase/migrations/059N_….sql`. Los dos pedidos de prueba del 18-dic que hacían fallar la de 0590 se borraron (22-dic).

### 18-dic: «Ventas por canal» dice cuántos ya pasaron a preparación (0590, PEN-15813) · SIN APLICAR

Jesmir (18-dic): «Quisiera ver por día además de la cantidad que va ingresando por canal, cuantas de esas ya se mandaron a preparación».
- **0590** (preparada, NO aplicada): misma firma de `orders_sales_by_channel(text, date, date, text)`; cada fila suma `sent` = pedidos del periodo con etapa `preparing`, `confirmed`, `shipped` o `delivered` (Ventas ya los pasó al almacén). `missing` y `draft` (Falta en Odoo / Por confirmar) cuentan como vendidos pero no enviados. Aplicar 0590 **antes** de publicar el front (sin la clave nueva la tarjeta mostraría «NaN»).
- Tarjeta: cada mosaico y «Todos los canales» muestran «N a preparación · faltan M»; la tabla agrega «· N a preparación» en cada celda y la nota explica qué cuenta.
- Prueba: `scripts/sql_test.sh supabase/tests/0590_ventas_por_canal_a_preparacion_test.sql supabase/migrations/0590_ventas_por_canal_a_preparacion.sql` (paridad con la cola en Hoy, Ayer y 30 días; un Por confirmar no suma, un En preparación sí). La de 0589 sigue pasando con 0590.
- Dato real del 17-dic: de 583 pedidos Cashea Cubitt, 409 seguían confirmados en Odoo sin Estado en WMS (Por confirmar).

### 18-dic: «Ventas por canal» con Ayer, meses y calendario (0589, PEN-15808)

Jesmir (18-dic): «solo deja ver hoy, 7 días y 30 días. Quiero que tenga un calendario que deje personalizar las fechas […] hoy no puedo ver cuanto fue ayer».
- **0589** (aplicada con `supa_sql.py`): `orders_sales_by_channel(p_country, p_from date, p_to date, p_brand)` reemplaza a `(text, int, text)` (borrada). Días completos de medianoche a medianoche en la zona del país; rechaza desde > hasta, hasta > hoy y días de más de 90 atrás (la cola guarda 90 días). Mismo permiso; anon → 401.
- Tarjeta: Hoy, Ayer, 7 días, 30 días, Este mes, Mes pasado y «Elegir fechas» (desde/hasta); el título siempre dice los días («Ayer · 17 dic»); el periodo se recuerda por usuario (`web/lib/periodPref.ts`). Fechas compartidas con Analítica en `web/lib/period.ts`.
- Prueba: `scripts/sql_test.sh supabase/tests/0589_ventas_por_canal_rango_test.sql` (borde de medianoche en Caracas, anon y sin permiso) y `npm test` en `web/` (`salesPeriod.test.ts`). `sql_test.sh` corre ahora en repeatable read: la sincronización en vivo movía los conteos antes/después.
- Pendiente aparte: el test de 0586 falla en FAIL 12 desde 0588 (la suma de las seis etapas no incluye `office_pickup`).

### 18-dic: Retiro en oficina separado de Yucas de almacén (0588)

Gabriel (18-dic): en `/pedidos` dentro de Almacén → «Yucas (+24 h)» aparecían pedidos con despacho «Entrega en Oficina» que ya están listos esperando a que el cliente retire; pidió separarlos en una tarjeta/pestaña aparte («Retiro en oficina») y sombrear ahí los que ya aparecen entregados en Cashea (`DELIVERED`) pero siguen pendientes en Odoo.
- **0588** (aplicada con `supa_sql.py`): `public.order_is_office_pickup(q)` (`stage = 'confirmed'`, `stage_since >= now() - 7d`, `not order_is_yuca(q)`, `lower(trim(coalesce(agency,''))) = 'entrega en oficina'`). `order_is_warehouse_yuca(q)` los excluye; los de Entrega en Oficina que siguen en `Preparación` permanecen en «En preparación» (y siguen siendo yuca de almacén si pasan 24 h sin empacar).
- `orders_queue_summary` agrega etapa `office_pickup` y columna `cashea_delivered`; `orders_queue_page` agrega `p_stage = 'office_pickup'`, excluye `office_pickup` de `confirmed` y `yucas_almacen`, y expone `cashea_delivery` (el envoltorio `orders_queue` conserva su firma legada). `tv_almacen_feed` agrega `pending_dispatch.office_pickup` y los saca de `pending_dispatch.total`/`confirmed`/`orders`.
- Pantalla: nueva tarjeta y pestaña «Retiro en oficina» en Almacén (`PedidosView.tsx`), filas con `cashea_delivery = 'DELIVERED'` sombreadas en aguamarina (`.oq-cashea-delivered`) con etiqueta «Entregado en Cashea · actualizar Odoo» y columna «Entrega en Cashea» en el Excel; `/tv/almacen` muestra `Ofic N` en el encabezado del riel derecho.
- Prueba: `supabase/tests/0588_pedidos_retiro_en_oficina_test.sql` (`TEST_0588_OK`, 10 aserciones incluida paridad exacta de los 7 estados activos vs Pendientes).

### 17-dic: cobros de taller fuera de Pedidos (0586, PEN-15804) y buscador por pestaña (PEN-15802)

Jesmir (PEN-15804): en «Por confirmar» aparecen pedidos de la caja de soporte técnico cuyo artículo es «Pago taller» o «Repa taller». Jeyker (PEN-15802): «hay varios cancelados que […] siguen apareciendo en Yukas».
- **0586** (**NO aplicada**; rama `fix/pedidos-taller-y-buscador`): `app.service_only_orders()` (pedidos cuyas líneas son TODAS `product_stock.ptype = 'service'`; sin fila de stock cuenta como producto; sin acceso desde la API) excluye esos pedidos de `orders_queue_summary`, `orders_queue_page` (y por herencia `orders_queue`/`orders_by_product`), `tv_pedidos_feed`, `warehouse_analytics` y `orders_sales_by_channel`. Índice GIN `order_queue_lines_lines_gin`. Medido en transacción revertida: 119 pedidos solo de taller salen (Por confirmar −1, Más de 7 días −117); los que mezclan producto y taller se quedan (S76784).
- PEN-15802: en Odoo/Cashea no había cancelados en Yucas; lo que se veía era la búsqueda, que miraba todas las etapas desde cualquier pestaña. Ahora busca solo en la pestaña abierta (`lib/orderSearch.ts`); «Buscar en todas las etapas» es un botón aparte y ahí los cancelados/devueltos se ven tachados.
- Prueba: `scripts/sql_test.sh supabase/tests/0586_pedidos_sin_cobros_de_taller_test.sql supabase/migrations/0586_pedidos_sin_cobros_de_taller.sql` (sin la migración falla) y `npm test` en `web/` (`orderSearch.test.ts`).
- Orden de salida: aplicar 0586 con `supa_sql.py` → merge a `main` (el buscador no depende de 0586, pero los contadores sí).

### 17-dic: cobros de taller fuera de Pedidos (0586, PEN-15804) y buscador por pestaña (PEN-15802)

Jesmir (17-dic): «estan apareciendo pedidos generados desde la caja de soporte técnico […] el artículo es un Pago taller o Repa taller. Eso no corresponde a ventas ni se procesa en el almacén.»
- **0586** (aplicada con `supa_sql.py`): `app.service_only_orders()` = pedidos cuyas líneas son todas servicio en Odoo (`product_stock.ptype = 'service'`: PAGO_TALLER, REPA_TALLER). Una sola regla, usada como anti-join (`not exists … so.odoo_id = q.odoo_id`) en `orders_queue_summary`, `orders_queue_page` (y por él `orders_queue`, `orders_by_product`), `tv_pedidos_feed`, `warehouse_analytics` (ingresados) y `orders_sales_by_channel`. Índice GIN `order_queue_lines_lines_gin`. Salieron 119 pedidos (Por confirmar −1, Más de 7 días −117); los que mezclan producto con taller se quedan (S76784). Sin PUBLIC/anon/authenticated en el helper; las RPC siguen en 401 para anon.
- Rendimiento: un helper escalar por fila no se inlinea (subconsulta) y multiplicaba el tiempo; la función de conjunto + GIN deja los tiempos iguales a antes.
- Prueba: `scripts/sql_test.sh supabase/tests/0586_pedidos_sin_cobros_de_taller_test.sql` (paridad contador = pestaña por etapa y Pendientes = suma de las 6).

Jeyker (17-dic): «hay varios cancelados que no salieron por despacho, y siguen apareciendo en Yukas». No estaban en Yucas: el buscador buscaba en todas las etapas estando en la pestaña Yucas.
- Ahora la búsqueda queda dentro de la pestaña abierta; «Buscar en todas las etapas» es un botón aparte (y el enlace de ⌘K busca en todas). La línea bajo el buscador dice cuántos coinciden y dónde; el estado vacío ofrece buscar en todas; en todas las etapas los cancelados/devueltos salen tachados. Lógica en `web/lib/orderSearch.ts` (test `web/tests/unit/orderSearch.test.ts`).

### 17-dic: un administrador conecta o desconecta asesores (0585, PEN-15800)

Jesmir (17-dic): «Requiero desde el panel administrador poder conectar o desconectar a los asesores.»
- **0585** (aplicada con `supa_sql.py`): permiso `equipo.presence` (solo rol Administrador; configurable en Roles) y `admin_set_presence(país, usuario, 'online'|'away')` (SECURITY DEFINER con guard, sin PUBLIC/anon; anon → 401). Registra `presence_log` (`source = 'admin'`, `actor_id`) y `audit_log`.
- «Desconectar» = Ausente (se mantiene al recargar; el asesor puede volver a ponerse en línea). «Conectar» nunca toca `last_seen_at`: sin Kenex abierto queda Desconectado y pasa a En línea al abrirlo. Todo reparto automático (`eligible_members`, reordenamiento, `reopen_to_last_advisor`) ya exige `online`.
- Pantalla: botón Conectar/Desconectar en «Equipo en vivo» (`/equipo`) y en el popup de Reparto. Prueba: `scripts/sql_test.sh supabase/tests/0585_admin_conecta_asesores_test.sql`.

### 16-dic: paginación real en Pedidos (0583, PEN-15783)

Pedro (16-dic): «creo mejor paginacion». «Más de 7 días» tenía 708 pedidos y solo se veían los 300 más antiguos (tope fijo).
- **0583** (aplicada con `supa_sql.py`): `orders_queue_page(país, etapa, marca, canal, búsqueda, orden, dirección, offset, tamaño)` devuelve la página ya ordenada y `total_count` del filtro. El orden de las columnas (Pedido, Cliente, Canal, Etapa, Despacho, Monto, Lead) se hace en el servidor. `orders_queue` (TV Almacén, Excel viejo, búsqueda de Entrega local) queda como envoltorio con la misma firma, columnas y orden: **para cambiar una regla de etapa editar `orders_queue_page`, no copiar el cuerpo de 0581**. «Yuca» y la conversación se calculan solo para las filas de la página (`app.order_queue_conversation`, no expuesta).
- Pantalla: `Pager` en `components/ui.tsx` («Mostrando 1–100 de 708 pedidos», Anterior/Siguiente, «Por página» 50/100/200; 100 por defecto, recordado por usuario con `lib/pageSizePref.ts`). Cambiar pestaña, marca, canal, búsqueda, orden o tamaño vuelve a la página 1. El Excel pide páginas de 1.000 de `orders_queue_page` en el orden de la pantalla (tope 20.000).
- Tiempos (prod, 16-dic): página de «Más de 7 días» ~0,1 s; «Enviados» ~0,15–0,3 s; ordenar por Lead en «Enviados» ~2,7 s (lee la conversación de cada fila del filtro). Búsqueda «maria»: 1.450 resultados (antes cortaba en 300).
- Prueba: `scripts/sql_test.sh supabase/tests/0583_pedidos_paginacion_test.sql`.
- **Pendiente (no hecho):** Almacén → Solicitudes (`fetchWarehouseRequests`) corta en 300 y hoy tiene 291 en total; clasifica y cuenta por categoría en el navegador, así que paginarla requiere mover esa clasificación al servidor.

### 15-dic, tarde: Instagram con app propia «Kenex Inbox» — App Review PENDIENTE (Gabriel: «queda en pendiente, lo hacemos después»)

**Hecho y en producción (dd86086):**
- App nueva **Kenex Inbox** (id 1215943861116185), solo Instagram, portafolio Kenex (verificado), **publicada**. Casos de uso: «Manage messaging & content on Instagram» (API setup with **Facebook login**, la de siempre; Meta la llama legacy pero funciona) + «Engage with customers on Messenger» (solo para tener `pages_manage_metadata`).
- Permisos en «Ready for testing» (acceso estándar): instagram_basic, instagram_manage_messages, pages_show_list, pages_read_engagement, business_management, pages_manage_metadata, pages_messaging, Business Asset User Profile Access, instagram_manage_comments (Gabriel lo agregó: hay que responder comentarios). **Sin** Human Agent (Gabriel: solo respondemos si escriben; fuera de 24 h no se puede responder).
- Secretos: `META_IG_APP_ID`, `META_IG_APP_SECRET`, `META_IG_SYSTEM_USER_TOKEN` (usuario de sistema «Kenex OS Sync», app Kenex Inbox, sin vencimiento) en `.env.local` y Supabase.
- Webhook de la app (objeto instagram: messages, message_reactions, messaging_seen, messaging_postbacks) → `meta-webhook`, configurado por API. Página Cubitt Venezuela (100920701490254) suscrita a Kenex Inbox.
- `channel_accounts` «Cubitt VE · Instagram»: external_id 17841429568009191, config.page_id 100920701490254, token_secret_name META_IG_SYSTEM_USER_TOKEN, status active. Bandeja activa, Nova en `auto`.
- Código: `meta-webhook` acepta firmas de las dos apps; fotos/videos/audios (transcritos)/archivos de IG a Storage (`processUrlMedia`); mensaje anulado → se borra texto y archivo, burbuja «El cliente anuló este mensaje» (`payload.unsent`); reacciones; respuestas citadas; compartidos/reels como texto; nombre «Nombre (@usuario)» por User Profile API; respuestas por la página con token de página (`igPage`). Prueba: `_shared/meta_ig_test.ts`.
- Probado en vivo: DM de Clara Arosemena (admin de la app) → conversación #10299 con su nombre → Nova respondió y llegó a su Instagram. Esa fue la llamada exitosa a instagram_manage_messages; las otras 5 tienen llamadas del 15-dic (válidas 30 días: **enviar la revisión antes del 14-ene** o repetir llamadas).

**Por qué falta la revisión:** en acceso estándar solo llegan DM de cuentas con rol en la app (Meta lo dice: «too many conversations with users who do not have a role on app… request advanced access»). Los clientes reales NO llegan todavía. @gabrielmontieltoro no tiene rol (agregarlo como tester o admin si se quiere usar).

**17-dic, mañana (Gabriel graba el video hoy):** bandeja «Cubitt VE · Instagram» con `ai_mode = 'off'` (Nova apagada, todo manual; si el vigilante la relanza, `turn.ts` corta por kill switch y traspasa). #10299 (Clara) quedó `handled_by = 'human'` asignada a Gabriel para que reabra en su «Mías». #10300 era una conversación vacía de Clara (contacto sin identidad, creado 0,4 s después por la entrega duplicada de la app vieja «Kenex Platform»; el mensaje se deduplicó pero el contacto y la conversación no): cerrada. Mientras las dos apps reciban los DM, cada cliente NUEVO de IG puede dejar una conversación fantasma: quitar la suscripción de Instagram de «Kenex Platform» (punto 6). Preguntado a Gabriel si Nova vuelve a `auto` en IG después del video.

**Pendiente para retomar (en orden):**
1. Probar sin grabar, con la cuenta de Clara: foto, nota de voz y un mensaje anulado; verificar en Kenex.
2. Grabar el screencast (UI en inglés o subtítulos, 1080p, sin audio, ratón visible): DM → Inbox → Nova responde → visible en Instagram; foto y nota de voz; mensaje anulado; asesor toma y responde desde Kenex → llega a Instagram. Para pages_show_list/instagram_basic mostrar la página y la cuenta de IG conectadas.
3. Comentarios de IG: `instagram_manage_comments` está en la app pero Kenex no maneja comentarios. Opciones dadas a Gabriel (sin respuesta): A) construir «Comentarios de IG» en el Inbox antes de grabar (~1 día), B) pedir solo DM ahora y comentarios en otra revisión (recomendada). Si va B, NO pedir instagram_manage_comments en esta revisión (permiso sin video = rechazo).
4. Llenar la revisión: textos en inglés listos en el borrador de la sesión (copiados abajo en resumen). Pedir avanzado para instagram_manage_messages, instagram_basic, pages_show_list, pages_read_engagement, pages_manage_metadata, business_management y Business Asset User Profile Access; pages_messaging solo si Meta lo exige (se usó para suscribir el campo messages de la página). App purpose: «Yourself or your own business». Verificación: plataforma Website https://kenex.vercel.app, credenciales vacías, instrucciones «send a DM to @cubittvenezuela».
5. Cuestionario de datos: procesadores (Supabase, Vercel, Anthropic, AssemblyAI; EE. UU.), razón social exacta de Kenex y país, solicitudes de autoridades = ninguna (confirmar con Gabriel).
6. Tras aprobarse: decidir con Gabriel si Nova queda en `auto` en IG; Casio VE no tiene página/IG asignados al usuario de sistema; la app vieja «Kenex Platform» también recibe los DM (llegan duplicados al webhook, motor_ingest deduplica por mid) — se puede quitar su suscripción de Instagram.

Textos de permisos (inglés, resumen): instagram_manage_messages = in-house customer service of Kenex (Cubitt/Casio VE), only for our own @cubittvenezuela; receive DMs and reply from our custom inbox; automated assistant + handoff to human advisors from the same inbox; customers start by DM, no ice breakers. instagram_basic = read our IG account id/username to link it to the inbox, and the customer's username for advisors. pages_manage_metadata = subscribe our Page to webhooks. pages_show_list = identify our Page connected to the IG account. pages_read_engagement = dependency, Page metadata only. business_management = our own portfolio's assets via system user.

### 15-dic: disponibilidad en tienda e intención de compra → asesor de ventas (PEN-15739, sin migración)

- Pedido de Jesmir acotado por Pedro: SOLO dos motivos nuevos de traspaso, no todo chat donde se comparte un producto. `disponibilidad_tienda` (pregunta si un producto está en una tienda física) y `quiere_comprar` (intención clara: «lo quiero», cómo comprarlo o pagarlo, pide el link). Pedir info, precio, fotos o funciones no traspasa.
- Mismo mecanismo que `venta_especial`/`pago_asistido`: `handoff_to_human` → `motor_save_turn` elige la cola por vertical (forzada a `ventas` en `engine.ts`) y el reparto por rol/flujo existente asigna. El resumen empieza con el motivo («Pregunta disponibilidad en tienda: …», «Quiere comprar: …», `SALES_INTEREST_MOTIVE` en `types.ts`); si Nova no lo dice, se agrega «Te paso con un asesor de ventas…» (`appended_sales_advisor`). `pago_asistido` gana si coinciden en el turno. Etiquetas en `web/lib/labels.ts`. Prompt `2026-12-15.1`.

### 14-dic: plantilla bloqueada (PEN-15711) y «Falta en Odoo» a mano (0571, PEN-15712)

1. **PEN-15711 (publicado, `597d94a`)**: las ventanas de enviar plantilla (Nuevo lead/pedido, Enviar plantilla, Posponer) decían qué faltaba solo en un tooltip; ahora `FooterNote` (`ui.tsx`) lo escribe en el pie. `defaultVars` llena el nombre también con «¡Hola, {{1}}».
2. **0571 · «Falta en Odoo» se limpia a mano** (publicado 14-dic, 9f164c0; 0571 aplicada en prod, anon → 401): botón «Resolver» por orden de Cashea → «Ya está en Odoo» (anexa el pedido S…/SCU…: debe existir en `order_queue`, no ser de otra orden de Cashea ni de otra marca) o «La orden se canceló». Tabla `order_missing_resolutions`; `order_queue_sync_cashea` la respeta (la orden sale de la cola como en el cruce automático). «Resueltas a mano» (15 días) con «Devolver a la cola» (`orders_missing_reopen` vuelve a cruzar). Permiso nuevo `pedidos.resolve` (extra en Roles), dado a todo rol con `pedidos.view`; guard `app.orders_can_resolve` (permiso + marcas del usuario). Probado en transacción revertida como Barbara/McKervin/sin rol (22 casos) y con Playwright (RPCs simulados). Ejemplo real: Cashea 262686562 = S76823 (número solo en la nota de Odoo). Anexada en prod el 14-dic.
3. **Retiro en oficina (PEN-15743, sin migración)**: despacho de Odoo «Entrega en Oficina» / tipo «Oficina», pendiente y sin guía → Nova envía tal cual el mensaje del equipo (`OFFICE_PICKUP_MESSAGES["VE:cubitt"]` en `tools.ts`, una vez por conversación) y traspasa `cambio_entrega` (cola Pedidos y postventa). Casio no tiene mensaje: lo dice en una línea y traspasa. agent-turn desplegado.

### Para retomar (cierre del 13-dic, mediodía)

Revisión profunda de las 619 conversaciones con mensaje de cliente del 12 y 13-dic (`scripts/revision_profunda.ts`, Haiku 5.5, USD 0,88; CSV enviado a Gabriel por Telegram). Hallazgos: plazos de entrega contradictorios entre Nova y asesores, retiro con Cashea mal explicado, cola «VE · Garantías» sin nadie activo conectado, clientes de Casio esperando 20–45 h con Kevin. Corregido y desplegado (commit 5330f2b; funciones agent-turn, meta-webhook, webchat, guardian, commerce-lookup, csat-insights, send-message, integrations-check, analytics-jobs y asistente):
1. **Stock desde Odoo** (Gabriel: «Odoo es la fuente de la verdad»): `OdooCommerce.freeQtyOnline` (product.product por SKU, almacén ONLINE 35, caché 60 s) pisa la disponibilidad de `catalog_search`/`catalog_product` antes de que Nova la lea; si Odoo falla queda la de Shopify (coincidían 100 de 100). Se quitó «Un asesor va a confirmarte si esta disponibilidad es correcta» (no avisaba a nadie: 116 de 173 chats sin asesor).
2. **0568 · cierre tras despedida**: `close_quiet_sweep` también cierra si el cliente escribió último y el último turno de Nova posterior fue `silent`. Cerró 5 atascadas (pedidos/info).
4. **0570 · cierre automático en todos los embudos** (Gabriel, 13-dic, tarde): `close_quiet_sweep` ya no filtra por embudo. Pedidos/Información pasan a su etapa de cierre; Ventas y Garantías se cierran **conservando su etapa** (el silencio no es Ganada/Perdida). `motor_ingest`: si el cliente vuelve a una cerrada en etapa abierta, se reabre en esa misma etapa (antes volvía a «Nuevo»/«Solicitud»). El rezago (≈600, sobre todo Ventas de IA) se cerró una vez con `kenex.skip_csat` (sin encuestas). Probado en transacción revertida (lead en «Propuesta enviada» reabre en la misma etapa).
3. **0569 (KB) + prompt `2026-12-13.1`**: todos los envíos 3 a 5 días hábiles por la alta demanda (sin mismo día); lo más rápido es retirar en la sede de Boleíta, también pedidos web si el cliente lo pide, con traspaso (cambio_entrega) para que un asesor confirme y lo cambie en el sistema. Probado con `probar-nova.mjs`.
- Horario: **no se cambia** (sábado tarde y domingo se trabajan solo por diciembre; Gabriel).
- Pendiente: la carpeta `supabase/functions/_shared/orders_sync_test.ts/` (desde el 8-dic) rompe el chequeo de tipos de `deno test` sin argumentos; correr con `--ignore=_shared/orders_sync_test.ts`.

### Para retomar (cierre del 11-dic, mañana)

Publicado hoy en `main` (Vercel) y en Supabase, migraciones 0563–0565 aplicadas y funciones `analytics-jobs`, `agent-turn` y `commerce-lookup` desplegadas:
1. **0563 · datos del chat y órdenes detectadas** (21830eb): `contact_details`, crons `kenex-chat-details` (3 min) y `kenex-identity-orders` (10 min), Nova lee las órdenes del contacto de 30 días. Probado en vivo con el chat web (test).
2. **Mensajes a clientes** (5 a. m.): actualización del pedido a #6126, #5153, #6047, #5875, #5949 y #5234 (todos entregados; casos cerrados). Quedan con su asesor: #1954, #5872, #5841, #4689.
3. **0564 · Campañas → Automáticos** (f0c9ab5): los 7 envíos automáticos con estado y números; arreglo de «pedido recibido» (espera el teléfono 6 h, uno por pedido).
4. **Reenvío de «pedido recibido»** de pedidos del 10 y 11-dic que habían quedado «sin teléfono»: 74 enviados, 3 fallaron, 33 siguen sin teléfono (omitidos). Los de antes del 10-dic no se reenvían (decisión de Gabriel).
5. **0565 · Analítica → Asesores → Atención por día** (bcb73d6).

Pendientes y preguntas abiertas:
- **«Sin atender el mismo día»** hoy cuenta toda conversación recibida a la que el asesor no escribió ese día, también las que se cerraron solas (el cliente dio las gracias, Nova resolvió). Pregunta abierta a Gabriel: ¿contar solo las que quedaron con el cliente esperando respuesta?
- **Analítica de ventas atribuidas**: las ~218 órdenes `auto` del atraso de 0563 subieron de golpe las ventas atribuidas. Pregunta abierta: ¿separar «vendidas por el chat» de «detectadas por datos del cliente»?
- **S76403** (AAUJ, #6126): falta la guía de ZOOM en Odoo (DSP/2026/13984 «Pendiente» con qty_delivered=1); la carga Luis o almacén.
- **S76501**: borrador creado 32 min antes del primer mensaje; con la ventana de 2 h debería quedar asignado en la próxima vuelta del cron; verificar.
- Extracción de datos del chat: a veces guarda como propios los datos de un tercero cuando el cliente compra para un familiar (caso #3998). Vigilar `contact_details`.
- «Seguimientos» no ha enviado ninguno todavía (3 en espera).
- Scripts de captura nuevos (gitignored): `web/tests/tutoriales/out/automaticos.mjs` y `asesores_dia.mjs` (`node … ../.env.local <carpeta>` con `next dev -p 3108`).

### 11-dic, mediodía: ZOOM entre las agencias y documentos legibles en el chat (0567, publicado)

- PEN-15693 (0567, KB): para compras en la web se envía por **MRW, ZOOM, TEALCA o DOMESA**, Cubitt y Casio. La KB de Cubitt omitía ZOOM y la de Casio no decía agencias (sección nueva `envio-web`). Evidencia: despachos de 30 días (web: MRW y ZOOM casi a la par) y respuestas rápidas del equipo. La app de Cashea sigue con su propia sección (casi todo MRW).
- El verificador tomaba «código de la oficina» + TEALCA/DOMESA por un cupón y bloqueaba la respuesta (`discount_code`). La lista de agencias es única: `_shared/carriers.ts` (verificador, lectura de guías y despacho).
- PEN-15695: `.btn` no definía color de texto y en la burbuja azul del asesor heredaba blanco sobre blanco. Ahora `.btn` fija su color. También: enlaces y textos tenues dentro de esa burbuja, y espacio mínimo para la foto mientras carga.

### 11-dic, mañana (3): visor de imágenes y «Posponer» con 48 h (0566, publicado)

- PEN-15696: la imagen de un caso anterior se abría translúcida y con el chat encima (`.case-old` tiene opacidad y atrapaba el visor). `components/Lightbox.tsx` lo dibuja en `<body>`: usarlo para cualquier imagen ampliada del panel.
- PEN-15692 (0566): «Posponer» ofrece 24/48/72 h (el pedido original decía 42). Ningún seguimiento programado usaba 42.
- PEN-15677 (consulta): Nova no vuelve a escribir sola si el cliente deja de responder (7 días de mensajes revisados: lo único tras el silencio son avisos de asignación, actualizaciones de pedido y encuestas). El caso se cierra a las 3 h, o a las 24 h si quedó una pregunta al cliente. El seguimiento lo programa el asesor con «Posponer».

### 11-dic, mañana (2): Analítica → Asesores → «Atención por día» (0565, publicado)

- `analytics_advisor_days` (consulta aparte de `analytics_build`, ~160 ms en 7 días): por asesor y día local, atendidas (conversaciones en que escribió ese día), recibidas (asignaciones del reparto, una por día), sin atender el mismo día (recibidas sin mensaje suyo antes de terminar el día) y cuántas de esas pasó el reparto a otra persona ese día. Tarjeta debajo de «Por asesor» con promedio por día activo y, en periodos de 14 días o menos, una columna por día.
- «Pedido recibido» atrasado (Gabriel, 11-dic): se borraron los omitidos «sin teléfono» de pedidos del 10 y 11-dic (419 filas) para que el motor corregido les mande el aviso si siguen sin despachar y sin conversación (~72 con teléfono).

### 11-dic, mañana: Campañas → Automáticos y «pedido recibido» que esperaba el teléfono (0564, publicado)

- Pestaña «Automáticos» (antes «Avisos de envío») con `auto_sends_overview`: pedido recibido, aviso MRW, seguimientos, encuesta, «Tu caso ya lo tiene…», fuera de horario y foto de la guía; estado, enviados 24 h / 7 días, leídos, respondieron, no salieron (motivos) y costo de Meta. Debajo sigue la tarjeta del aviso MRW (sus números ya no suman «pedido recibido»).
- Fallo arreglado en «pedido recibido»: se revisaba el pedido 2-3 min después de creado, antes de que Odoo trajera el teléfono, y quedaba «sin teléfono» para siempre (857 del 8 al 11-dic). Ahora espera hasta 6 h. El espejo de Cashea (c:) y Odoo (o:) del mismo pedido eran dos avisos (3 clientes lo recibieron doble): ahora uno por número de pedido. Los omitidos viejos no se reenviaron.
- 11-dic, 5 a. m.: actualización del pedido a 6 clientes sin respuesta (#6126, #5153, #6047, #5875, #5949, #5234), payload `order_update`, casos cerrados. Quedan con su asesor: #1954 (anular Cashea), #5872 (envío a Yaritagua), #5841 (retiro, viaja), #4689 (mayorista en borrador).

### 11-dic, madrugada: datos del chat en la ficha y órdenes detectadas (0563, publicado)

Caso #6126 (AAUJ, orden S76403): Luis vendió por el chat y cargó la orden en Odoo con los datos de la destinataria (Gladys Aguiar); el cliente volvió dos días después por la guía y Nova le pidió el número otra vez. Barrido del 11-dic: 26 contactos con 29 órdenes en la misma situación.
Decisiones de Gabriel (11-dic): los datos de otra persona se guardan aparte como datos de envío; un lead puede tener varios teléfonos, correos y cédulas (el principal es el número por el que escribe); Nova usa las órdenes detectadas con cualquier coincidencia.
- `contact_details` (sin acceso directo; la ficha lo recibe por `contact_private`): datos extra propios o de un tercero (`third_party`, `person`), de `chat`, `order` o `advisor`.
- Extracción (`analytics-jobs` acción `chat_details`, cron `kenex-chat-details` cada 3 min): mensajes del cliente con cédula, correo, teléfono, dirección o nombre (`kenex_meta.has_contact_data`) → Haiku 5.5 sin pensamiento (con pensamiento cortaba el JSON) → `motor_chat_details_save` llena lo vacío de la ficha (nombre solo si la ficha tiene un apodo del perfil) y guarda el resto; cada valor se comprueba contra el texto del cliente. Costo del atraso de 10 días: ~USD 0,50.
- Órdenes detectadas (`identity_orders`, cron `kenex-identity-orders` cada 10 min, 300 conversaciones, revisión cada 3 h): cédula, correo o teléfono exactos (ficha + datos extra) → contactos de Odoo (cliente o envío) → órdenes creadas desde 2 h antes hasta 7 días después del inicio de la conversación → `conversation_orders` `auto`, `summary.via = datos_del_contacto`, en la conversación activa cuando se creó la orden. Atraso: 218 órdenes asignadas (178 por cédula); 27 de las 28 del barrido manual (+ S76403 a mano).
- Nova (`turn.ts` `loadLinkedOrders`): órdenes `manual` y `auto` de esta conversación y de las del mismo contacto de los últimos 30 días. Probado en vivo (chat web casio-ve, test): con la orden en un caso anterior, Nova consultó S76403 sin pedir el número.
- Ficha: órdenes de otros casos con «en el caso #N» (sin botón de quitar); bloque de datos extra y «Datos de envío · persona».
- `fill_contact_from_orders` (0494) ya no pone en la ficha la cédula o el nombre de un tercero; 4 fichas corregidas (cédula movida a datos de envío, auditado).
- Correos de relleno: `nocashea@email.com` está en 13.190 contactos de Odoo y 0494 lo había copiado a 66 fichas (limpiadas). `kenex_meta.is_placeholder_email` / `isPlaceholderEmail`; en la búsqueda de Odoo un valor compartido por más de 5 contactos se ignora.
- Ojo Analítica: las órdenes `auto` cuentan como ventas atribuidas (0455); el atraso subió esa cifra de golpe.

### 10-dic, tarde (4): hilo único, regreso al mismo caso, Nova lee el historial, duplicados y seguridad del chat web (0557–0562, publicado)
- 0557 (PEN-15681): `motor_returning_conversation(contact, brand, country)` (setting `reopen_same_case_hours`, 24; incluye la regla 0492 de aviso de envío) usado por `meta.ts` antes de crear conversación; `motor_ingest` reabre y, si una persona ya había respondido y el último asesor no está, `kenex_meta.reopen_attended_case` asigna a otro de la cola (`assign_conversation(...,'new')`), nunca Nova; nadie libre → humano sin asignar en la cola.
- 0558 (PEN-15685): `motor_recent_cases` en `motor_context.recent_cases` (setting `ai_recent_cases_days` 15; máx. 3 casos, misma marca, 2.500 caracteres de respuestas de asesores). Prompt: no contradecir; si Odoo/herramientas difieren → traspaso motivo `difiere_de_asesor` con ambas versiones en el resumen.
- 0559 (PEN-15679): trigger `kenex_meta.one_active_conversation` (advisory lock por contacto+inbox; segundo activo → unique_violation; `_shared/active_conversation.ts` relee el ganador en meta.ts y wa_conversation.ts). Desde el 9-dic los mensajes simultáneos creaban duplicados (143 en dos días, hasta 7 por cliente); se unieron 23 grupos (mensajes y media al caso que conserva, duplicados resueltos sin encuesta, evento privado `merge_duplicates`).
- 0560–0562 (revisión de seguridad tras publicar; 0562: `motor_webchat_use_channel` ignora sesiones cortadas y se cortan las de casos que pasaron alguna vez por otro canal): el chat web ya no se une a un caso por un teléfono escrito a mano; el regreso al mismo caso solo en canales que prueban el número (nunca casos de chat web); `motor_webchat_poll` solo mensajes del canal web; `motor_recent_cases` vacío para chat web sin identidad ≥ 2; `webchat_sessions.revoked_at`: al pasar un caso a WhatsApp/Instagram se cortan sus sesiones web (30 cortadas). Resto conocido: `meta.ts` asocia un remitente de WhatsApp al contacto más antiguo con ese teléfono, aunque el teléfono haya sido escrito en el chat web (ya sin acceso de lectura).
- Web (PEN-15679): hilo continuo por cliente con separador por caso (número, fecha, motivo, asesor, estado; «Caso actual»), carga automática al subir, panel «Casos de este cliente» que salta dentro del hilo; `fetchContactCases` reemplaza `fetchPastConversations`.
- PEN-15678 cerrado con mensaje consolidado (sus 7 hijos resueltos). Feature doc: `odd/tasks/hilo-y-regreso.md`.

### 10-dic, tarde (3): casos tras el traspaso (0554–0556, publicado)
- 0554 (PEN-15680/15682): mientras el caso espera la primera respuesta del asesor (`handled_by='human'`, `human_replied_at` null) Nova no llama al modelo: `turn.ts` modo espera (`agent/wait_mode.ts`) → solo nota privada `wait_note` con datos nuevos (pedido, comprobante, foto; agrupada 10 min) y, fuera de horario, un aviso por periodo cerrado. `motor_save_turn` silencia un turno normal guardado cuando el caso ya espera (flag `waiting_for_human_silenced`). Trigger `kenex_meta.notify_assignment`: UN aviso «Tu caso ya lo tiene X; te escribirá por aquí» por traspaso (no por reasignación), whatsapp/instagram/webchat, no en shadow/off. `app.ai_active` sin cambios («Devolver a la IA» igual).
- 0555 (PEN-15683): `kenex_meta.sla_reassign_sweep` (cron `kenex-sla-reassign`, cada minuto; setting `sla_reassign` {enabled, factor 2, max_per_case 2}): sin primera respuesta del asesor en 2× SLA de la cola (30 min) → otro asesor elegible de la cola con `assign_conversation(...,'reassign_idle')`, marca `detail.sla_reassign`. Solo `status='open'`, nunca a Nova, respeta `max_concurrent`. Primera pasada movió 18.
- 0556 (PEN-15684/15687): `status='pending'` = «Esperando al cliente». `kenex_meta.is_question` / `last_public_is_question` (una sola regla). `close_conversation(..., p_force)` devuelve `{waiting, hours}`; mover a etapa de cierre por una persona con pregunta sin responder → pending (`sync_status_with_stage`). Movimiento de etapa de Nova ya NO resuelve al instante (antes 908 cierres/semana y 57 % volvía en <1 h a un chat nuevo sin contexto); `close_quiet_sweep` cierra a 3 h o, con pregunta, pending + 24 h (`waiting_customer_close_hours`). `motor_ingest` reabre pending. CSAT solo al resolver de verdad.
- Web: modal «Esperando al cliente» con «Cerrar de todas formas»; cierre masivo cuenta los que quedan esperando; respuestas rápidas sin «{nombre}» suelto y no se envían con variables sin llenar; encabezado del chat envuelve las acciones en columna angosta (container query).
- Feature doc: `odd/tasks/casos-tras-traspaso.md`. Quedan de PEN-15678: 15679 (hilo único), 15681 (vuelve en 24 h al mismo asesor), 15685 (Nova lee respuestas de asesores).

### 10-dic, tarde (2): buscar producto en todo, repuestos al servicio técnico (0551–0553, publicado)
- 0551 (PEN-15673 reabierto): un solo buscador de producto compartido (`app.product_search_codes/_orders/_hit`) para la caja de Pedidos y ⌘K (`search_orders` ahora encuentra «por producto»). En ⌘K un producto lleva a Catálogo solo con permiso; si no, a Pedidos con ese producto, y la base de conocimiento solo aparece con permiso (Delia: rol sin Catálogo veía «error»).
- 0552 (PEN-15676): motivo de traspaso `repuesto_o_servicio` (correas, pilas, carcasas, ajustes, reparación; también foto sola de reloj usado) → vertical garantías (cola «Garantías», Gilbert cubre Casio) e intent `garantia.servicio`, que pone la etiqueta automática «Repuestos y servicio» (`auto_rule = 'servicio'`, `trg_intent_label` generalizado). El intent lo fija el motor, no el modelo (0553 limpió una etiqueta puesta por el modelo).
- Web: nombres legibles de intent en Inbox, Etapas, Agente y Analítica (`intentLabel` en lib/labels.ts).
- `scripts/probar-nova.mjs` acepta `NOVA_SLUG=casio-ve`.
- PEN-15678 (Andrés, hilos y Nova) se dividió en PEN-15679…15685; el original queda En proceso hasta cerrar todos.

### 10-dic, tarde: Analítica vuelve a cargar y buscar pedidos por producto (0549–0550, publicado)
- 0549: `app.analytics_build` en una pasada (traspasos con un lateral y SLA de la conversación unida; asesores agrupados por fuente; turnos por hora agrupados). 7 días 10 s → 2,5 s; 90 días 2,8 s (límite de `authenticated`: 8 s). Resultados idénticos salvo el foto en vivo «abiertas ahora». Pestaña Asesores: mosaico «Conversaciones que entraron · solo con Nova · pasaron a un asesor» (PEN-15672).
- 0550: `orders_queue` busca también por producto (prefijo de SKU o todas las palabras del nombre de catálogo contra `order_queue_lines`) y devuelve `match_products`; `orders_products` devuelve `name` (PEN-15673).
- Ojo: en `.env.local` la clave pública es `SUPABASE_ANON_KEY` (no `NEXT_PUBLIC_…`); las pruebas anon deben usarla.

### 10-dic, tarde: respuestas citadas y reacciones como WhatsApp (0548, publicado; meta-webhook, send-message, agent-turn y guardian redesplegados)
- `messages.payload.reply_to` = foto del mensaje citado `{wamid,id,at,author,name,kind,text}` (`motor_reply_ref`, solo service_role); `payload.reactions.customer` = emoji del cliente (`motor_message_reaction`). Backfill de 35 días desde `kenex_motor.webhook_events`.
- Inbox: cita arriba de la burbuja (clic → salta y resalta el original), reacción en la esquina, botón «Responder» al pasar el mouse (solo WhatsApp, ventana abierta, mensaje con wamid); `send-message` acepta `reply_to` y el outbox manda `context.message_id`.
- Nova lee el prefijo «[respondiendo a …]» (`_shared/quote.ts`).

### 10-dic, mediodía: «Más vendidos» y pasar a la otra marca con asesor (0545–0547, publicado)
- 0545: `orders_top_products(country, days 1..30, brand)` (guard pedidos/almacén view) alimenta la tarjeta «Más vendidos» de Pedidos (top 10, por día, stock ONLINE/total, días que alcanza). `kenex_meta.product_label/product_image`; el backfill de líneas ahora cubre pedidos `sale` enviados/entregados de 35 días (cron `kenex-order-lines-backfill` cada 3 min). `orders_stock_alerts` devuelve `name`.
- 0546: `conversation_transfer_targets(conv, p_brand)` lista el equipo de la otra marca; `conversation_change_brand(conv, brand, p_user_id)` cambia marca y asigna a esa persona (validada) en un paso. UI: «Pasar a <marca>…» en el selector de asesor. El canal no cambia (responde por el número original).
- 0547: `conversation_change_brand` exige `brand_ok` de la marca actual para quien asigna sin tenerla (paridad con targets).

### 10-dic, mañana: la agencia sale de la guía impresa (0544, publicado; agent-turn, webchat, meta-webhook, guardian y commerce-lookup redesplegados)

- PEN-15630: SCU30087 se cambió a oficina Zoom (Puerta Maraven); logística imprimió guía ZOOM 1731199702, pero el campo «Agencia» de Odoo siguió en MRW. Nova dijo «MRW» y traspasó un cambio que ya estaba hecho, y el aviso automático de MRW salió con la guía de Zoom.
- La lectura de la foto de la guía (`_shared/dispatch_label.ts`) ahora también da la transportadora (`dispatch_labels.carrier`). Las guías MRW NO traen «MRW» impreso (solo TRACKING + número): número MRW leído ⇒ MRW. Solo ZOOM/TEALCA/DOMESA impresos cambian la agencia de Nova (`agencyFromLabel`) o frenan el aviso (`labelIsNotMrw`, skip `guia_de_otra_agencia`). 810 etiquetas con número leído quedaron como MRW sin releer.
- Probado en vivo: Nova responde «Va por ZOOM, con la guía 1731199702». Pendiente del lado de Kenex: corregir la agencia del despacho DSP/2026/13331 en Odoo.

### 10-dic, mañana: motivo de «No entregado» en WhatsApp (0543, publicado; meta-webhook redesplegado)

- PEN-15652 («no me deja contactarla»): la ventana de 24 h estaba cerrada y el asesor SÍ envió plantillas, pero Meta las rechazó: 131049 (límite de marketing por cliente) y 130472 (número en experimento de Meta). Las usadas eran de marketing («general», «hola_2», «despedida1»). El banner de ventana cerrada y el botón «Enviar plantilla» ya eran claros; faltaba decir por qué no se entregó.
- `meta-webhook` guarda el error en `messages.payload.delivery_error` (RPC `motor_message_delivery_error`, solo service_role); 0543 rellenó los fallidos de 7 días (13). `web/lib/whatsappErrors.ts` traduce los códigos y `MessageItem` lo muestra bajo «No entregado». Al elegir una plantilla de marketing se avisa que puede no entregarse y que para retomar un caso conviene una de utilidad.

### 10-dic, mañana: asesor de cada conversación para «Asesor Especial» (0542, publicado 10-dic)

- Pedido (nota de voz, 10-dic): los «Asesor Especial» (rol a medida con base supervisor: `conversaciones.see_others` + `assign`, sin `usuarios`/`equipo`) reasignan leads de quien está de guardia y no podían separar las conversaciones por asesor.
- Causa: el filtro «Asesor» del Inbox y de Etapas leía `memberships` directo y su RLS solo les mostraba su propia fila (comprobado con RLS simulada: 1 fila; `admin_directory` y `conversation_transfer_targets` sí les funcionan, por eso ya podían reasignar).
- 0542 `conversation_advisors(p_country)`: SECURITY DEFINER con guarda `conversaciones.see_others` (asesor normal y anon → 42501); `fetchAdvisors` la usa. La RLS de `memberships` no cambia.
- Un solo chip `components/AssigneeChip.tsx` (IA · asesor · Sin asignar) en la lista del Inbox y en las tarjetas de Etapas; el chip ya no se recorta en filas llenas.
- PEN-15654 resuelto.

### 10-dic, madrugada: Almacén, Pedidos, Analítica Almacén, rendimiento Inbox/Etapas y Auditor IA (0533–0540, publicado)
Sesión por Telegram (`sesion-1c75ae3e`). Migraciones **0533–0540 aplicadas** en Supabase; Edge Function `guardian` desplegada (`--no-verify-jwt`); publicado en `main` (Vercel).
- **Pedidos (`/pedidos`, 0533):**
  - Nuevo filtro y tarjeta **«Yucas»** (grupo Almacén) para órdenes en `En preparación` o `Sin despacho` que no pueden salir por falta de inventario reservado en Odoo `stock.picking` (`show_check_availability` / `state in ('confirmed','waiting')`, sincronizado cada minuto en `_shared/orders_sync.ts`). Se separan de `En preparación` y `Sin despacho` pero siguen en `Pedidos pendientes`.
  - Subconteo de **últimas 24 h** en las tarjetas de `En preparación` y `Sin despacho`, e ícono **(i)** con popover explicativo en las 7 tarjetas KPI.
  - Todas las columnas ordenables (por defecto `Etapa` descendente = más días primero) y textos de `OrderDrawer` en español claro (sin el confuso `(cancel)` cuando la salida se facturó por PdV).
- **Entrega local / Recepción (`/entrega-local`, 0534):** nueva pantalla para registrar solicitudes de retiro en oficina (pickup) y nueva pestaña **«Entregas locales»** en `/almacen` con ciclo `Por entregar` → `Entregado · falta Odoo` → `Registrado en Odoo` + exportación a Excel + rol `recepcion` y módulo de permisos `entregas_locales`.
- **Menú y diseño full-width:** nueva sección **ALMACÉN** en el menú (`Pedidos`, `Solicitudes`, `Entrega local`, `Analítica almacén`). Se quitó el límite `max-width: 1440px` en `.page` (`prototype.css`) y `maxWidth: 1200` en `RolesView.tsx` para eliminar el espacio muerto a la derecha en todos los módulos (Encuestas, Usuarios, Roles, Configuración, Pedidos, Almacén).
- **Solicitudes de Almacén (`/almacen`, 0536):** rediseño operativo en tarjetas con colores (4 columnas en desktop, 3/2/1 en responsive), botones 1-tap `Verificada` / `Listo`, 4 tarjetas grandes por pestaña (`Bodega`, `Entregas locales`, `Impresión`, `Para ventas`) y leyendas por filtro. Reglas estrictas en `_shared/warehouse.ts`: cancelaciones solo de pedidos confirmados (no cotizaciones), cambios de productos solo confirmados y en WMS (`Preparación`/`Listo para Despachar`), cambios de envío/agencia/dirección/observaciones solo en confirmados sin despachar; se eliminó «Solo monto / guía» y se limpiaron 83 filas viejas de ruido.
- **Analítica Almacén (`/analitica-almacen`, 0535 y 0537):** dashboard ejecutivo para `(0114) ONLINE` basado en los 3 Excel del CEDIS (Meta ≤ 2 días, OTIF, Fill Rate y Quiebres ONLINE, días promedio/mediana, ritmo diario Entrados vs Despachados, por agencia/canal/marca, Top quiebres, Entregas locales y Solicitudes, + Excel de 5 hojas). Módulo de permisos `analitica_almacen` asignado a `admin`, `supervisor` y `almacen`.
- **Tickets Inbox:**
  - **PEN-15621** (`InboxView.tsx`, `app.css`): barra de selección múltiple (`.pickbar`) apilada en 2 filas con botón `Salir` siempre visible + tecla `Escape`.
  - **PEN-15622** (`Thread.tsx`, `MessageItem.tsx`): las imágenes de WhatsApp ya no quedan pegadas en «Cargando…» cuando la fila `media` llega antes del `storage_path`; reintento automático, timeout a 45 s y botón `Reintentar`.
- **Configuración → Conexiones (0538):** monitor de estado **«Inventario Odoo (0114 ONLINE)»** (solo lectura, cada minuto, sin escritura a Shopify) con última actualización, productos monitoreados, disponibles/en cero ONLINE y pedidos Yucas.
- **Rendimiento Inbox y Etapas (0539):**
  - `app.my_scope()` y `app.countries_see_all()` reescritos en un solo pase; `can_see_contact_with` / `can_see_conversation_with` con InitPlans en políticas RLS de `contacts`, `messages`, `media`, `handoffs`, `stage_events`, `conversation_orders`, `conversation_followups`, `conversation_cart_items` y `conversation_channels` (Inbox 30 filas bajó de 689 ms a 29 ms; mensajes sin sort en memoria: 85 ms → ~9 ms).
  - `admin_inbox_counts` incluye `todo` (1 viaje en vez de 2); `cards_cashea` evalúa scope una sola vez; nueva RPC `admin_stage_board_cards` (SECURITY INVOKER) + `cards_cashea` en bloque reducen Etapas de 14–18 viajes a 3–4.
  - Índice `messages_conv_created_desc_idx` `(conversation_id, created_at DESC, id DESC)`, `conv_stage_entered_id_idx` y eliminación del GIN duplicado `conversations_labels_gin`.
  - Inbox frontend: se eliminó la tormenta de `fetchConversation` en Realtime (157k+ llamadas acumuladas) cuando Postgres Changes ya entregó el cambio o la pestaña está oculta; caché de 60 s en `fetchOrders` (`commerce-lookup`) con recarga forzada al asignar/quitar/reintentar. `suppressHydrationWarning` en `<body>` (`app/layout.tsx`).
- **Auditoría IA / Alertas (0540 + `_shared/watchdog_audit.ts`):**
  - `motor_save_turn` sube `tool_calls.result_summary` de 500 a 2.000 caracteres (evita falsos positivos por truncar despacho/guía/Cashea).
  - `watchdog_audit.ts`: nota explícita sobre `estado: confirmado` en Odoo junto a despacho, cambio de `[link de compra]` a `(envió botón con enlace de compra)` y auto-cierre de alertas previas de `auditoria` cuando una nueva revisión da `ok`. Se marcaron revisadas las 14 alertas falsas/ya contestadas (bajaron de 31 a 18 reales).
- **Popup de Reparto en el header (`RoundRobin.tsx`, `admin.ts`, `app.css`, 0541):**
  - Rediseño completo del modal (920 px): 4 KPIs, selector por cola (con conteo de espera y alerta si está bloqueada), filtro de canal de venta (`Cashea`, `Shopify`, `Odoo`, `Al mayor`, `Sin canal`) y filtro de marca cuando la cola cubre ambas, carril visual del Round Robin (`1 -> 2 -> 3...`) ordenado por última asignación real de esa cola, buscador y 3 secciones claras (`Recibiendo ahora`, `En pausa / No pueden recibir`, y `Desconectados y fuera del reparto` colapsable) con desglose de carga desplegable por fila.
  - SQL `0541`: `admin_round_robin` devuelve `presence_status` (separa «Ausente (manual)» de «Desconectado»), `idle_out`, alcance (`brands`, `verticals`, `labels`), `queue_ids` cubiertas y `queue_last_assigned`; `admin_round_robin_queues` añade `waiting_labels`; `admin_set_round_robin` activa solo colas cubiertas por `member_covers_queue` y se limpiaron los `queue_members` activos fuera de alcance.

### 9-dic, noche: PEN-15633/34/36/37 y retiro de pedidos web (publicado 9-dic)
Ramas: `feat/pendientes-9dic-tarde` (ojito, Cashea, Posponer, inventario) y `fix/retiro-pedidos-web` (urgente, solo KB). Migraciones **0530, 0531 y 0532 (KB) aplicadas**; funciones desplegadas: agent-turn, webchat, meta-webhook, guardian (sin JWT), commerce-lookup, send-message, integrations-check, wa-templates. Prompt `2026-12-09.3`: envíos y retiro van primero a kb_search aunque la pregunta sea corta o traiga un pedido (Nova contestaba «¿dónde retiro mi pedido web?» sin buscar).
- **Ojito (PEN-15634):** `PasswordInput` y `PasswordRules` en `ui.tsx`, política única en `lib/password.ts`; en login, bienvenida/recuperación, «Cambiar mi contraseña» y alta de usuario.
- **Número de pedido de Cashea (PEN-15636):** sección `ve-cubitt-pedidos/numero-pedido-cashea` + imagen en `kb/assets.json` (`kb-assets/cubitt/cashea/numero-de-orden-cashea.jpg`) + 2 reglas en el prompt (`PROMPT_VERSION 2026-12-09.1`): adjuntar los recursos de la sección que usa y, si no sabe su número de Cashea, mandar el tutorial. La imagen dice «número de pedido», el pendiente decía «guía de envío»: se hizo según la imagen, confirmar con Kenex. Una plantilla de Meta con esta imagen (para fuera de la ventana de 24 h) no está creada.
- **Retiro (PEN-15639, urgente, conv #3314):** la KB decía que los pedidos web se retiran en Boleíta (decisión del 6-dic). Ahora: pedidos web = solo delivery o envío nacional, sin retiro en oficina ni tiendas (Cubitt y Casio); el retiro en la sede de Boleíta queda solo para compras de la app de Cashea, Cubitt y Casio (así lo ofrecen sus plantillas aprobadas de pedido recibido). El mensaje de las 12:37 en #3314 lo pegó la clienta (entrante): no fue la IA ni un bug.
- **Posponer (PEN-15637, 0530):** botón en la conversación de WhatsApp; el asesor elige cada cuánto (opciones por país en `followup_settings`, VE 24/48/72 h desde 0566, tope 3) y la plantilla. Ver `conversation_followups` en SCHEMA.
- **Inventario cada minuto (PEN-15633, 0531):** `kenex-product-stock` pasa de 10 min a cada minuto. La sincronización Odoo → Shopify (escribir stock en Shopify) NO se hizo: hoy todo es solo lectura por regla, la hace un tercero (Rower/Mercatech) y faltan autorización y claves con escritura.
- **Publicar (en orden):** `git pull`; aplicar 0530 y 0531 con `supa_sql.py`; `kb_build.py --out supabase/migrations/05NN_kb_retiro_y_cashea.sql` y aplicarla; `kb_upload_assets.py`; desplegar `guardian`, `wa-templates` y las funciones que importan `_shared/agent/prompt.ts` (agent-turn); merge a main. Probar con `probar-nova.mjs` «¿Dónde puedo retirar?» y «no sé mi número de orden de Cashea», y con la anon key que `snooze_conversation`/`followup_options` dan 401/403.

### 9-dic, tarde: reparto por alcance de cola y aviso discreto (publicado; 0527–0529 aplicadas; wa-templates v7 y guardian v40)
- **«916 leads por asignar»** (cliente): eran **pedidos** (Pedidos → Pendientes), no conversaciones. Conversaciones que
  esperaban asesor: 8, todas en «VE · Información general», cuyos conectados (Sofía Cabrita, Kevin Bellingham) solo tienen
  Ventas y Pedidos en su alcance. `assign_conversation` ya respetaba el alcance; lo engañoso era `eligible_members`
  (solo miraba la marca): el header decía «Sigue Sofía» y había «cupos libres». En Usuarios, «Colas» era cuántas colas
  tiene la persona, no leads en cola.
- **0527** (`supabase/migrations/0527_reparto_alcance_de_cola.sql`):
  `kenex_meta.member_covers_queue` (marca + embudo de la cola dentro del alcance) en `eligible_members`;
  `admin_round_robin_queues` devuelve `members_out_of_scope` y el panel del Reparto lo explica cuando los conectados
  de una cola no la atienden.
- **Web**: Usuarios con «Carga / tope» (abiertas / tope) y «En colas»; en Editar, aviso en cada cola que su alcance no
  cubre. Pedidos: «Pedidos pendientes». Aviso «sin respuesta del asesor» en la esquina inferior derecha (`Notice` en
  ui.tsx), como máximo cada `TEAM_POPUP_EVERY_MIN` (20) por usuario, compartido entre pestañas.
- **Colas alineadas con el alcance** (en 0527, una sola vez): sale de cada cola quien no la cubre (nunca recibía de
  ella) y entra quien eligió expresamente ese embudo en su alcance (filas inactivas se respetan). «Información general»
  pasa de 0 a 5 disponibles (Yeisy, Gianfranco, Sebastián, McKervin, Andrés Moguea).
- **0528** + `_shared/wa_conversation.ts`: las conversaciones que abre un asesor con plantilla nacían sin `assigned_at`
  (59 al 9-dic); ya se pone al crear y se rellenan con `created_at`. Barbara Tovar con 61/50: 48 las abrió ella con
  plantilla (suyas; el tope solo frena el reparto automático), no es fallo.
- **0529**: la IA a veces entrega conversaciones sin clasificar (embudo vacío); iban a «Información general» pero el
  alcance no coincidía con nadie salvo «todos los embudos». Ahora, al ubicarla en una cola, adopta el embudo de la cola
  (`kenex_meta.adopt_queue_vertical`, en `assign_conversation` y en el barrido). Al publicar: 0 esperando asesor.
- Capturas: `web/tests/tutoriales/out/capturas-0527/` (script `capturas_0527.mjs`: entra con admin@kenex.test por
  enlace de un solo uso, solo lectura).

### Para retomar (cierre del 9-dic, 3 p. m.)
Sesión por Telegram (5315–5322). Todo publicado en `main`, aplicado en Supabase y funciones desplegadas. De más viejo a más nuevo:
- **Inbox** (62d86da): Enter envía, Shift+Enter nueva línea (también en notas; no envía vacío ni durante composición IME).
- **0524** (314b093) solicitudes de Almacén con **todos** los campos del despacho (`DISPATCH_FIELDS` en
  `_shared/warehouse.ts`: fecha, correo, contacto, picking, origen, mapa, ubicación, agencia, archivado, departamento,
  vendedor, etiqueta, Prioridad…). «Prioridad» no deja mensaje en el chatter: ahora se detecta por `write_date`
  (cursor `warehouse_settings.last_dispatch_write`), autor = `write_uid`. El diff ignora campos que no estaban en la foto
  anterior (no inventa «antes» vacíos). La semilla completa los campos nuevos sin pisar la foto vieja.
- **0525** (4b3b23e) y **0526** (0fde60b): arreglo del «Enviando…» colgado (caso de Jeyker «Hacker» Martínez, que
  afectaba a todos). Detalle técnico en `docs/MOTOR.md` §5 «Envíos y llamadas asíncronas». Tres causas:
  1. `send-message` vaciaba las 5 más viejas de la cola (de cualquiera) antes de responder → ahora solo la propia, en segundo plano.
  2. pg_net espera a la llamada más lenta de cada tanda → todas las funciones llamadas desde la base responden 202 y
     trabajan en segundo plano con candado (`kenex_motor.locks`).
  3. La re-toma por `created_at` mandaba dobles (210 con 5 intentos en 6 h) → ahora por `claimed_at` y en orden por conversación.
  Medido después: asesor ≈ 1,4 s, IA ≈ 4 s, sin reintentos; crons (pedidos, almacén) al día y sin errores.

**Abierto (además de los 5 de la sección siguiente):**
1. **23 mensajes «No entregado»** de hoy (21 de IA, 1 de Elizabeth Ortega, 1 de Gilbert Vargas): sin confirmación de
   Meta, NO reenviados (pueden haber llegado). Ofrecí la lista a Gabriel; sacarla de `kenex_motor.outbox` con
   `status='failed' and last_error like 'Sin confirmación%'` unida a conversaciones/mensajes.
2. Posibles dobles enviados a clientes antes de 0525 y un tramo de ~3 min con burbujas de IA desordenadas: no verificable desde Kenex.
3. Vigilar: errores en `net._http_response`, candados trabados en `kenex_motor.locks`, filas `sending` viejas en la outbox.
4. Verificar la primera solicitud real de Almacén por cambio de Prioridad (antes → después).
5. El equipo debe refrescar la página una vez para tomar la versión nueva.
6. La pregunta 1 de la sección 1:45 p. m. (reordenamiento: opción A/B) puede haber cambiado con 0527, que alineó las
   colas con el alcance: revisar quién quedó en «Pedidos y postventa» antes de volver a preguntarla.

### Para retomar (cierre del 9-dic, 1:45 p. m.)
Sesión por Telegram (5200–5314). Todo publicado en `main` y aplicado en Supabase. De más viejo a más nuevo:
- **0507** una conversación con varios canales (85f1436). **0508** Reparto con desglose por asesor: alerta / al día,
  canal y embudo (d2c14d7). **0509** Almacén visible a asesores. **0510** respuestas rápidas creables por asesores
  (cada uno edita las suyas). Acciones masivas del Inbox: reasignar y cerrar varias (0448a7f).
- **Almacén**: filtros por tipo (estado/dirección/productos/monto). **0511** fotos «antes» sembradas. **0513** ya no
  crea solicitudes por la creación de pedidos/despachos (49 viejas rechazadas). **0517** dos pestañas Para almacén /
  Para ventas y «Pedir a ventas» desde el pedido. **0521** pestaña **Impresión**: pedidos con servicio IMPRESION y qué
  imprimir (Shopify: propiedades de la línea, texto/fuente/vista previa; Odoo: nota), tabla `print_jobs`, cron 10 min.
- **Pedidos**: **0514** Productos agrupados por filtro (`order_queue_lines`). **0515–0516** «En preparación» = Estado
  en WMS de Odoo con pedido confirmado y entrega abierta (121 vs 132 del WMS). Detalle con todos los campos de Odoo.
  Tarjetas por área (Ventas / Almacén). **0519–0520** inventario de Odoo (`product_stock`, cron 10 min: ONLINE a mano,
  libre, total empresa) en Productos + alerta de quiebre **solo contra ONLINE** (Gabriel). Columnas ordenables,
  por defecto «Queda» ascendente.
- **0512** popup «se está tardando» del asesor solo con lo suyo. **0518** asistente IA también para el rol Almacén y con
  `order_queue`/`order_queue_lines` legibles por RLS de `pedidos.view` (agente v6 con product_stock y print_jobs).
- **0522** reordenamiento de carga cada 30 min (cron `kenex-rebalance`, ajuste `settings.rebalance`, tarjeta en
  Equipo): más de 35 cede las sin responder a menos de 5, hasta 15, misma cola. Primera ronda movió 2.
- **0523** «Ausente» manual y persistente: `presence_beat` / `presence_set` / `presence_sign_out`, `presence_log`.
  🔴 Hasta el arreglo del 9-dic (6:45 p. m.) el clic en «Ausente» nunca llegaba a la base: `session.tsx` hacía `void supabase().rpc('presence_set', …)` y en supabase-js la consulta no sale sin `then`/`await`; al recargar, el latido devolvía «online». Ahora sale con `.then`, y un latido que iba en camino al cambiar de estado se descarta (`presenceSeq`). Verificado en producción con la cuenta de prueba del asesor: «Ausente» → recargar → sigue «Ausente», con su fila `manual` en `presence_log`.

**Abierto con Gabriel:**
1. Reordenamiento: los llenos son de «Pedidos y postventa» y ahí no hay nadie vacío conectado. ¿A) meter a
   Gianfranco, Sebastián, Yeisy y McKervin en esa cola, o B) dejar que cruce colas dentro de la marca?
2. Alerta de inventario: 58 en quiebre y 100 «cerca». ¿Dejar la alerta solo con quiebres?
3. «Sin despacho»: ¿solo los 160 estrictos + tarjeta «Confirmado, sin WMS» (165) + 283 a «+7 días»?
4. Quiénes son de almacén (para el rol Almacén) y si sumar a Cubitt Ventas a «VE · Información general».
5. Verificar la primera solicitud automática real de Almacén después de 0513 (antes → después correcto).

### Para retomar (cierre del 9-dic, 6:30 a. m.)
Sesión larga por Telegram (5157–5195). Todo está publicado en `main` y aplicado en Supabase; no queda nada a medias.
Lo hecho, de más nuevo a más viejo, está en las secciones «9-dic» de abajo. En resumen:
- **Campañas y plantillas de WhatsApp** (0487–0493): todos los tipos de plantilla creables desde Kenex; ninguna
  campaña a clientes enviada.
- **Aviso de envío MRW ENCENDIDO** desde el 9-dic 00:00 (cron `kenex-order-notify` cada 2 min): manda la guía
  leída de la foto (nunca el CS- de Cashea), solo MRW y MRW CASHEA. Crea la conversación en Información,
  cerrada, y se reabre si el cliente responde. **Al corte no había salido ninguno real** (solo la prueba
  `test:o:81186` a +14075332480): revisar los primeros envíos reales en Pedidos → «Con aviso MRW» y en
  Campañas → Avisos de envío.
- **Ventana de 24 h** real (0494), «/» con plantillas aprobadas, pestaña Variables en la ficha, fichas de chat
  web completadas desde los pedidos.
- **Interfaz**: menú en 5 secciones plegables, Equipo → «Reparto», BCV al pie del menú, header sin CO/PA,
  bandejas del asesor (Mías/Sin asignar), alertas del asesor (solo sus asignadas).
- **Lupa** con pedidos (0495, RLS por candidatos: el asesor pasó de 16–30 s a <1 s). **Excel** de Pedidos
  por filtro. **Reparto** ordenable con filtro por persona.
- **Configuración** → pestañas Conexiones / Alertas y SLA (0497). Popup de alertas grande y ordenable.

**Abierto con Gabriel:**
1. 242 alertas con SLA de 15 min en todas las colas; muchas de más de 1 día (chat web Casio con Elillis,
   Cubitt con Zulay). ¿Subir el SLA de alguna cola, o cerrar/reasignar las viejas? (Se edita en Configuración →
   Alertas y SLA.)
2. Javier Bellingham y Génesis León no tienen marca puesta: ven las dos marcas. Kevin Bellingham ya está solo en Casio.
3. Mercately sigue suscrito a las dos WABA: no desuscribir sin su OK. Instagram espera App Review; el nombre
   visible de los dos números de WhatsApp sigue DECLINED en Meta.
4. El widget de tickets de BoostyDesk queda a nombre de Grupo Rower (decisión de Gabriel: dejarlo así).

**Pruebas Playwright de esta sesión** (gitignored, en `web/tests/tutoriales/out/`): `plantillas_tipos.mjs`,
`plantillas_inbox.mjs`, `menu_inbox.mjs`, `buscador_excel.mjs`, `reparto.mjs`, `asesor_marca_alertas.mjs`,
`alertas_config.mjs`. Se corren con `node <script> ../.env.local <carpeta-salida> [base]` contra `next dev` en
:3108. Ocultan el overlay de Next con `nextjs-portal{display:none}`. Usan `KENEX_ADMIN_*` y `KENEX_AGENT_*`, nunca la
cuenta de Gabriel.

**Lecciones técnicas nuevas:**
- En `search()` y otras consultas sobre muchas filas, la RLS por fila (`app.conv_ok`, `can_see_contact`) es cara
  para el asesor. El patrón que funciona: candidatos con una función `security definer` y RLS solo sobre esos.
- `contacts.doc_number` es una columna oculta para los roles normales: tocarla en SQL con rol `authenticated`
  da error 42501.
- `orders_queue` devuelve filas (setof): PostgREST corta en 1.000, así que hay que paginar con `.range()`, con
  orden estable (`key` al final).

### 9-dic, 6:30 a. m.: Configuración con pestañas y popup de alertas ordenable (77b8b1a, 0497)
- `admin_alert_settings(_set)`: SLA por cola (`queues.sla_first_reply_min`, vacío = 15), `watchdog_enabled/minutes`,
  `advisor_idle_minutes`, `advisor_inactive_release_minutes`; validación en la base. UI: Configuración →
  pestañas Conexiones / Alertas y SLA (`?tab=alertas`).
- Popup de alertas 1.100 px, columnas ordenables (`SortTh` en ui.tsx, también usado por Reparto).
- Kevin Bellingham → marca Casio. Pregunta abierta: 242 alertas con SLA 15 min, muchas de >1 día (chat web
  Casio con Elillis, Cubitt con Zulay): ¿subir SLA o cerrar/reasignar?

### 9-dic, 6:15 a. m.: alertas del asesor (fcc6266, 0496)
- `admin_alerts`: sin `alertas.view` pero con `conversaciones.edit` → `scope='mine'` (solo sus asignadas). El chip sale
  al asesor, sin columna Asesor ni «Marcar revisada». Marca única en header ya regía por `memberships.brands`;
  Kevin Bellingham, Javier Bellingham y Génesis León no tienen marca puesta (ven las dos). Kevin: solo Casio (hecho).

### 9-dic, 6 a. m.: lupa con pedidos, Excel de Pedidos, header sin CO/PA, Reparto ordenable (72bd987, e52667e)
- Migración 0495: `search_orders` (permiso pedidos.view; número Odoo/tienda, Cashea, guía MRW de la foto,
  cédula, teléfono, correo, nombre con índice trigram) y `search()` con grupo `orders`, contactos por WhatsApp de
  la identidad y por cédula, conversaciones por pedidos ligados. Patrón: candidatos por funciones definer
  (`app.search_contact_cands`, `app.search_conv_cands`, `app.conversations_by_refs`) y RLS solo sobre ellos:
  el asesor pasó de 16–30 s a <1 s. `orders_queue`: orden estable (`key` al final) y hasta 20.000 filas.
- Pedidos: botón Excel (todo el filtro, paginado de a 1.000; probado 1.217 pendientes y 2.546 cancelados = base).
  `/pedidos?q=` llena la caja (la lupa abre así el pedido).
- Header: solo países activos. Reparto: columnas ordenables (Carga desc por defecto), clic en persona filtra
  Asignaciones. Pruebas: `tests/tutoriales/out/buscador_excel.mjs`, `reparto.mjs`.

### 9-dic, 5:30 a. m.: menú plegable, Reparto, BCV al pie, bandejas del asesor (3df9dbb)
- Menú en `NAV_SECTIONS` (lib/nav.ts): Atención · WhatsApp y marketing · Agente IA y catálogo · Supervisión ·
  Administración; plegado guardado en `localStorage['kenex.nav.closed']`. «Equipo» se llama **Reparto** en el menú.
- Tasa BCV (`FxRateBadge drop="up"`) al pie del menú; salió del header.
- Inbox del asesor: solo «Mías» (con «N por responder») y «Sin asignar»; admin/supervisor con IA y Esperan asesor.
  Filtros en dos columnas, sin chip de país. Gabriel dejó el widget de tickets como está (a nombre de Rower).

### 9-dic, 5 a. m.: ventana de 24 h, plantillas con «/», Variables, fichas completadas, avisos ENCENDIDOS (0494)
- **Aviso de envío MRW ENCENDIDO** (Gabriel: «sí, enciéndelo, a partir de hoy»): `start_at` = 9-dic 00:00 VET. En Pedidos
  cada pedido muestra «Aviso enviado / entregado / leído / falló» y si respondió; chip «Con aviso MRW» (`orders_queue` con
  `notice_*` y `p_stage='notified'`).
- **Ventana de 24 h**: `window_expires_at` nunca se llenaba (la web la daba por abierta). Ahora lo pone un trigger
  (`last_inbound_at + 24 h`, WhatsApp e Instagram); sin mensaje del cliente = cerrada. Bloqueo en tres capas: web (compositor
  solo notas + botón «Enviar plantilla»), `send-message` (409) y `motor_outbox_enqueue` (excepción si no es plantilla). Si
  el cliente escribe se abre sola. Una conversación cerrada donde se mandó una plantilla en los últimos 15 días se reabre
  cuando el cliente responde (`motor_notice_conversation`).
- **Fichas completadas con el pedido**: `kenex_meta.fill_contact_from_orders` llena solo lo vacío (teléfono, nombre, correo,
  cédula) desde el pedido ligado; trigger en `conversation_orders` (excepto conversaciones `test`). Relleno inicial: 748 fichas;
  736 leads de chat web con pedido ya tienen teléfono. Se revirtieron 26 contactos de conversaciones de prueba.
- **Variables** (pestaña nueva de la ficha, `TemplateVarsTab`): campos de cada plantilla aprobada de la marca, guardados en
  `contact_template_vars`; el aviso de envío y cada plantilla enviada dejan ahí sus valores.
- **«/» en el compositor**: debajo de las respuestas rápidas salen las plantillas aprobadas de WhatsApp; al elegir una se abre
  `SendTemplateModal` con las variables de la ficha y el número de destino. Desde chat web (u otro número) `wa-templates
  send_conversation` (con `phone`) abre o sigue la conversación de WhatsApp de ese número (`_shared/wa_conversation.ts`), se
  la asigna al asesor, copia los pedidos ligados y deja una nota en el origen. Probado a +14075332480.
- **403 de widget-listar-tickets**: el widget de BoostyDesk solo autoriza `kenex.vercel.app`; en local respondía 403. Kenex ya
  no lo carga fuera de producción. **Pendiente con Gabriel**: esa llave del widget está a nombre del cliente Grupo Rower en
  BoostyDesk (los tickets de Kenex quedan como de Rower).

### 9-dic, mañana: plantillas de todos los tipos + aviso de envío MRW (0491–0493, publicado, aviso APAGADO)
- **Plantillas de todos los tipos** (Gabriel: «todas las disponibles en Meta se pueden crear en la plataforma»). El editor de
  /plantillas tiene tres tipos: *Estándar* (encabezado texto, imagen, video, documento o ubicación; botones respuesta, enlace
  fijo o con {{1}}, llamar y cupón), *Carrusel* (2–10 tarjetas de imagen o video, texto y hasta 2 botones) y *Oferta por tiempo
  limitado* (texto de oferta, cuenta regresiva, cupón y enlace). Los archivos se suben al bucket público `campaign-media` y
  wa-templates los manda a Meta por Resumable Upload (`appId` sale de debug_token). `requiredVars`/`missingVars` (edge y web)
  dicen qué hace falta al enviar: imagen, cupón, vencimiento, ubicación, tarjetas; el asistente de campañas los guarda como
  valores fijos y el Inbox los pide con `VarsForm`. **No se puede**: catálogo / producto único / multiproducto / carrusel de
  productos (ninguna WABA tiene catálogo de Meta conectado), GIF (solo MM API), Flows y autenticación (no configurados).
- **Aviso de envío MRW** (0492–0493, `_shared/order_notify.ts`, guardian `{action:"order_notify", dry_run?, test_phone?}`).
  Pedido de MRW o MRW CASHEA que pasa a «enviado» con foto de guía → plantilla de su marca (`actualizacion_de_envio_nacional2`
  Cubitt, `envio_nacional_casio` Casio; {{1}} número de orden = Cashea o SCU/S…, {{2}} MRW, {{3}} guía). La guía es el número
  leído de la foto (dispatch_labels); si Odoo trae otro número MRW distinto, no sale (espera hasta 48 h y se omite). La
  conversación se crea en Información, etapa Respondida (cerrada); `motor_notice_conversation` hace que la respuesta del cliente
  la reabra (meta.ts). Un aviso por pedido (`order_notifications`), tope diario 1500, solo pedidos enviados desde que se
  enciende. Interruptor en Campañas → Avisos de envío (permiso campanas.approve); el cron `kenex-order-notify` (cada 2 min)
  solo llama mientras está encendido. Simulación 9-dic: 40 de 40 con guía; en 39 la foto coincide con Odoo, en 1 Odoo tenía el
  CS- y la foto dio el MRW. Prueba real a +14075332480 entregada y leída (`test:o:81186`). **Encender solo con el sí de
  Gabriel.** Costo ≈ 0,0113 USD por aviso entregado.

### 9-dic, madrugada: Campañas y plantillas de WhatsApp (0487–0490, publicado)
Gabriel: «haz todo el módulo de campañas y plantillas de WhatsApp ahora que ya tenemos todo conectado».
- **Plantillas** (`/plantillas`): las 32 de Meta sincronizadas (Cubitt 23, Casio 9, las creó Mercately). Sync manual, cron `kenex-templates-sync` (:07 y :37) y webhook `message_template_status_update/quality/category` (si la app está suscrita a esos campos). Vista previa tipo WhatsApp, prueba a un número, nueva plantilla con validación local (variables en orden, ejemplos, no empezar/terminar con variable, botón «No quiero promociones» por defecto en marketing) → `wa-templates` {submit} a Meta. Eliminar = DELETE en Meta. Plantillas con imagen en el encabezado: se envían con enlace (campaña), pero **crearlas** desde Kenex aún no (falta el upload de Meta con META_APP_ID).
- **Campañas** (`/campanas`): asistente Mensaje → Audiencia (clientes de Kenex por embudo, etapa, etiqueta, última vez que escribieron, con/sin pedido; o lista de números) → Envío (ya o programada, tope) → Revisión. Conteo en vivo con exclusiones (`audience_preview`), costo estimado (`campaign_settings.marketing_cost_usd`, VE 0,074).
- Ciclo: borrador → `campaign_submit` → aprobación por **otra persona** con `campanas.approve` (`campaign_approve` congela destinatarios en `campaign_recipients` con su motivo de exclusión) → programada → enviando (cron `kenex-campaigns` cada minuto solo si hay algo, guardian {action:"campaigns"}, ~15 msg/s) → terminada. Pausa sola si falla >30 % tras 50 envíos o si Meta pausa la plantilla. Horario sin envíos y frecuencia en «Reglas de envío».
- Exclusiones obligatorias: baja, sin consentimiento (regla por defecto: escribió por WhatsApp a la marca), +1, países sancionados, sin WhatsApp (131026 en 90 días), límite de Meta 24 h (131049), frecuencia, conversación abierta con humano.
- Estados por destinatario desde el webhook (`motor_campaign_status` por wamid), costo por entregado; respuesta dentro de la ventana de atribución → `replied`, la conversación hereda `campaign_id` y se agrega un evento con el texto recibido. Baja por palabra («No quiero promociones», «baja», «stop»…) → `consents` opted_out (trigger en `messages`).
- **Inbox**: con la ventana de 24 h cerrada, botón «Enviar plantilla» (permiso `plantillas.send`; el Asesor lo tiene, sin ver la pantalla de Plantillas). Se guarda como mensaje `kind=template`.
- Permisos nuevos en Roles: `plantillas` (+send) y `campanas` (+approve). Supervisor: ver + aprobar; rol Campañas: crear/editar; Admin: todo.
- Probado: simulación revertida del ciclo completo en SQL, recorrido Playwright (`web/tests/tutoriales/out/campanas.mjs`), un envío real de prueba a +14075332480 (plantilla general de Cubitt). **No se ha enviado ninguna campaña a clientes ni se ha creado ninguna plantilla nueva en Meta**: esperar OK de Gabriel.
- Pendiente: Mercately sigue suscrito a las dos WABA (no desuscribir sin OK); plantillas con imagen desde Kenex; atribución de compras (attributed_order_ref) y clics (click_token) no implementados.

### 9-dic: Roles y permisos + alcance por marca, embudo y etiqueta (0477–0484)
- **Pedido de Gabriel:** dividir a los usuarios por marca y también por embudo (que vean solo sus embudos y etapas), un
  módulo de roles y permisos con todos los módulos (ver, crear, editar, eliminar) y revisar qué falta. Decisiones: roles
  editables + alcance por persona; ver conversaciones de otros = configurable por rol; etapas por embudo completo con un
  permiso aparte para cerrar; Postventa es un solo embudo dividido con etiquetas de colores.
- **Base:** `roles` (permisos jsonb por módulo; los 4 roles de sistema reproducen lo de antes, verificado usuario por usuario),
  `memberships.role_id/verticals/labels`, `conversation_label_defs` (Cashea morado, Web / WhatsApp azul, Al mayor ámbar).
  `app.my_scope/can/countries_can/conv_ok`; 77 políticas RLS por módulo (0478); 23 funciones del rol al permiso (0479);
  etiquetas automáticas por pedido vinculado y por intent `ventas.mayor` de Nova, reparto y transferencias solo a quien
  tiene el alcance (0480); mover a etapa de cierre o cerrar exige `etapas.close` (0481, trigger); tiempo real, media y KB
  por permiso (0482); filtro por etiqueta en contadores (0483); avisos del equipo y barrido de cola según el alcance (0484).
- **Web:** menú por permisos; /roles (matriz módulo × acción con permisos especiales, crear/duplicar/eliminar, pestaña
  Etiquetas con colores); Usuarios con rol editable, marcas, embudos, etiquetas y columna Alcance; etiquetas de color en
  Inbox, tarjetas de Etapas y ficha (activar/quitar); filtro por etiqueta en Inbox y Etapas; botones de crear/editar/
  eliminar según el permiso en cada módulo.
- **admin-users (desplegado):** acepta `role_id`, `brands`, `verticals`, `labels`; nadie da permisos que no tiene ni cambia
  su propio acceso; eliminar cuentas exige `usuarios.delete`.
- **Probado:** Playwright admin + asesor (rol «QA Postventa Cashea»: menú de 5 módulos, solo embudo Pedidos, sin /usuarios
  ni /roles; revertido). SQL en transacción revertida: supervisor con Pedidos + Cashea ve 703 (696 de su alcance + 7 asignadas).
- **Ojo:** el supervisor ahora puede cambiar los minutos de inactividad del equipo (antes solo admin), porque cae en `equipo.edit`.

### 9-dic, madrugada: Configuración → Conexiones (0476, 39ecf24, publicado)
- /configuracion, solo admin: WhatsApp (estado en Meta, calidad, nombre visible, apps suscritas, actividad 24 h),
  otros canales y webhook, Odoo/Shopify/Cashea/cola de pedidos/BCV/IA. RPC `integrations_overview` + Edge Function
  `integrations-check` (JWT, prueba en vivo, solo lectura). Verificado con Playwright: todo responde; el asesor no ve el menú.
- Prueba en el WhatsApp de Gabriel (conversación #2043, Cubitt): saludo + 3 fichas de producto (botón «Agregar al carrito»)
  + foto de guía MRW, todos entregados y leídos.

### 8-dic, medianoche: pedido de la ficha → detalle completo; Etapas con cerradas juntas (0475, 123b8a2, publicado)
- Inbox: clic en el pedido de la ficha abre el panel de /pedidos (OrderDrawer reutilizado; commerce-lookup order_detail
  acepta `ref` + `conversation_id`; fuera de la cola se lee en vivo verificando la conversación por RLS).
- Pedidos y postventa: Escalada (3) → Respondida (4) → Resuelta (5). El tablero siempre pone las cerradas al final, con
  línea divisoria, borde punteado y etiqueta «Cerrada».

### 8-dic, 11:30 p. m.: WhatsApp de Cubitt VE y Casio VE ACTIVO en Kenex (0474) + Pedidos publicado
- **Pedido de Gabriel:** Mercately detuvo sus flujos; activar WhatsApp de Cubitt VE y Casio VE, que Nova responda, revisar
  la entrada de mensajes y leads, y publicar todo en `main`.
- **Hecho:** cuentas `active`, bandejas `active` con `ai_mode='auto'`, cron `kenex-meta-oculto` retirado (0474); la app
  Kenex Platform quedó suscrita también a la WABA de Casio VE. Mercately sigue suscrito a las dos WABA (sus flujos están
  detenidos; si alguien responde desde Mercately, el cliente recibe dos voces): Gabriel: «déjalas por ahora, la desconectamos mañana» → desuscribir Mercately (app 1021106629953634) de las dos WABA el 9-dic, cuando lo confirme.
- **Ajustes de la ruta (meta.ts):** un número que ya existe como contacto se reutiliza (antes se duplicaba por canal);
  las reacciones no despiertan a Nova; ubicación, contacto compartido y sticker llegan como texto legible; las negritas
  `**x**` se envían como `*x*` en WhatsApp y sin formato en Instagram.
- **Verificado en vivo:** primera conversación real (#2029, Cubitt) a las 11:06 p. m.: «Buenos días» → Nova respondió en
  14 s → entregado y leído.
- **Pendiente en Meta:** nombre visible DECLINED en los dos números (siguen conectados, calidad verde, envío normal).
- **Pedidos:** pestaña aparte «Más de 7 días» (decisión de Gabriel): la cola y sus indicadores muestran solo los últimos
  7 días; ~1.330 pendientes viejos quedan aparte.

### 8-dic, noche: módulo de Pedidos (0473) — base y funciones en producción, publicado 8-dic
Pedido de Gabriel: una sola cola con los pedidos pendientes de Odoo, Cashea y Shopify, en tiempo real para los asesores,
con toda la información del pedido. Decisiones (8-dic): solo pedidos en línea (almacén (0114) ONLINE); «listo» = sale con
guía; todos los roles ven toda la cola; solo consulta (lista, enlace al lead y detalle de las plataformas).
- **Hallazgos (solo lectura):** Odoo centraliza todo. Shopify llega completo a Odoo (136 de 136 desde el 5-dic) pero nunca
  marca envío; el envío real está en `logistics.dispatch` (agencia, guía, Salida, seguimiento, etiqueta). Los despachos
  existen desde el 3-nov (935 de 938 pedidos anteriores no tienen): la cola empieza ese día. Los pedidos web pagados con
  Cashea no llevan el número de Cashea en Odoo, solo en la nota de Shopify: se cruza por ahí.
- **0473 (aplicada):** `order_queue` (copia; etapa por trigger: falta en Odoo → por confirmar → sin despacho → en
  preparación → enviado / entregado / devuelto / cancelado; `stage_since`), `shopify_order_refs`, `order_queue_meta`
  (cursor, candado de corrida, aviso de tiempo real), RPCs `orders_queue`, `orders_queue_summary`, `order_queue_get`
  (admin/supervisor/agent del país), crons `kenex-orders-sync` (cada minuto) y `kenex-orders-retention`.
- **guardian `orders_sync` (desplegado):** pedidos y despachos de Odoo por write_date (página por id dentro de cada segundo:
  Odoo trunca los microsegundos y una escritura masiva repetía la página), relectura de los últimos 10 min, pedidos de
  Shopify (nota → número de Cashea, estado del pago) y pedidos de Cashea en línea que aún no están en Odoo.
- **commerce-lookup `order_detail` (desplegado):** ficha en vivo con Odoo (estado, factura, productos, despachos con
  dirección, notas, número MRW y foto de la guía), Shopify (pago, envío, dirección, productos, datos del checkout) y Cashea.
- **Web (local, sin push):** `/pedidos` (menú Atención, todos los roles): indicadores por etapa con el más antiguo,
  pestañas, canal, búsqueda en todas las etapas, enlace al lead (#conversación y asesor), ficha lateral. Se refresca sola
  cuando el guardian termina una corrida (Realtime sobre `order_queue_meta`).
- **Reglas de etapa ajustadas con datos reales:** el despacho manda sobre el borrador (hay borradores cuyo despacho ya
  salió); sin despacho y Cashea «entregada» = Entregado (salió por la caja: facturado en el PdV con la transferencia
  cancelada; 247 pedidos). Fechas de etapa = fecha del hecho en Odoo (foto de la guía, día del despacho, última
  modificación), no la de la sincronización.
- **Carga inicial (8-dic, 10:55 p. m.):** ~18 mil pedidos desde el 3-nov; corrida normal ~2 s por minuto. Pendientes 2.560:
  falta en Odoo 36, por confirmar 547, sin despacho 1.096, en preparación 881; listos hoy 553.
- **Decisión pendiente de Gabriel:** ~1.320 pendientes tienen más de 7 días (774 sin despacho, 357 borradores, 190 en
  preparación). Muestra de los sin despacho: facturados en el PdV con la transferencia de salida cancelada y sin despacho
  (probablemente salieron sin registrarse). ¿Se muestran en la cola, aparte o se excluyen?
- **Para publicar:** commit + push a `main` (la base y las funciones ya están).

### 8-dic, noche: mejoras PUBLICADAS (Gabriel: «publica todo en main»)
Aplicado en producción a las 10:15 p. m. aprox.: migraciones 0469 → 0472, funciones `stt-token` y `asistente`, prompt del asistente v2 (`scripts/asistente-setup.ts`), commit y push a `main`.
Verificado tras 0469–0471: Pedidos · Respondida es `closed`; 0 conversaciones en etapa de cierre sin cerrar; 121 esperan asesor en VE; crons `kenex-close-quiet` y `kenex-meta-oculto` activos; encuesta a 480 min; 4 respuestas rápidas; tilde de «falló» corregida.

#### Meta: app propia conectada (8-dic)
- App **Kenex Platform** (id 1658703525177971), portafolio Kenex (business 517892775330294), **publicada**, categoría Business, política de privacidad de cubitt.com.ve.
- Usuario de sistema «Kenex OS Sync» (122127422199411358), token sin vencimiento. Secretos `META_SYSTEM_USER_TOKEN`, `META_APP_SECRET` y `META_VERIFY_TOKEN` en `.env.local` y en Supabase (appsecret_proof verificado).
- 14 WABA propias de Kenex; Mercately es solo una app suscrita. VE Cubitt: WABA 1624399522146018, phone_id 1130564960131540 (+58 424-6123969). VE Casio: WABA 814895657944226, phone_id 1137228902807235.
- **WhatsApp Cubitt VE: conectado y OCULTO** («déjalo oculto hasta que te diga»). Webhook de la app → `meta-webhook`; la app está suscrita solo a la WABA de Cubitt VE, junto a Mercately (que sigue atendiendo).
  - Las bandejas «Cubitt VE · WhatsApp» y «Casio VE · WhatsApp» tienen `active=false`, `ai_mode='shadow'` y la cuenta en `pending_setup` (no se envía desde Kenex). Cuentas con `external_id`, `waba_id` y `token_secret_name` ya cargados.
  - Los mensajes quedan solo en `kenex_motor.webhook_events` (error «no inbox…»); el cron `kenex-meta-oculto` (0472) los marca procesados para que no se reintenten.
  - Probado con Gabriel: recibido su «Probando Gabriel» en 2 s; enviado un texto por la API directa → sent/delivered/read.
  - **Para activar:** `cron.unschedule('kenex-meta-oculto')`, inboxes `active=true` (y `ai_mode` que decida Gabriel), cuentas `status='active'`, suscribir Casio, reprocesar si se quiere lo guardado, y desconectar Mercately. Corregir antes el nombre visible rechazado (VE y Colombia).
- **Instagram: PENDIENTE, lo retomamos después** (Gabriel: «dejémoslo para después, déjalo anotado»).
  - Webhook de Instagram activo en la app y página Cubitt Venezuela (100920701490254, IG 17841429568009191) suscrita a `messages`. Ninguna otra app estaba suscrita a esa página.
  - Los DM no llegan porque `instagram_manage_messages` está en «Ready for testing» (acceso estándar: solo cuentas con rol en la app). Hace falta **acceso avanzado por App Review**: responder los permisos (`instagram_manage_messages`, `instagram_basic`, `pages_messaging`), video de un DM recibido y respondido en Kenex con una cuenta tester, cuestionario de datos.
  - Casio VE no tiene página ni Instagram asignados al usuario de sistema.

Qué trae:
- Sin «Tomarla yo» cuando ya hay asesor; el admin cambia el asesor desde el selector.
- Reparto: «N en cola» en la barra; indicadores, quién sigue y desglose por cola con quién la bloquea (0468).
- 0469: la etapa es el estado. Etapa de cierre = conversación cerrada (trigger). Pedidos · Respondida pasa a cerrada. Si el cliente vuelve a escribir: primera etapa del embudo y Nova. Nova no cierra si un asesor debe responder. Cierre automático tras 3 h sin respuesta del cliente (Nova → Respondida; asesor en Pedidos → Resuelta, libera su cupo; solo Pedidos e Información; cron `kenex-close-quiet`). Limpieza: 390 se cierran, 14 vuelven con Nova, 4 a «Escalada a humano». Arreglo de la tilde «fallÃ³».
- 0470: encuesta 8 h después del cierre si no se reabrió; nunca a quien ya respondió una. Las conversaciones cerradas no son alerta.
- 0471: respuestas rápidas («/atajo», ruta /respuestas) y dictado por voz en vivo (AssemblyAI streaming v3, US$0,30 por hora de sesión, tope de 5 min por sesión).
- Inbox: sin pestaña «Todas» ni filtro «Estado»; Embudo → Etapa. Asesores: solo «Por responder» y «Esperando al cliente»; Etapas en «mías».
- Ficha del lead en dos pestañas: Pedidos e Info.
- Lista del inbox: fila sombreada en azul cuando el cliente escribió de último (`.cv.client-last`).
- Cashea (verificado 8-dic): la API trae `channel` y `store` por orden y ya se guardan en `cashea_orders`. Hay cuatro tipos: IN_APP («X Marketplace», app de Cashea), WEB_CHECKOUT («Ecommerce Cubitt» / «Casio Web», checkout de la tienda en línea), IN_STORE (tiendas físicas) y REMOTE (venta a distancia; suponemos que es el link manual del asesor, sin confirmar). Nova ya aplica plazos distintos para la app y la web.

### 8-dic, 4:20 p. m.: cola de Pedidos sin repartir (datos, sin código)
- **Análisis pedido por Gabriel.** Había 184 conversaciones esperando asesor; 182 eran de pedidos y el 57 % de los traspasos eran «pedido atrasado».
  - Casi todas son compras en la app de Cashea del 27 al 30-nov (Black Friday), «por confirmar» o confirmadas sin salir del almacén.
  - Solo 15 de las 184 habían recibido alguna vez un mensaje de una persona.
- **Causa.** En la cola «VE · Pedidos y postventa» solo estaban Elillis (en el tope de 50) y Javier (ausente). Zulay estaba solo en Cubitt Ventas y Kevin solo en Casio Ventas, así que 124 conversaciones quedaron sin asignar.
- **Por qué los asesores «no ven todo».** Es la RLS: un `agent` ve lo suyo más lo sin asignar de sus colas activas.
  - Simulado con `set local role authenticated` y los claims de cada uno: Zulay veía 16, Kevin 2, Elillis 177 y un admin 644.
  - Inbox y Etapas aplican la misma regla, así que contadores y tarjetas cuadran. No es un bug.
- **Hecho, con el OK de Gabriel («Mete a los activos y procesa»).** Zulay y Kevin quedaron activos en Pedidos y postventa y en Información general (`queue_members`).
  - El cron los llenó a 50 a las 4:18 p. m.; quedaron 46 en cola.
  - Jesmir es admin y tiene todas sus colas en `active=false`; está pendiente que Gabriel decida si se activa.
- **Recomendado a Gabriel.** Que Kenex dé una fecha de salida por lote, para que Nova responda sola los «¿dónde está mi pedido?».

### Para retomar (cierre del 7-dic, 10:45 p. m.)
Todo lo pedido el 7-dic en la noche está en producción y en `main` (último commit fb91e4f, migraciones hasta 0467). No quedó nada a medio hacer.

**Hecho en esta sesión (detalle en las secciones de abajo):**
- 0463: topes de 50 y reasignación por inactividad.
- Arreglos de Nova 2–7 y espejo de Cashea a 15 días con quién anuló (0464).
- Asistente de análisis para admins, con imágenes (0465).
- «Reasignar sus conversaciones» en Reparto (0466).
- Cashea en la ficha del pedido y preferencia por el pedido vivo cuando hay duplicados en Odoo.
- Barrido Odoo↔Cashea.
- Corrección enviada a #1577.
- Cashea en las tarjetas de Etapas y clic derecho → pestaña nueva (0467).

**Verificar al arrancar:**
1. Que el cron `kenex-cashea-map` responda 200. Revisar `net._http_response` y que `order_cashea_map` crezca.
2. Si María Gabriela (#1577) contestó a la corrección.
3. La primera corrida real de la reasignación por inactividad (0463), con el horario del 8-dic: quién salió del reparto y si las conversaciones se repartieron o quedaron en cola.
4. Si alguien usó «Reasignar sus N» en Reparto. Jesmir quedó fuera del reparto con 50 asignadas, y al cierre no había nadie conectado.

**Esperando a Gabriel:**
- Si se envía tal cual el borrador de respuesta a Patrick en el grupo «Plataforma SAC» (mantener Mercately vs. centralizar en Kenex; él preguntó por Kommo).
- Quién le pasa al equipo de Kenex los 5 desacuerdos Odoo/Cashea: #1236 S72409, #1568 S71410, #1184 S74681, #1249 S69522 y #1494 S70028. Se corrigen en Odoo o en el portal de Cashea; nosotros no escribimos en ninguno de los dos.
- El Excel del barrido (`barrido-odoo-cashea-7dic.xlsx`) se le envió por Telegram. La copia del scratchpad de la sesión puede borrarse. Grupos que esperan asesor: B (14), borradores de D (14), A (#1236) y D entregada en Cashea (#1429).
- Asistente: si se le pone tope diario de gasto y memoria entre sesiones.
- Si Nova mantiene el traspaso a asesor cuando Odoo y Cashea no coinciden.
- Repaso de pendientes por asesor, tema por tema: ya se vio cancelaciones; el siguiente ofrecido es cambios de entrega. El arreglo 1 no se aprobó. El 8 (empaque del reloj y cédula digital) espera datos de Kenex.
- Tokens de Meta.

**Ya verificado, no repetir:**
- La API de Cashea es de solo lectura: no puede cancelar. El portal sí cancela, pero exige reCAPTCHA y MFA, y no se usa.
- CLOSED = «cerrada (completada)» es una suposición nuestra, sin confirmar con Cashea.

**Menor:** `scripts/probar-nova.mjs` a veces no imprime la respuesta.

### 7-dic, noche: asistente de análisis para administradores (0465, en producción)
Pedido de Gabriel (nota de voz): asistente con datos en vivo de la base, Odoo y Cashea, que lea todas las conversaciones; solo para administradores y con conversaciones propias de cada uno.
- **Qué es:**
  - Botón flotante abajo a la derecha que abre un panel al 40 % del ancho (pantalla completa en el móvil).
  - Componentes: `web/components/shell/Asistente.tsx` y `web/lib/asistente.ts`; se monta en `Shell.tsx` solo si `isAdmin`.
  - Tiene botones «Anteriores» (las últimas 30 sesiones propias), «Nueva» y «Detener». Las respuestas llegan por streaming, se ve qué herramienta usa y se pueden descargar archivos (Excel).
- **Motor:**
  - Managed Agent **Opus 5.5 (effort medium)**: `agent_01UXVkQwRcuHhKLxHyY6La5x` v1 en el entorno `env_012Dw6jF7ngfrjnvbcUtpQuX`. Los ids están en `supabase/functions/asistente/agente.json`.
  - Usa la clave `ANTHROPIC_API_KEY` de Kenex, la misma que Nova.
  - Entorno cloud con red cerrada (`allowed_hosts: []`): solo sirve para cálculos y archivos. Los datos le llegan por herramientas propias que ejecuta la función.
- **Herramientas (todas de solo lectura, en `supabase/functions/asistente/tools.ts`):**
  - `consultar_base`: SELECT por la RPC `asistente_consultar`, que es SECURITY INVOKER (aplica la RLS del admin) y de solo lectura. La consulta la revisa `asistente_revisar_consulta` con EXPLAIN VERBOSE, que bloquea funciones de public/app, esquemas internos, `asistente_sesiones` y columnas ocultas. Devuelve hasta 2.000 filas y la sentencia tiene un tope de **8 s** (rol `authenticated`).
  - `ver_tablas`: la RPC `asistente_esquema`.
  - `leer_conversacion`: mensajes en hora de Caracas con autor (cliente, Nova o asesor), traspasos, asignaciones, vigilante, CSAT y pedidos.
  - `odoo_pedido`, `odoo_buscar` y `odoo_leer`: Odoo solo lectura, solo modelos permitidos y sin campos de cédula, RIF, dirección ni secretos.
  - `cashea_orden`: GET en vivo a Cashea. Actualiza la fila del espejo y, si falla, usa el espejo indicando su antigüedad.
- **Aislamiento:**
  - La tabla `asistente_sesiones` (session_id ↔ user_id) tiene RLS de fila propia y la función verifica el dueño en cada acción; una sesión ajena devuelve 404.
  - `asistente_puede()` exige admin de plataforma o membresía `admin` activa; cualquier otra cuenta recibe 403.
  - El agente no puede escribir en ninguna conversación.
- **Costos:** cada conversación tiene un tope de **US$5** (`budget` de la sesión); al llegar, la conversación pide empezar una nueva. En la prueba, dos preguntas (cola de asesores, y el pedido S72647 en Odoo y Cashea) costaron **US$0,20** en total, con 23–24 s por respuesta. No hay tope diario.
- **Cambiar el prompt:** editar `agents/asistente-kenex/system.md` y correr `DENO_NO_PACKAGE_JSON=1 deno run -A --no-lock scripts/asistente-setup.ts`, que sube una versión nueva del agente y reescribe `agente.json`. Después, desplegar la función `asistente`. Las sesiones viejas se quedan en su versión.
- **Pruebas:**
  - `deno test supabase/functions/asistente/` (6 pruebas).
  - De punta a punta con `admin@kenex.test`.
  - La cuenta de asesor recibe 403 y no ve el botón.
  - Capturas de Playwright en escritorio y móvil.
- **Límites conocidos:**
  - Las consultas muy pesadas chocan con los 8 s; el agente lo sabe y las parte.
  - No hay memoria entre conversaciones.
  - Solo hay una cuenta admin de prueba, así que «sesión de otro admin» se probó con un id inexistente.

### 7-dic, noche: arreglos 2–7 del repaso de pendientes por asesor + espejo de Cashea (0464, en producción)
Gabriel aprobó los arreglos 2 a 7 (el 1, no ofrecer persona dentro del plazo, NO; el 8 espera datos de Kenex). PROMPT_VERSION 2026-12-07.3.
- **2 · Envío:**
  - «Interno …» (o Delivery sin agencia) se muestra como «delivery con nuestro motorizado», sin el nombre del personal.
  - MRW CASHEA lleva una nota: es retiro en la oficina MRW elegida, no una contradicción.
  - `kb_search` baja 0,35 la «Guía de Comunicación Corporativa» (0464).
- **3 · `pide_persona`:** solo vale si el cliente lo pidió (`asksForPerson` o palabras como asesor, persona, humano…) o aceptó la oferta de Nova. Si no, el traspaso no se hace y Nova tiene que usar el motivo real (`customerWantsPerson` en tools.ts).
- **4 · Código «CS-…» de Cashea:** `parseOrderRef` lo reconoce (tipo `cashea_guia`) y `findOrderByRef` lo busca en `logistics.dispatch.tracking_code` (solo lectura). Solo aparece si el despacho ya está registrado en Odoo.
- **5 · Links:** el verificador acepta un link ya dado en la conversación (`priorTeamText`) o presente en el texto completo de la sección de KB leída en el turno.
- **6 · Cambio de entrega:**
  - Nuevo motivo `cambio_entrega` (cola Pedidos), con resumen en orden: pedido, modalidad, ciudad, agencia u oficina, dirección.
  - `sale.order.csh_order_id` se lee siempre, así que todo pedido de Cashea trae canal, fecha de compra y tipo de entrega de Cashea.
  - «Acordar con la tienda» (`AGREE_WITH_STORE`) lleva una nota para traspasar con `cambio_entrega`.
- **7 · `pedido_atrasado`:**
  - Cubre salida anulada (ya no se dice «salida anulada»: «una novedad que revisa el equipo»), Devuelto y pedidos confirmados sin salir pasados 5 días hábiles.
  - Los días se cuentan desde la fecha de compra en Cashea si existe.
  - Si Odoo y Cashea no coinciden en la cancelación y la fila de Cashea tiene menos de 3 h, Nova no afirma ningún estado y traspasa. Una fila más vieja no se usa.
- **Espejo de Cashea:**
  - `guardian cashea_sync` acepta `days`. El job `kenex-cashea-sync-deep` (23 y 53 de cada hora) recorre 15 días en tandas de 110 s (el gateway corta a 150 s).
  - Retoma donde quedó (`settings.cashea_sync_cursor`, guardado cada 10 páginas), así que cada orden se refresca más o menos cada hora. Medido: unos 0,5 s por página.
- **Quién anuló en Cashea (msg 5042):**
  - Columnas nuevas `cancelled_by`, `cancellation_reason`, `cancelled_at` y `cancellation_origin` (MERCHANT_WEB, USER o CHECKOUT).
  - `cancelled_by` se guarda solo si lo anuló el comercio (MERCHANT*). Con USER, Cashea manda el nombre del comprador: no se guarda, y se borraron las filas que ya lo tenían.
  - Nova dice «la orden fue anulada en Cashea (la anuló el cliente / la tienda)», sin el motivo.
  - El asesor ve quién, cómo y el motivo en la tarjeta de Cashea de «Asignar orden» y en el resultado de la herramienta.
  - CHECKOUT queda sin «quién».

### 7-dic, 10:30 p. m.: Cashea en las tarjetas de Etapas, pestañas nuevas y corrección a clientes (0467, 2264064)
- **#1577 (María Gabriela):** se le envió la corrección como Nova (pedido S74579 salió el 7-dic, MRW 303100514000235) más una nota interna. Gabriel lo pidió.
- **Revisión de las 418 conversaciones con pedido (30 días):** solo #1577 y #1247 estaban ligadas a un duplicado anulado. Se les ligó el pedido vivo (S74579 y S75603) en `conversation_orders` y `order_refs`. A #1247 se le dijo «en preparación», que sigue siendo cierto.
- **Desacuerdos que hay que corregir en Odoo o Cashea** (nosotros no escribimos en ninguno de los dos): #1236 S72409 (anulado en Odoo, vivo en Cashea), #1568 S71410, #1184 S74681, #1249 S69522 y #1494 S70028 (anulados en Cashea por la tienda, vivos en Odoo).
- **0467:**
  - `order_cashea_map` guarda el cruce referencia de Odoo → orden de Cashea. Lo llenan el guardian (`cashea_map`, cron `kenex-cashea-map` cada 5 min, solo lectura en Odoo, 40 referencias por corrida) y commerce-lookup.
  - `cards_cashea(ids)` devuelve una orden por conversación, la activa primero.
  - Las tarjetas muestran el chip «Cashea · por entregar / entregada / anulada por X / cerrada», en rojo si Odoo y Cashea no coinciden; el `title` trae el detalle.
- **Pestañas nuevas:** las tarjetas de Etapas tienen un enlace encima (`a.kopen`, `draggable=false`: arrastrar sigue funcionando) y las filas del Inbox son `<a class="cv">`. Clic derecho → «Abrir en pestaña nueva»; Ctrl o clic medio también.
- **Prueba en producción:** `web/tests/tutoriales/out/tarjetas-cashea.mjs` y `tarjetas-pedidos.mjs` (18 chips en Pedidos; arrastre, menú y Ctrl+clic bien; 0 errores).

### 7-dic, 10 p. m.: Cashea en la ficha, duplicados y barrido Odoo↔Cashea (c5357bc, d2b7ddc, 546018a, e74bf9a, fdefd82)
- Ficha del pedido: salida cancelada ya no dice «en preparación» (S72409); debajo de cada pedido de Cashea, la orden en Cashea con estado, quién anuló, edad del dato y aviso rojo si no coincide con Odoo (dato < 3 h). CLOSED = «cerrada (completada)».
- Duplicados: 77 órdenes de Cashea tienen 2+ pedidos en Odoo (53 con uno anulado y otro vivo). `findOrderByRef` (Cashea) prefiere el vivo; la ficha marca el anulado como duplicado. #1577: el pedido vivo S74579 salió el 7-dic con MRW 303100514000235 (al cliente se le dijo «cancelado»).
- Asistente: pegar, adjuntar y arrastrar imágenes (hasta 4).
- Barrido de solo lectura (Excel en el scratchpad de la sesión, enviado a Gabriel): 43 anulados en Odoo y vivos en Cashea (26 por entregar), 704 confirmados sin salir ≥5 días hábiles (compras 26–30-nov), 80 anulados en Cashea y vivos en Odoo (17 ya salieron), 312 otras (210 borradores viejos).

### 7-dic, 9 p. m.: «Reasignar sus conversaciones» en Reparto (0466, cbb8ed1)
- `admin_release_user(country, user)`: admin o supervisor saca a alguien del reparto (marca de 0463 con minutes = 0) y sus abiertas vuelven al round robin; sin nadie disponible quedan en cola para `kenex-assign-queued`. Ensayado con Jesmir en transacción deshecha: 50 liberadas.
- Panel Reparto: botón con confirmación en dos clics y «Devolver al reparto»; modales con altura máxima y cuerpo con scroll (la lista no bajaba).

### 7-dic, noche: topes a 50 y reasignación por inactividad (0463, 5fafa56, en producción)
Gabriel eligió la opción A: tope de 50 para todos los asesores activos, y los sin asignar se reparten solos con el cron `kenex-assign-queued` (Jesmir quedó con 50 y 62 en cola).
- **0463:** `advisor_idle_marks` + `kenex_meta.release_idle_sweep()`, con el cron `kenex-release-idle` cada minuto, y solo cuenta dentro del horario.
  - Quien tiene conversaciones esperando y no escribe en ningún chat en `settings.advisor_inactive_release_minutes` (60; 0 = apagado) sale del reparto (`eligible_members` lo excluye; en Equipo dice «Fuera por inactividad»).
  - Sus conversaciones abiertas vuelven al round robin con `assign_conversation(id,'reassign_idle')`.
  - Vuelve al reparto cuando escribe en cualquier chat, o con «Volver al reparto» (`idle_mark_clear`; un admin o supervisor puede limpiarle la marca a otro).
- **Equipo:** tarjeta «Inactividad», editable por admin con `admin_team_settings_set` (lista blanca: release de 0 o 10–480; aviso de 5–480). Probado en producción: guardar 61 y volver a 60 dio 204 y el toast.
- **Usuario:** aviso fijo abajo, «Saliste del reparto por inactividad», con el botón (`TeamPopups.tsx`, `my_idle_mark`).
- **Ensayo** en una transacción deshecha, con horario simulado: habría soltado 52 (Jesmir 50, Kevin 2). Arranca de verdad con el horario del 8-dic.

### 7-dic, 6 p. m.: repaso del día y arreglos (0462, 604b8f0 y 9396a4d, en producción)
Un repaso del día con IA, en solo lectura, revisó 367 conversaciones reales. Nova estuvo estable (0 errores, US$ 1,20). El cuello de botella fue humano: en la cola Pedidos y postventa solo están Elillis y Jesmir, y Jesmir tuvo 8 conversaciones asignadas sin escribir; quedaron 91 clientes esperando. Gabriel pidió el mensaje para Kenex (enviado por él) y **no reasignar**.
- **Encabezado móvil** (604b8f0): cabe en todos los anchos. En el teléfono, el «Ticket» de Boosty va en el menú del avatar. Medir con `web/tests/tutoriales/out/header-movil.mjs` y `hdr-desk.mjs`.
- **0462**, aplicada con `supa_sql.py`:
  - eventos `cerrada_sin_atender` (con skip de encuesta `sin_atencion_humana`) y `asesor_sin_responder` (`settings.advisor_idle_minutes` = 30, solo en horario);
  - `team_popups()` para todo el equipo (`TeamPopups.tsx`);
  - `kenex_meta.is_complaint` (en la auditoría, y un reclamo no cuenta como silencio a propósito);
  - `asks_customer` v2, medido: 4 más de 58 encuestas, todas correctas.
- **Nova** (PROMPT_VERSION 2026-12-07.2):
  - «pendiente de confirmación» para órdenes en draft o sent, con traspaso `pedido_atrasado` pasados 5 días hábiles;
  - los plazos de la app de Cashea van en la nota y Nova dice «compra hecha en la app»;
  - sin promesas de aviso;
  - el verificador acepta códigos ya dichos por el equipo (`priorTeamText`, guías ZOOM).
- **Auditor:** `result_summary` a 2.000 caracteres, `max_tokens` 4.000 y reintento con esfuerzo bajo.
- **Pendiente:**
  - Nova mezcló «3 a 5 días hábiles según la distancia» con el delivery de Caracas.
  - 5 órdenes de Cashea que no están en Odoo ni en Shopify (#1480, #1603, #1291, #1293, #1342).

### Para retomar (cierre del 7-dic, 3:30 p. m.)
Todo lo pedido por Gabriel el 7-dic está en producción y en `main` (último commit de código 3c353ca). No quedó nada a medio hacer.
- **Verificado al cierre:** el catálogo ya dice «rosado claro» para Rosewood (CT-PWANC4, sync de las 3:01 p. m.).
- **Por verificar en la próxima sesión:**
  1. Que Nova ya no diga «rosado tipo madera»: `node scripts/probar-nova.mjs .env.local "hola, ¿de qué color son los audífonos de mi pedido S74370?"`.
  2. El primer caso real de 0461: en `csat_surveys` (`due_at`), revisar conversaciones cuyo último mensaje del equipo sea pregunta; que la encuesta se aplace y no se pierda.
  3. Si Cesar (#1266) volvió a abrir el chat y leyó el mensaje de Nova con la guía.
- **Esperando a Gabriel (de hoy):** si las compras de Casio en la app de Cashea tienen envío gratis; si Nova pasa a asesor los pedidos de la app sin despacho tras 5 días hábiles; que el equipo de Cubitt corrija `custom.spec_3` en Shopify; tokens de Meta (WhatsApp/Instagram, y con eso el aviso al cliente del chat web cuando un asesor le responde); seguridad (repo privado, rotar tokens, límite de gasto en la Claude Console).

### 7-dic, 11 a. m.: revisión de contradicciones, widget Boosty y Belt Bag (b162987, be789fd)
- **Widget de soporte Boosty:** el botón «Ticket» va en el header, justo antes del menú de perfil (`web/components/shell/BoostySupport.tsx`).
  - El script se inyecta una sola vez, con el nombre y el correo del usuario en sesión.
  - Se monta en `#boosty-ticket-slot` y no en `#header`, porque ese id no existe en el panel y el widget habría caído en botón flotante.
  - El Permissions-Policy incluye `display-capture=(self)`, en `next.config.ts` y `vercel.json`.
  - Ticket de prueba PEN-15575 enviado con «¡Ticket enviado!». El formulario trae la prioridad P1 por defecto.
- **Colores del catálogo:** el metacampo `custom.spec_3` de Shopify dice «5 colores» en el Belt Bag y el Backpack, que tienen 6. Ahora `specBullets` cuenta los colores desde las variantes. Falta corregir el metacampo en Shopify; Kenex no puede, porque tiene acceso solo de lectura.
- **Contradicciones entre reglas (revisadas por un agente aparte y verificadas en el código):**
  - Despachos «En ruta», «Entregado» o «Devuelto» sin guía recibían «aún no salió».
  - Un cambio por color o error, o la pregunta «¿y si me llega dañado?», forzaba el traspaso a garantías.
  - La nota prometía una foto de la guía ya enviada.
  - Una orden de Cashea entregada o de tienda física recibía la nota de «en proceso».
  - Si Cashea no respondía, Nova podía decir que la orden no existía allí.
  - Las compras de Casio por la app de Cashea remitían a una sección de la KB de Cubitt.
  - También: «avisarle» de reposiciones sin ningún mecanismo de aviso, «a la brevedad» y «distribuidor oficial» para Cubitt.
  - Todo corregido y probado en vivo.
- **Pendiente de Gabriel (KB):**
  - `tiendas.md` («envío gratis en compras mayores a USD 100», «3 a 5 días hábiles») choca con `envios.md` («USD 100 o más», «el mismo día en Caracas»).
  - Casio no tiene sección de envíos para compras en la app de Cashea.
  - `casio/tiendas.md` dice que no se den horarios de tiendas, pero `reparaciones.md` los publica.

### 7-dic, 2:30 p. m.: productos del pedido (#1266) y encuesta con pregunta abierta (#1204)
- **#1266, «¿de qué color son los audífonos de mi pedido?»:** Nova solo recibía estado y despacho; buscó en el catálogo y le ofreció comprarlos. Ahora `odoo_order_by_ref` trae `productos` (líneas de `sale.order.line`, agregado a la lista de modelos de solo lectura, o `pos.order.line`; sin líneas de envío) nombrados desde el SKU del catálogo (`bySku`) con su color, sin precios. Regla de postventa en el prompt (PROMPT_VERSION 2026-12-07.1). Colores de Cubitt sin español: Rosewood = rosado claro (visto en la foto), Burgundy/Maroon = vinotinto, Champagne, Terracotta, Espresso, Mauve, Gun Metal; el conteo de colores usa el nombre original. Probado en vivo. Por pedido de Gabriel se le escribió a Cesar como Nova con el color y la guía 303101610000488 (salió el 7-dic 12:38 p. m.), con la foto.
- **#1204, encuesta tras una pregunta sin respuesta (0461):** la asesora preguntó «¿cambiar el color o cancelar?», la conversación se cerró 1 h después (sin cambio de etapa: parece el botón viejo «Resolver» de una pestaña sin recargar) y la encuesta salió 10 min después. `csat_dispatch` ahora espera (hasta 24 h) si el último texto público es una pregunta del equipo que no es de cortesía (`kenex_meta.asks_customer`). Probado con un bloque revertido. Pendiente de fondo: el cliente del chat web no se entera de una respuesta si ya cerró el chat (aviso por WhatsApp cuando estén los tokens de Meta).

### 7-dic, 10:30 a. m.: vigilante, Cashea por API y repaso de todas las conversaciones, en producción
Migraciones **0459** (vigilante + espejo de Cashea) y **0460** (encuesta en espera) aplicadas con `supa_sql.py`, fuera del registro de `migrate.py`. Funciones desplegadas: agent-turn y webchat (`--no-verify-jwt`), commerce-lookup, analytics-jobs, csat-insights y **guardian**, que es nueva y lleva JWT con secreto interno. Para desplegar se usa `npx -y supabase@latest functions deploy <f> --project-ref pfmorgdfdalskqetysax --use-api --yes`, porque la CLI no está enlazada.

**Vigilante (decidido por Gabriel: «Reintenta y alerta»; auditor «Solo conversaciones con riesgo»):**
- `watchdog_sweep()` corre cada minuto en SQL. Si a los 3 minutos (`watchdog_minutes`) un cliente sigue sin respuesta, o Nova se bloqueó y el cliente solo recibió el mensaje de espera, relanza a Nova una vez. Si a los 3 minutos siguientes sigue igual, pasa la conversación a una persona y levanta una alerta.
- También alerta cuando una conversación se cierra con el último mensaje del cliente sin contestar, o cuando Nova está detenida (tope de turnos, presupuesto o IA apagada).
- Probado en vivo con las conversaciones #1282 y #1283: las dos se relanzaron y Nova respondió bien. En producción ya reprocesó #1296.
- Auditor IA: `guardian` (acción `audit`) corre cada 2 minutos sobre `watchdog_audit_candidates`, es decir, solo conversaciones con señales de riesgo. Usa Haiku 5.5 con salida estructurada y, si encuentra algo, crea una alerta de tipo «auditoria». Nunca le escribe al cliente.
- Las alertas aparecen en el chip de Alertas (tipo `vigilante`) con el botón «Marcar revisada» (`watchdog_resolve`). Tablas: `watchdog_events` y `watchdog_audits`.

**Cashea por API:**
- `cashea_orders` es un espejo local de la API de Cashea, sin datos del comprador. `guardian` lo sincroniza (acción `cashea_sync`) cada 5 minutos, con una pasada más profunda cada hora.
- Respaldo del 23-oct al 7-dic: 60.421 órdenes (41.604 en tienda, 15.013 en la app, 3.147 web y 657 REMOTE).
- Nova y el buscador del asesor buscan en este orden: Odoo, la nota de Shopify (compras web), el espejo de Cashea y, por último, la API.
- El buscador del asesor muestra una tarjeta «solo en Cashea».
- La ficha del pedido ahora dice dónde se compró (`compra_cashea`) y qué plazos aplican. La app de Cashea tiene plazos distintos a los de la tienda web, y Nova estaba aplicando los de la web a compras de la app (#1248, #1274).

**Repaso de las 106 conversaciones reales desde el 5-dic** (`scripts/repaso_auditoria.ts`; costo USD 0,066): 19 marcadas, revisadas a mano. Los hallazgos de fondo, ya corregidos:
- **Traspasos anulados:** el filtro de traspasos «de sondeo» (`isNoopHandoff`) buscaba «aún no» en todo el resumen. Anuló los 8 traspasos rechazados desde el 5-dic, y los 8 eran reales (por ejemplo, el cliente aceptó una persona y nadie llegó). Ahora solo cuentan las frases sobre el traspaso mismo, y nunca con `pide_persona`.
- **Fecha de salida:** se entregaba como «2026-12-01 16:08» y Nova se equivocaba de hora y de día de la semana (#1178, #1263). Ahora llega escrita: «martes, 1 de diciembre de 2026, 4:08 p. m.».
- **Encuesta de satisfacción:** salía mientras el cliente esperaba a un asesor, porque Nova pone la etapa «Respondida», que es de tipo cerrada (#1248). Desde la 0460, la encuesta se pospone mientras `awaiting_advisor`.
- **Auditor:** el filtro de teléfonos tapaba dígitos de guías, y los resultados cortados se marcaban como error. Ahora una guía leída de la foto vale como fuente, y «Nova pidió un dato y el cliente no contesta» se considera ok.

**Mensajes enviados como Nova** (por pedido de Gabriel: «Sí, como Nova»):
- #1237 y #1241: el traspaso que aceptaron ayer no se hizo; ahora están con una persona.
- #1152: corrección; el código CS-… es la referencia de Cashea, no la guía.
- #1274: corrección del plazo de la app de Cashea.

**Para Gabriel:**
- #1160: una asesora la cerró sin contestar.
- #1126: prueba o abuso; tiene alerta abierta.
- #1259, #1261 y #1265: los lleva una persona.
- Belt Bag (#1230, #1232): la ficha de Shopify dice «5 colores» y hay 6 variantes.
- Hay 4 encuestas enviadas en las últimas 24 h a clientes que esperaban a un asesor; fueron antes de la 0460.

### 7-dic: revisión de 5 casos de pedidos (capturas de Gabriel), en producción
Migración **0458** aplicada con `supa_sql.py` (fuera del registro de `migrate.py`, como 0440–0457). Funciones desplegadas: agent-turn y webchat (`--no-verify-jwt`), commerce-lookup, analytics-jobs, catalog-sync y csat-insights. Cada caso se probó en vivo con `scripts/probar-nova.mjs`. La opción `>>` del script manda un mensaje 3 s después del anterior sin esperar a Nova.
- **#1244, mensaje perdido:** «1️⃣SCU 29995» llegó mientras Nova respondía y nunca se procesó. `motor_context` marcaba como nuevo solo lo que entraba después de la respuesta de la IA, y esa respuesta se guarda al terminar. Ahora el corte es `conversations.ai_seen_until`: el último mensaje entrante que leyó el turno, que `turn.ts` manda como `seen_until`. Afectó 8 mensajes reales en 6 conversaciones el 5 y 6-dic. Además `parseOrderRef` quita los emojis (1️⃣ lleva un dígito).
- **#1245, falso positivo de `promised_without_tool`:** «Vamos a revisar tu pedido. ¿Me compartes el número?» se bloqueaba. Si la respuesta le pregunta algo al cliente (¿…?), ya no cuenta como promesa incumplida.
- **#1183, falsos positivos de `denied_without_catalog` y `unbacked_status`:** «aún no tenemos el número de guía» se leía como que negaba un producto, y «no ha sido enviado» como un estado sin respaldo. Las oraciones sobre guía, pedido, envío o datos ya no cuentan como negación de producto. Un estado negado se marca solo si la herramienta dice que sí ocurrió. La nota del despacho MRW CASHEA sin guía cargada pedía «di que en la foto…» y no había foto: ahora dice que está en preparación y aún no salió. La nota «no afirmes que ya fue entregado» respaldaba sin querer un «fue entregado» falso; se cambió.
- **#1246, la guía decía «audifonos»:** en Odoo, el campo Guía tenía texto libre. Si no tiene al menos 6 dígitos seguidos, no se da como guía y se lee de la foto. En Odoo hay 11 despachos así (DSP/2026/06968 «audifonos», 10425 «c», oficinas de Zoom, «dia lunes», Yummy): se le pueden pasar a logística.
- **#1251, compra web con Cashea:** el cliente dio el número de Cashea. Las órdenes web de Odoo nunca traen `csh_order_id` (0 de 2.266 SCU desde el 1-nov). El número vive en la nota del pedido de Shopify («cashea_order_id: …»). Nuevo puerto `webOrders` (`ShopifyWebOrdersPort`, solo lectura, primero la tienda de la marca de la conversación) → SCU/SCA → Odoo. Se usa en `odoo_order_by_ref`, la factura y `request_identity`. Falta lo mismo en el buscador del asesor (`commerce-lookup` / `searchOrders`). La nota de Shopify también trae «guia MRW: …» de las órdenes web (otra fuente de la guía, sin usar).
- **Mensajes enviados como Nova** (autor `ai`, por pedido de Gabriel): #1244 Fabian (SCU29995 confirmado, aún sin salir), #1183 Oriana (S73840, MRW registrado, aún sin salir), #1245 Osderlys (pedirle el número), #1246 Oscar (guía 303100511000463) y #1251 David (SCU29441, salió por MRW el 3-dic, guía 303100709001307, con la foto). Son del chat web: los ven al volver a abrir el chat.
- **Para Gabriel, sin tocar:** a #1160 la resolvió una asesora (Elillis) sin contestar «¿Tienes respuesta sobre mi pedido?» (SCU22348). #1126 parece una prueba sin la etiqueta `test` (ráfagas de preguntas frecuentes e insultos).
- **Visto de paso, sin resolver:** el 2,3 % de los turnos (16 de 685 en 3 días) necesita dos reintentos porque la respuesta llega vacía; 12 de ellos son después de una consulta de pedido, con 9,7 s de latencia frente a 5,1 s. Además hubo 5 reescrituras por `internal_leak`.

### Sesión del 6-dic, 1:30 p. m. en adelante (Telegram)
- **Odoo: producción ya usa el usuario de API de solo lectura** `sistemas@kenextrading.com` (uid 229) desde el 6-dic ~2:40 p. m. (Supabase secrets `ODOO_USER`/`ODOO_API_KEY` y `.env.local`; el anterior, uid 14 = admin real, quedó como `ODOO_OLD_*` solo para volver atrás: pedir a Kenex que revoque esa clave). Kenex le dio lectura de `account.move` limitada a facturas/NC de cliente. Dos campos que el usuario no puede leer se resolvieron por código (`_shared/odoo.ts`): `sale.order.pos_order_line_ids` → `pos.order.line` por `sale_order_origin_id`; `sale.order.invoice_ids` (pide `account.move.line`) → `account.move` por `invoice_origin`. Paridad verificada con `scripts/odoo_paridad_usuario_nuevo.ts` (1.292/1.292 iguales en 248 pedidos de todos los tipos, 106 facturas) y en vivo con Nova (factura por PdV y directa).
- **Colapsar menú y lista de conversaciones** (daf0509): flecha a media altura en cada borde, ≥768 px; preferencia por usuario (`lib/panelPref.ts`); atajos «[» lista y «]» ficha.
- **Asignar orden de Odoo desde la ficha** (0453, 84eecb9): `conversation_orders` + `link_conversation_order`/`unlink_conversation_order` (permiso `app.can_edit_conversation`, audit_log); búsqueda y alta por `commerce-lookup` (`action: search|link`, vuelve a buscar la orden en Odoo antes de guardar). Nova recibe `linkedOrders` en el contexto, consulta sin pedir el número y no cuenta para el tope de consultas sin verificar. Decisiones de Gabriel: solo la orden (no vincula el cliente de Odoo), datos sensibles siguen con verificación, asignan asesor asignado/supervisión/admin. Probado de punta a punta (`web/tests/tutoriales/out/asignar.mjs`).
- **Analítica** (pedido de Gabriel 6-dic, 0454, `/analitica`, admin y supervisión): una sola lectura agregada, RPC `admin_analytics(p_country, p_brand, p_from, p_to)` (security definer con chequeo de rol y marca, máx. 400 días, días cortados en `countries.timezone`, excluye conversaciones con etiqueta `test`, ~0,7 s). Devuelve KPIs del periodo y del anterior de igual duración (variación en cada tarjeta), serie diaria, mapa de calor día×hora de mensajes entrantes, canal/marca/tema, agente IA (contención, traspasos por motivo, turnos, latencia, 1.ª respuesta, costo, bloqueos), tiempos (1.ª respuesta humana tras el traspaso, respuesta del asesor, resolución, p50/p90, SLA de la cola o 15 min), estado ahora, tabla por asesor (recibidas, atendidas, mensajes, 1.ª respuesta, respuesta, resueltas, abiertas, ventas, monto, pedidos, encuesta), ventas (embudo de Ventas por etapa más lejana, ganadas/perdidas con motivo, links de compra con monto `cart_checkout.subtotal_usd`, pedidos asignados con monto, Bs. a USD con `app.fx_on`), postventa y garantías por etapa (ahora y en el periodo), encuestas y top 10 (intenciones, productos que Nova ofrece por fichas enviadas, productos de interés `conversations.products`, carritos). Pantalla `components/admin/AnaliticaView.tsx` con 8 pestañas. Definiciones: «solo Nova» = sin traspaso y sin mensaje de asesor; respuesta del asesor = desde el primer mensaje del cliente después del último mensaje del asesor o del traspaso (los mensajes de espera de Nova no detienen el reloj); venta ganada = paso a la etapa `won`, monto = carrito de la conversación. El origen de los pedidos (`conversation_orders.source`) se completó en 0455–0457 (ver abajo). Datos reales: solo hay chat web desde el 5-dic, así que todavía no hay periodo anterior para comparar. Probado con Playwright (`web/tests/tutoriales/out/analitica.mjs`, claro/oscuro, 1440/820, sin errores).
- **Ojo:** las migraciones 0440–0454 se aplicaron con `supa_sql.py` y NO están en `kenex_meta.applied_migrations`: no correr `migrate.py` sin `--status` hasta registrar su checksum.

- **Analítica, segunda parte** (Gabriel 6-dic: «hazlo e incluye las otras que se le pueden sumar»; 0455, 0456 y 0457, commit 5bc5e7a). Todo se aplicó con `scripts/supa_sql.py` (fuera del registro de `migrate.py`).
  - **Detección automática de pedidos**: el cron `kenex-orders-attribution` (minutos 11 y 41) llama a `analytics-jobs` `{action:"attribution"}`. Busca pedidos de Odoo hechos entre 30 min antes y 7 días después de un link de compra (`cart_checkout`), primero por el número de orden que el cliente dio en el chat y luego por el teléfono, correo o cédula del contacto o del checkout (`ordersByIdentity` en `_shared/odoo.ts`, solo lectura). Los guarda con `motor_link_order_auto`, con `source='auto'` y `summary.matched_by`. La verificación con `scripts/odoo_attribution_check.ts` dio 112/112. Por ahora no hay candidatos reales: todos los links fueron de prueba.
  - **Orden consultada** (0456): cuando Nova encuentra una orden por número (`order_lookups.found`), un trigger la amarra a la conversación con `source='consulta'`. El backfill creó 65. Es postventa: no cuenta en Ventas ni en los pedidos del asesor; se muestra en Postventa («Órdenes consultadas»). Si después se detecta que vino de un link, pasa a `auto`; si un asesor la asigna a mano (0457), pasa a `manual`. Nova solo carga como «asignadas» las manuales (`turn.ts`). La ficha muestra el origen: «Asignada por X», «Detectada sola (por teléfono…)» o «La consultó el cliente».
  - **Sin respuesta**: `admin_kb_gaps` reúne lo que Nova no supo responder: traspasos `kb_sin_respuesta` o `fuera_de_alcance_repetido`, búsquedas de catálogo o de la base sin resultado, y respuestas de «no tengo información». El botón «Agrupar con IA» (`analytics-jobs` `gaps`, Haiku 5.5, 10 por hora y mínimo 3 casos) agrupa por tema con «qué documentar» y guarda el resultado en `kb_gap_insights`.
  - **Alertas**: `admin_alerts(p_country)` lista las conversaciones con el SLA vencido y las que pasaron a humano sin asignar. Se ven en un chip en la barra superior (`components/shell/Alerts.tsx`, solo admin y supervisión, cada 60 s) con aviso opcional del navegador.
  - **Resumen semanal**: el cron `kenex-analytics-digest` corre los lunes a las 12:00 UTC (8 a. m. de Caracas) con la semana lunes a domingo anterior y se guarda en `analytics_digests`. También hay un botón «Generar ahora», que exige acceso a ambas marcas y tiene un límite de 6 por hora. Usa Haiku y solo recibe cifras agregadas. El correo va a `settings.analytics_digest_recipients` (`{"VE":[…]}`, lo edita el admin de plataforma); **está vacío**. **Resend necesita el dominio verificado**; mientras tanto el estado queda `sender_unverified`.
  - **Turnos**: `presence_slots` registra la conexión cada 5 minutos por trigger desde el heartbeat, desde el 6-dic a las 3:50 p. m., y se depura por cron (`kenex-presence-slots-retention`). La pestaña compara traspasos por hora con asesores conectados o que escribieron, y marca las horas sin cobertura. Las cuentas `@kenex.test` no cuentan.
  - **Exportar a Excel**: `web/lib/xlsx.ts`, sin dependencias, 12 hojas.
  - Playwright: `web/tests/tutoriales/out/analitica2.mjs` (pestañas, Excel, alertas, ficha), sin errores.

### Lo que se hizo el 6-dic por la tarde (Telegram con Gabriel)
- Construido y en producción: encuesta NPS + módulo Encuestas (0448–0449); funciones de producto desde la ficha (`en_la_ficha`); Shopify como fuente de la verdad + sincronización incremental cada 5 min (0450); «Cerrar conversación»/«Reabrir» y mover de embudo (0451); foto de la guía y número de MRW en Cashea (0452). Detalle de cada uno en la sección 1.
- Mensajes enviados a clientes por pedido de Gabriel (como Nova, autor `ai`):
  - **#1158 (Alejo):** corrección; VITA AI = asistente de IA; el AURA Gen 2 (AURA 2) sí trae música sin conexión; HRV con Health Snap.
  - **#1152:** respuesta pendiente sobre termos (Tumbler Spill-Free 40 oz ≈ 1,18 L a USD 35, más el Hydro Bottle 24 oz); Nova lo había dejado esperando.
  - **#1172:** corrección de la guía (el CS-… es de Cashea; MRW 303100502000089; salió el 6-dic a las 12:25 p. m.) con la foto de la guía. Es del chat web: el cliente lo ve solo si vuelve a abrir el chat.
- Hallazgos de la auditoría de Shopify, reportados a Gabriel y sin resolver: 16 productos activos sin publicar en la tienda online (Nova no los ofrece); los atributos de categoría de Paw Patrol dicen música sin conexión y control por voz, pero la descripción no.
- Hallazgo en Odoo: en MRW CASHEA el campo «Guía» trae el código de Cashea (CS-…) en ~7.256 despachos; el número de MRW solo está en la imagen. Nova lo resuelve leyendo la imagen; el equipo de logística podría guardarlo en Odoo.

## 1. Qué está en producción

| Pieza | Dónde | Estado |
|---|---|---|
| Admin web (Next.js 16.5) | https://kenex.vercel.app · Vercel team `kenextrading`, proyecto `kenex`, Root Directory `web` | Cada push a `main` despliega solo |
| Chat web público | `/c/cubitt-ve`, `/c/casio-ve` | Texto, carrito, notas de voz, fotos (cámara/galería) |
| Base de datos | Supabase `pfmorgdfdalskqetysax` (us-east-1, PG17) | Migraciones 0001–0110, 0200–0204, 0300–0308, 0400, 0410, 0430–0452 aplicadas |
| Edge Functions | webchat, agent-turn, meta-webhook (sin JWT); send-message, commerce-lookup, catalog-sync, admin-users, csat-insights (con JWT); fx-rates (sin JWT + `x-kenex-cron`) | Todas redesplegadas el 6-dic (agent-turn, commerce-lookup y catalog-sync por última vez a la 1 p. m.) |
| Agente | "Nova", Claude Haiku 5.5, Messages API, prompt `2026-12-06.16` | ~4–6 s p50 de motor, ~USD 0,001 por turno |
| Crons | `kenex-catalog-sync` (30 min, completa), `kenex-catalog-sync-delta` (cada 5 min), `kenex-csat-dispatch` (cada minuto, ACTIVO), reparto de cola, tasa BCV, barrido del motor, particiones | Ver `cron.job` |
| Repo | https://github.com/SistemasKenex/kenex (PÚBLICO por decisión de Gabriel) | Nunca subir secretos |

### Nuevo el 6-dic (probado en producción)
- **Foto de la guía de despacho y número de MRW en Cashea** (pedido de Gabriel 6-dic, caso 1172; 0452): Odoo guarda la guía térmica de cada despacho (`logistics.dispatch.label_image`, PNG; la tienen ~99 % de los envíos por MRW, MRW CASHEA, ZOOM y TEALCA desde el 6-nov; las entregas internas no). Cuando Nova da la guía, el sistema adjunta la foto en el mismo turno (`pickLabels`: el número de la guía aparece en la respuesta, o habla de «la guía» y hay un solo despacho), sin verificación extra (decisión de Gabriel: igual que el número). No se reenvía la misma guía en 6 h. Copia maestra en `media/labels/VE/<despacho>-<epoch>.png` (solo admin/supervisor) y copia por conversación en `inbox/VE/<conversación>/…` con su fila en `media` (la crea `motor_save_turn` para respuestas `image` de la IA), así se ve en la bandeja y en el chat web; WhatsApp/Instagram la firman al enviar. En **MRW CASHEA** el campo «Guía» de Odoo trae el código de Cashea (CS-…, ~7.256 despachos) y el número de MRW solo está impreso en la imagen: Haiku 5.5 lo lee una vez por guía (debe leer el mismo número arriba y abajo; ~USD 0,00013) y queda en `dispatch_labels`; Nova da ese número como guía y el CS como referencia de Cashea; el panel de pedidos de la bandeja también muestra el número de MRW. Fecha: Nova decía «enviado el 2-dic» con la fecha de registro del despacho; ahora usa `fecha_salida` = `label_image_date` (cuando se cargó la guía). Probado: 9 guías de Cashea leídas bien (revisadas contra la imagen) y conversación de prueba por chat web con la foto en la bandeja (Playwright). PROMPT_VERSION 2026-12-06.16.
- **Encuesta de satisfacción + módulo Encuestas** (pedido de Gabriel 6-dic; decisiones A1 B2 C1 D1; 0448, 0449): al cerrar (etapa ganada/perdida/cerrada, incluida «Respondida», o estado resuelta) se crea una encuesta por conversación (`csat_surveys`, trigger `kenex_meta.csat_on_close`, solo si el cliente escribió y en webchat/WhatsApp/Instagram). El cron `kenex-csat-dispatch` (cada minuto, `csat_dispatch`) la envía cuando la conversación sigue cerrada y lleva `csat_delay_minutes` (10) sin mensajes —Nova marca «Respondida» tras cada respuesta, por eso espera silencio (0449)—; máximo una por cliente cada `csat_cooldown_days` (7); WhatsApp/Instagram solo dentro de 24 h; si se reabre se cancela y revive al volver a cerrar. Pregunta NPS 0–10 + comentario opcional: en el chat web sale como tarjeta (`components/public/Csat.tsx`); en WhatsApp/Instagram con enlace a `/s/<token>` (página pública noindex). Si el cliente responde en el chat solo con un número («9», «10/10», «8, muy bien…») dentro de 24 h, queda registrado (trigger `csat_from_reply`). Respuestas editables 24 h, vencen a los 14 días; cada respuesta deja una nota privada en el hilo. Nova ve la encuesta en el historial y agradece en una frase. Módulo **Encuestas** (supervisor y admin, `/encuestas`): NPS con promotores/pasivos/detractores, tasa de respuesta, promedio, por día, distribución, por asesor/cierre/canal/marca, motivos de no envío, lista de respuestas con filtros y enlace a la conversación, y «Analizar comentarios» (Edge Function `csat-insights`, Haiku 5.5, con JWT, ≥3 comentarios, 10/h por usuario; guarda en `csat_insights`; ~USD 0,001 por 5 comentarios). Ajustes en `settings`: `csat_enabled`, `csat_delay_minutes`, `csat_cooldown_days`, `public_app_url`. Probado de punta a punta en producción con Playwright (tarjeta, enlace, nota, módulo, análisis) y datos de prueba borrados.
- **Cerrar conversación, reabrir y cambio de embudo** (pedido de Gabriel 6-dic, 0451): el botón «Resolver» ahora es «Cerrar conversación»: `close_conversation` mueve a la etapa de cierre del embudo y marca resuelta; si el embudo tiene varias (Ventas: Ganada/Perdida; Garantías: aprobada/rechazada) se elige en un modal (Perdida pide el motivo); si ya está en una etapa de cierre, solo la resuelve. «Reabrir» (`reopen_conversation`) la devuelve a la etapa abierta en la que estaba antes del cierre (según `stage_events`) o a la primera del embudo. Permisos: `app.can_update_conversation` (misma regla que la política UPDATE + marca). Cambio de embudo: el selector de etapa muestra «Mover a otro embudo» con las etapas abiertas de los demás embudos (`move_stage` con `p_vertical`); la conversación pasa también a la cola de ese embudo (el asesor asignado se queda). La IA ya no cambia el embudo ni la etapa después de una decisión de una persona (`move_stage` bloquea a la IA con `stage_actor = 'user'` en cualquier embudo y `motor_save_turn` deja de reescribir `vertical`). Probado con transacción revertida y Playwright. Pendiente: regrabar el capítulo del Inbox del tutorial (muestra «Resolver»).
- **Shopify como fuente de la verdad de producto** (pedido de Gabriel 6-dic, 0450): auditoría de todas las definiciones de metacampos en uso en las dos tiendas. Se agregó a la sincronización lo que la página muestra como texto y no se copiaba. Cubitt: insignias (`custom.badges`: «VITA AI», «Personalizable»…), bloques Feature 1/2, potencia, atributos de categoría de Shopify (`shopify.smart-watch-features`, conectividad, pantalla, audífonos, bocinas) y, por color, `personalizable` y `nuevo`. Casio: `tipo_pantalla` (663 productos), bloque imagen con texto y FAQs. Los bloques que son solo imagen (Casio `icon_with_text`, mosaicos, imágenes de features) no traen texto. Tope de la página del producto de 3500 a 9000 caracteres (28 fichas Casio perdían su tabla de especificaciones). Consulta por marca (`catalogQuery(brand)`; costo Shopify 472/226 de 1000). Sincronización: completa cada 30 min (`kenex-catalog-sync`, también saca lo que salió de la tienda) + incremental cada 5 min (`kenex-catalog-sync-delta`, `since_minutes: 10`, solo productos que Shopify actualizó); la IA cachea el catálogo 5 min, así que un cambio en Shopify llega a Nova en 5–10 min; precio y stock se verifican en vivo al agregar al carrito. Cobertura verificada: Casio 3153 de 3154 activos, Cubitt 68 de 69 (el que falta es tarjeta de regalo/prueba), ninguna variante cortada (Cubitt máx. 28 de 30). Regla de prompt: personalizar solo los colores marcados. Guardia: «revisemos… un momento» sin herramienta ahora se reintenta (caso 1152, Nova dejó al cliente esperando).
- **Funciones de producto desde la ficha** (caso 1158, 6-dic): Nova respondía «música sin conexión», «VITA AI» o «HRV» desde la base de conocimiento y negaba lo que la página del producto sí trae. Ahora `catalog_search` devuelve `en_la_ficha` (líneas de la descripción de Shopify que mencionan la función pedida, `detailMatches`/`featureTermsOf` en `catalog.ts`, con sinónimos en inglés) y la función también suma en el orden; regla de prompt «funciones = página del producto, sin estirarla» y, en Cubitt, «Gen 2 = 2» y «VITA = asistente de IA». PROMPT_VERSION 2026-12-06.15.
- **Usuarios: desactivados, corregir correo y eliminar** (pedido de Gabriel 6-dic): Usuarios trae también a quien no tiene acceso en el país (`fetchTeam(country, true)`; Equipo sigue solo con activos) y los separa en «Desactivados (n)» con píldora «Desactivada» o «Sin acceso» (invitación cancelada). En Editar: «Reactivar cuenta» ahora devuelve también el acceso al país (`reactivate` con `country` reactiva las membresías de ese país); «Corregir correo» (`change_email`: conserva contraseña, rol y colas; correo libre; si la persona ya entró, solo admin de plataforma) y «Eliminar cuenta» (`delete_unused`: desactivada, nunca entró salvo admin de plataforma; si tiene historial la FK lo impide y queda desactivada). Caso Elillis (6-dic): Patrick la creó dos veces (invitación con el correo bueno cancelada y cuenta con contraseña con «cubtt…»); se borró la cuenta muerta del correo bueno y se corrigió el correo de la otra (auditoría con by=soporte). Probado por API (correo tomado 409, activa no se borra, revocada → reactivar devuelve 1 membresía) y con Playwright.
- **KB con los documentos de Kenex «VENTAS SHOPIFY IA» y «CASHEA AI»** (6-dic, 900f3a3): envíos (Caracas USD 4 verificado en Shopify, despacho 24–72 h, mismo día antes de las 4 p. m., agencias TEALCA/MRW/DOMESA, retiro en Boleíta con horario y por terceros), Cashea (app, inicial por nivel, inicial sin efectivo, colores y carrito, postventa, tiendas con Cashea), pedidos (cambio de dirección, factura por correo, cuenta opcional, empresa/retenciones/cotización, personalización de termos) y producto dañado (24–48 h). Choques D1–D15 en `kb/REVISION-PENDIENTE.md`. Traspaso de Cashea pide nombre, cédula y teléfono de la cuenta; la regla de cambio/cancelación explica la política sin prometer el cambio (`PROMPT_VERSION` 2026-12-06.12).
- **Endurecimiento de seguridad** (auditoría pedida por Gabriel 6-dic, aprobado «si avanza con esos», 0447): (1) tope de gasto: `motor_ai_budget(conv)` (solo service_role) y compuerta en `turn.ts` justo después de los interruptores: si el país pasó `settings.ai_daily_budget_usd` (20) hoy o la IA ya respondió `settings.ai_conv_turns_24h` (60) veces en 24 h en esa conversación, no llama al modelo y pasa a una persona (`guard_flags` `presupuesto_diario` / `limite_turnos`); si la consulta falla, no bloquea. Chat web: nuevos chats 60/h por IP (antes 300), mensajes 12/min y 150/h por sesión y 120/min por IP (antes 20/min y 600/min; también para audio/imagen, `sendAllowed`). La IP no se puede falsificar: la plataforma reescribe `X-Forwarded-For` y Cloudflare rechaza `CF-Connecting-IP` (probado). (3) Cuenta del dominio mal escrito (cubttvenezuela.com, nunca entró) desactivada por admin-users. (4) `conversations`: authenticated solo puede actualizar status, resolved_at, handled_by, ai_paused, snoozed_until (antes toda la fila: un asesor podía escribir `order_refs`/`contact_id` y consultar pedidos ajenos). (5) Bucket `media`: lectura por conversación (`app.can_read_media`: webchat|whatsapp/<conv>/…, inbox/<país>/<conv>/…; otras rutas solo admin/supervisor); kb-assets/kb-sources igual que antes. Bajo: anon sin permisos de tabla en public (+ default privileges), sin TRUNCATE para anon/authenticated, check en `channel_accounts.token_secret_name`, `nextPath()` del login resuelve contra el origen (bloquea `/\evil.com`), encabezados en `next.config.ts` (nosniff, HSTS, Referrer-Policy; fuera de `/c/` también X-Frame-Options DENY, frame-ancestors 'none' y Permissions-Policy; `/c/` sigue incrustable). pg_net: sus funciones son de supabase_admin y postgres no puede revocarlas, pero `net` no está expuesto en PostgREST (solo public, graphql_public) y los envoltorios no los ejecuta authenticated. Probado: suplantación como asesor (no edita order_refs/contact_id, sí estado; ve 1 adjunto de su conversación vs 35 el admin; sin TRUNCATE; anon sin tablas), Nova en vivo, Playwright como asesor (adjunto carga, sin errores, redirección bloqueada). El corte por tope no se forzó en producción (afectaría clientes reales).
- **Acceso por marca** (pedido de Gabriel 6-dic, 0446): `memberships.brands` (null = ambas; admin siempre ambas). En Usuarios → Editar: «Ambas marcas / Solo Cubitt / Solo Casio» por país; la lista muestra «Solo Casio». Se aplica en la base: `app.my_brands`, `app.brand_ok(country, brand)` (filas sin marca las ve cualquiera), `kenex_meta.user_brands(user, country)`; RLS con la condición de marca en conversations (select/update), ai_runs, catalog_products, chat_links, announcements y kb_documents (agregada a cada política con un DO idempotente); `can_see_conversation` (mensajes, carrito, turnos) y `can_see_contact` del asesor también. Reparto: `eligible_members(queue, exclude, brand)` (la de 2 argumentos delega con la marca de la cola), `assign_conversation` pasa `c.brand`, el barrido 0442 también; `take_conversation` rechaza otra marca; traspaso manual solo lista a quien ve la marca. En pantalla: la barra solo muestra las pestañas permitidas (una marca = una pestaña, sin «Todas») y la sesión corrige la marca guardada (`allowedBrands`). Los contactos no tienen marca: admin y supervisor del país ven todos. Al invitar no se elige marca: se ajusta después en Editar.
- **Cambiar el asesor desde la conversación** (pedido de Gabriel 6-dic, 0445): el chip del asesor en la cabecera del hilo es un menú (`components/inbox/AssigneePicker.tsx`) con las personas activas del país (conectado, ausente, abiertas; conectados primero; buscador si son más de 8) y «Devolver a la cola». Sin asesor, admin y supervisor ven «Asignar». Pueden cambiarlo admin y supervisor, y ahora también el asesor que la tiene asignada (`reassign_conversation` ampliado; `conversation_transfer_targets`). Cada cambio deja un evento privado en el hilo («Reasignada a X por Y» / «Devuelta a la cola por Y») además del `assignment_event`. Las cuentas @kenex.test solo aparecen en la lista si quien la abre también es de prueba. Ojo NULL: el permiso del asignado va con `coalesce(...)`, si no una conversación sin asesor dejaba pasar a cualquier asesor (visto en la prueba y corregido antes de publicar).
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
- **Inbox:** realtime, píldora de etapa junto a «Cerrar conversación»/«Reabrir», ficha del contacto editable y plegable (tecla `]`), carrito, medios firmados, resumen del traspaso, costo de IA.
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
5. ~~Casio VE en Shopify~~ hecho: credenciales en `.env.local` y catálogo de Casio sincronizado (3153 productos).
6. **Cashea → Odoo (autocompletar datos del cliente):** investigación en `investigacion/11-cashea-odoo-autocompletado.md`. El portal de Cashea tiene reCAPTCHA Enterprise (no se puede automatizar el login). Camino propuesto: API de Cashea + cola manual + pedir a Cashea un endpoint con datos del cliente. **Escribir en Odoo requiere autorización explícita de Gabriel.**
7. **Marketing WA (campañas):** solo en el prototipo, no existe en el admin (confirmado por Playwright el 6-dic); Gabriel confirmó que en Venezuela sí se envía (no re-argumentar).
8. **Memoria/dreams del agente** (consolidación de memorias de cliente al cerrar conversaciones) y paneles de calidad.
9. Nueva prueba de producción del motor tras los cambios del 5-dic (latencia, respuestas vacías corregidas con reintento).
10. **Plantillas de mensajes rápidos para asesores** (pidió Gabriel el 7-dic, 10:55 p. m.):
    - respuestas guardadas que el asesor inserta en el compositor del Inbox (por ejemplo, con «/» o un botón);
    - por marca y país, con variables como {nombre}, {pedido} o {guia};
    - las administra un admin o supervisor.
    Hoy no existe nada parecido: 0006 es de campañas de WhatsApp, que es otra cosa.
11. **Notas de voz que se transcriben en el chat** (pidió Gabriel el 7-dic, 10:55 p. m.): el asesor graba su mensaje con un botón de micrófono en el compositor y la transcripción queda como texto para revisar y enviar.
    - Ya existe `_shared/assemblyai.ts`, que transcribe con la API sync de AssemblyAI y sirve para las notas de voz que llegan de los clientes. Se podría reutilizar con una función que reciba el audio (MediaRecorder) y devuelva el texto.
    - **Decidido por Gabriel (7-dic, 10:58 p. m.):**
      - Al cliente se le envía **solo el texto**; el audio no se manda.
      - La transcripción se escribe **en vivo** en el compositor mientras el asesor habla. Él la revisa, la corrige si hace falta y la envía.
    - Cómo hacerlo:
      - Usar transcripción en streaming: el navegador abre un WebSocket con un token temporal que emite una función nuestra, para que la clave no llegue al navegador, y envía el audio del micrófono por ese WebSocket.
      - Verificar el producto de streaming vigente de AssemblyAI, su soporte de español y su precio antes de construir.
      - Plan B: la Web Speech API del navegador. Es gratis, pero solo funciona en Chrome y su calidad es variable.
    - Por confirmar más adelante: si las notas de voz que mandan los clientes también deben verse transcritas en el chat.

## 3. Esperando respuesta de Gabriel

- **Cambio de nombre a «Vita AI» / asistente «Vita» (6-dic, EN PAUSA: «no lo cambies por ahora, te aviso después»).** Gabriel pidió renombrar la plataforma y llamar Vita a Nova, con el logo de esfera animada de su video. Ese video es VITA AI, el asistente de voz de los relojes Cubitt (app Cubitt Pro). Le planteamos tres riesgos: confusión con la función del reloj, permiso de Cubitt para usar la marca y el logo (no se recrea un logo de marca con IA) y el choque con Casio. Opciones enviadas: nombre (Vita solo en Cubitt / en ambas / otro), logo (oficial con permiso / propio / actual) y plataforma (Vita AI / Kenex Service). Si se hace: `ai_profiles.settings.persona_name` va por marca; textos en Shell, login, bienvenida, `_shared/email/templates.ts` y las etiquetas «Nova» de Analítica, Novedades y Encuestas.

**Abiertos del 6-dic por la tarde:**
- Decisiones de KB D7, D8, D9, D10 y D12 (`kb/REVISION-PENDIENTE.md`); correcciones a la web de Kenex que salieron de esa revisión.
- Publicar en la tienda online o archivar los 16 productos activos sin URL; revisar los atributos de Paw Patrol en Shopify.
- Regrabar el capítulo del Inbox del tutorial (todavía muestra «Resolver»).
- Si logística guarda el número de MRW en Odoo para Cashea (hoy solo en la imagen).
- Seguridad (sección 5): repo privado, rotar tokens y el JWT secret, límite de gasto en la Claude Console, 2FA, usuario de Odoo de solo lectura, Turnstile en el chat web.
- Probar con Meta real el envío de imágenes (fotos de la guía e imágenes del inbox) por WhatsApp e Instagram.

**De antes:**

- Qué sistema creaba los pedidos Cashea con datos reales (uid 14 en Odoo) antes del conector Mercatech (3-dic).
- Si las cuentas de pago cruzadas entre marcas (Cubitt/Casio) en la web son correctas.
- Confirmar que el sábado se abre a las 9:00 (hoy asumido).
- Horario de retiro en la sede de Boleíta (hoy Nova pide escribir con el número de pedido antes de ir; no da horario).
- **2FA:** no existe (no hay activación ni se exige). La frase del login que lo prometía se quitó el 6-dic por decisión de Gabriel. Si se quiere, construir activación TOTP obligatoria para admin y supervisión.
- Vigilante con un segundo modelo (juez) además del determinista: más cobertura a cambio de ~1–2 s y un costo extra por turno. Hoy no está.
- Regla: ¿Nova dicta números de cuenta para pagos o no?
- Dominio verificado en Resend (luego: `npx supabase secrets set RESEND_FROM=...`, sin redesplegar).
- Tokens de Meta; usuario bot de solo lectura en Odoo (hoy se usa la clave de un admin real).
- Contacto en Cashea; SLAs y turnos; logística de garantías VE.

### Cobro por método de pago (decidido por Gabriel 6-dic, en producción)
`cart_checkout(metodo, cliente)` (`_shared/agent/tools.ts`, `PAY_METHODS`). Nova pregunta cómo paga y:
- **Pago Móvil, transferencia en Bs, Cashea, efectivo en divisas, Zelle/Venmo/Banesco Panamá y depósito (solo Casio)** (Zelle y depósito pasaron a asesor el 6-dic por pedido de Gabriel) → traspaso `pago_asistido` (lo hace la herramienta, con carrito, subtotal y datos en el resumen): el asesor envía datos y pide el comprobante, genera el link manual de Cashea o coordina el efectivo (solo Caracas).
- **Débito inmediato, tarjeta nacional** → `bsCheckoutLink`: `/cart/clear?return_to=/cart/add?items[n][id]…&return_to=/pages/checkout` (vacía el carrito viejo y cae en el checkout en Bs de checkout-app). Esa página no acepta datos por URL: el cliente los llena.
- **PayPal y tarjeta en divisas (solo Casio)** → `usdCheckoutLink`: permalink sin `storefront=true` + `checkout[email]` y `checkout[shipping_address][…]` (correo, nombre, apellido, dirección, ciudad, estado → zona, código postal de 4 dígitos, teléfono). Probado en las dos tiendas: llegan todos los campos.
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

Pendiente de Gabriel/Kenex tras la auditoría del 6-dic: repo público → privado; rotar tokens (incluido el JWT secret del proyecto, que se vio en la salida local de una sesión); límite de gasto en la Claude Console; Turnstile en el chat web (requiere claves de Cloudflare); 2FA para admins; usuario de Odoo de solo lectura; decidir si un supervisor puede crear supervisores; límite de tamaño de media de Meta.

Gabriel compartió por chat tokens y claves (Vercel, Supabase `sbp_`, Resend, Cashea, contraseña del portal Cashea y la suya de admin). Conviene rotarlos cuando la plataforma esté estable y actualizar `.env.local` y Supabase secrets.

## 6. Verificación con Playwright (6-dic)

Corrida contra producción con los 4 roles (usuarios temporales borrados al terminar). **Todo PASS salvo Marketing**, que no está construido en el admin (solo en el prototipo).

- PASS: login/logout por rol, contraseña equivocada, cambiar contraseña; menú y visibilidad por rol (asesor solo su cola); chats Cubitt y Casio con fichas, USD/Bs, carrito e «Ir a pagar»; imagen del cliente; inbox en tiempo real, píldora de etapa, ficha editable y `]`, carrito, Tomar, texto e imagen del asesor, IA callada tras escribir el asesor, Devolver a la IA; traspaso + IA sigue respondiendo; vigilante; Tablero/Embudo y renombrar etapa; KB; catálogo; invitar/cancelar; desactivar/reactivar; Ctrl+K; consola sin errores.
- Corregido (`4038d73`): el rol campañas caía en «Sin acceso» en /inbox; el banner de espera ahora dice que la IA sigue respondiendo.
- Menores sin tocar: lo escrito en el login antes de que cargue se pierde; una invitación cancelada sigue en «Usuarios y roles» como «Asesor · Desconectado»; «Devolver a la IA» deja al asesor asignado.

Después de la corrida (Gabriel por Telegram): Nova recuerda los números de pedido que el cliente ya dio (línea de contexto + regla) y Cashea en la web = 3 cuotas sin reducción de inicial (0433).
