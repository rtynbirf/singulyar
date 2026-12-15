"""SUCP 0.1 Gate 2 — identity: независимая Python-реализация identity-контракта.

Контракт (см. GATE-2.md и ARCHITECTURE.md §6 «Gate 2 — identity»):
  1. Account root key: Ed25519, якорь доверия аккаунта (пинится получателем заранее).
  2. Device manifest: подписанный account-ключом документ о устройствах аккаунта,
     хеш-цепочка (previous_manifest_hash), неизменность device-ключей, неотзывность
     revocation. Схема совпадает с живой реализацией LINK 0.7.0
     (СВЯЗЬ/SINGULYAR-LINK-0.7.0/server/sucp/device-manifest.mjs, schema
     "sucp-account-device-manifest" v1) — конформанс доказывает совместимость.
  3. SAS (Short Authentication String): детерминированная человеко-сравнимая строка
     из отпечатков двух аккаунтов и хешей их head-манифестов. Одинаковый ввод —
     одинаковые байты в обеих реализациях.
  4. QR-payload: каноническая строка для канала QR (сравнение байт в байт).
  5. Accept-слой: fail-closed решения REJECT_* — wrong signer / revoked device /
     key substitution / stale manifest / replay / fork.

Ноль внешних зависимостей. Ed25519 — референс-реализация RFC 8032 (§5.1),
корректность доказывается тест-векторами RFC 8032 §7.1 в identity-vectors.json.

Ноль внешних зависимостей. Длины строк — в UTF-16 кодовых единицах (ECMAScript-семантика).
"""
from __future__ import annotations

import hashlib
import json
import os
from typing import Any, Dict, List, Optional, Tuple

MANIFEST_SCHEMA = "sucp-account-device-manifest"
MANIFEST_VERSION = 1

# ---------------------------------------------------------------------------
# Каноническая сериализация (JCS-совместимое подмножество RFC 8785):
# ключи сортируются по UTF-16 code units, массивы сохраняют порядок.
# ---------------------------------------------------------------------------


def _sort_key(key: str) -> Tuple[List[int], str]:
    return (key.encode("utf-16-le", "surrogatepass"), key)


def canonical_json(v: Any) -> str:
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if v != v or v in (float("inf"), float("-inf")):
            raise ValueError("non-finite number is not allowed in canonical JSON")
        if v.is_integer() and abs(v) < 2 ** 53:
            return str(int(v))
        return json.dumps(v, separators=(",", ":"), allow_nan=False)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(canonical_json(x) for x in v) + "]"
    if isinstance(v, dict):
        parts = []
        for k in sorted(v.keys(), key=_sort_key):
            if not isinstance(k, str):
                raise ValueError("object keys must be strings")
            parts.append(json.dumps(k, ensure_ascii=False) + ":" + canonical_json(v[k]))
        return "{" + ",".join(parts) + "}"
    raise ValueError("type is not allowed in canonical JSON: " + type(v).__name__)


def sha256_hex(data: str) -> str:
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Ed25519 — референс-реализация RFC 8032 §5.1 (медленная, но точная).
# ---------------------------------------------------------------------------

_P = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493


def _inv(x: int) -> int:
    return pow(x, _P - 2, _P)


_D = (-121665 * _inv(121666)) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _sha512(m: bytes) -> bytes:
    return hashlib.sha512(m).digest()


def _point_add(P: Tuple[int, int, int, int], Q: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    x1, y1, z1, t1 = P
    x2, y2, z2, t2 = Q
    a = ((y1 - x1) * (y2 - x2)) % _P
    b = ((y1 + x1) * (y2 + x2)) % _P
    c = (t1 * 2 * _D * t2) % _P
    dd = (z1 * 2 * z2) % _P
    e = (b - a) % _P
    f = (dd - c) % _P
    g = (dd + c) % _P
    h = (b + a) % _P
    x3 = (e * f) % _P
    y3 = (g * h) % _P
    z3 = (f * g) % _P
    t3 = (e * h) % _P
    return (x3, y3, z3, t3)


def _point_mul(s: int, P: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    Q = (0, 1, 1, 0)  # нейтральный элемент
    while s > 0:
        if s & 1:
            Q = _point_add(Q, P)
        P = _point_add(P, P)
        s >>= 1
    return Q


def _point_equal(P: Tuple[int, int, int, int], Q: Tuple[int, int, int, int]) -> bool:
    # (X1 * Z2 == X2 * Z1) and (Y1 * Z2 == Y2 * Z1)
    if (P[0] * Q[2] - Q[0] * P[2]) % _P != 0:
        return False
    if (P[1] * Q[2] - Q[1] * P[2]) % _P != 0:
        return False
    return True


def _point_compress(P: Tuple[int, int, int, int]) -> bytes:
    zinv = _inv(P[2])
    x = P[0] * zinv % _P
    y = P[1] * zinv % _P
    return int.to_bytes(y | ((x & 1) << 255), 32, "little")


def _point_decompress(s: bytes) -> Optional[Tuple[int, int, int, int]]:
    if len(s) != 32:
        return None
    y = int.from_bytes(s, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    if y >= _P:
        return None
    x2 = (y * y - 1) * _inv(_D * y * y + 1) % _P
    if x2 == 0:
        if sign:
            return None
        return (0, 1, 1, 0)
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = x * _I % _P
    if (x * x - x2) % _P != 0:
        return None
    if x == 0 and sign:
        return None
    if (x & 1) != sign:
        x = _P - x
    return (x, y, 1, x * y % _P)


def _recover_x(y: int, sign: int) -> Optional[int]:
    if y >= _P:
        return None
    x2 = (y * y - 1) * _inv(_D * y * y + 1) % _P
    if x2 == 0:
        if sign:
            return None
        return 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = x * _I % _P
    if (x * x - x2) % _P != 0:
        return None
    if (x & 1) != sign:
        x = _P - x
    return x


_GY = 4 * _inv(5) % _P
_GX = _recover_x(_GY, 0)
_G = (_GX, _GY, 1, _GX * _GY % _P)


def _secret_expand(secret: bytes) -> Tuple[bytes, int]:
    if len(secret) != 32:
        raise ValueError("Ed25519 seed must be 32 bytes")
    h = _sha512(secret)
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= (1 << 254)
    return h[32:], a


def ed25519_public_key(seed: bytes) -> bytes:
    _, a = _secret_expand(seed)
    return _point_compress(_point_mul(a, _G))


def ed25519_sign(secret: bytes, msg: bytes) -> bytes:
    prefix, a = _secret_expand(secret)
    A = _point_compress(_point_mul(a, _G))
    r = int.from_bytes(_sha512(prefix + msg), "little") % _L
    R = _point_compress(_point_mul(r, _G))
    h = int.from_bytes(_sha512(R + A + msg), "little") % _L
    s = (r + h * a) % _L
    return R + int.to_bytes(s, 32, "little")


def ed25519_verify(public: bytes, msg: bytes, signature: bytes) -> bool:
    if len(public) != 32 or len(signature) != 64:
        return False
    A = _point_decompress(public)
    if not A:
        return False
    R_bytes = signature[:32]
    s = int.from_bytes(signature[32:], "little")
    if s >= _L:
        return False
    R = _point_decompress(R_bytes)
    if not R:
        return False
    h = int.from_bytes(_sha512(R_bytes + public + msg), "little") % _L
    sB = _point_mul(s, _G)
    hA = _point_mul(h, A)
    return _point_equal(sB, _point_add(R, hA))


# ---------------------------------------------------------------------------
# JWK и отпечатки
# ---------------------------------------------------------------------------


def _b64u(data: bytes) -> str:
    import base64

    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64u_decode(s: str) -> bytes:
    import base64

    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def is_ed25519_public_jwk(j: Any) -> bool:
    return (
        isinstance(j, dict)
        and set(j.keys()) <= {"kty", "crv", "x", "kid", "use"}
        and j.get("kty") == "OKP"
        and j.get("crv") == "Ed25519"
        and isinstance(j.get("x"), str)
        and len(_b64u_decode(j["x"])) == 32
    )


def jwk_public_bytes(j: dict) -> bytes:
    return _b64u_decode(j["x"])


def jwk_from_seed(seed: bytes, private: bool = False) -> dict:
    pub = ed25519_public_key(seed)
    j = {"kty": "OKP", "crv": "Ed25519", "x": _b64u(pub)}
    if private:
        j["d"] = _b64u(seed)
    return j


def account_fingerprint(root_pub_jwk: dict) -> str:
    """Отпечаток account root key: sha256 канонической формы публичного JWK."""
    if not is_ed25519_public_jwk(root_pub_jwk):
        raise ValueError("root key must be a public Ed25519 JWK")
    clean = {k: root_pub_jwk[k] for k in ("kty", "crv", "x")}
    return "sha256:" + sha256_hex(canonical_json(clean))


def manifest_digest(manifest: dict) -> str:
    """Хеш манифеста: sha256 канонического JSON полного объекта (с signature)."""
    return "sha256:" + sha256_hex(canonical_json(manifest))


# ---------------------------------------------------------------------------
# Device manifest: создание, подпись, верификация, цепочка
# ---------------------------------------------------------------------------

_DEVICE_ENTRY_FIELDS = {"device_id", "created_at", "revoked_at", "signing_public_key"}


def create_device_entry(device_id: str, seed: bytes, created_at: int) -> dict:
    return {
        "device_id": device_id,
        "created_at": created_at,
        "revoked_at": None,
        "signing_public_key": jwk_from_seed(seed, private=False),
    }


def _int_or_none(v: Any) -> Optional[int]:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and v.is_integer() and abs(v) < 2 ** 53:
        return int(v)
    return None


def _bad(reason: str) -> Tuple[bool, str]:
    return (False, reason)


def verify_manifest_shape(m: Any) -> Tuple[bool, str]:
    """Строгая форма манифеста (без подписи): fail-closed на лишние/недостающие поля."""
    if not isinstance(m, dict):
        return _bad("REJECT_NOT_OBJECT")
    if set(m.keys()) - {"schema", "version", "account_id", "manifest_version", "issued_at",
                         "previous_manifest_hash", "devices", "signature"}:
        return _bad("REJECT_UNKNOWN_FIELD")
    for k in ("schema", "account_id", "manifest_version", "issued_at", "previous_manifest_hash", "devices"):
        if k not in m:
            return _bad("REJECT_MISSING_REQUIRED")
    if m["schema"] != MANIFEST_SCHEMA:
        return _bad("REJECT_FAIL_CLOSED_SCHEMA")
    if m["version"] != MANIFEST_VERSION:
        return _bad("REJECT_FAIL_CLOSED_VERSION")
    if not isinstance(m["account_id"], str) or not m["account_id"]:
        return _bad("REJECT_INVALID_ACCOUNT_ID")
    mv = _int_or_none(m["manifest_version"])
    if mv is None or mv < 1:
        return _bad("REJECT_INVALID_MANIFEST_VERSION")
    ia = _int_or_none(m["issued_at"])
    if ia is None or ia < 0:
        return _bad("REJECT_INVALID_ISSUED_AT")
    pmh = m["previous_manifest_hash"]
    if mv == 1:
        if pmh is not None:
            return _bad("REJECT_INVALID_CHAIN_POINTER")
    elif not isinstance(pmh, str) or not pmh.startswith("sha256:"):
        return _bad("REJECT_INVALID_CHAIN_POINTER")
    if not isinstance(m["devices"], list):
        return _bad("REJECT_INVALID_DEVICES")
    seen = set()
    for d in m["devices"]:
        if not isinstance(d, dict):
            return _bad("REJECT_INVALID_DEVICE_ENTRY")
        if set(d.keys()) != _DEVICE_ENTRY_FIELDS:
            return _bad("REJECT_INVALID_DEVICE_ENTRY")
        if not isinstance(d["device_id"], str) or not d["device_id"]:
            return _bad("REJECT_INVALID_DEVICE_ENTRY")
        if d["device_id"] in seen:
            return _bad("REJECT_DUPLICATE_DEVICE")
        seen.add(d["device_id"])
        ca = _int_or_none(d["created_at"])
        if ca is None or ca < 0:
            return _bad("REJECT_INVALID_DEVICE_ENTRY")
        ra = d["revoked_at"]
        if ra is not None:
            ra = _int_or_none(ra)
            if ra is None or ra < ca:
                return _bad("REJECT_INVALID_REVOCATION")
        if not is_ed25519_public_jwk(d["signing_public_key"]):
            return _bad("REJECT_INVALID_DEVICE_KEY")
    return (True, "OK")


def verify_account_device_manifest(m: Any, root_pub_jwk: dict) -> Tuple[bool, str]:
    """Полная верификация: форма + Ed25519-подпись канонических байт payload account-ключом."""
    shape = verify_manifest_shape(m)
    if not shape[0]:
        return shape
    if not is_ed25519_public_jwk(root_pub_jwk):
        return _bad("REJECT_INVALID_ROOT_KEY")
    if "signature" not in m or not isinstance(m["signature"], str):
        return _bad("REJECT_MISSING_SIGNATURE")
    signature = m["signature"]
    payload = {k: v for k, v in m.items() if k != "signature"}
    try:
        ok = ed25519_verify(jwk_public_bytes(root_pub_jwk), canonical_json(payload).encode("utf-8"),
                            _b64u_decode(signature))
    except Exception:
        return _bad("REJECT_BAD_SIGNATURE_ENCODING")
    if not ok:
        return _bad("REJECT_INVALID_MANIFEST_SIGNATURE")
    return (True, "OK")


def sign_manifest(payload: dict, root_seed: bytes) -> dict:
    """Подпись payload (без signature) root-ключом; возвращает полный манифест."""
    probe = dict(payload)
    probe["signature"] = "probe"
    # форма с фиктивной signature должна пройти (signature — просто строка)
    shape = verify_manifest_shape(probe)
    if not shape[0]:
        raise ValueError("payload violates manifest shape: " + shape[1])
    real = {k: v for k, v in payload.items() if k != "signature"}
    sig = ed25519_sign(root_seed, canonical_json(real).encode("utf-8"))
    out = dict(real)
    out["signature"] = _b64u(sig)
    return out


def validate_transition(previous: dict, nxt: dict) -> Tuple[bool, str]:
    """Семантика перехода цепочки манифестов (fail-closed, зеркально LINK)."""
    if nxt["manifest_version"] != previous["manifest_version"] + 1:
        return _bad("REJECT_VERSION_SKIP")
    if nxt["issued_at"] <= previous["issued_at"]:
        return _bad("REJECT_BACKDATED_MANIFEST")
    if nxt["previous_manifest_hash"] != manifest_digest(previous):
        return _bad("REJECT_CHAIN_MISMATCH")
    prev_by_id = {d["device_id"]: d for d in previous["devices"]}
    for d in nxt["devices"]:
        prior = prev_by_id.get(d["device_id"])
        if prior is None:
            continue
        if canonical_json(prior["signing_public_key"]) != canonical_json(d["signing_public_key"]) \
                or prior["created_at"] != d["created_at"]:
            return _bad("REJECT_KEY_SUBSTITUTION")
        if prior["revoked_at"] is not None and d["revoked_at"] != prior["revoked_at"]:
            return _bad("REJECT_REVOCATION_UNDONE")
        if prior["revoked_at"] is None and d["revoked_at"] is not None and d["revoked_at"] < nxt["issued_at"]:
            return _bad("REJECT_BACKDATED_REVOCATION")
    prev_ids = set(prev_by_id.keys())
    nxt_ids = {d["device_id"] for d in nxt["devices"]}
    if prev_ids - nxt_ids:
        return _bad("REJECT_DEVICE_REMOVED")
    return (True, "OK")


# ---------------------------------------------------------------------------
# Accept-слой клиента: replay / stale / fork / revocation
# ---------------------------------------------------------------------------

REASONS_OK = "OK"


def accept_device_state(manifest: Any, root_pub_jwk: dict, memory: Dict[str, Any]) -> Tuple[bool, str]:
    """Решение клиента о приёме манифеста.

    memory (локальное состояние по account_id):
      known_digests: list[str] — все уже принятые хеши манифестов
      head: Optional[dict] — текущий head-манифест
      head_digest: Optional[str] — хеш head
    Порядок fail-closed: форма → подпись/wrong signer → replay → stale/fork →
    chain pointer → переходы (substitution/backdate/removal) → готово.
    """
    checked = verify_account_device_manifest(manifest, root_pub_jwk)
    if not checked[0]:
        return checked
    known = set(memory.get("known_digests", []))
    digest = manifest_digest(manifest)
    if digest in known:
        return _bad("REJECT_REPLAY")
    head = memory.get("head")
    if head is None:
        if manifest["manifest_version"] != 1:
            return _bad("REJECT_STALE")
    else:
        if manifest["manifest_version"] < head["manifest_version"]:
            return _bad("REJECT_STALE")
        if manifest["manifest_version"] == head["manifest_version"]:
            return _bad("REJECT_FORK")
        chain = validate_transition(head, manifest)
        if not chain[0]:
            return chain
    return (True, REASONS_OK)


def is_device_revoked(head_manifest: dict, device_id: str) -> bool:
    for d in head_manifest["devices"]:
        if d["device_id"] == device_id:
            return d["revoked_at"] is not None
    return False  # неизвестное устройство не считается отозванным (решает верификация подписей)


def validate_history(account_id: str, manifests: List[dict], root_pub_jwk: dict) -> Tuple[bool, str]:
    """Полная проверка цепочки от версии 1 (как LINK validateHistory)."""
    if not manifests:
        return _bad("REJECT_EMPTY_HISTORY")
    for i, m in enumerate(manifests):
        if not isinstance(m, dict) or m.get("account_id") != account_id:
            return _bad("REJECT_ACCOUNT_MISMATCH")
        checked = verify_account_device_manifest(m, root_pub_jwk)
        if not checked[0]:
            return checked
        if i == 0:
            if m["manifest_version"] != 1:
                return _bad("REJECT_HISTORY_NOT_ROOTED")
        else:
            tr = validate_transition(manifests[i - 1], m)
            if not tr[0]:
                return tr
    return (True, REASONS_OK)


# ---------------------------------------------------------------------------
# SAS и QR
# ---------------------------------------------------------------------------

SAS_DOMAIN = "sucp-sas-v1"


def _pair(a: str, b: str) -> List[str]:
    return [a, b] if a <= b else [b, a]


def sas_for_accounts(root_pub_a: dict, head_digest_a: str, root_pub_b: dict, head_digest_b: str) -> str:
    """9-значный SAS (≈29.9 бит) из отпечатков аккаунтов и хешей head-манифестов.

    Сравнение людьми ДОЛЖНО идти вместе с обменом/сверкой манифестов; SAS —
    дополнительная человеческая привязка, не единственное доказательство.
    """
    fp_a = account_fingerprint(root_pub_a)
    fp_b = account_fingerprint(root_pub_b)
    material = canonical_json({
        "v": SAS_DOMAIN,
        "accounts": _pair(fp_a, fp_b),
        "manifests": _pair(head_digest_a, head_digest_b),
    })
    digest = hashlib.sha256(material.encode("utf-8")).digest()
    n = int.from_bytes(digest[:8], "big") % (10 ** 9)
    return str(n).zfill(9)


def qr_payload(account_id: str, manifest_hash: str) -> str:
    """Каноническая строка для QR-канала: сравнение получателем байт в байт."""
    if not isinstance(account_id, str) or not account_id or not isinstance(manifest_hash, str) \
            or not manifest_hash.startswith("sha256:"):
        raise ValueError("qr_payload requires account_id and sha256 manifest hash")
    return "sucp-identity-v1|" + account_id + "|" + manifest_hash


# ---------------------------------------------------------------------------
# Генераторы
# ---------------------------------------------------------------------------


def new_account_seed() -> bytes:
    return os.urandom(32)


def new_device_seed() -> bytes:
    return os.urandom(32)
