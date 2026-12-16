"""Semantic Fidelity Engine v3.3 — референсная реализация (этап 3.3 роадмапа).

Цель: измерять и снижать риск изменения человеческого намерения при преобразованиях
между модальностями (принцип 11 — Communication Fidelity).

Что реализовано:
- таксономия смысловых категорий с признаком критичности и весами;
- SemanticCore — машиночитаемое представление содержания с альтернативными гипотезами;
- Provenance — цепочка «исходный фрагмент → интерпретация → преобразование → итоговое
  представление» с хеш-цепочкой целостности (как аудит согласий);
- оценка риска по категориям из четырёх оснований: заявленные потери адаптера,
  неуверенность интерпретации, back-translation, калиброванные оценки; сквозная
  агрегация по маршруту;
- пороги решений и безопасная деградация: критически неоднозначное сообщение
  НЕ выдаётся как однозначное;
- уточняющий диалог: генерация вопросов по неоднозначным категориям;
- журнал событий понимания: understood ставится ТОЛЬКО явным действием человека.

Чего здесь нет (см. docs/FIDELITY_ENGINE.md, раздел «Известные ограничения»):
- эталонных датасетов, размеченных с участием целевых групп;
- проверенных весов и порогов (значения по умолчанию — эвристические, требуют валидации);
- независимой валидации методики; «understood» никогда не выводится автоматически.
"""
from dataclasses import dataclass, field, asdict
from .canonical import canonical, sha256_hex

# ---------------------------------------------------------------------------
# Таксономия смысловых категорий и типов ошибок
# critical=True: тихое искажение недопустимо — при высокой неоднозначности
# требуется уточняющий диалог, а не уверенная выдача.
# ---------------------------------------------------------------------------
CATEGORIES: dict[str, dict] = {
    "negation":  {"title": "отрицание/утверждение", "critical": True, "weight": 1.0},
    "number":    {"title": "числа и количества", "critical": True, "weight": 1.0},
    "person":    {"title": "субъект действия: кто делает (местоимения)", "critical": True, "weight": 1.0},
    "time":      {"title": "время и последовательность", "critical": True, "weight": 0.9},
    "place":     {"title": "место", "critical": True, "weight": 0.9},
    "name":      {"title": "имена собственные", "critical": True, "weight": 0.9},
    "omission":  {"title": "пропуск существенного", "critical": True, "weight": 1.0},
    "modality":  {"title": "модальность высказывания: просьба/требование/предположение", "critical": True, "weight": 0.8},
    "emotion":   {"title": "эмоциональный контекст", "critical": False, "weight": 0.5},
    "prosody":   {"title": "просодия и интонация", "critical": False, "weight": 0.4},
    "gesture":   {"title": "невербальная нюансировка: жесты, мимика", "critical": False, "weight": 0.5},
    "addition":  {"title": "добавленное содержание", "critical": False, "weight": 0.6},
    "other":     {"title": "прочее", "critical": False, "weight": 0.5},
}


def is_critical(category: str) -> bool:
    return CATEGORIES.get(category, CATEGORIES["other"])["critical"]


def weight_of(category: str) -> float:
    return CATEGORIES.get(category, CATEGORIES["other"])["weight"]


# Заявленные потери адаптера (Edge.loses) → (категория, априорный риск).
# Неизвестный токен попадает в «other» с базовым риском — таксономия расширяемая.
LOSE_TOKEN_PRIORS = {
    "prosody": ("prosody", 0.5),
    "gesture_nuance": ("gesture", 0.5),
    "emotion": ("emotion", 0.4),
    "negation_risk": ("negation", 0.7),
    "numbers": ("number", 0.5),
    "formality": ("modality", 0.3),
}
UNKNOWN_LOSE_TOKEN = ("other", 0.5)


# ---------------------------------------------------------------------------
# SemanticCore: нормализованное содержание представления
# ---------------------------------------------------------------------------
@dataclass
class CoreItem:
    category: str                 # ключ таксономии CATEGORIES
    value: str                    # нормализованное значение («не», «6», «18:00», «я», «Анна»)
    surface: str = ""             # исходный фрагмент (цитата или ссылка на фрагмент)
    certainty: float = 1.0        # уверенность интерпретации 0..1
    alternatives: list = field(default_factory=list)   # [(значение, уверенность)] — альтернативные гипотезы


@dataclass
class SemanticCore:
    message_id: str
    representation_ref: str       # к какому представлению относится (id или modality/language)
    language: str | None = None
    modality: str | None = None
    model_version: str | None = None   # версия модели/адаптера, породившей ядро
    items: list[CoreItem] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Provenance: происхождение представления, хеш-цепочка целостности
# ---------------------------------------------------------------------------
STAGE_RANK = {"source": 0, "interpretation": 1, "transform": 2, "representation": 3}


@dataclass
class ProvenanceStep:
    stage: str                    # source | interpretation | transform | representation
    output_ref: str
    input_ref: str | None = None
    adapter_id: str | None = None
    confidence: float = 1.0
    model_version: str | None = None
    notes: str = ""


class Provenance:
    """Цепочка происхождения. Шаг ссылается на output_ref предыдущего; целостность —
    хеш-цепочкой (подделку задним числом видно). Содержание фрагментов движок не
    хранит — только ссылки, хранение исходного сигнала остаётся по политике владельца."""

    def __init__(self):
        self.steps: list[dict] = []

    def add(self, step: ProvenanceStep):
        if step.stage not in STAGE_RANK:
            raise ValueError(f"неизвестный этап provenance: «{step.stage}»")
        if not self.steps:
            if step.stage != "source" or step.input_ref is not None:
                raise ValueError("цепочка начинается с этапа «source» без input_ref")
        else:
            if step.input_ref is None:
                raise ValueError("шаг должен ссылаться на output_ref предыдущего шага")
            known = {s["step"]["output_ref"] for s in self.steps}
            if step.input_ref not in known:
                raise ValueError(f"input_ref «{step.input_ref}» не является output_ref предыдущих шагов")
            if STAGE_RANK[step.stage] < STAGE_RANK[self.steps[-1]["step"]["stage"]]:
                raise ValueError("этапы provenance не могут идти назад по цепочке")
        prev = self.steps[-1]["hash"] if self.steps else "0" * 64
        entry = {"step": asdict(step), "prev": prev}
        entry["hash"] = sha256_hex(canonical(entry))
        self.steps.append(entry)

    def chain_ok(self) -> bool:
        prev = "0" * 64
        for e in self.steps:
            body = {"step": e["step"], "prev": e["prev"]}
            if e["prev"] != prev or sha256_hex(canonical(body)) != e["hash"]:
                return False
            prev = e["hash"]
        return True


# ---------------------------------------------------------------------------
# Оценка риска
# ---------------------------------------------------------------------------
@dataclass
class CategoryRisk:
    category: str
    risk: float                   # 0..1 — оценка риска искажения категории
    basis: str                    # основание итоговой оценки
    notes: list = field(default_factory=list)   # все основания с пояснениями


@dataclass
class CoreDiff:
    category: str
    kind: str                     # match | changed | missing | added
    original: str | None
    back: str | None


DIFF_RISK = {"changed": 1.0, "missing": 1.0, "added": 0.6, "match": 0.0}


@dataclass
class FidelityPolicy:
    """Пороги решений. Значения по умолчанию — эвристические, НЕ валидированы
    (см. ADR-011); должны проверяться с целевыми группами."""
    proceed_below: float = 0.20          # ниже — можно исполнять, неопределённость всё равно показывается
    clarify_above: float = 0.60          # выше — требуется уточняющий диалог
    critical_clarify_above: float = 0.50  # риск по критической категории — безусловное уточнение


@dataclass
class FidelityAssessment:
    message_id: str
    route_id: str
    categories: list[CategoryRisk]
    overall_risk: float
    risk_model: str                     # uncalibrated_weighted_mean | calibrated_weighted_mean (эвристика)
    decision: str                       # proceed | proceed_with_warning | require_clarification
    decision_reasons: list
    requires_human_confirmation: bool
    confirmation_reason: str
    alternatives_shown: list            # альтернативные гипотезы, видимые пользователю
    thresholds: dict                    # применённые пороги (пределы применимости видимы)


def _norm(s: str) -> str:
    return s.strip().lower()


def _values(core: SemanticCore, category: str) -> dict:
    return {_norm(it.value): it for it in core.items if it.category == category}


def diff_cores(original: SemanticCore, back: SemanticCore) -> list[CoreDiff]:
    """Сравнение двух SemanticCore (например, исходного и полученного back-translation)."""
    out = []
    cats = {it.category for it in original.items} | {it.category for it in back.items}
    for c in sorted(cats):
        o, b = _values(original, c), _values(back, c)
        common = set(o) & set(b)
        only_o, only_b = set(o) - common, set(b) - common
        for v in sorted(common):
            out.append(CoreDiff(c, "match", o[v].value, b[v].value))
        while only_o or only_b:
            if only_o and only_b:
                ov, bv = sorted(only_o)[0], sorted(only_b)[0]
                out.append(CoreDiff(c, "changed", o[ov].value, b[bv].value))
                only_o.discard(ov); only_b.discard(bv)
            elif only_o:
                for v in sorted(only_o):
                    out.append(CoreDiff(c, "missing", o[v].value, None))
                only_o.clear()
            else:
                for v in sorted(only_b):
                    out.append(CoreDiff(c, "added", None, b[v].value))
                only_b.clear()
    return out


def prior_from_route(route) -> dict[str, CategoryRisk]:
    """Априорный риск по категориям из заявленных потерь адаптеров маршрута (Edge.loses).
    Это prior: он уточняется оценкой конкретного сообщения (assess)."""
    out: dict[str, CategoryRisk] = {}
    loses = list(getattr(route, "loses", []) or [])
    for token in loses:
        cat, risk = LOSE_TOKEN_PRIORS.get(token, UNKNOWN_LOSE_TOKEN)
        note = f"заявленная потеря «{token}»"
        if token not in LOSE_TOKEN_PRIORS:
            note += " (токен вне известного словаря — базовый prior)"
        if cat in out:
            out[cat].risk = max(out[cat].risk, risk)
            out[cat].notes.append(note)
        else:
            out[cat] = CategoryRisk(cat, risk, "declared_loses", [note])
    return out


def assess(core: SemanticCore | None = None, route=None, back: SemanticCore | None = None,
           calibrated: dict | None = None, policy: FidelityPolicy | None = None) -> FidelityAssessment:
    """Оценка сохранения намерения для сообщения на маршруте.

    Основания риска (итог по категории — максимум оснований, все основания сохраняются в notes):
      declared_loses            — заявленные потери адаптеров маршрута (prior);
      interpretation_uncertainty — неуверенность интерпретации элемента ядра (1 - certainty);
      back_translation          — расхождение SemanticCore при обратном переводе;
      calibrated                — калиброванные оценки по (задача, язык, модальность, версия модели).
    """
    policy = policy or FidelityPolicy()
    per: dict[str, list[tuple[float, str, str]]] = {}

    def push(cat, risk, basis, note=""):
        per.setdefault(cat, []).append((min(1.0, max(0.0, risk)), basis, note))

    if route is not None:
        for cat, cr in prior_from_route(route).items():
            push(cat, cr.risk, cr.basis, "; ".join(cr.notes))
    if core is not None:
        for it in core.items:
            if it.certainty < 1.0:
                note = "альтернативы: " + "; ".join(f"{v} ({p:.2f})" for v, p in it.alternatives) if it.alternatives else ""
                push(it.category, 1.0 - it.certainty, "interpretation_uncertainty", note)
    if core is not None and back is not None:
        for d in diff_cores(core, back):
            if d.kind != "match":
                push(d.category, DIFF_RISK[d.kind], "back_translation",
                     f"{d.kind}: «{d.original}» → «{d.back}»")
    if calibrated:
        for cat, r in calibrated.items():
            push(cat, r, "calibrated", "оценка из реестра калибровок")

    categories = []
    for cat in sorted(per):
        best = max(per[cat], key=lambda t: t[0])
        notes = [f"{basis}: {note}" if note else basis for _, basis, note in per[cat]]
        categories.append(CategoryRisk(cat, best[0], best[1], notes))

    present = [c for c in categories if c.risk > 0]
    if present:
        wsum = sum(weight_of(c.category) for c in present)
        overall = sum(weight_of(c.category) * c.risk for c in present) / wsum
        risk_model = "calibrated_weighted_mean" if calibrated else "uncalibrated_weighted_mean"
    else:
        overall, risk_model = 0.0, "uncalibrated_weighted_mean"

    reasons: list[str] = []
    decision = "proceed"
    if overall >= policy.proceed_below:
        decision = "proceed_with_warning"
        reasons.append(f"сквозной риск {overall:.2f} ≥ порога предупреждения {policy.proceed_below}")
    if overall >= policy.clarify_above:
        decision = "require_clarification"
        reasons.append(f"сквозной риск {overall:.2f} ≥ порога уточнения {policy.clarify_above}")
    for c in present:
        if is_critical(c.category) and c.risk >= policy.critical_clarify_above:
            if decision != "require_clarification":
                decision = "require_clarification"
            reasons.append(
                f"критическая категория «{c.category}» с риском {c.risk:.2f} ≥ {policy.critical_clarify_above}: "
                "сообщение не выдаётся как однозначное — требуется уточнение")

    alternatives_shown = []
    if core is not None:
        risky = {c.category: c.risk for c in categories}
        for it in core.items:
            if it.alternatives and risky.get(it.category, 0.0) >= policy.proceed_below:
                alternatives_shown.append({
                    "category": it.category, "surface": it.surface, "value": it.value,
                    "alternatives": [{"value": v, "confidence": p} for v, p in it.alternatives]})

    return FidelityAssessment(
        message_id=core.message_id if core is not None else "",
        route_id=">".join(getattr(route, "path", [])) if route is not None else "",
        categories=categories,
        overall_risk=round(overall, 6),
        risk_model=risk_model,
        decision=decision,
        decision_reasons=reasons,
        requires_human_confirmation=True,
        confirmation_reason="understood устанавливается только явным действием человека (принципы 6 и 11)",
        alternatives_shown=alternatives_shown,
        thresholds={"proceed_below": policy.proceed_below, "clarify_above": policy.clarify_above,
                    "critical_clarify_above": policy.critical_clarify_above},
    )


# ---------------------------------------------------------------------------
# Уточняющий диалог и безопасная деградация
# ---------------------------------------------------------------------------
QUESTION_TEMPLATES = {
    "negation": "Уточните: «{surface}» — это утверждение или отрицание?",
    "number": "Какое именно число или количество имелось в виду в «{surface}»?",
    "person": "Кто именно выполняет действие в «{surface}»?",
    "time": "Уточните время или порядок событий: «{surface}».",
    "place": "Уточните место: «{surface}».",
    "name": "Уточните имя собственное: «{surface}».",
    "omission": "Проверьте, не упущено ли что-то важное относительно «{surface}».",
    "modality": "Это просьба, требование или предположение: «{surface}»?",
    "emotion": "Какой эмоциональный оттенок у «{surface}»?",
    "prosody": "Уточните интонацию/акценты в «{surface}».",
    "gesture": "Уточните невербальный оттенок (жест/мимика) для «{surface}».",
    "addition": "Действительно ли относится к сообщению: «{surface}»?",
    "other": "Уточните «{surface}» ({category}).",
}


def build_clarification(core: SemanticCore, assessment: FidelityAssessment,
                        policy: FidelityPolicy | None = None) -> dict:
    """Вопросы для уточняющего диалога: по категориям, чей риск пересёк порог.
    Для элементов с альтернативами варианты прикладываются к вопросу."""
    policy = policy or FidelityPolicy()
    risky = {c.category: c.risk for c in assessment.categories if c.risk >= policy.critical_clarify_above}
    questions = []
    if core is not None:
        for it in core.items:
            if it.category in risky:
                tpl = QUESTION_TEMPLATES.get(it.category, QUESTION_TEMPLATES["other"])
                q = {"category": it.category, "surface": it.surface or it.value,
                     "question": tpl.format(surface=it.surface or it.value, category=it.category)}
                if it.alternatives:
                    q["options"] = [it.value] + [v for v, _ in it.alternatives]
                questions.append(q)
    return {"message_id": assessment.message_id, "route_id": assessment.route_id, "questions": questions}


def build_safe_form(core: SemanticCore, assessment: FidelityAssessment) -> dict:
    """Безопасная деградация: показываем только то, что установлено достаточно уверенно
    и без высокого риска по категории; остальное — явно как неустановленное.
    Неоднозначное НЕ выдаётся как однозначное. understood здесь не появляется."""
    risky = {c.category: c.risk for c in assessment.categories}
    statements, uncertain = [], []
    if core is not None:
        for it in core.items:
            certain = it.certainty >= 0.9 and risky.get(it.category, 0.0) < assessment.thresholds["proceed_below"]
            if certain:
                statements.append({"category": it.category, "value": it.value})
            else:
                uncertain.append({
                    "category": it.category, "surface": it.surface or it.value, "value": it.value,
                    "certainty": it.certainty,
                    "alternatives": [v for v, _ in it.alternatives]})
    return {
        "message_id": assessment.message_id,
        "statements": statements,
        "uncertain": uncertain,
        "overall_risk": assessment.overall_risk,
        "decision": assessment.decision,
        "note": ("Часть содержания не показана как установленная — требуется уточнение. "
                 "Понимание подтверждается только человеком."),
    }


# ---------------------------------------------------------------------------
# События понимания: delivered/perceived/understood — три разных события
# ---------------------------------------------------------------------------
class UnderstandingLedger:
    """Журнал событий восприятия и понимания.
    - perceived может быть зарегистрировано с сенсорным свидетельством;
    - understood — ТОЛЬКО явным действием человека: авто-установка запрещена
      (автоматическое предположение о понимании не заменяет подтверждение человека)."""

    def __init__(self):
        self.events: list[dict] = []

    def record(self, message_id: str, kind: str, by: str | None, at: str,
               method: str = "explicit", evidence: str = "") -> dict:
        if kind not in ("perceived", "understood"):
            raise ValueError(f"недопустимое событие: «{kind}» (допустимы perceived/understood)")
        if kind == "understood" and (not by or method in ("auto", "inferred", "automatic")):
            raise ValueError("understood не может быть установлен автоматически — "
                             "только явным действием человека (принцип 11)")
        ev = {"message_id": message_id, "kind": kind, "by": by, "at": at,
              "method": method, "evidence": evidence}
        self.events.append(ev)
        return ev

    def perceived_confirmed(self, message_id: str) -> bool:
        return any(e["kind"] == "perceived" and e["message_id"] == message_id for e in self.events)

    def understood_confirmed(self, message_id: str) -> bool:
        return any(e["kind"] == "understood" and e["message_id"] == message_id for e in self.events)
