# Estudio de tutoriales

Graba los videos del botón **«Ver tutorial»** (barra superior de cada módulo) con el admin real, contra
una copia LOCAL de Supabase con datos inventados. Nunca muestra clientes reales y nunca escribe en producción
(se corta cron, `motor_call`, `fx_refresh`; las Edge Functions se simulan en `grabacion.mjs`; cualquier
petición fuera de la máquina, salvo las fotos públicas de `cdn.shopify.com`, invalida el capítulo).

1. Docker Desktop encendido.
2. `node tests/tutoriales/estudio.mjs preparar` (desde `web/`).
3. En otra terminal, desde `web/` (Next solo deja un `next dev` por carpeta: cierra otros antes):
   `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55621 NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon de estudio/local.mjs> npx next dev -p 3107`
4. `node tests/tutoriales/grabar.mjs <modulo> [--solo <capitulo>]`, revisar `out/<modulo>/<capitulo>-hoja.jpg`.
5. `node tests/tutoriales/grabar.mjs <modulo> --solo-subir` publica lo revisado (bucket `tutorials` +
   tabla `tutorial_videos`, migración 0439). Usa `SUPABASE_SERVICE_ROLE_KEY` y `SUPABASE_ACCESS_TOKEN` de `Kenex/.env.local`.

Guiones: `guiones/<modulo>.mjs` (módulos de `lib/nav.ts`). Datos demo: `estudio/demo.mjs`. Usuario que graba:
Daniela Rojas (admin demo). Si una pantalla cambia, se ajusta su guion y se regraba ese módulo.
