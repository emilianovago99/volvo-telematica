# Vida útil de sensores (vista Posventa)

Cuánto se ha gastado cada sensor y cuándo conviene cambiarlo, según la vida nominal de su hoja técnica.

| Sensor | Modelo | Se mide en | 100 % |
|---|---|---|---|
| Temperatura del A/C (`ac_temp_c`) | DS18B20 | horas de operación | 25 000 h |
| Nivel del sanitario (`wc_nivel_pct`) | HC-SR04 | lecturas | 1 000 000 |
| Puerta del sanitario (`wc_puerta_abierta`) | HW-201 | ciclos de apertura | 300 000 |

**Semáforo:** 0–79 % verde (normal) · 80–89 % ámbar (programar revisión o cambio en el próximo servicio) ·
90 %+ rojo (cambio prioritario).

## Cómo se calcula

- **Uso** = uso que el sensor traía al registrarse (`uso_inicial`) + lo medido desde su instalación:
  - horas: minutos con lectura del sensor ÷ 60;
  - lecturas: mensajes que traen el sensor;
  - ciclos: cambios de cerrada → abierta.
- **Ritmo** = uso por día de la unidad en los últimos 7 días con datos (mínimo 1 h de datos).
- **Días restantes** = (vida nominal − uso) ÷ ritmo, y de ahí la fecha estimada.

Limitación: se mide con los mensajes que llegan cada 5 s. Una apertura de puerta de menos de 5 s o las
mediciones extra que haga el STM32 entre mensajes no se cuentan. Para precisión total, el dispositivo debería
mandar sus propios contadores acumulados.

## Avisos

Cada 5 min el backend revisa todos los componentes. Al cruzar el 80 % emite una alerta `advertencia` y al
cruzar el 90 % una `critica` (una sola vez por sensor instalado). Van a la bitácora, al tiempo real y a las
notificaciones del responsable de la empresa (Posventa).

## Cambio de sensor

En el panel, "Registrar cambio" (técnico o responsable) retira el sensor activo y da de alta uno nuevo con uso 0.
Queda el historial en `telematica.componentes` y en la auditoría.

## Archivos

- `database/init/09_vida_util.sql` (tabla) y `database/migrations/004_vida_util_demo.sql` (flota demo).
- `backend-api/app/vida_util.py` (cálculo y avisos), `GET /api/vida-util`, `POST /api/vida-util/{bus}/{sensor}/reemplazo`.
- Paneles "Vida útil de sensores" (flota) y "Vida útil" (unidad): `frontend-dashboard/src/components/dashboard/VidaUtil.tsx`.

Las empresas que ya tienen permisos de vista guardados no ven los paneles nuevos hasta que el técnico los
otorgue en **Permisos**. Las empresas sin permisos guardados los ven por defecto.
