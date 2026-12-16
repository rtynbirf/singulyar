"""Запечатывание сообщения конкретному получателю (ADR-021).

Модель: отправитель генерирует эфемерную пару X25519, вырабатывает общий секрет
с публичным ключом получателя, выводит ключ AES-256-GCM через HKDF-SHA256
(соль = оба публичных ключа, info = метка контекста), шифрует с случайным
nonce и AAD. Распечатка не выдаёт ничего при подмене шифротекста, AAD или
чужом ключе получателя — IntegrityError превращается в SecurityError.

Честные границы:
- НЕ HPKE RFC 9180: собственный формат конверта, совместимость проводов не заявляется;
- нет аутентификации отправителя на этом слое (подпись сообщения — слой replay/
  mls); запечатывание отвечает только на вопрос «читает ли третье лицо»;
- не проходило независимого аудита; ключи получателя хранятся вне модуля
  (управление ключами — незакрытая часть этапа 3.2).
"""
import os
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey, X25519PublicKey)
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

LABEL = b"ehc-hpke-v1"

VERSION = 1


class SecurityError(Exception):
    """Отказ безопасности: подделка, чужой ключ, неизвестный формат. Fail closed."""


def new_enc_keypair():
    """Пара ключей запечатывания (X25519): (priv, pub_raw)."""
    priv = X25519PrivateKey.generate()
    return priv, raw_pub(priv)


def raw_pub(priv_or_pub) -> bytes:
    pub = priv_or_pub.public_key() if hasattr(priv_or_pub, "public_key") else priv_or_pub
    return pub.public_bytes_raw()


def _derive_key(shared: bytes, eph_pub_raw: bytes, rec_pub_raw: bytes, info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32,
                salt=eph_pub_raw + rec_pub_raw,
                info=LABEL + b"|" + info).derive(shared)


def seal(recipient_pub_raw: bytes, plaintext: bytes, aad: bytes = b"",
         info: bytes = b"") -> dict:
    """Запечатать plaintext получателю. Возвращает конверт (JSON-сериализуемый)."""
    if not isinstance(recipient_pub_raw, (bytes, bytearray)) or len(recipient_pub_raw) != 32:
        raise SecurityError("публичный ключ получателя должен быть 32 байта X25519")
    if not plaintext:
        raise SecurityError("пустой plaintext запечатывать нечего — честный отказ")
    eph = X25519PrivateKey.generate()
    eph_pub = raw_pub(eph)
    shared = eph.exchange(X25519PublicKey.from_public_bytes(bytes(recipient_pub_raw)))
    key = _derive_key(shared, eph_pub, bytes(recipient_pub_raw), info)
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, bytes(plaintext), aad)
    import base64
    b64 = lambda b: base64.b64encode(b).decode("ascii")
    return {"v": VERSION, "eph": b64(eph_pub), "nonce": b64(nonce), "ct": b64(ct)}


def open_sealed(envelope: dict, recipient_priv, aad: bytes = b"",
                info: bytes = b"") -> bytes:
    """Распечатать конверт. Любая подделка = SecurityError (не молчаливый мусор)."""
    import base64
    b64d = lambda s: base64.b64decode(s.encode("ascii"), validate=True)
    try:
        if not isinstance(envelope, dict) or envelope.get("v") != VERSION:
            raise SecurityError("неизвестная версия конверта")
        eph_pub = b64d(envelope["eph"])
        nonce = b64d(envelope["nonce"])
        ct = b64d(envelope["ct"])
        if len(eph_pub) != 32 or len(nonce) != 12:
            raise SecurityError("некорректная длина эфемерного ключа или nonce")
        rec_pub = raw_pub(recipient_priv)
        shared = recipient_priv.exchange(X25519PublicKey.from_public_bytes(eph_pub))
        key = _derive_key(shared, eph_pub, rec_pub, info)
        return AESGCM(key).decrypt(nonce, ct, aad)
    except SecurityError:
        raise
    except Exception as e:                       # InvalidTag, KeyError, TypeError…
        raise SecurityError(f"распечатка не удалась: {type(e).__name__}") from e
