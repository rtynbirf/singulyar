# Singulyar Emergent — прототип, ТЗ и план интеграции

**Срез подготовки:** 14 октября 2026. **Статус:** инженерный пакет и локально запускаемый прототип; не production-мессенджер. Архив не изменяет опубликованный GitHub Pages сайт автоматически.

## Быстрый запуск

1. Распакуйте архив.
2. Откройте `prototype/index.html` в актуальном браузере. Для локального прототипа сервер не обязателен; если браузер ограничивает локальные функции, запустите `python -m http.server 8080` из корня пакета и откройте `http://localhost:8080/prototype/`.
3. Для проверки ядра установите Node.js 20+ и выполните `./verify.sh`. Полная проверка JSON Schema дополнительно использует Python `jsonschema` (если пакет установлен). Если Chromium доступен, `./verify.sh` автоматически запускает 7 браузерных сценариев; детали ограничения storage shim — в `docs/14_BROWSER_E2E_RESULTS.md`.

## Что реально работает в этом пакете

- Интерактивный сценарий выбора намерения, адресата, срочности и модальностей.
- Каталог 13 классов коммуникации, где класс не смешан с брендом приложения.
- Объяснимые предложения способов связи, ранжирование по модальностям/срочности, ручной выбор, локальный черновик и экспорт JSON.
- Единый runtime-контракт события, встроенная проверка перед сохранением/экспортом, JSON Schema и capability ID/status в предложении.
- Исправлена ошибка устаревшего снимка: экспорт и сохранение всегда берут текущие поля формы; локальный черновик можно явно восстановить.
- Явный статус «не отправлено»; никаких скрытых сетевых вызовов или реальных платежей.
- Реестр адаптеров со статусами и явной границей между локальной возможностью, требующей проверки возможностью устройства и неподключённым транспортом. Тесты контракта и документация интеграции.
- Добавлен integration candidate `integrations/intent-composition-panel.js` под реальные селекторы существующего hub и инструкция подключения `integrations/INTEGRATION_PATCH_GUIDE.md`.
- Сохранены предыдущие HTML-артефакты в `integrations/` как материалы, а не как доказательство интеграции.

## Основная идея

Singulyar — не новый универсальный чат, который пытается заменить все приложения. Это **среда выбора и композиции коммуникации**: человек формулирует намерение; система предлагает способы на основании доступности, отношений, контекста и возможностей устройств; человек подтверждает; адаптер исполняет; журнал показывает результат и происхождение данных.

`Человек → Отношение/Круг → Намерение → Контекст и доступность → Выбор человека → Адаптер/транспорт → Подтверждённый результат → Память по разрешению`.

## Важное по реальному проекту

Публичный hub и GitHub README были просмотрены 14.10.2026; текущий проект уже содержит поле намерения, ·29 СВОБОДА (Composition Engine), ·30 ТКАНЬ, ·41 НАМЕРЕНИЕ, ·53 СВЯЗЬ ЧЕЛОВЕКА и ·54 ПИР. Модуль ·21 уже преобразует смысл в доступные представления, а ·22 объявляет девять каналов и fallback к тексту. Поэтому этот прототип не должен становиться ещё одной дверью или заменять эти модули: его роль — тестовый composer/реестр возможностей, который необходимо встроить за существующим полем намерения и связать с существующими контрактами. Детали с источниками и границами проверки — `integrations/CURRENT_REPO_AUDIT.md`.

**Номер ·43 не назначать:** он конфликтует с текущим счётчиком дверей. Сохранённый `legacy-proposal-43.html` — только исторический артефакт. В этой ветке добавлен bridge в существующую дверь ·55 через PR #213: он дополняет текущие кнопки намерений и ссылки на двери, но не заменяет их. Изменение ещё не слито и не опубликовано; GitHub Pages продолжает показывать предыдущую версию до принятия PR и деплоя.

Смотрите `docs/00_STATUS_AND_EVIDENCE.md` первым, затем `docs/12_REPAIR_REPORT.md` — отчёт об исправлениях и границах тестирования. Текущий результат: unit/contract — 14/14; Chromium browser-flow — 7/7. Это не означает тестирования опубликованного сайта: тест использует in-memory storage shim, а исполняемый regression на pinned commit исходного репозитория ещё не подтверждён. Подробности — `TEST_RESULTS.txt` и `docs/14_BROWSER_E2E_RESULTS.md`.

## SNG-INTENT-ENGINE/1

`src/intent-engine.js` adds a unified intent, representation and route planner on top of the existing `core.js` API. It validates the existing intent contract, uses `rankChoices()` for explainable ordering, requires explicitly confirmed modality capabilities and registered transformations, checks adapter intent/modality support, and returns a trace explaining every fallback decision.

The engine is planning-only until `execute()` is explicitly called. Execution rechecks the unchanged intent/recipient and delegates to the adapter only when the existing `canDeliver()` consent gate passes. It reports `sent-to-provider` separately from `delivered`; delivery requires an explicit provider receipt. The built-in adapter catalogue remains unchanged; Matrix and ActivityPub remain disconnected.

Run `node tests/intent-engine.test.js` or `./verify.sh`. The engine is connected to the existing ·55 intent controls in this PR through `js/sng-intent-engine-v1.js`. The bridge only ranks and opens existing local door links; it does not send messages. It does not claim that the prototype's accessibility representations are physically available without runtime capability confirmation. The change is not live on GitHub Pages until the PR is merged and deployed.

## Подключение к существующей двери ·55

`СИНГУЛЯР_43_ЕДИНОЕ_ОКНО_КОММУНИКАЦИИ.html` теперь получает аддитивный bridge `js/sng-intent-engine-v1.js` и загружает `core.js`, `adapters.js` и `intent-engine.js` из этого пакета. Bridge подписывается на существующие кнопки `[data-intent]`, читает уже отфильтрованные карточки `#grid .tile` и их существующие локальные ссылки, затем передаёт кандидатов в SNG-INTENT-ENGINE/1. Текущий фильтр, карточки, ссылки, поиск и их обработчики не заменяются.

Адаптеры bridge-типа `door-navigation` создаются только для найденных на странице same-origin ссылок. Они подтверждают исключительно переход к существующей двери с текстовым контекстом; они не являются транспортом и не имеют `send()`. Bridge не вызывает `execute()`, не отправляет сообщения, не хранит текст запроса, не пишет телеметрию и не объявляет доступность устройств. Проверка Брайля/AAC/речи/вибро и фактического канала остаётся внутри целевой двери.

`tests/hub-intent-engine.test.js` проверяет привязку к существующей кнопке, фильтрацию внешних ссылок и отсутствие доставки. `verify.sh` включает этот тест.

## Human-centred accessibility and content

The project baseline is now documented in `docs/17_HUMAN_CENTERED_ACCESSIBILITY_AND_CONTENT.md`. It translates WCAG 2.2, ETSI EN 301 549, ISO 9241-210, W3C APG and W3C cognitive-accessibility guidance into implementation and user-testing rules. The curated primary-source register is `docs/accessibility-content-sources.json`; `tests/accessibility-content.test.js` validates its structure and is part of `./verify.sh`.

This is a product-quality baseline, not a claim that the current prototype already conforms to every listed standard. Real assistive-technology and user testing remain required.
