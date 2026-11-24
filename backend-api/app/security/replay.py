"""Protección anti-replay: ventana de tiempo + monotonía de seq + caché de nonces.

Estado en memoria del proceso. Al arrancar, el backend debe sembrar `last_seq` desde la BD
(TODO en app/db/repository.py: load_last_seq_per_bus) para no aceptar replays tras un reinicio.
"""

from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta


class ReplayRejected(Exception):
    def __init__(self, code: str, detail: dict | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail or {}


@dataclass
class _BusState:
    last_seq: int = 0
    nonces: deque[tuple[datetime, str]] = field(default_factory=deque)
    nonce_set: set[str] = field(default_factory=set)


class ReplayGuard:
    def __init__(self, max_skew_s: int = 30) -> None:
        self._window = timedelta(seconds=max_skew_s)
        self._buses: dict[str, _BusState] = {}

    def seed(self, bus_id: str, last_seq: int) -> None:
        self._buses.setdefault(bus_id, _BusState()).last_seq = last_seq

    def check(
        self, bus_id: str, seq: int, timestamp: datetime, nonce: str, now: datetime | None = None
    ) -> None:
        """Lanza ReplayRejected si el mensaje no es fresco o ya fue visto. No modifica estado."""
        now = now or datetime.now(UTC)
        skew = abs((now - timestamp).total_seconds())
        if skew > self._window.total_seconds():
            raise ReplayRejected("fuera_de_ventana", {"skew_s": round(skew, 1)})

        state = self._buses.get(bus_id)
        if state is None:
            return
        if seq <= state.last_seq:
            raise ReplayRejected("replay_seq", {"seq": seq, "last_seq": state.last_seq})
        self._expire(state, now)
        if nonce in state.nonce_set:
            raise ReplayRejected("replay_nonce", {"nonce": nonce})

    def commit(self, bus_id: str, seq: int, nonce: str, now: datetime | None = None) -> None:
        """Avanza el estado SOLO tras verificar firma y persistir el mensaje."""
        now = now or datetime.now(UTC)
        state = self._buses.setdefault(bus_id, _BusState())
        state.last_seq = max(state.last_seq, seq)
        state.nonces.append((now, nonce))
        state.nonce_set.add(nonce)
        self._expire(state, now)

    def _expire(self, state: _BusState, now: datetime) -> None:
        # Los nonces se guardan 2x la ventana: cubre el desfase máximo en ambos sentidos.
        horizon = now - 2 * self._window
        while state.nonces and state.nonces[0][0] < horizon:
            _, old = state.nonces.popleft()
            state.nonce_set.discard(old)
