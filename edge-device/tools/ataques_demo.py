"""Ataques de ejemplo contra el broker para demostrar los controles de ciberseguridad.

SOLO para la demo local. Usa las credenciales de un dispositivo de desarrollo y envía mensajes que el
backend DEBE rechazar; cada rechazo aparece en el dashboard (técnico → Empresas → Ciberseguridad).
Ningún mensaje de este script se acepta, así que no altera la secuencia del simulador.

Uso (desde edge-device/, con el venv activado y el simulador corriendo):

    EDGE_CRED_DIR=../secrets/devices/VOLVO-9800-01 EDGE_STATE_DIR=./state \\
    EDGE_BROKER_HOST=localhost python tools/ataques_demo.py            # todos
    ... python tools/ataques_demo.py --solo firma_invalida replay_seq    # algunos
    ... python tools/ataques_demo.py --rafaga 30                         # 30 firmas falsas (prueba de scroll)
    ... python tools/ataques_demo.py --lista
"""

import argparse
import asyncio
import json
import os
import secrets
import ssl
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import aiomqtt

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from volvo_edge.signing import compute_signature  # noqa: E402

BUS_ID = os.environ.get("EDGE_BUS_ID", "VOLVO-9800-01")
OTRO_BUS = "VOLVO-9800-02"
HOST = os.environ.get("EDGE_BROKER_HOST", "localhost")
PORT = int(os.environ.get("EDGE_BROKER_PORT", "8883"))
CRED = Path(os.environ.get("EDGE_CRED_DIR", "../secrets/devices/VOLVO-9800-01"))
STATE = Path(os.environ.get("EDGE_STATE_DIR", "./state"))
TOPIC = f"volvo/buses/{BUS_ID}/telemetry"


def ts(delta: timedelta = timedelta()) -> str:
    return (datetime.now(UTC) + delta).strftime("%Y-%m-%dT%H:%M:%SZ")


def mensaje(seq: int, *, bus_id: str = BUS_ID, timestamp: str | None = None, sensores=None,
            extra: dict | None = None, key: bytes | None = None) -> dict:
    msg = {
        "bus_id": bus_id, "seq": seq, "timestamp": timestamp or ts(), "nonce": secrets.token_hex(16),
        "sensores": sensores or {"ac_temp_c": 21.5}, **(extra or {}),
    }
    msg["signature"] = compute_signature(msg, key) if key else "0" * 64
    return msg


@dataclass(frozen=True)
class Ataque:
    codigo: str          # código esperado en la bitácora
    descripcion: str
    topico: str
    payload: Callable[[bytes, int], bytes]


def _j(msg: dict) -> bytes:
    return json.dumps(msg, separators=(",", ":")).encode()


ATAQUES: dict[str, Ataque] = {
    "firma_invalida": Ataque(
        "firma_invalida", "Mensaje alterado: firma HMAC falsa (alguien sin la clave del bus)", TOPIC,
        lambda key, seq: _j(mensaje(seq + 1000)),
    ),
    "replay_seq": Ataque(
        "replay_seq", "Replay: mensaje bien firmado con una secuencia ya usada (seq=1)", TOPIC,
        lambda key, seq: _j(mensaje(1, key=key)),
    ),
    "fuera_de_ventana": Ataque(
        "fuera_de_ventana", "Mensaje capturado y reenviado 10 min después (firma válida, hora vieja)", TOPIC,
        lambda key, seq: _j(mensaje(seq + 1000, timestamp=ts(-timedelta(minutes=10)), key=key)),
    ),
    "esquema_invalido": Ataque(
        "esquema_invalido", "Valor imposible: A/C a 500 °C (fuera del rango del contrato)", TOPIC,
        lambda key, seq: _j(mensaje(seq + 1000, sensores={"ac_temp_c": 500}, key=key)),
    ),
    "inyeccion_campo": Ataque(
        "esquema_invalido", "Inyección: campo extra 'comando' que intenta dar una orden al autobús", TOPIC,
        lambda key, seq: _j(mensaje(seq + 1000, extra={"comando": "abrir_puertas"}, key=key)),
    ),
    "payload_malformado": Ataque(
        "payload_malformado", "Basura en lugar de JSON", TOPIC,
        lambda key, seq: b"\x00\xffDROP TABLE telemetria;--",
    ),
    "topico_no_coincide": Ataque(
        "topico_no_coincide", f"Suplantación: el bus {BUS_ID} manda datos diciendo ser {OTRO_BUS}", TOPIC,
        lambda key, seq: _j(mensaje(seq + 1000, bus_id=OTRO_BUS, key=key)),
    ),
    "acl_otro_bus": Ataque(
        "(broker)", f"Publicar en el tópico de {OTRO_BUS}: el broker lo descarta (ACL)",
        f"volvo/buses/{OTRO_BUS}/telemetry",
        lambda key, seq: _j(mensaje(seq + 1000, bus_id=OTRO_BUS, key=key)),
    ),
}


def tls(con_certificado: bool = True) -> ssl.SSLContext:
    ctx = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=str(CRED / "ca.crt"))
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    if con_certificado:
        ctx.load_cert_chain(str(CRED / "client.crt"), str(CRED / "client.key"))
    return ctx


def seq_actual() -> int:
    f = STATE / "seq"
    return int(f.read_text()) if f.exists() else 0


async def sin_certificado() -> None:
    print("• sin_certificado — Conexión sin certificado de cliente (mTLS)")
    try:
        async with aiomqtt.Client(HOST, PORT, identifier="intruso", tls_context=tls(False), timeout=5):
            print("  ✗ El broker ACEPTÓ la conexión: revisa require_certificate en mosquitto.conf")
    except (aiomqtt.MqttError, OSError) as exc:
        print(f"  ✓ Rechazada en el handshake TLS ({type(exc).__name__}); no llega al backend")


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--solo", nargs="+", choices=[*ATAQUES, "sin_certificado"], help="ataques a enviar")
    ap.add_argument("--rafaga", type=int, metavar="N", help="envía N firmas falsas seguidas")
    ap.add_argument("--lista", action="store_true", help="muestra los ataques y sale")
    args = ap.parse_args()

    if args.lista:
        for nombre, a in ATAQUES.items():
            print(f"{nombre:20} → {a.codigo:20} {a.descripcion}")
        print(f"{'sin_certificado':20} → {'(TLS)':20} Conexión sin certificado de cliente")
        return

    key = bytes.fromhex((CRED / "hmac.key").read_text().strip())
    seq = seq_actual()
    elegidos = args.solo or [*ATAQUES, "sin_certificado"]
    if args.rafaga:
        elegidos = ["firma_invalida"] * args.rafaga
    if "replay_seq" in elegidos and seq < 2:
        print("! replay_seq omitido: arranca primero el simulador para que exista una secuencia previa")
        elegidos = [e for e in elegidos if e != "replay_seq"]

    async with aiomqtt.Client(HOST, PORT, identifier=f"{BUS_ID}-ataques", tls_context=tls()) as c:
        for nombre in elegidos:
            if nombre == "sin_certificado":
                continue
            a = ATAQUES[nombre]
            if not args.rafaga:
                print(f"• {nombre} — {a.descripcion}\n  → esperado: {a.codigo}")
            await c.publish(a.topico, a.payload(key, seq), qos=1)
            await asyncio.sleep(0.2)
    if "sin_certificado" in elegidos:
        await sin_certificado()
    if args.rafaga:
        print(f"• {args.rafaga} firmas falsas enviadas")
    print("\nRevisa el dashboard (técnico → Empresas → Ciberseguridad)")
    print("o: docker compose logs backend-api | grep security_event")


if __name__ == "__main__":
    asyncio.run(main())
