# Modelo básico de amenazas (STRIDE)

## Activos

| Activo | Por qué importa |
|---|---|
| Integridad de la telemetría | Decisiones de mantenimiento y alertas se basan en ella |
| Sistemas del vehículo (CAN) | Seguridad física de pasajeros: **no debe existir ninguna ruta** hacia ellos |
| Claves HMAC y certificados de dispositivos | Permiten suplantar un autobús |
| Bitácora de seguridad | Evidencia forense |
| Disponibilidad del dashboard | Monitoreo operativo |

## Fronteras de confianza

1. Sensor ↔ UNO Q (físico, dentro del bus)
2. UNO Q ↔ Internet ↔ broker (red celular/pública) — **frontera principal**
3. Navegador ↔ nginx (internet)
4. Entre contenedores (redes segmentadas)

## Actores

- **A1** Atacante remoto en internet (escaneo, fuerza bruta, DoS).
- **A2** Atacante en la ruta de red (MITM en red celular/Wi-Fi del patio).
- **A3** Atacante con acceso físico a un autobús (extrae el UNO Q o sus credenciales).
- **A4** Usuario del dashboard malicioso o cuenta comprometida.

## Amenazas y mitigaciones

| ID | STRIDE | Amenaza | Mitigación | Estado |
|---|---|---|---|---|
| T1 | S | Dispositivo falso publica telemetría | mTLS obligatorio + `allow_anonymous false` + firma HMAC por bus | Esqueleto ✅ |
| T2 | S | Bus A publica como bus B | ACL `%u` = CN; backend compara tópico vs `bus_id`; clave HMAC distinta por bus | Esqueleto ✅ |
| T3 | T | Modificación del payload en tránsito | TLS 1.2+ y HMAC-SHA256 extremo a extremo | Esqueleto ✅ |
| T4 | T/R | Replay de mensajes capturados | Ventana ±30 s, `seq` estrictamente creciente, caché de nonces, `UNIQUE(bus_id, seq)` | Esqueleto ✅ (siembra desde BD pendiente) |
| T5 | R | Atacante borra rastro de su ataque | Bitácora append-only: el writer solo tiene `INSERT` | Esqueleto ✅ |
| T6 | I | Escucha de la telemetría | TLS en MQTT y HTTPS; sin puertos en claro | Esqueleto ✅ |
| T7 | I | Fuga de secretos desde el repositorio | `.gitignore`, gitleaks en CI, secretos en archivos fuera del repo | ✅ |
| T8 | I | Exposición de datos personales | Minimización: esquema estricto sin GPS/IDs de personas | ✅ |
| T9 | D | Inundación MQTT/HTTP | `max_packet_size`, límites de inflight/cola, `limit_req`/`limit_conn` en nginx, límites de recursos | Parcial |
| T10 | E | Compromiso del backend escala al host | Sin root, `cap_drop: ALL`, `read_only`, `no-new-privileges`, SELinux MCS | ✅ |
| T11 | E | Compromiso del backend alcanza la BD con privilegios amplios | Roles `telemetry_writer`/`dashboard_reader`; superusuario no usado por la app | ✅ |
| T12 | E | Movimiento lateral entre contenedores | 4 redes; 3 `internal` punto a punto | ✅ |
| T13 | E/T | Pivote hacia el bus CAN del vehículo | **No existe conexión física** al CAN/OBD; sensores propios | ✅ por diseño |
| T14 | S | Robo físico del UNO Q (A3) | Credenciales únicas por bus → revocación individual (CRL) y rotación de clave HMAC | Pendiente (CRL) |
| T15 | S | Acceso no autorizado al dashboard (A4) | OIDC de demostración + roles y asignaciones por unidad en API/WebSocket | **Solo demo; producción pendiente** |
| T16 | T | Actualización maliciosa del firmware/software edge | Paquetes firmados y verificados antes de instalar | **Pendiente** |
