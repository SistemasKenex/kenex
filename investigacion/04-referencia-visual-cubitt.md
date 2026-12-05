# 04 · Referencia visual: cubittofficial.com → lenguaje visual para Kenex

> Fecha: 5-dic-2026. Uso: **referencia de estilo**, no copia de marca. Fuente: HTML de la home, `/collections/smartwatches` y `/products/cubitt-hero-gen-4`, más 18 hojas CSS del tema (descargadas con curl; análisis de frecuencias por script). Sin capturas de pantalla: la composición se describe a partir del código.

## 0. Qué es el sitio técnicamente

- **Shopify**, tema **Impact v4.4.0** (`Shopify.theme.schema_name = "Impact"`), duplicado y muy personalizado (`theme_store_id: null`, secciones propias con prefijos `mak-`, `cubitt-`, `hgc-`, `pft-` y una ficha de producto llamada `section-main-product-figma.css`).
- **Dónde viven los tokens:** un `<style>` inline en el `<head>` que Liquid genera desde los ajustes del tema (`:root { --spacing-*, --text-*, --accent, --rounded-*, --shadow-* }`), con overrides por breakpoint (700 / 1000 / 1150 / 1400 / 1600 px). El CSS base está en `assets/theme.css` (205 KB); el estilo “premium” real está en las secciones a medida.
- Los colores se guardan como tripletas RGB (`--accent: 43 60 124`) para usar `rgb(var(--x) / alpha)`. Patrón útil para Kenex.
- Cada sección define su propio esquema con `--background` / `--text-color` (18 secciones blancas, 12 con texto blanco sobre fondo oscuro o imagen).

## 1. Personalidad visual

Tecnología de consumo con pretensión premium: lienzo gris perla (#F2F2F2), tarjetas blancas muy redondeadas (18 a 24 px) y texto casi negro (#1A1A1A/#111). Una sola familia geométrica (DM Sans) en negrita 700 a 900, con titulares grandes y tracking negativo (-0.045em) que contrastan con un cuerpo pequeño (14 px) y algo abierto (+0.02em). El color de marca es sobrio (azul marino índigo #2B3C7C / #122B76) y el “momento wow” se reserva para un degradado oscuro→índigo→violeta en los CTA de compra. La capa de detalle es **liquid glass**: header y botones translúcidos con `backdrop-filter: blur(14–22px) saturate(140%)`, sombras en capas con un brillo interior de 1 px. Movimiento lento y suave (curva expo-out `cubic-bezier(.16,1,.3,1)`, hovers de hasta 1–1.3 s con elevación de 3 px y zoom 1.02). Botones en píldora, iconos de línea a 1.5–2 px. Solo tema claro.

## 2. Extracción (datos medidos)

### 2.1 Tipografía
| Aspecto | Valor en Cubitt |
|---|---|
| Familia | **DM Sans** para títulos y cuerpo (autoalojada en el CDN de Shopify; es una fuente libre de Google Fonts, licencia OFL). Respaldo `system-ui`. Mono: pila del sistema. |
| Pesos (frecuencia en CSS) | 700 (91), 600 (57), 400 (33), 800 (25), 900 (17), 500 (5) |
| Escala desktop ≥1400 px | h0 64 · h1 48 · h2 40 · h3 28 · h4 24 · h5/h6 20 px |
| Escala 700–1399 px | h0 52 · h1 36 · h2 28 · h3 26 · h4 20 · h6 18 px |
| Cuerpo desktop | base **14 px**, sm 12, xs 11, lg 18 (en móvil base 16) |
| Titulares en secciones a medida | `clamp(2rem, 4vw, 4.8rem)` y similares |
| Tamaños fijos más usados | 13 px (61), 14 (49), 12 (33), 11 (22), 16 (18), 15 (16) |
| Letter-spacing | cuerpo `+0.02em`; titulares display `-0.045em` a `-0.055em`; eyebrows en mayúsculas `+0.08` a `+0.12em` |
| Line-height | 1 (56, titulares y botones), 1.2 (27), 1.5 (13), 1.4 (12) |

### 2.2 Paleta (hex y frecuencia en CSS + estilos inline)
| Rol | Hex | Uso |
|---|---|---|
| Blanco (tarjetas, header, footer) | `#FFFFFF` | 196 |
| Texto casi negro | `#111111` / `#1A1A1A` | 90 / 33 (+ `--text-primary: 26 26 26`) |
| Negro puro | `#000000` | 44 (badges de oferta) |
| Fondo principal | `#F2F2F2` | 18 (+ `--background-primary`) |
| Superficie de imagen | `#F5F5F5`, `#EEEEEE` | 17 / 16 |
| Bordes | `#E3E3E3`, `rgb(26 26 26 / .12)` | 16 / variable `--border-color` |
| Texto secundario | `#777777`, `#999999`, `#535353` | 23 / 18 / 8 |
| Acento de marca (botones) | `#2B3C7C` | `--accent`, `--button-background-primary` |
| Acento “best seller” | `#122B76` | 5 |
| Violeta de upsell | `#482BC7` | 30 |
| Badge suave | `#C9CFE7` | `--primary-badge-background` |
| Degradado CTA | `linear-gradient(162deg, #1A1A1A 0%, #49507F 54%, #8A38F5 106%)` | botón de compra |
| Degradado upsell | `linear-gradient(161deg, #482BC7 1%, #AE3BB9, #739AB4 109%)` | 6 |
| Éxito | texto `#00AE77` sobre `#E0F5EF` | |
| Aviso | texto `#FFD44A` sobre `#FFFAE9` | |
| Error | texto `#F83A3A` sobre `#FEE7E7` (también `#D32F2F`) | |
| Estrellas | `#FFB74A` | |
| Header oscuro (ajuste) | `#2D2D2D` | `--header-background`, aunque el header real es de vidrio |

**Ojo con el contraste:** `#777` sobre blanco da ≈4.5:1 (en el límite AA) y `#999` no pasa; los textos de estado `#00AE77`, `#FFD44A` y `#F83A3A` sobre fondo claro tampoco pasan AA. Para una herramienta de trabajo hay que oscurecerlos (ver §3).

### 2.3 Forma, profundidad y movimiento
- **Radios (tokens):** xs 4 · sm 9 · base 18 · lg 36 · full · **botón 60 px (píldora)** · input 8 px · tarjeta best-seller 24 px · mega menú 18 px. Más usados en CSS: `999px` (60), `8px` (42), `12px` y `6px` (19 c/u), `20px` (12).
- **Sombras (tokens):** `0 2px 8px / .1`, `0 5px 15px / .1`, `0 5px 30px / .1`, `0 -4px 50px / .1`, todas con el color del texto. En las secciones a medida: sombras de vidrio en capas, p. ej. `0 14px 38px #0000002e, inset 0 1px #ffffffd1`.
- **Vidrio:** `backdrop-filter: blur(14px) saturate(140%)` (10 usos), 16–22 px en botones flotantes, header con opacidad 0.59 y blur 14 px. Usan `@supports not (backdrop-filter…)` como respaldo.
- **Transiciones:** UI base de 150–250 ms (`opacity .2s ease-in-out` es la más común); curva estrella `cubic-bezier(.16,1,.3,1)` (73 usos), luego `(.22,1,.36,1)` (20). Hover de tarjetas de 1000 ms y media de 1300 ms (lento, “de lujo”).
- **Animaciones:** revelados al entrar (`*-reveal`), brillo que cruza (`*-shine`), flotación y leve inclinación (`soft-float`, `soft-tilt`), botón que “respira”, marquesina. Respetan `prefers-reduced-motion`.
- **Modo oscuro:** no existe (`prefers-color-scheme` = 0 apariciones). Hay secciones oscuras puntuales por esquema de sección.

### 2.4 Layout y densidad
- Contenedor máximo **1300 px** (angosto 1050; algunas secciones hasta 1600).
- Gutter de contenedor: 20 px (móvil) → 32 px (≥700) → 48 px (≥1000).
- Gutter de grid: 20 → 24 px. Espaciado vertical entre secciones: 32 → 48 → 56 → 64 px.
- Escala de espaciado estilo Tailwind (base 4 px con medios pasos de 2 px).
- Inputs de 42 px (móvil) / 50 px (desktop), padding horizontal de 16 a 20 px.
- Densidad **baja**: e-commerce de escaparate, mucho aire, una idea por bloque.

### 2.5 Componentes
- **Botones:** píldora (60 px), 700, tamaño `--text-sm`, padding 12×24; primario relleno con el acento; en hover se vuelve contorno (fondo transparente con `inset 0 0 0 2px currentColor`). Variantes sm/lg/xl, `subdued` (texto al 10 %) y `outline`. Los CTA de compra llevan el degradado oscuro→violeta.
- **Tarjetas:** blancas sobre el gris del lienzo, radio de 24 px, la imagen va en un pozo `#F5F5F5`, hover con elevación de 3 px y zoom de 1.02, y un botón “+” que gira 90°.
- **Inputs:** radio de 8 px, borde de 1 px con el texto al 12 %, fondo transparente.
- **Iconos:** SVG de línea con trazo de 2 (27), 1.5 (19) o 1.8 (16), extremos redondeados.
- **Imágenes:** fotografía de producto sobre gris claro y fotos de estilo de vida; 152 `<img>` en la home, casi todas con `loading="lazy"`; reels sociales en la parte baja.

## 3. Tokens propuestos para Kenex

Criterio: conservamos la **gramática** (lienzo gris perla + superficies blancas, una sans geométrica, acento índigo sobrio, violeta solo para “momentos IA”, vidrio solo en capas flotantes, curva expo-out) y **cambiamos los valores** para que Kenex no parezca un clon: el índigo se lleva hacia un azul más eléctrico, el degradado es otro y el contraste sube a AA.

### 3.1 Variables CSS (tripletas RGB, patrón `rgb(var(--x) / α)`)

```css
:root {
  /* Neutros */
  --k-canvas:        244 244 243;  /* #F4F4F3  lienzo de la app */
  --k-surface:       255 255 255;  /* #FFFFFF  paneles, tarjetas */
  --k-surface-2:     250 250 249;  /* #FAFAF9  filas alternas, cabeceras de tabla */
  --k-surface-sunk:  238 238 236;  /* #EEEEEC  pozos, burbujas entrantes */
  --k-border:        26 26 26;     /* úsese a .10–.14 → borde estándar */
  --k-text:          24 24 27;     /* #18181B  texto principal */
  --k-text-2:        82 82 91;     /* #52525B  secundario (7.7:1 sobre blanco) */
  --k-text-3:        113 113 122;  /* #71717A  meta/placeholder (4.8:1) */

  /* Marca Kenex: índigo eléctrico (no el navy de Cubitt) */
  --k-primary-50:  239 242 255;  /* #EFF2FF */
  --k-primary-100: 224 230 255;  /* #E0E6FF */
  --k-primary-200: 194 205 255;  /* #C2CDFF */
  --k-primary-300: 150 167 250;  /* #96A7FA */
  --k-primary-400: 104 124 240;  /* #687CF0 */
  --k-primary-500: 72 90 224;    /* #485AE0 */
  --k-primary-600: 52 66 199;    /* #3442C7  botón primario, links */
  --k-primary-700: 41 52 163;    /* #2934A3  hover/pressed */
  --k-primary-800: 33 42 128;    /* #212A80 */
  --k-primary-900: 26 32 92;     /* #1A205C */

  /* IA / copiloto: violeta, solo para sugerencias y features de IA */
  --k-ai-500: 124 77 255;        /* #7C4DFF */
  --k-ai-50:  245 241 255;       /* #F5F1FF */
  --k-ai-gradient: linear-gradient(150deg, #18181B 0%, #2E3A9E 55%, #7C4DFF 110%);

  /* Estados (texto oscurecido para pasar AA) */
  --k-success: 4 120 87;   --k-success-bg: 224 245 238;  /* #047857 / #E0F5EE */
  --k-warning: 146 64 14;  --k-warning-bg: 255 247 225;  /* #92400E / #FFF7E1 */
  --k-danger:  198 40 40;  --k-danger-bg:  254 232 232;  /* #C62828 / #FEE8E8 */
  --k-info:    3 105 161;  --k-info-bg:    224 242 254;  /* #0369A1 / #E0F2FE */

  /* Radios */
  --k-radius-xs: 4px;    /* checkboxes, chips de teclado */
  --k-radius-sm: 6px;    /* inputs, botones de la app */
  --k-radius-md: 10px;   /* paneles, popovers, burbujas */
  --k-radius-lg: 16px;   /* tarjetas de dashboard, modales */
  --k-radius-xl: 24px;   /* chat web, marketing */
  --k-radius-full: 9999px;

  /* Sombras: suaves, con el color del texto; vidrio solo en flotantes */
  --k-shadow-xs: 0 1px 2px rgb(24 24 27 / .06);
  --k-shadow-sm: 0 2px 8px rgb(24 24 27 / .08);
  --k-shadow-md: 0 6px 20px rgb(24 24 27 / .10);
  --k-shadow-lg: 0 16px 40px rgb(24 24 27 / .14);
  --k-shadow-glass: 0 12px 32px rgb(0 0 0 / .14), inset 0 1px 0 rgb(255 255 255 / .8);
  --k-glass-bg: rgb(255 255 255 / .72);
  --k-glass-blur: blur(16px) saturate(140%);

  /* Movimiento */
  --k-ease-out: cubic-bezier(.16, 1, .3, 1);
  --k-ease-std: cubic-bezier(.2, .8, .2, 1);
  --k-dur-1: 120ms;  /* hover, focus */
  --k-dur-2: 180ms;  /* popovers, toggles */
  --k-dur-3: 260ms;  /* drawers, modales */

  /* Tipografía */
  --k-font-sans: "DM Sans", ui-sans-serif, system-ui, sans-serif;
  --k-font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}

[data-theme="dark"] {
  /* Cubitt no tiene modo oscuro: este es propio de Kenex (turnos largos de agentes) */
  --k-canvas: 14 14 16;  --k-surface: 24 24 27;  --k-surface-2: 30 30 34;  --k-surface-sunk: 39 39 42;
  --k-border: 255 255 255;  /* a .10 */
  --k-text: 244 244 245;  --k-text-2: 161 161 170;  --k-text-3: 130 130 140;
  --k-primary-600: 120 138 255;  --k-primary-700: 150 165 255;
  --k-glass-bg: rgb(24 24 27 / .72);
}
```

### 3.2 Tailwind v4 (`@theme`)

```css
@import "tailwindcss";
@theme {
  --font-sans: "DM Sans", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;

  --color-canvas: #F4F4F3;   --color-surface: #FFFFFF;   --color-surface-2: #FAFAF9;  --color-sunk: #EEEEEC;
  --color-ink: #18181B;      --color-ink-2: #52525B;     --color-ink-3: #71717A;
  --color-line: rgb(26 26 26 / .12);

  --color-primary-50: #EFF2FF;  --color-primary-100: #E0E6FF; --color-primary-200: #C2CDFF;
  --color-primary-300: #96A7FA; --color-primary-400: #687CF0; --color-primary-500: #485AE0;
  --color-primary-600: #3442C7; --color-primary-700: #2934A3; --color-primary-800: #212A80;
  --color-primary-900: #1A205C;
  --color-ai: #7C4DFF;  --color-ai-50: #F5F1FF;

  --color-success: #047857; --color-success-bg: #E0F5EE;
  --color-warning: #92400E; --color-warning-bg: #FFF7E1;
  --color-danger:  #C62828; --color-danger-bg:  #FEE8E8;
  --color-info:    #0369A1; --color-info-bg:    #E0F2FE;

  --radius-xs: 4px; --radius-sm: 6px; --radius-md: 10px; --radius-lg: 16px; --radius-xl: 24px;

  --shadow-xs: 0 1px 2px rgb(24 24 27 / .06);
  --shadow-sm: 0 2px 8px rgb(24 24 27 / .08);
  --shadow-md: 0 6px 20px rgb(24 24 27 / .10);
  --shadow-lg: 0 16px 40px rgb(24 24 27 / .14);
  --shadow-glass: 0 12px 32px rgb(0 0 0 / .14), inset 0 1px 0 rgb(255 255 255 / .8);

  --ease-out-expo: cubic-bezier(.16, 1, .3, 1);

  /* Escala de texto para app (no la de marketing) */
  --text-2xs: 0.6875rem;  --text-2xs--line-height: 1rem;      /* 11/16 eyebrows, badges */
  --text-xs:  0.75rem;    --text-xs--line-height: 1.125rem;   /* 12/18 meta, timestamps */
  --text-sm:  0.8125rem;  --text-sm--line-height: 1.25rem;    /* 13/20 tablas, lista de conversaciones */
  --text-base:0.875rem;   --text-base--line-height: 1.375rem; /* 14/22 cuerpo, mensajes */
  --text-md:  1rem;       --text-md--line-height: 1.5rem;     /* 16/24 títulos de panel */
  --text-lg:  1.25rem;    --text-lg--line-height: 1.75rem;    /* 20 títulos de página */
  --text-xl:  1.75rem;    --text-xl--line-height: 2.125rem;   /* 28 KPI */
  --text-2xl: 2.5rem;     --text-2xl--line-height: 2.75rem;   /* 40 marketing / onboarding */
}
```

Si la app usa shadcn/ui, mapear: `--background → canvas`, `--card → surface`, `--foreground → ink`, `--muted-foreground → ink-2`, `--border/--input → line`, `--primary → primary-600`, `--ring → primary-400`, `--destructive → danger`, `--radius → 10px`.

### 3.3 Tipografía
- **DM Sans** se puede usar tal cual: es libre (Google Fonts, OFL), no hace falta buscar un equivalente. Cargarla con `next/font/google` (autoalojada, sin petición a Google en runtime) o con `@fontsource-variable/dm-sans`. La versión variable trae eje de peso y eje óptico (`opsz`); conviene activar `font-optical-sizing: auto`, que mejora la lectura a 12–14 px.
- **Pesos en la app:** 400 cuerpo, 500 etiquetas y nombres en listas, 600 títulos de panel y cabeceras de tabla, 700 solo en KPIs y títulos de página. Evitar 800/900 en la app; quedan para marketing y onboarding.
- **Tracking:** 0 en cuerpo de 13–14 px (el +0.02em de Cubitt funciona en escaparate, pero en tablas ensancha las columnas); `-0.02em` desde 20 px; `-0.035em` en KPIs y display; `+0.06em` en eyebrows y cabeceras en mayúsculas de 11 px.
- **Números:** usar `font-variant-numeric: tabular-nums` en tablas, SLA y contadores. **Pendiente de verificar** que DM Sans incluya `tnum`; si no lo trae, usar la mono (JetBrains Mono, OFL) para IDs, horas y montos.
- Alternativa si el equipo prefiere más neutralidad en tablas densas: Inter (OFL) en la app y DM Sans en marketing y chat web.

### 3.4 Espaciado
Base de 4 px (igual que Cubitt y que Tailwind). En la app se trabaja con 4/8/12/16/24; 32/48/64 solo para marketing y estados vacíos.
- Gutter de panel: 16 px; padding de tarjeta de dashboard: 20 px; gap de grid de KPIs: 16 px.
- Contenedor de páginas de configuración: 1050–1100 px (el “narrow” de Cubitt); el inbox ocupa todo el ancho.
- Controles: 32 px (compacto) / 36 px (default) / 40 px (grande). Los 50 px de Cubitt son de e-commerce.

## 4. Cómo llevar ese estilo a una app densa

**Regla general: el “premium” de Cubitt viene de cuatro cosas (lienzo gris + superficies blancas, una sola sans bien pesada, acento contenido y movimiento suave). Esas se conservan. Lo que es escaparate (aire, píldoras gigantes, hovers de 1 s, vidrio en todo) se recorta.**

### 4.1 Inbox de 3 columnas
- **Estructura:** riel de navegación de 56 px (íconos) o 232 px expandido · lista de conversaciones de 320–360 px · hilo flexible (mensajes con ancho máximo de ~720 px) · panel de contacto/ticket de 320 px que se puede colapsar.
- **Fondos:** riel y lista sobre `surface`, hilo sobre `canvas` (gris perla) con burbujas: salientes en `primary-600` con texto blanco, entrantes en `surface` con borde `line`, notas internas en `warning-bg`. Así se reproduce el “tarjeta blanca sobre gris” de Cubitt sin sumar sombras.
- **Separación:** bordes de 1 px `rgb(26 26 26 / .10)`, sin sombras entre columnas. Las sombras quedan solo para popovers, menús, modales, la paleta de comandos y los toasts.
- **Ítem de conversación:** 64–72 px de alto: avatar de 32 px, nombre en 13 px/500, preview en 13 px/400 `ink-2` (una línea con elipsis), hora en 12 px `ink-3` tabular. El canal se marca con un ícono de línea de 14 px y un punto de color; el resto de la fila se queda neutro. No hay que pintar la fila entera del color del canal.
- **Estados:** no leído = punto `primary-600` + nombre en 600. Seleccionado = fondo `primary-50` + barra izquierda de 2 px `primary-600`. SLA en riesgo = badge `warning` y vencido = `danger`, ambos en píldora (aquí sí, la píldora de Cubitt).
- **Compositor:** tarjeta `surface` con radio de 10 px, borde `line` y foco `ring` de 2 px `primary-400 / .4`. Las sugerencias de IA aparecen en un chip con borde degradado (`--k-ai-gradient` como border-image o máscara) y fondo `ai-50`.

### 4.2 Tablas
- Fila de 40 px (compacta 32), texto de 13 px, sin cebra; hover `surface-2`; seleccionada `primary-50`.
- Cabecera sticky de 11 px/600 en mayúsculas con `+0.06em` y color `ink-2` (es la traducción de los eyebrows de Cubitt).
- Números alineados a la derecha y tabulares. Los badges de estado van en píldora de 20 px de alto, 11–12 px/500, fondo `*-bg` y texto oscuro.
- Las acciones de fila aparecen en hover con un fade de 120 ms. Nada de zoom ni elevación en filas.

### 4.3 Formularios
- Inputs de 36 px, radio de 6 px, borde `line`, label de 12–13 px/500 encima y ayuda de 12 px `ink-3`.
- Foco con anillo de 2 px `primary-500 / .35` más el borde `primary-600`. Errores con texto `danger` (#C62828) y borde del mismo color.
- **Botones de la app:** radio de 6–8 px (no píldora: la píldora desperdicia ancho en barras de herramientas), 13–14 px/600 y alto de 32–36 px. Primario relleno `primary-600`, secundario `surface` con borde, ghost para toolbars. El truco de Cubitt de “relleno a contorno en hover” no se usa en la app (parece un estado desactivado); en su lugar se oscurece a `primary-700`.
- La **píldora** se reserva para filtros/segmented controls, badges, tags y el CTA principal del chat web y del onboarding.

### 4.4 Dashboard
- Tarjetas KPI blancas con radio de 16 px sobre `canvas`, sombra `xs` o ninguna, número de 28 px/700 con `-0.035em` y etiqueta de 12 px `ink-2`. Es la parte que más puede parecerse a Cubitt.
- Gráficos con una paleta categórica propia (validar contraste); el violeta IA no se usa para series de datos.

### 4.5 Vidrio, degradados y movimiento
- **Vidrio** (`--k-glass-bg` + `--k-glass-blur`) solo en capas flotantes que no tapan listas largas: barra superior del chat web, paleta de comandos, toasts y la barra de acciones masivas. Hay que incluir el fallback `@supports not (backdrop-filter: blur(1px))` con fondo opaco. Sobre listas con scroll, el blur cuesta en rendimiento y en legibilidad.
- **Degradado** (`--k-ai-gradient`) solo para lo que hace la IA: botón “Sugerir respuesta”, resumen de conversación, banner del copiloto. Si aparece en todas partes deja de comunicar.
- **Movimiento:** 120–260 ms con `--k-ease-out`. Los hovers de 1–1.3 s, el brillo que cruza, la flotación y el botón que respira de Cubitt no van en la app; como mucho, un brillo único en el estado vacío o en el onboarding. Respetar `prefers-reduced-motion`.

### 4.6 Chat web (widget para clientes finales)
Aquí cabe casi todo el estilo de escaparate: lanzador en píldora o círculo, panel con radio de 24 px, header de vidrio, burbujas de 18 px, CTA en píldora y DM Sans a 15 px. El widget debe aceptar el color de marca del cliente vía `--k-primary-600`; el índigo de Kenex es solo el default.

### 4.7 Accesibilidad (no heredar los atajos de Cubitt)
- No usar `#999` para texto y no poner texto de estado en `#00AE77`, `#FFD44A` ni `#F83A3A` sobre fondo claro: no pasan AA. Ya están reemplazados en §3.
- Foco visible siempre (Cubitt apenas lo trabaja). Áreas táctiles de 32 px como mínimo en desktop y 44 px en el chat web móvil.

## 5. Qué NO copiar

- **Marca:** nombre, logotipo, wordmark, favicon y el par exacto de colores de marca (`#2B3C7C` / `#122B76`). Kenex usa su propio índigo (`#3442C7`).
- **Degradados firma:** `#1A1A1A → #49507F → #8A38F5` (CTA) y `#482BC7 → #AE3BB9 → #739AB4` (upsell). Kenex tiene un degradado propio con otros ángulos, paradas y colores.
- **Assets:** fotografías de producto y de estilo de vida, videos, reels, ilustraciones, íconos SVG del tema, cursores personalizados (`cursor-close.svg`, `cursor-zoom-*.svg`) y el `checkmark.svg`.
- **Textos:** copys, claims, nombres de producto y microcopy de ofertas.
- **Código:** el CSS de `theme.css` pertenece a un tema comercial de Shopify (Impact) con licencia de uso por tienda, y las secciones `mak-*`/`cubitt-*` son desarrollo a medida de ellos. No se copia ni una regla: se reconstruye desde los tokens de este documento.
- **Composiciones específicas:** collage del hero, tabs de “premium features”, carrusel de best sellers con botón “+” giratorio y muro de reels. Se toma el principio (tarjeta blanca sobre gris, jerarquía fuerte), no el layout.
- **Patrones de venta:** badges de oferta en negro, marquesina de anuncios y upsells. No tienen lugar en un SaaS de servicio al cliente.

## Anexo: archivos fuente (datos no confiables, solo lectura)
`C:/Users/gabri/AppData/Local/Temp/claude/s/187479141098/scratchpad/cubitt/raw/` → `home.html`, `collection.html`, `product.html`, `css/*.css` (18 hojas). Script de análisis: `C:/Users/gabri/AppData/Local/Temp/claude/s/187479141098/scratchpad/analyze.py`.
