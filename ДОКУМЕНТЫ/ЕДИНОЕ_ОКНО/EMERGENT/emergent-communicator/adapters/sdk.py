"""Adapter SDK v3.4 — единый контракт адаптеров (этап 3.4, ADR-014).

Контракт:
- адаптер объявляется манифестом (adapter_manifest/3.2 + расширение sdk_contract/3.4);
- interpret(): сырой сигнал → SemanticCore + Provenance (этап интерпретации);
- render(): SemanticCore → представление целевой модальности (преобразование/представление);
- согласие — шлюз SDK: без вердикта слоя согласий (ctx.grants) исполнение отказывает
  (fail closed). SDK не заменяет authorize_v2() — он не пропускает адаптеры мимо
  вердикта согласий; согласие собеседника не подменяется ничем;
- честность ядра: SDK проверяет инварианты SemanticCore и Provenance у КАЖДОГО
  результата (диапазоны certainty, формат альтернатив, целостность хеш-цепочки,
  принадлежность шагов интерпретации этому адаптеру, message_id) — недобросовестный
  адаптер не проходит молча (INTERNAL_VIOLATION);
- неопределённость видимая: адаптер либо честно помечает неоднозначность
  (certainty < 1.0 и/или альтернативы), либо отказывается (UNCERTAIN_INPUT).
  Выдать объявленно-неизвестное содержание с полной уверенностью не может —
  это ловит конформационный набор (ADR-015) до подключения адаптера.

Разделение труда слоёв: trust (подпись манифеста) — в core/trust.py + core/registry.py;
согласия — core/consent.py; SDK проверяет только собственный контракт.

Чего здесь нет (ограничения, docs/ADAPTER_SDK.md «Известные ограничения»):
- WASM-песочницы и permission broker (остаются незакрытой частью этапа 3.4/4.0);
- подписанных конформационных отчётов и удалённой сертификации;
- независимого аудита; референсные адаптеры — детерминированные симуляции, не модели.
"""
from dataclasses import dataclass, field, asdict
from datetime import datetime
from core.fidelity import SemanticCore, Provenance, ProvenanceStep
from core.canonical import canonical

SDK_CONTRACT_VERSION = "3.4"

ADAPTER_ERROR_CODES = {
    "CONSENT_DENIED",         # нет действующего согласия (вердикт слоя согласий)
    "UNSUPPORTED_DIRECTION",  # направление не объявлено в sdk_contract
    "MALFORMED_INPUT",        # вход не соответствует объявленной форме
    "UNCERTAIN_INPUT",        # адаптер честно отказывается: содержание для него неизвестно
    "MODEL_UNAVAILABLE",      # модель/оборудование недоступны сейчас
    "INTERNAL_VIOLATION",     # адаптер нарушил инварианты SDK (честность ядра/провenance)
}


class AdapterError(Exception):
    """Структурная ошибка адаптера с машинным кодом (код обязателен)."""

    def __init__(self, code: str, detail: str, missing: list | None = None):
        if code not in ADAPTER_ERROR_CODES:
            raise ValueError(f"неизвестный код ошибки адаптера: «{code}»")
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail
        self.missing = list(missing or [])


@dataclass
class AdapterContext:
    """Контекст исполнения: идентификатор сообщения, цель обработки и вердикт слоя согласий.

    grants — действующие согласия, разрешённые authorize_v2()/ ConsentStore:
    {"self", "counterparty"}. SDK fail-closed: отсутствующее согласие = отказ.
    consent_store — необязательная сквозная перепроверка у хранилища (defense in depth).
    """
    message_id: str
    purpose: str = "convey"
    at: datetime | None = None
    grants: frozenset = frozenset()
    consent_store: object | None = None
    owner: str = ""
    counterparty: str | None = None


@dataclass
class DecodeResult:
    core: SemanticCore
    provenance: Provenance
    uncertainty_flagged: bool   # вычисляет SDK, а не адаптер: честность не на совести автора


@dataclass
class EncodeResult:
    payload: dict
    provenance: Provenance


class Adapter:
    """Базовый класс адаптера. Наследники реализуют _decode()/_encode(),
    НЕ переопределяя interpret()/render(): шлюзы согласий и проверки честности
    живут здесь и не могут быть обойдены (конформационная проверка
    sdk_wrapper_intact не пускает переопределения)."""

    sdk_contract_version = SDK_CONTRACT_VERSION

    def __init__(self, manifest: dict):
        if not isinstance(manifest, dict):
            raise AdapterError("MALFORMED_INPUT", "манифест должен быть словарём")
        for k in ("id", "version", "edges"):
            if k not in manifest:
                raise AdapterError("MALFORMED_INPUT", f"манифест без обязательного поля «{k}»")
        if not isinstance(manifest["edges"], list) or not manifest["edges"]:
            raise AdapterError("MALFORMED_INPUT", "манифест без рёбер (edges)")
        sc = manifest.get("sdk_contract") or {}
        if not isinstance(sc, dict):
            raise AdapterError("MALFORMED_INPUT", "sdk_contract должен быть словарём")
        self.manifest = manifest
        self.id = manifest["id"]
        self.version = manifest["version"]
        self.deterministic = bool(sc.get("deterministic", False))
        self.directions = tuple(sc.get("directions") or ("decode", "encode"))
        bad = set(self.directions) - {"decode", "encode"}
        if not self.directions or bad:
            raise AdapterError("MALFORMED_INPUT",
                               f"недопустимые directions: {sorted(bad) or 'пусто'}")
        self.probes = sc.get("conformance_probes") or {}
        self.required_grants = frozenset(
            c for e in manifest["edges"] for c in (e.get("consent_of") or ()))
        self.required_scopes = frozenset(
            s for e in manifest["edges"] for s in (e.get("scopes") or ("recognize",)))

    # ------------------------------------------------------------------ шлюзы
    def _gate(self, ctx: AdapterContext):
        missing = self.required_grants - set(ctx.grants)
        if missing:
            raise AdapterError("CONSENT_DENIED",
                               "нет действующего согласия: " + ", ".join(sorted(missing)),
                               sorted(missing))
        store = ctx.consent_store
        if store is None:
            return
        now = ctx.at or datetime.now()
        for sc in sorted(self.required_scopes):
            if "self" in self.required_grants and not store.is_granted(
                    ctx.owner, sc, ctx.purpose, "*", now):
                raise AdapterError("CONSENT_DENIED",
                                   f"хранилище согласий не подтверждает «{sc}» для владельца",
                                   ["self"])
            if "counterparty" in self.required_grants and (
                    ctx.counterparty is None or not store.is_granted(
                        ctx.counterparty, sc, ctx.purpose, ctx.owner, now)):
                raise AdapterError("CONSENT_DENIED",
                                   f"хранилище согласий не подтверждает «{sc}» для собеседника "
                                   "(согласие собеседника не заменяется ничем)",
                                   ["counterparty"])

    # ------------------------------------------------------------- публичный API
    def interpret(self, payload, ctx: AdapterContext) -> DecodeResult:
        """Сырой сигнал → SemanticCore. Шлюз согласий + проверки честности ядра."""
        if "decode" not in self.directions:
            raise AdapterError("UNSUPPORTED_DIRECTION",
                               f"адаптер {self.id} не объявляет направление decode")
        self._gate(ctx)
        try:
            core, prov = self._decode(payload, ctx)
        except AdapterError:
            raise
        except (ValueError, KeyError, TypeError, IndexError, AttributeError) as e:
            raise AdapterError("MALFORMED_INPUT", f"{type(e).__name__}: {e}") from e
        if not isinstance(core, SemanticCore) or not isinstance(prov, Provenance):
            raise AdapterError("INTERNAL_VIOLATION",
                               "_decode обязан вернуть (SemanticCore, Provenance)")
        self._verify_core(ctx, core)
        self._verify_provenance(prov, need_representation=False, call="decode")
        return DecodeResult(core, prov,
                            uncertainty_flagged=any(it.certainty < 1.0 or it.alternatives
                                                    for it in core.items))

    def render(self, core: SemanticCore, ctx: AdapterContext) -> EncodeResult:
        """SemanticCore → представление целевой модальности."""
        if "encode" not in self.directions:
            raise AdapterError("UNSUPPORTED_DIRECTION",
                               f"адаптер {self.id} не объявляет направление encode")
        if not isinstance(core, SemanticCore):
            raise AdapterError("MALFORMED_INPUT", "render ожидает SemanticCore")
        self._gate(ctx)
        try:
            payload, prov = self._encode(core, ctx)
        except AdapterError:
            raise
        except (ValueError, KeyError, TypeError, IndexError, AttributeError) as e:
            raise AdapterError("MALFORMED_INPUT", f"{type(e).__name__}: {e}") from e
        if not isinstance(payload, dict) or not isinstance(prov, Provenance):
            raise AdapterError("INTERNAL_VIOLATION",
                               "_encode обязан вернуть (dict, Provenance)")
        self._verify_provenance(prov, need_representation=True, call="encode")
        return EncodeResult(payload, prov)

    # ------------------------------------------------------------- инварианты
    def _verify_core(self, ctx: AdapterContext, core: SemanticCore):
        if core.message_id != ctx.message_id:
            raise AdapterError("INTERNAL_VIOLATION",
                               f"message_id ядра «{core.message_id}» ≠ контексту «{ctx.message_id}»")
        for it in core.items:
            if not it.category or not isinstance(it.category, str):
                raise AdapterError("INTERNAL_VIOLATION", "пустая категория элемента ядра")
            if not (0.0 <= it.certainty <= 1.0):
                raise AdapterError("INTERNAL_VIOLATION",
                                   f"certainty вне [0,1] у «{it.value}»: {it.certainty}")
            for alt in it.alternatives:
                if len(alt) != 2 or not (0.0 <= alt[1] <= 1.0):
                    raise AdapterError("INTERNAL_VIOLATION",
                                       f"альтернатива без пары (значение, вероятность): {alt!r}")

    def _verify_provenance(self, prov: Provenance, need_representation: bool, call: str):
        if len(prov.steps) < 2:
            raise AdapterError("INTERNAL_VIOLATION",
                               f"{call}: цепочка provenance короче 2 шагов (источник + интерпретация)")
        if not prov.chain_ok():
            raise AdapterError("INTERNAL_VIOLATION", f"{call}: хеш-цепочка provenance нарушена")
        first, last = prov.steps[0]["step"], prov.steps[-1]["step"]
        if first["stage"] != "source" or first["input_ref"] is not None:
            raise AdapterError("INTERNAL_VIOLATION", f"{call}: цепочка не начинается с «source»")
        if need_representation and last["stage"] != "representation":
            raise AdapterError("INTERNAL_VIOLATION",
                               "encode: цепочка обязана заканчиваться этапом «representation»")
        if not any(s["step"].get("adapter_id") == self.id for s in prov.steps):
            raise AdapterError("INTERNAL_VIOLATION",
                               f"{call}: ни один шаг provenance не принадлежит адаптеру {self.id}")

    # ------------------------------------------------------------- переопределяемые
    def _decode(self, payload, ctx: AdapterContext):
        raise AdapterError("UNSUPPORTED_DIRECTION", "адаптер не реализовал _decode")

    def _encode(self, core: SemanticCore, ctx: AdapterContext):
        raise AdapterError("UNSUPPORTED_DIRECTION", "адаптер не реализовал _encode")

    # ------------------------------------------------------------- сертификация
    def report_dict(self, checks) -> dict:
        return {
            "adapter_id": self.id,
            "manifest_version": self.version,
            "sdk_contract": {"version": self.sdk_contract_version,
                             "deterministic": self.deterministic,
                             "directions": list(self.directions)},
            "checks": checks,
            "passed": all(c["status"] != "fail" for c in checks),
        }
