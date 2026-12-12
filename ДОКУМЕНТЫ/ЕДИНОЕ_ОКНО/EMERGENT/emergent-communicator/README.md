# Emergent Human Communicator — стартовый пакет v3.3

Состав:
- `docs/` — принципы (в т. ч. Communication Fidelity), CHANGELOG, ROADMAP, матрица стандартов, формальная модель Fidelity Engine.
- `schemas/` — JSON Schema (2020-12): Message, ConsentRecord, AdapterManifest, PersonProfile, RoutePlan (v3.2, `$id` неизменяемы), FidelityAssessment/SemanticCore/Provenance (v3.3).
- `examples/` — пример сообщения, манифеста адаптера и оценки Fidelity.
- `planner/route_planner.py` + `test_planner.py` — референсный планировщик маршрутов по графу модальностей; демонстрация эмерджентности (новый адаптер → новые сквозные маршруты без правки ядра); независимые измерения маршрута (ADR-002) и расширяемая таксономия приватности (ADR-010).

Полное ТЗ v3.0 — в документе Claude (экспорт: меню ⋯ → Word / PDF / Markdown). Положите экспорт рядом, в `docs/`.

Что НЕ готово — см. docs/CHANGELOG.md (раздел «Известные ограничения») и docs/IMPLEMENTATION_STATUS.md.

## Консолидированная документация
- `docs/MASTER_SPEC_v3.1.md` — единое ТЗ и архитектурная спецификация.
- `docs/IMPLEMENTATION_STATUS.md` — статусы реализации и замечания по фактическому коду/схемам.
- `docs/ROADMAP_ACCEPTANCE.md` — этапы 3.1–4.0 и проверяемые критерии приёмки.
- `docs/TECHNICAL_DECISIONS.md` — архитектурные решения (ADR-001…013) и открытые вопросы.
- `docs/STANDARDS_MATRIX.md` — обновлённая матрица стандартов без заявления соответствия.
- `docs/FIDELITY_ENGINE.md` — формальная модель Semantic Fidelity Engine v3.3, методика, ограничения.

## Запуск проверок
```
pip install cryptography
python3 planner/test_planner.py      # v3.1: маршруты, согласия, эмерджентность
python3 tests/test_v32.py            # v3.2: trust, registry, consent, replay
python3 tests/test_v33.py            # v3.3: fidelity engine, калибровка, ADR-002/010
python3 tests/check_schemas.py       # release gate: JSON-синтаксис и разрешение $ref
```

Модули `core/`: trust (подпись и отзыв адаптеров), registry, consent, replay, fidelity (Semantic Fidelity Engine), calibration (ECE/бины/реестр/групповые метрики). Это референсная реализация без независимого аудита; см. `docs/IMPLEMENTATION_STATUS.md`.

## Что появилось в v3.3
- Semantic Fidelity Engine: таксономия смысловых ошибок, оценка риска по категориям из четырёх оснований, сквозная оценка маршрута, пороги и безопасная деградация (критически неоднозначное не выдаётся как однозначное), уточняющий диалог, back-translation.
- Provenance «источник → интерпретация → преобразование → представление» с хеш-цепочкой.
- События понимания: understood ставится только явным действием человека — автоматическое предположение о понимании запрещено на уровне движка.
- Калибровка: reliability-бины, ECE, реестр по (задача, язык, модальность, версия модели), оценка на отложенных данных, групповые метрики без «одного среднего».
- Закрыты ADR-002 и ADR-010; зафиксирована политика неизменяемых `$id` (ADR-007).

Веса, пороги и методика — эвристические значения по умолчанию и не валидированы; эталонных датасетов с участием целевых групп в пакете нет. Соответствие стандартам не заявляется.
