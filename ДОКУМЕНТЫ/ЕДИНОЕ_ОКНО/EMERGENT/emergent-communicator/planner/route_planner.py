"""Референсный планировщик маршрутов v3.3.

Изменения относительно 3.0 (по результатам внешнего обзора):
- НИЧЕГО не отбрасывается из-за предпочтений: возвращаются все существующие маршруты,
  каждый с классом (status) и причинами (reasons);
- согласие — обязательный шлюз исполнения (authorize), а не просто знак;
- задержка p50/p95, языковая совместимость, объяснимость ранжирования;
- явный учёт потерь смысла по рёбрам (loses) как задел под метрику Communication Fidelity;
- уверенность маршрута помечена как некалиброванная; поддерживается калибровка по адаптерам.

Изменения 3.3:
- ADR-002: статус маршрута разделён на независимые измерения available /
  within_preferences / consent_required; поле status сохранено как совместимый
  производный одноэум с прежним приоритетом (unavailable > outside_preferences >
  needs_consent), причины ограничений теперь сохраняются по всем измерениям сразу;
- ADR-010: неизвестный класс приватности отклоняется при регистрации ребра
  (ValueError), а не в рантайме маршрутизации; таксономия классов расширяемая
  через graph.privacy_order.

Классы маршрута (совместимые производные значения):
  within_policy        — соответствует выбору человека, можно исполнять
  needs_consent        — нужно согласие (своё или собеседника) до исполнения
  outside_preferences  — существует, но вне предпочтений человека; исполняется только по его явному решению
  unavailable          — технически невозможен сейчас (язык, нет оборудования)
"""
from dataclasses import dataclass, field
from math import log

PRIVACY_ORDER = {"local": 0, "trusted-edge": 1, "cloud": 2}   # базовые классы; граф расширяет копию


@dataclass(frozen=True)
class Edge:
    src: str
    dst: str
    latency_p50_ms: float
    latency_p95_ms: float
    accuracy: float
    cost: float = 0.0
    privacy: str = "local"
    languages: tuple = ()            # пусто = любой язык
    consent_of: tuple = ()           # ("self",), ("counterparty",), ("self","counterparty")
    loses: tuple = ()                # что теряется: "prosody", "gesture_nuance", "negation_risk" ...
    adapter_id: str = ""
    available: bool = True
    revoked: bool = False            # доверие к адаптеру отозвано
    scopes: tuple = ("recognize",)   # какие области согласия затрагивает ребро (v3.2)

    def __post_init__(self):
        if not (0.0 <= self.accuracy <= 1.0):
            raise ValueError("accuracy должна быть в [0, 1]")
        if self.latency_p50_ms < 0 or self.latency_p95_ms < 0:
            raise ValueError("задержки не могут быть отрицательными")


@dataclass
class Preferences:
    """Выбор человека. Влияет на класс и порядок, но не удаляет маршруты."""
    max_latency_p95_ms: float | None = None
    min_confidence: float | None = None
    allowed_privacy: tuple = ("local", "trusted-edge", "cloud")
    max_hops: int = 6
    language: str | None = None


@dataclass
class Route:
    path: list
    adapters: list
    latency_p50_ms: float
    latency_p95_ms: float
    confidence: float
    confidence_model: str
    cost: float
    worst_privacy: str
    loses: list
    consent_needed: list
    consent_scopes: list = field(default_factory=list)
    status: str = "within_policy"           # совместимое производное значение (см. шапку модуля)
    reasons: list = field(default_factory=list)
    score: float = 0.0
    # --- v3.3 (ADR-002): независимые измерения вместо одного enum ---
    available: bool = True                  # технически возможен сейчас
    within_preferences: bool = True         # соответствует предпочтениям человека
    consent_required: bool = False          # требуется согласие до исполнения


class ModalityGraph:
    def __init__(self, calibration=None):
        self.edges: list[Edge] = []
        # calibration[adapter_id] = функция raw_accuracy -> calibrated (напр. по эталонным наборам)
        self.calibration = calibration or {}
        # v3.3 (ADR-010): расширяемая таксономия классов приватности.
        # Неизвестный класс отклоняется при регистрации, а не в рантайме маршрутизации.
        self.privacy_order = dict(PRIVACY_ORDER)

    def register(self, edges):
        for e in edges:
            if e.privacy not in self.privacy_order:
                raise ValueError(
                    f"неизвестный класс приватности «{e.privacy}» — добавьте его в "
                    "graph.privacy_order до регистрации ребра (ADR-010)")
        self.edges.extend(edges)

    def revoke(self, adapter_id):
        self.edges = [Edge(**{**e.__dict__, "revoked": True}) if e.adapter_id == adapter_id else e for e in self.edges]

    def _acc(self, e):
        f = self.calibration.get(e.adapter_id)
        return f(e.accuracy) if f else e.accuracy

    def routes(self, src, dst, prefs: Preferences = Preferences(), w=(1.0, 50.0, 2000.0)):
        found = []

        def dfs(node, path, es):
            if node == dst and es:
                found.append(list(es)); return
            if len(es) >= prefs.max_hops:
                return
            for e in self.edges:
                if e.src == node and e.dst not in path:
                    dfs(e.dst, path + [e.dst], es + [e])

        if src != dst:
            dfs(src, [src], [])

        out = []
        for es in found:
            conf = 1.0
            for e in es:
                conf *= self._acc(e)
            worst = max((e.privacy for e in es), key=lambda p: self.privacy_order[p])
            consent = sorted({c for e in es for c in e.consent_of})
            r = Route(
                path=[src] + [e.dst for e in es], adapters=[e.adapter_id for e in es],
                latency_p50_ms=sum(e.latency_p50_ms for e in es),
                latency_p95_ms=sum(e.latency_p95_ms for e in es),
                confidence=conf,
                confidence_model=("calibrated_product" if all(e.adapter_id in self.calibration for e in es) else "partially_calibrated_product" if any(e.adapter_id in self.calibration for e in es) else "uncalibrated_product"),
                cost=sum(e.cost for e in es), worst_privacy=worst,
                loses=sorted({x for e in es for x in e.loses}), consent_needed=consent,
                consent_scopes=sorted({sc for e in es for sc in e.scopes} | ({"cloud"} if worst == "cloud" else set())),
            )
            # --- v3.3 (ADR-002): независимые измерения; причины сохраняются по всем измерениям ---
            # 1) техническая доступность
            tech = []
            if any(not e.available for e in es):
                tech.append("нет оборудования/модели у одного из адаптеров")
            if any(e.revoked for e in es):
                tech.append("доверие к адаптеру отозвано")
            if prefs.language and any(e.languages and prefs.language not in e.languages for e in es):
                tech.append(f"язык {prefs.language} не поддержан")
            r.available = not tech
            r.reasons.extend(tech)
            # 2) соответствие предпочтениям (маршрут остаётся в списке)
            pref = []
            if r.worst_privacy not in prefs.allowed_privacy:
                pref.append(f"класс приватности {r.worst_privacy} вне выбранных")
            if prefs.max_latency_p95_ms is not None and r.latency_p95_ms > prefs.max_latency_p95_ms:
                pref.append("p95 задержки выше желаемой")
            if prefs.min_confidence is not None and r.confidence < prefs.min_confidence:
                pref.append("оценка достоверности ниже желаемой")
            r.within_preferences = not pref
            r.reasons.extend(pref)
            # 3) согласие
            r.consent_required = bool(r.consent_needed)
            if r.consent_required:
                r.reasons.append("требуется согласие: " + ", ".join(r.consent_needed))
            # совместимое производное значение с прежним приоритетом классов
            if not r.available:
                r.status = "unavailable"
            elif not r.within_preferences:
                r.status = "outside_preferences"
            elif r.consent_required:
                r.status = "needs_consent"
            else:
                r.status = "within_policy"
            if r.loses:
                r.reasons.append("возможные потери смысла: " + ", ".join(r.loses))
            r.score = w[0] * r.latency_p95_ms + w[1] * r.cost - w[2] * log(max(conf, 1e-9)) + 100 * len(r.loses)
            out.append(r)

        order = {"within_policy": 0, "needs_consent": 1, "outside_preferences": 2, "unavailable": 3}
        out.sort(key=lambda r: (order[r.status], r.score))
        return out


class ConsentError(Exception):
    pass


def authorize(route: Route, granted: set, chosen_by_person: bool = False):
    """Шлюз исполнения. Выполняется непосредственно перед обработкой.

    granted — действующие (не отозванные) согласия: {"self", "counterparty"}.
    - согласие собеседника ничем не заменяется (граница — свобода другого человека);
    - маршрут вне предпочтений исполняется, если человек выбрал его явно;
    - unavailable исполнить нельзя физически.
    """
    if route.status == "unavailable":
        raise ConsentError("маршрут недоступен: " + "; ".join(route.reasons))
    if "counterparty" in route.consent_needed and "counterparty" not in granted:
        raise ConsentError("нет согласия собеседника")
    if "self" in route.consent_needed and "self" not in granted and not chosen_by_person:
        raise ConsentError("нет согласия владельца на обработку")
    if route.status == "outside_preferences" and not chosen_by_person:
        raise ConsentError("маршрут вне предпочтений: нужен явный выбор человека")
    return True
