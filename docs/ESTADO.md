# Kenex Customer Service — estado y pendientes

Corte: 5-dic-2026, cierre de la primera sesión de construcción. Último commit en `main`: `8832f17`.
Este documento es el punto de partida de la próxima sesión. El detalle técnico vive en `docs/CONTRATO-DATOS.md`, `docs/CAMBIOS-CONTRATO.md`, `docs/MOTOR.md`, `docs/FX.md`, `web/README.md` y `kb/README.md`.

## 1. Qué está en producción

| Pieza | Dónde | Estado |
|---|---|---|
| Admin web (Next.js 16.5) | https://kenex.vercel.app · Vercel team `kenextrading`, proyecto `kenex`, Root Directory `web` | Cada push a `main` despliega solo |
| Chat web público | `/c/cubitt-ve`, `/c/casio-ve` | Texto, carrito, notas de voz, fotos (cámara/galería) |
| Base de datos | Supabase `pfmorgdfdalskqetysax` (us-east-1, PG17) | Migraciones 0001–0110, 0200–0204, 0300–0308, 0400, 0410 aplicadas |
| Edge Functions | webchat, agent-turn, meta-webhook (sin JWT); send-message, commerce-lookup, catalog-sync, admin-users (con JWT); fx-rates (sin JWT + `x-kenex-cron`) | Desplegadas el 5-dic con el código de `8832f17` |
| Agente | "Nova", Claude Haiku 5.5, Messages API, prompt `2026-12-05.9`+ | ~4–6 s p50 de motor, ~USD 0,001 por turno |
| Repo | https://github.com/SistemasKenex/kenex (PÚBLICO por decisión de Gabriel) | Nunca subir secretos |

### Funciona hoy (probado en producción)
- **Conversación:** chat web → Nova responde con fichas de producto (Shopify Cubitt VE), precio en USD y en Bs a tasa BCV, carrito conversacional y enlace de compra (`/cart/...?storefront=true` + UTM). Si no hay producto o color, ofrece alternativas.
- **Pedidos (Odoo, solo lectura):** con el número de orden basta (SCU/SCA/S… o número Cashea por `sale.order.csh_order_id`). La cédula (últimos 4) solo para datos sensibles. Si no aparece, pide verificar; al segundo intento traspasa.
- **Cashea API (solo lectura, GET):** herramienta `cashea_order_status`; responde desde Supabase (sin bloqueo por IP, verificado 5-dic).
- **Traspasos:** garantías siempre a «VE · Garantías»; «compré por error»/cancelaciones a «VE · Pedidos y postventa» **directo, sin pedir cédula** (decisión de Gabriel 5-dic: el asesor verifica). Quejas: nunca da la razón ni admite culpa, proactivo + traspaso. Horario humano VE: L-V 9–17, sáb 9–14, dom sin atención.
- **Notas de voz** (AssemblyAI) e **imágenes** (visión de Claude) en el chat web. Si el audio es ruido dos veces, traspasa.
- **Inbox:** realtime, píldora de etapa junto a «Resolver», ficha del contacto editable y plegable (tecla `]`), carrito, medios firmados, resumen del traspaso, costo de IA.
- **Etapas:** Tablero + Embudo, nombres editables.
- **KB:** editable y versionada por sección (manuales de Gabriel + FAQs de cubitt.com.ve), métodos de pago en lista cerrada (sin IGTF, sin Binance).
- **Tasa BCV:** actualización automática diaria (BCV + respaldo DolarApi), visible en la barra superior, vigente hasta su fecha valor.
- **Usuarios:** invitar (correo por Resend o «Copiar enlace»), o crear con contraseña de una vez («Ponerle contraseña ahora», solo cuentas nuevas); «Cambiar mi contraseña» en el menú de usuario; reenviar, cancelar, desactivar/reactivar, restablecer. Enlace de invitación vence en **1 hora** (decisión de Gabriel). Registro público de Auth **apagado**.

## 2. Pendiente de construir (en orden sugerido)

1. **Verificación completa con Playwright** de todo lo construido (pedida por Gabriel, no se completó): todos los roles (admin, supervisor, asesor, campañas), chats Cubitt y Casio, carrito, medios, etapas, KB, catálogo, equipo, ⌘K, invitaciones, cambio de contraseña. Hasta hoy solo hay pruebas por pieza.
2. **Adjuntos por país:** la política de lectura del bucket `media` deja a cualquier miembro ver adjuntos de cualquier país. Firmar URLs respetando el país (antes de abrir Panamá/Colombia).
3. **Responder con imagen desde el inbox:** `send-message` no acepta archivos (siguiente paso anotado en `docs/CAMBIOS-CONTRATO.md`).
4. **WhatsApp e Instagram:** el camino está hecho (`meta-webhook`, `send-message`), sin probar. Falta que Gabriel entregue los tokens de Meta (apps en el Business del cliente) y migrar los números desde Mercately.
5. **Casio VE en Shopify** (casiolandia-v): faltan credenciales; hoy el catálogo es Cubitt VE.
6. **Cashea → Odoo (autocompletar datos del cliente):** investigación en `investigacion/11-cashea-odoo-autocompletado.md`. El portal de Cashea tiene reCAPTCHA Enterprise (no se puede automatizar el login). Camino propuesto: API de Cashea + cola manual + pedir a Cashea un endpoint con datos del cliente. **Escribir en Odoo requiere autorización explícita de Gabriel.**
7. **Marketing WA (campañas):** diseñado en el prototipo; Gabriel confirmó que en Venezuela sí se envía (no re-argumentar).
8. **Memoria/dreams del agente** (consolidación de memorias de cliente al cerrar conversaciones) y paneles de calidad.
9. Nueva prueba de producción del motor tras los cambios del 5-dic (latencia, respuestas vacías corregidas con reintento).

## 3. Esperando respuesta de Gabriel

- Qué sistema creaba los pedidos Cashea con datos reales (uid 14 en Odoo) antes del conector Mercatech (3-dic).
- Si las cuentas de pago cruzadas entre marcas (Cubitt/Casio) en la web son correctas.
- Confirmar que el sábado se abre a las 9:00 (hoy asumido).
- Regla: ¿Nova dicta números de cuenta para pagos o no?
- Dominio verificado en Resend (luego: `npx supabase secrets set RESEND_FROM=...`, sin redesplegar).
- Tokens de Meta; credenciales Shopify Casio VE; usuario bot de solo lectura en Odoo (hoy se usa la clave de un admin real).
- Contacto en Cashea; SLAs y turnos; logística de garantías VE.

## 4. Reglas que no cambian

- **Odoo: SOLO LECTURA** (search_read/read/search_count/fields_get). **Shopify: solo lectura**; nunca usar `SHOPIFY_CUBITT_VE_PIPELINE_*` (app de otro equipo). **Cashea: solo GET.**
- Secretos solo en `Kenex/.env.local` (gitignored) y en Supabase secrets (cargados con archivo temporal que se borra). Nunca imprimirlos ni commitearlos.
- No usar ni modificar la cuenta de Gabriel para pruebas; usar `admin@kenex.test` / `asesor.ve@kenex.test` (credenciales en `.env.local`).
- Datos de prueba: etiqueta `test` y conversación resuelta; usuarios de prueba se borran al terminar.
- Push a `main` autorizado (Vercel despliega). Las Edge Functions NO se despliegan con el push: `npx supabase functions deploy <fn> --project-ref pfmorgdfdalskqetysax --yes` (agent-turn, webchat, meta-webhook con `--no-verify-jwt`).
- SQL siempre por archivo o stdin (`python -I scripts/supa_sql.py -`), nunca por argv (Windows daña las tildes). Migraciones con `python -I scripts/migrate.py` (`--status`).

## 5. Recomendación de seguridad al cerrar

Gabriel compartió por chat tokens y claves (Vercel, Supabase `sbp_`, Resend, Cashea, contraseña del portal Cashea y la suya de admin). Conviene rotarlos cuando la plataforma esté estable y actualizar `.env.local` y Supabase secrets.
