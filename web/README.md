# Kenex · Admin web

Panel de atención de Kenex (Cubitt y Casio, por país) y chat web público `/c/{slug}`.
Next.js 16.5 (App Router, Turbopack) · React 19.3 · TypeScript 5.9 estricto · `@supabase/ssr` 0.12 + `@supabase/supabase-js` 2.120 · ESLint 10.

## Cómo correrlo

```bash
cd web
npm ci
node scripts/sync-env.mjs          # escribe web/.env.local desde el .env.local de la raíz
npm run dev -- -p 3010             # http://localhost:3010
```

`npm run build` y `npm run lint` deben quedar en verde antes de publicar.

Para probar el chat web sin la Edge Function: `node scripts/sync-env.mjs --mock` (agrega `NEXT_PUBLIC_WEBCHAT_MOCK=1`) y abre `/c/cubitt-ve`. El mock solo existe con esa variable; en producción no se activa nunca.

Sin `NEXT_PUBLIC_SUPABASE_URL` en desarrollo, el panel abre en "vista previa" (sin datos) para revisar el diseño; en producción el proxy responde 503.

## Variables

| Variable | Dónde | Para qué |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `web/.env.local` / Vercel | URL del proyecto `pfmorgdfdalskqetysax` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `web/.env.local` / Vercel | Clave pública (anon). Todo lo protege RLS |
| `NEXT_PUBLIC_WEBCHAT_MOCK` | solo local | `1` = chat web simulado. **No** se define en Vercel |

No hay variable para la URL de las Edge Functions: se deriva de `NEXT_PUBLIC_SUPABASE_URL` (`<url>/functions/v1/<nombre>`, `lib/env.ts`). Ninguna variable es secreta: las `NEXT_PUBLIC_*` se incrustan en el JavaScript del navegador al compilar, así que cambiarlas exige un nuevo build.

**Nunca** va la service role en el front, en `web/.env.local` ni en Vercel para este proyecto: `scripts/sync-env.mjs` la rechaza si aparece. Lo que necesita privilegios (enviar mensajes, pedidos, sincronizar catálogo, invitar usuarios) va por Edge Functions con el JWT del usuario.

## Estructura

- `app/(admin)/*`: pantallas con sesión (`inbox`, `etapas`, `conocimiento`, `agente`, `catalogo`, `chat-links`, `equipo`, `usuarios`). El menú y el acceso dependen del rol del país elegido (`lib/nav.ts`).
- `app/login`: contraseña, enlace mágico y 2FA (TOTP) si la cuenta lo tiene.
- `app/c/[slug]`: chat público (mobile first). Habla solo con la Edge Function `webchat` (`lib/webchat/adapter.ts`).
- `proxy.ts`: renueva la sesión y protege todo salvo `/login` y `/c/*`.
- `lib/data/*`: consultas (paginación keyset, nunca listas completas) y llamadas a RPC/Edge Functions.
- `lib/database.types.ts`: tipos generados. Regenerar tras cambios de esquema:
  `SUPABASE_ACCESS_TOKEN=… npx supabase gen types typescript --project-id pfmorgdfdalskqetysax --schema public > lib/database.types.ts`
- `styles/prototype.css`: CSS del prototipo aprobado (`prototipo/index.html`) copiado tal cual; `styles/app.css`: lo propio (estados, KB, chat público).
- Migraciones del admin: `supabase/migrations/0200–0299` (RPC de lectura y directorio). Se aplican con `python -I scripts/migrate.py --to 0299`.

## Tiempo real

- `conversations`, `handoffs` y `assignment_events`: `postgres_changes`.
- Mensajes (tabla particionada): Broadcast privado desde la base (0017/0020). Hilo → `conversation:<id>` (fila completa); lista → `inbox:<PAÍS>` (admin/supervisor) o `user:<uid>` + `queue:<id>` por cola (asesor). Antes de suscribir se llama `supabase.realtime.setAuth(access_token)`; supabase-js lo renueva al refrescar la sesión (`lib/realtime.ts`, `useMessageBroadcast`).
- Respaldo: el `UPDATE` de `conversations` que dispara cada mensaje y un sondeo de 60 s.

## Chat público: carrito, notas de voz e imágenes

- Carrito: `components/public/Cart.tsx` (`useWebchatCart`: optimista, operaciones en cola, `client_op_id`). Se apaga solo si `cart_get` responde 400.
- Medios: `components/public/Media.tsx` (grabadora con MediaRecorder, `prepareImage` → JPEG ≤ 1600 px, burbujas y vista ampliada). Flujo: `upload_url` → PUT con progreso (`xhrPut`) → `send` con `storage_path`.
- Mock local: `NEXT_PUBLIC_WEBCHAT_MOCK=1 npx next dev -p 3011` simula start/send/poll, carrito (gid con `/fail/` → 409), subidas y transcripción. En consola: `window.__kenexMockUploadFail = 1` (falla la próxima subida) y `window.__kenexMockStartFail = 1` (falla el próximo inicio con el texto 429 del servidor).
- Playwright con micrófono simulado: lanzar Chromium con `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` y `grantPermissions(['microphone'])`. En `next dev` el botón de Next dev tools tapa la esquina inferior izquierda: ocultar `nextjs-portal` en las pruebas.

## Inbox: ficha, carrito y hilo

- Ficha editable (`components/inbox/ContactCard.tsx`, `lib/data/contacts.ts`): todo pasa por los RPC `update_contact`, `contact_private`, `update_conversation_meta` y `request_contact_merge` (migraciones 0202–0204). `contacts.doc_number` no se puede leer con `select('*')`: usar `CONTACT_COLS`.
- Carrito en vivo (`components/inbox/CartBlock.tsx`) por Broadcast `cart.update` (`lib/realtime.ts` lo reenvía como evento `kenex:cart-update`).
- Etapa en el encabezado (`components/inbox/StagePicker.tsx`) y panel derecho plegable (`lib/sidePanelPref.ts`, tecla `]`).
- Aviso de versión nueva: `app/api/version/route.ts` + `components/shell/NewVersion.tsx`.

## Tasa BCV

La barra superior muestra la tasa oficial del dólar del país elegido para todos los roles (`components/shell/FxRate.tsx`, RPC `current_fx_rate`, ver `docs/FX.md`): "BCV Bs 935,48 · 4-dic". Al hacer clic: fuente, fecha valor, última actualización y la próxima tasa si ya está publicada. Se pone en ámbar si la fuente es el respaldo, si `days_old` > 3 o si solo hay tasa futura. Se refresca cada 30 min (y al volver a la pestaña si pasó ese tiempo). Si el país no tiene tasa, no se muestra.

## Deploy en Vercel (preparado, sin desplegar)

`web/vercel.json` fija el framework (Next.js), `npm ci` / `npm run build` y cabeceras de seguridad (`nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY` salvo en `/c/*`, que podría incrustarse en las tiendas). `package.json` declara Node ≥ 20.9 (lo que exige Next 16); en Vercel usar Node 22 o 24.

1. Importar el repo en Vercel con **Root Directory = `web`** (no hay `package.json` en la raíz del repo).
2. Variables de entorno (Production y Preview), las únicas necesarias:
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://pfmorgdfdalskqetysax.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = la clave anon (pública) del proyecto
   Comprobado el 5-dic-2026: `npm run build` pasa sin `web/.env.local` y con solo esas dos variables en un entorno vacío. Nada de service role, tokens de Shopify/Odoo/Meta ni `NEXT_PUBLIC_WEBCHAT_MOCK`.
3. En Supabase → Authentication → URL Configuration: agregar el dominio de Vercel en *Site URL* y en *Redirect URLs* (`https://<dominio>/**`) para el enlace mágico.
4. Las Edge Functions que llama el navegador (`webchat`, `send-message`, `commerce-lookup`, `catalog-sync`) deben permitir CORS para ese dominio.
5. Verificar: `/login`, entrar con un usuario de prueba, `/inbox` en vivo, la tasa BCV en la barra y `/c/cubitt-ve`.
