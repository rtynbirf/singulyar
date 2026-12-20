"""Тесты v3.5: работающий механизм — устройство, брокер, replay, уточняющий диалог.

Критерии приёмки (часть этапа 3.5 «runtime»), покрытые здесь:
- permission broker: установка адаптера fail closed без выданных владельцем
  возможностей; использование возможности пишется в аудит с хеш-цепочкой;
- устройство: полный конвейер подпись → replay → маршруты → authorize_v2 → SDK →
  верность → доставка; критически неоднозначное НЕ доставляется — устройство
  останавливает доставку и задаёт вопросы; ответ человека → переоценка → доставка;
- understood — только явным действием человека; до доставки подтверждать нечего;
- защита от повторов: дубликат — идемпотентный отказ; подделка с тем же
  idempotency_key — честный отказ;
- v3.6: честная граница v3.5 «≤ 2 звеньев» снята — многозвенный маршрут ведётся
  с реальными потерями переходов; структурно невозможная цепочка — отказ ДО
  исполнения; журнал устройства цел, подделка видна.
"""
import os, sys, subprocess
from datetime import datetime, timezone
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))

from runtime.device import HumanCommunicatorDevice, DeviceRefusal
from runtime.broker import PermissionBroker, PermissionDenied
from adapters.reference import PlainTextAdapter, LossyASRAdapter, ASR_LOSSES
from route_planner import Preferences
from core.consent import authorize_v2

UTC = timezone.utc
NOW = datetime(2026, 12, 13, 10, 0, 0, tzinfo=UTC)


def fails(fn, exc, text=None):
    try:
        fn()
    except exc as e:
        assert text is None or text in str(e), (text, str(e))
        return
    raise AssertionError("ожидался отказ")


def manifest_asr():
    return {"id": "asr-reference-lossy", "version": "1.0.0",
            "edges": [{"from": "audio", "to": "text", "latency_p50_ms": 120,
                       "latency_p95_ms": 400, "accuracy_estimate": 0.85,
                       "consent_of": ["self", "counterparty"], "loses": list(ASR_LOSSES)}],
            "permissions": [{"capability": "microphone", "purpose": "распознавание речи"}],
            "privacy_class": "trusted-edge",
            "sdk_contract": {"deterministic": True, "directions": ["decode"],
                             "conformance_probes": {
                                 "unknown": {"audio_tokens": ["zzq_unknown_probe"]},
                                 "ok": {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                                 "malformed": [{"text": "x"}]}}}


def manifest_text(from_node="text", to_node="user"):
    return {"id": f"text-reference-{from_node}", "version": "1.0.0",
            "edges": [{"from": from_node, "to": to_node, "latency_p50_ms": 2,
                       "latency_p95_ms": 10, "accuracy_estimate": 1.0,
                       "consent_of": ["self"], "loses": []}],
            "permissions": [], "privacy_class": "local",
            "sdk_contract": {"deterministic": True, "directions": ["decode", "encode"],
                             "conformance_probes": {
                                 "unknown": {"text": "zxqjkwфрагмент"},
                                 "ok": {"text": "Я приду в 18:00, Анна"},
                                 "malformed": [{"text": 5}]}}}


def build_device(grant_masha=True, grant_self=True):
    # Consent creation and send() must use the same explicit test clock.
    # The device default remains wall-clock time; only this fixture is patched.
    with patch("runtime.device._now_iso", return_value=NOW.isoformat()):
        dev = HumanCommunicatorDevice("vasya")
        dev.add_person("vasya")
        dev.add_person("masha")
        dev.grant_capability("microphone", "распознавание речи", "vasya")
        dev.install(manifest_asr(), LossyASRAdapter)
        dev.install(manifest_text(), PlainTextAdapter)
        if grant_self:
            dev.grant_consent("vasya", "recognize", "convey")
        if grant_masha:
            dev.grant_consent("masha", "recognize", "convey", recipient="vasya")
    return dev


# ---------- 1. Брокер: fail closed на установке и использовании ---------------------------
b = PermissionBroker()
fails(lambda: b.check_install("asr", manifest_asr()), PermissionDenied, "microphone")
b.grant("microphone", "распознавание речи", "vasya", "2026-12-13T10:00:00Z")
caps = b.check_install("asr", manifest_asr())
assert caps == ["microphone"]
fails(lambda: b.log_use("asr", "camera", "convey", "2026-12-13T10:00:01Z"), PermissionDenied, "camera")
b.log_use("asr", "microphone", "распознавание речи", "2026-12-13T10:00:02Z")
assert b.audit_ok()
b.chain.entries[0]["details"]["capability"] = "camera"      # подделка задним числом
assert not b.audit_ok()

# ---------- 2. Установка в устройство: без выданной возможности — отказ -------------------
dev0 = HumanCommunicatorDevice("vasya")
dev0.add_person("vasya")
fails(lambda: dev0.install(manifest_asr(), LossyASRAdapter), PermissionDenied, "microphone")
dev = build_device()
print("DEBUG consent records:", dev.consent.records)
print("DEBUG counterparty grant:", dev.consent.is_granted("masha", "recognize", "convey", "vasya", NOW))
routes_debug = dev.graph.routes("audio", "user", Preferences())
print("DEBUG routes:", [(r.consent_scopes, r.consent_needed, r.available, r.status) for r in routes_debug])
for route_debug in routes_debug:
    try:
        print("DEBUG authorize route:", authorize_v2(route_debug, dev.consent, dev.name, "masha", "convey", NOW, chosen_by_person=True))
    except Exception as exc:
        print("DEBUG authorize error:", repr(exc), route_debug.consent_scopes, route_debug.consent_needed)
assert {e.adapter_id for e in dev.graph.edges} == {"asr-reference-lossy", "text-reference-text"}
assert dev0.graph.edges == [], "отказ установки не должен мутировать граф (fail closed)"
assert dev.broker.audit_ok() and dev.consent.audit_ok()

# ---------- 3. Чистое сообщение: доставка с честным предупреждением ------------------------
r1 = dev.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
              counterparty="masha", chosen_by_person=True, now=NOW)
assert r1.status == "delivered", (r1.status, r1.refusal)
assert r1.warning and "порога предупреждения" in r1.warning
assert r1.delivery["provenance_ok"] is True
assert r1.signed_message["sender"] == "vasya" and "signature" in r1.signed_message
assert dev.ledger.perceived_confirmed(r1.message_id)
assert not dev.ledger.understood_confirmed(r1.message_id), "understood не ставится сам"

# ---------- 4. Согласия: без собеседника — отказ, без явного выбора — отказ ----------------
dev_no_c = build_device(grant_masha=False)
r = dev_no_c.send("vasya", {"audio_tokens": ["w_kto"]},
                  counterparty="masha", chosen_by_person=True, now=NOW)
assert r.status == "refused" and "CONSENT" in r.refusal and "собеседника" in r.refusal
dev_no_self = build_device(grant_self=False)
r = dev_no_self.send("vasya", {"audio_tokens": ["w_kto"]},
                     counterparty="masha", chosen_by_person=False, now=NOW)
assert r.status == "refused" and "CONSENT" in r.refusal
fails(lambda: dev.send("ghost", {"audio_tokens": ["w_kto"]}, counterparty="masha"),
      DeviceRefusal, "UNKNOWN_PERSON")

# ---------- 5. Критически неоднозначное: доставка ОСТАНОВЛЕНА, вопросы заданы --------------
r2 = dev.send("vasya", {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
              counterparty="masha", chosen_by_person=True, now=NOW)
assert r2.status == "needs_clarification", (r2.status, r2.refusal)
assert r2.delivery is None, "неоднозначное не должно доставляться"
assert r2.assessment.decision == "require_clarification"
cats = {q["category"] for q in r2.questions}
assert {"negation", "number"} <= cats
qn = next(q for q in r2.questions if q["category"] == "number")
assert set(qn["options"]) == {"пятнадцать", "пятьдесят"}
assert any(u["category"] == "number" for u in r2.safe_form["uncertain"])
assert dev.ledger.perceived_confirmed(r2.message_id)
assert not dev.ledger.understood_confirmed(r2.message_id)

# ---------- 6. Ответ человека → переоценка → доставка --------------------------------------
r3 = dev.answer_clarification(r2.message_id, {"negation": "не", "number": "пятнадцать"},
                              answered_by="vasya")
assert r3.status == "delivered", (r3.status, r3.refusal)
assert r3.delivery["payload"]["text"] == "я не пятнадцать [прийти?]"   # непрошеное уточнено человеком; модальность осталась честно помеченной
assert r3.assessment.decision != "require_clarification"
assert r2.message_id not in dev.pending
assert r3.warning is None or "порога" in (r3.warning or "")
fails(lambda: dev.answer_clarification(r2.message_id, {}, "vasya"), DeviceRefusal, "NO_PENDING")

# ---------- 7. understood: до доставки нечего понимать; авто — ValueError -------------------
fails(lambda: dev.confirm_understood("msg-never-sent", by="masha"), DeviceRefusal, "NOT_DELIVERED")
ev = dev.confirm_understood(r1.message_id, by="masha")
assert ev["kind"] == "understood" and ev["by"] == "masha" and ev["method"] == "explicit"
fails(lambda: dev.ledger.record("x", "understood", "автопилот", "2026-12-13T00:00:00Z", method="auto"),
      ValueError, "автоматически")

# ---------- 8. Replay: дубликат идемпотентен, подделка — честный отказ ----------------------
r_dup = dev.resubmit(r1.signed_message, now=NOW)
assert r_dup.status == "duplicate" and "дубликат" in r_dup.refusal
forged = dict(r2.signed_message)
forged["payload"] = {"audio_tokens": ["w_greet"]}
r_bad = dev.resubmit(forged, now=NOW)
assert r_bad.status == "refused" and r_bad.refusal.startswith("REPLAY:")
# подделка вскрывается раньше всего подписью (содержание уже не то, что подписано)
assert "подпись" in r_bad.refusal.lower() or "idempotency_key" in r_bad.refusal

# ---------- 9. v3.6: многозвенный маршрут (3 звена) — ведётся честно ------------------------
# (честная граница v3.5 «≤ 2 звеньев» снята в v3.6: ADR-017 уточнён; потери переходов
# между представлениями РЕАЛЬНЫ и измеряются движком верности)
dev3 = HumanCommunicatorDevice("vasya")
dev3.add_person("vasya"); dev3.add_person("masha")
dev3.grant_capability("microphone", "распознавание речи", "vasya")
dev3.install(manifest_asr(), LossyASRAdapter)                 # audio → text (decode)
dev3.install(manifest_text("text", "text2"), PlainTextAdapter)  # text → text2 (decode+encode)
dev3.install(manifest_text("text2", "user"), PlainTextAdapter)  # text2 → user (decode+encode)
dev3.grant_consent("vasya", "recognize", "convey")
dev3.grant_consent("masha", "recognize", "convey", recipient="vasya")
r = dev3.send("vasya", {"audio_tokens": ["w_greet"]}, counterparty="masha",
              chosen_by_person=True, now=NOW)
# «привет» (0.9) → представление text2 → повторная интерпретация (0.6) →
# честная пометка неуверенности «[привет?]» в выдаче получателю:
assert r.status == "delivered", (r.status, r.refusal)
assert "[привет?]" in r.delivery["payload"]["text"], r.delivery["payload"]
assert r.warning and "порога предупреждения" in r.warning
assert [h["op"] for h in r.delivery["hops"]] == ["interpret", "render", "interpret", "render"]

# честный отказ остаётся для структурно невозможной цепочки: промежуточное звено
# умеет только decode — ядро нечем отобразить, устройство отказывает до исполнения
dev4 = HumanCommunicatorDevice("vasya")
dev4.add_person("vasya"); dev4.add_person("masha")
dev4.grant_capability("microphone", "распознавание речи", "vasya")
dev4.install(manifest_asr(), LossyASRAdapter)                 # audio → text (decode)
m_noenc = manifest_text("text", "text2")
m_noenc["sdk_contract"]["directions"] = ["decode"]            # намеренно без encode
dev4.install(m_noenc, PlainTextAdapter)                       # text → text2 (только decode)
dev4.install(manifest_text("text2", "user"), PlainTextAdapter)
dev4.grant_consent("vasya", "recognize", "convey")
dev4.grant_consent("masha", "recognize", "convey", recipient="vasya")
r = dev4.send("vasya", {"audio_tokens": ["w_greet"]}, counterparty="masha",
              chosen_by_person=True, now=NOW)
assert r.status == "refused" and "UNSUPPORTED_ROUTE" in r.refusal
assert "цепочка невозможна" in r.refusal, r.refusal

# ---------- 10. Журнал устройства цел; подделка видна ---------------------------------------
assert dev.journal_ok()
kinds = [e["kind"] for e in dev.journal.entries]
for k in ("adapter_installed", "delivered", "needs_clarification",
          "clarification_answered", "duplicate", "understood"):
    assert k in kinds, k
dev.journal.entries[-2]["details"]["fake"] = True
assert not dev.journal_ok()

# ---------- 11. CLI устройства: демо-прогон механизма ---------------------------------------
p = subprocess.run([sys.executable, os.path.join(ROOT, "communicate.py"), "--demo"],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr[-2000:]
out = p.stdout
for marker in ("delivered", "needs_clarification", "ПРЕДУПРЕЖДЕНИЕ ВЕРНОСТИ",
               "ВОПРОС", "ПОДТВЕРДИЛА ПОНИМАНИЕ", "авто-understood невозможен",
               "журналы целы", "REVE=РЕВО"):
    assert marker in out, marker
print("OK v3.5: device pipeline, broker, replay, clarification dialog, honest limits — all tests passed")
