# Исполнимый backlog v0.1

Приоритеты упорядочены по зависимостям. Первые задачи можно выполнять независимо от внешних LLM и GitHub Actions.

| ID | Задача | Выходной артефакт | Проверка |
|---|---|---|---|
| B-001 | Сверить канонические ТЗ/архитектуру/roadmap | baseline report | ссылки и SHA исходников |
| B-002 | Инвентаризировать существующие агентные проекты | capabilities.json | каждая capability привязана к коду/тесту |
| B-003 | Определить Task Contract schema | task.schema.json | JSON Schema positive/negative tests |
| B-004 | Определить event/provenance envelope | event.schema.json | chain validation tests |
| B-005 | Реализовать portable export | export tool | manifest/hash verification |
| B-006 | Реализовать staging import | import tool | clean-environment round-trip |
| B-007 | Реализовать adapter protocol | adapter interface + fake adapter | contract tests |
| B-008 | Подключить локальный executor | local adapter | offline integration test |
| B-009 | Подключить второй executor | remote adapter | substitution test |
| B-010 | Реализовать policy gate | policy module | forbidden-action tests |
| B-011 | Реализовать verifier | verifier module | injected false-success tests |
| B-012 | Встроить UI entry point | Singulyar UI patch | browser/mobile acceptance |
| B-013 | Сформировать release bundle | ZIP + SHA256 manifest | clean restore drill |

## Definition of Done

Задача закрыта только если:
- код/документ существует в репозитории;
- тест запускается воспроизводимо;
- тестовый результат приложен;
- ограничения и неизвестное явно описаны;
- нет скрытого изменения пользовательских данных или production-поведения.


## Контентная переносимость и GENESIS

| ID | Задача | Выходной артефакт | Проверка |
|---|---|---|---|
| B-014 | Инвентаризация GENESIS и происхождения материалов | genesis-baseline.csv/json | каждый материал имеет путь, версию, статус, источник и branch |
| B-015 | Схема Content Package | content-package.schema.json | schema positive/negative tests |
| B-016 | Локальный экспорт пакета | export-content tool | manifest/SHA-256 round-trip в чистой среде |
| B-017 | Генерация двух производных представлений | renderer adapters | сверка смысловых утверждений с каноном |
| B-018 | Профили возможностей площадок | platform-capabilities/*.json | дата проверки, ограничения, тестовые фикстуры |
| B-019 | Доступность и детская безопасность | content-safety checklist | субтитры/транскрипт/alt/права/возрастной аудит |
| B-020 | Публикационный адаптер с подтверждением | publisher adapter | dry-run по умолчанию; запись только после отдельного согласия |
| B-021 | Проверка независимости каналов | portability report | отключение одного адаптера не ломает экспорт и другие представления |

## Свидетельства исполнения (2026-12-16 · ветка genesis-portable-ep001)

Первый ход по Этапу 6 (пилот — серия 001 «А ПОЧЕМУ?»). Сделано по ТЗ, остальное — честно не закрыто.

| ID | Что сделано | Артефакт | Проверка |
|---|---|---|---|
| B-015 | Схема Content Package manifest `singulyar.content-package/0.1` | `schemas/content-package.schema.json` | позитив + 7 негативных кейсов PASS: `data/genesis/apo-chemu/ep-001/validation/schema-tests.json` |
| B-016 | Локальный экспорт-инструмент (pack/verify/schema) | `scripts/genesis_pack.py` | round-trip в чистой среде PASS: `data/genesis/apo-chemu/ep-001/validation/verify-clean.json`; tamper-отвержение PASS: `validation/verify-tamper.json` |
| B-017 | Два производных представления серии 001 | `derivatives/site-story/ep-001-story.json` (данные мира сайта) + `derivatives/reader/ep-001-reader.html` (читалка) | тексты = канон, квалификаторы «обычно/почти» сохранены; сверка вручную по canonical/scenes.json |
| B-019 | Доступность пилота | `captions/ep-001.srt` + `.vtt` + `transcript.md`, `accessibility/alt-texts.md` | тайминги — редакторские оценки (до записи диалога); возрастная маркировка в `metadata/metadata.json` |
| B-021 | Независимость каналов (частично) | читалка и пакет открываются без аккаунтов/платформ; сайт — первый свой канал | полный portability-report по двум внешним площадкам НЕ делался |

Не закрыто честно: B-014 (полная инвентаризация GENESIS — только серия 001), B-018 (профили площадок), B-020 (публикационный адаптер), смысловая сверка производных независимым проверяющим. Статус канона серии 001: production_draft — видео не существует, публикаций не было.
