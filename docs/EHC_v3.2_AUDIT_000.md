# EHC-000 — фактическая ревизия зависимостей и контрактов

**Дата среза:** 2026-12-12  
**Проверенная база:** `main` = `fd5c110b768761b0353b04c84451d3ea19fb1f7a`  
**Связанный implementation PR:** [#221](https://github.com/rtynbirf/singulyar/pull/221), head `2e1b44187f4c687456fdcf751896636ccd133d35`.  
**Связанный documentation PR:** [#222](https://github.com/rtynbirf/singulyar/pull/222), head `70d46860cf3b3fbb8f8ea8b3f563d2c41a3241a9`.

> Это аудит GitHub-состояния и доступных исходников на указанном SHA. Описание PR — заявление автора; оно не приравнивается к проверке кода на main. Все ветки и PR, перечисленные ниже, остаются отдельными от main, пока не слиты.

## 1. Итог

EHC v3.2 не начинается с нуля. В main уже есть смысловой конверт SNG-MSG/1, объектный протокол SNG-P2P/1, базовый Adapter OS, пользовательские двери ·21/·22 и экспериментальный сетевой контур LINK/SUCP. Дополнительные значимые реализации существуют в открытых PR и ветках.

Но **сквозной EHC на main пока отсутствует**. Нет доказанного пути, который связывает в одном исполняемом сценарии: актуальные capabilities → доверенный маршрут → проверенные согласия/действия → реальное исполнение через SUCP → подтверждённые receipts → отзыв/удаление производных данных.

Критически важная корректировка прежнего проектного документа: проверенный код ·53/PR #162 — восстановление DataChannel/соединения, а не consent authority. Не назначать ·53 владельцем согласий без отдельного подтверждённого контракта.

## 2. Подтверждённые канонические компоненты в main

| Компонент | Фактическое место | Что подтверждено | Граница |
|---|---|---|---|
| Смысл сообщения | `БИБЛИОТЕКИ/ткань/сообщение.mjs` | SNG-MSG/1, валидация, канонизация, provenance, запрет полей representation/transport/security | Не транспорт и не шифрование |
| Сборка ТКАНИ | `БИБЛИОТЕКИ/ткань/ткань.mjs` | Экспортирует SNG-MSG/1 и SNG-P2P/1 модули | EHC planner/receipt exports из PR #221 пока не в main |
| Объектная передача | `БИБЛИОТЕКИ/ткань/протокол.mjs`, `манифест.mjs` | SNG-P2P/1: offer/accept/chunk/complete/ack, манифест и целостность | Это контракт передачи байтов, не сетевой E2E транспорт |
| Локальный транспорт | `БИБЛИОТЕКИ/ткань/транспорт.mjs` | BroadcastChannel, локальный провод между контекстами одного origin | `возможности().сеть=false`; не использовать как межустройственный транспорт |
| Adapter OS | `БИБЛИОТЕКИ/adapter-os/src/core.mjs` | CapabilityModel, AdapterRegistry, MeaningRouter | Реестр — класс внутри `core.mjs`, не отдельный `src/registry.mjs`; registry membership не доказывает доверие |
| Базовые адаптеры | `БИБЛИОТЕКИ/adapter-os/adapters/basic.mjs` | text, TTS, vibration, browser speech, camera/microphone probes | Состояния и privacy объявляются адаптерами; реальное исполнение зависит от браузера/разрешений |
| Optional adapters | `БИБЛИОТЕКИ/adapter-os/adapters/contracts.mjs` | OCR, Whisper, gaze, Braille, Demucs contracts | В проверенном main они помечены EXPERIMENTAL |
| UI ·21/·22 | `СИНГУЛЯР_21_ОБЩЕНИЕ.html`, `СИНГУЛЯР_22_СВЯЗЬ.html` | Реальные существующие интерфейсы | В main нет подтверждённой сквозной EHC-проводки planner → executor → SUCP receipt |
| LINK/SUCP | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/` | Отдельный сетевой сервис и browser client; SUCP экспериментальный криптографический/транспортный слой | Не считать автоматически production E2EE или полным EHC |
| Репозиторий/сборка | `AGENTS.md`, `README.md` | Главная репозитория — статическая PWA без root package.json; у LINK есть собственный package.json | Не проектировать единый root Node build, которого нет |

### Точные архитектурные наблюдения

1. В `БИБЛИОТЕКИ/ткань/транспорт.mjs` есть только локальный BroadcastChannel transport. Он сам указывает `сеть:false` и `сквозной:false`.
2. В `БИБЛИОТЕКИ/adapter-os/src/core.mjs` находится существующий `AdapterRegistry`. Расширять его контракт или вводить отдельный trust verifier; второй registry не создавать.
3. `basic.mjs` и `contracts.mjs` предоставляют базовые и optional adapter contracts. Статус READY/EXPERIMENTAL должен идти от реального probe/health, а не из списка поддерживаемых типов.
4. `СВЯЗЬ/SUCP-0.1/IMPLEMENTATION-STATUS.md` документирует экспериментальные ограничения: отсутствие полного ratchet/forward secrecy, authenticated revocation/key transparency, надёжной межустройственной/межсетевой проверки и production audit в описанных срезах. Документ датирован 2026-12-09; его расхождения с актуальным клиентским кодом требуют отдельной синхронизации, но он запрещает безусловно заявлять production-ready.
5. Корневой `AGENTS.md` требует точной проверки записанного файла, свежего CI/evidence и осторожности с самозаписью. Корневой `README.md` описывает репозиторий как статическую PWA без сборщика. У LINK собственный изолированный Node package.

## 3. Открытые PR и ветки, которые нельзя считать интегрированными

Сравнения выполнены относительно `main` SHA `fd5c110...`. Числа ahead/behind — снимок сравнения веток, не оценка качества кода.

| PR / поток | Ветка | Ahead / behind | Состояние / фактическая граница |
|---|---|---:|---|
| [#221 EHC route planning](https://github.com/rtynbirf/singulyar/pull/221) | `feat/ehc-sng-orchestration-v0.1` | 51 / 0 | Draft; 24/24 contract tests и все 5 workflow checks (включая CodeQL) завершились success на указанном head. Не сквозная доставка |
| [#212 SNG-MSG ·21↔·22](https://github.com/rtynbirf/singulyar/pull/212) | `feat/sng-msg-live-21-22` | 6 / 8 | Open, не слит; BroadcastChannel одного origin, не межустройственная сеть |
| [#216 device/accessibility](https://github.com/rtynbirf/singulyar/pull/216) | `feat/device-communication-first-use` | 112 / 8 | Draft, не слит; пользовательские speech/AAC/haptics/Braille-compatible и direct P2P pilot с ручной сверкой отпечатков |
| [#174 Gate 2 identity](https://github.com/rtynbirf/singulyar/pull/174) | `feat/gate2-conformance-identity` | 2 / 36 | Open, не слит; PR описывает Python/JS vectors и interop, но branch diverged |
| [#175 Rust SUCP Core](https://github.com/rtynbirf/singulyar/pull/175) | `feat/rust-core-foundation` | 333 / 37 | Draft, не слит; богатый durable/session/E2E workstream, сильно diverged от main |
| [#194 three-runtime conformance](https://github.com/rtynbirf/singulyar/pull/194) | `work/wp01-protocol-interoperability` | 356 / 37 | Draft, не слит; PR body указывает exact-head CI часть running/queued |
| [#202 SUCP crypto hardening](https://github.com/rtynbirf/singulyar/pull/202) | `work/wp02-crypto-security` | 337 / 37 | Draft, не слит; PR body указывает тесты, но также явный epoch-control/recovery blocker |
| [#219 durable mailbox](https://github.com/rtynbirf/singulyar/pull/219) | `work/wp05-durable-delivery` | 333 / 37 | Draft, не слит; CI current head в PR body ещё выполнялся |
| [#173 two-browser SUCP E2E](https://github.com/rtynbirf/singulyar/pull/173) | `test/sucp-two-client-playwright` | 21 / 37 | Draft, не слит; заявлен relay path + handshake, P2P/failover/recovery не покрыты |
| [#114 EIR live discovery](https://github.com/rtynbirf/singulyar/pull/114) | `feat/eir-live-discovery-agent-pipeline-v0.2` | 95 / 183 | Draft, не слит; локальный EIR/agent pipeline, не EHC consent/communication executor |
| [#119 Semantic preservation kernel](https://github.com/rtynbirf/singulyar/pull/119) | `feat/semantic-preservation-kernel-v0.1` | 6 / 159 | Draft, не слит; comparator структурированных аннотаций, не extractor и не доказательство семантической эквивалентности |
| [#120 Semantic Core work package](https://github.com/rtynbirf/singulyar/pull/120) | отдельная ветка | — | Draft; документация и задачи Semantic Core, не EHC integration |

**Вывод по веткам:** несколько важных workstreams имеют значительный drift. Их нельзя механически объединять в один PR или считать «уже готовыми». Перед интеграцией — определить общий ancestor, выбрать минимальный commit set, rebase/cherry-pick на актуальный main и повторить все проверки на новом SHA. Особенно не переносить целиком ветку #175/#219 поверх main без плана конфликтов: она включает множество файлов и 37 коммитов отставания.

## 4. Состояние EHC по фактическим слоям

| EHC capability | Статус на main | Evidence / gap |
|---|---|---|
| SNG-MSG/1 meaning envelope | IMPLEMENTED | Код и экспорты в `ткань.mjs` |
| SNG-P2P/1 object protocol | IMPLEMENTED | Протокол объектов; не равен сетевой доставке |
| Adapter OS registry/capabilities | IMPLEMENTED | `core.mjs`, basic/contracts adapters |
| EHC planner/authorization | IMPLEMENTED в PR #221, не в main | 24/24 tests на PR head; нужен merge/rebase review |
| Adapter OS ↔ EHC bridge | IMPLEMENTED в PR #221, не в main | Локальный прототип; trust callback внешний |
| Live route UI в ·21/·55 | NOT INTEGRATED | PR #221 добавляет панель в Adapter OS prototype; PR #212 — отдельный ·21/·22 bridge |
| SUCP encrypted transport | EXPERIMENTAL | В main есть browser SUCP code; implementation status explicitly lists protocol/security/recovery limitations |
| Durable mailbox/restart recovery | PARTIAL / PR-ONLY | PR #219 и #175 содержат дальнейшую реализацию, но ветки не слиты и diverged |
| Gate 2 identity/device certificates | PR-ONLY | PR #174, branch behind 36 |
| Cryptographic adapter manifest trust/revocation | BLOCKED | PR #221 injects verifier; local object identity is not signed publisher trust chain |
| Human action proof | BLOCKED for EHC | PR #221 requires external verifier; local demo gesture check is not identity-bound proof |
| Durable consent authority | NOT FOUND in reviewed main | Нужен отдельный владелец, schema, persistence, revoke race and audit; ·53 не назначать автоматически |
| EHC receipts bound to real transport | PARTIAL / PR-ONLY | PR #221 event model is not durable and not connected to actual SUCP receiver evidence |
| Fidelity evaluator | NOT INTEGRATED | PR #119 comparator is annotation-based; EHC status remains NOT_ASSESSED |
| stop-and-delete-derived | NOT FOUND | Нет подтверждённого provenance graph + deletion coordinator + receipt |
| Independent security audit | NOT DONE | PR reviews/CI не заменяют независимый аудит |

## 5. Исправленные архитектурные решения

См.:
- [ADR-EHC-001 — канонические границы](adr/ADR-EHC-001-canonical-boundaries.md)
- [ADR-EHC-002 — consent, identity, trust gates](adr/ADR-EHC-002-consent-identity-trust.md)
- [ADR-EHC-003 — интеграция веток и доказательства](adr/ADR-EHC-003-branch-integration-evidence.md)

Решения, которые теперь считаются базовыми:
- EHC — orchestrator над существующими message/representation/transport/identity components.
- `AdapterRegistry` из Adapter OS — единственный registry; trust verification — отдельная проверка, не свойство membership.
- Локальный SNG-P2P transport не использовать для сети; реальную передачу делать через существующий LINK/SUCP boundary.
- ·53 не считать consent authority; consent provider остаётся архитектурным пробелом.
- Human action proof, identity proof и consent — три разных понятия.
- Не использовать PR-branch-only work как зависимость main, пока не согласован интеграционный commit set.
- Delivery/perception/understanding — независимые receipts; fidelity и deletion не имитировать.

## 6. Следующие действия, открывающие независимую разработку

1. EHC-001: зафиксировать sequence/data-flow diagrams и threat model, используя ADR-001…003.
2. EHC-004: опубликовать versioned contracts: AdapterTrustEvidence, CapabilitySnapshot, ConsentRecord, HumanActionProof, EHCPlan, TransportReceipt, FidelityReport, DeletionReceipt.
3. EHC-110/120: отдельный Adapter OS trust/revocation/capability workstream; не менять planner API без контракта.
4. EHC-140: reconcile Gate 2 branch #174 с main; только после rebase и точного CI — интеграционный identity verifier.
5. EHC-160/170: спроектировать durable consent provider и revoke-vs-execute semantics; не приписывать эти обязанности ·53.
6. EHC-310/320/330: согласовать EHC executor с LINK/SUCP PR #175/#219; сначала rebase/contract audit, затем интеграция.
7. EHC-410: durable receipt verifier поверх подтверждений реального транспорта; не принимать client-side assertions без proof.
8. EHC-510…550: спроектировать provenance/deletion; реализацию привязать к фактическим storage/processor boundaries.
9. EHC-450: semantic-core comparator можно использовать как один input, но не как authority; нужен reviewed corpus и явный human verdict.
10. После каждого интеграционного PR обновлять этот audit с новым main SHA и exact-head CI.

## 7. Что не проверялось этим аудитом

- Не выполнялся локальный checkout/полный запуск приложения в браузере или на физических устройствах.
- Не выполнялся внешний security/cryptographic audit.
- Не проверялись production secrets, TURN deployment, физические устройства и реальная сетевой NAT matrix.
- Не исследовались внешние сервисы/репозитории, если их контракт не был представлен в этом репозитории.
- PR descriptions и workflow summaries не заменяют повторный запуск после rebase.

**Статус EHC-000:** TESTED как GitHub source/PR inventory на зафиксированном snapshot; INTEGRATED не достигнут. G0 остаётся открытым до принятия sequence/data-flow diagrams, threat model и versioned contracts.
