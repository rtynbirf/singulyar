"""Общая обвязка runtime: хеш-цепочка журналов (один узор с consent/trust/fidelity)."""
from core.canonical import canonical, sha256_hex


class HashChain:
    """Append-only журнал с хеш-цепочкой целостности. Подделку задним числом видно."""

    def __init__(self):
        self.entries: list[dict] = []

    def append(self, kind: str, details: dict, at: str) -> dict:
        prev = self.entries[-1]["hash"] if self.entries else "0" * 64
        entry = {"kind": kind, "details": details, "at": at, "prev": prev}
        entry["hash"] = sha256_hex(canonical(entry))
        self.entries.append(entry)
        return entry

    def ok(self) -> bool:
        prev = "0" * 64
        for e in self.entries:
            body = {k: v for k, v in e.items() if k != "hash"}
            if e["prev"] != prev or sha256_hex(canonical(body)) != e["hash"]:
                return False
            prev = e["hash"]
        return True
