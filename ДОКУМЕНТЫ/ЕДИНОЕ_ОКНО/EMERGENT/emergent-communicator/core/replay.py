"""Подпись сообщений, защита от повторного воспроизведения и идемпотентная приёмка.

Результаты accept():
  ACCEPTED  — новое сообщение, принято и записано атомарно;
  DUPLICATE — то же сообщение уже принято (идемпотентный ответ, повторной обработки нет);
Отказы (ReplayError): истёк срок, подпись неверна, тот же nonce с другим содержимым (replay),
тот же idempotency_key с другим содержимым (конфликт).
Хранилище — SQLite (память или файл), вставка в транзакции.
"""
import sqlite3
from datetime import datetime, timedelta
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from .canonical import canonical, b64e, b64d, sha256_hex
from .trust import TrustError, _verify

ACCEPTED, DUPLICATE = "ACCEPTED", "DUPLICATE"


class ReplayError(Exception):
    pass


def _ts(s): return datetime.fromisoformat(s.replace("Z", "+00:00"))


def sign_message(msg: dict, priv) -> dict:
    m = {k: v for k, v in msg.items() if k != "signature"}
    m["signature"] = b64e(priv.sign(canonical(m)))
    return m


def verify_message(msg: dict, sender_pub_raw: bytes):
    body = {k: v for k, v in msg.items() if k != "signature"}
    try:
        _verify(sender_pub_raw, msg.get("signature", ""), canonical(body))
    except TrustError as e:
        raise ReplayError(f"подпись сообщения неверна ({e})")


class ReplayGuard:
    def __init__(self, path=":memory:", max_ttl=timedelta(hours=24), skew=timedelta(minutes=5)):
        # check_same_thread=False: транспорт v4.0 принимает конверты в потоке
        # HTTP-сервера (ADR-024); обращения сериализуются транзакциями (референс).
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS seen(sender TEXT, nonce TEXT, idem TEXT, msg_id TEXT, digest TEXT, expires TEXT,"
                        " PRIMARY KEY(sender, nonce), UNIQUE(sender, idem))")
        self.max_ttl, self.skew = max_ttl, skew

    def purge(self, now: datetime):
        self.db.execute("DELETE FROM seen WHERE expires < ?", (now.isoformat(),)); self.db.commit()

    def accept(self, msg: dict, sender_pub_raw: bytes, now: datetime) -> str:
        verify_message(msg, sender_pub_raw)
        captured = _ts(msg["timestamps"]["captured"])
        if captured > now + self.skew:
            raise ReplayError("метка времени из будущего")
        expires = _ts(msg["expires_at"]) if msg.get("expires_at") else captured + self.max_ttl
        expires = min(expires, captured + self.max_ttl)
        if expires <= now:
            raise ReplayError("срок действия сообщения истёк")
        digest = sha256_hex(canonical({k: v for k, v in msg.items() if k != "signature"}))
        s, nonce, idem = msg["sender"], msg["nonce"], msg["idempotency_key"]
        with self.db:   # транзакция
            row = self.db.execute("SELECT msg_id, digest FROM seen WHERE sender=? AND idem=?", (s, idem)).fetchone()
            if row:
                if row[1] == digest:
                    return DUPLICATE
                raise ReplayError("idempotency_key уже использован для другого содержимого")
            if self.db.execute("SELECT 1 FROM seen WHERE sender=? AND nonce=?", (s, nonce)).fetchone():
                raise ReplayError("nonce уже использован (повторное воспроизведение)")
            self.db.execute("INSERT INTO seen VALUES (?,?,?,?,?,?)", (s, nonce, idem, msg["id"], digest, expires.isoformat()))
        return ACCEPTED
