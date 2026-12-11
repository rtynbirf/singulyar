"""SUCP 0.1 — независимая Python-реализация wire-контракта (Gate 1).

Контракт: envelope.schema.json + ARCHITECTURE.md §3C.
Строгая валидация (additionalProperties:false, fail-closed на неизвестные protocol/version/suite),
каноническая сериализация (JCS-совместимое подмножество RFC 8785), генераторы идентификаторов
(128+ бит), ack-монотонность, дедупликация event_id.

Ноль внешних зависимостей. Длины строк — в UTF-16 кодовых единицах (ECMAScript-семантика).
"""
from __future__ import annotations

import base64
import json
import re
import secrets
from typing import Any, Dict, List, Optional, Tuple

PROTOCOL = "sucp"
VERSION = 1
EVENT_TYPES = {"message", "attachment", "receipt", "key-package", "device-manifest", "call-control", "system"}
ACK_STAGES = ["queued", "relay_accepted", "device_delivered", "read"]
ACK_RANK = {s: i for i, s in enumerate(ACK_STAGES)}

MAX_CIPHERTEXT = 10 * 1024 * 1024
TOP_FIELDS = {
    "protocol", "version", "conversation_id", "event_id", "sender_account", "sender_device",
    "scope", "event_type", "created_at", "expires_at", "content_type", "crypto", "ciphertext", "delivery",
}
CRYPTO_FIELDS = {"suite", "nonce", "session_ref", "signature"}
SCOPE_FIELDS = {"kind", "recipient_device", "recipient_account", "group_id", "epoch"}
DELIVERY_FIELDS = {"client_sequence", "ack_stage"}

RE_ID = re.compile(r"[A-Za-z0-9_-]+")


def utf16_len(s: str) -> int:
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def _int_or_none(v: Any) -> Optional[int]:
    """Целое по ECMAScript-семантике: 2.0 — целое, 2.5 — нет."""
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v if abs(v) < 2 ** 53 else None
    if isinstance(v, float) and v.is_integer() and abs(v) < 2 ** 53:
        return int(v)
    return None


def _str(v: Any) -> bool:
    return isinstance(v, str)


def _bad(reason: str) -> Tuple[bool, str]:
    return (False, reason)


def _ok() -> Tuple[bool, str]:
    return (True, "OK")


def validate_envelope(e: Any) -> Tuple[bool, str]:
    """Строгая валидация по опубликованной схеме 0.1. Возвращает (valid, reason)."""
    if not isinstance(e, dict):
        return _bad("REJECT_NOT_OBJECT")

    unknown = set(e.keys()) - TOP_FIELDS
    if unknown:
        return _bad("REJECT_UNKNOWN_FIELD")

    for k in ("protocol", "version", "conversation_id", "event_id", "sender_account",
              "sender_device", "scope", "event_type", "content_type", "crypto", "ciphertext"):
        if k not in e:
            return _bad("REJECT_MISSING_REQUIRED")

    if e["protocol"] != PROTOCOL:
        return _bad("REJECT_FAIL_CLOSED_PROTOCOL")
    ver = _int_or_none(e["version"])
    if ver != VERSION:
        return _bad("REJECT_FAIL_CLOSED_VERSION")

    cid = e["conversation_id"]
    eid = e["event_id"]
    if not _str(cid):
        return _bad("REJECT_TYPE")
    if not (16 <= utf16_len(cid) <= 128):
        return _bad("REJECT_LIMIT")
    if not RE_ID.fullmatch(cid):
        return _bad("REJECT_PATTERN")
    if not _str(eid):
        return _bad("REJECT_TYPE")
    if not (22 <= utf16_len(eid) <= 128):
        return _bad("REJECT_LIMIT")
    if not RE_ID.fullmatch(eid):
        return _bad("REJECT_PATTERN")

    acc = e["sender_account"]
    dev = e["sender_device"]
    if not _str(acc) or not (16 <= utf16_len(acc) <= 128):
        return _bad("REJECT_LIMIT" if _str(acc) else "REJECT_TYPE")
    if not _str(dev) or not (8 <= utf16_len(dev) <= 128):
        return _bad("REJECT_LIMIT" if _str(dev) else "REJECT_TYPE")

    scope = e["scope"]
    if not isinstance(scope, dict):
        return _bad("REJECT_TYPE")
    kind = scope.get("kind")
    if not isinstance(kind, str):
        return _bad("REJECT_VALUE")
    # поля строго по варианту (additionalProperties:false в каждом oneOf-варианте схемы)
    variant_fields = {
        "device": {"kind", "recipient_device"},
        "account": {"kind", "recipient_account"},
        "group": {"kind", "group_id", "epoch"},
    }
    allowed = variant_fields.get(kind)
    if allowed is None:
        return _bad("REJECT_VALUE")
    if set(scope.keys()) - allowed:
        return _bad("REJECT_UNKNOWN_FIELD")
    if kind == "device":
        rd = scope.get("recipient_device")
        if not _str(rd) or not (8 <= utf16_len(rd) <= 128):
            return _bad("REJECT_LIMIT" if _str(rd) else "REJECT_VALUE")
    elif kind == "account":
        ra = scope.get("recipient_account")
        if not _str(ra) or not (16 <= utf16_len(ra) <= 128):
            return _bad("REJECT_LIMIT" if _str(ra) else "REJECT_VALUE")
    elif kind == "group":
        gid = scope.get("group_id")
        raw_epoch = scope.get("epoch")
        epoch = _int_or_none(raw_epoch)
        if not _str(gid) or not (16 <= utf16_len(gid) <= 128):
            return _bad("REJECT_LIMIT" if _str(gid) else "REJECT_VALUE")
        if "epoch" not in scope or raw_epoch is None:
            return _bad("REJECT_VALUE")
        if epoch is None:
            return _bad("REJECT_TYPE")
        if epoch < 0:
            return _bad("REJECT_VALUE")
    else:
        return _bad("REJECT_VALUE")

    et = e["event_type"]
    if not isinstance(et, str):
        return _bad("REJECT_TYPE")
    if et not in EVENT_TYPES:
        return _bad("REJECT_VALUE")

    for k in ("created_at", "expires_at"):
        if k in e and e[k] is not None:
            n = _int_or_none(e[k])
            if n is None:
                return _bad("REJECT_TYPE")
            if n < 0:
                return _bad("REJECT_VALUE")

    ct = e["content_type"]
    if not _str(ct) or not (1 <= utf16_len(ct) <= 128):
        return _bad("REJECT_LIMIT" if _str(ct) else "REJECT_TYPE")

    crypto = e["crypto"]
    if not isinstance(crypto, dict):
        return _bad("REJECT_TYPE")
    unknown_crypto = set(crypto.keys()) - CRYPTO_FIELDS
    if unknown_crypto:
        return _bad("REJECT_UNKNOWN_FIELD")
    suite = crypto.get("suite")
    nonce = crypto.get("nonce")
    if "suite" not in crypto:
        return _bad("REJECT_MISSING_REQUIRED")
    if not _str(suite) or not (1 <= utf16_len(suite) <= 128):
        return _bad("REJECT_LIMIT" if _str(suite) else "REJECT_TYPE")
    if "nonce" not in crypto:
        return _bad("REJECT_MISSING_REQUIRED")
    if not _str(nonce) or not (8 <= utf16_len(nonce) <= 256):
        return _bad("REJECT_LIMIT" if _str(nonce) else "REJECT_TYPE")
    for k in ("session_ref", "signature"):
        if k in crypto:
            v = crypto[k]
            lim = 256 if k == "session_ref" else 2048
            if not _str(v) or utf16_len(v) > lim:
                return _bad("REJECT_LIMIT" if _str(v) else "REJECT_TYPE")

    ci = e["ciphertext"]
    if not _str(ci) or not (1 <= utf16_len(ci) <= MAX_CIPHERTEXT):
        return _bad("REJECT_LIMIT" if _str(ci) else "REJECT_TYPE")

    if "delivery" in e:
        delivery = e["delivery"]
        if not isinstance(delivery, dict):
            return _bad("REJECT_TYPE")
        unknown_delivery = set(delivery.keys()) - DELIVERY_FIELDS
        if unknown_delivery:
            return _bad("REJECT_UNKNOWN_FIELD")
        if "client_sequence" in delivery:
            cs = _int_or_none(delivery["client_sequence"])
            if cs is None:
                return _bad("REJECT_TYPE")
            if cs < 0:
                return _bad("REJECT_VALUE")
        if "ack_stage" in delivery:
            st = delivery["ack_stage"]
            if st is not None and st not in ACK_STAGES:
                return _bad("REJECT_VALUE")

    return _ok()


def accept_envelope(e: Any, policy: Dict[str, Any]) -> Tuple[bool, str]:
    """Валидация + fail-closed политика 0.1 (известные suites)."""
    ok, reason = validate_envelope(e)
    if not ok:
        return (ok, reason)
    if e["crypto"]["suite"] not in policy.get("suites", []):
        return _bad("REJECT_FAIL_CLOSED_SUITE")
    return _ok()


MAX_JSON_DEPTH = 64


def _exceeds_json_depth(raw: str) -> bool:
    depth = 0
    in_string = False
    escaped = False
    for ch in raw:
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch in "{[":
            depth += 1
            if depth > MAX_JSON_DEPTH:
                return True
        elif ch in "}]":
            depth = max(0, depth - 1)
    return False


def validate_raw_json(raw: str) -> Tuple[bool, str]:
    """Разбор сырого текста с общим лимитом глубины и fail-closed ошибкой."""
    if not isinstance(raw, str) or _exceeds_json_depth(raw):
        return _bad("REJECT_MALFORMED_JSON")
    try:
        obj = json.loads(raw)
    except RecursionError:
        return _bad("REJECT_MALFORMED_JSON")
    except Exception:
        return _bad("REJECT_MALFORMED_JSON")
    return validate_envelope(obj)


# ---------- Каноническая сериализация (JCS-совместимое подмножество, RFC 8785) ----------

_ESCAPES = {0x08: "\\b", 0x09: "\\t", 0x0A: "\\n", 0x0C: "\\f", 0x0D: "\\r"}


def _escape_string(s: str) -> str:
    out = ['"']
    for c in s:
        o = ord(c)
        if c == '"':
            out.append('\\"')
        elif c == "\\":
            out.append("\\\\")
        elif o in _ESCAPES:
            out.append(_ESCAPES[o])
        elif o < 0x20:
            out.append("\\u%04x" % o)
        elif 0xD800 <= o <= 0xDFFF:
            out.append("\\u%04x" % o)
        else:
            out.append(c)
    out.append('"')
    return "".join(out)


def canonical_json(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int) and not isinstance(value, bool):
        n = _int_or_none(value)
        if n is None:
            raise ValueError("non-safe integers are outside the JS-compatible profile 0.1")
        return str(n)
    if isinstance(value, float):
        n = _int_or_none(value)
        if n is None:
            raise ValueError("non-integer numbers are outside profile 0.1")
        return str(n)
    if isinstance(value, str):
        return _escape_string(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value.keys(), key=lambda k: k.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(_escape_string(k) + ":" + canonical_json(value[k]) for k in keys) + "}"
    raise ValueError("unsupported type")


def canonical_envelope_bytes(e: Dict[str, Any]) -> bytes:
    return canonical_json(e).encode("utf-8")


# ---------- Генераторы идентификаторов (128+ бит, base64url без padding) ----------

def new_event_id() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(16)).decode().rstrip("=")


def new_conversation_id() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")


def new_nonce(nbytes: int = 16) -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(nbytes)).decode().rstrip("=")


# ---------- Ack-семантика и дедупликация ----------

def ack_can_advance(prev: Optional[str], nxt: str) -> bool:
    """Монотонность ack: подъём и повтор разрешены, откат запрещён."""
    if nxt not in ACK_RANK:
        return False
    if prev is None:
        return True
    if prev not in ACK_RANK:
        return False
    return ACK_RANK[nxt] >= ACK_RANK[prev]


class DedupRegistry:
    """event_id — ключ дедупликации: повторная передача того же ciphertext безопасна."""

    def __init__(self) -> None:
        self._seen: Dict[str, str] = {}

    def check(self, event_id: str, ciphertext: str) -> Tuple[bool, bool]:
        """Возвращает (accepted, duplicate). Коллизия id с другим содержимым — не accepted."""
        prior = self._seen.get(event_id)
        if prior is not None:
            if prior != ciphertext:
                return (False, False)
            return (True, True)
        self._seen[event_id] = ciphertext
        return (True, False)
