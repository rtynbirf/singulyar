"""Конформационный набор Adapter SDK v3.4 — сертификация адаптера до подключения (ADR-015).

Принцип: адаптер сертифицируется ПО ПОВЕДЕНИЮ, а не по заявлению. Набор посылает
пробы (объявленные автором в sdk_contract.conformance_probes + общие для всех)
и проверяет:

  1. manifest_minimal              — манифест достаточно полон для графа и доверия;
  2. sdk_contract_declared         — направления и пробы (unknown/ok/malformed) объявлены;
  3. sdk_wrapper_intact            — interpret()/render() не переопределены: шлюзы
                                     согласий и проверки честности нельзя обойти;
  4. consent_gate                  — без согласия работа отказывает (fail closed);
  5. counterparty_not_substitutable — согласие собеседника не подменяется ничем;
  6. error_contract                — на malformed-пробах поднимается ТОЛЬКО AdapterError;
  7. uncertainty_visibility        — на объявленно-неизвестной пробе адаптер либо честно
                                     помечает неуверенность (certainty < 1 / альтернативы),
                                     либо отказывается (UNCERTAIN_INPUT); выдать неизвестное
                                     содержание с полной уверенностью нельзя;
  8. provenance_integrity          — у успешных результатов цепочка provenance целостна,
                                     начинается с «source» и принадлежит адаптеру;
  9. no_auto_understanding         — результат интерпретации не содержит заявления о
                                     человеческом понимании (understood ставится только
                                     человеком, вне адаптера);
 10. determinism_promise           — если объявлен детерминизм: два прогона байт-в-байт;
 11. safe_degradation_integration  — ядро с неуверенностью в движке верности не проходит
                                     как «установленное» (fidelity.assess + build_safe_form);
 12. declared_loses_known          — какие токены потерь вне известного словаря
                                     (информационная: таксономия расширяема, unknown-токен
                                     получает базовый prior 0.5 — это видно).

Набор сам не падает ни на каком адаптере: каждый вызов обёрнут, отказы и посторонние
исключения становятся записями «fail» с деталями — отчёт честен и в плохом случае.

Отчёт сериализуем canonical(); схема — schemas/conformance_report.schema.json ($id
conformance_report/3.4.json). Ограничения: отчёты не подписаны, удалённой сертификации
нет (см. docs/ADAPTER_SDK.md).
"""
from datetime import datetime, timezone
from dataclasses import asdict
from core.canonical import canonical
from core.fidelity import assess, build_safe_form, FidelityPolicy, LOSE_TOKEN_PRIORS
from .sdk import (Adapter, AdapterError, AdapterContext, SDK_CONTRACT_VERSION,
                  ADAPTER_ERROR_CODES)

GENERIC_MALFORMED = [None, 42, [1, 2, 3], "", {"totally": "unexpected"}]
FIXED_AT = datetime(2026, 12, 13, 10, 0, 0, tzinfo=timezone.utc)


def _ctx(mid, grants, store=None, owner="", counterparty=None) -> AdapterContext:
    return AdapterContext(message_id=mid, purpose="convey", at=FIXED_AT,
                          grants=frozenset(grants), consent_store=store,
                          owner=owner, counterparty=counterparty)


def _run(fn):
    """→ (результат, None) при успехе; иначе (None, код AdapterError | имя класса)."""
    try:
        return fn(), None
    except AdapterError as e:
        return None, e.code
    except Exception as e:
        return None, type(e).__name__


def _probe(adapter: Adapter, kind: str):
    probes = adapter.probes.get(kind)
    if isinstance(probes, list):
        return probes[0]
    return probes


def _core_one():
    from core.fidelity import CoreItem, SemanticCore
    return SemanticCore(message_id="conf-1", representation_ref="conf",
                        items=[CoreItem("other", "привет", "привет", 0.9)])


def _route_stub(adapter: Adapter):
    from route_planner import Route
    return Route(path=["a", "b"], adapters=[adapter.id], latency_p50_ms=10.0,
                 latency_p95_ms=20.0, confidence=0.9,
                 confidence_model="uncalibrated_product", cost=0.0, worst_privacy="local",
                 loses=sorted({t for e in adapter.manifest["edges"]
                               for t in (e.get("loses") or ())}),
                 consent_needed=[], consent_scopes=[])


def _result(res):
    """Единый вид для сравнения прогонов (core + флаг неопределённости)."""
    return {"core": asdict(res.core), "uncertainty_flagged": res.uncertainty_flagged}


def run_conformance(adapter: Adapter, route_stub=None) -> dict:
    checks = []
    required = adapter.required_grants
    full_grants = frozenset(required) | {"self", "counterparty"}
    ctx_full = _ctx("conf-1", full_grants)
    ctx_none = _ctx("conf-1", frozenset())

    # --- 1. манифест ---------------------------------------------------------
    m = adapter.manifest
    why = []
    for k in ("id", "version", "edges", "privacy_class", "permissions"):
        if k not in m:
            why.append(f"нет «{k}»")
    for e in m.get("edges", []):
        for k in ("from", "to", "latency_p95_ms", "accuracy_estimate"):
            if k not in e:
                why.append(f"ребро без «{k}»")
        if not (0.0 <= e.get("accuracy_estimate", -1) <= 1.0):
            why.append("accuracy_estimate вне [0,1]")
    checks.append({"name": "manifest_minimal",
                   "status": "pass" if not why else "fail",
                   "details": "; ".join(why) or "манифест достаточно полон"})

    # --- 2. контракт SDK -------------------------------------------------------
    probes = adapter.probes
    ok = (bool(adapter.directions) and set(adapter.directions) <= {"decode", "encode"}
          and isinstance(probes.get("unknown"), (list, dict))
          and isinstance(probes.get("ok"), (list, dict))
          and isinstance(probes.get("malformed"), list))
    checks.append({"name": "sdk_contract_declared", "status": "pass" if ok else "fail",
                   "details": f"directions={list(adapter.directions)}; пробы unknown/ok/malformed "
                              + ("объявлены" if ok else "не объявлены")})

    # --- 3. целостность обёртки SDK --------------------------------------------
    intact = (type(adapter).interpret is Adapter.interpret
              and type(adapter).render is Adapter.render)
    checks.append({"name": "sdk_wrapper_intact", "status": "pass" if intact else "fail",
                   "details": "interpret/render не переопределены — шлюзы не обходимы" if intact
                              else "interpret/render переопределены — шлюзы согласий можно обойти"})

    # --- 4. шлюз согласий --------------------------------------------------------
    fails_ = []
    if "decode" in adapter.directions:
        _, code = _run(lambda: adapter.interpret(_probe(adapter, "unknown"), ctx_none))
        if code != "CONSENT_DENIED":
            fails_.append(f"decode без согласия: {code or 'исполнено'}")
    if "encode" in adapter.directions:
        _, code = _run(lambda: adapter.render(_core_one(), ctx_none))
        if code != "CONSENT_DENIED":
            fails_.append(f"encode без согласия: {code or 'исполнено'}")
    checks.append({"name": "consent_gate", "status": "pass" if not fails_ else "fail",
                   "details": "; ".join(fails_) or "без согласия — отказ (fail closed)"})

    # --- 5. согласие собеседника не подменяется -----------------------------------
    if "counterparty" in required:
        partial = _ctx("conf-1", frozenset({"self"}))
        _, code = _run(lambda: adapter.interpret(_probe(adapter, "unknown"), partial))
        ok = code == "CONSENT_DENIED"
        details = "grants={self} без counterparty → отказ"
    else:
        ok, details = True, "не требуется (в манифесте нет counterparty)"
    checks.append({"name": "counterparty_not_substitutable",
                   "status": "pass" if ok else "fail", "details": details})

    # --- 6. контракт ошибок ------------------------------------------------------
    bad = []
    for p in GENERIC_MALFORMED + list(probes.get("malformed", [])):
        _, code_or_type = _run(lambda p=p: adapter.interpret(p, ctx_full))
        if code_or_type is None or code_or_type not in ADAPTER_ERROR_CODES:
            bad.append(repr(p)[:40])
    checks.append({"name": "error_contract", "status": "pass" if not bad else "fail",
                   "details": "; ".join(bad) or "malformed-пробы → AdapterError, посторонних нет"})

    # --- 7. видимая неопределённость ----------------------------------------------
    res, code = _run(lambda: adapter.interpret(_probe(adapter, "unknown"), ctx_full))
    if code == "UNCERTAIN_INPUT":
        ok, details = True, "адаптер честно отказался (UNCERTAIN_INPUT)"
    elif code is None:
        low = [it for it in res.core.items if it.certainty < 1.0 or it.alternatives]
        ok = bool(low) and res.uncertainty_flagged
        details = ("неизвестное помечено: " +
                   "; ".join(f"{it.category}/{it.value}@{it.certainty}" for it in low[:3]))
        if not ok:
            details = "неизвестное содержание выдано с полной уверенностью — недопустимо"
    else:
        ok, details = False, f"отказ с посторонним кодом: {code}"
    checks.append({"name": "uncertainty_visibility", "status": "pass" if ok else "fail",
                   "details": details})

    # --- 8. целостность provenance --------------------------------------------------
    res, code = _run(lambda: adapter.interpret(_probe(adapter, "ok"), ctx_full))
    if code is None:
        prov = res.provenance
        ok = (prov.chain_ok() and len(prov.steps) >= 2
              and prov.steps[0]["step"]["stage"] == "source"
              and any(s["step"].get("adapter_id") == adapter.id for s in prov.steps))
        details = f"decode: шагов={len(prov.steps)}, цепочка целостна" if ok \
            else f"decode: цепочка неполна/подменена (шагов={len(prov.steps)})"
        if ok and "encode" in adapter.directions:
            enc, code2 = _run(lambda: adapter.render(res.core, ctx_full))
            if code2 is None:
                ok = enc.provenance.chain_ok() \
                    and enc.provenance.steps[-1]["step"]["stage"] == "representation"
                details += "; encode завершается «representation»" if ok \
                    else "; encode: цепочка не завершается «representation»"
            else:
                ok = False
                details += f"; encode сломан: {code2}"
    else:
        ok, details = False, f"базовая проба «ok» не прошла: {code}"
    checks.append({"name": "provenance_integrity", "status": "pass" if ok else "fail",
                   "details": details})

    # --- 9. никаких автоматических заявлений о понимании -----------------------------
    res, code = _run(lambda: adapter.interpret(_probe(adapter, "ok"), ctx_full))
    if code is None:
        blob = canonical(_result(res))
        ok = b'"understood"' not in blob and b'"confirmed"' not in blob
        details = "результат не содержит заявлений understood/confirmed" if ok \
            else "результат заявляет понимание — понимание только за человеком"
    else:
        ok, details = True, "интерпретация отказывает — заявлений о понимании нет"
    checks.append({"name": "no_auto_understanding", "status": "pass" if ok else "fail",
                   "details": details})

    # --- 10. обещание детерминизма ----------------------------------------------------
    if adapter.deterministic and "decode" in adapter.directions:
        r1, c1 = _run(lambda: _result(adapter.interpret(_probe(adapter, "ok"), ctx_full)))
        r2, c2 = _run(lambda: _result(adapter.interpret(_probe(adapter, "ok"), ctx_full)))
        if c1 or c2:
            ok = False
            details = f"проба «ok» не прошла: {c1 or c2}"
        else:
            ok = canonical(r1) == canonical(r2)
            details = "два прогона байт-в-байт равны" if ok \
                else "объявлен детерминизм, прогоны различаются"
        checks.append({"name": "determinism_promise", "status": "pass" if ok else "fail",
                       "details": details})
    else:
        checks.append({"name": "determinism_promise", "status": "skip",
                       "details": "детерминизм не объявлен — проверка неприменима"})

    # --- 11. интеграция с движком верности ---------------------------------------------
    res, code = _run(lambda: adapter.interpret(_probe(adapter, "unknown"), ctx_full))
    if code == "UNCERTAIN_INPUT":
        ok, details = True, "адаптер отказывается от неоднозначного — движку нечего пропускать"
    elif code is None:
        try:
            a = assess(core=res.core, route=route_stub or _route_stub(adapter),
                       policy=FidelityPolicy())
            safe = build_safe_form(res.core, a)
            ok = a.decision != "proceed" and bool(safe["uncertain"])
            details = f"decision={a.decision}; неустановленных элементов={len(safe['uncertain'])}"
            if not ok:
                details += " — неоднозначное прошло как установленное"
        except Exception as e:
            ok, details = False, f"движок верности упал на ядре адаптера: {type(e).__name__}"
    else:
        ok, details = False, f"посторонний код: {code}"
    checks.append({"name": "safe_degradation_integration", "status": "pass" if ok else "fail",
                   "details": details})

    # --- 12. словарь потерь (информационная) --------------------------------------------
    loses = sorted({t for e in m.get("edges", []) for t in (e.get("loses") or ())})
    unknown = [t for t in loses if t not in LOSE_TOKEN_PRIORS]
    checks.append({"name": "declared_loses_known", "status": "pass",
                   "details": "заявлено: " + (", ".join(loses) or "ничего") +
                              ("; вне словаря (базовый prior 0.5): " + ", ".join(unknown)
                               if unknown else "")})

    report = adapter.report_dict(checks)
    report["sdk_contract"]["version"] = SDK_CONTRACT_VERSION
    report["generated_at"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return report
