# ruff: noqa: E501  (plantilla HTML: estilos en línea largos a propósito)
"""Plantilla HTML de los correos (alertas, posventa, ataques y reportes) con la marca de Linked Buses.

Va junto con la versión de texto (multipart/alternative): quien no ve HTML lee el texto. Diseño para clientes de
correo: tablas, estilos en línea, ancho máximo de 600 px, sin JavaScript ni CSS externo. El logo viaja adjunto
dentro del correo (cid:logo, lo agrega el notifier): no depende de que el cliente descargue imágenes remotas.

Paleta: frontend-dashboard/src/index.css (docs/design-system.md). Todo el texto se escapa: los nombres de
empresas y unidades vienen de la configuración, no se confía en ellos dentro del HTML.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from html import escape
from typing import Literal

Tono = Literal["critica", "advertencia", "ok", "info"]

MARINO = "#0b1b3f"
REY = "#1d4ed8"
CIELO_CLARO = "#7dd3fc"
LIENZO = "#f4f7fc"
LINEA = "#dce4f0"
TINTA = "#0b1b3f"
SECUNDARIO = "#3e4c66"
TERCIARIO = "#56637b"
FUENTE = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif"

# (color fuerte, fondo suave, etiqueta por defecto)
TONOS: dict[Tono, tuple[str, str, str]] = {
    "critica": ("#b42318", "#fbeae8", "Emergencia"),
    "advertencia": ("#8a5700", "#fbf1df", "Atención"),
    "ok": ("#137333", "#e6f4ea", "Todo en orden"),
    "info": (REY, "#e3ecff", "Aviso"),
}


@dataclass
class Seccion:
    titulo: str
    items: list[str] = field(default_factory=list)
    parrafos: list[str] = field(default_factory=list)


def _e(t: object) -> str:
    return escape(str(t), quote=True)


def _boton(texto: str, url: str, color: str = REY) -> str:
    # Botón "a prueba de Outlook": celda con fondo + enlace con padding.
    return (
        f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px">'
        f'<tr><td bgcolor="{color}" style="border-radius:8px">'
        f'<a href="{_e(url)}" target="_blank" style="display:inline-block;padding:12px 22px;font:600 15px {FUENTE};'
        f'color:#ffffff;text-decoration:none;border-radius:8px">{_e(texto)} &rarr;</a>'
        f"</td></tr></table>"
    )


def _datos(filas: Sequence[tuple[str, str]]) -> str:
    if not filas:
        return ""
    celdas = "".join(
        f'<tr><td style="padding:8px 12px;font:13px {FUENTE};color:{TERCIARIO};border-bottom:1px solid {LINEA};'
        f'width:38%;vertical-align:top">{_e(k)}</td>'
        f'<td style="padding:8px 12px;font:600 14px {FUENTE};color:{TINTA};border-bottom:1px solid {LINEA}">'
        f"{_e(v)}</td></tr>"
        for k, v in filas
    )
    return (
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        f'style="border:1px solid {LINEA};border-radius:10px;border-collapse:separate;margin:4px 0 18px">'
        f"{celdas}</table>"
    )


def _seccion(s: Seccion) -> str:
    partes = [
        f'<h2 style="margin:22px 0 8px;font:700 12px {FUENTE};letter-spacing:1.2px;text-transform:uppercase;'
        f'color:{REY}">{_e(s.titulo)}</h2>'
    ]
    for p in s.parrafos:
        partes.append(f'<p style="margin:0 0 10px;font:14px/1.55 {FUENTE};color:{SECUNDARIO}">{_e(p)}</p>')
    if s.items:
        filas = "".join(
            f'<tr><td style="width:18px;vertical-align:top;padding:3px 0">'
            f'<span style="display:inline-block;width:7px;height:7px;border-radius:4px;background:{_punto(i)};'
            f'margin-top:6px"></span></td>'
            f'<td style="padding:3px 0;font:14px/1.5 {FUENTE};color:{TINTA}">{_e(i)}</td></tr>'
            for i in s.items
        )
        partes.append(f'<table role="presentation" cellpadding="0" cellspacing="0" border="0">{filas}</table>')
    return "".join(partes)


def _punto(item: str) -> str:
    """Color del punto de cada renglón: rojo si pide acción inmediata, ámbar si es próximo."""
    t = item.lower()
    if t.startswith(("cambiar ya", "atención")):
        return TONOS["critica"][0]
    if t.startswith("próximo"):
        return TONOS["advertencia"][0]
    return CIELO_CLARO


def render(
    *,
    titulo: str,
    intro: str = "",
    tono: Tono = "info",
    etiqueta: str | None = None,
    datos: Sequence[tuple[str, str]] = (),
    secciones: Iterable[Seccion] = (),
    boton: tuple[str, str] | None = None,
    enlaces: Sequence[tuple[str, str]] = (),
    nota: str = "",
    pie: str = "Aviso automático de Linked Buses; no respondas a este correo.",
) -> str:
    fuerte, suave, por_defecto = TONOS[tono]
    cuerpo = [
        f'<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:{suave};color:{fuerte};'
        f'font:700 12px {FUENTE};letter-spacing:.4px">{_e(etiqueta or por_defecto)}</span>',
        f'<h1 style="margin:12px 0 8px;font:700 22px/1.3 {FUENTE};color:{TINTA}">{_e(titulo)}</h1>',
    ]
    if intro:
        cuerpo.append(f'<p style="margin:0 0 18px;font:15px/1.55 {FUENTE};color:{SECUNDARIO}">{_e(intro)}</p>')
    cuerpo.append(_datos(datos))
    cuerpo.extend(_seccion(s) for s in secciones)
    if nota:
        cuerpo.append(
            f'<p style="margin:18px 0 0;padding:12px 14px;border-left:4px solid {fuerte};background:{suave};'
            f'border-radius:6px;font:14px/1.5 {FUENTE};color:{TINTA}">{_e(nota)}</p>'
        )
    if boton:
        cuerpo.append('<div style="height:18px"></div>' + _boton(*boton))
    if enlaces:
        cuerpo.append(
            f'<p style="margin:10px 0 0;font:13px {FUENTE};color:{TERCIARIO}">'
            + " &middot; ".join(
                f'<a href="{_e(u)}" target="_blank" style="color:{REY};text-decoration:none">{_e(t)}</a>'
                for t, u in enlaces
            )
            + "</p>"
        )
    return f"""<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>{_e(titulo)}</title></head>
<body style="margin:0;padding:0;background:{LIENZO}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">{_e(intro or titulo)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="{LIENZO}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">
<tr><td bgcolor="{MARINO}" style="padding:18px 24px;border-radius:14px 14px 0 0">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="vertical-align:middle"><img src="cid:logo" width="40" height="40" alt="" style="display:block;border:0;border-radius:10px"></td>
<td style="vertical-align:middle;padding-left:12px;font:700 20px {FUENTE};color:#ffffff">Linked <span style="color:{CIELO_CLARO}">Buses</span></td>
</tr></table></td></tr>
<tr><td bgcolor="{fuerte}" style="height:4px;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td bgcolor="#ffffff" style="padding:26px 28px 28px;border:1px solid {LINEA};border-top:0;border-radius:0 0 14px 14px">
{"".join(cuerpo)}
</td></tr>
<tr><td style="padding:16px 8px;text-align:center;font:12px/1.5 {FUENTE};color:{TERCIARIO}">{_e(pie)}</td></tr>
</table></td></tr></table></body></html>"""


def desde_lineas(lineas: Sequence[str]) -> list[Seccion]:
    """Convierte el texto de un reporte en secciones: TÍTULO EN MAYÚSCULAS, renglones "- …" y párrafos.

    Así el reporte se escribe una sola vez (el texto) y el HTML sale igual. Se omiten los renglones de enlace al
    dashboard y la firma: el HTML los pone como botón y pie.
    """
    secciones: list[Seccion] = []
    actual: Seccion | None = None
    for ln in lineas:
        t = ln.strip()
        if not t or t.startswith(("Detalle en el dashboard", "— Linked Buses")):
            continue
        letras = [c for c in t.split("(")[0] if c.isalpha()]
        if letras and all(c.isupper() for c in letras) and not t.startswith("- "):
            titulo, _, resto = t.partition(" (")
            actual = Seccion(titulo)
            if resto:  # "CONFIABILIDAD POR MODELO (alertas por unidad…)": lo de paréntesis va como nota
                actual.parrafos.append(resto.rstrip(")"))
            secciones.append(actual)
            continue
        if actual is None:
            actual = Seccion("Resumen")
            secciones.append(actual)
        if t.startswith("- "):
            actual.items.append(t[2:])
        else:
            actual.parrafos.append(t)
    return secciones
