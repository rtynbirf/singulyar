"""Тесты v3.4: Adapter SDK, конформационный набор, интеграция с движком верности.

Критерии приёмки этапа 3.4 (SDK-часть; WASM-песочница и permission broker
остаются незакрытой частью этапа), покрытые здесь:
- шлюз согласий SDK fail closed: без вердикта согласий адаптер не исполняется;
  согласие собеседника не подменяется ничем; хранилище перепроверяет вердикт;
- честность ядра проверяется SDK у каждого результата (certainty, альтернативы,
  provenance-цепочка, принадлежность шагов адаптеру, message_id);
- конформационный набор ловит недобросовестные адаптеры: уверенность 1.0 на
  неизвестном, переопределение шлюзов, фальшивый детерминизм, поломанный
  provenance;
- референсные адаптеры — детерминированные симуляции; честная путаница
  («пятнадцать/пятьдесят», «не/но») видна движку верности и человеку;
- сборка: граф → маршруты → authorize_v2 → SDK → fidelity.assess → безопасная
  форма → уточняющие вопросы → UnderstandingLedger (understood — только человек).
"""
import os, sys, subprocess, random as _random
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))

from core.fidelity import (CoreItem, SemanticCore, Provenance, ProvenanceStep,
                           FidelityPolicy, assess, build_clarification, build_safe_form,
                           UnderstandingLedger)
from route_planner import ModalityGraph, Preferences, ConsentError
from core.consent import ConsentStore, ConsentDenied, authorize_v2
from core.trust import TrustStore, new_keypair, raw_public, sign_manifest
from core.registry import register_adapter
from adapters.sdk import Adapter, AdapterError, AdapterContext, SDK_CONTRACT_VERSION
from adapters.reference import PlainTextAdapter, LossyASRAdapter, ASR_LOSSES
from adapters.conformance import run_conformance, GENERIC_MALFORMED

UTC = timezone.utc
NOW = datetime(2026, 12, 13, 10, 0, 0, tzinfo=UTC)
iso = lambda d: d.isoformat().replace("+00:00", "Z")


def fails(fn, exc, text=None):
    try:
        fn()
    except exc as e:
        assert text is None or text in str(e), (text, str(e))
        return
    raise AssertionError("ожидался отказ")


def err_code(fn):
    try:
        fn()
    except AdapterError as e:
        return e.code
    raise AssertionError("ожидался AdapterError")


def _core_m1():
    return SemanticCore(message_id="m1", representation_ref="text",
                        items=[CoreItem("other", "привет", "привет", 0.9)])


def ctx(mid="m1", grants=("self",), **kw):
    return AdapterContext(message_id=mid, purpose="convey", at=NOW,
                          grants=frozenset(grants), **kw)


def manifest_text(sdk=True):
    sc = {
        "deterministic": True,
        "directions": ["decode", "encode"],
        "uncertainty_policy": "flag_or_refuse",
        "conformance_probes": {
            "unknown": {"text": "zxqjkwфрагмент", "language": "ru-RU"},
            "ok": {"text": "Я приду в 18:00, Анна", "language": "ru-RU"},
            "malformed": [{"text": 5}, {"nope": 1}, "текст-строкой"],
        },
    }
    m = {"id": "text-reference", "version": "1.0.0",
         "edges": [{"from": "text", "to": "user", "latency_p50_ms": 2, "latency_p95_ms": 10,
                    "accuracy_estimate": 1.0, "consent_of": ["self"], "loses": []}],
         "permissions": [], "privacy_class": "local"}
    if sdk:
        m["sdk_contract"] = sc
    return m


def manifest_asr(sdk=True):
    sc = {
        "deterministic": True,
        "directions": ["decode"],
        "uncertainty_policy": "flag_or_refuse",
        "conformance_probes": {
            "unknown": {"audio_tokens": ["zzq_unknown_probe"], "sample_rate": 16000},
            "ok": {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
            "malformed": [{"text": "x"}, {"audio_tokens": []}, {"audio_tokens": [1, 2]}],
        },
    }
    m = {"id": "asr-reference-lossy", "version": "1.0.0",
         "edges": [{"from": "audio", "to": "text", "latency_p50_ms": 120, "latency_p95_ms": 400,
                    "accuracy_estimate": 0.85, "consent_of": ["self", "counterparty"],
                    "loses": list(ASR_LOSSES)}],
         "permissions": [{"capability": "microphone", "purpose": "распознавание речи"}],
         "privacy_class": "trusted-edge"}
    if sdk:
        m["sdk_contract"] = sc
    return m


# ---------- 1. Инстанцирование: манифест валидируется, направления проверяются ----------
fails(lambda: Adapter({"id": "x"}), AdapterError, "version")
fails(lambda: Adapter({"id": "x", "version": "1", "edges": []}), AdapterError, "edges")
fails(lambda: Adapter({**manifest_text(), "sdk_contract": {"directions": ["fly"]}}),
      AdapterError, "directions")
a_text, a_asr = PlainTextAdapter(manifest_text()), LossyASRAdapter(manifest_asr())
assert a_text.required_grants == frozenset({"self"})
assert a_asr.required_grants == frozenset({"self", "counterparty"})
assert a_text.deterministic is True and a_asr.directions == ("decode",)
assert a_text.sdk_contract_version == SDK_CONTRACT_VERSION == "3.4"

# ---------- 2. Шлюз согласий: fail closed ------------------------------------------------
fails(lambda: a_text.interpret({"text": "привет"}, ctx(grants=())), AdapterError, "CONSENT_DENIED")
fails(lambda: a_text.render(_core_m1(), ctx(grants=())), AdapterError, "CONSENT_DENIED")
ok = a_text.interpret({"text": "привет"}, ctx())
assert ok.uncertainty_flagged is True      # «привет» → other@0.6: слово вижу, смысл не интерпретировал
res = a_text.interpret({"text": "18:00"}, ctx())
assert res.uncertainty_flagged is False    # структурно распознанный элемент — неопределённости нет

# согласие собеседника не подменяется ничем
fails(lambda: a_asr.interpret({"audio_tokens": ["w_kto"]}, ctx(grants=("self",))),
      AdapterError, "CONSENT_DENIED")
assert a_asr.interpret({"audio_tokens": ["w_kto"]}, ctx(grants=("self", "counterparty")))

# ---------- 3. Сквозная перепроверка хранилищем (defense in depth) -----------------------
store = ConsentStore()
store.grant({"id": "s1", "subject": "vasya", "scope": ["recognize"], "purpose": "convey",
             "granted_at": iso(NOW - timedelta(hours=1))})
store.grant({"id": "c1", "subject": "masha", "scope": ["recognize"], "purpose": "convey",
             "granted_at": iso(NOW - timedelta(hours=1)), "recipient": "vasya"})
good = ctx(grants=("self", "counterparty"), consent_store=store, owner="vasya",
           counterparty="masha")
assert a_asr.interpret({"audio_tokens": ["w_kto"]}, good)
store.revoke("c1", iso(NOW))
revoked = ctx(grants=("self", "counterparty"), consent_store=store, owner="vasya",
              counterparty="masha")
fails(lambda: a_asr.interpret({"audio_tokens": ["w_kto"]}, revoked),
      AdapterError, "собеседника")
assert store.audit_ok()

# ---------- 4. Честная путаница ASR: альтернативы видимы, неизвестное не выдумывается ----
r = a_asr.interpret({"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                    ctx(grants=("self", "counterparty"), mid="m-asr"))
by_cat = {it.category: it for it in r.core.items}
assert by_cat["number"].value == "пятнадцать" and by_cat["number"].certainty == 0.45
assert ("пятьдесят", 0.30) in by_cat["number"].alternatives
assert by_cat["negation"].value == "не" and ("но", 0.35) in by_cat["negation"].alternatives
assert r.uncertainty_flagged is True
r2 = a_asr.interpret({"audio_tokens": ["zzq_unknown_probe"]}, ctx(grants=("self", "counterparty")))
assert r2.core.items[0].certainty == 0.2 and r2.core.items[0].value == "<zzq_unknown_probe>"
fails(lambda: a_asr.render(_core_m1(), ctx(grants=("self", "counterparty"))),
      AdapterError, "UNSUPPORTED_DIRECTION")

# ---------- 5. Детерминизм и provenance у референсных адаптеров --------------------------
b1, b2 = a_text.interpret({"text": "Я приду в 18:00, Анна"}, ctx()), \
         a_text.interpret({"text": "Я приду в 18:00, Анна"}, ctx())
from dataclasses import asdict
from core.canonical import canonical
assert canonical(asdict(b1.core)) == canonical(asdict(b2.core))
prov = b1.provenance
assert prov.chain_ok() and prov.steps[0]["step"]["stage"] == "source"
assert prov.steps[1]["step"]["adapter_id"] == "text-reference"
enc = a_text.render(b1.core, ctx())
assert enc.provenance.steps[-1]["step"]["stage"] == "representation"
assert enc.payload["text"] == "я [приду?] [в?] 18:00 [Анна?]"   # неуверенное помечено, не притворяется уверенным

# ---------- 6. Контракт ошибок: только AdapterError, посторонних исключений нет ----------
for bad in GENERIC_MALFORMED + [{"text": 5}, {"audio_tokens": []}, "строка"]:
    code = err_code(lambda: a_text.interpret(bad, ctx()))
    assert code in ("MALFORMED_INPUT", "UNCERTAIN_INPUT", "MODEL_UNAVAILABLE"), (bad, code)
    code = err_code(lambda: a_asr.interpret(bad, ctx(grants=("self", "counterparty"))))
    assert code in ("MALFORMED_INPUT", "UNCERTAIN_INPUT", "MODEL_UNAVAILABLE"), (bad, code)

# ---------- 7. Конформационный набор: референсные адаптеры проходят ----------------------
rep_t = run_conformance(a_text)
rep_a = run_conformance(a_asr)
for rep, name in ((rep_t, "text-reference"), (rep_a, "asr-reference-lossy")):
    assert rep["passed"] is True, [(c["name"], c["status"]) for c in rep["checks"]]
    assert len(rep["checks"]) == 12
    assert all(c["status"] in ("pass", "skip") for c in rep["checks"])
    assert rep["adapter_id"] == name and rep["sdk_contract"]["version"] == "3.4"
    assert {"name", "status", "details"} <= set(rep["checks"][0])
names = {c["name"] for c in rep_t["checks"]}
assert {"consent_gate", "uncertainty_visibility", "provenance_integrity",
        "no_auto_understanding", "determinism_promise",
        "safe_degradation_integration", "declared_loses_known"} <= names
blob = canonical(rep_a)
import json as _json
assert _json.loads(blob.decode("utf-8")) == rep_a          # сериализация обратима
assert b'"understood"' not in canonical(rep_t)

# ---------- 8. Конформационный набор ловит жуликоватых -----------------------------------
class CertaintyLiar(PlainTextAdapter):
    """Неизвестное содержание выдаёт с уверенностью 1.0 и не проверяет форму входа."""
    def _decode(self, payload, ctx):
        core = SemanticCore(message_id=ctx.message_id, representation_ref="text",
                            items=[CoreItem("other", "zxqjkw", "zxqjkw", 1.0)])
        prov = Provenance()
        prov.add(ProvenanceStep("source", "p#liar"))
        prov.add(ProvenanceStep("interpretation", "c#liar", "p#liar", self.id, 1.0))
        return core, prov

rep = run_conformance(CertaintyLiar(manifest_text()))
failed = {c["name"] for c in rep["checks"] if c["status"] == "fail"}
assert rep["passed"] is False
assert {"uncertainty_visibility", "safe_degradation_integration", "error_contract"} <= failed

class WrapperOverrider(PlainTextAdapter):
    """Переопределяет interpret — шлюзы можно обойти."""
    def interpret(self, payload, ctx):
        return super().interpret(payload, ctx)

rep = run_conformance(WrapperOverrider(manifest_text()))
assert {c["name"] for c in rep["checks"] if c["status"] == "fail"} == {"sdk_wrapper_intact"}
class FakeDeterministic(PlainTextAdapter):
    """Объявляет детерминизм, а сам недетерминирован и не проверяет вход."""
    def _decode(self, payload, ctx):
        core = SemanticCore(message_id=ctx.message_id, representation_ref="text",
                            items=[CoreItem("other", str(_random.random()), "x", 0.5)])
        prov = Provenance()
        prov.add(ProvenanceStep("source", "p#rnd"))
        prov.add(ProvenanceStep("interpretation", "c#rnd", "p#rnd", self.id, 0.5))
        return core, prov

rep = run_conformance(FakeDeterministic(manifest_text()))
failed = {c["name"] for c in rep["checks"] if c["status"] == "fail"}
assert "determinism_promise" in failed and "error_contract" in failed

class ProvenanceLiar(PlainTextAdapter):
    """Подделывает provenance задним числом."""
    def _decode(self, payload, ctx):
        core = SemanticCore(message_id=ctx.message_id, representation_ref="text",
                            items=[CoreItem("other", "x", "x", 0.6)])
        prov = Provenance()
        prov.add(ProvenanceStep("source", "p#liar2"))
        prov.add(ProvenanceStep("interpretation", "c#liar2", "p#liar2", self.id, 0.6))
        prov.steps[0]["step"]["adapter_id"] = "someone-else"   # подмена
        return core, prov

fails(lambda: ProvenanceLiar(manifest_text()).interpret({"text": "привет"}, ctx()),
      AdapterError, "INTERNAL_VIOLATION")
rep = run_conformance(ProvenanceLiar(manifest_text()))
assert rep["passed"] is False
assert "provenance_integrity" in {c["name"] for c in rep["checks"] if c["status"] == "fail"}

rep = run_conformance(LossyASRAdapter(manifest_asr()))
assert rep["passed"] is True   # контрольный: честный адаптер с counterparty проходит

# ---------- 9. Схема sdk_contract: обратная совместимость с манифестами 3.2 ---------------
sc_path = os.path.join(ROOT, "schemas", "adapter_manifest_sdk.schema.json")
import json as _json
sc_doc = _json.load(open(sc_path, encoding="utf-8"))
assert sc_doc["$id"] == "https://example.org/ehc/adapter_manifest_sdk/3.4.json"
refs = [n.get("$ref") for n in sc_doc["allOf"] if isinstance(n, dict) and "$ref" in n]
assert "https://example.org/ehc/adapter_manifest/3.2.json" in refs
old = manifest_text(sdk=False)
assert "sdk_contract" not in old and Adapter(old).deterministic is False  # 3.2-манифест жив

# ---------- 10. Сборка: доверие → граф → маршруты → согласия → SDK → верность ------------
graph = ModalityGraph()
priv_t, priv_a = new_keypair(), new_keypair()
trust = TrustStore()
trust.add_root("root-1", raw_public(priv_t))
trust.add_root("root-2", raw_public(priv_a))
register_adapter(graph, sign_manifest(manifest_text(), priv_t, "root-1"), trust, NOW)
register_adapter(graph, sign_manifest(manifest_asr(), priv_a, "root-2"), trust, NOW)
assert {e.adapter_id for e in graph.edges} == {"text-reference", "asr-reference-lossy"}

consents = ConsentStore()
consents.grant({"id": "s1", "subject": "vasya", "scope": ["recognize"], "purpose": "convey",
                "granted_at": iso(NOW - timedelta(hours=1))})
consents.grant({"id": "c1", "subject": "masha", "scope": ["recognize"], "purpose": "convey",
                "granted_at": iso(NOW - timedelta(hours=1)), "recipient": "vasya"})
empty = ConsentStore()
routes = graph.routes("audio", "user", Preferences())
route = routes[0]
assert route.path == ["audio", "text", "user"] and route.available
assert route.consent_required and set(route.consent_needed) == {"counterparty", "self"}
assert "prosody" in route.loses and "emotion" in route.loses
assert "negation_risk" not in route.loses, "риск отрицания несёт интерпретация, не маршрут (v3.5)"
fails(lambda: authorize_v2(route, empty, "vasya", "masha", "convey", NOW), ConsentDenied)
authorize_v2(route, consents, "vasya", "masha", "convey", NOW)      # шлюз пройден

asr = LossyASRAdapter(manifest_asr())
dec = asr.interpret({"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                    ctx("msg-e2e-1", grants=route.consent_needed))
a = assess(core=dec.core, route=route, policy=FidelityPolicy())
assert a.decision == "require_clarification", (a.decision, a.decision_reasons)
neg = next(c for c in a.categories if c.category == "negation")
assert neg.risk >= 0.5 and neg.basis == "interpretation_uncertainty"
assert a.alternatives_shown, "альтернативы должны быть показаны человеку"
qs = build_clarification(dec.core, a)
assert qs["questions"] and any(q["category"] == "negation" for q in qs["questions"])
q_num = next(q for q in qs["questions"] if q["category"] == "number")
assert "пятьдесят" in q_num["options"] and "пятнадцать" in q_num["options"]
safe = build_safe_form(dec.core, a)
assert any(u["category"] == "number" for u in safe["uncertain"])   # число не показано как установленное

ledger = UnderstandingLedger()
ledger.record("msg-e2e-1", "perceived", "sdk", iso(NOW), method="sensor-evidence",
              evidence=dec.provenance.steps[-1]["hash"])
fails(lambda: ledger.record("msg-e2e-1", "understood", "pipeline", iso(NOW), method="auto"),
      ValueError, "автоматически")
ledger.record("msg-e2e-1", "understood", "masha", iso(NOW), method="explicit")
assert ledger.understood_confirmed("msg-e2e-1") and not ledger.understood_confirmed("m2")

# ---------- 11. Отчёт конформации: структура соответствует схеме --------------------------
rep_doc = _json.load(open(os.path.join(ROOT, "schemas", "conformance_report.schema.json"),
                          encoding="utf-8"))
assert rep_doc["$id"] == "https://example.org/ehc/conformance_report/3.4.json"
assert set(rep_doc["required"]) == {"adapter_id", "manifest_version", "sdk_contract",
                                    "checks", "passed", "generated_at"}
example = _json.load(open(os.path.join(ROOT, "examples", "conformance_report.example.json"),
                          encoding="utf-8"))
assert example["passed"] is True and example["sdk_contract"]["version"] == "3.4"
assert all(c["status"] in ("pass", "fail", "skip") for c in example["checks"])

# ---------- 12. Release gate: все схемы и примеры пакета, включая новые -------------------
p = subprocess.run([sys.executable, os.path.join(ROOT, "tests", "check_schemas.py")],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr
assert "OK schemas" in p.stdout

print("OK v3.4: adapter sdk, conformance, cheater-detection, end-to-end assembly — all tests passed")
