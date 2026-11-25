"""Acceso a datos.

Escrituras con el pool `writer` (telemetry_writer: solo INSERT) y lecturas con el pool `reader`
(dashboard_reader: solo SELECT, sesión read-only). Ninguna consulta interpola texto: todo va parametrizado.
"""

import json
import logging
from collections.abc import Iterable
from datetime import datetime
from decimal import Decimal
from typing import Any

import asyncpg

from app.contracts import AlertEvent, SecurityEvent, Sensores, TelemetryMessage, Vehiculo
from app.db.audit import AuditEvent, insert_audit
from app.db.pool import Database

logger = logging.getLogger(__name__)

SENSOR_COLUMNS: tuple[str, ...] = tuple(Sensores.model_fields)
_SENSOR_SQL = ", ".join(SENSOR_COLUMNS)
#: Datos del FMS Gateway: columnas veh_<campo> (database/migrations/003_vehiculo_fms.sql).
VEHICULO_FIELDS: tuple[str, ...] = tuple(Vehiculo.model_fields)
_VEHICULO_SQL = ", ".join(f"veh_{c}" for c in VEHICULO_FIELDS)


async def insert_telemetry(db: Database, msg: TelemetryMessage) -> None:
    """INSERT en telematica.telemetria. UNIQUE(bus_id, seq) rechaza duplicados (asyncpg.UniqueViolationError)
    y la FK a telematica.buses rechaza unidades no registradas (asyncpg.ForeignKeyViolationError)."""
    values = [_db_value(getattr(msg.sensores, c)) for c in SENSOR_COLUMNS]
    if msg.vehiculo is not None:
        try:
            await _insert(db, msg, _SENSOR_SQL + ", " + _VEHICULO_SQL,
                          values + [_db_value(getattr(msg.vehiculo, c)) for c in VEHICULO_FIELDS])
            return
        except asyncpg.UndefinedColumnError:
            # BD sin la migración 003: se guarda la lectura de sensores y se pierde solo el bloque del FMS.
            logger.warning("Falta database/migrations/003_vehiculo_fms.sql; se omiten los datos del FMS")
    await _insert(db, msg, _SENSOR_SQL, values)


async def _insert(db: Database, msg: TelemetryMessage, columnas: str, values: list[Any]) -> None:
    placeholders = ", ".join(f"${i}" for i in range(5, 5 + len(values)))
    await db.writer.execute(
        f"INSERT INTO telematica.telemetria (bus_id, seq, ts_dispositivo, nonce, {columnas}) "  # noqa: S608
        f"VALUES ($1, $2, $3, $4, {placeholders})",
        msg.bus_id, msg.seq, msg.timestamp, msg.nonce, *values,
    )


def _db_value(v: float | bool | None) -> Decimal | bool | None:
    # Columnas NUMERIC: Decimal desde su repr decimal (21.5 -> 21.5, no 21.4999…).
    return Decimal(str(v)) if isinstance(v, float) else v


async def insert_alert(db: Database, alert: AlertEvent) -> None:
    await db.writer.execute(
        "INSERT INTO telematica.alertas (bus_id, seq, tipo, severidad, mensaje, valor, creada_en) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7)",
        alert.bus_id, alert.seq, alert.tipo, alert.severidad, alert.mensaje,
        _db_value(alert.valor), alert.creada_en,
    )


async def insert_security_event(db: Database, event: SecurityEvent) -> None:
    await db.writer.execute(
        "INSERT INTO telematica.eventos_seguridad (ocurrido_en, tipo, severidad, bus_id, topico, detalle) "
        "VALUES ($1, $2, $3, $4, $5, $6::jsonb)",
        event.ocurrido_en, event.tipo, event.severidad, event.bus_id, event.topico,
        json.dumps(event.detalle, ensure_ascii=False, default=str),
    )


async def load_last_seq_per_bus(db: Database) -> dict[str, int]:
    """Último seq aceptado por unidad. Siembra ReplayGuard al arrancar (anti-replay tras reinicio)."""
    rows = await db.reader.fetch("SELECT bus_id, max(seq) AS seq FROM telematica.telemetria GROUP BY bus_id")
    return {r["bus_id"]: int(r["seq"]) for r in rows}


# ---------------------------------------------------------------- Lecturas para la API REST


async def ultima_recepcion_por_bus(db: Database) -> list[dict[str, Any]]:
    """Última lectura recibida de cada unidad (siembra del vigilante de señal al arrancar)."""
    rows = await db.reader.fetch(
        "SELECT bus_id, max(seq) AS seq, max(ts_recepcion) AS ultima "
        "FROM telematica.telemetria GROUP BY bus_id"
    )
    return [dict(r) for r in rows]


async def list_buses(db: Database, bus_ids: Iterable[str]) -> list[dict[str, Any]]:
    rows = await db.reader.fetch(
        """
        SELECT b.bus_id, b.modelo, b.activo, u.ultima
        FROM telematica.buses b
        LEFT JOIN LATERAL (
            SELECT max(ts_recepcion) AS ultima FROM telematica.telemetria t WHERE t.bus_id = b.bus_id
        ) u ON TRUE
        WHERE b.bus_id = ANY($1::text[])
        ORDER BY b.bus_id
        """,
        list(bus_ids),
    )
    return [dict(r) for r in rows]


async def telemetry_history(
    db: Database, bus_id: str, desde: datetime, hasta: datetime, limite: int
) -> list[dict[str, Any]]:
    """Lecturas de una unidad en [desde, hasta], las `limite` más recientes, en orden cronológico."""
    sql = """
        SELECT * FROM (
            SELECT bus_id, seq, ts_dispositivo, ts_recepcion, {cols}
            FROM telematica.telemetria
            WHERE bus_id = $1 AND ts_recepcion BETWEEN $2 AND $3
            ORDER BY ts_recepcion DESC
            LIMIT $4
        ) t ORDER BY ts_recepcion
        """  # solo nombres de columna fijos del catálogo
    try:
        cols = _SENSOR_SQL + ", " + _VEHICULO_SQL
        rows = await db.reader.fetch(sql.format(cols=cols), bus_id, desde, hasta, limite)
    except asyncpg.UndefinedColumnError:  # BD sin la migración 003 (FMS)
        rows = await db.reader.fetch(sql.format(cols=_SENSOR_SQL), bus_id, desde, hasta, limite)
    return [_row_to_telemetry(r) for r in rows]


def _row_to_telemetry(r: Any) -> dict[str, Any]:
    sensores = {}
    for c in SENSOR_COLUMNS:
        v = r[c]
        if v is None:
            continue
        sensores[c] = v if isinstance(v, bool) else float(v)
    return {
        "bus_id": r["bus_id"],
        "seq": r["seq"],
        "timestamp": r["ts_dispositivo"],
        "received_at": r["ts_recepcion"],
        "sensores": sensores,
        **({"vehiculo": vehiculo} if (vehiculo := _vehiculo_de(r)) else {}),
    }


def _vehiculo_de(r: Any) -> dict[str, Any]:
    """Bloque del FMS de una fila (vacío si la unidad no tiene FMS o la BD no tiene las columnas)."""
    out: dict[str, Any] = {}
    for c in VEHICULO_FIELDS:
        v = r.get(f"veh_{c}")
        if v is not None:
            out[c] = v if isinstance(v, bool) else float(v)
    return out


async def recent_alerts(db: Database, bus_ids: Iterable[str], desde: datetime, limite: int) -> list[dict]:
    rows = await db.reader.fetch(
        """
        SELECT bus_id, seq, tipo, severidad, mensaje, valor, creada_en
        FROM telematica.alertas
        WHERE bus_id = ANY($1::text[]) AND creada_en >= $2
        ORDER BY creada_en DESC
        LIMIT $3
        """,
        list(bus_ids), desde, limite,
    )
    return [{**dict(r), "valor": None if r["valor"] is None else float(r["valor"])} for r in rows]


async def recent_security_events(db: Database, desde: datetime, limite: int) -> list[dict]:
    rows = await db.reader.fetch(
        """
        SELECT tipo, severidad, bus_id, topico, ocurrido_en, detalle
        FROM telematica.eventos_seguridad
        WHERE ocurrido_en >= $1
        ORDER BY ocurrido_en DESC
        LIMIT $2
        """,
        desde, limite,
    )
    return [{**dict(r), "detalle": _jsonb(r["detalle"])} for r in rows]


def _jsonb(v: Any) -> Any:
    # asyncpg devuelve JSONB como texto salvo que se registre un codec.
    return json.loads(v) if isinstance(v, str) else v


async def security_stats(db: Database, desde: datetime) -> dict[str, int]:
    row = await db.reader.fetchrow(
        """
        SELECT
            (SELECT count(*) FROM telematica.telemetria WHERE ts_recepcion >= $1) AS aceptados,
            (SELECT count(*) FROM telematica.eventos_seguridad WHERE ocurrido_en >= $1) AS bloqueados
        """,
        desde,
    )
    return {"aceptados": int(row["aceptados"]), "bloqueados": int(row["bloqueados"])}


_BOOL_SENSORS = {c for c, f in Sensores.model_fields.items() if "bool" in str(f.annotation).lower()}


def _agg_sql(c: str) -> str:
    # Booleanos: fracción del intervalo en True (0..1). Numéricos: promedio, mínimo y máximo.
    if c in _BOOL_SENSORS:
        return f"avg({c}::int) AS {c}__avg, NULL::float8 AS {c}__min, NULL::float8 AS {c}__max"
    return f"avg({c})::float8 AS {c}__avg, min({c})::float8 AS {c}__min, max({c})::float8 AS {c}__max"


_RESUMEN_SQL = ", ".join(_agg_sql(c) for c in SENSOR_COLUMNS)


async def telemetry_summary(
    db: Database, bus_id: str, desde: datetime, hasta: datetime, bucket_s: int
) -> list[dict[str, Any]]:
    """Agregado por intervalos de `bucket_s` segundos: lecturas recibidas y avg/min/max por sensor.
    Solo intervalos con datos (los huecos = sin conexión se ven como ausencias)."""
    rows = await db.reader.fetch(
        f"""
        SELECT date_bin(make_interval(secs => $4), ts_recepcion, TIMESTAMPTZ '2000-01-01') AS t,
               count(*) AS n, {_RESUMEN_SQL}
        FROM telematica.telemetria
        WHERE bus_id = $1 AND ts_recepcion >= $2 AND ts_recepcion < $3
        GROUP BY 1 ORDER BY 1
        """,  # noqa: S608 — solo nombres de columna fijos del catálogo
        bus_id, desde, hasta, bucket_s,
    )
    out = []
    for r in rows:
        sensores = {}
        for c in SENSOR_COLUMNS:
            if r[f"{c}__avg"] is None:
                continue
            sensores[c] = {
                "avg": float(r[f"{c}__avg"]),
                "min": None if r[f"{c}__min"] is None else float(r[f"{c}__min"]),
                "max": None if r[f"{c}__max"] is None else float(r[f"{c}__max"]),
            }
        out.append({"t": r["t"], "n": int(r["n"]), "sensores": sensores})
    return out


# ---------------------------------------------------------------- Presentación de empresas

_PERFIL_CAMPOS = ("nombre", "abrev", "color")


async def empresas_perfil(db: Database, ids: Iterable[str]) -> list[dict[str, Any]]:
    rows = await db.reader.fetch(
        "SELECT empresa_id AS id, nombre, abrev, color, actualizado_en, actualizado_por "
        "FROM telematica.empresas_perfil WHERE empresa_id = ANY($1::text[])",
        list(ids),
    )
    return [dict(r) for r in rows]


async def actualizar_empresa_perfil(
    db: Database, empresa_id: str, cambios: dict[str, str | None], usuario: str, sujeto: str,
    auditoria: AuditEvent,
) -> dict[str, Any]:
    """Aplica `cambios` (solo los campos presentes; None = por defecto) y deja constancia en el historial,
    todo en una transacción. Devuelve el perfil resultante."""
    async with db.writer.acquire() as con, con.transaction():
        # También serializa la primera creación, cuando todavía no existe una fila que bloquear.
        await con.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"perfil:{empresa_id}")
        antes = await con.fetchrow(
            "SELECT nombre, abrev, color FROM telematica.empresas_perfil WHERE empresa_id = $1 FOR UPDATE",
            empresa_id,
        )
        previo = {c: (antes[c] if antes else None) for c in _PERFIL_CAMPOS}
        nuevo = {**previo, **{c: v for c, v in cambios.items() if c in _PERFIL_CAMPOS}}
        row = await con.fetchrow(
            """
            INSERT INTO telematica.empresas_perfil
                (empresa_id, nombre, abrev, color, actualizado_en, actualizado_por)
            VALUES ($1, $2, $3, $4, now(), $5)
            ON CONFLICT (empresa_id) DO UPDATE
               SET nombre = EXCLUDED.nombre, abrev = EXCLUDED.abrev, color = EXCLUDED.color,
                   actualizado_en = EXCLUDED.actualizado_en, actualizado_por = EXCLUDED.actualizado_por
            RETURNING empresa_id AS id, nombre, abrev, color, actualizado_en, actualizado_por
            """,
            empresa_id, nuevo["nombre"], nuevo["abrev"], nuevo["color"], usuario,
        )
        await con.execute(
            "INSERT INTO telematica.empresas_perfil_historial "
            "(empresa_id, cambiado_por, sujeto, antes, despues) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)",
            empresa_id, usuario, sujeto,
            json.dumps(previo, ensure_ascii=False), json.dumps(nuevo, ensure_ascii=False),
        )
        auditoria.detalle.update({"antes": previo, "despues": nuevo})
        await insert_audit(con, auditoria)
    return dict(row)


# ---------------------------------------------------------------- Permisos de vista


async def permisos_vista(db: Database, empresa_ids: Iterable[str]) -> list[dict[str, Any]]:
    rows = await db.reader.fetch(
        "SELECT empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por "
        "FROM telematica.permisos_vista WHERE empresa_id = ANY($1::text[])",
        list(empresa_ids),
    )
    return [{**dict(r), "widgets": list(r["widgets"])} for r in rows]


async def permisos_cuenta(db: Database, sujeto: str) -> dict[str, Any] | None:
    row = await db.reader.fetchrow(
        "SELECT sujeto, empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por "
        "FROM telematica.permisos_cuenta WHERE sujeto = $1",
        sujeto,
    )
    if row is None:
        return None
    return {**dict(row), "widgets": None if row["widgets"] is None else list(row["widgets"])}


async def guardar_permisos_cuenta(
    db: Database, sujeto: str, empresa_id: str, rol: str, widgets: list[str] | None, exportar: bool | None,
    usuario: str, editor: str, auditoria: AuditEvent,
) -> dict[str, Any]:
    """Guarda o restablece una excepción por cuenta, con historial y auditoría en una transacción."""
    async with db.writer.acquire() as con, con.transaction():
        await con.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"permisos-cuenta:{sujeto}",
        )
        antes = await con.fetchrow(
            "SELECT empresa_id, rol, widgets, exportar FROM telematica.permisos_cuenta "
            "WHERE sujeto = $1 FOR UPDATE",
            sujeto,
        )
        row = await con.fetchrow(
            """
            INSERT INTO telematica.permisos_cuenta
                (sujeto, empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por)
            VALUES ($1, $2, $3, $4::text[], $5, now(), $6)
            ON CONFLICT (sujeto) DO UPDATE
               SET empresa_id = EXCLUDED.empresa_id, rol = EXCLUDED.rol,
                   widgets = EXCLUDED.widgets, exportar = EXCLUDED.exportar,
                   actualizado_en = EXCLUDED.actualizado_en, actualizado_por = EXCLUDED.actualizado_por
            RETURNING sujeto, empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por
            """,
            sujeto, empresa_id, rol, widgets, exportar, usuario,
        )
        previo = (
            {"empresa_id": antes["empresa_id"], "rol": antes["rol"],
             "widgets": antes["widgets"], "exportar": antes["exportar"]}
            if antes else None
        )
        despues = {
            "empresa_id": empresa_id, "rol": rol, "widgets": widgets, "exportar": exportar,
        }
        await con.execute(
            "INSERT INTO telematica.permisos_cuenta_historial "
            "(sujeto, empresa_id, rol, cambiado_por, editor, antes, despues) "
            "VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)",
            sujeto, empresa_id, rol, usuario, editor,
            None if previo is None else json.dumps(previo),
            json.dumps(despues),
        )
        auditoria.detalle.update({"cuenta": sujeto, "antes": previo, "despues": despues})
        await insert_audit(con, auditoria)
    return {**dict(row), "widgets": None if row["widgets"] is None else list(row["widgets"])}


async def guardar_permisos_vista(
    db: Database, empresa_id: str, rol: str, widgets: list[str], exportar: bool, usuario: str, sujeto: str,
    auditoria: AuditEvent,
) -> dict[str, Any]:
    """Guarda los permisos de un rol en una empresa y deja constancia en el historial (una transacción)."""
    async with db.writer.acquire() as con, con.transaction():
        await con.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"permisos:{empresa_id}:{rol}",
        )
        antes = await con.fetchrow(
            "SELECT widgets, exportar FROM telematica.permisos_vista "
            "WHERE empresa_id = $1 AND rol = $2 FOR UPDATE",
            empresa_id, rol,
        )
        row = await con.fetchrow(
            """
            INSERT INTO telematica.permisos_vista
                (empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por)
            VALUES ($1, $2, $3::text[], $4, now(), $5)
            ON CONFLICT (empresa_id, rol) DO UPDATE
               SET widgets = EXCLUDED.widgets, exportar = EXCLUDED.exportar,
                   actualizado_en = EXCLUDED.actualizado_en, actualizado_por = EXCLUDED.actualizado_por
            RETURNING empresa_id, rol, widgets, exportar, actualizado_en, actualizado_por
            """,
            empresa_id, rol, widgets, exportar, usuario,
        )
        previo = {"widgets": list(antes["widgets"]), "exportar": antes["exportar"]} if antes else None
        await con.execute(
            "INSERT INTO telematica.permisos_vista_historial "
            "(empresa_id, rol, cambiado_por, sujeto, antes, despues) "
            "VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)",
            empresa_id, rol, usuario, sujeto,
            None if previo is None else json.dumps(previo),
            json.dumps({"widgets": widgets, "exportar": exportar}),
        )
        auditoria.detalle.update({"antes": previo, "despues": {"widgets": widgets, "exportar": exportar}})
        await insert_audit(con, auditoria)
    return {**dict(row), "widgets": list(row["widgets"])}


# ---------------------------------------------------------------- Biblioteca de estilos (gemelo 3D)

_ESTILO_COLS = "id, nombre, empresa_id, estilo, creado_en, creado_por, actualizado_en, actualizado_por"


def _fila_estilo(r: Any) -> dict[str, Any]:
    return {**dict(r), "estilo": _jsonb(r["estilo"])}


async def biblioteca(db: Database, empresa_ids: Iterable[str]) -> list[dict[str, Any]]:
    """Estilos vigentes visibles: los de todas las empresas y los de `empresa_ids`, con dónde se usan."""
    rows = await db.reader.fetch(
        f"""
        SELECT {_ESTILO_COLS},
               coalesce((SELECT array_agg(a.ambito || ':' || a.ref ORDER BY a.ambito, a.ref)
                         FROM telematica.estilos a WHERE a.estilo_id = b.id), '{{}}') AS en_uso
        FROM telematica.estilos_biblioteca b
        WHERE b.eliminado_en IS NULL AND (b.empresa_id IS NULL OR b.empresa_id = ANY($1::text[]))
        ORDER BY lower(b.nombre)
        """,  # noqa: S608 — columnas fijas
        list(empresa_ids),
    )
    return [{**_fila_estilo(r), "en_uso": list(r["en_uso"])} for r in rows]


async def estilo_por_id(db: Database, estilo_id: int) -> dict[str, Any] | None:
    r = await db.reader.fetchrow(
        f"SELECT {_ESTILO_COLS} FROM telematica.estilos_biblioteca WHERE id = $1 AND eliminado_en IS NULL",  # noqa: S608
        estilo_id,
    )
    return _fila_estilo(r) if r else None


async def asignaciones(
    db: Database, empresa_ids: Iterable[str], bus_ids: Iterable[str],
) -> list[dict[str, Any]]:
    rows = await db.reader.fetch(
        """
        SELECT ambito, ref, estilo_id FROM telematica.estilos
        WHERE (ambito = 'empresa' AND ref = ANY($1::text[])) OR (ambito = 'bus' AND ref = ANY($2::text[]))
        """,
        list(empresa_ids), list(bus_ids),
    )
    return [dict(r) for r in rows]


async def _historial_estilo(con: Any, fila: Any, accion: str, usuario: str, sujeto: str) -> None:
    await con.execute(
        "INSERT INTO telematica.estilos_biblioteca_historial "
        "(estilo_id, accion, cambiado_por, sujeto, nombre, estilo) VALUES ($1, $2, $3, $4, $5, $6::jsonb)",
        fila["id"], accion, usuario, sujeto, fila["nombre"],
        fila["estilo"] if isinstance(fila["estilo"], str) else json.dumps(fila["estilo"], ensure_ascii=False),
    )


async def crear_estilo(
    db: Database, nombre: str, empresa_id: str | None, estilo: dict[str, Any], usuario: str, sujeto: str,
    auditoria: AuditEvent,
) -> dict[str, Any]:
    """Crea un estilo. Un nombre repetido en el mismo ámbito lanza asyncpg.UniqueViolationError."""
    async with db.writer.acquire() as con, con.transaction():
        r = await con.fetchrow(
            f"""
            INSERT INTO telematica.estilos_biblioteca
                (nombre, empresa_id, estilo, creado_por, actualizado_por)
            VALUES ($1, $2, $3::jsonb, $4, $4)
            RETURNING {_ESTILO_COLS}
            """,  # noqa: S608
            nombre, empresa_id, json.dumps(estilo, ensure_ascii=False), usuario,
        )
        await _historial_estilo(con, r, "crear", usuario, sujeto)
        auditoria.detalle.update({"estilo_id": r["id"], "nombre": nombre, "empresa_id": empresa_id})
        await insert_audit(con, auditoria)
    return _fila_estilo(r)


async def editar_estilo(
    db: Database, estilo_id: int, nombre: str | None, estilo: dict[str, Any] | None, accion: str,
    usuario: str, sujeto: str, auditoria: AuditEvent,
) -> dict[str, Any] | None:
    """Cambia nombre y/o estilo (None = sin cambio). Devuelve None si el estilo no existe o está eliminado."""
    async with db.writer.acquire() as con, con.transaction():
        r = await con.fetchrow(
            f"""
            UPDATE telematica.estilos_biblioteca
               SET nombre = coalesce($2, nombre), estilo = coalesce($3::jsonb, estilo),
                   actualizado_en = now(), actualizado_por = $4
             WHERE id = $1 AND eliminado_en IS NULL
            RETURNING {_ESTILO_COLS}
            """,  # noqa: S608
            estilo_id, nombre, None if estilo is None else json.dumps(estilo, ensure_ascii=False), usuario,
        )
        if r is None:
            return None
        await _historial_estilo(con, r, accion, usuario, sujeto)
        auditoria.detalle.update({"estilo_id": estilo_id, "accion": accion, "nombre": r["nombre"]})
        await insert_audit(con, auditoria)
    return _fila_estilo(r)


async def eliminar_estilo(
    db: Database, estilo_id: int, usuario: str, sujeto: str, auditoria: AuditEvent,
) -> list[str] | None:
    """Eliminación lógica: deja de usarse (las unidades/empresas vuelven a heredar). Devuelve a quiénes se
    les quitó ('bus:…' / 'empresa:…') o None si no existía."""
    async with db.writer.acquire() as con, con.transaction():
        r = await con.fetchrow(
            f"""
            UPDATE telematica.estilos_biblioteca
               SET eliminado_en = now(), actualizado_en = now(), actualizado_por = $2
             WHERE id = $1 AND eliminado_en IS NULL
            RETURNING {_ESTILO_COLS}
            """,  # noqa: S608
            estilo_id, usuario,
        )
        if r is None:
            return None
        quitados = await con.fetch(
            "UPDATE telematica.estilos SET estilo_id = NULL, actualizado_en = now(), actualizado_por = $2 "
            "WHERE estilo_id = $1 RETURNING ambito, ref",
            estilo_id, usuario,
        )
        await _historial_estilo(con, r, "eliminar", usuario, sujeto)
        afectados = [f"{q['ambito']}:{q['ref']}" for q in quitados]
        auditoria.detalle.update({"estilo_id": estilo_id, "nombre": r["nombre"], "quitado_de": afectados})
        await insert_audit(con, auditoria)
    return afectados


async def asignar_estilo(
    db: Database, ambito: str, ref: str, estilo_id: int | None, usuario: str, sujeto: str,
    auditoria: AuditEvent,
) -> dict[str, Any]:
    async with db.writer.acquire() as con, con.transaction():
        await con.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"estilo:{ambito}:{ref}")
        antes = await con.fetchval(
            "SELECT estilo_id FROM telematica.estilos WHERE ambito = $1 AND ref = $2 FOR UPDATE", ambito, ref,
        )
        await con.execute(
            """
            INSERT INTO telematica.estilos (ambito, ref, estilo_id, actualizado_en, actualizado_por)
            VALUES ($1, $2, $3, now(), $4)
            ON CONFLICT (ambito, ref) DO UPDATE
               SET estilo_id = EXCLUDED.estilo_id, actualizado_en = EXCLUDED.actualizado_en,
                   actualizado_por = EXCLUDED.actualizado_por
            """,
            ambito, ref, estilo_id, usuario,
        )
        await con.execute(
            "INSERT INTO telematica.estilos_historial (ambito, ref, cambiado_por, sujeto, antes, despues) "
            "VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)",
            ambito, ref, usuario, sujeto,
            json.dumps({"estilo_id": antes}), json.dumps({"estilo_id": estilo_id}),
        )
        auditoria.detalle.update({"ambito": ambito, "ref": ref, "estilo_id": estilo_id, "antes": antes})
        await insert_audit(con, auditoria)
    return {"ambito": ambito, "ref": ref, "estilo_id": estilo_id}


async def versiones_estilo(db: Database, estilo_id: int, limite: int = 30) -> list[dict[str, Any]]:
    """Historial del estilo, más reciente primero. Sin el arte (pesa): solo si tenía y los colores."""
    rows = await db.reader.fetch(
        """
        SELECT id, accion, cambiado_en, cambiado_por, nombre, estilo - 'arte' AS resumen,
               (estilo ? 'arte' AND estilo->>'arte' IS NOT NULL) AS tiene_arte
        FROM telematica.estilos_biblioteca_historial
        WHERE estilo_id = $1 ORDER BY id DESC LIMIT $2
        """,
        estilo_id, limite,
    )
    return [{**dict(r), "resumen": _jsonb(r["resumen"])} for r in rows]


async def version_estilo(db: Database, estilo_id: int, version_id: int) -> dict[str, Any] | None:
    r = await db.reader.fetchrow(
        "SELECT nombre, estilo FROM telematica.estilos_biblioteca_historial WHERE id = $1 AND estilo_id = $2",
        version_id, estilo_id,
    )
    return {"nombre": r["nombre"], "estilo": _jsonb(r["estilo"])} if r else None


# ---------------------------------------------------------------- Vida útil de sensores (Posventa)

# Uso medido desde la telemetría a partir de la instalación del sensor, y ritmo de uso de la UNIDAD en los
# últimos 7 días (sobre el tiempo con datos; independiente de cuándo se instaló el sensor):
#   horas    -> minutos distintos con lectura del sensor / 60
#   lecturas -> mensajes que traen el sensor
#   ciclos   -> transiciones cerrado -> abierto
_USO_SQL = """
WITH c AS (
    SELECT id, bus_id, sensor, modelo, unidad, vida_nominal, uso_inicial, instalado_en
      FROM telematica.componentes
     WHERE retirado_en IS NULL AND ($1::text[] IS NULL OR bus_id = ANY($1))
),
t AS (
    SELECT bus_id, seq, ts_recepcion, ac_temp_c, wc_nivel_pct,
           wc_puerta_abierta AND NOT coalesce(lag(wc_puerta_abierta) OVER w, true) AS apertura
      FROM telematica.telemetria
     WHERE bus_id IN (SELECT bus_id FROM c)
    WINDOW w AS (PARTITION BY bus_id ORDER BY seq)
),
j AS (
    SELECT c.id, c.unidad, t.ts_recepcion AS ts, t.ac_temp_c IS NOT NULL AS ac,
           t.wc_nivel_pct IS NOT NULL AS nivel, coalesce(t.apertura, false) AS apertura,
           t.ts_recepcion >= c.instalado_en AS inst,
           t.ts_recepcion >= now() - interval '7 days' AS rec
      FROM c LEFT JOIN t ON t.bus_id = c.bus_id
),
u AS (
    SELECT id,
           CASE min(unidad)
             WHEN 'horas' THEN count(DISTINCT date_trunc('minute', ts)) FILTER (WHERE ac AND inst) / 60.0
             WHEN 'lecturas' THEN count(*) FILTER (WHERE nivel AND inst)
             ELSE count(*) FILTER (WHERE apertura AND inst)
           END AS uso_medido,
           CASE min(unidad)
             WHEN 'horas' THEN count(DISTINCT date_trunc('minute', ts)) FILTER (WHERE ac AND rec) / 60.0
             WHEN 'lecturas' THEN count(*) FILTER (WHERE nivel AND rec)
             ELSE count(*) FILTER (WHERE apertura AND rec)
           END AS uso_ventana,
           extract(epoch FROM now() - min(ts) FILTER (WHERE rec)) / 86400 AS dias_ventana
      FROM j
     GROUP BY id
)
SELECT c.id, c.bus_id, c.sensor, c.modelo, c.unidad, c.vida_nominal, c.uso_inicial, c.instalado_en,
       u.uso_medido, u.uso_ventana, u.dias_ventana,
       (SELECT max(seq) FROM telematica.telemetria tl WHERE tl.bus_id = c.bus_id) AS ultimo_seq,
       (SELECT array_agg(DISTINCT a.tipo) FROM telematica.alertas a
         WHERE a.bus_id = c.bus_id AND a.creada_en >= c.instalado_en
           AND a.tipo IN ('vida_util_ambar_' || c.sensor, 'vida_util_rojo_' || c.sensor)) AS avisos
  FROM c JOIN u USING (id)
 ORDER BY c.bus_id, c.sensor
"""


async def vida_util(db: Database, bus_ids: Iterable[str] | None) -> list[dict[str, Any]]:
    """Componentes activos con su uso medido. `bus_ids=None` = todas las unidades (tarea de fondo)."""
    ids = None if bus_ids is None else list(bus_ids)
    return [dict(r) for r in await db.reader.fetch(_USO_SQL, ids)]


async def reemplazar_componente(
    db: Database, bus_id: str, sensor: str, modelo: str, unidad: str, vida_nominal: float, usuario: str,
    auditoria: AuditEvent,
) -> int | None:
    """Registra el cambio de un sensor: retira el activo y da de alta uno nuevo con uso 0.
    Devuelve el id nuevo, o None si la unidad no tenía ese sensor registrado."""
    async with db.writer.acquire() as con, con.transaction():
        anterior = await con.fetchval(
            "UPDATE telematica.componentes SET retirado_en = now() "
            "WHERE bus_id = $1 AND sensor = $2 AND retirado_en IS NULL RETURNING id",
            bus_id, sensor,
        )
        if anterior is None:
            return None
        nuevo = await con.fetchval(
            "INSERT INTO telematica.componentes "
            "(bus_id, sensor, modelo, unidad, vida_nominal, registrado_por) "
            "VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
            bus_id, sensor, modelo, unidad, vida_nominal, usuario,
        )
        auditoria.detalle.update({"bus_id": bus_id, "sensor": sensor, "retirado": anterior, "nuevo": nuevo})
        await insert_audit(con, auditoria)
    return nuevo


# ---------------------------------------------------------------- Vista Ingeniería

_ING_COLS = "bus_id, seq, ts_recepcion, ac_temp_c, wc_nivel_pct, wc_puerta_abierta"
_ING_VEH = ", veh_velocidad_kmh, veh_motor_rpm, veh_odometro_km, veh_motor_horas"


async def lecturas_ingenieria(db: Database, bus_ids: Iterable[str], desde: datetime) -> dict[str, list[dict]]:
    """Lecturas del periodo por unidad, en orden de secuencia (con los datos del FMS si la BD los tiene)."""
    ids = list(bus_ids)
    sql = ("SELECT {cols} FROM telematica.telemetria WHERE bus_id = ANY($1::text[]) AND ts_recepcion >= $2 "
           "ORDER BY bus_id, seq")
    try:
        rows = await db.reader.fetch(sql.format(cols=_ING_COLS + _ING_VEH), ids, desde)
    except asyncpg.UndefinedColumnError:  # BD sin la migración 003 (FMS)
        rows = await db.reader.fetch(sql.format(cols=_ING_COLS), ids, desde)
    out: dict[str, list[dict]] = {b: [] for b in ids}
    for r in rows:
        out[r["bus_id"]].append(dict(r))
    return out
