# Design system — Dashboard de telemática

Fuente de verdad visual del `frontend-dashboard`. Los tokens viven en
[`frontend-dashboard/src/index.css`](../frontend-dashboard/src/index.css) (`@theme` de Tailwind v4);
este documento explica **por qué** son así.

## Dirección

| | |
|---|---|
| **Estilo** | Minimalism & Swiss: limpio, funcional, alto contraste, sin decoración; tarjetas redondeadas (`rounded-xl`). |
| **Modo** | Claro. |
| **Identidad** | Propia: isotipo de autobús sobre acento petróleo + "Telemática de carrocería". Sin logotipos, nombres ni layouts de productos de terceros. El escudo de los Gatos Negros aparece **solo en el autobús 3D**. |
| **Layout** | Selector de unidades en tarjetas → gemelo 3D como protagonista + indicadores → alertas y tendencias → ciberseguridad. |
| **Densidad** | Media: tarjetas con `p-4`/`p-5`, separación `gap-6`. |
| **Movimiento** | Mínimo: transiciones de 200 ms en hover; giro lento del 3D con botón de pausa; transición de cámara entre vistas. Todo se desactiva con *reducir movimiento*. |

## Color

Todo color de texto cumple **WCAG AA (≥ 4.5:1)** sobre los tres fondos; la tabla muestra el peor caso (`chrome`).

| Token | Hex | Uso | Contraste mín. |
|---|---|---|---|
| `canvas` | `#f4f5f7` | Fondo de página | — |
| `surface` | `#ffffff` | Tarjetas, barra superior | — |
| `chrome` | `#e9eaec` | Fondos de controles | — |
| `line` | `#e3e6ea` | Bordes y divisores (decorativo) | — |
| `ink` | `#1b1d21` | Texto principal | 14.0:1 |
| `muted` | `#4b5361` | Texto secundario, etiquetas | 6.4:1 |
| `subtle` | `#5f6774` | Texto terciario, ejes, íconos | 4.7:1 |
| `accent` | `#0b6b7d` | Único acento (petróleo, tono 189°, distinto del verde de estado): acciones, foco, serie de datos | 5.1:1 |
| `ok` | `#1a6b40` | Estado normal | 5.4:1 |
| `warn` | `#8a5700` | Atención / fuera de rango | 5.1:1 |
| `bad` | `#b42318` | Crítico / bloqueado | 5.5:1 |

Cada estado tiene una variante `*-soft` para fondos de chip; el texto del estado sobre su fondo suave también
supera 5:1.

**Gemelo 3D:** la carrocería es dorado champaña, así que ahí la advertencia se dibuja en **naranja `#c2560f`**
(≥ 3:1 como elemento gráfico) para no confundirse con la pintura; la leyenda del gemelo usa ese mismo naranja.

**Regla:** el estado **nunca** se comunica solo con color. Siempre va con ícono (triángulo) y/o texto
("Atención", "Fuera de rango", "Requiere atención").

## Tipografía

- Fuente del sistema (`system-ui`). El CSP de nginx (`default-src 'self'`) bloquea fuentes externas; si se
  quiere una fuente propia (p. ej. Plus Jakarta Sans, sugerida por el análisis), hay que **autoalojarla**
  (paquete `@fontsource`) en lugar de usar Google Fonts.
- Tamaño mínimo 12 px (`text-xs`); cuerpo 14 px (`text-sm`); `line-height` 1.5.
- Etiquetas de campo y encabezados de tabla: `Label` (12 px, `font-medium`, `muted`, sin mayúsculas forzadas).
- Títulos: `font-semibold`, 15 px en tarjetas y 24 px en la página.
- Números: `.tabular` (cifras de ancho fijo) para que no "bailen" al actualizarse.

## Componentes

| Componente | Archivo | Notas |
|---|---|---|
| Barra superior | `TopBar.tsx` | `Brand` (isotipo + nombre), píldora de conexión (`role="status"`), avatar con iniciales, "Salir". |
| Selector de unidades | `UnitSwitcher.tsx` | Tarjetas con `aria-pressed`, estado, última lectura y alertas; scroll horizontal en móvil. |
| Chip de estado | `Status.tsx` | Normal / Atención (con triángulo) / Sin datos. |
| Gemelo digital | `TwinCard.tsx`, `BusTwin3D.tsx` | Vista exterior/interior, pausa del giro, etiquetas flotantes con valores, `role="img"` con descripción. |
| Indicadores | `SensorCards.tsx` | 2×2, valor grande, rango de referencia, barra de nivel, "Fuera de rango" con ícono. |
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

## Checklist antes de entregar UI nueva

- [ ] Solo tokens del `@theme` (sin hex sueltos, salvo en Recharts/three.js, documentados).
- [ ] Texto ≥ 4.5:1; elementos gráficos de estado ≥ 3:1.
- [ ] Estado con ícono o texto, no solo color.
- [ ] Foco visible y orden de tabulación lógico.
- [ ] Objetivos ≥ 24 px; `cursor: pointer` en lo clicable.
- [ ] Estados vacío, cargando y sin datos recientes.
- [ ] Probado con *reducir movimiento* y a 375 px de ancho.
