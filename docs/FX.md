# Tasa oficial BCV (USD → Bs)

Kenex calcula el precio de referencia en bolívares con la tasa oficial del dólar que publica el Banco Central de Venezuela. Se actualiza sola varias veces al día y vive en `public.fx_rates`. Reglas de negocio: no se cobra IGTF y no se acepta Binance, así que solo hace falta la tasa oficial USD.

Piezas: migración `supabase/migrations/0400_fx_rates_bcv.sql`, Edge Function `supabase/functions/fx-rates/` y RPC `current_fx_rate`.

## Fuente

| Orden | Fuente | `source` | Qué se lee |
|---|---|---|---|
| 1 | Portada de https://www.bcv.org.ve/ | `bcv` | Recuadro "USD" (`id="dolar"`, p. ej. `936,35180000`) y su "Fecha Valor" (atributo `content="2026-12-07T00:00:00-04:00"`) |
| 2 (respaldo) | DolarApi, https://ve.dolarapi.com/v1/dolares/oficial | `fallback:dolarapi` | `promedio` y `fechaActualizacion` (fecha valor) |

- **Por qué el BCV:** es la fuente oficial y la que cita la KB ("tasa oficial del BCV del dólar del día"). La tasa que publica es la columna "Venta (ASK)" de su archivo de tipo de cambio de referencia.
- **Por qué DolarApi como respaldo:** replica la tasa del BCV indexada por fecha valor. El 5-dic-2026 la comparamos con el archivo trimestral del BCV (`2_1_2d26_smc.xls`) para cada fecha valor del 19-nov al 4-dic y los valores eran **idénticos** (diferencia 0 %). Su único defecto: **solo muestra una tasa cuando llega su fecha valor**, así que va un día hábil detrás de la portada del BCV (el sábado 5-dic el BCV ya mostraba 936,3518 para el lunes 7-dic y DolarApi seguía en 935,4819 del viernes 4-dic). No está afiliada al BCV y no tiene SLA: por eso es solo respaldo.
- **No se usa** la tasa del checkout de Casio (no tenemos permiso de Rower) ni el texto `bs_price` de Shopify.
- Se descartó pydolarve.org (el dominio ya no resuelve) y api.dolarvzla.com (exige clave).

### Certificado TLS del BCV

El servidor del BCV envía un certificado intermedio equivocado: su certificado (`*.bcv.org.ve`) lo emitió **Sectigo Public Server Authentication CA OV R36**, pero el servidor envía "Sectigo RSA Domain Validation Secure Server CA". Los navegadores y Windows descargan el intermedio correcto por AIA; Deno (rustls) no, y el `fetch` normal falla (`TypeError: fetch failed`, comprobado en Deno 2.9.5).

Solución aplicada (en `fx-rates/sources.ts`): un cliente HTTP **solo para el BCV**, `Deno.createHttpClient({ caCerts: [intermedio] })`, que agrega ese intermedio público como ancla de confianza adicional. TLS sigue verificado del todo (nombre de host, vigencia y firma); no se desactiva nada y ninguna otra petición usa ese cliente.

- Intermedio: `CN=Sectigo Public Server Authentication CA OV R36`, emitido por Sectigo Public Server Authentication Root R46, vence el 21-mar-2036, SHA-256 `65:42:D1:76:BE:D5:0F:19:3C:0C:E2:97:AE:44:EC:D8:A0:A8:6B:EC:2E:DE:68:27:69:34:40:59:B4:E7:85:30`, descargado de `http://crt.sectigo.com/SectigoPublicServerAuthenticationCAOVR36.crt` (la URL AIA del propio certificado del BCV).
- Funciona en el Edge Runtime de Supabase (probado el 5-dic tras el despliegue).
- Si el BCV cambia de autoridad certificadora y vuelve a servir una cadena incompleta, la función cae al respaldo y abre el incidente `fx_source_fallback` con el error. Arreglo: tomar la URL "CA Issuers" del certificado nuevo (`openssl s_client -connect www.bcv.org.ve:443 | openssl x509 -noout -text`), descargar el intermedio, reemplazar el PEM en `sources.ts` y volver a desplegar.

## Fecha valor y "la tasa de hoy"

El BCV publica la tasa en la tarde (entre 4:20 y 5:30 p. m. de Caracas en nov-dic 2026) con **fecha valor** del día hábil siguiente: el viernes publica la del lunes. Se guarda tal cual: `valid_on` = fecha valor publicada.

**La tasa de hoy** = la fila de `fx_rates` con el mayor `valid_on` ≤ hoy en `America/Caracas` (la zona de `countries.timezone`). Con dos filas de la misma fecha valor gana `bcv` sobre `fallback:*`. Ejemplo del sábado 5-dic: la de hoy es 935,4819 (fecha valor 4-dic) y 936,3518 (fecha valor 7-dic) aparece como `next`. Si un país solo tuviera una tasa futura, el RPC la devuelve con `is_future = true` para que el precio no quede en blanco.

## RPC `current_fx_rate(p_country text default 'VE') → jsonb`

Para usuarios autenticados con membresía en el país (RLS de `fx_rates`, 0010) y para service role. `anon` no tiene acceso.

```json
{
  "country": "VE",
  "rate": 935.4819,
  "valid_on": "2026-12-04",
  "source": "bcv",
  "fetched_at": "2026-12-05T22:45:02Z",
  "today": "2026-12-05",
  "days_old": 1,
  "is_future": false,
  "next": { "rate": 936.3518, "valid_on": "2026-12-07", "source": "bcv" }
}
```

`null` si el país no tiene ninguna tasa. `fetched_at` = última vez que una fuente confirmó ese valor (columna nueva; `created_at` sigue siendo la primera vez). `next` = la próxima tasa ya publicada, o `null`.

Desde el admin: `supabase.rpc('current_fx_rate', { p_country: 'VE' })`.

## Horarios (pg_cron, en UTC; Caracas = UTC-4 todo el año)

| Job | Cron (UTC) | Hora Caracas |
|---|---|---|
| `kenex-fx-weekdays` | `0 12,16,21,22,23 * * 1-5` | lunes a viernes 8:00, 12:00, 17:00, 18:00 y 19:00 |
| `kenex-fx-weekend` | `0 14 * * 0,6` | sábado y domingo 10:00 |

Los tres pases de la tarde capturan la publicación del día; los de la mañana y el fin de semana cubren publicaciones tardías y reintentos. Cada job llama `public.fx_refresh()`, que lee el secreto de Vault (`kenex_fx_cron_secret`) y hace `net.http_post` a la función con el header `x-kenex-cron`.

## Función `fx-rates`

Desplegada con `--no-verify-jwt`; toda llamada debe traer `x-kenex-cron` = secreto `FX_CRON_SECRET` (si no, 401). Pasos:

1. Lee el BCV (cliente con el intermedio) y luego DolarApi (respaldo y contraste). Valida que la fecha valor esté a ±10 días de hoy.
2. Si el BCV falla, usa DolarApi y abre `fx_source_fallback`. Si fallan los dos, abre `fx_fetch_failed` y responde 502.
3. Compara con la última tasa guardada con `valid_on` ≤ la nueva: si varía más de **±15 %**, no guarda, abre `fx_out_of_range` (error) y responde 422 (se puede guardar con `force` tras revisar).
4. Guarda con `fx_store_rate` (idempotente por `(country, source, valid_on)`: `inserted` / `updated` si el BCV corrigió el valor / `unchanged`). No guarda una fila de respaldo si ya existe la del BCV para esa fecha valor.
5. Con el BCV bien, cierra los incidentes abiertos `fx_source_fallback` y `fx_fetch_failed`.
6. Contraste: si DolarApi trae una fecha valor que ya tenemos del BCV y difieren más de 0,5 %, abre `fx_source_mismatch` (aviso).
7. Responde con lo leído, lo guardado y `current` (= `current_fx_rate('VE')`).

Body opcional: `{"dry_run": true}` (lee y valida, no escribe nada), `{"force": true}`, `{"backfill_days": N}` (máx. 60: completa con el histórico de DolarApi las fechas valor que falten, como `fallback:dolarapi`).

## Cómo ver y forzar

```sql
-- la tasa de hoy (como la ve el admin)
select public.current_fx_rate('VE');

-- últimas filas
select valid_on, source, rate, fetched_at from public.fx_rates where country = 'VE' order by valid_on desc limit 10;

-- forzar una lectura ahora (mismo camino que el cron)
select public.fx_refresh();                          -- devuelve el id de pg_net
select status_code, content from net._http_response where id = <id>;

-- prueba sin escribir / rellenar huecos
select public.fx_refresh('{"dry_run": true}');
select public.fx_refresh('{"backfill_days": 14}');

-- estado del cron
select jobname, schedule, active from cron.job where jobname like 'kenex-fx%';
select status, return_message, start_time from cron.job_run_details
 where jobid in (select jobid from cron.job where jobname like 'kenex-fx%') order by start_time desc limit 10;
```

Desde fuera (sin imprimir el secreto): `curl -X POST https://pfmorgdfdalskqetysax.supabase.co/functions/v1/fx-rates -H "x-kenex-cron: $FX_CRON_SECRET" -H "Content-Type: application/json" -d '{}'` con `FX_CRON_SECRET` tomado de `.env.local`.

## Fallos (tabla `incidents`)

| `kind` | Severidad | Cuándo | Qué hacer |
|---|---|---|---|
| `fx_source_fallback` | warning | El BCV no respondió o cambió su HTML; se usó DolarApi | Revisar `detail.bcv_error`. Si es TLS, ver "Certificado TLS"; si es el HTML, ajustar `parseBcvHome`. Se cierra solo cuando el BCV vuelve a leerse bien |
| `fx_fetch_failed` | error | Fallaron las dos fuentes (o un error interno) | El precio en Bs sigue con la última tasa guardada (`days_old` crece). Cargar a mano si hace falta (abajo) |
| `fx_out_of_range` | error | La tasa nueva varía más de ±15 % | Verificar en bcv.org.ve; si es real (p. ej. reconversión o salto), `select public.fx_refresh('{"force": true}')` |
| `fx_source_mismatch` | warning | BCV y DolarApi difieren más de 0,5 % en la misma fecha valor | Manda el BCV; revisar si DolarApi dejó de ser confiable |

Un incidente abierto por tipo cada 12 h: los pases repetidos suben `detail.attempts` en vez de crear filas nuevas.

Carga manual de emergencia (admin del país por RLS, o service role): `insert into public.fx_rates (country, source, rate, valid_on) values ('VE', 'bcv', 936.3518, '2026-12-07');` con el valor y la fecha valor que muestra bcv.org.ve.

Histórico oficial: https://www.bcv.org.ve/estadisticas/tipo-cambio-de-referencia-smc (un `.xls` por trimestre, una hoja por día, fila USD, columna "Venta (ASK)"). De ahí salieron las fechas valor del 19-nov al 4-dic-2026 cargadas el 5-dic como `bcv`.

## Secretos

- `FX_CRON_SECRET`: secret de la función (`supabase secrets`), en Vault como `kenex_fx_cron_secret` (lo usa `fx_refresh`) y en `.env.local`. Nunca en el SQL versionado.
- Para rotarlo: generar uno nuevo, `npx supabase secrets set --project-ref pfmorgdfdalskqetysax --env-file <archivo temporal>`, `select vault.update_secret((select id from vault.secrets where name = 'kenex_fx_cron_secret'), '<nuevo>')` desde un archivo temporal, y actualizar `.env.local`.
