# Design system — Linked Buses

Fuente de verdad visual del `frontend-dashboard`. Los tokens viven en
[`frontend-dashboard/src/index.css`](../frontend-dashboard/src/index.css) (`@theme` de Tailwind v4);
este documento explica **por qué** son así.

## Dirección

| | |
|---|---|
| **Estilo** | Minimalism & Swiss: limpio, funcional, alto contraste, sin decoración; tarjetas redondeadas (`rounded-xl`). |
| **Modo** | Claro. |
| **Identidad** | **Linked Buses**. Logo "C · Ruta circular": una lista enlazada circular (anillo con flecha y nodos) que también es una ruta de autobús, con un autobús de frente al centro. Nombre en dos tonos: **Linked** en azul rey, **Buses** en marino. Sin logotipos, nombres ni layouts de productos de terceros. El escudo de los Gatos Negros aparece **solo en el autobús 3D**. |
| **Layout** | Selector de unidades en tarjetas → gemelo 3D como protagonista + indicadores → alertas y tendencias → ciberseguridad. |
| **Densidad** | Media: tarjetas con `p-4`/`p-5`, separación `gap-6`. |
| **Movimiento** | Sobrio, con significado: indicador que se desliza en pestañas y controles segmentados, entrada escalonada de paneles, números que se deslizan al nuevo valor, avisos que entran y salen; giro lento del 3D con botón de pausa y transición de cámara entre vistas. Librería `motion` (`MotionConfig reducedMotion="user"` en `main.tsx`): con *reducir movimiento* se omiten las transformaciones. |

## Logo e íconos

- Componente: `frontend-dashboard/src/components/Logo.tsx` — `LogoIcono` (cuadro azul rey: barra superior,
  tamaños chicos) y `LogoMarca` (anillo con nodos; variante `oscuro`).
- Archivos en `frontend-dashboard/public/`, todos del mismo SVG: `favicon.svg`, `favicon.ico` (16/32/48),
  `apple-touch-icon.png` (180, sin esquinas: iOS las recorta), `icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png` (logo dentro de la zona segura del 80 %), `notificacion-icono.png` y
  `notificacion-insignia.png` (silueta blanca para la barra de Android). `manifest.webmanifest` hace instalable el
  dashboard (en iPhone es requisito para las notificaciones push).
- Login de Keycloak: `identity/themes/telematica/login/resources/img/isotipo.svg` y `favicon.ico`; el nombre va fijo
  en la plantilla (no depende del nombre del realm del servidor).
- No usar el logo por debajo de 16 px ni cambiar sus colores; sobre fondo oscuro, `LogoMarca oscuro`.

## Color

Todo color de texto cumple **WCAG AA (≥ 4.5:1)** sobre los tres fondos; la tabla muestra el peor caso (`chrome`).
Base: perfil "Analytics Dashboard" de la skill ui-ux-pro-max (azul de datos, fondo claro), con los colores del logo.

| Token | Hex | Uso | Contraste mín. |
|---|---|---|---|
| `canvas` | `#f4f7fc` | Fondo de página | — |
| `surface` | `#ffffff` | Tarjetas, barra superior | — |
| `chrome` | `#e8eef7` | Fondos de controles | — |
| `line` | `#dce4f0` | Bordes y divisores (decorativo) | — |
| `ink` | `#0b1b3f` | Texto principal (marino) | 14.5:1 |
| `muted` | `#3e4c66` | Texto secundario, etiquetas | 7.4:1 |
| `subtle` | `#56637b` | Texto terciario, ejes, íconos | 5.2:1 |
| `accent` | `#1d4ed8` | Azul rey de marca: acciones, foco, enlaces, serie de datos. Blanco encima: 6.7:1 | 5.8:1 |
| `accent-hover` | `#1e40af` | Hover/activo del acento | 7.5:1 |
| `sky` | `#0ea5e9` | Azul cielo del logo (el "enlace"). **Solo figuras y decoración**: 2.8:1, no apto para texto | — |
| `sky-ink` | `#0369a1` | Texto o datos en tono cielo | 5.1:1 |
| `navy` | `#0b1b3f` | Fondos oscuros de marca (login, fondo oscuro del logo) | — |
| `ok` | `#137333` | Estado normal | 5.1:1 |
| `warn` | `#8a5700` | Atención / fuera de rango | 5.3:1 |
| `bad` | `#b42318` | Crítico / bloqueado | 5.6:1 |

Cada estado tiene una variante `*-soft` para fondos de chip; el texto del estado sobre su fondo suave también
supera 5:1.

**Gemelo 3D:** la carrocería es dorado champaña, así que ahí la advertencia se dibuja en **naranja `#c2560f`**
(≥ 3:1 como elemento gráfico) para no confundirse con la pintura; la leyenda del gemelo usa ese mismo naranja.

**Regla:** el estado **nunca** se comunica solo con color. Siempre va con ícono (triángulo) y/o texto
("Atención", "Fuera de rango", "Requiere atención").

## Tipografía

- **Plus Jakarta Sans** (variable), **autoalojada** con `@fontsource-variable/plus-jakarta-sans` (Vite la
  empaqueta en `/assets/`). El CSP de nginx (`default-src 'self'`) bloquea Google Fonts; `system-ui` queda de
  respaldo.
- Tamaño mínimo 12 px (`text-xs`); cuerpo 14 px (`text-sm`); `line-height` 1.5.
- Etiquetas de campo y encabezados de tabla: `Label` (12 px, `font-medium`, `muted`, sin mayúsculas forzadas).
- Títulos: `font-semibold tracking-tight`, 15 px en tarjetas (con la barrita de marca azul rey → cielo) y
  26 px `font-bold` en la página.
- Números: `.tabular` (cifras de ancho fijo) para que no "bailen" al actualizarse.

## Elevación y superficies

| Token / utilidad | Uso |
|---|---|
| `--shadow-card` | Reposo de tarjetas (`card`: `rounded-2xl`, borde `line`, fondo `surface`). |
| `--shadow-raised` | Hover de tarjetas y el gemelo 3D. |
| `--shadow-float` | Menús, avisos emergentes, diálogos. |
| `glass` | Controles sobre el lienzo 3D (blanco 78 %, desenfoque 12 px). |

Fondo de página: `canvas` con dos halos muy tenues (azul rey y cielo) arriba. Barra superior translúcida con un
filo de marca de 2 px. Las pestañas quedan fijas bajo la barra al hacer scroll.

## Componentes

| Componente | Archivo | Notas |
|---|---|---|
| Barra superior | `TopBar.tsx` | `Brand` (isotipo + nombre), píldora de conexión (`role="status"`), avatar con iniciales, "Salir". |
| Selector de unidades | `UnitSwitcher.tsx` | Filtros en `Segmented`; tarjetas con `aria-pressed`, filo de estado a la izquierda, anillo de selección que se desliza, última lectura y alertas; scroll horizontal en móvil. |
| Control segmentado | `ui/motion.tsx` → `Segmented` | Botones `aria-pressed` en `role="group"`; indicador azul con `layoutId` (único por instancia). |
| Chip de estado | `Status.tsx` | Normal / Atención (con triángulo) / Sin datos. |
| Gemelo digital | `TwinCard.tsx`, `BusTwin3D.tsx` | Vista exterior/interior, pausa del giro, etiquetas flotantes con valores, `role="img"` con descripción. |
| Indicadores | `SensorCards.tsx` | 2×2, valor grande animado (`AnimatedNumber`), **barra de rango** con la zona aceptable sombreada y marcador en el valor (decorativa: el texto da el rango), "Fuera de rango" con ícono. |
| Tarjeta de sección | `Section.tsx` | Título + conteo (`Count`) + acción. |
| Alertas | `AlertList.tsx` | Ícono de severidad con nombre accesible, hora relativa (hora exacta en `title`). |
| Tendencias | `TrendChart.tsx` | Botones `aria-pressed` + resumen textual (actual/mín/máx) como alternativa a la gráfica. |
| Bitácora | `SecurityLog.tsx` | Solo rol técnico. |
| Íconos | `icons.tsx` | SVG de línea propios, `currentColor`, decorativos por defecto (`aria-hidden`). |

## Gemelo digital 3D

Modelo procedural (sin archivos externos; el CSP solo permite recursos propios). Su forma y colores salen de
`frontend-dashboard/src/lib/flota.ts`:

**Modelo por unidad** (ficha Volvo "Autobuses integrales foráneos"):

| Modelo | Tracción | Largo | Pisos | Ejes | Puertas |
|---|---|---|---|---|---|
| Volvo 9800 | 4x2 | 13.2 m | 1 | 2 | delantera |
| Volvo 9800 | 6x2 | 14.0 m | 1 | 3 | delantera |
| Volvo 9800 DD | 6x2 | 15.0 m | 2 | 3 | delantera y central (con escalera) |

**Librea por empresa:**

| Empresa | Librea |
|---|---|
| Tec Laguna | Dorado champaña, franja negra, vidrios polarizados y escudo de los Gatos Negros (costados y trasera) |
| Omnibus | Plateado arriba, azul marino abajo, franjas diagonales azules y línea roja bajo las ventanas |
| Otras | Genérica (blanca con faldón gris) |

Todas llevan la rotulación **VOLVO** (texto, sin el emblema oficial) en frente, costados y trasera.

- **Exterior:** ventanas y pilares, puertas de doble hoja, rines, espejos, faros, calaveras, letrero de ruta y
  equipo de A/C en el techo (franja de estado). El eje delantero va detrás de la puerta, como en un foráneo.
- **Interior** (sin techo ni costado derecho): asientos (en el DD, también el piso superior y la escalera),
  puesto de conducción, cabina del sanitario con **puerta que se abre** según el sensor y **tubo de nivel**,
  ductos de A/C con difusores por estado y **luminarias cuya intensidad sigue la lectura de lux**.
- Etiquetas flotantes con el valor y el estado en texto, **solo para los sensores que tiene la unidad**; sin
  sensores del sanitario no se dibuja la cabina (ver `docs/sensores-configurables.md`).
- La cámara se reencuadra al cambiar de vista o de unidad (salto directo con *reducir movimiento*).
- **Zoom** con botones +/− y **restablecer vista** siempre disponibles. La rueda/pellizco solo hace zoom en
  **pantalla completa**, para no atrapar el scroll de la página.
- **Pantalla completa** con la API Fullscreen (Esc para salir); si el navegador no la permite, el panel se
  expande sobre la página.
- **Estudio** (`calidad="estudio"`, solo el gemelo principal; las vistas previas usan `"basica"`):
  - Luz de entorno **procedural** (`Environment` + `Lightformer` de drei: paneles de techo, laterales, contraluz
    azul cielo): reflejos reales en pintura y vidrio **sin descargar HDRI** (el CSP solo permite recursos propios;
    no usar `preset`, que baja archivos de un CDN).
  - Piso con retícula técnica (`Grid`) que se desvanece en la niebla del color del fondo (`#e9eff8`).
  - Posproceso (`@react-three/postprocessing`): Bloom leve (solo lo que brilla: LED, pulsos, faros),
    `ToneMapping` ACES (el compositor omite el del renderizador) y SMAA. `PerformanceMonitor` lo apaga si el
    equipo no sostiene los cuadros; `AdaptiveDpr` baja la resolución al interactuar. Se descartó N8AO: lavaba
    los colores y dejaba artefactos en el horizonte de la retícula.
  - Controles en vidrio esmerilado (`glass`), insignia **En vivo / Sin datos recientes / Esperando datos** y velo
    de carga mientras se compila la escena.

**Añadir un modelo o una librea:** una entrada en `MODELOS` / `LIBREAS` y su asignación en `MODELO_POR_BUS` /
`LIBREA_POR_EMPRESA`. El modelo de cada unidad debería venir del backend (`telematica.buses.modelo`); hoy
vive en el frontend (TODO en `lib/flota.ts`).

## Reglas de interacción y accesibilidad

- **Foco visible** global (`:focus-visible`, 2 px `accent`) en todo control; nunca quitarlo sin reemplazo.
- **Objetivos** ≥ 24 × 24 px (WCAG 2.2 AA); botones principales 32–40 px de alto.
- **Enlace "Saltar al contenido"** al inicio de la página.
- **Datos en vivo**: se consideran en vivo solo si la última lectura tiene < 30 s; si no, se muestra
  "Sin datos recientes · hace X" y los valores se atenúan.
- **Lectores de pantalla**: un único aviso `aria-live="polite"` con la alerta más reciente; el gemelo 3D
  (WebGL) tiene `role="img"` con una descripción textual de su estado.
- **Reducir movimiento**: se desactivan animaciones CSS y la rotación automática del 3D (reactivo a cambios
  del sistema durante la sesión).
- **Responsive**: diseñado para 375, 768, 1024 y 1440 px de ancho; las tablas hacen scroll horizontal
  dentro de su contenedor, nunca la página.

## Responsive (móvil)

El dashboard se usa en el teléfono. Se revisa a **360 px** (Android chico), **390 px** (iPhone/Pixel), **768 px**
(tableta) y escritorio. Reglas globales en `src/index.css` (sección "Móvil"):

- **Nada se sale a lo ancho.** Todo contenedor con desplazamiento (`overflow-auto`, `overflow-x-auto`) es
  `position: relative`: si no, un `.sr-only` dentro de una tabla escapa del recorte y estira la página (en
  móvil llegaba a ~820 px). Además `overflow-x: clip` en `html`/`body` como red de seguridad.
- **Área táctil ≥ 44 × 44 px** en pantallas táctiles (`pointer: coarse`) para botones, pestañas e interruptores,
  con un `::after` transparente: el tamaño visible no cambia. Los campos (`input`, `select`) crecen de verdad a
  44 px y usan **16 px** de letra (con menos, Safari en iPhone hace zoom al enfocarlos).
- **Tablas:** se pueden desplazar de lado y muestran una sombra en el borde cuando hay más contenido. La
  bitácora de alertas se muestra como **tarjetas** en móvil (`sm:hidden` / `hidden sm:block`).
- **`dvh` en lugar de `100vh`** (la barra del navegador móvil aparece y desaparece).
- **Gemelo digital en móvil:** encabezado y controles arriba del lienzo y leyenda abajo (no encima del modelo);
  la cámara se aleja según la proporción del lienzo para que quepa el autobús completo; las etiquetas 3D de
  sensores se ocultan (repiten las tarjetas de sensores de abajo). En escritorio y pantalla completa, igual
  que antes.
- **Barra superior:** en móvil el estado de conexión es solo el punto de color (el texto queda para lectores
  de pantalla y en el `title`).
- Avisos emergentes anclados con `inset-x-4` en móvil: nunca usar `100vw` en elementos `fixed`.

Al crear UI nueva: empezar por móvil (clases sin prefijo) y agregar `sm:`/`lg:` hacia arriba; tablas de más de
3 columnas dentro de `overflow-x-auto`; no esconder información esencial, solo la repetida.

## Checklist antes de entregar UI nueva

- [ ] Solo tokens del `@theme` (sin hex sueltos, salvo en Recharts/three.js, documentados).
- [ ] Texto ≥ 4.5:1; elementos gráficos de estado ≥ 3:1.
- [ ] Estado con ícono o texto, no solo color.
- [ ] Foco visible y orden de tabulación lógico.
- [ ] Objetivos ≥ 24 px; `cursor: pointer` en lo clicable.
- [ ] Estados vacío, cargando y sin datos recientes.
- [ ] Probado con *reducir movimiento* y a 375 px de ancho.
