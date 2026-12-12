"""Офлайн-журнал отправки (outbox) v3.6 — часть 2 этапа 3.5 (ADR-020).

Что реализовано:
- устойчивое хранилище SQLite (файл или память) — переживает перезапуск процесса;
- enqueue(): подписанное сообщение человека + адресат + цель; повтор того же
  message_id — честный отказ (сообщение уже в очереди);
- TTL: по истечении запись переводится в expired и НИКОГДА не отправляется;
- flush(): попытки доставки только «должных сейчас» записей; решение о доставке
  принимает устройство: повторное планирование маршрута, повторная проверка
  согласий НЕПОСРЕДСТВЕННО перед отправкой (отзыв виден немедленно), полный
  конвейер; неудача → attempts+1 и экспоненциальный бэкофф; превышение лимита
  попыток → dead_letter (мертвые письма не теряются молча);
- порядок: FIFO по адресату (ordering_key = адресат): головка очереди, не
  доставленная в этом сбросе, блокирует последующие записи того же адресата
  (head-of-line blocking — честно задокументировано);
- собственный журнал исходящих с хеш-цепочкой: содержания сообщений в журнал
  НЕ пишутся (только идентификаторы и состояния).

Честные границы:
- гарантия at-least-once, НЕ ровно-один: сбой между доставкой и отметкой даёт
  повторную доставку; получатель обязан дедуплицировать по idempotency_key
  (ReplayGuard это делает);
- транспорт подключения устройством (v4.0, ADR-023/024): сброс очереди передаёт
  wire-конверт по сети с бэкоффом при неудаче; TLS не заявляется (референс);
- хранилище очереди не шифровано at-rest (локальное доверенное устройство);
  шифруется КАНАЛ доставки — wire-конверт запечатывается адресату (ADR-025);
- согласие не «замораживается» на момент постановки в очередь: при каждой
  попытке проверяется заново; отозванное согласие останавливает доставку
  (запись ретраится до лимита и уходит в dead_letter — человек видит отказ).
"""
import sqlite3
from datetime import datetime, timedelta

from core.canonical import canonical, sha256_hex
from .harness import HashChain

QUEUED = "queued"                       # ждёт попытки
NEEDS_CLARIFICATION = "needs_clarification"   # остановлено движком верности; ждёт человека
DELIVERED = "delivered"
EXPIRED = "expired"                     # TTL вышел — никогда не будет отправлено
DEAD = "dead_letter"                    # лимит попыток исчерпан

TERMINAL = {NEEDS_CLARIFICATION, DELIVERED, EXPIRED, DEAD}


class OutboxError(Exception):
    pass


class Outbox:
    def __init__(self, path=":memory:", *, max_attempts: int = 5,
                 base_backoff_s: float = 2.0, max_backoff_s: float = 300.0,
                 default_ttl: timedelta = timedelta(hours=24)):
        # check_same_thread=False: сброс очереди и приём расписок могут идти
        # из потока транспорта v4.0 (ADR-024); обращения сериализуются транзакциями.
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS outbox("
            " outbox_id TEXT PRIMARY KEY, message_id TEXT UNIQUE, dest TEXT,"
            " seq INTEGER, state TEXT, attempts INTEGER, due_at TEXT,"
            " expires_at TEXT, created_at TEXT, last_error TEXT,"
            " envelope TEXT, meta TEXT)")
        self.max_attempts = max_attempts
        self.base_backoff_s = base_backoff_s
        self.max_backoff_s = max_backoff_s
        self.default_ttl = default_ttl
        self.journal = HashChain()

    # ------------------------------------------------------------- постановка
    def enqueue(self, message_id: str, dest: str, envelope: dict, *,
                meta: dict | None = None, due_at: datetime | None = None,
                ttl: timedelta | None = None, now: datetime) -> str:
        if not message_id or not dest:
            raise OutboxError("message_id и адресат обязательны")
        created = now
        expires = created + (ttl or self.default_ttl)
        due = due_at or created
        outbox_id = "out-" + sha256_hex(canonical({"message_id": message_id,
                                                   "dest": dest, "created": created.isoformat()}))[:16]
        row = (outbox_id, message_id, dest,
               self._next_seq(dest), QUEUED, 0,
               due.isoformat(), expires.isoformat(), created.isoformat(),
               "", _dump(envelope), _dump(meta or {}))
        try:
            with self.db:
                self.db.execute("INSERT INTO outbox VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", row)
        except sqlite3.IntegrityError as e:
            raise OutboxError(f"запись не поставлена: {e}") from e
        self.journal.append("enqueue", {"outbox_id": outbox_id, "dest": dest,
                                        "message_id": message_id}, created.isoformat())
        return outbox_id

    def _next_seq(self, dest: str) -> int:
        cur = self.db.execute("SELECT COALESCE(MAX(seq),0) FROM outbox WHERE dest=?",
                              (dest,)).fetchone()
        return int(cur[0]) + 1

    # ------------------------------------------------------------- выборка
    def _row_to_entry(self, r) -> dict:
        keys = ("outbox_id", "message_id", "dest", "seq", "state", "attempts",
                "due_at", "expires_at", "created_at", "last_error", "envelope", "meta")
        e = dict(zip(keys, r))
        e["envelope"] = _load(e["envelope"])
        e["meta"] = _load(e["meta"])
        return e

    def entry(self, outbox_id: str) -> dict | None:
        r = self.db.execute("SELECT * FROM outbox WHERE outbox_id=?", (outbox_id,)).fetchone()
        return self._row_to_entry(r) if r else None

    def find_by_message(self, message_id: str) -> dict | None:
        r = self.db.execute("SELECT * FROM outbox WHERE message_id=?",
                            (message_id,)).fetchone()
        return self._row_to_entry(r) if r else None

    def due(self, now: datetime) -> list[dict]:
        """Записи, чья попытка пора: queued и due_at <= now, в порядке (dest, seq)."""
        rows = self.db.execute(
            "SELECT * FROM outbox WHERE state=? AND due_at<=? ORDER BY dest, seq",
            (QUEUED, now.isoformat())).fetchall()
        return [self._row_to_entry(r) for r in rows]

    def expire(self, now: datetime) -> int:
        """TTL честно: просроченное никогда не отправляется."""
        rows = self.db.execute(
            "SELECT outbox_id FROM outbox WHERE state=? AND expires_at<=?",
            (QUEUED, now.isoformat())).fetchall()
        n = 0
        with self.db:
            for (oid,) in rows:
                self.db.execute("UPDATE outbox SET state=?, last_error=? WHERE outbox_id=?",
                                (EXPIRED, "TTL истёк — не отправлено", oid))
                n += 1
        if n:
            self.journal.append("expired", {"count": n}, now.isoformat())
        return n

    # ------------------------------------------------------------- исходы
    def mark_delivered(self, outbox_id: str, at: str) -> None:
        with self.db:
            self.db.execute("UPDATE outbox SET state=?, last_error='' WHERE outbox_id=?",
                            (DELIVERED, outbox_id))
        self.journal.append("delivered", {"outbox_id": outbox_id}, at)

    def mark_needs_clarification(self, outbox_id: str, at: str) -> None:
        """Движок верности остановил доставку: запись ждёт человека, не ретраится."""
        with self.db:
            self.db.execute("UPDATE outbox SET state=? WHERE outbox_id=?",
                            (NEEDS_CLARIFICATION, outbox_id))
        self.journal.append("needs_clarification", {"outbox_id": outbox_id}, at)

    def mark_failed(self, outbox_id: str, error: str, now: datetime) -> dict:
        """Попытка не удалась: бэкофф или dead_letter. Возвращает {state, due_at}."""
        e = self.entry(outbox_id)
        if e is None:
            raise OutboxError(f"нет записи «{outbox_id}»")
        attempts = e["attempts"] + 1
        if attempts >= self.max_attempts:
            with self.db:
                self.db.execute(
                    "UPDATE outbox SET state=?, attempts=?, last_error=? WHERE outbox_id=?",
                    (DEAD, attempts, error[:300], outbox_id))
            self.journal.append("dead_letter", {"outbox_id": outbox_id,
                                                "attempts": attempts}, now.isoformat())
            return {"state": DEAD, "due_at": None}
        delay_s = min(self.base_backoff_s * (2 ** (attempts - 1)), self.max_backoff_s)
        next_due = now + timedelta(seconds=delay_s)
        with self.db:
            self.db.execute(
                "UPDATE outbox SET state=?, attempts=?, due_at=?, last_error=? WHERE outbox_id=?",
                (QUEUED, attempts, next_due.isoformat(), error[:300], outbox_id))
        self.journal.append("retry_scheduled", {"outbox_id": outbox_id,
                                                "attempts": attempts,
                                                "next_due": next_due.isoformat()}, now.isoformat())
        return {"state": QUEUED, "due_at": next_due.isoformat()}

    # ------------------------------------------------------------- состояние
    def stats(self) -> dict:
        out = {QUEUED: 0, NEEDS_CLARIFICATION: 0, DELIVERED: 0, EXPIRED: 0, DEAD: 0}
        for state, n in self.db.execute("SELECT state, COUNT(*) FROM outbox GROUP BY state"):
            out[state] = n
        return out

    def chain_ok(self) -> bool:
        return self.journal.ok()


def _dump(obj) -> str:
    import json
    return json.dumps(obj, ensure_ascii=False, sort_keys=True)


def _load(s: str):
    import json
    return json.loads(s) if s else {}
