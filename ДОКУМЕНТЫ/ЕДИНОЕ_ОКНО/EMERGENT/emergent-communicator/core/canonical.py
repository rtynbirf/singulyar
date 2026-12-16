import base64, hashlib, json


def canonical(obj) -> bytes:
    """Детерминированная сериализация для подписи (JSON с отсортированными ключами, без пробелов)."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def b64e(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def b64d(s: str) -> bytes:
    return base64.b64decode(s.encode("ascii"), validate=True)


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()
