# Kenex · Notas de voz con AssemblyAI

**Fecha de corte:** 5-dic-2026 · **Método:** documentación oficial de AssemblyAI (páginas `.md` de `assemblyai.com/docs`, descargadas el 5-dic), página de precios y una prueba real con la API key de `Kenex/.env.local` (3 transcripciones de 14 s, todas borradas o sin retención). Lo que no se pudo confirmar va marcado **SIN VERIFICAR**.

---

## 0. Hallazgos que cambian el diseño (leer primero)

1. **Para notas de voz no conviene el flujo asíncrono con webhook: AssemblyAI tiene una *Sync API*.** `POST https://sync.assemblyai.com/v1/transcribe` recibe el archivo (hasta 20 min y 256 MB, **Ogg/Opus, M4A, MP3, AAC, WebM, WAV**) y **devuelve el texto en la misma llamada HTTP**: sin webhook, sin polling y sin job que borrar. La propia documentación la recomienda para *voice message transcription*. En la prueba: **0,55 s de ida y vuelta** para 14 s de audio Ogg/Opus (156 ms en el servidor). El webhook queda como **ruta de respaldo**, no como camino principal.
2. **Los keyterms no son opcionales.** Sin ellos el modelo escribió "reloj **Cubit**" y "pagar con **Kaseya**". Con `keyterms_prompt` salió "Cubitt" y "Cashea". Hay que enviar un vocabulario por tenant (marcas, modelos, transportistas y medios de pago) en cada llamada.
3. **Hay dos modelos "insignia" según el producto.** La API asíncrona usa **AssemblyAI-STT-3.7** (`assemblyai-stt-3-7`, USD 0,21/h) y la Sync API usa **Universal-3.6 Pro** (`universal-3-6-pro`, USD 0,30/h). Los dos cubren español (`es`) en todas sus variantes, incluido el caribeño.
4. **Retención de datos.** La Sync API ofrece **cero retención** de audio y transcripción, **pero solo si la cuenta se excluye del entrenamiento de modelos**, y la cuenta gratuita no puede hacerlo. Con la cuenta actual, si es gratuita, el audio de los clientes puede usarse para entrenar. **Antes de producción hay que pasar a cuenta de pago y activar el opt-out** en *Data Controls*.
5. **El 8-dic-2026 cambia el modelo por defecto de la API asíncrona** (de Universal-3.5 Pro / 3 Pro a STT-3.7). No nos afecta si fijamos el modelo de forma explícita, y así debe hacerse.
6. **Contradicción con la política vigente del proyecto.** `05-contexto-negocio-kenex.md` cita el borrador de política «IA de la plataforma con la API de Anthropic (**OpenAI solo voz e imágenes**)» (`POL:207-208`). AssemblyAI pasa a ser un subprocesador nuevo de datos de clientes (voz) y hay que actualizar esa política y el aviso de privacidad.
7. **No conviene redactar PII en la transcripción que lee el agente.** El agente necesita cédula, teléfono y número de pedido para buscar en Odoo. AssemblyAI no tiene una política específica para la cédula venezolana, y la genérica `number_sequence` también borraría los números de pedido (`SCU30###`). Si hace falta enmascarar, se hace en la interfaz, la búsqueda, las exportaciones y los logs. Además, la Sync API no ofrece redacción.

---

## 1. Lo que dice la documentación oficial

### 1.1 Modelos vigentes (5-dic-2026)

| Producto | Modelo (valor de API) | Idiomas | Precio | Uso |
|---|---|---|---|---|
| Pre-recorded (asíncrono) | **AssemblyAI-STT-3.7** `assemblyai-stt-3-7` (recomendado) | 32 | USD 0,21/h | Mayor precisión, code-switching nativo, prompting |
| Pre-recorded | Universal-2 `universal-2` | 99 | USD 0,15/h | Respaldo para idiomas que STT-3.7 no cubre |
| Pre-recorded | Universal-3.5 Pro / Universal-3 Pro | — | 0,21 | **Deprecados**; sin fecha de retiro; al retirarse se enrutan a STT-3.7 |
| **Sync API** | **Universal-3.6 Pro** `universal-3-6-pro` (header `X-AAI-Model`) | 32 (34 códigos) | **USD 0,30/h** | Clips de hasta 20 min con respuesta inmediata |
| Streaming | `assemblyai-stt-3-7-realtime-agent` / `assemblyai-stt-3-7-realtime` / `universal-3-6-pro` | 32 | 0,45 / 0,30 / 0,45 por hora **de sesión** | Tiempo real por WebSocket |

- Selección asíncrona con `speech_models` (arreglo). STT-3.7 tiene prioridad en cualquier posición; el modelo usado viene en `speech_model_used`. Las cuentas creadas desde el 17-nov-2026 usan STT-3.7 por defecto; el resto cambia el **8-dic-2026** si no fija el modelo. https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model.md · https://www.assemblyai.com/docs/pre-recorded-audio/assemblyai-stt-3-7-migration-guide.md
- La SDK de Sync todavía trae por defecto `universal-3-5-pro`, ya retirado en Sync y enrutado a `universal-3-6-pro`. Conviene fijarlo. https://www.assemblyai.com/docs/sync-stt/getting-started/transcribe-a-short-audio-file.md
- STT-3.7 **conserva las muletillas por defecto** («eh», «este»). Para la entrada del agente conviene `disfluencies: false` en la ruta asíncrona. En Sync no existe ese parámetro: los campos de `config` son `language_codes`, `prompt`, `keyterms_prompt`, `conversation_context`, `timestamps`, `sample_rate` y `channels` (según la especificación OpenAPI de https://www.assemblyai.com/docs/api-reference/sync-api/transcribe.md).

### 1.2 Español y detección de idioma

- STT-3.7 acepta `es` sin código de dialecto: «Castilian, Mexican, Argentine, Colombian, Chilean, and Caribbean Spanish (Cuban, Dominican, Puerto Rican), plus Spanglish». En Universal-2 el español está en el grupo de alta precisión (≤ 10 % WER). https://www.assemblyai.com/docs/pre-recorded-audio/supported-languages.md
- **El venezolano no aparece por nombre.** Entra como "Caribbean Spanish" o `es` genérico, pero no hay cifra de WER publicada para Venezuela (**SIN VERIFICAR**: medirlo con notas reales).
- **Detección automática** (`language_detection: true`, solo en la asíncrona): devuelve `language_code` y `language_confidence` (0–1), admite `language_confidence_threshold` y, según la documentación, rinde mejor con 15–90 s de habla. Usa identificación tipo Whisper que puede confundir acentos fuertes y transcribir en el idioma equivocado. https://www.assemblyai.com/docs/pre-recorded-audio/language-detection.md
- **Sync no detecta idioma:** solo orienta con `language_codes` (p. ej. `["es"]` o `["es","en"]`) y la respuesta no trae el idioma. https://www.assemblyai.com/docs/sync-stt/language-selection.md
- **Recomendación:** fijar el idioma por tenant (`["es"]`; Panamá podría usar `["es","en"]` si hay clientes que mezclan) y guardar como idioma el configurado. La detección automática no aporta en notas cortas de un mercado hispanohablante.

### 1.3 Formatos: ¿hay que convertir?

**No.** La documentación recomienda enviar el formato nativo sin transcodificar, porque el pipeline convierte todo a 16 kHz.
- API asíncrona: `.ogg/.oga`, `.opus`, `.m4a`, `.mp4`, `.webm`, `.aac`, `.amr` y otros. https://www.assemblyai.com/docs/faq/what-audio-and-video-file-types-are-supported-by-your-api.md
- Sync `/v1/transcribe`: WAV, PCM, AAC, MP3, M4A, **Ogg/Opus**, FLAC y WebM, con `Content-Type` `audio/ogg`, `audio/mp4`, `audio/webm`, etc. WAV y PCM deben ser de 16 bits. https://www.assemblyai.com/docs/sync-stt/audio-requirements.md
- **WhatsApp:** `audio/ogg` («OPUS codecs only… mono input only»), máximo 16 MB. La URL de `GET /<MEDIA_ID>` vence a los 5 min y los media ID del webhook duran 7 días. https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media. Probado: Ogg/Opus mono entra directo a Sync.
- **Instagram:** las notas de voz entrantes llegan como `type: audio` con `payload.url` (https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/messages). Que sean **.mp4 (AAC)** lo muestra solo un gateway de terceros (https://green-api.com/instagram/docs/api/receiving/notifications-format/incoming-message/AudioMessage); **SIN VERIFICAR** con Meta, igual que el tiempo de vida de esa URL. Tanto la API asíncrona como Sync (`audio/mp4`) aceptan MP4 y M4A. Hay que registrar un payload real en F2.
- **Chat web:** `MediaRecorder` produce WebM/Opus (Chrome, Firefox) o MP4/AAC (Safari), y Sync acepta los dos. No hace falta ffmpeg (que además no existe en Edge Functions).

### 1.4 Subir el archivo (`/v2/upload`) o usar una URL firmada de Storage

| | `/v2/upload` + `audio_url` | URL firmada de Supabase Storage | Sync API |
|---|---|---|---|
| Cómo | POST de bytes; devuelve `upload_url` privada (cdn.assemblyai.com), usable solo con una key **del mismo proyecto** | `audio_url` = URL firmada; AssemblyAI la descarga | Bytes en multipart; **no acepta URL** |
| Borrado | El DELETE del transcript borra el archivo subido **al instante** | La referencia a la URL vive con el transcript; la URL caduca sola | Sin almacenamiento (con opt-out) |
| Riesgo | Doble ancho de banda desde la Edge Function | Si la URL vence antes de que salga de la cola, falla; firmar a 30–60 min | — |

Fuentes: https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/files/upload.md · https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/delete.md · https://www.assemblyai.com/docs/data-retention-and-model-training.md

**Recomendación:** en la ruta principal (Sync) se envían los bytes que la función ya tiene en memoria tras bajarlos de Meta. En la ruta de respaldo (asíncrona) se usa una URL firmada de Storage con 60 min, para que la función no vuelva a subir el archivo.

### 1.5 Webhooks o polling (API asíncrona)

- Se pide con `webhook_url`. AssemblyAI hace POST con **solo** `{transcript_id, status}` (`completed` | `error`), así que luego hay que hacer `GET /v2/transcript/{id}`.
- **No firma los envíos.** La autenticación es un header fijo que definimos nosotros (`webhook_auth_header_name` / `webhook_auth_header_value`). Se pueden añadir parámetros de consulta propios a la URL (p. ej. `?media_id=…`).
- Hay que responder 2xx en menos de 10 s. Si no, reintenta hasta 10 veces cada 10 s. **Un 4xx se toma como fallo definitivo y no se reintenta.** El GET del transcript incluye `webhook_status_code`.
- https://www.assemblyai.com/docs/pre-recorded-audio/webhooks.md
- Polling: `GET /v2/transcript/{id}` admite 60 peticiones/min por transcript (429 con `Retry-After`) y hay un tope global de 20.000 peticiones cada 5 min (403). https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md

### 1.6 Latencia

- **Sync:** la página de precios declara «~134 ms (p50)» de procesamiento. El servidor corta a los 30 s (504 `Inference Timeout`). Existe `GET /v1/warm` para adelantar el handshake TLS. https://www.assemblyai.com/pricing · https://www.assemblyai.com/docs/sync-stt/getting-started/transcribe-a-short-audio-file.md
- **Asíncrona:** no hay una cifra oficial para clips de 5–60 s (**SIN VERIFICAR**). Medido aquí: ~2 s de procesamiento y 3,3 s de punta a punta (subida + cola + polling cada 1 s) para 14 s de audio.
- Con el debounce de 8 s de WhatsApp (PLAN §2), cualquiera de las dos cabe dentro de la ventana. Sync deja más margen frente a la meta de p50 < 10 s.

### 1.7 Streaming en tiempo real (¿sirve para el chat web?)

- WebSocket (`wss://streaming.assemblyai.com/v3/ws`; zona UE `streaming.eu…`) con modelos 3.7-Realtime. **Se cobra por tiempo de sesión abierta, no por audio**, y una sesión que no se cierra se cobra 3 h. https://www.assemblyai.com/docs/billing-and-pricing.md · https://www.assemblyai.com/docs/streaming/select-the-speech-model.md
- Para el navegador hay tokens temporales (`authenticate-with-a-temporary-token`).
- **No hace falta para Kenex:** en el chat web la persona graba y envía una nota, igual que en WhatsApp, y Sync la transcribe en menos de 1 s. El streaming solo tendría sentido para subtítulos mientras el cliente habla o para un agente de voz telefónico. Hay un punto intermedio, `POST /v1/transcribe/live` (sube mientras se graba; solo WAV/PCM, máximo 120 s), que no se necesita en la primera versión.

### 1.8 Precios vigentes (página oficial, 5-dic-2026)

| Concepto | USD/hora de audio |
|---|---|
| Sync API (Universal-3.6 Pro) | **0,30**; keyterms **incluidos**; `prompt` contextual +0,05 |
| Asíncrona STT-3.7 | **0,21**; keyterms +0,05 (hasta 1.000 términos); prompt +0,05 |
| Asíncrona Universal-2 | 0,15 (keyterms incluidos, hasta 200) |
| Speaker labels (asíncrona) | +0,02 |
| Entity detection | +0,08 |
| PII en texto (asíncrona) | +0,08 (según el resumen de la página; streaming +0,12) |
| Streaming 3.7-Realtime / Realtime-Agent | 0,30 / 0,45 por hora de sesión |

- La asíncrona se prorratea **al segundo**, sin mínimos, y **los transcripts fallidos no se cobran**. Bono de USD 50 al registrarse, sin vencimiento, válido para Pre-recorded, Real-time y Speech Understanding. **Que la Sync API consuma ese bono o se facture al segundo está SIN VERIFICAR**: la página de facturación no la menciona. https://www.assemblyai.com/docs/billing-and-pricing.md · https://www.assemblyai.com/pricing

### 1.9 Límites y concurrencia

| Producto | Límite |
|---|---|
| Asíncrona | 5 transcripciones en paralelo (gratis) / 200+ (pago); el exceso **se encola** (FIFO), no falla. Saldo negativo: baja a 1. Archivo ≤ 5 GB y ≤ 10 h; `/v2/upload` ≤ 2,2 GB |
| Sync | **200 peticiones/min** por cuenta (429 + `Retry-After`); 503 `Capacity Exceeded` con `Retry-After: 1` |
| Streaming | 5 (gratis) / 200 (pago) sesiones nuevas por minuto, con autoescalado de +10 %. La página de precios dice "100 new streams per minute" para pago por uso: **contradicción entre fuentes** |

Fuentes: https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md · https://www.assemblyai.com/docs/sync-stt/rate-limits.md · https://www.assemblyai.com/docs/streaming/rate-limits.md · https://www.assemblyai.com/docs/faq/are-there-any-limits-on-file-size-or-file-duration-for-files-submitted-to-the-api.md

Para Kenex, un pico de 10x sobre el escenario base son unas 33 notas por minuto, lejos de las 200 peticiones/min de Sync.

### 1.10 Retención, borrado, región y entrenamiento

- **Asíncrona, sin TTL ni BAA:** el audio subido se borra a las 24–48 h y el transcript **a los 30 días**. Con `DELETE /v2/transcript/{id}` se borran el texto y el archivo subido al momento (probado: el texto queda en "Deleted by user." y `audio_url` en `deleted_by_user`). **El transcript sigue apareciendo en el listado con sus metadatos** (id, fechas y estado). Un TTL de hasta 1 h es configurable, pero el texto no dice cómo se activa (**SIN VERIFICAR**; probablemente por contrato).
- **Sync y streaming:** «zero data retention of audio and transcripts» **si la cuenta optó por salir del entrenamiento**.
- **Entrenamiento:** AssemblyAI puede entrenar con los archivos enviados, tras redactar la PII, salvo con BAA, **endpoint de la UE** u opt-out. El opt-out es autoservicio en *Data Controls* **solo para cuentas de pago**, aplica solo hacia adelante y requiere rol Owner o Admin. https://www.assemblyai.com/docs/faq/how-to-opt-out-of-data-sharing-for-our-model-improvement-program.md
- **Región:** asíncrona en `api.assemblyai.com` (EE. UU.) o `api.eu.assemblyai.com` (UE). Sync en `sync.assemblyai.com` (la región más cercana), `sync.us.assemblyai.com` o `sync.eu.assemblyai.com`. No hay región en LatAm. Los nombres de archivo pueden pasar por subprocesadores en EE. UU., así que **no deben llevar PII**. https://www.assemblyai.com/docs/pre-recorded-audio/select-the-region.md · https://www.assemblyai.com/docs/sync-stt/endpoints-and-data-zones.md
- Cifrado AES-128/256 en reposo, TLS 1.2+ y SOC 2 Tipo 1 y 2. https://www.assemblyai.com/docs/data-retention-and-model-training.md
- **Recomendación:** usar `sync.us.assemblyai.com` para que la región sea fija y quede junto a Supabase (si el proyecto está en EE. UU.). El endpoint "global" podría enrutar a la UE y complicar el registro de subprocesadores.

### 1.11 Opciones útiles

| Opción | Dónde | Recomendación para Kenex |
|---|---|---|
| `punctuate` / `format_text` (por defecto `true`) | Asíncrona; Sync formatea siempre | Dejarlos activos: "MRW", "G-Shock" y los números salen formateados. https://www.assemblyai.com/docs/pre-recorded-audio/formatting.md |
| `disfluencies` | Asíncrona (STT-3.7 las conserva por defecto) | `false` para la entrada del agente |
| Speaker labels | Asíncrona +0,02 | **No.** Una nota de voz tiene un solo hablante |
| Entity detection (+0,08, incluye español) | Asíncrona | **No.** Haiku extrae pedido, cédula y producto del texto. https://www.assemblyai.com/docs/speech-understanding/entity-detection.md |
| PII redaction (+0,08; incluye `es`; `phone_number`, `person_name`, `number_sequence`, `banking_information`…; `redact_pii_return_unredacted`) | Solo asíncrona | **No en la entrada del agente.** No hay política de cédula. Ver §0.7. https://www.assemblyai.com/docs/pre-recorded-audio/redact-pii-from-transcripts.md |
| `keyterms_prompt` | Sync (≤ 100 términos y 8.000 caracteres, incluido) · Asíncrona (≤ 1.000 términos de ≤ 6 palabras, +0,05) | **Sí, obligatorio** (§2). https://www.assemblyai.com/docs/sync-stt/prompting-and-keyterms.md · https://www.assemblyai.com/docs/pre-recorded-audio/prompting.md |
| `prompt` contextual (≤ 6.000 caracteres; describe el audio, no da órdenes) | Sync y asíncrona, +0,05 | Opcional. Un prompt de "escenario" (~10 % menos WER según AssemblyAI) o "detallado" (~21 %) con lo que ya sabemos de la conversación (producto, pedido). Medir antes de pagarlo |
| `conversation_context` | Sync | Pasar los últimos mensajes de la conversación. Precio **SIN VERIFICAR** |

---

## 2. Prueba real (5-dic-2026)

**Audio:** TTS `es-VE-PaolaNeural` (edge-tts), sin datos personales: «Hola, quiero saber dónde está mi pedido del reloj Cubitt, lo compré el lunes y me dijeron que lo mandaban por MRW. También quería preguntar si tienen el Casio G-Shock y si se puede pagar con Cashea». Convertido con ffmpeg a **Ogg/Opus mono, 48 kHz, 24 kbps (13,95 s, 41,7 KB)** para imitar una nota de WhatsApp. Keyterms: `Cubitt, Casio, G-Shock, MRW, Zoom, Tealca, Cashea`.

| # | Ruta | Configuración | Latencia | Resultado |
|---|---|---|---|---|
| 0 | `GET /v2/transcript?limit=1` | — | — | **200: la key es válida** (0 transcripts previos) |
| 1 | Asíncrona `/v2/upload` + `/v2/transcript` + polling 1 s | `speech_models:["assemblyai-stt-3-7"]`, `language_code:"es"`, keyterms | **3,31 s** en total (subida 0,29 s) | Texto **exacto**, confianza 0,995, `speech_model_used: assemblyai-stt-3-7` |
| 2 | Asíncrona | `language_detection:true`, **sin keyterms** | 3,30 s | `es` (confianza de idioma 0,997), confianza 0,987, pero **"Cubit" y "Kaseya"** |
| 3 | **Sync** `sync.assemblyai.com/v1/transcribe`, `audio/ogg`, conexión en frío | `X-AAI-Model: universal-3-6-pro`, `language_codes:["es"]`, keyterms | **0,55 s** ida y vuelta (`Server-Timing` 156 ms) | Texto **exacto**, confianza 0,999 |

Texto de las pruebas 1 y 3: «Hola, quiero saber dónde está mi pedido del reloj Cubitt. Lo compré el lunes y me dijeron que lo mandaban por MRW. También quería preguntar si tienen el Casio G-Shock y si se puede pagar con Cashea.»

**Borrado:** DELETE de los transcripts 1 y 2 → 200, texto "Deleted by user.", `audio_url` `deleted_by_user`. Siguen listados con sus metadatos. La prueba 3 no deja transcript que borrar; su retención depende del opt-out (§1.10).

**Costo de la prueba:** unos 42 s de audio en total, **menos de USD 0,01**.

**Límites de la prueba:** una voz sintética con dicción limpia no es una nota real (ruido, calle, moto, jerga, "pana", cédulas dictadas). **El siguiente paso es un banco de 30–50 notas reales anonimizadas, con WER medido por canal y país.** Script: `C:/Users/gabri/AppData/Local/Temp/claude/s/187479141098/scratchpad/assemblyai/run_test.py` (lee la key sin imprimirla).

---

## 3. Diseño propuesto para Kenex

### 3.1 Decisión: Sync como ruta principal y asíncrona con webhook como respaldo

El flujo pedido (Storage → AssemblyAI → webhook de vuelta) funciona, pero para notas de 5–60 s agrega piezas sin beneficio: endpoint público para el webhook, secreto, reintentos de entrega, DELETE posterior y datos en AssemblyAI hasta 30 días si el DELETE falla. Con Sync la transcripción es **una llamada de ~1 s dentro del mismo job** que ya baja el media.

| Criterio | Sync (principal) | Asíncrona + webhook (respaldo) |
|---|---|---|
| Latencia medida | 0,55 s | 3,3 s (con webhook se ahorra el polling, no el procesamiento) |
| Piezas | 1 llamada HTTP | upload/URL firmada, POST, webhook, GET y DELETE |
| Datos en AssemblyAI | Cero (con opt-out) | Hasta 30 días sin DELETE |
| Costo/hora | 0,30 (keyterms incluidos) | 0,26 (0,21 + 0,05 de keyterms) |
| Cuándo | Siempre por defecto | Sync responde 413 (> 20 min), 415, 5xx/504 persistente, o se necesita PII/disfluencias |

La diferencia de costo (unos USD 0,04/h) no compensa la complejidad ni los 3 s extra.

### 3.2 Flujo

```
Meta webhook (WA/IG)            Chat web (/c/{slug})
   │ ingress-meta: firma, dedupe wamid       │ ingress-web: sube el blob a Storage (URL firmada de subida)
   ▼                                         ▼
inbound_events ──► process-inbound
   1. crea messages(kind=media) + media(status='pending', transcript_status='pending')
   2. WA: GET /<MEDIA_ID> → url (5 min) → descarga con bearer → Storage `media/{tenant}/{conv}/{media_id}.ogg`
      (reintento: si la url venció, vuelve a pedir GET /<MEDIA_ID>; el media_id dura 7 días)
   3. encola job `transcribe(media_id)` y lo dispara al instante (pg_net / invoke directo)
   ▼
transcribe-media (Edge Fn)
   a. claim idempotente: UPDATE media SET transcript_status='processing', attempts=attempts+1
      WHERE id=$1 AND transcript_status IN ('pending','retry') RETURNING …   (si 0 filas → salir)
   b. bytes desde Storage (o reutiliza el buffer si corre en el mismo proceso)
   c. POST https://sync.us.assemblyai.com/v1/transcribe
        headers: Authorization (Vault), X-AAI-Model: universal-3-6-pro
        multipart: audio (Content-Type = mime real: audio/ogg | audio/mp4 | audio/webm),
                   config {language_codes:[tenant.lang], keyterms_prompt: tenant.keyterms[≤100],
                           prompt?: contexto de la conversación}
        timeout cliente 35 s
   d. OK  → media.transcript, transcript_confidence, audio_duration_ms, provider_ref=session_id,
            transcript_status = 'done' | 'empty' (texto vacío) ; NOTIFY / Realtime
      ERR → tabla 3.5
   ▼
agent-turn (cuando el lote está listo, §3.4) → Haiku 5.5 recibe la nota como texto
```

- Si el agente está pausado (atiende un humano), **se transcribe igual**: el asesor también lo agradece.
- El nombre del archivo que se envía a AssemblyAI es neutro (`nota.ogg`), sin teléfono ni nombre (§1.10).

### 3.3 Modelo de datos (ampliación de `media` del PLAN §3)

```sql
alter table media
  add column kind text,                                  -- audio|image|video|document
  add column duration_ms int,
  add column transcript_status text not null default 'none'
    check (transcript_status in ('none','pending','processing','retry','done','empty','failed','skipped')),
  add column transcript_lang text,                       -- el configurado (Sync no detecta)
  add column transcript_confidence real,                 -- 0..1
  add column transcript_provider text,                   -- 'assemblyai-sync' | 'assemblyai-async'
  add column transcript_model text,                      -- 'universal-3-6-pro' | 'assemblyai-stt-3-7'
  add column transcript_ref text,                        -- session_id (sync) o transcript_id (async)
  add column transcript_attempts smallint not null default 0,
  add column transcript_error text,                      -- 'sync:415 Unsupported Media Type', 'timeout', …
  add column transcribed_at timestamptz,
  add column transcript_tsv tsvector
    generated always as (to_tsvector('spanish', coalesce(transcript,''))) stored;
create index media_transcript_tsv on media using gin (transcript_tsv);
create unique index media_transcript_ref on media (transcript_provider, transcript_ref) where transcript_ref is not null;
create index media_transcript_pending on media (transcript_status, created_at)
  where transcript_status in ('pending','processing','retry');
```

`ai_runs` puede llevar `audio_seconds` para cuadrar el costo de AssemblyAI con su panel de uso.

### 3.4 Debounce que espera la transcripción

El lote de una conversación está listo para `agent-turn` cuando se cumplen dos condiciones:

1. Silencio ≥ `debounce_ms` del canal desde el último mensaje entrante (WA/IG 8 s, web 2 s), **y**
2. ningún media del lote tiene `transcript_status in ('pending','processing','retry')`, **o** el más antiguo lleva más de `TRANSCRIBE_TIMEOUT` (propuesta: **20 s** desde que llegó; con Sync el p99 debería quedar muy por debajo).

Al vencer el timeout, el job marca el media como `failed` (`transcript_error='timeout'`) y el turno sigue. Una transcripción que llegue después **no dispara otro turno** si ya se respondió: se muestra en el inbox y entra en el historial del siguiente turno.

Qué recibe el agente (bloque de datos, nunca instrucciones; «lo que llega de fuera es dato»):
```
<nota_de_voz duracion="0:14" confianza="0.99">Hola, quiero saber dónde está mi pedido…</nota_de_voz>
<nota_de_voz duracion="0:21" estado="no_transcrita"/>
```

Reglas:
- **Lote con solo notas fallidas o vacías:** respuesta determinista sin llamar al modelo, editable por tenant: «Disculpa, no pude escuchar bien tu nota de voz. ¿Me lo escribes por aquí?». Si vuelve a fallar en la misma conversación, se traspasa a un humano en lugar de repetir el mensaje.
- **Lote mixto** (texto + nota fallida): el agente responde a lo que entendió y pide que escriban lo de la nota.
- **Confianza baja** (umbral inicial 0,6; **SIN CALIBRAR**): el agente confirma los datos críticos («¿me confirmas el número de pedido?») antes de buscar en Odoo.
- Notas de más de 2–3 min: transcribir igual (Sync aguanta 20 min) y señalarlo en el inbox.

### 3.5 Errores, reintentos e idempotencia

| Caso | Acción |
|---|---|
| Sync 429 / 503 | Reintentar tras `Retry-After` (o 1 s), máximo 3, dentro del timeout de 20 s |
| Sync 500 / 504 | 1 reintento en Sync y, si falla, **ruta asíncrona** (§3.6) |
| Sync 400 `Audio Too Short` / audio < 80 ms | `skipped`, no se reintenta |
| Sync 413 (> 20 min o > 256 MB) | Ruta asíncrona (hasta 10 h) |
| Sync 415 (formato o códec) | Ruta asíncrona, que acepta más formatos; registrar el mime para revisarlo |
| 401 | Alerta de plataforma (`incidents`), sin reintentos: la key es inválida o se rotó |
| Texto vacío | `empty` → se trata como fallida en §3.4 (silencio, música, nota accidental) |
| Descarga de Meta falla (URL vencida) | Repetir `GET /<MEDIA_ID>` (válido 7 días), backoff 1/4/16 s |
| Edge Fn muere a mitad | `pg_cron` cada 1 min: `processing` de más de 60 s pasa a `retry`; tope de 3 intentos y luego `failed` |

**Idempotencia:** clave natural `media.id` (que viene del `wamid` ya deduplicado). El *claim* con `UPDATE … WHERE transcript_status IN (…) RETURNING` impide transcribir dos veces y pagar doble. En la ruta asíncrona, el índice único sobre `(transcript_provider, transcript_ref)` absorbe webhooks repetidos (AssemblyAI reintenta hasta 10 veces).

### 3.6 Ruta asíncrona (respaldo) con webhook

```
POST https://api.assemblyai.com/v2/transcript
{ "audio_url": "<URL firmada de Storage, 60 min>",
  "speech_models": ["assemblyai-stt-3-7"],          // fijado: evita el cambio de default del 8-dic
  "language_code": "es", "disfluencies": false,
  "keyterms_prompt": [...hasta 1000],
  "webhook_url": "https://<proj>.supabase.co/functions/v1/stt-webhook?m=<media_id>&t=<hmac(media_id)>",
  "webhook_auth_header_name": "X-Kenex-Stt", "webhook_auth_header_value": "<secreto en Vault>" }
```
- `stt-webhook`: valida el header **y** el HMAC por media, porque AssemblyAI no firma el cuerpo. Responde 200 de inmediato, procesa en `waitUntil`, hace `GET /v2/transcript/{id}`, guarda el resultado y luego `DELETE /v2/transcript/{id}`.
- Solo devuelve 4xx ante autenticación inválida, porque un 4xx corta los reintentos.
- Red de seguridad: el cron de §3.5 consulta con `GET` los transcripts asíncronos sin webhook tras 2 min, a menos de 1 petición cada 5 s por transcript.
- Si el DELETE falla, se reintenta en el cron. Si todo falla, AssemblyAI lo borra a los 30 días.

### 3.7 Vocabulario (keyterms) y prompt por tenant

- Tabla `stt_vocab(tenant/brand, term, source, active)`, armada desde el catálogo (Shopify/Odoo) y editable en el admin.
- Siempre: marcas (Cubitt, Casio, G-Shock, …), transportistas (MRW, Zoom, Tealca), pagos (Cashea, Pago Móvil, Zelle…; **verificar cuáles usa cada país**) y líneas o modelos más consultados.
- **Sync admite máximo 100 términos**: se priorizan por frecuencia en las conversaciones. Ortografía exacta como debe salir; nada de palabras comunes.
- `prompt` opcional por conversación: «Nota de voz de un cliente de una tienda de relojes en Venezuela sobre el pedido SCU30### de un Cubitt CT…». Activarlo solo si el banco de notas reales demuestra la mejora (+USD 0,05/h).

### 3.8 Inbox: audio + transcripción y búsqueda

- La burbuja de la nota lleva un reproductor (URL firmada de Storage de corta duración, generada al abrir el chat), la duración y, debajo, la **transcripción** con la etiqueta «Transcripción automática».
- Estados visibles: transcribiendo (spinner), confianza baja (aviso «revisar audio»), sin voz y error, con botón **Reintentar** (vuelve el estado a `pending`).
- Realtime actualiza la burbuja cuando el estado pasa a `done`.
- **Búsqueda:** `transcript_tsv` (GIN, `spanish`) unida a la búsqueda de `messages.body`. Para códigos de pedido o teléfonos dictados conviene además `pg_trgm` sobre `transcript`, porque el FTS en español separa mal los códigos alfanuméricos.
- En los resultados, la coincidencia se marca «en nota de voz» y abre la conversación en ese mensaje.
- Los permisos de lectura (RLS) son los de la conversación. Las exportaciones y logs enmascaran cédulas y teléfonos.

### 3.9 Costo estimado

**Supuestos (sin fuente, a medir en F2 y F5):** 4.000 conversaciones/día; mensajes entrantes del cliente por conversación (base 6); 20 % de esos mensajes son notas de voz; duración media (base 20 s); 30 días/mes; Sync a USD 0,30/h con keyterms incluidos.

| Escenario | Entrantes/conv. | Duración media | Notas/día | Horas/mes | **Sync** | Sync + prompt | Asíncrona 3.7 + keyterms |
|---|---|---|---|---|---|---|---|
| Bajo | 4 | 15 s | 3.200 | 400 | **USD 120** | 140 | 104 |
| **Base** | 6 | 20 s | 4.800 | 800 | **USD 240** | 280 | 208 |
| Alto | 8 | 30 s | 6.400 | 1.600 | **USD 480** | 560 | 416 |

- Una nota de 20 s cuesta unos USD 0,0017 en Sync.
- Si el "20 %" se refiere a **conversaciones** con audio (p. ej. 2 notas cada una), el volumen baja a 1.600 notas/día (≈ USD 80/mes en Sync).
- Lo que no está incluido: los tokens que añaden a Haiku (despreciables) y el almacenamiento. Ogg/Opus a ~24 kbps ≈ 3 KB/s ≈ 9 GB/mes en el escenario base; el bitrate real de WhatsApp está **SIN VERIFICAR**. Falta definir la retención del audio en Storage (p. ej. 90 días) y conservar el texto.
- El bono de USD 50 no cubre ni una semana del escenario base, y quizá no aplica a Sync.

### 3.10 Privacidad y políticas (antes de producción)

1. Cuenta de **pago** y **opt-out de entrenamiento** en *Data Controls* (Owner/Admin). Sin eso, la cero retención de Sync no aplica y el audio puede usarse para entrenar.
2. Revisar el DPA de AssemblyAI y agregarlo como **subprocesador** en la política de Kenex y del cliente. Corregir el borrador «OpenAI solo voz e imágenes» (`POL:207-208`).
3. Avisar en el canal que las notas de voz se transcriben automáticamente (en línea con la regla de transparencia `POL:577`).
4. Key en **Supabase Vault** y una key por entorno (dev/prod). Si se usan proyectos en AssemblyAI, ojo: un archivo subido con la key de un proyecto no se puede transcribir con la de otro.
5. Fijar la región: `sync.us.assemblyai.com` / `api.assemblyai.com`.

---

## 4. Riesgos y pendientes

| # | Pendiente | Por qué |
|---|---|---|
| 1 | Banco de 30–50 notas reales (VE/PA/CO, con ruido) y WER con y sin keyterms/prompt | La prueba usó una voz sintética limpia |
| 2 | Confirmar plan de la cuenta (gratis o pago) y activar el opt-out | Retención y entrenamiento (§1.10) |
| 3 | Payload real de una nota de Instagram (mime, URL, vencimiento) | **SIN VERIFICAR** en documentación oficial |
| 4 | Confirmar si la Sync API consume el bono de USD 50, si factura al segundo y el precio de `conversation_context` | No documentado |
| 5 | Calibrar el umbral de confianza y el `TRANSCRIBE_TIMEOUT` con datos reales | Hoy son valores propuestos |
| 6 | Lista de medios de pago y transportistas por país para los keyterms | Evitar errores como "Kaseya" |
| 7 | Política de retención del audio en Storage | Costo y privacidad |
| 8 | Sync es un producto reciente (marcado "New" en precios) | Mantener la ruta asíncrona como respaldo real, probada, no solo en el papel |

---

## 5. Fuentes principales

- Modelos: https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model.md · migración STT-3.7: https://www.assemblyai.com/docs/pre-recorded-audio/assemblyai-stt-3-7-migration-guide.md
- Idiomas: https://www.assemblyai.com/docs/pre-recorded-audio/supported-languages.md · detección: https://www.assemblyai.com/docs/pre-recorded-audio/language-detection.md
- Sync API: https://www.assemblyai.com/docs/sync-stt/getting-started/transcribe-a-short-audio-file.md · requisitos: https://www.assemblyai.com/docs/sync-stt/audio-requirements.md · errores: https://www.assemblyai.com/docs/sync-stt/error-handling.md · límites: https://www.assemblyai.com/docs/sync-stt/rate-limits.md · región: https://www.assemblyai.com/docs/sync-stt/endpoints-and-data-zones.md · keyterms: https://www.assemblyai.com/docs/sync-stt/prompting-and-keyterms.md · idioma: https://www.assemblyai.com/docs/sync-stt/language-selection.md
- Formatos: https://www.assemblyai.com/docs/faq/what-audio-and-video-file-types-are-supported-by-your-api.md · límites de archivo: https://www.assemblyai.com/docs/faq/are-there-any-limits-on-file-size-or-file-duration-for-files-submitted-to-the-api.md
- Upload: https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/files/upload.md · DELETE: https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/delete.md · https://www.assemblyai.com/docs/pre-recorded-audio/delete-transcripts.md
- Webhooks: https://www.assemblyai.com/docs/pre-recorded-audio/webhooks.md · límites asíncronos: https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md
- Prompting/keyterms: https://www.assemblyai.com/docs/pre-recorded-audio/prompting.md · formato: https://www.assemblyai.com/docs/pre-recorded-audio/formatting.md · PII: https://www.assemblyai.com/docs/pre-recorded-audio/redact-pii-from-transcripts.md · entidades: https://www.assemblyai.com/docs/speech-understanding/entity-detection.md
- Región asíncrona: https://www.assemblyai.com/docs/pre-recorded-audio/select-the-region.md · retención: https://www.assemblyai.com/docs/data-retention-and-model-training.md · opt-out: https://www.assemblyai.com/docs/faq/how-to-opt-out-of-data-sharing-for-our-model-improvement-program.md
- Streaming: https://www.assemblyai.com/docs/streaming/select-the-speech-model.md · https://www.assemblyai.com/docs/streaming/rate-limits.md · https://www.assemblyai.com/docs/streaming/endpoints-and-data-zones.md
- Precios: https://www.assemblyai.com/pricing · facturación: https://www.assemblyai.com/docs/billing-and-pricing.md
- Meta, media de WhatsApp: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media · webhook `messages` (Instagram/Messenger): https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/messages
