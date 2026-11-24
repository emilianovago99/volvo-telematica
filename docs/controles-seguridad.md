# Controles implementados — trazabilidad con los requisitos de Volvo

| Requisito Volvo | Control | Dónde | Estado |
|---|---|---|---|
| Autenticación de dispositivos | mTLS (cert por bus, CN = bus_id) + `allow_anonymous false` + HMAC por bus | `mqtt-broker/config/mosquitto.conf`, `scripts/gen-dev-pki.sh`, `backend-api/app/security/` | ✅ |
| Cifrado en tránsito | MQTTS 8883 (TLS ≥1.2), HTTPS 443 (TLS 1.2/1.3, HSTS); sin listeners en claro | `mosquitto.conf`, `frontend-dashboard/nginx/default.conf` | ✅ |
| Cifrado en reposo | Volumen de PostgreSQL sobre LUKS en el host; credenciales en el edge con permisos 0440 | Ver `limitaciones.md` | ⚠️ Operativo |
| Gestión segura de credenciales | Secretos en archivos por servicio (nunca env vars ni Git), generación automatizada, permisos 0400 por UID, gitleaks en CI | `scripts/`, `secrets/README.md`, `.github/workflows/ci.yml` | ✅ |
| Control de acceso (menor privilegio) | ACL MQTT por bus; roles BD writer/reader; contenedores sin root y sin capabilities; systemd endurecido en edge | `acl`, `02_roles.sql`, `docker-compose.yml`, `edge-device/systemd/` | ✅ |
| Registro de eventos de seguridad | Log JSON estructurado + tabla append-only `eventos_seguridad` + panel en dashboard; logs de conexión del broker | `app/security/audit.py`, `app/mqtt/consumer.py`, `01_schema.sql` | ✅ persistido; visible solo para técnicos (`/api/security-events`) |
| Permisos de vista por rol y empresa | Técnico otorga a responsable/chofer; responsable a chofer de su empresa; validado en backend; histórico bloqueado sin permiso; cambios de permisos y de empresas en tablas de historial append-only; PATCH/PUT con verificación de `Origin` | `app/security/permisos.py`, `app/api/routes.py`, `04_configuracion_dashboard.sql` | ✅ |
| Actualización segura | Dependabot, imágenes con versión fija, CI; actualización firmada del edge | `.github/dependabot.yml` | ⚠️ Parcial |
| Minimización de datos | Esquema estricto `extra=forbid`; solo 4 variables de carrocería; no se reenvía firma/nonce al navegador | `shared/contracts/`, `app/contracts.py` | ✅ |
| Segmentación respecto al vehículo | Sin conexión al CAN/OBD; alimentación y sensores independientes; flujo unidireccional bus → nube (el dispositivo no se suscribe a nada) | `edge-device/README.md`, ACL | ✅ |
| Anti-replay | Ventana ±30 s, `seq` monótono, nonces, `UNIQUE(bus_id, seq)` | `app/security/replay.py`, `01_schema.sql` | ✅ (tests) |
| Acceso al dashboard | OIDC con Keycloak local, sesión y filtro por unidad; cuentas de prueba | `identity/`, `app/security/auth.py`, `app/ws/manager.py` | ⚠️ Solo demo; sin MFA ni federación |
| Endurecimiento del host | SELinux enforcing con `:Z`, solo 2 puertos publicados | `docker-compose.yml` | ✅ |
