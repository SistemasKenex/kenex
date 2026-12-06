# Base de conocimiento (KB) de Kenex

Fuente en archivos de lo que el agente consulta con `kb_search`. Los archivos son la **semilla**; después de cargarlos, el día a día se edita en el **admin**, sección por sección, con historial de versiones.

## Organización

```
kb/
  ve/cubitt/  ve/casio/        documentos solo de Venezuela (country = VE)
  pa/cubitt/                   documentos solo de Panamá (country = PA): no salen en Venezuela
  global/cubitt/               regionales de Cubitt (country = null: todos los países)
  global/comun/                regionales de ambas marcas (brand = null)
  _agente/                     reglas para el system prompt (tono-y-voz: Nova, tuteo y quejas; garantias-reglas): no se cargan como KB
  _fuentes/                    copia exacta de manuales, videos y texto de las webs VE (no se cargan como KB)
  assets.json                  videos e imágenes que el agente puede enviar (bucket kb-assets)
  REVISION-PENDIENTE.md        inconsistencias y preguntas abiertas
```

| Documento (slug) | Archivo | Secciones | Estado |
|---|---|---|---|
| `ve-cubitt-tiendas` | `ve/cubitt/tiendas.md` | 4 | publicado |
| `ve-cubitt-devoluciones` | `ve/cubitt/devoluciones.md` | 3 | publicado (web, 30 días) |
| `ve-cubitt-garantia` | `ve/cubitt/garantia.md` | 4 (1 interna) | publicado (web + decisión de Gabriel) |
| `ve-cubitt-pagos` | `ve/cubitt/pagos.md` | 4 | publicado (web) |
| `ve-cubitt-envios` | `ve/cubitt/envios.md` | 5 | publicado (web) |
| `ve-cubitt-pedidos` | `ve/cubitt/pedidos.md` | 3 | publicado (web) |
| `ve-cubitt-faq-productos` | `ve/cubitt/faq-productos.md` | 10 | publicado (web) |
| `ve-casio-tiendas` | `ve/casio/tiendas.md` | 5 | publicado |
| `ve-casio-garantia` | `ve/casio/garantia.md` | 3 (1 interna) | publicado (web + decisión de Gabriel) |
| `ve-casio-pagos-y-compras` | `ve/casio/pagos-y-compras.md` | 3 | publicado (web) |
| `ve-casio-reparaciones` | `ve/casio/reparaciones.md` | 3 | publicado (web) |
| `cubitt-garantia-politica` | `global/cubitt/garantia-politica.md` | 7 (1 en borrador) | publicado |
| `cubitt-garantia-motivos-diagnostico` | `global/cubitt/garantia-motivos-diagnostico.md` | 6 (internas) | publicado |
| `cubitt-soporte-tecnico` | `global/cubitt/soporte-tecnico.md` | 7 | publicado |
| `cubitt-uso-relojes` | `global/cubitt/uso-relojes.md` | 13 | publicado |
| `cubitt-uso-audio-y-termos` | `global/cubitt/uso-audio-y-termos.md` | 4 | publicado |
| `cubitt-enviar-log-app` | `global/cubitt/enviar-log-app.md` | 3 + 2 videos | publicado |
| `guia-comunicacion-corporativa` | `global/comun/guia-comunicacion.md` | 10 (internas) | publicado |
| `cubitt-garantia-formulario-lark` | `global/cubitt/garantia-formulario-lark.md` | 3 | **borrador** a propósito |
| `cubitt-grabado-termos-laserpecker` | `global/cubitt/grabado-termos-laserpecker.md` | 5 | **borrador** a propósito |
| `pa-cubitt-pedidos-y-pagos` · `pa-cubitt-envios` · `pa-cubitt-devoluciones-y-garantia` | `pa/cubitt/*.md` | 5 + 5 + 5 | publicado (solo PA) |

Originales en `_fuentes/` → documentos: `ManualRegionaldePOSTVENTA.docx` (garantía, motivos, soporte, uso, comunicación, Lark, LaserPecker) · `Motivos de garantía..md` (garantía, motivos, soporte) · `Guía de Comunicación Corporativa.md` (comunicación; su Parte IV en uso de relojes y audio) · `Preguntas Frecuentes (FAQs).md` (producto → regionales; tienda online → `pa/`) · `Guia para que clientes envien log/` (log + videos).

Total: **23 documentos, 120 secciones**. Las secciones de cara al cliente se escriben **tuteando** (Nova tutea, decisión de Gabriel); un texto citado literal de la web puede quedar en usted. En Venezuela, lo publicado en las webs (`cubitt.com.ve`, `casiostore.rower.com.ve`) **manda sobre los manuales regionales** (decisión de Gabriel, 5-dic-2026): los documentos `ve/` llevan la URL en `source_file`, la copia de texto de cada página está en `_fuentes/web-2026-12-05/` y los choques con los manuales se anotan en notas de la KB y en `REVISION-PENDIENTE.md`.

## Formato de un documento

```markdown
---
slug: cubitt-garantia-politica        # único y estable; no cambiarlo después de cargar
title: Política de garantía y devoluciones Cubitt
description: Para qué sirve el documento (no se busca)
country: null                         # VE | PA | ... | null (todos los países)
brand: cubitt                         # cubitt | casio | null (ambas)
vertical: garantias                   # ventas | pedidos | garantias | info
status: published                     # published | draft (el agente no lo ve) | archived
source_kind: docx
source_file:                          # nombre del original en kb/_fuentes (o URL)
  - ManualRegionaldePOSTVENTA.docx
tags: [garantia, devolucion]          # se suman a los tags de cada sección
---

# Título

## Garantía Cubitt: duración y qué cubre
<!-- key: cobertura | audience: cliente | tags: garantia, 12 meses, cuanto dura -->
Texto de la sección...
```

**Reglas de las secciones** (el agente recupera por sección y el admin edita por sección):
- Cada `## Encabezado` es una sección: **un tema que un cliente preguntaría**, autocontenido, de 80 a 400 palabras. El encabezado se escribe como la pregunta o el tema ("El reloj no carga…"), porque pesa más en la búsqueda.
- La línea de comentario justo bajo el encabezado lleva los metadatos, separados por `|`:
  - `key`: clave estable (minúsculas y guiones). Es la identidad de la sección: **no cambiarla** aunque cambie el título.
  - `audience: cliente` (por defecto) = el agente puede explicarlo al cliente. `audience: interno` = procedimiento interno: el agente lo usa para razonar, **no lo cita** al cliente.
  - `status: draft` = la sección no la ve el agente (por ejemplo, política sin confirmar).
  - `tags`: sinónimos y palabras como las escribe el cliente, sin preocuparse por tildes ("no carga, bateria, se descarga").
- Los `###` dentro de una sección son parte de esa sección.
- Notas que no son del manual: en un bloque `> Nota de la KB (no es del manual): ...`.
- Lo que está antes del primer `##` es la descripción del documento (no se busca).

## Cómo se edita

**Lo normal: en el admin** (Base de conocimiento → documento → sección). Cada guardado deja la versión anterior en `kb_section_versions` (trigger), con autor y nota; desde el historial se ve y se recupera cualquier versión. Para retirar una sección, pasarla a **borrador**; **no eliminar** secciones que vienen de archivo (las que tienen `key`), porque la siguiente recarga las vuelve a crear.

**Desde archivos** (cambios grandes, documentos nuevos, manuales nuevos): editar el `.md` y recargar.

## Cómo se recarga desde archivos sin pisar ediciones

```
python -I scripts/kb_build.py --check      # valida formato y muestra secciones por documento
python -I scripts/kb_build.py --status     # compara archivos con la base, sección por sección (solo lectura)
python -I scripts/kb_build.py --apply      # aplica en la base
python -I scripts/kb_upload_assets.py      # sube videos (kb-assets) y originales (kb-sources) y registra kb_assets
```

Regla (la implementa `scripts/kb_build.py`):
- Documentos por `slug` y secciones por (`documento`, `key`): lo nuevo se inserta.
- Una sección (o documento) **editada en el admin** (`updated_by` con valor) **no se toca**: el admin manda. Cualquier cambio desde el admin la "congela", incluso moverla o marcarla como verificada.
- Las que nadie tocó en el admin se actualizan si cambiaron en el archivo.
- Una sección que se quitó del archivo pasa a **borrador**; nunca se borra.
- `--status` marca `CONFLICTO` cuando el archivo cambió pero la sección fue editada en el admin: se copia el cambio a mano en el admin, o se fuerza.
- `--apply --force` hace que gane el archivo, también sobre ediciones del admin (la versión anterior queda en el historial). No se usa para la migración 0300.

Migraciones de la KB, todas **generadas** por `scripts/kb_build.py` y ya aplicadas (5-dic): `0300_kb_seed.sql` (carga inicial), `0301_kb_encabezados_busqueda.sql` (encabezados para la búsqueda), `0302_kb_web_ve_y_decisiones.sql` (webs de VE y decisiones de Gabriel), `0303_kb_encabezados_ve.sql` y `0304_kb_encabezado_cashea.sql` (encabezados en forma de pregunta), `0305_kb_tuteo_y_conciliaciones.sql` (tuteo de Nova, Cashea y conciliaciones) , `0306_kb_tags_envio_registro.sql` (tags de búsqueda), `0307_kb_pagos_igtf_binance_tasa.sql` (IGTF, Binance y tasa BCV) y `0308_kb_pagos_lista_cerrada.sql` (formas de pago verificadas en vivo, lista cerrada). Las migraciones aplicadas no se reescriben (`migrate.py` las marcaría MODIFIED): `kb_build.py` sin `--out` se niega a pisar la 0300. Para recargar:
- rápido, sin migración: `python -I scripts/kb_build.py --apply`;
- dejando rastro en el repo: `python -I scripts/kb_build.py --out supabase/migrations/03NN_kb_<tema>.sql` y luego `python -I scripts/migrate.py`. Cada archivo contiene la KB completa y es idempotente, así que una base nueva queda igual aplicando todas en orden.

Assets: se declaran en `kb/assets.json` (archivo, ruta en el bucket, documento y sección). Título y texto de envío (`send_caption`) se escriben solo al crear el registro; después se editan en el admin (`--force` los sobrescribe). Los originales de `_fuentes/` van al bucket privado `kb-sources` con nombres ASCII (sin espacios ni tildes).
