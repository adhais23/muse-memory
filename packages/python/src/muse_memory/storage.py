"""Storage adapters.

Mirrors packages/core/src/storage.ts: the engine talks only to the adapter
interface, so the same code runs on a local JSON file and on other backends.

Local adapter: everything in ONE directory (default ~/.muse-memory), one
store.json file, atomic writes (tmp + rename). The store.json format is
identical to the TS adapter (version=1, memories, documents, same JSON
field names) so a store written by the TS engine is readable here and
vice versa.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

from .types import StoreData


def empty_store() -> StoreData:
    return StoreData(version=1, memories=[], documents=[])


class LocalFileAdapter:
    """Local JSON-file adapter (default dir ~/.muse-memory)."""

    def __init__(self, dir: Optional[str | Path] = None):
        self.dir = Path(dir) if dir is not None else Path.home() / ".muse-memory"
        self.file = self.dir / "store.json"

    def load(self) -> StoreData:
        try:
            raw = self.file.read_text(encoding="utf-8")
            data = json.loads(raw)
            if (
                not isinstance(data, dict)
                or data.get("version") != 1
                or not isinstance(data.get("memories"), list)
            ):
                return empty_store()
            if not isinstance(data.get("documents"), list):
                data["documents"] = []
            return StoreData.from_dict(data)
        except (OSError, ValueError):
            return empty_store()

    def save(self, data: StoreData) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_name(f"{self.file.name}.tmp-{os.getpid()}")
        tmp.write_text(
            json.dumps(data.to_dict(), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(tmp, self.file)
