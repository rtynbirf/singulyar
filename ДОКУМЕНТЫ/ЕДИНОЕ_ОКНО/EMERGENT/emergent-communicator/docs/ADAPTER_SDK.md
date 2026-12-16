# Adapter SDK v3.4 — контракт, конформационный набор, сборка

Этап 3.4 роадмапа: адаптеры становятся подключаемыми органами коммуникатора —
с единым контрактом, обязательной сертификацией и интеграцией с движком верности.
Решения: ADR-014 (SDK), ADR-015 (конформация), ADR-016 (референсные адаптеры).

## 1. Контракт (ADR-14)

Адаптер объявляется манифестом: `adapter_manifest/3.2.json` (неизменный, ADR-007)
+ необязательное расширение `sdk_contract` (`adapter_manifest_sdk/3.4.json`):

| поле sdk_contract | смысл |
|---|---|
| `directions` | `decode` (сырой сигнал → SemanticCore) и/или `encode` (SemanticCore → представление) |
| `deterministic` | обещание: повторные прогоны на том же входе байт-в-байт равны (проверяется) |
| `uncertainty_policy` | `flag_or_refuse`: неизвестное либо помечается, либо отказ |
| `conformance_probes` | `unknown` / `ok` / `malformed` — честные пробы автора для сертификации |

Публичный API базового класса `adapters/sdk.py`:

```python
res = adapter.interpret(payload, ctx)   # DecodeResult(core, provenance, uncertainty_flagged)
enc = adapter.render(core, ctx)         # EncodeResult(payload, provenance)
```

Наследник реализует `_decode()`/`_encode()` и **не переопределяет** `interpret()/render()`:
в них живут шлюзы и проверки, которые нельзя обойти (конформационная проверка
`sdk_wrapper_intact` отклоняет переопределения).

### Три столпа контракта

1. **Согласие — шлюз SDK (fail closed).** `ctx.grants` — вердикт слоя согласий
   (вырабатывается `authorize_v2()` по ConsentRecord). Нет согласия — адаптер не
   исполняется (`AdapterError CONSENT_DENIED`, с перечнем недостающего). Если
   подключён `ctx.consent_store`, SDK перепроверяет вердикт у хранилища (defense in
   depth): отзыв собеседника виден немедленно. Согласие собеседника не подменяется ничем.
2. **Честность ядра проверяет SDK, а не совесть автора.** Каждый результат проходит
   инварианты: `message_id` совпадает с контекстом; `certainty` в [0,1]; альтернативы —
   пары (значение, вероятность); цепочка provenance целостна (хеш-цепочка), начинается
   с `source`, у интерпретации стоит `adapter_id` этого адаптера; encode завершается
   `representation`. Нарушение — `INTERNAL_VIOLATION`, тихо не проходит.
3. **Неопределённость видимая.** Адаптер либо честно помечает неоднозначность
   (`certainty < 1.0`, альтернативы — это вычисляет SDK как `uncertainty_flagged`),
   либо отказывается (`UNCERTAIN_INPUT`). Коды ошибок фиксированы: `CONSENT_DENIED`,
   `UNSUPPORTED_DIRECTION`, `MALFORMED_INPUT`, `UNCERTAIN_INPUT`, `MODEL_UNAVAILABLE`,
   `INTERNAL_VIOLATION` — посторонние исключения из адаптера наружу не проходят.

## 2. Конформационный набор (ADR-15)

`adapters/conformance.py::run_conformance(adapter)` — 12 проверок ПО ПОВЕДЕНИЮ:
`manifest_minimal`, `sdk_contract_declared`, `sdk_wrapper_intact`, `consent_gate`,
`counterparty_not_substitutable`, `error_contract`, `uncertainty_visibility`,
`provenance_integrity`, `no_auto_understanding`, `determinism_promise`,
`safe_degradation_integration`, `declared_loses_known`.

- набор не доверяет заявлениям: он посылает пробы и смотрит на поведение;
- набор сам не падает ни на каком адаптере — плохое поведение становится записью
  `fail` с деталями;
- `passed = true` только при ноль `fail` (skip не мешает — например, детерминизм
  не объявлен);
- отчёт сериализуем canonical(), схема `conformance_report/3.4.json`;
  **в этой версии отчёты не подписаны** — подпись отчёта и удалённая сертификация
  остаются открытыми.

Проверка «на жуликоватость» покрыта тестами: уверенность 1.0 на неизвестном,
переопределение шлюзов, фальшивый детерминизм, подменённый provenance — все ловятся.

## 3. Референсные адаптеры (ADR-16)

`adapters/reference.py` — исполняемая спецификация контракта:

- **PlainTextAdapter** (text↔text, deterministic): структурные правила (отрицание,
  числа, время, местоимения, имена-по-заглавной); слово вне правил несётся честно —
  `other@0.6` («слово вижу, смысл не интерпретировал»). Encode помечает неуверенное
  `[значение?]` и не притворяется уверенным.
- **LossyASRAdapter** (audio→text, deterministic, decode-only): детерминированная
  симуляция ASR с заявленными потерями (`prosody`, `negation_risk`, `emotion`) и
  честной путаницей: «пятнадцать/пятьдесят», «не/но» — критические категории с
  альтернативами; неизвестный токен → `other@0.2`, содержание не выдумывается.

Это симуляции, а не модели: их назначение — проверяемая интеграция, а не качество
распознавания.

## 4. Сборка (проверено тестом 10 в test_v34.py)

```
манифесты (подписаны Ed25519) → TrustStore → register_adapter → ModalityGraph
→ graph.routes() → authorize_v2(route, ConsentStore, ...)
→ adapter.interpret(payload, ctx(grants=route.consent_needed))
→ fidelity.assess(core, route) → build_clarification / build_safe_form
→ UnderstandingLedger (perceived — с свидетельством; understood — только человеком)
```

На сообщении с путаницей «не» + «пятнадцать/пятьдесят» маршрут с заявленными
потерями даёт `require_clarification`: отрицание — вопрос с вариантами, число —
неустановленное в безопасной форме, альтернативы показаны человеку. `understood`
автоматом невозможен (ValueError), ставится только явным действием человека.

## 5. Известные ограничения (честно)

- **WASM-песочница и permission broker НЕ реализованы** — остаются незакрытой
  частью этапа 3.4/4.0; capability-разрешения по-прежнему описаны только в схеме.
- Конформационные отчёты не подписаны; удалённой сертификации и реестра отчётов нет.
- Референсные адаптеры — детерминированные симуляции; никаких заявлений о качестве
  реального ASR/перевода.
- SDK не заменяет доверие (trust), согласия (consent) и планирование (planner) —
  он их соединяет и не пускает мимо.
- Независимый аудит отсутствует; соответствие стандартам не заявляется.
