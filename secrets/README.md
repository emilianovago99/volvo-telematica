# secrets/ (no versionado)

Este directorio se genera con `make secrets` y **nunca** se sube a Git (ver `.gitignore`).
Cada servicio tiene su propio subdirectorio porque la etiqueta SELinux `:Z` es **privada**:
si dos contenedores montaran el mismo archivo con `:Z`, el segundo le quitaría el acceso al primero.

```
secrets/
├── pki/                  # CA de desarrollo (ca.key NUNCA sale de aquí)
├── mqtt-broker/          # ca.crt, server.crt, server.key            -> uid 1883
├── database/             # postgres_password, *_password de roles   -> uid 70
├── backend-api/          # ca.crt, client.crt/key, db_*_password,
│                         # device_keys.json (claves HMAC por bus)   -> uid 10001
├── frontend-dashboard/   # server.crt, server.key (HTTPS)            -> uid 101
└── devices/<BUS_ID>/     # ca.crt, client.crt/key, hmac.key -> se copian al Arduino UNO Q
```

Después de generar, ejecuta `sudo make perms` para asignar el dueño correcto a cada subdirectorio.
