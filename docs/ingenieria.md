# Vista Ingeniería (técnico)

Panel "Ingeniería: fallas y uso" del resumen de flota, solo para el rol técnico (no se puede otorgar a
responsables ni choferes). Responde qué falló, cómo falló, cada cuánto y por qué, y cuánto se usó cada
componente. Se calcula al vuelo sobre la telemetría guardada de las últimas 24 h o 7 días
(`GET /api/ingenieria?horas=24|168`, `backend-api/app/ingenieria.py`).

## Uso

| Dato | Cómo se obtiene |
|---|---|
| Aperturas de la puerta del WC | Cambios cerrada → abierta del HW-201 |
| Agua consumida (L) | Suma de lo que baja el nivel del HC-SR04 (agua limpia), escalada al tanque |
| Recargas | Subidas de 10 puntos o más entre dos lecturas |
| km y horas de motor | Diferencia del odómetro y de las horas del FMS Gateway en el periodo |

**Escala del tanque.** El sensor mide % del recipiente, así que el consumo se convierte a litros con la
capacidad configurada: `APP_TANQUE_AGUA_L` (200 L por defecto). En la demo, bajar 10 % del recipiente pequeño
se muestra como 20 L del tanque del autobús. Se ignoran bajadas menores a 0.3 % (ruido), las lecturas falsas y
las lecturas con la unidad en movimiento (el agua se mueve).

## Fallas de sensor

| Cómo | Detección | Causa probable |
|---|---|---|
| Dejó de reportar | El sensor falta en mensajes que sí llegaron | Solo ese sensor: el sensor o su cable. Varios a la vez: alimentación o el STM32 |
| Unidad sin datos | Más de 30 s sin mensajes | Alimentación o conectividad del Arduino |
| Lectura de reinicio (85 °C) | DS18B20 en exactamente 85.0 °C | Alimentación inestable o cable largo sin resistencia |
| Valor congelado | DS18B20 con el mismo valor 30 min o más | El sensor no responde y se repite el último valor |
| Salto imposible | 8 °C o más entre dos lecturas (ida y vuelta = una falla) | Conexión floja o ruido eléctrico |
| Lectura falsa aislada | HC-SR04 se aleja 15 puntos o más de sus vecinas, con la unidad detenida | Eco falso: salpicadura, espuma o condensación |
| Sin cambios por horas | HW-201 sin cambiar 6 h o más | Sensor obstruido, desalineado o sin alimentación |

Con el FMS se agrega una correlación: si una falla ocurre en movimiento claramente más de lo que la unidad pasa
en movimiento, la causa suma "posible vibración".

"Cada cuánto" = horas del periodo ÷ número de veces. También se muestran las veces que el A/C se salió de
rango (falla de función, a partir de las alertas).

## Demo

El simulador del Arduino (`EDGE_SIM_FALLAS`, activado por defecto) genera uso realista (unos 60 usos del
baño al día, consumo de agua y recarga del tanque) y fallas típicas de estos sensores, para que el panel
tenga datos reales que analizar.
