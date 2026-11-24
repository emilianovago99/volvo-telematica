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


@dataclass(frozen=True)
class Principal:
    subject: str
    username: str
    role: Role
    buses: frozenset[str]


@dataclass(frozen=True)
class Session:
    principal: Principal
    expires_at: float


@dataclass(frozen=True)
class LoginAttempt:
    verifier: str
    nonce: str
    expires_at: float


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
            raise ValueError("Clave de identidad no reconocida")
        claims = jwt.decode(
            id_token, PyJWK.from_dict(key_data).key, algorithms=["RS256"],
            audience=self.settings.oidc_client_id, issuer=self.settings.oidc_issuer,
            options={"require": ["exp", "iat", "sub", "iss", "aud", "nonce"]},
        )
        if not secrets.compare_digest(claims["nonce"], attempt.nonce):
            raise ValueError("Nonce de identidad inválido")
        subject = claims["sub"]
        groups = claims.get("groups", [])
        if not isinstance(subject, str) or not isinstance(groups, list) or not all(
            isinstance(group, str) for group in groups
        ):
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
