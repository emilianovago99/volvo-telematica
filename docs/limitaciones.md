# Limitaciones conocidas (prototipo de hackatón)

1. **Cifrado en reposo en la BD**: PostgreSQL no ofrece TDE. Se asume el volumen Docker sobre un disco cifrado con
   LUKS en el host Rocky Linux. No se cifran columnas a nivel de aplicación.
2. **PKI de desarrollo**: CA generada localmente, clave sin HSM, sin CRL/OCSP activos. Producción: CA offline,
   revocación (`crlfile` en Mosquitto) y rotación automatizada.
3. **Tráfico interno sin TLS**: nginx → backend (HTTP) y backend → PostgreSQL viajan en claro **dentro** de redes
   Docker `internal`. Aceptable para el prototipo; en producción, TLS/mTLS también en estos saltos.
4. **Broker y frontend comparten `red_dmz_publica`** (restricción de 4 redes). Mitigado porque el frontend no posee
   credenciales MQTT y el broker exige mTLS. Separable en 2 redes DMZ si se admite una 5ª red.
5. **Identidad solo de demostración**: Keycloak opera en modo desarrollo, con cuentas de prueba y contraseña
   compartida generada localmente, sin MFA ni federación real. Las sesiones y asignaciones viven en memoria y
   archivo local, respectivamente; la baja en Keycloak no revoca sesiones existentes inmediatamente.
   No usar en producción ni exponer el dashboard fuera de localhost.
6. **Estado anti-replay en memoria**: tras reinicio del backend se siembra el último `seq` por unidad desde la BD (los nonces no: la ventana de 30 s y `UNIQUE(bus_id, seq)` cubren ese hueco). Escalar a
6. **Estado anti-replay en memoria**: tras reinicio del backend debe sembrarse desde la BD (pendiente). Escalar a
   varias réplicas requiere estado compartido (p.ej. Redis o la propia BD).
7. **Dependencia del reloj del dispositivo**: sin NTP/GNSS la ventana de 30 s rechaza mensajes legítimos.
8. **Sin store-and-forward** en el edge: sin cobertura se pierden lecturas.
9. **Actualización OTA firmada** del edge no implementada.
10. **Docker rootless/Podman**: los UID de `apply-secret-perms.sh` asumen Docker con daemon root.
11. Docker publica puertos insertando reglas propias de nftables/iptables: revisar `firewalld` y la zona `docker`
    en Rocky Linux para que solo 443/8883 sean alcanzables.
12. Los eventos de ciberseguridad no se envían al dashboard: pueden contener identificadores y datos no confiables.
    Se requiere un modelo específico de autorización y sanitización antes de habilitarlos para usuarios.
