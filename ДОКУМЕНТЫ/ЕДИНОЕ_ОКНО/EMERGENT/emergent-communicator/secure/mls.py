"""Групповые разговоры с эпохами в духе MLS (ADR-021) — упрощённая модель.

Что реализовано:
- состав группы (roster) с ключами подписи (Ed25519) и запечатывания (X25519);
- ключ приложения эпохи: HKDF-SHA256 из секрета эпохи; AEAD AES-256-GCM;
- каждое приложение подписывается автором (Ed25519) и шифруется ключом эпохи;
- смена состава / обновление энтропии → НОВАЯ ЭПОХА: секрет выводится из старого
  секрета и свежего вклада, запечатывается каждому участнику нового состава
  (welcome, O(n)); групповая привязка конверта — внутри подписанного тела,
  AAD запечатывания пуст (состав при входе ещё неизвестен);
- приём fail closed: отправитель в составе, подпись верна, эпоха текущая,
  повтор (sender, epoch, seq) невозможен; состав меняется только подписанным
  решением существующего участника; автор решения не может выпасть из нового
  состава; заявленному изменению (add/remove/rotate) должен соответствовать
  фактический состав;
- журнал группы с хеш-цепочкой: содержания сообщений в журнал НЕ пишутся
  (только метаданные: отправитель, эпоха, номер, длина шифротекста).

Честные границы (не заявлять больше, чем есть):
- НЕ RFC 9420: нет TreeKEM/ratchet-дерева, нет post-compromise security,
  распределение ключей эпохи линейное (welcome каждому участнику, O(n));
- удалённый участник сохраняет доступ к СТАРЫМ сообщениям, которые успел
  получить; ключи новых эпох ему не достаются (welcome ему не запечатывается);
- стирание секретов — перезапись bytearray: Python не гарантирует отсутствие
  копий; гарантий стирания из памяти не заявляем;
- реализация не проходила независимый аудит; не заявляется совместимость
  с MLS-библиотеками на уровне проводов.
"""
import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone

from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey, Ed25519PublicKey)

from core.canonical import canonical, b64e, b64d
from runtime.harness import HashChain
from . import hpke

VERSION = 1
APP_LABEL = b"ehc-mls-v1|app"
ROTATE_LABEL = b"ehc-mls-v1|rotate"


class SecurityViolation(Exception):
    """Отказ безопасности группового канала. Fail closed."""


def new_sign_keypair():
    """Пара ключей подписи участника (Ed25519): (priv, pub_raw)."""
    priv = Ed25519PrivateKey.generate()
    return priv, priv.public_key().public_bytes_raw()


@dataclass(frozen=True)
class Member:
    id: str
    sign_pub: bytes          # Ed25519 (проверка авторства)
    enc_pub: bytes           # X25519 (запечатывание welcome)


def _sign(priv, obj: dict) -> str:
    return b64e(priv.sign(canonical(obj)))


def _verify(pub_raw: bytes, sig: str, obj: dict) -> None:
    try:
        Ed25519PublicKey.from_public_bytes(pub_raw).verify(b64d(sig), canonical(obj))
    except Exception as e:
        raise SecurityViolation(f"подпись не прошла проверку: {type(e).__name__}") from e


def _member_row(m: Member) -> dict:
    return {"id": m.id, "sign_pub": b64e(m.sign_pub), "enc_pub": b64e(m.enc_pub)}


def _member_from_row(row: dict) -> Member:
    return Member(row["id"], b64d(row["sign_pub"]), b64d(row["enc_pub"]))


def _hkdf(ikm: bytes, salt: bytes, info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(ikm)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _wipe(secret: bytearray) -> None:
    """Стирание наилучшим образом: перезапись нулями (гарантий из памяти нет — честно)."""
    for i in range(len(secret)):
        secret[i] = 0


class MLSGroup:
    """Взгляд ОДНОГО участника на групповой разговор (roster + секрет текущей эпохи)."""

    def __init__(self, group_id: str, creator: Member):
        if not group_id or not creator.id:
            raise SecurityViolation("group_id и участник обязательны")
        self.group_id = group_id
        self.epoch = 0
        self.roster: dict[str, Member] = {creator.id: creator}
        self._secret = bytearray(os.urandom(32))
        self._seen: set[tuple] = set()          # (sender, epoch, seq)
        self._seq = 0                            # исходящий номер этого взгляда
        self.journal = HashChain()
        self.journal.append("create", {"group_id": group_id, "creator": creator.id}, _now())

    # ------------------------------------------------------------- ключ эпохи
    def _app_key(self) -> bytes:
        return _hkdf(bytes(self._secret), self.group_id.encode("utf-8"),
                     APP_LABEL + b"|" + str(self.epoch).encode("ascii"))

    # ------------------------------------------------------------- отправка
    def send(self, sender_id: str, sender_sign_priv, plaintext: bytes,
             aad: bytes = b"") -> dict:
        if sender_id not in self.roster:
            raise SecurityViolation(f"«{sender_id}» не в составе группы — отправка запрещена")
        if not plaintext:
            raise SecurityViolation("пустое сообщение отправлять нечего")
        self._seq += 1
        body = {"kind": "app", "v": VERSION, "group_id": self.group_id,
                "epoch": self.epoch, "sender": sender_id, "seq": self._seq}
        nonce = os.urandom(12)
        ct = AESGCM(self._app_key()).encrypt(nonce, bytes(plaintext), aad)
        body["nonce"] = b64e(nonce)
        body["ct"] = b64e(ct)
        body["sig"] = _sign(sender_sign_priv, body)
        self.journal.append("send", {"sender": sender_id, "epoch": self.epoch,
                                     "seq": self._seq, "ct_len": len(ct)}, _now())
        return body

    # ------------------------------------------------------------- приём
    def receive(self, envelope: dict, aad: bytes = b"") -> bytes:
        if not isinstance(envelope, dict) or envelope.get("kind") != "app" \
                or envelope.get("v") != VERSION:
            raise SecurityViolation("неизвестный формат сообщения")
        if envelope.get("group_id") != self.group_id:
            raise SecurityViolation("сообщение из другой группы")
        if envelope.get("epoch") != self.epoch:
            if envelope.get("epoch", 0) < self.epoch:
                raise SecurityViolation("сообщение из старой эпохи — ключ стёрт (fail closed)")
            raise SecurityViolation("сообщение из неизвестной будущей эпохи — сначала apply_update")
        sender = envelope.get("sender")
        member = self.roster.get(sender)
        if member is None:
            raise SecurityViolation(f"«{sender}» не в составе группы — приём запрещён")
        _verify(member.sign_pub, envelope.get("sig", ""),
                {k: v for k, v in envelope.items() if k != "sig"})
        key_tuple = (sender, envelope["epoch"], envelope["seq"])
        if key_tuple in self._seen:
            raise SecurityViolation("повтор сообщения (replay) — приём запрещён")
        try:
            pt = AESGCM(self._app_key()).decrypt(b64d(envelope["nonce"]),
                                                 b64d(envelope["ct"]), aad)
        except Exception as e:
            raise SecurityViolation(f"расшифровка не удалась: {type(e).__name__}") from e
        self._seen.add(key_tuple)
        self.journal.append("receive", {"sender": sender, "epoch": envelope["epoch"],
                                        "seq": envelope["seq"],
                                        "ct_len": len(envelope["ct"])}, _now())
        return pt

    # ------------------------------------------------------------- смена эпохи
    def _commit(self, actor_id: str, actor_sign_priv, change: dict,
                new_roster: dict[str, Member]) -> list[dict]:
        """Новая эпоха: секрет из старого + свежий вклад; welcome каждому в новом составе.
        Старый секрет стирается. Возвращает запечатанные update-конверты."""
        if actor_id not in self.roster:
            raise SecurityViolation("менять состав может только участник группы")
        contribution = os.urandom(32)
        new_secret = _hkdf(bytes(self._secret) + contribution,
                           ROTATE_LABEL + b"|" + self.group_id.encode("utf-8"),
                           str(self.epoch + 1).encode("ascii"))
        payload = {"group_id": self.group_id, "epoch": self.epoch + 1,
                   "by": actor_id, "change": change,
                   "roster": [_member_row(m) for m in sorted(new_roster.values(),
                                                             key=lambda m: m.id)],
                   "secret": b64e(new_secret)}
        payload["sig"] = _sign(actor_sign_priv, payload)
        envelopes = []
        for m in new_roster.values():
            envelopes.append(hpke.seal(m.enc_pub, canonical(payload)))
        _wipe(self._secret)
        self._secret = bytearray(new_secret)
        self.epoch += 1
        self.roster = dict(new_roster)
        self._seen.clear()                        # номера повторов живут в пределах эпохи
        self.journal.append(change["kind"], {"actor": actor_id, "epoch": self.epoch,
                                             "roster": sorted(self.roster)}, _now())
        return envelopes

    def add_member(self, member: Member, actor_id: str, actor_sign_priv) -> list[dict]:
        if member.id in self.roster:
            raise SecurityViolation(f"«{member.id}» уже в составе")
        return self._commit(actor_id, actor_sign_priv,
                            {"kind": "add", "member": member.id},
                            {**self.roster, member.id: member})

    def remove_member(self, member_id: str, actor_id: str, actor_sign_priv) -> list[dict]:
        if member_id not in self.roster:
            raise SecurityViolation(f"«{member_id}» не в составе")
        if member_id == actor_id:
            raise SecurityViolation("выход из группы здесь не реализован (честная граница)")
        new_roster = {k: v for k, v in self.roster.items() if k != member_id}
        return self._commit(actor_id, actor_sign_priv,
                            {"kind": "remove", "member": member_id}, new_roster)

    def rotate(self, actor_id: str, actor_sign_priv) -> list[dict]:
        """Обновление энтропии без смены состава (гигиена ключей)."""
        return self._commit(actor_id, actor_sign_priv, {"kind": "rotate"},
                            dict(self.roster))

    # ------------------------------------------------------------- приём решения
    def apply_update(self, envelope: dict, my_enc_priv) -> None:
        self._apply(envelope, my_enc_priv, fresh=False)

    @classmethod
    def join(cls, envelope: dict, my_enc_priv) -> "MLSGroup":
        """Вход нового участника: первый welcome определяет состав, группу и секрет эпохи."""
        probe = cls.__new__(cls)
        probe.group_id = ""
        probe.epoch = 0
        probe.roster = {}
        probe._secret = bytearray(32)
        probe._seen = set()
        probe._seq = 0
        probe.journal = HashChain()
        probe._apply(envelope, my_enc_priv, fresh=True)
        return probe

    def _apply(self, envelope: dict, my_enc_priv, *, fresh: bool) -> None:
        try:
            pt = hpke.open_sealed(envelope, my_enc_priv)
        except hpke.SecurityError as e:
            raise SecurityViolation(f"welcome не распечатан: {e}") from e
        payload = json.loads(pt.decode("utf-8"))
        if not fresh and payload.get("group_id") != self.group_id:
            raise SecurityViolation("update из другой группы")
        if fresh:
            if not payload.get("group_id"):
                raise SecurityViolation("welcome без идентификатора группы — отказ")
            self.group_id = payload["group_id"]
        new_roster_rows = payload.get("roster") or []
        if not new_roster_rows:
            raise SecurityViolation("update без состава")
        # подпись автора решения: для существующего взгляда — по ТЕКУЩЕМУ составу;
        # для входящего — по составу из самого welcome (доверие = запечатано моему ключу)
        by = payload.get("by")
        sig_body = {k: v for k, v in payload.items() if k != "sig"}
        if not fresh:
            actor = self.roster.get(by)
            if actor is None:
                raise SecurityViolation("автор решения не в текущем составе — отказ")
            _verify(actor.sign_pub, payload.get("sig", ""), sig_body)
        else:
            rows = {r["id"]: r for r in new_roster_rows}
            if by not in rows:
                raise SecurityViolation("автор решения не в составе из welcome — отказ")
            _verify(b64d(rows[by]["sign_pub"]), payload.get("sig", ""), sig_body)
        new_epoch = payload.get("epoch")
        if not isinstance(new_epoch, int) or new_epoch < 1:
            raise SecurityViolation("эпоха в update некорректна")
        if not fresh and new_epoch != self.epoch + 1:
            raise SecurityViolation(
                f"эпоха {new_epoch} не следует за текущей {self.epoch} — отказ (пропуск/откат)")
        change = payload.get("change") or {}
        new_roster = {m.id: m for m in (_member_from_row(r) for r in new_roster_rows)}
        # согласованность состава с заявленным изменением
        if change.get("kind") == "add":
            if change.get("member") not in new_roster or (
                    not fresh and change["member"] in self.roster):
                raise SecurityViolation("состав не соответствует добавлению")
        elif change.get("kind") == "remove":
            if change.get("member") in new_roster:
                raise SecurityViolation("состав не соответствует удалению")
        elif change.get("kind") != "rotate":
            raise SecurityViolation("неизвестный вид смены эпохи")
        if by not in new_roster:
            raise SecurityViolation("автор решения выпал из нового состава")
        if not fresh and change.get("kind") != "rotate" and new_roster == self.roster:
            raise SecurityViolation("состав не изменился, а решение заявляет смену")
        _wipe(self._secret)
        self._secret = bytearray(b64d(payload["secret"]))
        self.epoch = new_epoch
        self.roster = new_roster
        self._seen = set()
        self.journal.append("apply_update", {"by": by, "epoch": new_epoch,
                                             "change": change.get("kind")}, _now())

    def wipe(self):
        """Явное стирание секрета эпохи (наилучшим образом)."""
        _wipe(self._secret)
