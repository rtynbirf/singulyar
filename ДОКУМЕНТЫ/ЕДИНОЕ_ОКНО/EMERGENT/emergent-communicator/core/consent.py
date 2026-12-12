"""Хранилище согласий и проверка непосредственно перед обработкой.

Модель:
- запись ConsentRecord (см. schemas/consent.schema.json): subject, scope[], purpose, recipient, сроки, отзыв;
- повторная выдача того же id = новая версия (история сохраняется);
- каждая проверка пишется в аудит-журнал с цепочкой хешей (подделку задним числом видно);
- согласие собеседника не заменяется ничем; своё согласие может быть заменено явным выбором человека.
"""
from dataclasses import dataclass, field
from datetime import datetime
from .canonical import canonical, sha256_hex


class ConsentDenied(Exception):
    pass


def _ts(s): return datetime.fromisoformat(s.replace("Z", "+00:00"))


class ConsentStore:
    def __init__(self):
        self.records: dict[str, list[dict]] = {}   # id -> версии
        self.audit: list[dict] = []

    def grant(self, rec: dict) -> dict:
        rid = rec["id"]
        versions = self.records.setdefault(rid, [])
        r = dict(rec); r["version"] = len(versions) + 1
        versions.append(r)
        self._log("grant", rid, {"version": r["version"], "subject": r["subject"]}, r["granted_at"])
        return r

    def revoke(self, rid: str, at: str, effect="stop_future"):
        cur = self.records[rid][-1]
        new = dict(cur); new["version"] = cur["version"] + 1; new["revoked_at"] = at; new["revocation_effect"] = effect
        self.records[rid].append(new)
        self._log("revoke", rid, {"version": new["version"], "effect": effect}, at)

    def _active(self, r: dict, scope, purpose, recipient, now: datetime) -> bool:
        if _ts(r["granted_at"]) > now: return False
        if r.get("revoked_at") and _ts(r["revoked_at"]) <= now: return False
        if r.get("expires_at") and _ts(r["expires_at"]) <= now: return False
        if scope not in r["scope"]: return False
        if r["purpose"] not in ("*", purpose): return False
        if r.get("recipient", "*") not in ("*", recipient): return False
        return True

    def is_granted(self, subject, scope, purpose, recipient, now: datetime) -> bool:
        ok = any(self._active(vs[-1], scope, purpose, recipient, now)
                 for vs in self.records.values() if vs[-1]["subject"] == subject)
        self._log("check", f"{subject}:{scope}", {"purpose": purpose, "recipient": recipient, "result": ok}, now.isoformat())
        return ok

    def _log(self, kind, ref, data, at):
        prev = self.audit[-1]["hash"] if self.audit else "0" * 64
        entry = {"kind": kind, "ref": ref, "data": data, "at": at, "prev": prev}
        entry["hash"] = sha256_hex(canonical(entry))
        self.audit.append(entry)

    def audit_ok(self) -> bool:
        prev = "0" * 64
        for e in self.audit:
            body = {k: v for k, v in e.items() if k != "hash"}
            if e["prev"] != prev or sha256_hex(canonical(body)) != e["hash"]:
                return False
            prev = e["hash"]
        return True


def authorize_v2(route, store: ConsentStore, owner: str, counterparty: str | None, purpose: str,
                 now: datetime, chosen_by_person: bool = False):
    """Исполнение маршрута. Проверка идёт по ConsentRecord: scope, purpose, recipient, срок, отзыв.

    v3.3 (ADR-002): проверки опираются на независимые измерения маршрута
    available / within_preferences (с getattr-фолбэком для старых объектов Route),
    поэтому «вне предпочтений» и «требуется согласие» больше не исключают друг друга.
    Согласие собеседника по-прежнему не заменяется ничем."""
    if not getattr(route, "available", route.status != "unavailable"):
        raise ConsentDenied("маршрут недоступен: " + "; ".join(route.reasons))
    if not getattr(route, "within_preferences", route.status != "outside_preferences") and not chosen_by_person:
        raise ConsentDenied("маршрут вне предпочтений: нужен явный выбор человека")
    scopes = route.consent_scopes or []
    if "counterparty" in route.consent_needed:
        if counterparty is None:
            raise ConsentDenied("не указан собеседник, чьё согласие необходимо")
        for sc in scopes:
            if not store.is_granted(counterparty, sc, purpose, owner, now):
                raise ConsentDenied(f"нет действующего согласия собеседника на «{sc}» (цель «{purpose}»)")
    needs_self = "self" in route.consent_needed or "cloud" in scopes
    if needs_self and not chosen_by_person:
        for sc in scopes:
            if not store.is_granted(owner, sc, purpose, "*", now):
                raise ConsentDenied(f"нет действующего согласия владельца на «{sc}»")
    return True
