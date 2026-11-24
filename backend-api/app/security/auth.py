"""Autenticación OIDC y asignaciones explícitas para la demo local."""

import base64
import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlencode

import httpx
import jwt
from jwt import PyJWK

from app.config import Settings

logger = logging.getLogger(__name__)
Role = Literal["tecnico", "responsable", "chofer"]
GROUP_ROLES: dict[str, Role] = {
    "/tecnicos-volvo": "tecnico",
    "/responsables": "responsable",
    "/choferes": "chofer",
}


LoginErrorCode = Literal["sesion_vencida", "sin_rol", "sin_unidad", "no_autorizado"]


class LoginError(ValueError):
    """Inicio de sesión rechazado. ``code`` es un valor fijo que el dashboard traduce a un mensaje;
    nunca se envía al navegador el texto del error ni datos del token."""

    def __init__(self, code: LoginErrorCode, detail: str) -> None:
        super().__init__(detail)
        self.code: LoginErrorCode = code


@dataclass(frozen=True)
class Empresa:
    id: str
    nombre: str
    buses: tuple[str, ...]


@dataclass(frozen=True)
class Principal:
    subject: str
    username: str
    role: Role
    buses: frozenset[str]
    # Empresas visibles, limitadas a las unidades que el usuario puede ver.
    empresas: tuple[Empresa, ...] = ()


@dataclass(frozen=True)
class Session:
    principal: Principal
    expires_at: float


@dataclass(frozen=True)
class LoginAttempt:
    verifier: str
    nonce: str
    expires_at: float


@dataclass(frozen=True)
class Assignments:
    """Empresas con sus unidades y alcance por usuario (subject de OIDC).

    Formato de ``assignments.json``::

        {"empresas": {"<id>": {"nombre": "...", "buses": ["..."]}},
         "usuarios": {"<subject>": {"empresa": "<id>", "bus": "<bus_id>"}}}

    El alcance depende del rol con el que inicia sesión:
      - tecnico:     todas las empresas y todas sus unidades (basta con figurar en ``usuarios``).
      - responsable: todas las unidades de su ``empresa``.
      - chofer:      solo el ``bus`` que opera, que debe pertenecer a su ``empresa``.
    """

    empresas: dict[str, Empresa]
    usuarios: dict[str, dict[str, str]]

    def scope(self, subject: str, role: Role) -> tuple[Empresa, ...]:
        """Empresas visibles para el usuario; vacío si no tiene alcance válido para ese rol."""
        entry = self.usuarios.get(subject)
        if entry is None:
            return ()
        if role == "tecnico":
            return tuple(e for e in self.empresas.values() if e.buses)
        empresa = self.empresas.get(entry.get("empresa", ""))
        if empresa is None or not empresa.buses:
            return ()
        if role == "responsable":
            return (empresa,)
        bus = entry.get("bus")
        if bus is None or bus not in empresa.buses:
            return ()
        return (Empresa(empresa.id, empresa.nombre, (bus,)),)


def load_assignments(path: Path) -> Assignments:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or set(data) != {"empresas", "usuarios"}:
        raise ValueError("Formato de asignaciones inválido")
    raw_empresas, raw_usuarios = data["empresas"], data["usuarios"]
    if not isinstance(raw_empresas, dict) or not isinstance(raw_usuarios, dict):
        raise ValueError("Formato de asignaciones inválido")

    empresas: dict[str, Empresa] = {}
    owner: dict[str, str] = {}
    for empresa_id, item in raw_empresas.items():
        if not (
            isinstance(item, dict)
            and isinstance(item.get("nombre"), str)
            and isinstance(item.get("buses"), list)
            and all(isinstance(bus, str) for bus in item["buses"])
        ):
            raise ValueError(f"Empresa inválida: {empresa_id}")
        for bus in item["buses"]:
            if bus in owner:
                raise ValueError(f"La unidad {bus} está asignada a más de una empresa")
            owner[bus] = empresa_id
        empresas[empresa_id] = Empresa(empresa_id, item["nombre"], tuple(sorted(set(item["buses"]))))

    usuarios: dict[str, dict[str, str]] = {}
    for subject, entry in raw_usuarios.items():
        if not (
            isinstance(entry, dict)
            and set(entry) <= {"empresa", "bus"}
            and all(isinstance(v, str) for v in entry.values())
        ):
            raise ValueError(f"Usuario inválido: {subject}")
        if "empresa" in entry and entry["empresa"] not in empresas:
            raise ValueError(f"Empresa desconocida para el usuario {subject}")
        if "bus" in entry and owner.get(entry["bus"]) != entry.get("empresa"):
            raise ValueError(f"La unidad del usuario {subject} no pertenece a su empresa")
        usuarios[subject] = entry
    return Assignments(empresas, usuarios)
def load_assignments(path: Path) -> dict[str, list[str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not all(
        isinstance(k, str) and isinstance(v, list) and all(isinstance(bus, str) for bus in v)
        for k, v in data.items()
    ):
        raise ValueError("Formato de asignaciones inválido")
    return data


class AuthService:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.assignments = load_assignments(settings.assignments_file)
        self.sessions: dict[str, Session] = {}
        self.attempts: dict[str, LoginAttempt] = {}

    def _prune(self) -> None:
        now = time.time()
        self.sessions = {key: value for key, value in self.sessions.items() if value.expires_at > now}
        self.attempts = {key: value for key, value in self.attempts.items() if value.expires_at > now}

    def begin_login(self) -> tuple[str, str]:
        self._prune()
        state = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(64)
        nonce = secrets.token_urlsafe(32)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        self.attempts[state] = LoginAttempt(verifier, nonce, time.time() + 300)
        params = urlencode({
            "client_id": self.settings.oidc_client_id,
            "redirect_uri": f"{self.settings.public_origin}/api/auth/callback",
            "response_type": "code",
            "scope": "openid profile",
            "prompt": "login",
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        })
        return state, f"{self.settings.oidc_issuer}/protocol/openid-connect/auth?{params}"

    async def finish_login(self, state: str, code: str) -> str:
        self._prune()
        attempt = self.attempts.pop(state, None)
        if attempt is None:
            raise LoginError("sesion_vencida", "Inicio de sesión vencido o inválido")
            raise ValueError("Inicio de sesión vencido o inválido")
        endpoint = f"{self.settings.oidc_internal_url}/protocol/openid-connect"
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(f"{endpoint}/token", data={
                "grant_type": "authorization_code",
                "client_id": self.settings.oidc_client_id,
                "code": code,
                "redirect_uri": f"{self.settings.public_origin}/api/auth/callback",
                "code_verifier": attempt.verifier,
            })
            response.raise_for_status()
            id_token = response.json()["id_token"]
            keys_response = await client.get(f"{endpoint}/certs")
            keys_response.raise_for_status()
        header = jwt.get_unverified_header(id_token)
        keys = keys_response.json()["keys"]
        key_data = next((key for key in keys if key.get("kid") == header.get("kid")), None)
        if key_data is None or header.get("alg") != "RS256":
            raise LoginError("no_autorizado", "Clave de identidad no reconocida")
            raise ValueError("Clave de identidad no reconocida")
        claims = jwt.decode(
            id_token, PyJWK.from_dict(key_data).key, algorithms=["RS256"],
            audience=self.settings.oidc_client_id, issuer=self.settings.oidc_issuer,
            options={"require": ["exp", "iat", "sub", "iss", "aud", "nonce"]},
        )
        if not secrets.compare_digest(claims["nonce"], attempt.nonce):
            raise LoginError("no_autorizado", "Nonce de identidad inválido")
            raise ValueError("Nonce de identidad inválido")
        subject = claims["sub"]
        groups = claims.get("groups", [])
        if not isinstance(subject, str) or not isinstance(groups, list) or not all(
            isinstance(group, str) for group in groups
        ):
            raise LoginError("no_autorizado", "Identidad o grupos inválidos")
        roles = {GROUP_ROLES[group] for group in groups if group in GROUP_ROLES}
        if len(roles) != 1:
            raise LoginError("sin_rol", "Usuario sin un rol único")
        role = roles.pop()
        empresas = self.assignments.scope(subject, role)
        if not empresas:
            raise LoginError("sin_unidad", "Usuario sin unidades asignadas para su rol")
        username = claims.get("preferred_username", subject)
        if not isinstance(username, str):
            raise LoginError("no_autorizado", "Nombre de usuario inválido")
        buses = frozenset(bus for empresa in empresas for bus in empresa.buses)
        principal = Principal(subject, username, role, buses, empresas)
            raise ValueError("Identidad o grupos inválidos")
        roles = {GROUP_ROLES[group] for group in groups if group in GROUP_ROLES}
        if len(roles) != 1 or subject not in self.assignments or not self.assignments[subject]:
            raise ValueError("Usuario sin un rol único o sin unidades asignadas")
        username = claims.get("preferred_username", subject)
        if not isinstance(username, str):
            raise ValueError("Nombre de usuario inválido")
        principal = Principal(subject, username, roles.pop(), frozenset(self.assignments[subject]))
        token = secrets.token_urlsafe(32)
        expires_at = min(time.time() + self.settings.session_lifetime_s, float(claims["exp"]))
        self.sessions[token] = Session(principal, expires_at)
        logger.info("Sesión iniciada para subject=%s rol=%s", subject, principal.role)
        return token

    def session(self, token: str | None) -> Session | None:
        self._prune()
        return self.sessions.get(token) if token else None

    def logout(self, token: str | None) -> None:
        if token:
            session = self.sessions.pop(token, None)
            if session:
                logger.info("Sesión cerrada para subject=%s", session.principal.subject)
