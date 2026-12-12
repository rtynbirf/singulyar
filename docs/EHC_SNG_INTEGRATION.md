# Emergent Human Communicator ↔ СИНГУЛЯР: интеграция v0.1

**Статус:** реализован исполняемый библиотечный слой планирования и свидетельств коммуникации. Это не production approval и не независимый аудит.

## Архитектурное решение

EHC не переносится в СИНГУЛЯР как второй мессенджер, второй формат сообщения или второй транспорт. Его функции раскладываются по уже существующим границам:

| EHC v3.2 concept | Канонический механизм СИНГУЛЯР | Решение |
|---|---|---|
| Message / provenance | SNG-MSG/1, `БИБЛИОТЕКИ/ткань/сообщение.mjs` | Используется существующий смысловой конверт. План хранит только `messageRef`; представление и транспорт не помещаются внутрь сообщения. |
| Modality/adapter route graph | ·21 + Adapter OS `AdapterRegistry` + `ткань/маршруты.mjs` | `adapter-os/src/communication-bridge.mjs` строит граф из живого реестра; нет второго каталога адаптеров. |
| Transport | SNG-P2P/1, ·22, SUCP | Второй транспорт не создаётся. Передача и шифрование остаются ответственностью существующего слоя. |
| Adapter trust | Adapter OS + проверенные манифесты и SUCP identity workstream | Маршрут требует `trustState=bundled|verified`; неизвестное доверие закрывает исполнение. Проверка сертификатной цепочки не дублируется. |
| Consent | ·53 / внешний контур согласий | Маршрут использует внешний `consentStore.hasActiveConsent()`. Сам модуль не выдаёт и не хранит согласия. |
| Explicit human choice | UI + identity/action boundary | Булево `chosenByPerson` не принимается. Нужен `verifyHumanAction()`, привязанный к route, actor, purpose и recipient. |
| Replay / durable delivery | SUCP mailbox, event IDs, inbox/outbox | EHC SQLite ReplayGuard не дублируется поверх SUCP. Для внешних мостов остаётся отдельный адаптер идемпотентности. |
| Delivered / perceived / understood | `ткань/свидетельство-коммуникации.mjs` | Отдельная модель свидетельств. Доставка не означает восприятие; восприятие не означает понимание. |
| Communication Fidelity | semantic-preservation kernel / Discipline of Thinking evidence | Пока `NOT_ASSESSED`. Известные потери перечисляются, но числовая точность или сохранение намерения не выдумываются. |
| Offline / persistence | PWA, IndexedDB, EIR ledger и SUCP durability | Этот слой не объявляет локальное хранилище долговечным или зашифрованным. |

## Что реализовано

### `БИБЛИОТЕКИ/adapter-os/src/communication-bridge.mjs` и ·51

- Читает реальные статусы существующего `AdapterRegistry`; не превращает `EXPERIMENTAL`, `UNKNOWN` или `UNAVAILABLE` в `READY`.
- Требует внешний `verifyAdapterTrust`; одно членство в реестре не считается доказательством доверия. В ·51 прототипе сверяется точная идентичность импортированных bundled adapter objects.
- Маппит существующие TTS, vibration, browser speech, camera, microphone, OCR, Whisper, gaze и Braille контракты в модальные рёбра.
- `device`/`local-if-used` отображаются в `local`; неизвестная и browser-dependent приватность остаётся `UNKNOWN` и закрывает маршрут.
- `PERMISSION_REQUIRED` сохраняется как `needs_consent`; browser-dependent capability не считается достаточной при неизвестной приватности.
- ·51 Adapter OS prototype получил UI-панель EHC: построить маршрут, увидеть статус/причины/Fidelity и явно запустить только локальные TTS/vibration adapters. Доставка собеседнику не заявляется.

### `БИБЛИОТЕКИ/ткань/маршруты.mjs`

- Перечисляет все простые пути в заданном графе до `maxHops`.
- Не удаляет маршруты из-за предпочтений: каждому назначается `within_policy`, `needs_consent`, `outside_preferences` или `unavailable`.
- Сохраняет причины и флаги: маршрут может одновременно требовать согласия и находиться вне предпочтений.
- Отзыв, неизвестное доверие/privacy, несовместимый язык и недоступность приводят к `unavailable`.
- `maxRoutes` и `maxHops` явно отражаются через `truncated=true` и diagnostics.
- p50/p95 представлены как суммы per-edge quantiles, а не как end-to-end percentiles. Ограничение задержки задаётся через `maxLatencyBudgetMs`.
- Confidence — некалиброванная оценка узкого места (минимум по рёбрам). Внешний calibrator принимается только с model ID и ссылкой на validation evidence.
- Fidelity остаётся `NOT_ASSESSED`, даже если список известных потерь пуст.
- Перед исполнением повторно проверяются актуальные состояния, доверие, privacy и (если задан) digest манифеста адаптера; согласия привязаны к субъекту, собеседнику, цели и получателю.
- Согласие собеседника не заменяется выбором отправителя. Явное действие может заменить только собственное согласие и только при успешной внешней проверке.
- `delivered` возвращается только при проверенной квитанции доставки.

### JSON Schema

Добавлены `schemas/sng-comm-plan-0.1.schema.json` и `schemas/sng-comm-receipt-0.1.schema.json`. Они фиксируют выходной контракт и отдельные события квитанции; ссылки внутри схемы — fragment-only, `$id` абсолютные.

### `БИБЛИОТЕКИ/ткань/свидетельство-коммуникации.mjs`

Состояния: `created → transport_accepted → delivered → perceived → understood`.

- `transport_accepted` требует проверенную квитанцию транспорта.
- `delivered` требует проверенное подтверждение устройства получателя.
- `perceived` и `understood` требуют отдельного проверяемого свидетельства именно получателя.
- Объект квитанции принимается только если создан тем же доверенным runtime; сериализованное состояние нельзя выдать за подтверждённую историю без отдельного проверяющего механизма.
- Понимание нельзя вывести из открытия сообщения, доставки, таймера или машинной оценки.
- Переходы только вперёд; события времени назад запрещены.

## Что намеренно не заявляется

1. Нет долговечного хранилища согласий: нужен внешний provider с отзывом и аудитом.
2. Нет identity/action verifier: без него маршрут вне предпочтений не исполняется.
3. Нет криптографической проверки адаптерных манифестов внутри нового модуля; он потребляет подтверждённое состояние доверия.
4. Нет E2EE, key management или replay journal внутри нового модуля; это зона SUCP.
5. ·51 Adapter OS prototype подключён. UI-проводка к ·21/·53/·55 и живой экспорт подписанных edge-манифестов/доверенных сертификатов из Adapter OS ещё не сделаны.
6. Нет движка оценки Communication Fidelity. До подключения и независимой проверки verifier статус остаётся `NOT_ASSESSED`.
7. RoutePlan и Receipt — эфемерные объекты текущего доверенного runtime, а не подписанные bearer tokens. Сериализованные планы и истории отклоняются; durable rehydration с криптографической проверкой здесь не реализована.
8. Нет независимого security audit, real-device matrix, production load/restore drill или заявления о соответствии стандартам.

## Уже существующие workstreams

На момент анализа в репозитории были отдельные открытые PR/ветки: #110 (intent → existing doors), #114 (EIR live capability discovery), #213 (SNG Intent Engine/PWA), #216 (accessibility/direct P2P), #174 (identity Gate 2), #175 (Rust SUCP core), #194 (three-runtime conformance), #202 (key lifecycle), #219 (durable SUCP mailbox). Этот такт их не переписывает и не заявляет их слияние.

## Проверка

В текущем наборе: 21 тест маршрутов/квитанций/Adapter OS bridge и 2 проверки JSON Schema (24/24 ожидают CI для текущего head). CI запускает их на каждый относящийся к интеграции pull request.

```sh
node --test ИНСТРУМЕНТЫ/test_s31_маршруты.mjs ИНСТРУМЕНТЫ/test_s31_schemas.mjs
```


## EHC-004 contracts (draft)

See [EHC-004 versioned contracts and API boundaries](../docs/EHC_v3.2_EHC-004_CONTRACTS.md). Eight contracts are published under `schemas/ehc/`. The existing `SNG-COMM-PLAN/0.1` and `SNG-COMM-RECEIPT/0.1` schemas remain unchanged; EHCPlan composes the existing route plan. The new contracts describe provider boundaries only and do not claim that production trust, consent, identity, transport receipt, Fidelity or deletion providers already exist.

Contract invariants are exercised by `ИНСТРУМЕНТЫ/test_ehc_004_contracts.mjs` in the EHC communication workflow. This test checks contract structure/invariants; it is not a full independent JSON Schema conformance validator or cryptographic provider test.


## EHC-004: versioned contracts and executable vertical slice

- Contract specification: [EHC-004](./EHC_v3.2_EHC-004_CONTRACTS.md).
- Eight versioned schemas live in `schemas/ehc/`; existing SNG-COMM-PLAN/0.1 and SNG-COMM-RECEIPT/0.1 remain canonical and are composed, not forked.
- Structural/invariant tests: `ИНСТРУМЕНТЫ/test_ehc_004_contracts.mjs`.
- Executable test vertical slice: `ИНСТРУМЕНТЫ/test_ehc_vertical_slice.mjs` — creates a real SNG-MSG/1 envelope, plans a route through PR #221 planner, requires explicit human action for an outside-preferences route, checks counterparty consent via an injected test provider, authorizes and executes through the existing route executor, then advances the receipt only with injected test evidence verifiers.
- The vertical slice uses deterministic in-memory test doubles. It is not a real network/two-device test and does not implement production identity, consent persistence, cryptographic trust, durable mailbox, or receiver signature verification.
- CI workflow runs both new test files alongside existing route/schema tests.
