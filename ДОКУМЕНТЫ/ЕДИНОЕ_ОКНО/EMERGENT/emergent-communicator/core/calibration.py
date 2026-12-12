"""Калибровка и групповые метрики для Fidelity Engine v3.3 — референс.

Что реализовано:
- reliability-бины и ECE (expected calibration error) — стандартная методика оценки калибровки;
- Brier score как дополнительная метрика;
- реестр калибровок по (adapter_id, task_class, language, modality, model_version);
- имя сквозной модели риска для маршрута: end-to-end / частично / некалиброванная
  (сквозная калибровка маршрута, а не только отдельных адаптеров);
- оценка на отложенных данных (held-out): детерминированное разбиение по seed,
  метрики train/test считаются раздельно;
- групповые метрики строго по группам (язык / модальность / категория): среднее
  по всей выборке без разбивки намеренно не возвращается.

Ограничения: в пакете НЕТ реальных размеченных данных и калибровок реальных моделей;
функции проверяются на синтетических наборах (см. docs/FIDELITY_ENGINE.md).
"""
import random
from dataclasses import dataclass, field


def reliability_bins(scores, outcomes, n_bins: int = 10) -> list[dict]:
    """Равномерные бины по [0, 1]: count, mean_score (средняя уверенность),
    frac_positive (доля положительных исходов). Основа reliability diagrams."""
    acc = [{"i": i, "count": 0, "mean_score": 0.0, "frac_positive": 0.0, "_s": 0.0, "_p": 0.0}
           for i in range(n_bins)]
    for s, o in zip(scores, outcomes):
        i = min(n_bins - 1, max(0, int(float(s) * n_bins)))
        b = acc[i]
        b["count"] += 1
        b["_s"] += float(s)
        b["_p"] += 1 if o else 0
    for b in acc:
        n = b["count"]
        b["mean_score"] = b.pop("_s") / n if n else 0.0
        b["frac_positive"] = b.pop("_p") / n if n else 0.0
    return acc


def ece(scores, outcomes, n_bins: int = 10) -> float:
    """Expected Calibration Error: средневзвешенная |confidence - accuracy| по бинам."""
    bins = reliability_bins(scores, outcomes, n_bins)
    n = sum(b["count"] for b in bins)
    if not n:
        return 0.0
    return sum(b["count"] * abs(b["mean_score"] - b["frac_positive"]) for b in bins) / n


def brier(scores, outcomes) -> float:
    """Brier score: среднее (score - outcome)^2."""
    pairs = list(zip(scores, outcomes))
    if not pairs:
        return 0.0
    return sum((float(s) - (1 if o else 0)) ** 2 for s, o in pairs) / len(pairs)


def holdout_split(n: int, frac: float = 0.3, seed: int = 42):
    """Детерминированное разбиение индексов (train, test) — воспроизводимо при том же seed."""
    idx = list(range(n))
    random.Random(seed).shuffle(idx)
    k = max(1, int(round(n * frac))) if n >= 2 else 0
    return sorted(idx[k:]), sorted(idx[:k])


def evaluate_held_out(scores, outcomes, n_bins: int = 10, frac: float = 0.3, seed: int = 42) -> dict | None:
    """Оценка калибровки на отложенных данных. Бины (границы) единые; главный смысл —
    test-ECE считается на подмножестве, которое не участвовало в формировании записи.
    Возвращает None, если данных на отложенную выборку не хватает."""
    if len(scores) != len(outcomes):
        raise ValueError("scores и outcomes разной длины")
    tr, te = holdout_split(len(scores), frac, seed)
    if not te:
        return None
    return {
        "n_train": len(tr), "n_test": len(te),
        "train_ece": ece([scores[i] for i in tr], [outcomes[i] for i in tr], n_bins),
        "test_ece": ece([scores[i] for i in te], [outcomes[i] for i in te], n_bins),
        "train_brier": brier([scores[i] for i in tr], [outcomes[i] for i in tr]),
        "test_brier": brier([scores[i] for i in te], [outcomes[i] for i in te]),
        "seed": seed,
    }


@dataclass
class CalibrationRecord:
    adapter_id: str
    task_class: str            # класс задачи: asr, translation, tts, sign2text...
    language: str              # BCP 47 или "*"
    modality: str              # speech / text / sign / ...
    model_version: str
    n: int                     # размер размеченного набора
    ece: float                 # ECE на этом наборе
    created_at: str
    source: str = "reference"  # источник: reference / synthetic — реальных датасетов в пакете нет
    bins: list = field(default_factory=list)


class CalibrationRegistry:
    """Реестр калибровок. Поиск — по точному совпадению всех указанных полей
    («*» означает «любое»). Записи помечены source, чтобы не путать синтетику с реальными данными."""

    def __init__(self):
        self.records: list[CalibrationRecord] = []

    def add(self, rec: CalibrationRecord):
        self.records.append(rec)

    def lookup(self, adapter_id: str, task_class: str = "*", language: str = "*",
               modality: str = "*", model_version: str = "*") -> CalibrationRecord | None:
        for r in self.records:
            if r.adapter_id != adapter_id:
                continue
            if task_class not in ("*", r.task_class):
                continue
            if language not in ("*", r.language):
                continue
            if modality not in ("*", r.modality):
                continue
            if model_version not in ("*", r.model_version):
                continue
            return r
        return None


def route_fidelity_model(route, registry: CalibrationRegistry) -> str:
    """Сквозная калибровка маршрута: если все адаптеры маршрута имеют записи в реестре —
    end_to_end_fidelity_calibrated; если часть — partially_calibrated_fidelity;
    иначе — uncalibrated_fidelity_prior. Имя честно отражает покрытие."""
    ids = [a for a in getattr(route, "adapters", []) or [] if a]
    if not ids:
        return "uncalibrated_fidelity_prior"
    hit = [a for a in ids if registry.lookup(a) is not None]
    if len(hit) == len(ids):
        return "end_to_end_fidelity_calibrated"
    if hit:
        return "partially_calibrated_fidelity"
    return "uncalibrated_fidelity_prior"


def group_metrics(entries: list[dict], group_by: tuple = ("language", "modality", "category")) -> dict:
    """Метрики строго по группам (язык, модальность, категория, ...): count, mean_risk,
    clarify_rate, critical_rate. Средняя по всей выборке без разбивки НЕ возвращается —
    публикация только среднего скрывает различия групп (требование приёмки v3.3)."""
    out: dict[str, dict] = {}
    for g in group_by:
        groups: dict = {}
        for e in entries:
            groups.setdefault(e.get(g, "unknown"), []).append(e)
        out[g] = {}
        for val in sorted(groups):
            es = groups[val]
            out[g][val] = {
                "count": len(es),
                "mean_risk": sum(float(x.get("risk", 0.0)) for x in es) / len(es),
                "clarify_rate": sum(1 for x in es if x.get("decision") == "require_clarification") / len(es),
                "critical_rate": sum(1 for x in es if x.get("critical")) / len(es),
            }
    return out
