"""Contador `seq` persistente.

Si se reiniciara en 1 tras un reinicio, el backend rechazaría todo como replay.
"""

import os
from pathlib import Path


class SeqStore:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._value = int(path.read_text()) if path.exists() else 0

    def next(self) -> int:
        self._value += 1
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(str(self._value))
        with tmp.open("rb") as fh:
            os.fsync(fh.fileno())
        os.replace(tmp, self._path)  # escritura atómica: sobrevive a cortes de energía
        return self._value
