# Changelog

## 2026-10-14 — Emergent prototype package 0.1.0
- Добавлен локальный интерактивный intent composer.
- Добавлен каталог 13 классов коммуникации.
- Добавлены core intent model, adapter registry placeholders, JSON Schema, unit tests.
- Добавлены ТЗ, целевая архитектура, исследование официальных источников, security/privacy, accessibility, roadmap, integration map, ADR и test plan.
- Сохранены предшествующие HTML-артефакты как reference inputs.
- Не подключены реальные внешние транспорты и не внесены изменения в опубликованный сайт.

## 2026-10-14 — repair pass 1
- Unified the browser UI and canonical communication-intent event contract.
- Added capability ID/status to selected proposal and aligned JSON Schema.
- Added runtime contract validation before local save/export.
- Fixed stale event snapshots; save/export now read current form state.
- Added explicit draft restoration and complete form reset.
- Made capability availability visible; disconnected adapters remain non-delivering.
- Expanded core tests to 14 assertions; recorded live/browser regression limits honestly.

## SNG-INTENT-ENGINE/1
- Added a unified intent/representation/routing engine over the existing core contract.
- Added capability-confirmed modality selection, explicit transformation registry, adapter compatibility checks, explainable fallback trace, local-draft fallback and consent-gated execution.
- Added regression tests and wired them into `verify.sh`.
- No existing adapter definitions or legacy core APIs were replaced. No live UI integration or new transport is claimed.

## 2026-12-11 — SNG-INTENT-ENGINE/1 · подключение к ·55
- Прототип `EMERGENT/prototype/app.js` переведён на планирование через движок; старые формы, локальное сохранение и экспорт сохранены.
- Добавлена интеграция в существующую дверь `СИНГУЛЯР_43_ЕДИНОЕ_ОКНО_КОММУНИКАЦИИ.html` через `js/sng-intent-engine-v1.js`.
- Bridge использует существующие кнопки намерений, видимые карточки и локальные ссылки на двери; старые фильтры и каталог остаются источником навигации.
- Для планов перехода введён локальный тип `door-navigation`; он не отправляет сообщения и не подменяет сетевые/сенсорные адаптеры.
- Добавлен тест bridge-интеграции и подключён к `verify.sh`.

## 2026-12-11 — Human-centred accessibility and content baseline
- Добавлен единый реестр официальных стандартов и практических источников: WCAG 2.2, ETSI EN 301 549, ISO 9241-210, W3C APG и COGA.
- Добавлены продуктовые правила по эргономике, понятному языку, выбору представления, provenance/licensing контента и пользовательским испытаниям.
- Добавлена проверка целостности реестра источников в `verify.sh`.
- Отключено сохранение GitHub checkout credentials в workflow после замечания security scanner.
- Документ фиксирует критерии качества, но не заявляет уже достигнутое соответствие стандартам.

## 2026-12-11 — ·55 human-centred route presentation
- Заменены внутренние названия движка на понятный человеку заголовок «Подходящие способы».
- Объяснено, что ссылка открывает существующий раздел, а сообщение не отправляется.
- Для ссылок маршрута задана минимальная высота 44 px как эргономический ориентир проекта; добавлена проверка в bridge-тест.
- Обновлены подписи и ошибки простым языком; исходный каталог и фильтры остаются рабочими.
