"""Тесты v3.3: Semantic Fidelity Engine, калибровка, ADR-002, ADR-010.

Критерии приёмки этапа 3.3, покрытые здесь:
- тесты отдельно измеряют отрицание, время, местоимения/субъекта, числа, имена,
  пропуски, просодию и добавленное содержание;
- метрики публикуются по группам (язык, модальность, категория), а не только среднее;
- калибровка оценивается ECE/reliability-бинами и проверяется на отложенных данных;
- ошибки и пределы применимости видимы пользователю (decision_reasons, thresholds,
  alternatives_shown, notes по всем основаниям);
- автоматическое предположение о понимании не заменяет явное подтверждение человека
  (understood ставится только явным действием человека).
"""
import os, sys, random as _random
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))

from core.fidelity import (CATEGORIES, CoreItem, SemanticCore, Provenance, ProvenanceStep,
                           FidelityPolicy, assess, diff_cores, prior_from_route,
                           build_clarification, build_safe_form, UnderstandingLedger,
                           is_critical, LOSE_TOKEN_PRIORS)
from core.calibration import (reliability_bins, ece, brier, holdout_split, evaluate_held_out,
                              CalibrationRegistry, CalibrationRecord, route_fidelity_model,
                              group_metrics)
from route_planner import ModalityGraph, Edge, Preferences, authorize, ConsentError
from core.consent import ConsentStore, authorize_v2, ConsentDenied

UTC = timezone.utc
NOW = datetime(2026, 12, 12, 10, 0, 0, tzinfo=UTC)
iso = lambda d: d.isoformat().replace("+00:00", "Z")


def fails(fn, exc, text=None):
    try:
        fn()
    except exc as e:
        assert text is None or text in str(e), (text, str(e))
        return
    raise AssertionError("ожидался отказ")


# ---------- 1. Таксономия: категории приёмки присутствуют и размечены ----------
for cat in ("negation", "time", "person", "number", "name", "omission", "prosody",
            "place", "modality", "emotion", "gesture", "addition", "other"):
    assert cat in CATEGORIES, cat
assert is_critical("negation") and is_critical("number") and is_critical("omission")
assert not is_critical("prosody") and not is_critical("emotion") and not is_critical("other")
# критичность строго определена: тихое искажение этих категорий недопустимо
for cat in ("negation", "number", "person", "time", "place", "name", "omission", "modality"):
    assert CATEGORIES[cat]["critical"], cat

# ---------- 2. Provenance: цепочка «источник → интерпретация → преобразование → представление» ----------
p = Provenance()
p.add(ProvenanceStep("source", "payload#audio-1"))
p.add(ProvenanceStep("interpretation", "core#text-ru", "payload#audio-1", "asr-local", 0.95, model_version="1.0.0"))
p.add(ProvenanceStep("transform", "core#text-ru-norm", "core#text-ru", "normalizer", 0.99))
p.add(ProvenanceStep("representation", "repr#braille", "core#text-ru-norm", "braille", 0.99))
assert p.chain_ok() and len(p.steps) == 4

fails(lambda: p.add(ProvenanceStep("transform", "x", "core#missing", "bad")), ValueError, "output_ref")
fails(lambda: p.add(ProvenanceStep("interpretation", "y", "repr#braille", "bad")), ValueError, "назад")
fails(lambda: p.add(ProvenanceStep("unknown-stage", "z", None)), ValueError, "этап")
empty = Provenance()
fails(lambda: empty.add(ProvenanceStep("transform", "x", "y")), ValueError, "source")
fails(lambda: empty.add(ProvenanceStep("interpretation", "x", "y")), ValueError, "source")

q = Provenance()
q.add(ProvenanceStep("source", "p1"))
q.add(ProvenanceStep("interpretation", "c1", "p1", "a", 0.9))
q.steps[0]["step"]["confidence"] = 0.1          # подделка задним числом
assert not q.chain_ok()

# ---------- 3. Back-translation: каждая категория ошибок измеряется отдельно ----------
def core(items, mid="m1"):
    return SemanticCore(message_id=mid, representation_ref="text-ru", language="ru-RU",
                        modality="text", items=items)

orig = core([
    CoreItem("person", "я", "Я"),
    CoreItem("negation", "утверждение", "приду"),
    CoreItem("number", "6", "в шесть"),
    CoreItem("time", "18:00", "в шесть", certainty=0.6, alternatives=[("06:00", 0.4)]),
    CoreItem("name", "анна", "Анне"),
])

def flip_negation():
    return core([
        CoreItem("person", "я", "Я"),
        CoreItem("negation", "отрицание", "не приду"),
        CoreItem("number", "6", "в шесть"),
        CoreItem("time", "18:00", "в шесть"),
        CoreItem("name", "анна", "Анне"),
    ])

# отрицание — изменено, критическая категория, риск 1.0
d_neg = [x for x in diff_cores(orig, flip_negation()) if x.category == "negation"]
assert d_neg and d_neg[0].kind == "changed" and d_neg[0].original == "утверждение"
a_neg = assess(orig, back=flip_negation())
cneg = [c for c in a_neg.categories if c.category == "negation"][0]
assert cneg.risk == 1.0 and cneg.basis == "back_translation"
assert a_neg.decision == "require_clarification"
assert any("критическая" in r for r in a_neg.decision_reasons)

# число — изменено
d_num = [x for x in diff_cores(orig, core([*orig.items[:2], CoreItem("number", "7", "в семь"),
                                           *orig.items[3:]])) if x.category == "number"]
assert d_num and d_num[0].kind == "changed" and d_num[0].back == "7"

# время — пропущено
d_time = [x for x in diff_cores(orig, core([*orig.items[:3], orig.items[4]])) if x.category == "time"]
assert d_time and d_time[0].kind == "missing" and d_time[0].original == "18:00"

# субъект/местоимение — изменено («я» → «мы»)
d_per = [x for x in diff_cores(orig, core([CoreItem("person", "мы", "Мы"), *orig.items[1:]])) if x.category == "person"]
assert d_per and d_per[0].kind == "changed" and d_per[0].back == "мы"

# имя — изменено
d_name = [x for x in diff_cores(orig, core([*orig.items[:4], CoreItem("name", "мария", "Марии")])) if x.category == "name"]
assert d_name and d_name[0].kind == "changed"

# пропуск существенного (omission как категория содержания)
with_om = core([*orig.items, CoreItem("omission", "встреча в библиотеке", "после этого")])
d_om = [x for x in diff_cores(with_om, core(orig.items)) if x.category == "omission"]
assert d_om and d_om[0].kind == "missing"

# просодия — добавлена при обратном переводе (addition)
d_pros = [x for x in diff_cores(orig, core([*orig.items, CoreItem("prosody", "ирония", "—")])) if x.category == "prosody"]
assert d_pros and d_pros[0].kind == "added"

# совпадение по всем категориям — риск 0, решение «proceed»
simple = core([CoreItem("person", "я", "Я"), CoreItem("number", "6", "шесть")])
same = assess(simple, back=core([CoreItem("person", "я", "Я"), CoreItem("number", "6", "шесть")]))
assert same.decision == "proceed" and same.overall_risk == 0.0 and same.categories == []

# ---------- 4. Пороги, критические категории и видимость неопределённости ----------
pol = FidelityPolicy()
mid = assess(core([CoreItem("number", "6", "шесть", certainty=0.7)]))       # риск 0.3 → зона предупреждения
assert mid.decision == "proceed_with_warning"
assert abs(mid.overall_risk - 0.3) < 1e-9
assert mid.risk_model == "uncalibrated_weighted_mean"
assert mid.thresholds == {"proceed_below": 0.2, "clarify_above": 0.6, "critical_clarify_above": 0.5}

# критическая категория с риском выше порога — уточнение, даже если среднее ниже clarify_above
amb = core([CoreItem("negation", "утверждение", "приду", certainty=0.45, alternatives=[("отрицание", 0.55)])])
a_amb = assess(amb)
cat_neg = [c for c in a_amb.categories if c.category == "negation"][0]
assert cat_neg.risk == 0.55 and cat_neg.basis == "interpretation_uncertainty"
assert a_amb.decision == "require_clarification"
assert a_amb.alternatives_shown and a_amb.alternatives_shown[0]["category"] == "negation"
assert a_amb.requires_human_confirmation is True

# высокое среднее — тоже уточнение; здесь уточнение вызывает именно правило критической категории:
# средний риск 0.5 < clarify_above (0.6), но обе категории критические с риском 0.5 ≥ 0.5
high = assess(core([CoreItem("number", "6", "шесть", certainty=0.5), CoreItem("person", "я", "Я", certainty=0.5)]))
assert high.decision == "require_clarification"
assert high.overall_risk < pol.clarify_above                       # среднее само по себе не дотягивает
assert any("критическая" in r for r in high.decision_reasons)      # причина — критические категории

# калиброванное основание заменяет собой эвристику по категории
cal = assess(core([CoreItem("number", "6", "шесть", certainty=0.7)]), calibrated={"number": 0.9})
cnum = [c for c in cal.categories if c.category == "number"][0]
assert cnum.risk == 0.9 and cnum.basis == "calibrated" and cal.risk_model == "calibrated_weighted_mean"

# ---------- 5. Уточняющий диалог и безопасная деградация ----------
cl = build_clarification(amb, a_amb)
assert cl["message_id"] == "m1" and cl["questions"]
qq = cl["questions"][0]
assert qq["category"] == "negation" and "утверждение или отрицание" in qq["question"]
assert qq["options"] == ["утверждение", "отрицание"]

sf = build_safe_form(amb, a_amb)
assert sf["statements"] == [] and sf["uncertain"][0]["alternatives"] == ["отрицание"]
assert "understood" not in str(sf).lower()
sf_ok = build_safe_form(core([CoreItem("person", "я", "Я", certainty=1.0)]),
                        assess(core([CoreItem("person", "я", "Я")])))
assert sf_ok["statements"] == [{"category": "person", "value": "я"}]

# ---------- 6. События понимания: understood — только явное действие человека ----------
led = UnderstandingLedger()
led.record("m1", "perceived", "device-eye-1", iso(NOW), method="sensor", evidence="взгляд зафиксирован")
assert led.perceived_confirmed("m1") and not led.understood_confirmed("m1")
fails(lambda: led.record("m1", "understood", None, iso(NOW), method="auto"), ValueError, "автоматически")
fails(lambda: led.record("m1", "understood", "system", iso(NOW), method="inferred"), ValueError, "принцип 11")
fails(lambda: led.record("m1", "delivered", "sys", iso(NOW)), ValueError, "perceived/understood")
led.record("m1", "understood", "boris", iso(NOW), method="explicit_choice")
assert led.understood_confirmed("m1") and not led.understood_confirmed("m2")

# ---------- 7. Маршрутные приоры: заявленные потери → категории; агрегация максимумом ----------
g = ModalityGraph()
g.register([Edge("speech-ru", "text-ru", 300, 600, 0.94, 0.5, "local", ("ru-RU",),
                 (), ("prosody", "negation_risk"), "asr-local")])
r = g.routes("speech-ru", "text-ru")[0]
prior = prior_from_route(r)
assert prior["prosody"].risk == 0.5 and prior["prosody"].basis == "declared_loses"
assert prior["negation"].risk == 0.7
# неизвестный токен потерь — расширяемая таксономия, базовый prior
g.register([Edge("text-ru", "vibro", 40, 80, 0.9, 0.1, "local", (), (), ("чего-то_нестандартного",), "vibro-x")])
rv = [x for x in g.routes("speech-ru", "vibro") if x.path[-1] == "vibro"][0]
pv = prior_from_route(rv)
assert pv["other"].risk == 0.5 and "нестандартного" in pv["other"].notes[0]

# оценка комбинирует приоры и back-translation: итог по категории — максимум, все основания в notes
a_comb = assess(orig, route=r, back=flip_negation())
cats = {c.category: c for c in a_comb.categories}
assert cats["prosody"].risk == 0.5 and cats["prosody"].basis == "declared_loses"
assert cats["negation"].risk == 1.0 and cats["negation"].basis == "back_translation"
assert any("declared_loses" in n for n in cats["negation"].notes)
assert a_comb.decision == "require_clarification"

# ---------- 8. Калибровка: ECE, бины, held-out ----------
rng = _random.Random(7)
scores, outcomes = [], []
for _ in range(4000):
    s = rng.uniform(0.05, 0.95)
    scores.append(s)
    outcomes.append(1 if rng.random() < s else 0)
assert ece(scores, outcomes, n_bins=10) < 0.05                      # откалиброванный генератор
assert brier(scores, outcomes) < 0.25

sk_s = [0.9] * 1000
sk_o = [1 if i % 2 else 0 for i in range(1000)]                     # уверенность 0.9 при точности 0.5
assert ece(sk_s, sk_o, n_bins=10) > 0.3
bins = reliability_bins(sk_s, sk_o)
assert len(bins) == 10 and bins[9]["count"] == 1000
assert abs(bins[9]["mean_score"] - 0.9) < 1e-9 and abs(bins[9]["frac_positive"] - 0.5) < 1e-9

res = evaluate_held_out(scores, outcomes, frac=0.3, seed=42)
assert res["n_train"] == 2800 and res["n_test"] == 1200
assert 0 <= res["test_ece"] < 0.08
assert res == evaluate_held_out(scores, outcomes, frac=0.3, seed=42)   # воспроизводимость
res_other = evaluate_held_out(scores, outcomes, frac=0.3, seed=43)
assert res_other["test_ece"] != res["test_ece"] or res_other["n_test"] == res["n_test"]

# ---------- 9. Реестр калибровок и сквозная модель маршрута ----------
reg = CalibrationRegistry()
reg.add(CalibrationRecord("asr-local", "asr", "ru-RU", "speech", "1.0.0", 4000, 0.02,
                          "2026-12-12T00:00:00Z", "synthetic_reference"))
assert reg.lookup("asr-local") is not None
assert reg.lookup("asr-local", language="ru-RU", modality="speech") is not None
assert reg.lookup("asr-local", language="en-US") is None             # другое язык — нет записи
assert reg.lookup("braille") is None

assert route_fidelity_model(r, reg) == "end_to_end_fidelity_calibrated"
g.register([Edge("text-ru", "braille-ru", 10, 30, 0.995, 0.1, "local", ("ru-RU",), (), (), "braille")])
rb = [x for x in g.routes("speech-ru", "braille-ru") if x.adapters == ["asr-local", "braille"]][0]
assert route_fidelity_model(rb, reg) == "partially_calibrated_fidelity"
g.register([Edge("text-ru", "display-hi", 5, 15, 0.99, 0.1, "local", (), (), (), "hi-display")])
rh = [x for x in g.routes("speech-ru", "display-hi") if x.adapters == ["asr-local", "hi-display"]][0]
assert route_fidelity_model(rh, CalibrationRegistry()) == "uncalibrated_fidelity_prior"

# ---------- 10. Групповые метрики: без «одного среднего» ----------
entries = [
    {"language": "ru-RU", "modality": "speech", "category": "negation", "risk": 0.9,
     "decision": "require_clarification", "critical": True},
    {"language": "ru-RU", "modality": "text", "category": "prosody", "risk": 0.2,
     "decision": "proceed", "critical": False},
    {"language": "en-US", "modality": "text", "category": "negation", "risk": 0.1,
     "decision": "proceed", "critical": True},
]
gm = group_metrics(entries)
assert set(gm) == {"language", "modality", "category"}
assert gm["language"]["ru-RU"]["count"] == 2 and gm["language"]["en-US"]["count"] == 1
assert gm["category"]["negation"]["critical_rate"] == 1.0
assert gm["category"]["negation"]["mean_risk"] == 0.5
assert gm["modality"]["speech"]["clarify_rate"] == 1.0
assert gm["modality"]["text"]["clarify_rate"] == 0.0
# средняя по всей выборке без разбивки намеренно не возвращается
assert "overall" not in gm and "all" not in gm

# ---------- 11. ADR-002: независимые измерения маршрута ----------
g2 = ModalityGraph()
g2.register([Edge("speech-ru", "text-ru", 100, 5000, 0.9, 1.0, "cloud", ("ru-RU",),
                  ("counterparty",), ("prosody",), "asr-cloud-x")])
prefs = Preferences(allowed_privacy=("local",), max_latency_p95_ms=1000)
rr = g2.routes("speech-ru", "text-ru", prefs)[0]
assert rr.available is True
assert rr.within_preferences is False            # приватность и задержка
assert rr.consent_required is True               # согласие собеседника
assert rr.status == "outside_preferences"        # совместимое значение: прежний приоритет
assert any("согласие" in x for x in rr.reasons)  # причина согласия сохранена вместе с предпочтениями

cs = ConsentStore()
cs.grant({"id": "cc1", "subject": "boris", "scope": ["recognize", "cloud"], "purpose": "chat",
          "recipient": "anna", "granted_at": iso(NOW - timedelta(hours=1))})
fails(lambda: authorize_v2(rr, cs, "anna", "boris", "chat", NOW), ConsentDenied, "вне предпочтений")
# явный выбор человека + действующее согласие собеседника: оба измерения независимы — исполняется
assert authorize_v2(rr, cs, "anna", "boris", "chat", NOW, chosen_by_person=True)
# согласие собеседника не заменяется даже явным выбором человека
fails(lambda: authorize_v2(rr, ConsentStore(), "anna", "boris", "chat", NOW, chosen_by_person=True),
      ConsentDenied, "собеседника")

# недоступный маршрут остаётся недоступным независимо от предпочтений
g2.register([Edge("text-ru", "vibro", 40, 80, 0.9, 0.1, "local", ("ru-RU",), (), (), "vibro-off", available=False)])
rv2 = [x for x in g2.routes("text-ru", "vibro")][0]
assert rv2.available is False and rv2.status == "unavailable"
fails(lambda: authorize_v2(rv2, cs, "anna", None, "chat", NOW, chosen_by_person=True), ConsentDenied, "недоступен")

# ---------- 12. ADR-010: неизвестный класс приватности отклоняется при регистрации ----------
g3 = ModalityGraph()
fails(lambda: g3.register([Edge("a", "b", 1, 2, 0.9, privacy="haptic")]), ValueError, "приватности")
assert g3.edges == []
g3.privacy_order["haptic"] = 3                    # таксономия расширяемая
g3.register([Edge("a", "b", 1, 2, 0.9, privacy="haptic")])
r_h = g3.routes("a", "b")[0]
assert r_h.worst_privacy == "haptic"
# сравнение с предпочтениями по расширяемому порядку
r_h2 = g3.routes("a", "b", Preferences(allowed_privacy=("local", "trusted-edge", "cloud")))[0]
assert r_h2.within_preferences is False and "haptic" in r_h2.reasons[0]

# ---------- 13. Валидация рёбер ----------
fails(lambda: Edge("a", "b", 1, 2, 1.5), ValueError, "accuracy")
fails(lambda: Edge("a", "b", -1, 2, 0.9), ValueError, "отрицательными")

# ---------- 14. Совместимость старого шлюза authorize() ----------
g4 = ModalityGraph()
g4.register([Edge("video-sign", "text-ru", 500, 900, 0.9, 1.0, "local", (), ("counterparty",),
                  ("gesture_nuance",), "sign-asr")])
r_legacy = g4.routes("video-sign", "text-ru")[0]
assert r_legacy.status == "needs_consent" and r_legacy.consent_required is True
try:
    authorize(r_legacy, granted=set()); assert False
except ConsentError:
    pass
assert authorize(r_legacy, granted={"counterparty"})

print("OK v3.3: fidelity engine, calibration, ADR-002, ADR-010 — all tests passed")
