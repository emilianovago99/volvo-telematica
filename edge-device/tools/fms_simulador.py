"""Simula el FMS Gateway de un Volvo 9800 para la demo: manda por CAN las tramas J1939 de un recorrido urbano.

Lo corre la laptop que "hace de autobús"; la UNO Q escucha con EDGE_FMS=can0. Sin hardware se puede usar una
interfaz virtual de Linux (vcan) en la misma máquina, o solo imprimir las tramas:

    python tools/fms_simulador.py --imprimir                  # sin CAN: muestra las tramas y su valor
    python tools/fms_simulador.py --canal vcan0               # interfaz virtual (ver docs/conexion-can.md)
    python tools/fms_simulador.py --canal can0                # adaptador USB-CAN real hacia la UNO Q

Ritmos como en un FMS real: velocidad, régimen y puertas cada 100 ms; odómetro, horas y temperatura cada 1 s.
Requiere python-can solo si se usa --canal. Esta herramienta no forma parte del paquete que va en el autobús.
"""

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from volvo_edge import fms  # noqa: E402

RAPIDO_S = 0.1
LENTOS = {fms.PGN_VDHR, fms.PGN_HOURS, fms.PGN_AMB}


def linea(can_id: int, data: bytes) -> str:
    valores = fms.decodificar(can_id, data).items()
    campos = ", ".join(f"{k}={v:.2f}" if isinstance(v, float) else f"{k}={v}" for k, v in valores)
    return f"{can_id:08X}  [8]  {data.hex(' ').upper()}   {campos}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    destino = ap.add_mutually_exclusive_group(required=True)
    destino.add_argument("--canal", help="interfaz SocketCAN de salida (vcan0, can0…)")
    destino.add_argument("--imprimir", action="store_true", help="sin CAN: imprimir las tramas cada segundo")
    ap.add_argument("--duracion", type=float, default=0, help="segundos a simular (0 = sin fin)")
    args = ap.parse_args()

    sim = fms.FmsSimulado()
    bus = None
    if args.canal:
        import can

        bus = can.Bus(channel=args.canal, interface="socketcan")
        print(f"Mandando tramas FMS por {args.canal} (Ctrl+C para terminar)")

    inicio = time.monotonic()
    tick = 0
    try:
        while not args.duracion or time.monotonic() - inicio < args.duracion:
            t = time.monotonic() - inicio
            segundo_completo = tick % round(1 / RAPIDO_S) == 0
            for can_id, data in sim.tramas(t):
                if fms.pgn_de(can_id) in LENTOS and not segundo_completo:
                    continue
                if bus is not None:
                    bus.send(can.Message(arbitration_id=can_id, data=data, is_extended_id=True))
                elif segundo_completo:
                    print(linea(can_id, data))
            if bus is None and segundo_completo:
                print(f"--- t = {t:5.1f} s")
            tick += 1
            time.sleep(max(0.0, inicio + tick * RAPIDO_S - time.monotonic()))
    except KeyboardInterrupt:
        pass
    finally:
        if bus is not None:
            bus.shutdown()


if __name__ == "__main__":
    main()
