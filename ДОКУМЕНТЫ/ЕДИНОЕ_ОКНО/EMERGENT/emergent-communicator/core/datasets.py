"""Датасеты верности с участием людей (ADR-022) — контейнер, согласие, согласованность
разметки, подбор порогов по человеческим меткам.

Зачем: веса и пороги движка верности — эвристические дефолты (ADR-011); закрыть их
можно только метками ЦЕЛЕВЫХ ГРУПП на эталонных данных (открытые вопросы №7, 11, 12).
Модуль делает машинной ту часть, которую можно проверить без людей-владельцев данных:
целостность датасета, обязательность согласия, межразметчик-согласие (каппа Коуэна),
честный подбор порогов (clarify_above / critical_clarify_above) по меткам и
мониторинг дрейфа (PSI).

Структура датасета (см. schemas/fidelity_dataset/3.6.json):
  name, version, source ("human" | "synthetic"), protocol_id, note?, items[]:
    item_id (уникален), split ("train"|"calibration"|"holdout"),
    signal (минимизированный исходный сигнал), votes: {категория: [{by, distorted}]},
    consent_ids (для human — обязателен непустой список), digest.

Честные границы:
- реальных датасетов в пакете НЕТ; примеры — синтетические и помечены честно;
- синтетика не выдаёт себя за людей: source="synthetic" не проходит в fit_thresholds
  без явного allow_synthetic=True, и такая политика помечается
  "synthetic_fit_not_validated" — это механика-проверка, НЕ валидация ADR-011;
- пороги, подобранные на человеческих метках, остаются "human_fit_not_independently_
  validated": подбор порогов ≠ валидация методики ≠ независимый аудит;
- голоса разметчиков при выравнивании голосов дают мажоритарную метку; ничья —
  предмет исключается из подбора (честная неопределённость, не угадывание);
- хранятся ссылки на consent_id, не содержание согласий; право на удаление
  исполняет владелец данных: модуль даёт retract_item() (исключение из набора
  с записью факта — «право быть забытым» внутри пакета не заявляется).
"""
from dataclasses import dataclass
from itertools import combinations
from math import log

from .canonical import canonical, sha256_hex
from .fidelity import CATEGORIES, is_critical, weight_of, FidelityPolicy

SOURCE_HUMAN = "human"
SOURCE_SYNTHETIC = "synthetic"
SPLITS = ("train", "calibration", "holdout")


class DatasetError(ValueError):
    pass


# ---------------------------------------------------------------------------
# Загрузка и целостность
# ---------------------------------------------------------------------------
@dataclass
class FidelityDataset:
    name: str
    version: str
    source: str
    protocol_id: str
    items: list          # список словарей-элементов
    note: str = ""

    def item(self, item_id: str) -> dict | None:
        return next((it for it in self.items if it["item_id"] == item_id), None)


def item_digest(item: dict) -> str:
    body = {k: v for k, v in item.items() if k != "digest"}
    return sha256_hex(canonical(body))


def load_dataset(d: dict, *, require_consent: bool = True) -> FidelityDataset:
    """Загрузка с честной валидацией: уникальность id, допустимые разбиения,
    известные категории таксономии, различимость разметчиков, согласие для human."""
    if not isinstance(d, dict):
        raise DatasetError("датасет должен быть словарём")
    for k in ("name", "version", "source", "protocol_id", "items"):
        if k not in d:
            raise DatasetError(f"датасет без обязательного поля «{k}»")
    source = d["source"]
    if source not in (SOURCE_HUMAN, SOURCE_SYNTHETIC):
        raise DatasetError(f"source обязан быть «human» или «synthetic», получено «{source}»")
    if not d["protocol_id"]:
        raise DatasetError("protocol_id (идентификатор протокола сбора) обязателен")
    if not isinstance(d["items"], list) or not d["items"]:
        raise DatasetError("items должен быть непустым списком")
    seen, ds_items = set(), []
    for it in d["items"]:
        for k in ("item_id", "split", "votes"):
            if k not in it:
                raise DatasetError(f"элемент без «{k}»: {it!r}")
        if it["item_id"] in seen:
            raise DatasetError(f"дубликат item_id «{it['item_id']}» — датасет недостоверен")
        seen.add(it["item_id"])
        if it["split"] not in SPLITS:
            raise DatasetError(f"item «{it['item_id']}»: split обязан быть из {SPLITS}")
        if not isinstance(it["votes"], dict) or not it["votes"]:
            raise DatasetError(f"item «{it['item_id']}»: голоса разметчиков обязательны")
        for cat, votes in it["votes"].items():
            if cat not in CATEGORIES:
                raise DatasetError(
                    f"item «{it['item_id']}»: категория «{cat}» вне таксономии движка")
            if not votes or not isinstance(votes, list):
                raise DatasetError(f"item «{it['item_id']}»: категория «{cat}» без голосов")
            voters = [v.get("by") for v in votes]
            if any(v.get("distorted") not in (True, False) for v in votes):
                raise DatasetError(
                    f"item «{it['item_id']}»: голос без явного distorted (True/False)")
            if len(set(voters)) != len(voters):
                raise DatasetError(
                    f"item «{it['item_id']}»: один разметчик голосовал дважды по «{cat}»")
        if source == SOURCE_HUMAN and require_consent and not it.get("consent_ids"):
            raise DatasetError(
                f"item «{it['item_id']}»: человеческие данные без consent_ids — "
                "использование запрещено (информированное согласие обязательно)")
        it = dict(it)
        it["digest"] = item_digest(it)
        ds_items.append(it)
    if d.get("digest"):
        expected = dataset_digest(ds_items)
        if d["digest"] != expected:
            raise DatasetError("digest датасета не сходится — содержимое менялось задним числом")
    return FidelityDataset(d["name"], d["version"], source, d["protocol_id"],
                           ds_items, d.get("note", ""))


def dataset_digest(items: list) -> str:
    return sha256_hex(canonical(sorted(it["digest"] for it in items)))


def retract_item(ds: FidelityDataset, item_id: str, reason: str) -> bool:
    """Право на удаление: элемент исключается из набора; удаление без записанной
    причины запрещено (косяк-дисциплина дома). Факт удаления остаётся в отчёте
    вызывающей стороны; внутри модуля никаких «тихих» удалений."""
    if not reason or not reason.strip():
        raise DatasetError("удаление данных человека без записанной причины запрещено")
    before = len(ds.items)
    ds.items = [it for it in ds.items if it["item_id"] != item_id]
    return len(ds.items) < before


# ---------------------------------------------------------------------------
# Согласованность разметки (межразметчик)
# ---------------------------------------------------------------------------
def majority_distorted(item: dict, category: str) -> bool | None:
    """Мажоритарная метка. Ничья → None (честная неопределённость, не угадывание)."""
    votes = [bool(v["distorted"]) for v in item["votes"].get(category, [])]
    yes, no = sum(votes), len(votes) - sum(votes)
    if yes > no:
        return True
    if no > yes:
        return False
    return None


def agreement(ds: FidelityDataset, category: str | None = None) -> dict:
    """Процент совпадений и каппа Коуэна по парам разметчиков.
    Категории с менее чем двумя голосами честно возвращают kappa=None."""
    cats = [category] if category else sorted(
        {c for it in ds.items for c in it["votes"]})
    out = {}
    for cat in cats:
        pairs = []
        for it in ds.items:
            votes = it["votes"].get(cat, [])
            if len(votes) >= 2:
                for a, b in combinations(votes, 2):
                    pairs.append((bool(a["distorted"]), bool(b["distorted"])))
        if not pairs:
            out[cat] = {"n_items_multi": 0, "n_pairs": 0,
                        "percent_agreement": None, "kappa": None}
            continue
        agree = sum(1 for a, b in pairs if a == b)
        po = agree / len(pairs)
        p_yes_a = sum(1 for a, _ in pairs if a) / len(pairs)
        p_yes_b = sum(1 for _, b in pairs if b) / len(pairs)
        pe = p_yes_a * p_yes_b + (1 - p_yes_a) * (1 - p_yes_b)
        kappa = (po - pe) / (1 - pe) if pe < 1.0 else 1.0
        out[cat] = {"n_items_multi": sum(1 for it in ds.items
                                         if len(it["votes"].get(cat, [])) >= 2),
                    "n_pairs": len(pairs),
                    "percent_agreement": round(po, 4),
                    "kappa": round(kappa, 4)}
    return out


# ---------------------------------------------------------------------------
# Подбор порогов по меткам людей
# ---------------------------------------------------------------------------
DEFAULT_COST = {"miss_critical": 5.0,    # доставили и исказили критическую категорию
                "miss_other": 1.0,       # доставили и исказили некритическую
                "needless_stop": 0.5}    # остановили чистое (лишний диалог)


def _overall_risk(risks: dict) -> float:
    present = [(c, r) for c, r in risks.items() if r > 0]
    if not present:
        return 0.0
    wsum = sum(weight_of(c) for c, _ in present)
    return sum(weight_of(c) * r for c, r in present) / wsum


def _predicted_stop(risks: dict, clarify_above: float, critical_above: float) -> bool:
    """Тот же вид решения, что у движка: сквозной риск ≥ порога уточнения ИЛИ
    критическая категория с риском ≥ её порога — остановить для диалога."""
    if _overall_risk(risks) >= clarify_above:
        return True
    return any(is_critical(c) and r >= critical_above for c, r in risks.items())


def _truth_and_cost(ds: FidelityDataset, it: dict, risks: dict, cost) -> tuple[bool, float]:
    """Правда (нужно ли останавливать по меткам людей) и цена ошибки прогноза."""
    distorted_cats = [c for c in it["votes"]
                      if majority_distorted(it, c) is True]
    truth_stop = bool(distorted_cats)
    if truth_stop:
        severity = cost["miss_critical"] if any(is_critical(c) for c in distorted_cats) \
            else cost["miss_other"]
        return True, severity          # если доставили (не остановили) — платим miss
    return False, cost["needless_stop"]   # если остановили чистое — платим needless


def fit_thresholds(ds: FidelityDataset, engine_rows: list[dict], *,
                   allow_synthetic: bool = False,
                   cost: dict | None = None) -> dict:
    """Подбор clarify_above / critical_clarify_above по человеческим меткам.

    engine_rows: [{item_id, risks: {категория: риск}}] — риски assess() по тем же
    элементам. Подбор — ТОЛЬКО на train+calibration; holdout не участвует и служит
    честной оценкой. Синтетика не проходит без allow_synthetic=True.
    proceed_below не подбирается (влияет на предупреждение, не на остановку) —
    остаётся честно отмеченным как не подбиравшийся.
    """
    cost = cost or DEFAULT_COST
    if ds.source == SOURCE_SYNTHETIC and not allow_synthetic:
        raise DatasetError(
            "датасет синтетический: подбор порогов по нему — механика-проверка, "
            "не валидация; передайте allow_synthetic=True и честная метка "
            "synthetic_fit_not_validated останется в отчёте (ADR-011/022)")
    rows = {r["item_id"]: r["risks"] for r in engine_rows}
    missing = [it["item_id"] for it in ds.items if it["item_id"] not in rows]
    if missing:
        raise DatasetError(f"нет оценок движка для элементов: {missing[:3]}")
    pool, holdout, ties = [], [], 0
    for it in ds.items:
        labels = [majority_distorted(it, c) for c in it["votes"]]
        if any(l is None for l in labels):
            ties += 1
            continue                     # ничья разметчиков — из подбора исключена
        (pool if it["split"] in ("train", "calibration") else holdout).append(it)
    if not pool:
        raise DatasetError("после исключения ничьих пул train+calibration пуст")

    grid_c = [round(0.30 + 0.05 * i, 2) for i in range(13)]      # 0.30..0.90
    grid_k = [round(0.30 + 0.05 * i, 2) for i in range(11)]      # 0.30..0.80
    best = None
    for ca in grid_c:
        for kr in grid_k:
            if kr > ca:
                continue
            total = 0.0
            for it in pool:
                truth, severity = _truth_and_cost(ds, it, rows[it["item_id"]], cost)
                predicted = _predicted_stop(rows[it["item_id"]], ca, kr)
                if predicted != truth:
                    total += severity
            if best is None or total < best[0]:
                best = (total, ca, kr)
    fit_cost, ca, kr = best

    hold = {"n_items": len(holdout), "cost": None, "miss": 0, "needless_stop": 0}
    if holdout:
        hc = 0.0
        for it in holdout:
            truth, severity = _truth_and_cost(ds, it, rows[it["item_id"]], cost)
            predicted = _predicted_stop(rows[it["item_id"]], ca, kr)
            if predicted != truth:
                hc += severity
                if truth:
                    hold["miss"] += 1
                else:
                    hold["needless_stop"] += 1
        hold["cost"] = round(hc, 4)

    caveats = [
        "пороги подобраны по меткам на ограниченном наборе; это подбор, а НЕ "
        "валидация методики (ADR-011) и НЕ независимый аудит",
        "proceed_below не подбирается: он влияет на предупреждение, а не на остановку",
        "цена ошибок (cost) — экспертные значения вызывающей стороны, не измерения",
    ]
    if ds.source == SOURCE_SYNTHETIC:
        caveats.insert(0, "данные СИНТЕТИЧЕСКИЕ: результат — механика-проверка, "
                          "никогда не выдавать за валидацию на людях")
    return {
        "thresholds": {"clarify_above": ca, "critical_clarify_above": kr,
                       "proceed_below": 0.20},
        "policy": FidelityPolicy(proceed_below=0.20, clarify_above=ca,
                                 critical_clarify_above=kr),
        "calibration_source": ds.source,
        "fit_label": ("synthetic_fit_not_validated" if ds.source == SOURCE_SYNTHETIC
                      else "human_fit_not_independently_validated"),
        "protocol_id": ds.protocol_id,
        "n_fit": len(pool), "n_holdout": len(holdout), "n_ties_excluded": ties,
        "fit_cost": round(fit_cost, 4),
        "holdout": hold,
        "caveats": caveats,
    }


# ---------------------------------------------------------------------------
# Дрейф распределения рисков (PSI)
# ---------------------------------------------------------------------------
def drift_psi(baseline: dict, current: dict, *, n_bins: int = 5) -> dict:
    """PSI по категориям между базой и текущим распределением рисков.
    PSI ≥ 0.25 — принятая в отрасли граница «заметный дрейф» (эвристика).
    Категории без данных честно помечаются None."""
    out = {}
    for cat in sorted(set(baseline) | set(current)):
        base, cur = baseline.get(cat) or [], current.get(cat) or []
        if len(base) < 5 or len(cur) < 5:
            out[cat] = None
            continue
        edges = [i / n_bins for i in range(1, n_bins)]
        def hist(xs):
            h = [0.0] * n_bins
            for x in xs:
                for bi in range(n_bins):
                    if x <= (edges[bi] if bi < len(edges) else 1.0):
                        h[bi] += 1
                        break
            n = len(xs)
            return [max(v / n, 1e-4) for v in h]
        hb, hc = hist(base), hist(cur)
        psi = sum((c - b) * log(c / b) for b, c in zip(hb, hc))
        out[cat] = {"psi": round(psi, 4),
                    "drift": psi >= 0.25,
                    "n_baseline": len(base), "n_current": len(cur)}
    return out
