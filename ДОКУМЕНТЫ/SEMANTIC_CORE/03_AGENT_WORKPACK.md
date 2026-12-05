# Пакет заданий специализированным агентам

Все агенты работают ради одной цели из 00_MANDATE.md. Перед началом читают этот мандат, локальный AGENTS.md и относящиеся к задаче документы.

| Роль | Конкретный результат | Запрещённая подмена |
|---|---|---|
| PID0 Research | Реестр стандартов/реализаций/бенчмарков/лицензий с URL, версиями, датами, применимостью, контрсвидетельствами | список модных названий без проверки |
| Architect | ADR, схема контрактов, ownership, failure semantics, migration plan | ещё одна абстрактная схема без привязки к коду |
| Corpus/RUVSON | реальный corpus adapter, coverage manifest, byte identity, licensing metadata | выдуманное покрытие |
| Translation | production engine adapter, pinned model revision, actual inference receipt | mock под видом production |
| Semantic extraction | proposition/participant/relation extraction с spans, alternatives, confidence provenance | один LLM ответ как ground truth |
| Alignment | many-to-many alignment, unmatched spans, calibrated uncertainty | принудительное 1:1 выравнивание |
| Evaluation | фактические COMET/MetricX inference, воспроизводимые input/output, лицензии | score как доказательство истины |
| Verification | контрпримеры и структурные тесты, UNKNOWN, independent challenge | только happy-path |
| Discipline gateway | реальный D↔USE bridge, human context/decision contract | копирование EventStore другой системы |
| Nemoy | append-only genealogy, integrity checks, branch reconciliation | архив результатов без истории становления |
| Singulyar UX | evidence viewer: source/target spans, alternatives, uncertainty, human decision | красивый интерфейс без работающего потока |
| Integrator | end-to-end run, dependency closure, recovery, reproducibility | отчёт о зелёных unit tests вместо E2E |

## Формат сдачи каждой работы
1. Цель и закрываемый блокер.
2. Исходное состояние и точные пути/символы кода.
3. PID0 источники и применимость.
4. PID1 diff/PR.
5. Тесты: команда, среда, сырой результат.
6. Реальные входы/выходы и hashes (если применимо).
7. Известные ограничения, UNKNOWN и контрпримеры.
8. Что стало возможным для всего устройства.
9. Открытые зависимости и следующий проверяемый шаг.

## Правила координации
- Не создавать параллельные реализации одного контракта без ADR.
- Не менять чужую модель/хранилище; использовать адаптер.
- Конфликт требований оформлять как alternatives + evidence, не скрывать.
- Любое изменение контракта сопровождается схемой, тестом и миграцией.
- Параллельная работа допустима по независимым органам; интеграция — через согласованный контракт и run_id.
- При новых обстоятельствах пересмотреть план, записать причину и сохранить прежнюю версию.
