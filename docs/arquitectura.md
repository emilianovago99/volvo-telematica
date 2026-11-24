# Arquitectura

> Actualización de la demo de acceso: Keycloak local se conecta a nginx y al backend en `red_api_interna`.
> El backend valida OIDC, asigna un rol por grupo y filtra `/ws/live` por unidades autorizadas. Es una configuración de
> demostración, sin MFA ni federación empresarial; no apta para producción.

## Diagrama general

```mermaid
flowchart LR
  subgraph BUS["Autobús (carrocería)"]
    direction TB
    S1["DS18B20<br/>A/C"] --- MCU
    S2["Ultrasónico<br/>nivel WC"] --- MCU
    S3["Reed switch<br/>puerta WC"] --- MCU
    S4["BH1750<br/>iluminación"] --- MCU
    MCU["Arduino UNO Q · MCU STM32"] -->|puente interno| MPU["Arduino UNO Q · Debian<br/>volvo_edge (firma HMAC)"]
    CAN[("Bus CAN del vehículo")]
    MPU -. "SIN conexión (air gap)" .- CAN
  end

  MPU == "MQTTS 8883<br/>mTLS + HMAC-SHA256" ==> BRK

  subgraph HOST["Servidor Rocky Linux · SELinux enforcing · Docker Compose"]
    subgraph DMZ["red_dmz_publica"]
      BRK["mqtt-broker<br/>Mosquitto 2.0"]
      WEB["frontend-dashboard<br/>nginx + React SPA"]
    end
    API["backend-api<br/>FastAPI · aiomqtt · asyncpg"]
    ID["Keycloak<br/>identidad de demo"]
    DB[("database<br/>PostgreSQL 16")]
    BRK -- "red_mqtt_interna<br/>(internal)" --> API
    WEB -- "red_api_interna<br/>(internal) /api /ws" --> API
    WEB -- "red_api_interna<br/>/identity" --> ID
    API -- "OIDC: token y claves" --> ID
    API -- "red_db_privada<br/>(internal)" --> DB
  end

  OP["Operador<br/>navegador"] == "HTTPS 443" ==> WEB
```

## Servicios y redes

| Servicio | Imagen | UID | Puerto host | Redes |
|---|---|---|---|---|
| `mqtt-broker` | eclipse-mosquitto:2.0 | 1883 | **8883** | dmz_publica, mqtt_interna |
| `database` | postgres:16-alpine | 70 | — | db_privada |
| `backend-api` | python:3.12-slim (propia) | 10001 | — | mqtt_interna, api_interna, db_privada |
| `frontend-dashboard` | nginx-unprivileged:1.27 (propia) | 101 | **443** → 8443 | dmz_publica, api_interna |
| `keycloak` | Keycloak 26 (modo desarrollo) | 1000 | — | api_interna |

| Red | `internal` | Miembros | Propósito |
|---|---|---|---|
| `red_dmz_publica` | no | broker, frontend | Única red con publicación de puertos/egreso |
| `red_mqtt_interna` | sí | broker, backend | Suscripción del backend (mTLS) |
| `red_api_interna` | sí | frontend, backend, keycloak | Reverse proxy `/api/`, `/ws/` y `/identity/` |
| `red_db_privada` | sí | backend, database | SQL con roles de menor privilegio |

El **backend no tiene salida a internet** (solo redes `internal`) y la **BD solo es alcanzable por el backend**.

## Flujo de un mensaje

```mermaid
sequenceDiagram
  participant D as UNO Q (bus)
  participant B as mqtt-broker
  participant A as backend-api
  participant P as PostgreSQL
  participant W as Navegador
  D->>B: CONNECT TLS (cert CN = bus_id)
  B-->>D: CONNACK (ACL: solo volvo/buses/{CN}/telemetry)
  D->>B: PUBLISH {payload firmado HMAC}
  B->>A: entrega (QoS 1)
  A->>A: esquema → tópico=bus_id → firma → ventana 30 s → seq/nonce
  alt válido
    A->>P: INSERT telemetria (telemetry_writer)
    A->>W: WS {type: telemetry} / {type: alert}
  else rechazado
    A->>P: INSERT eventos_seguridad
    A->>W: WS {type: security_event}
  end
```

## Decisiones clave

1. **Identidad del dispositivo = CN del certificado** (`use_identity_as_username`). El ACL usa `%u`, por lo que un
   bus comprometido no puede publicar como otro. La firma HMAC agrega integridad extremo a extremo
   (dispositivo → backend), independiente del broker.
2. **Secretos como archivos por servicio**, no variables de entorno ni `docker secrets` compartidos: con SELinux
   `:Z` (etiqueta privada MCS) un archivo solo puede ser leído por un contenedor.
3. **Contenedores sin root, `cap_drop: ALL`, `read_only`, `no-new-privileges`**, límites de CPU/memoria.
4. **Dos pools de BD** en el backend (writer/reader) para que una inyección en una ruta de lectura no pueda escribir.
