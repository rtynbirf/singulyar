"""SUCP Gate 2 — независимая Python-реализация identity-контракта (аккаунт → устройство).

Контракт: GATE-2.md. Каноническая сериализация — тот же JCS-подмножество из sucp.py
(одна каноническая форма на весь протокол). Криптография: Ed25519 по RFC 8032
(чистый Python, ноль внешних зависимостей — принцип пары Gate 1).

Спецификация вывода (зафиксирована векторами test-vectors-gate2.json):
  account_id    = hex( sha256("sucp-gate2-id-v1" || canonical(account_public_jwk))[:16] )  # 128 бит, 32 hex
  device_id     = b64url( sha256("sucp-gate2-id-v1" || canonical(device_jwk_pair))[:16] )   # 22 символа [A-Za-z0-9_-]
  fingerprint   = hex( sha256("sucp-gate2-fp-v1" || canonical({account_id, device_id, device_public_keys})) )  # 64 hex
  sas           = str( int(sha256("sucp-gate2-sas-v1" || canonical(sorted([fp_a, fp_b])))[:12]) mod 10^30 ).zfill(30)
                  # 96 бит, порядок сторон не влияет; в UI — 6 групп по 5 цифр
Сертификат устройства подписан РУТОВЫМ ключом аккаунта (Ed25519, детерминированный).
Манифест подписан тем же ключом; epoch только растёт; status: active|revoked.
"""
from __future__ import annotations

import base64
import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

from sucp import canonical_json  # одна каноническая форма на протокол

# ---------- Ed25519 (RFC 8032), чистый Python ----------

_P = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _P - 2, _P)) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _inv(x: int) -> int:
    return pow(x, _P - 2, _P)


def _xrecover(y: int) -> int:
    xx = (y * y - 1) * _inv(_D * y * y + 1)
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if x % 2 != 0:
        x = _P - x
    return x


_By = (4 * _inv(5)) % _P
_Bx = _xrecover(_By)
_B = [_Bx % _P, _By % _P, 1, (_Bx * _By) % _P]  # базовая точка, расширенные координаты
_IDENT = [0, 1, 1, 0]


def _edwards_add(P_: List[int], Q_: List[int]) -> List[int]:
    x1, y1, z1, t1 = P_
    x2, y2, z2, t2 = Q_
    a = (y1 - x1) * (y2 - x2) % _P
    b = (y1 + x1) * (y2 + x2) % _P
    c = t1 * 2 * _D * t2 % _P
    d = z1 * 2 * z2 % _P
    e = b - a
    f = d - c
    g = d + c
    h = b + a
    return [(e * f) % _P, (g * h) % _P, (f * g) % _P, (e * h) % _P]


def _scalarmult(P_: List[int], e: int) -> List[int]:
    Q_ = _IDENT
    while e > 0:
        if e & 1:
            Q_ = _edwards_add(Q_, P_)
        P_ = _edwards_add(P_, P_)
        e >>= 1
    return Q_


def _point_compress(P_: List[int]) -> bytes:
    x, y, z, _t = P_
    zi = _inv(z)
    x = x * zi % _P
    y = y * zi % _P
    return int.to_bytes(y | ((x & 1) << 255), 32, "little")


def _point_decompress(s: bytes) -> Optional[List[int]]:
    if len(s) != 32:
        return None
    y = int.from_bytes(s, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    if y >= _P:
        return None
    xx = (y * y - 1) * _inv(_D * y * y + 1) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if x % 2 != sign:
        x = _P - x
    return [x, y, 1, (x * y) % _P]


def _secret_expand(seed: bytes) -> Tuple[int, bytes]:
    h = hashlib.sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= (1 << 254)
    return a, h[32:]


def ed25519_public(seed: bytes) -> bytes:
    a, _ = _secret_expand(seed)
    return _point_compress(_scalarmult(_B, a))


def ed25519_sign(seed: bytes, msg: bytes) -> bytes:
    a, prefix = _secret_expand(seed)
    A = _point_compress(_scalarmult(_B, a))
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _L
    R = _point_compress(_scalarmult(_B, r))
    h = int.from_bytes(hashlib.sha512(R + A + msg).digest(), "little") % _L
    s = (r + h * a) % _L
    return R + int.to_bytes(s, 32, "little")


def ed25519_verify(pub: bytes, msg: bytes, sig: bytes) -> bool:
    if len(sig) != 64 or len(pub) != 32:
        return False
    A = _point_decompress(pub)
    if A is None:
        return False
    Rs = sig[:32]
    R = _point_decompress(Rs)
    if R is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _L:
        return False
    h = int.from_bytes(hashlib.sha512(Rs + pub + msg).digest(), "little") % _L
    left = _scalarmult(_B, s)
    right = _edwards_add(R, _scalarmult(A, h))
    return _point_compress(left) == _point_compress(right)


# ---------- кодировки ----------

def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def unb64url(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def b64_raw(b: bytes) -> str:
    return base64.b64encode(b).decode().rstrip("=")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _jwk_ed25519(pub: bytes) -> Dict[str, str]:
    return {"kty": "OKP", "crv": "Ed25519", "x": b64url(pub)}


# ---------- Gate 2: аккаунт, устройство, сертификат, манифест ----------

ID_DOMAIN = "sucp-gate2-id-v1"
FP_DOMAIN = "sucp-gate2-fp-v1"
SAS_DOMAIN = "sucp-gate2-sas-v1"

PACKAGE_FIELDS = {"v", "kind", "account", "device", "certificate", "manifest", "fingerprint"}
ACCOUNT_FIELDS = {"account_id", "account_public_key"}
DEVICE_FIELDS = {"device_id", "device_public_keys"}
DEVICE_KEYS_FIELDS = {"signing", "ecdh"}


class Account:
    def __init__(self, seed: bytes) -> None:
        self.seed = seed
        self.public = ed25519_public(seed)
        self.public_jwk = _jwk_ed25519(self.public)
        self.account_id = sha256_hex((ID_DOMAIN + canonical_json(self.public_jwk)).encode())[:32]

    def sign(self, payload: Dict[str, Any]) -> str:
        return b64url(ed25519_sign(self.seed, canonical_json(payload).encode()))


class Device:
    """Устройство: ключ подписи Ed25519 + ключ ECDH P-256 (JWK-представление)."""

    def __init__(self, seed: bytes) -> None:
        self.seed = seed
        self.signing_pub = ed25519_public(seed)
        self.signing_jwk = _jwk_ed25519(self.signing_pub)
        # P-256 ECDH: детерминированный вывод из seed (для векторов ключ не используется криптографически)
        d = hashlib.sha512(b"sucp-gate2-ecdh" + seed).digest()
        self.ecdh_jwk = {"kty": "EC", "crv": "P-256", "x": b64url(d[:32]), "y": b64url(d[32:64])}
        self.public_keys = {"signing": self.signing_jwk, "ecdh": self.ecdh_jwk}
        self.device_id = b64url(
            hashlib.sha256((ID_DOMAIN + canonical_json(self.public_keys)).encode()).digest()[:16]
        )


def fingerprint(account_id: str, device: Device) -> str:
    basis = {"account_id": account_id, "device_id": device.device_id, "device_public_keys": device.public_keys}
    return sha256_hex((FP_DOMAIN + canonical_json(basis)).encode())


def issue_certificate(account: Account, device: Device, epoch: int) -> Dict[str, Any]:
    payload = {
        "v": 2,
        "kind": "device-certificate",
        "account_id": account.account_id,
        "account_public_key": account.public_jwk,
        "device_id": device.device_id,
        "device_public_keys": device.public_keys,
        "epoch": epoch,
    }
    return {"payload": payload, "signature": account.sign(payload)}


def issue_manifest(account: Account, devices: List[Tuple[str, str]], epoch: int) -> Dict[str, Any]:
    payload = {
        "v": 2,
        "kind": "device-manifest",
        "account_id": account.account_id,
        "epoch": epoch,
        "devices": [{"device_id": d, "status": s} for d, s in sorted(devices)],
    }
    return {"payload": payload, "signature": account.sign(payload)}


def build_package(account: Account, device: Device, certificate: Dict[str, Any],
                  manifest: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "v": 2,
        "kind": "device-package",
        "account": {"account_id": account.account_id, "account_public_key": account.public_jwk},
        "device": {"device_id": device.device_id, "device_public_keys": device.public_keys},
        "certificate": certificate,
        "manifest": manifest,
        "fingerprint": fingerprint(account.account_id, device),
    }


def sas(fp_a: str, fp_b: str) -> str:
    basis = sorted([fp_a, fp_b])
    digest = hashlib.sha256((SAS_DOMAIN + canonical_json(basis)).encode()).digest()
    value = int.from_bytes(digest[:12], "big") % 10 ** 30  # 96 бит всегда < 10^30
    return str(value).zfill(30)


def sas_groups(s: str) -> str:
    return " ".join(s[i:i + 5] for i in range(0, 30, 5))


def qr_payload(package: Dict[str, Any]) -> str:
    """QR-данные: канонический JSON всего пакета. Переносится по любому каналу."""
    return canonical_json(package)


# ---------- верификатор (fail-closed, порядок отказов зафиксирован) ----------

class VerifyState:
    """Реестр принятых пакетов: максимум виденного epoch на аккаунт + принятые подписи манифестов."""

    def __init__(self) -> None:
        self.epoch_seen: Dict[str, int] = {}
        self.manifest_seen: Dict[str, int] = {}  # signature -> epoch на момент приёма


def _bad(reason: str) -> Tuple[bool, str]:
    return (False, reason)


def verify_package(pkg: Any, state: Optional[VerifyState] = None) -> Tuple[bool, str]:
    """Полная цепочка: форма → привязка ключей → подписи аккаунта → манифест/epoch → отзыв → отпечаток."""
    if state is None:
        state = VerifyState()
    if not isinstance(pkg, dict):
        return _bad("REJECT_NOT_OBJECT")
    unknown = set(pkg.keys()) - PACKAGE_FIELDS
    if unknown:
        return _bad("REJECT_UNKNOWN_FIELD")
    for k in PACKAGE_FIELDS:
        if k not in pkg:
            return _bad("REJECT_MISSING_FIELD")
    if pkg["v"] != 2:
        return _bad("REJECT_FAIL_CLOSED_VERSION")
    if pkg["kind"] != "device-package":
        return _bad("REJECT_KIND")

    acc = pkg["account"]
    dev = pkg["device"]
    for obj, fields in ((acc, ACCOUNT_FIELDS), (dev, DEVICE_FIELDS)):
        if not isinstance(obj, dict):
            return _bad("REJECT_TYPE")
        if set(obj.keys()) != fields:
            return _bad("REJECT_MISSING_FIELD" if fields - set(obj.keys()) else "REJECT_UNKNOWN_FIELD")
    account_id = acc["account_id"]
    if not isinstance(account_id, str) or len(account_id) != 32:
        return _bad("REJECT_VALUE")
    try:
        int(account_id, 16)
    except ValueError:
        return _bad("REJECT_PATTERN")
    apub = acc["account_public_key"]
    if not isinstance(apub, dict) or apub.get("kty") != "OKP" or apub.get("crv") != "Ed25519" or not isinstance(apub.get("x"), str):
        return _bad("REJECT_VALUE")
    device_id = dev["device_id"]
    if not isinstance(device_id, str) or not (8 <= len(device_id) <= 128) or not device_id.isascii() or not all(c.isalnum() or c in "-_" for c in device_id):
        return _bad("REJECT_VALUE")
    dpk = dev["device_public_keys"]
    if not isinstance(dpk, dict) or set(dpk.keys()) != DEVICE_KEYS_FIELDS:
        return _bad("REJECT_MISSING_FIELD" if not isinstance(dpk, dict) else "REJECT_UNKNOWN_FIELD")
    if not isinstance(dpk.get("ecdh"), dict) or dpk["ecdh"].get("kty") != "EC" or dpk["ecdh"].get("crv") != "P-256":
        return _bad("REJECT_VALUE")
    if not isinstance(dpk.get("signing"), dict) or dpk["signing"].get("kty") != "OKP" or dpk["signing"].get("crv") != "Ed25519":
        return _bad("REJECT_VALUE")

    cert = pkg["certificate"]
    man = pkg["manifest"]
    for obj in (cert, man):
        if not isinstance(obj, dict) or set(obj.keys()) != {"payload", "signature"}:
            return _bad("REJECT_MISSING_FIELD")
        if not isinstance(obj.get("payload"), dict) or not isinstance(obj.get("signature"), str):
            return _bad("REJECT_TYPE")

    # сертификат: привязка ключей, потом подпись
    cp = cert["payload"]
    if cp.get("v") != 2 or cp.get("kind") != "device-certificate":
        return _bad("REJECT_KIND")
    if cp.get("account_id") != account_id:
        return _bad("REJECT_ACCOUNT_MISMATCH")
    if cp.get("account_public_key") != apub:
        return _bad("REJECT_KEY_SUBSTITUTION")
    if cp.get("device_id") != device_id or cp.get("device_public_keys") != dpk:
        return _bad("REJECT_KEY_SUBSTITUTION")
    cepoch = cp.get("epoch")
    if not isinstance(cepoch, int) or isinstance(cepoch, bool) or cepoch < 0:
        return _bad("REJECT_VALUE")
    if not _ed25519_verify_jwk(apub, cp, cert["signature"]):
        return _bad("REJECT_WRONG_SIGNER")

    # манифест: подпись аккаунта, epoch, статус устройства
    mp = man["payload"]
    if mp.get("v") != 2 or mp.get("kind") != "device-manifest":
        return _bad("REJECT_KIND")
    if mp.get("account_id") != account_id:
        return _bad("REJECT_ACCOUNT_MISMATCH")
    mepoch = mp.get("epoch")
    if not isinstance(mepoch, int) or isinstance(mepoch, bool) or mepoch < 0:
        return _bad("REJECT_VALUE")
    devices = mp.get("devices")
    if not isinstance(devices, list):
        return _bad("REJECT_TYPE")
    for d in devices:
        if not isinstance(d, dict) or set(d.keys()) != {"device_id", "status"}:
            return _bad("REJECT_MISSING_FIELD")
        if not isinstance(d.get("device_id"), str) or d.get("status") not in ("active", "revoked"):
            return _bad("REJECT_VALUE")
    if [d["device_id"] for d in devices] != sorted(d["device_id"] for d in devices):
        return _bad("REJECT_VALUE")  # устройства отсортированы — канонический порядок
    if not _ed25519_verify_jwk(apub, mp, man["signature"]):
        return _bad("REJECT_WRONG_SIGNER")
    if mepoch < cepoch:
        return _bad("REJECT_STALE_EPOCH")

    entry = next((d for d in devices if d["device_id"] == device_id), None)
    if entry is None:
        return _bad("REJECT_DEVICE_UNKNOWN")
    if entry["status"] != "active":
        return _bad("REJECT_REVOKED_DEVICE")

    # реестр: stale и replay различаются по причине
    seen_epoch = state.epoch_seen.get(account_id)
    seen_sig_epoch = state.manifest_seen.get(man["signature"])
    if seen_sig_epoch is not None and seen_epoch is not None and seen_epoch > mepoch:
        return _bad("REJECT_REPLAY")
    if seen_epoch is not None:
        if mepoch < seen_epoch:
            return _bad("REJECT_STALE_EPOCH")
        dup = seen_sig_epoch is not None
    else:
        dup = False

    fp = pkg["fingerprint"]
    if not isinstance(fp, str) or len(fp) != 64:
        return _bad("REJECT_VALUE")
    if fp != fingerprint(account_id, _DeviceRef(dpk, device_id)):
        return _bad("REJECT_FINGERPRINT_MISMATCH")

    state.epoch_seen[account_id] = max(mepoch, seen_epoch or 0)
    state.manifest_seen[man["signature"]] = mepoch
    return (True, "OK" if not dup else "OK_DUPLICATE")


class _DeviceRef:
    """Лёгкая ссылка на устройство для пересчёта отпечатка без приватных ключей."""

    def __init__(self, public_keys: Dict[str, Any], device_id: str) -> None:
        self.public_keys = public_keys
        self.device_id = device_id


def _ed25519_verify_jwk(jwk: Dict[str, str], payload: Dict[str, Any], signature: str) -> bool:
    try:
        pub = unb64url(jwk["x"])
        sig = unb64url(signature)
        return ed25519_verify(pub, canonical_json(payload).encode(), sig)
    except Exception:
        return False


def verify_raw_qr(text: str, state: Optional[VerifyState] = None) -> Tuple[bool, str]:
    """Разбор QR-текста: любая ошибка разбора — честный отказ, не исключение."""
    if state is None:
        state = VerifyState()
    try:
        pkg = json.loads(text)
    except Exception:
        return _bad("REJECT_MALFORMED_JSON")
    return verify_package(pkg, state)
