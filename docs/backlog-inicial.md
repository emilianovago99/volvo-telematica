# Backlog inicial sugerido (crear como issues en GitHub)

Milestones sugeridos: **M1 Extremo a extremo** → **M2 Dashboard** → **M3 Endurecimiento y evidencias** → **M4 Entrega**.

### Edge (`edge-device`)
- [ ] M1 · Leer los 4 sensores desde el MCU STM32 (`McuBridgeSensors`)
- [ ] M1 · Sincronización horaria (NTP) y verificación de hora al arranque
- [ ] M3 · Buffer local store-and-forward
- [ ] M3 · Instalación con systemd + usuario `volvo-edge` + permisos de `/etc/volvo-edge`

### Backend (`backend-api`)
- [ ] M1 · `repository.py`: inserts de telemetría, alertas y eventos de seguridad
- [ ] M1 · Conectar `Database` en `lifespan` y sembrar `ReplayGuard` desde la BD
- [ ] M2 · Reglas de alertas (`alerts/rules.py`), incluyendo puerta del WC abierta > N s
- [ ] M2 · Endpoints REST de tendencias, alertas y bitácora
- [ ] M3 · Autenticación de operadores (sesión/JWT) para `/api` y `/ws/live`

### Frontend (`frontend-dashboard`)
- [ ] M2 · Gemelo digital 3D con zonas coloreadas por estado
- [ ] M2 · Gráficas de tendencias (Recharts)
- [ ] M2 · Panel de alertas y bitácora de ciberseguridad
- [ ] M3 · Generar y versionar `package-lock.json`

### Infra / Seguridad
- [ ] M1 · Despliegue en Rocky Linux: firewalld, LUKS, `make secrets && sudo make perms && make up`
- [ ] M3 · CRL en Mosquitto y procedimiento de revocación de un bus
- [ ] M3 · Ejecutar el plan de validación y guardar evidencias

### Documentación
- [ ] M4 · Exportar diagramas, modelo de amenazas, controles, limitaciones y resultados de validación
