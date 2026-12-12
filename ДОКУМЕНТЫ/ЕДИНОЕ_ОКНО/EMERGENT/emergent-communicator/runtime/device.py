"""Устройство Коммуникатора Человека v3.6 (ADR-017, уточнено v3.6) — работающий механизм.

Соединяет слои пакета в живой конвейер «от сигнала до понимания»:

  подпись человека (Ed25519) → ReplayGuard (nonce/idempotency/срок)
  → маршруты графа → authorize_v2 (согласия непосредственно перед исполнением)
  → многозвенная цепочка адаптеров (v3.6: любое число звеньев в пределах
    Preferences.max_hops; план опций проверяется до исполнения — fail fast)
  → permission broker (журнал использования возможностей КАЖДОГО звена)
  → Adapter SDK interpret/render (шлюзы + честность ядра)
  → движок верности assess (require_clarification НЕ доставляется)
  → уточняющий диалог: человек отвечает → переоценка → доставка
  → UnderstandingLedger: perceived — с свидетельством provenance;
    understood — ТОЛЬКО явным действием человека (авто-установка невозможна)
  → офлайн-журнал отправки (v3.6, ADR-020): маршрут недоступен сейчас —
    по ЯВНОМУ выбору человека сообщение ставится в очередь; при каждом сбросе
    согласия проверяются заново, TTL честно не отправляет просроченное.

Многозвенная модель (ADR-017/019): состояние чередуется «сигнал → ядро →
представление»; звено делает ровно одну операцию по текущему состоянию
(payload → interpret, core → render); после последнего звена ядро честно
отображается выходным адаптером. Потери при переходах между представлениями
реальны и измеряются движком верности — проход через промежуточное
представление снижает уверенность и виден в оценке.

Честные границы устройства (не заявлять больше, чем есть):
- маршруты — простые пути графа до Preferences.max_hops (по умолчанию 6);
  это НЕ безусловная полнота всех мыслимых маршрутов;
- хранилища: outbox — SQLite (переживает перезапуск процесса), остальные
  (согласия, журнал, replay, pending) в памяти, без шифрования; управление
  ключами участников — незакрытый этап 3.2;
- E2EE/MLS — отдельный слой `secure/` (ADR-021), в конвейер доставки пока
  не встроен: устройство не является зашифрованным каналом передачи;
- адаптеры — сертифицированные конформацией симуляции; устройство не заявляет
  качества реального распознавания;
- outbox даёт at-least-once, не «ровно один»; транспортных каналов нет —
  доставка исполняется в том же процессе;
- независимый аудит отсутствует.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
import secrets

from core.fidelity import (FidelityPolicy, assess, build_clarification, build_safe_form,
                           UnderstandingLedger)
from core.consent import ConsentStore, authorize_v2, ConsentDenied
from core.trust import TrustStore, new_keypair, raw_public, sign_manifest
from core.registry import register_adapter
from core.replay import ReplayGuard, sign_message, verify_message, ReplayError, ACCEPTED, DUPLICATE
from route_planner import ModalityGraph, Preferences
from adapters.sdk import Adapter, AdapterError, AdapterContext
from .broker import PermissionBroker, PermissionDenied
from .outbox import Outbox, DEAD
from .harness import HashChain

MAX_ROUTE_HOPS = 6   # совпадает с Preferences.max_hops по умолчанию; больше — честный отказ


class DeviceRefusal(Exception):
    """Честный отказ устройства с машинным кодом причины."""

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail


@dataclass
class DeviceResult:
    status: str                     # delivered | needs_clarification | refused | duplicate | queued
    message_id: str
    route_info: dict | None = None
    assessment: object | None = None      # FidelityAssessment
    questions: list | None = None         # уточняющие вопросы (require_clarification)
    safe_form: dict | None = None         # безопасная форма: что установлено, что нет
    delivery: dict | None = None          # payload выходного адаптера при доставке
    refusal: str | None = None
    warning: str | None = None            # честное предупреждение при proceed_with_warning
    signed_message: dict | None = None    # подписанное сообщение (для честного прогона replay)


@dataclass
class _Pending:
    core: object
    route: object
    payload: dict
    ctx_owner: str
    counterparty: str | None
    purpose: str
    ops: list                    # план цепочки (v3.6): переисполнение после ответа человека


class HumanCommunicatorDevice:
    def __init__(self, name: str):
        self.name = name
        self.root_priv = new_keypair()
        self.trust = TrustStore()
        self.trust.add_root("device-root", raw_public(self.root_priv))
        self.graph = ModalityGraph()
        self.consent = ConsentStore()
        self.broker = PermissionBroker()
        self.ledger = UnderstandingLedger()
        self.policy = FidelityPolicy()
        self.replay = ReplayGuard(":memory:")
        self.outbox = Outbox(":memory:")          # v3.6 (ADR-020)
        self.adapters: dict[str, Adapter] = {}
        self.persons: dict[str, object] = {}       # имя → приватный ключ человека
        self.pending: dict[str, _Pending] = {}
        self.journal = HashChain()
        self.delivered: set[str] = set()

    # ------------------------------------------------------------- установка
    def add_person(self, name: str) -> str:
        """Регистрация человека-участника: устройство создаёт его ключ подписи.
        Ключ живёт в памяти устройства (управление ключами — незакрытый этап 3.2)."""
        if name in self.persons:
            raise ValueError(f"участник «{name}» уже зарегистрирован")
        self.persons[name] = new_keypair()
        self.journal.append("person_added", {"name": name}, _now_iso())
        return name

    def install(self, manifest: dict, adapter_cls) -> str:
        """Установка адаптера: подпись манифеста корнем устройства → доверие → граф →
        брокер (fail closed) → инстанс. Порядок не меняется."""
        at = _now_iso()
        m = sign_manifest(manifest, self.root_priv, "device-root")
        # порядок fail closed: брокер — ДО любых мутаций графа и реестра доверия
        caps = self.broker.check_install(manifest["id"], manifest)
        register_adapter(self.graph, m, self.trust, _now_dt())
        self.adapters[manifest["id"]] = adapter_cls(manifest)
        self.journal.append("adapter_installed",
                            {"adapter_id": manifest["id"], "version": manifest["version"],
                             "capabilities": caps}, at)
        return manifest["id"]

    def grant_capability(self, capability: str, purpose: str, granted_by: str) -> None:
        self.broker.grant(capability, purpose, granted_by, _now_iso())

    def grant_consent(self, subject: str, scope: str, purpose: str,
                      recipient: str | None = None) -> None:
        """Согласие — ТОЛЬКО явным действием человека/собеседника: тот, кто даёт,
        зовётся по имени; устройство ничего не предполагает за людей."""
        rec = {"id": f"c-{subject}-{scope}-{purpose}".replace(" ", "-"),
               "subject": subject, "scope": [scope], "purpose": purpose,
               "granted_at": _now_iso()}
        if recipient:
            rec["recipient"] = recipient
        self.consent.grant(rec)

    # ------------------------------------------------------------- приём сигнала
    def send(self, sender: str, payload: dict, *, purpose: str = "convey",
             counterparty: str | None = None, chosen_by_person: bool = False,
             now: datetime | None = None, queue_if_unavailable: bool = False) -> DeviceResult:
        """Полный конвейер доставки человеческого сообщения по маршруту.
        chosen_by_person=True — человек сам отправил (его явный выбор).
        queue_if_unavailable=True — человек ЯВНО попросил поставить сообщение
        в офлайн-очередь, если маршрут недоступен сейчас (ADR-020): согласие
        не угадывается, при каждом сбросе проверяется заново."""
        at = now or _now_dt()
        now_iso = at.isoformat().replace("+00:00", "Z")
        if sender not in self.persons:
            raise DeviceRefusal("UNKNOWN_PERSON", f"участник «{sender}» не зарегистрирован")

        # --- 1. сообщение человека: подпись + защита от повторов ---
        message_id = f"msg-{sender}-{secrets.token_hex(6)}"
        msg = {"id": message_id, "sender": sender,
               "nonce": secrets.token_hex(12), "idempotency_key": message_id,
               "payload": payload, "timestamps": {"captured": now_iso}}
        signed = sign_message(msg, self.persons[sender])
        try:
            verdict = self.replay.accept(signed, raw_public(self.persons[sender]), at)
        except ReplayError as e:
            self.journal.append("refused", {"message_id": message_id, "reason": str(e)}, now_iso)
            return DeviceResult("refused", message_id, refusal=f"REPLAY: {e}")
        if verdict == DUPLICATE:
            self.journal.append("duplicate", {"message_id": message_id}, now_iso)
            return DeviceResult("duplicate", message_id,
                                refusal="REPLAY: дубликат — повторной обработки нет")

        # --- 2. маршруты и честный отбор (v3.6: многозвенные) ---
        try:
            src_node = _source_node(self.graph, payload)
        except DeviceRefusal as e:
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": e.code}, now_iso)
            return DeviceResult("refused", message_id, refusal=str(e))
        routes = self.graph.routes(src_node, "user", Preferences())
        usable, plan_failures = [], []
        for r in routes:
            if not r.available:
                continue
            try:
                usable.append((r, self._plan_chain(r)))
            except DeviceRefusal as e:
                plan_failures.append(e.detail)
        if not usable:
            if queue_if_unavailable and chosen_by_person:
                return self._queue_message(message_id, signed, sender, counterparty,
                                           purpose, at, now_iso, routes)
            reasons = "; ".join(r.reasons[0] for r in routes[:2]) if routes else "маршрутов нет"
            if plan_failures:
                reasons += "; цепочка невозможна: " + "; ".join(plan_failures[:2])
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": f"UNSUPPORTED_ROUTE: {reasons}"}, now_iso)
            return DeviceResult("refused", message_id,
                                refusal=f"UNSUPPORTED_ROUTE: {reasons}")
        route, ops = usable[0]

        # --- 3. согласия непосредственно перед исполнением ---
        try:
            authorize_v2(route, self.consent, self.name, counterparty, purpose, at,
                         chosen_by_person=chosen_by_person)
        except ConsentDenied as e:
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": f"CONSENT: {e}"}, now_iso)
            return DeviceResult("refused", message_id, refusal=f"CONSENT: {e}")

        # --- 4. многозвенная цепочка адаптеров (v3.6) ---
        ctx = _device_ctx(message_id, route.consent_needed, purpose, at, counterparty)
        try:
            core, hops, final_payload, prov_ok, cores = self._run_ops(
                ops, payload=payload, ctx=ctx, message_id=message_id, now_iso=now_iso)
        except (PermissionDenied, AdapterError) as e:
            self.journal.append("refused", {"message_id": message_id, "reason": str(e)}, now_iso)
            return DeviceResult("refused", message_id, refusal=str(e))

        # perceived — сенсорное свидетельство: хеш provenance ПЕРВОЙ интерпретации
        self.ledger.record(message_id, "perceived", hops[0]["adapter"], now_iso,
                           method="sensor-evidence", evidence=hops[0]["provenance_root"])

        # --- 5. движок верности по ВСЕЙ цепочке (v3.6): промежуточное звено может
        # перемаркировать критическую неоднозначность — останавливает худшее решение
        gate_idx, core, assessment = self._chain_gate(cores, route)

        # --- 6. решение: критически неоднозначное НЕ доставляется ---
        if assessment.decision == "require_clarification":
            self.pending[message_id] = _Pending(core, route, payload, sender,
                                                counterparty, purpose, ops[gate_idx + 1:])
            qs = build_clarification(core, assessment, self.policy)
            safe = build_safe_form(core, assessment)
            self.journal.append("needs_clarification",
                                {"message_id": message_id,
                                 "overall_risk": assessment.overall_risk,
                                 "questions": len(qs["questions"])}, now_iso)
            return DeviceResult("needs_clarification", message_id,
                                route_info=_route_info(route), assessment=assessment,
                                questions=qs["questions"], safe_form=safe,
                                signed_message=signed)

        result = self._finish_delivery(core, hops, final_payload, prov_ok, route,
                                       message_id, now_iso)
        result.route_info = _route_info(route)
        result.assessment = assessment
        result.signed_message = signed
        if assessment.decision == "proceed_with_warning":
            result.warning = "; ".join(assessment.decision_reasons)
        return result

    # ------------------------------------------------------------- офлайн-очередь
    def _queue_message(self, message_id, signed, sender, counterparty, purpose,
                       at, now_iso, routes) -> DeviceResult:
        """Человек ЯВНО выбрал очередь: согласие не угадывается, TTL не отправляет
        просроченное, при каждом сбросе маршрут и согласия проверяются заново."""
        outbox_id = self.outbox.enqueue(
            message_id, counterparty or self.name, signed,
            meta={"sender": sender, "purpose": purpose, "counterparty": counterparty,
                  "chosen_by_person": True}, now=at)
        self.journal.append("queued", {"message_id": message_id, "outbox_id": outbox_id,
                                       "dest": counterparty or self.name}, now_iso)
        info = _route_info(routes[0]) if routes else None
        return DeviceResult("queued", message_id, route_info=info, signed_message=signed,
                            warning="маршрут недоступен сейчас — сообщение в очереди "
                                    "(at-least-once; согласия проверяются при каждой попытке)")

    def flush_outbox(self, now: datetime | None = None) -> list[DeviceResult]:
        """Сброс офлайн-очереди: попытка доставки «должных сейчас» записей.
        Головка очереди адресата, не доставленная в этом сбросе, блокирует
        последующие записи того же адресата (head-of-line blocking — честно)."""
        at = now or _now_dt()
        self.outbox.expire(at)
        results, blocked = [], set()
        for entry in self.outbox.due(at):
            if entry["dest"] in blocked:
                continue
            r = self._deliver_queued(entry, at)
            results.append(r)
            at_iso = at.isoformat().replace("+00:00", "Z")
            if r.status == "delivered":
                self.outbox.mark_delivered(entry["outbox_id"], at_iso)
            elif r.status == "needs_clarification":
                self.outbox.mark_needs_clarification(entry["outbox_id"], at_iso)
            else:
                self.outbox.mark_failed(entry["outbox_id"], r.refusal or "unknown", at)
                blocked.add(entry["dest"])
        return results

    def _deliver_queued(self, entry: dict, at: datetime) -> DeviceResult:
        """Доставка записи из очереди: подпись заново, маршрут заново, согласия
        заново непосредственно перед отправкой, полный конвейер."""
        now_iso = at.isoformat().replace("+00:00", "Z")
        signed = entry["envelope"]
        mid = signed.get("id", "")
        meta = entry["meta"] or {}
        sender = meta.get("sender") or signed.get("sender")
        counterparty = meta.get("counterparty")
        purpose = meta.get("purpose", "convey")
        if sender not in self.persons:
            self.journal.append("refused", {"message_id": mid,
                                            "reason": "UNKNOWN_PERSON"}, now_iso)
            return DeviceResult("refused", mid, refusal="UNKNOWN_PERSON: отправитель не зарегистрирован")
        try:
            verify_message(signed, raw_public(self.persons[sender]))
        except ReplayError as e:
            self.journal.append("refused", {"message_id": mid, "reason": str(e)}, now_iso)
            return DeviceResult("refused", mid, refusal=f"INTEGRITY: подпись очередного сообщения не прошла ({e})")
        payload = signed["payload"]

        try:
            src_node = _source_node(self.graph, payload)
        except DeviceRefusal as e:
            return DeviceResult("refused", mid, refusal=str(e))
        routes = self.graph.routes(src_node, "user", Preferences())
        usable, plan_failures = [], []
        for r in routes:
            if not r.available:
                continue
            try:
                usable.append((r, self._plan_chain(r)))
            except DeviceRefusal as e:
                plan_failures.append(e.detail)
        if not usable:
            reasons = "; ".join(r.reasons[0] for r in routes[:2]) if routes else "маршрутов нет"
            if plan_failures:
                reasons += "; цепочка невозможна: " + "; ".join(plan_failures[:2])
            return DeviceResult("refused", mid, refusal=f"UNSUPPORTED_ROUTE: {reasons}")
        route, ops = usable[0]

        try:
            authorize_v2(route, self.consent, self.name, counterparty, purpose, at,
                         chosen_by_person=meta.get("chosen_by_person", True))
        except ConsentDenied as e:
            self.journal.append("queued_consent_denied", {"message_id": mid,
                                                          "reason": str(e)}, now_iso)
            return DeviceResult("refused", mid, refusal=f"CONSENT: {e}")

        ctx = _device_ctx(mid, route.consent_needed, purpose, at, counterparty)
        try:
            core, hops, final_payload, prov_ok, cores = self._run_ops(
                ops, payload=payload, ctx=ctx, message_id=mid, now_iso=now_iso)
        except (PermissionDenied, AdapterError) as e:
            return DeviceResult("refused", mid, refusal=str(e))
        self.ledger.record(mid, "perceived", hops[0]["adapter"], now_iso,
                           method="sensor-evidence", evidence=hops[0]["provenance_root"])
        gate_idx, core, assessment = self._chain_gate(cores, route)
        if assessment.decision == "require_clarification":
            self.pending[mid] = _Pending(core, route, payload, sender,
                                         counterparty, purpose, ops[gate_idx + 1:])
            qs = build_clarification(core, assessment, self.policy)
            self.journal.append("needs_clarification",
                                {"message_id": mid,
                                 "overall_risk": assessment.overall_risk,
                                 "questions": len(qs["questions"])}, now_iso)
            return DeviceResult("needs_clarification", mid, route_info=_route_info(route),
                                assessment=assessment, questions=qs["questions"],
                                safe_form=build_safe_form(core, assessment))
        result = self._finish_delivery(core, hops, final_payload, prov_ok, route,
                                       mid, now_iso)
        result.route_info = _route_info(route)
        result.assessment = assessment
        if assessment.decision == "proceed_with_warning":
            result.warning = "; ".join(assessment.decision_reasons)
        return result

    # ------------------------------------------------------------- уточняющий диалог
    def answer_clarification(self, message_id: str, answers: dict[str, str],
                             answered_by: str) -> DeviceResult:
        """Человек отвечает на уточнения. Ответ человека устанавливает значение
        с полной уверенностью — человек единственный источник понимания."""
        at = _now_iso()
        p = self.pending.get(message_id)
        if p is None:
            raise DeviceRefusal("NO_PENDING", f"нет сообщения в уточнении: «{message_id}»")
        core = p.core
        for it in core.items:
            if it.category in answers:
                it.value = answers[it.category]
                it.certainty = 1.0
                it.alternatives = []
        self.journal.append("clarification_answered",
                            {"message_id": message_id, "answered_by": answered_by,
                             "categories": sorted(answers)}, at)
        assessment = assess(core=core, route=p.route, policy=self.policy)
        if assessment.decision == "require_clarification":
            qs = build_clarification(core, assessment, self.policy)
            return DeviceResult("needs_clarification", message_id,
                                route_info=_route_info(p.route), assessment=assessment,
                                questions=qs["questions"],
                                safe_form=build_safe_form(core, assessment))
        ctx = _device_ctx(message_id, p.route.consent_needed, p.purpose, _now_dt(),
                          p.counterparty)
        try:
            core2, hops, final_payload, prov_ok, cores2 = self._run_ops(
                p.ops, core=core, ctx=ctx, message_id=message_id, now_iso=at)
        except (PermissionDenied, AdapterError) as e:
            return DeviceResult("refused", message_id, refusal=f"DELIVERY_FAILED: {e}")
        if cores2:
            # оставшаяся цепочка тоже может исказить смысл — оценивается каждое ядро
            gate_idx, gate_core, gate_a = self._chain_gate(cores2, p.route)
            if gate_a.decision == "require_clarification":
                self.pending[message_id] = _Pending(
                    gate_core, p.route, p.payload, p.ctx_owner, p.counterparty,
                    p.purpose, p.ops[gate_idx + 1:])
                qs = build_clarification(gate_core, gate_a, self.policy)
                return DeviceResult("needs_clarification", message_id,
                                    route_info=_route_info(p.route), assessment=gate_a,
                                    questions=qs["questions"],
                                    safe_form=build_safe_form(gate_core, gate_a))
            assessment = gate_a      # худшее решение оставшейся цепочки — честный отчёт
        result = self._finish_delivery(core2, hops, final_payload, prov_ok, p.route,
                                       message_id, at)
        result.route_info = _route_info(p.route)
        result.assessment = assessment
        del self.pending[message_id]
        return result

    def confirm_understood(self, message_id: str, by: str, method: str = "explicit") -> dict:
        """understood ставится ТОЛЬКО человеком; авто/выведенное — ValueError.
        До доставки подтверждать нечего."""
        if message_id not in self.delivered:
            raise DeviceRefusal("NOT_DELIVERED",
                                f"сообщение «{message_id}» не доставлено — понимать нечего")
        ev = self.ledger.record(message_id, "understood", by, _now_iso(), method=method)
        self.journal.append("understood", {"message_id": message_id, "by": by}, ev["at"])
        return ev

    def resubmit(self, signed_message: dict, now: datetime | None = None) -> DeviceResult:
        """Повтор того же подписанного сообщения: идемпотентный ответ или честный отказ."""
        at = now or _now_dt()
        mid = signed_message.get("id", "")
        try:
            v = self.replay.accept(signed_message,
                                   raw_public(self.persons[signed_message["sender"]]), at)
        except ReplayError as e:
            self.journal.append("refused", {"message_id": mid, "reason": str(e)}, _now_iso())
            return DeviceResult("refused", mid, refusal=f"REPLAY: {e}")
        if v == DUPLICATE:
            self.journal.append("duplicate", {"message_id": mid}, _now_iso())
            return DeviceResult("duplicate", mid, refusal="REPLAY: дубликат — повторной обработки нет")
        raise DeviceRefusal("INTERNAL", "resubmit для нового сообщения вне контракта")

    def journal_ok(self) -> bool:
        return (self.journal.ok() and self.consent.audit_ok()
                and self.broker.audit_ok() and self.outbox.chain_ok())

    # ------------------------------------------------------------- многозвенная цепочка
    def _plan_chain(self, route) -> list[tuple[str, str]]:
        """План операций по звеньям ДО исполнения (fail fast): состояние чередуется
        «сигнал → ядро → представление»; звено делает одну операцию по состоянию
        (payload → interpret, core → render); финал — представление у получателя.
        Несоответствие направлений адаптера состоянию — честный отказ."""
        if len(route.adapters) > MAX_ROUTE_HOPS:
            raise DeviceRefusal("UNSUPPORTED_ROUTE",
                                f"маршрут длиннее {MAX_ROUTE_HOPS} звеньев — лимит устройства")
        ops, state = [], "payload"
        for idx, adapter_id in enumerate(route.adapters):
            ad = self.adapters.get(adapter_id)
            if ad is None:
                raise DeviceRefusal("UNSUPPORTED_ROUTE",
                                    f"звено {idx}: адаптер «{adapter_id}» не установлен")
            if state == "payload":
                if "decode" not in ad.directions:
                    raise DeviceRefusal("UNSUPPORTED_ROUTE",
                                        f"звено {idx} ({adapter_id}): состояние «сигнал», "
                                        "но адаптер не декодирует")
                ops.append(("interpret", adapter_id))
                state = "core"
            else:
                if "encode" not in ad.directions:
                    raise DeviceRefusal("UNSUPPORTED_ROUTE",
                                        f"звено {idx} ({adapter_id}): состояние «ядро», "
                                        "но адаптер не отображает в представление")
                ops.append(("render", adapter_id))
                state = "payload"
        if state == "core":
            ad = self.adapters[route.adapters[-1]]
            if "encode" not in ad.directions:
                raise DeviceRefusal("UNSUPPORTED_ROUTE",
                                    f"выход ({ad.id}): ядро нечем отобразить в представление")
            ops.append(("render", ad.id))
        return ops

    def _run_ops(self, ops, *, payload=None, core=None, ctx: AdapterContext,
                 message_id: str, now_iso: str):
        """Исполнение цепочки. Каждая операция журнаится брокером; provenance
        каждого звена сохраняется в hops (корень хеш-цепочки звена).
        Возвращает: последнее ядро, hops, финальное представление, целостность,
        и ВСЕ ядра цепочки как [(индекс операции, ядро)] — для гейта верности."""
        hops: list[dict] = []
        cores: list[tuple[int, object]] = []
        state_payload = payload
        state_core = core          # вход: ядро (переисполнение после ответа человека)
        final_payload, prov_ok = None, None
        for idx, (op, adapter_id) in enumerate(ops):
            ad = self.adapters[adapter_id]
            cap = _first_capability(ad.manifest)
            if cap:
                self.broker.log_use(adapter_id, cap, ctx.purpose, now_iso)
            if op == "interpret":
                dec = ad.interpret(state_payload, ctx)
                state_core = dec.core
                cores.append((idx, dec.core))
                hops.append({"index": idx, "adapter": adapter_id, "op": "interpret",
                             "provenance_root": dec.provenance.steps[-1]["hash"]})
                state_payload = None
            else:
                enc = ad.render(state_core, ctx)
                final_payload, prov_ok = enc.payload, enc.provenance.chain_ok()
                hops.append({"index": idx, "adapter": adapter_id, "op": "render",
                             "provenance_root": enc.provenance.steps[-1]["hash"]})
                state_payload = enc.payload
                # state_core НЕ затирается: последнее ядро — то, что оценивает верность
        return state_core, hops, final_payload, prov_ok, cores

    def _chain_gate(self, cores, route):
        """Верность по всей цепочке: оценивается КАЖДОЕ ядро; останавливает худшее
        решение (require_clarification > warning > proceed), при равенстве — больший
        риск. Возвращает (индекс операции, ядро, оценка) — вопросы строятся по ядру,
        чьё решение остановило доставку (обычно входное: там поверхности и альтернативы)."""
        rank = {"require_clarification": 0, "proceed_with_warning": 1, "proceed": 2}
        best = None
        for idx, c in cores:
            a = assess(core=c, route=route, policy=self.policy)
            key = (rank[a.decision], -a.overall_risk)
            if best is None or key < best[0]:
                best = (key, idx, c, a)
        return best[1], best[2], best[3]

    def _finish_delivery(self, core, hops, final_payload, prov_ok, route,
                         message_id: str, at: str) -> DeviceResult:
        self.delivered.add(message_id)
        self.journal.append("delivered",
                            {"message_id": message_id, "via": route.adapters[-1],
                             "hops": len(hops), "evidence": hops[-1]["provenance_root"]}, at)
        return DeviceResult("delivered", message_id,
                            delivery={"payload": final_payload, "provenance_ok": prov_ok,
                                      "hops": hops})


# ------------------------------------------------------------------ утилиты
def _now_dt() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _now_iso() -> str:
    return _now_dt().isoformat().replace("+00:00", "Z")


def _device_ctx(message_id, grants, purpose, at, counterparty) -> AdapterContext:
    return AdapterContext(message_id=message_id, purpose=purpose, at=at,
                          grants=frozenset(grants), owner=None, counterparty=counterparty)


def _route_info(route) -> dict:
    return {"path": list(route.path), "adapters": list(route.adapters),
            "latency_p95_ms": route.latency_p95_ms, "worst_privacy": route.worst_privacy,
            "loses": list(route.loses), "status": route.status,
            "consent_needed": list(route.consent_needed)}


def _first_capability(manifest: dict) -> str | None:
    caps = [p.get("capability") for p in manifest.get("permissions", []) if p.get("capability")]
    return caps[0] if caps else None   # адаптер без hardware-возможностей — журнаить нечего


def _modality_of(payload: dict) -> str:
    if isinstance(payload, dict) and "audio_tokens" in payload:
        return "audio"
    return "text"


def _source_node(graph: ModalityGraph, payload: dict) -> str:
    mod = _modality_of(payload)
    if any(e.src == mod for e in graph.edges):
        return mod
    raise DeviceRefusal("UNKNOWN_SOURCE", f"нет входного адаптера для модальности «{mod}»")
