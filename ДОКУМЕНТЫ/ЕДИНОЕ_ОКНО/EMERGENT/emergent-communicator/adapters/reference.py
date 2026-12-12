"""Референсные адаптеры v3.4 — исполняемая спецификация контракта SDK (ADR-016).

ДВА ЧЕСТНЫХ ОГРАНИЧЕНИЯ, которые нельзя терять:
1. Это ДЕТЕРМИНИРОВАННЫЕ СИМУЛЯЦИИ, а не модели распознавания: словари и таблицы
   путаницы зафиксированы в коде. Они существуют, чтобы конформационный набор и
   интеграция с движком верности были проверяемы без внешних зависимостей.
2. Категории SemanticCore — классы ошибок преобразований (таксономия v3.3), а не
   лингвистическая разметка; интерпретации здесь намеренно упрощены.
"""
import re
from core.fidelity import CoreItem, SemanticCore, Provenance, ProvenanceStep
from .sdk import Adapter, AdapterError, AdapterContext

# ---------------------------------------------------------------------------
# PlainTextAdapter: текст → текст. Полностью детерминированный.
# Слова, не попавшие в структурные правила, несутся с честной уверенностью 0.6:
# «слово вижу, смысл не интерпретировал» — неизвестное не выдаётся за известное.
# ---------------------------------------------------------------------------
_NEGATIONS = {"не", "нет", "ни", "нельзя", "не надо"}
_PRONOUNS = {"я", "ты", "он", "она", "мы", "вы", "они"}
_NUMBERS = {"один": "1", "два": "2", "три": "3", "пять": "5", "шесть": "6", "девять": "9",
            "десять": "10", "пятнадцать": "15", "пятьдесят": "50", "сто": "100"}
_TIME_RE = re.compile(r"^\d{1,2}[:.]\d{2}$")
_DIGITS_RE = re.compile(r"^\d+$")


def _clean(tok: str) -> str:
    return tok.strip(",.!?;:«»\"'")


class PlainTextAdapter(Adapter):
    def _decode(self, payload, ctx: AdapterContext):
        if not isinstance(payload, dict):
            raise AdapterError("MALFORMED_INPUT", "payload должен быть словарём")
        if "text" not in payload or not isinstance(payload["text"], str):
            raise AdapterError("MALFORMED_INPUT", "payload без текстового поля «text»")
        if not payload["text"].strip():
            raise AdapterError("MALFORMED_INPUT", "пустой текст — интерпретировать нечего")
        lang = payload.get("language", "ru-RU")

        items = []
        for tok in payload["text"].split():
            t = _clean(tok)
            if not t:
                continue
            low = t.lower()
            surface = tok
            if low in _NEGATIONS:
                items.append(CoreItem("negation", "не" if low in ("не", "нет", "ни") else low,
                                      surface, 0.95))
            elif _TIME_RE.match(low):
                items.append(CoreItem("time", low.replace(".", ":"), surface, 1.0))  # точное структурное совпадение
            elif _DIGITS_RE.match(low):
                items.append(CoreItem("number", low, surface, 1.0))  # цифры перенесены дословно
            elif low in _NUMBERS:
                items.append(CoreItem("number", _NUMBERS[low], surface, 0.95))
            elif low in _PRONOUNS:
                items.append(CoreItem("person", low, surface, 0.97))
            elif t[:1].isupper() and len(t) > 1:
                # эвристика имени собственного: уверенность честно снижена
                items.append(CoreItem("name", t, surface, 0.7))
            else:
                items.append(CoreItem("other", low, surface, 0.6))

        core = SemanticCore(message_id=ctx.message_id, representation_ref=f"text:{lang}",
                            language=lang, modality="text", model_version=self.version,
                            items=items)
        src_ref = "payload#text:" + str(len(payload["text"]))
        prov = Provenance()
        prov.add(ProvenanceStep("source", src_ref))
        avg = (sum(i.certainty for i in items) / len(items)) if items else 0.0
        prov.add(ProvenanceStep("interpretation", f"core#text:{ctx.message_id}", src_ref,
                                self.id, round(avg, 4), model_version=self.version,
                                notes="детерминированный референс-адаптер (симуляция)"))
        return core, prov

    def _encode(self, core: SemanticCore, ctx: AdapterContext):
        parts = []
        for it in core.items:
            part = it.value if it.certainty >= 0.9 else f"[{it.value}?]"
            parts.append(part)
        if not parts:
            raise AdapterError("UNCERTAIN_INPUT", "в ядре нет ни одного элемента для отображения")
        payload = {"text": " ".join(parts), "representation": "text",
                   "language": core.language or "ru-RU"}
        core_ref = f"core#text:{core.message_id}"
        prov = Provenance()
        prov.add(ProvenanceStep("source", core_ref))
        prov.add(ProvenanceStep("transform", f"repr#text-pre:{core.message_id}", core_ref,
                                self.id, 1.0, model_version=self.version))
        prov.add(ProvenanceStep("representation", f"payload#text:{core.message_id}",
                                f"repr#text-pre:{core.message_id}", self.id, 1.0,
                                model_version=self.version))
        return payload, prov


# ---------------------------------------------------------------------------
# LossyASRAdapter: аудио (токены) → текст. Детерминированная симуляция ASR
# с ЗАЯВЛЕННЫМИ потерями (prosody, negation_risk, emotion) и честной путаницей:
# «пятнадцать/пятьдесят», «не/но» — критические категории с альтернативами.
# ---------------------------------------------------------------------------
_ASR_TABLE = {
    "w_greet":   ("other", "привет", 0.9, []),
    "w_ne":      ("negation", "не", 0.45, [("но", 0.35)]),
    "w_15":      ("number", "пятнадцать", 0.45, [("пятьдесят", 0.30)]),
    "w_50":      ("number", "пятьдесят", 0.60, [("пятнадцать", 0.25)]),
    "w_ya":      ("person", "я", 0.92, [("мы", 0.06)]),
    "w_kto":     ("person", "кто", 0.90, []),
    "w_come":    ("modality", "прийти", 0.80, [("принести", 0.15)]),
    "w_time18":  ("time", "18:00", 0.85, []),
    "w_tomorrow": ("time", "завтра", 0.80, []),
}
ASR_LOSSES = ("prosody", "emotion")   # negation_risk не заявляем маршрутом: он в интерпретации


class LossyASRAdapter(Adapter):
    def _decode(self, payload, ctx: AdapterContext):
        if not isinstance(payload, dict):
            raise AdapterError("MALFORMED_INPUT", "payload должен быть словарём")
        tokens = payload.get("audio_tokens")
        if not isinstance(tokens, list) or not tokens:
            raise AdapterError("MALFORMED_INPUT",
                               "payload без непустого списка «audio_tokens»")
        if any(not isinstance(t, str) for t in tokens):
            raise AdapterError("MALFORMED_INPUT", "audio_tokens должен быть списком строк")

        items = []
        for tok in tokens:
            if tok in _ASR_TABLE:
                cat, val, cert, alts = _ASR_TABLE[tok]
                items.append(CoreItem(cat, val, tok, cert, list(alts)))
            else:
                # неизвестный токен: содержание НЕ выдумываем — честный низкий интервал
                items.append(CoreItem("other", f"<{tok}>", tok, 0.2, []))

        core = SemanticCore(message_id=ctx.message_id, representation_ref="text:ru-RU",
                            language="ru-RU", modality="audio", model_version=self.version,
                            items=items)
        src_ref = f"payload#audio:{len(tokens)}tok"
        prov = Provenance()
        prov.add(ProvenanceStep("source", src_ref))
        avg = sum(i.certainty for i in items) / len(items)
        prov.add(ProvenanceStep("interpretation", f"core#asr:{ctx.message_id}", src_ref,
                                self.id, round(avg, 4), model_version=self.version,
                                notes="симуляция ASR: таблица путаницы детерминирована; "
                                      "заявленные потери: " + ", ".join(ASR_LOSSES)))
        return core, prov
