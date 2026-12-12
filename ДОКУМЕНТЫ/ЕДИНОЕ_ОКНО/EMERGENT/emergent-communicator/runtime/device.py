"""Устройство Коммуникатора Человека v3.5 (ADR-017) — работающий механизм.

Соединяет слои пакета в живой конвейер «от сигнала до понимания»:

  подпись человека (Ed25519) → ReplayGuard (nonce/idempotency/срок)
  → маршруты графа → authorize_v2 (согласия непосредственно перед исполнением)
  → permission broker (журнал использования возможностей)
  → Adapter SDK interpret (шлюзы + честность ядра)
  → движок верности assess (require_clarification НЕ доставляется)
  → уточняющий диалог: человек отвечает → переоценка → доставка
  → UnderstandingLedger: perceived — с свидетельством provenance;
    understood — ТОЛЬКО явным действием человека (авто-установка невозможна).

Честные границы устройства (не заявлять больше, чем есть):
- маршруты длиной ≤ 2 звеньев (вход-decode + выход-render); длиннее — честный отказ
  (честная маршрутизация длинных цепочек — этап 3.5+, не притворяемся);
- хранилища (согласия, журнал, replay, pending) в памяти устройства, без шифрования
  и устойчивого хранения;
- адаптеры — сертифицированные конформацией симуляции; устройство не заявляет
  качества реального распознавания;
- E2EE/MLS отсутствуют (незакрытый этап 3.2) — устройством является механизм
  обработки и понимания, а не зашифрованный канал передачи.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
import secrets

from core.fidelity import (FidelityPolicy, assess, build_clarification, build_safe_form,
                           UnderstandingLedger)
from core.consent import ConsentStore, authorize_v2, ConsentDenied
from core.trust import TrustStore, new_keypair, raw_public, sign_manifest
from core.registry import register_adapter
from core.replay import ReplayGuard, sign_message, ReplayError, ACCEPTED, DUPLICATE
from route_planner import ModalityGraph, Preferences
from adapters.sdk import Adapter, AdapterError, AdapterContext
from .broker import PermissionBroker, PermissionDenied
from .harness import HashChain

MAX_HOP_ADAPTERS = 2   # вход-decode + выход-render; больше — честный отказ


class DeviceRefusal(Exception):
    """Честный отказ устройства с машинным кодом причины."""

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail


@dataclass
class DeviceResult:
    status: str                     # delivered | needs_clarification | refused | duplicate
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
             now: datetime | None = None) -> DeviceResult:
        """Полный конвейер доставки человеческого сообщения по маршруту.
        chosen_by_person=True — человек сам отправил (его явный выбор)."""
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

        # --- 2. маршруты и честный отбор ---
        try:
            src_node = _source_node(self.graph, payload)
        except DeviceRefusal as e:
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": e.code}, now_iso)
            return DeviceResult("refused", message_id, refusal=str(e))
        routes = self.graph.routes(src_node, "user", Preferences())
        usable = [r for r in routes if r.available and len(r.adapters) <= MAX_HOP_ADAPTERS]
        if not usable:
            reasons = "; ".join(r.reasons[0] for r in routes[:2]) if routes else "маршрутов нет"
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": f"UNSUPPORTED_ROUTE: {reasons}"}, now_iso)
            return DeviceResult("refused", message_id,
                                refusal=f"UNSUPPORTED_ROUTE: {reasons} "
                                        "(устройство ведёт маршруты ≤ 2 звеньев — честная граница v3.5)")
        route = usable[0]

        # --- 3. согласия непосредственно перед исполнением ---
        try:
            authorize_v2(route, self.consent, self.name, counterparty, purpose, at,
                         chosen_by_person=chosen_by_person)
        except ConsentDenied as e:
            self.journal.append("refused", {"message_id": message_id,
                                            "reason": f"CONSENT: {e}"}, now_iso)
            return DeviceResult("refused", message_id, refusal=f"CONSENT: {e}")

        entry_id, exit_id = route.adapters[0], route.adapters[-1]
        entry = self.adapters[entry_id]

        # --- 4. интерпретация входным адаптером (шлюзы SDK + журнал брокера) ---
        ctx = _device_ctx(message_id, route.consent_needed, purpose, at, counterparty)
        try:
            cap = _first_capability(entry.manifest)
            if cap:
                self.broker.log_use(entry_id, cap, purpose, now_iso)
            dec = entry.interpret(payload, ctx)
        except (PermissionDenied, AdapterError) as e:
            self.journal.append("refused", {"message_id": message_id, "reason": str(e)}, now_iso)
            return DeviceResult("refused", message_id, refusal=str(e))

        # perceived — сенсорное свидетельство: хеш provenance интерпретации
        self.ledger.record(message_id, "perceived", entry_id, now_iso,
                           method="sensor-evidence",
                           evidence=dec.provenance.steps[-1]["hash"])

        # --- 5. движок верности ---
        assessment = assess(core=dec.core, route=route, policy=self.policy)

        # --- 6. решение: критически неоднозначное НЕ доставляется ---
        if assessment.decision == "require_clarification":
            self.pending[message_id] = _Pending(dec.core, route, payload, sender,
                                                counterparty, purpose)
            qs = build_clarification(dec.core, assessment, self.policy)
            safe = build_safe_form(dec.core, assessment)
            self.journal.append("needs_clarification",
                                {"message_id": message_id,
                                 "overall_risk": assessment.overall_risk,
                                 "questions": len(qs["questions"])}, now_iso)
            return DeviceResult("needs_clarification", message_id,
                                route_info=_route_info(route), assessment=assessment,
                                questions=qs["questions"], safe_form=safe,
                                signed_message=signed)

        result = self._try_deliver(dec.core, exit_id, ctx, message_id, now_iso, route)
        result.route_info = _route_info(route)
        result.assessment = assessment
        result.signed_message = signed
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
        result = self._try_deliver(core, p.route.adapters[-1], ctx, message_id, at, p.route)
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
        return self.journal.ok() and self.consent.audit_ok() and self.broker.audit_ok()

    # ------------------------------------------------------------- доставка
    def _try_deliver(self, core, exit_id, ctx, message_id, at, route) -> DeviceResult:
        try:
            cap = _first_capability(self.adapters[exit_id].manifest)
            if cap:
                self.broker.log_use(exit_id, cap, ctx.purpose, at)
            enc = self.adapters[exit_id].render(core, ctx)
        except (PermissionDenied, AdapterError, DeviceRefusal) as e:
            self.journal.append("delivery_failed",
                                {"message_id": message_id, "reason": str(e)}, at)
            return DeviceResult("refused", message_id, refusal=f"DELIVERY_FAILED: {e}")
        self.delivered.add(message_id)
        self.journal.append("delivered", {"message_id": message_id, "via": exit_id,
                                          "evidence": enc.provenance.steps[-1]["hash"]}, at)
        return DeviceResult("delivered", message_id,
                            delivery={"payload": enc.payload,
                                      "provenance_ok": enc.provenance.chain_ok()})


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
