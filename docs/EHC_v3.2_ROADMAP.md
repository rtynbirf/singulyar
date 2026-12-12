# EHC v3.2 — дорожная карта реализации для независимых агентов

**Статус:** рабочая декомпозиция; ни одна волна не считается завершённой только по наличию документа или PR.  
**Связанное ТЗ:** [EHC_v3.2_TZ.md](./EHC_v3.2_TZ.md).  
**Фактическая ревизия:** [EHC-000 audit](./EHC_v3.2_AUDIT_000.md).  
**Архитектурные решения:** [ADR-001](./adr/ADR-EHC-001-canonical-boundaries.md), [ADR-002](./adr/ADR-EHC-002-consent-identity-trust.md), [ADR-003](./adr/ADR-EHC-003-branch-integration-evidence.md).  
**Стартовая реализация:** [PR #221](https://github.com/rtynbirf/singulyar/pull/221), ветка `feat/ehc-sng-orchestration-v0.1` — ограниченный слой планирования/свидетельств и мост Adapter OS, не полная система.

## 0. Принцип исполнения

Работа распараллеливается по независимым контрактам. У каждого пакета — один владелец-агент, входы/выходы, блокирующие зависимости, тестовый контракт и отдельный PR. Интеграционный агент сводит результаты только через опубликованные API/schema и проверяет сквозной сценарий.

**Запрет:** два агента не меняют одновременно один и тот же канонический файл или схему без назначенного интегратора. Не создавать «временный» второй транспорт, consent store, adapter registry или identity provider.

## 1. Карта потоков

| Поток | Зона | Выход | Параллельность |
|---|---|---|---|
| A. Архитектура и контракты | schemas, ADR, state machines, threat model | стабильные versioned contracts | стартовый, блокирует API интеграцию |
| B. Adapter trust & capability | Adapter OS, manifests, revocation | доверенный capability snapshot | параллельно C/D |
| C. Identity & human action | ·19 / identity Gate 2 | verifier и одноразовый proof действия | параллельно B/D |
| D. Consent lifecycle | ·53 / consent provider | durable consent + revoke semantics | параллельно B/C |
| E. Planner & policy | ·21 + ·30 ткань + PR #221 | план маршрута, объяснения, invalidation | после A; интегрирует B/C/D seam |
| F. Transport & delivery | ·22 / SNG-P2P / SUCP | реальная доставка, replay, durable mailbox | параллельно E после контрактов |
| G. Receipts & Fidelity | receipt verifier + semantic preservation | проверяемые этапы и fidelity report | receipts параллельно F; fidelity параллельно |
| H. Deletion & audit | provenance graph, EIR/storage | stop/delete + deletion receipt + audit | после storage/provenance contracts |
| I. UX & accessibility | ·21/·22 UI, AT matrix | понятный человеку полный flow | после API draft, развивается параллельно |
| J. Integration & assurance | two-client harness, CI, security review | доказательство E2E и release gates | постоянно, финальная волна после всех |

## 2. Волны и контрольные ворота

### Волна 0 — зафиксировать архитектуру и базовую правду
**Цель:** единый контракт и инвентаризация, прежде чем агенты начнут кодировать параллельно.

- [ ] EHC-000: проверить фактическое состояние PR #221, его CI, main и связанные открытые PR (#110, #114, #174, #175, #194, #202, #213, #216, #219); обновить dependency map.
- [ ] EHC-001: architecture context + sequence diagrams для A→B, consent, revoke, offline, failure, delete.
- [ ] EHC-002: threat model + data-flow inventory + privacy boundaries.
- [ ] EHC-003: ADR-001 canonical ownership (·19/·21/·22/·30/·53/SUCP/Adapter OS).
- [ ] EHC-004: versioned contracts и compatibility rules для Plan, Consent, HumanActionProof, TransportRef, Receipt, FidelityReport, DeletionReceipt.
- [ ] EHC-005: event/state transition tables, error taxonomy, retry/idempotency rules.

**Gate G0:** архитектура и API review приняты; нет неразрешённого дублирования; у каждого потока есть owner, input/output и dependency. До G0 допускаются spike/prototype, но не массовая реализация API.

### Волна 1 — доверенные основания (можно выполнять параллельно)
- [ ] EHC-110 Adapter trust: подписанные manifests, publisher identity, chain validation, digest pinning, expiry/rollback protection.
- [ ] EHC-120 Revocation: online/offline revocation source, cache TTL, monotonic version, bounded propagation, fail-closed.
- [ ] EHC-130 Capability discovery: единый AdapterRegistry snapshot, browser/device probes, locale/language support, privacy metadata, evidence freshness.
- [ ] EHC-140 Identity binding: person/device identities, key lifecycle, device rotation/recovery/revocation (согласовать с #174/#202).
- [ ] EHC-150 Human action proof: WebAuthn/подписанный action либо канонический механизм, nonce, plan digest, actor/recipient/purpose, expiry, replay protection.
- [ ] EHC-160 Consent provider: durable records, versioning, scope/recipient/purpose, grant/expiry/revoke, audit (согласовать с ·53 и storage).
- [ ] EHC-170 Race semantics: revoke-vs-execute serialization/lease; тест гонки и SLA задержки отзыва.

**Gate G1:** недоверенный/отозванный адаптер, ключ, устройство или consent никогда не проходят execute; proof нельзя повторно использовать; неизвестное состояние закрывает действие.

### Волна 2 — planner и политика
- [ ] EHC-210 Capability graph: схема ребра и сборка графа из доверенных manifests/registry.
- [ ] EHC-220 Route planner: ограниченный поиск путей, детерминированное ранжирование, диагностика truncation, status taxonomy.
- [ ] EHC-230 Policy evaluator: privacy, language, modality, latency, user preferences, recipient constraints, data locality.
- [ ] EHC-240 Consent binding: набор согласий для каждого route edge и processing step, независимые субъекты.
- [ ] EHC-250 Plan integrity: immutable plan, canonical digest, expiry, context version, invalidation.
- [ ] EHC-260 Human choice UI contract: отображение последствий и явное подтверждение плана.

**Gate G2:** одинаковый input/snapshot/policy даёт одинаковый план; любое изменение ключевого контекста инвалидирует старый план; запрет/unknown не обходится fallback.

### Волна 3 — исполнительный контур и реальная передача
- [ ] EHC-310 Executor adapter: вызывает ·21 renderer и ·22/SUCP transport, без локального «фальшивого send».
- [ ] EHC-320 Durable queue: использовать SUCP mailbox/inbox/outbox (#219), не дублировать storage.
- [ ] EHC-330 Idempotency/replay: event IDs, idempotency key, sequence, expiry, duplicate suppression, crash resume.
- [ ] EHC-340 Fallback orchestration: повторное планирование и повторные policy/consent checks на каждом fallback.
- [ ] EHC-350 Delivery receipt adapter: получать транспортную квитанцию и проверять endpoint/device binding.
- [ ] EHC-360 Two-client loop: A→B и B→A на независимых браузерах/устройствах, online/offline.

**Gate G3:** сообщение реально достигает второго клиента; «queued», «accepted», «delivered» различаются; повтор/сбой не дублирует действие; transport failure не маркируется delivered.

### Волна 4 — свидетельства и сохранение смысла
- [ ] EHC-410 Receipt verifier: цепочка событий, подписи/пруфы, causality, replay/order/time checks.
- [ ] EHC-420 Perceived evidence: отдельный recipient-side event, определённый UX/AT способ.
- [ ] EHC-430 Understood semantics: только явное человеческое подтверждение/ответ; метод и контекст зафиксированы.
- [ ] EHC-440 Fidelity schema: transformations, loss profile, ambiguities, source/target representation.
- [ ] EHC-450 Fidelity corpus: human-reviewed test set, multilingual/accessibility cases, transformation conformance.
- [ ] EHC-460 Fidelity evaluator: calibrated only with published validation; иначе NOT_ASSESSED.
- [ ] EHC-470 Clarification loop: recipient requests source/rephrase/alternate modality, subject to consent.

**Gate G4:** невозможно подделать/повторить стадии; delivered не поднимает perceived/understood; fidelity выводы объяснимы и ограничены доказательствами.

### Волна 5 — отзыв, удаление, аудит
- [ ] EHC-510 Provenance graph: source→translation/transcript/TTS/cache/index/log/export/processor references.
- [ ] EHC-520 Stop processing: отмена задач/очередей/worker leases перед удалением.
- [ ] EHC-530 Delete coordinator: local stores, SUCP mailbox, derived artifacts, caches, processor APIs.
- [ ] EHC-540 Crypto-erasure: key hierarchy and destruction proof where physical deletion is impossible; scope clearly disclosed.
- [ ] EHC-550 Deletion receipt: deleted/erased/pending/unreachable/retained-by-law states and evidence.
- [ ] EHC-560 Audit ledger: tamper evidence, privacy-safe event fields, retention/rotation/export.
- [ ] EHC-570 Restore/backup drill: prove revoked/deleted state is not resurrected by restore.

**Gate G5:** stop precedes delete; derived data inventory complete; repeat deletion safe; all exceptions explicit; restore cannot silently reintroduce deleted access/data.

### Волна 6 — UX, доступность и устойчивость
- [ ] EHC-610 End-to-end UX: discover → plan → explain → consent → human confirm → send → receipt → revoke/delete.
- [ ] EHC-620 AT matrix: keyboard, screen reader, switch, Braille, speech, vibration, reduced motion across supported devices.
- [ ] EHC-630 Failure UX: permission denied, adapter revoked, offline, stale plan, unknown privacy, incompatible language, delivery timeout.
- [ ] EHC-640 Load/performance: baseline, p50/p95 end-to-end, resource budgets, queue pressure.
- [ ] EHC-650 Chaos/failure injection: process crash, network partition, duplicate/reorder, stale cache, key revoke, consent revoke.
- [ ] EHC-660 Security review: abuse cases, supply chain, fuzzing, dependency scan, external review.

**Gate G6:** пользователь не загоняется в тупик; альтернативы не нарушают политику; поддерживаемые AT-пути проходят реальные пробы; нагрузочные и failure tests имеют опубликованные результаты.

### Волна 7 — выпуск и эксплуатация
- [ ] EHC-710 protocol conformance suite for two independent implementations.
- [ ] EHC-720 migration/compatibility matrix and downgrade protection.
- [ ] EHC-730 operational runbooks: key rotation, trust-root rotation, incident response, revocation, backup/restore, deletion.
- [ ] EHC-740 independent security audit; findings fixed/accepted with owner.
- [ ] EHC-750 release candidate, signed artifacts, SBOM, reproducible CI evidence.
- [ ] EHC-760 release decision: no production-ready label before all mandatory gates.

**Gate G7:** all required gates passed on same release candidate SHA; audit report and operational readiness exist.

## 3. Карточка задачи — обязательный шаблон

Для каждой задачи агент копирует и заполняет:

```yaml
id: EHC-XXX
title: краткое действие
status: PROPOSED
owner_agent: имя/идентификатор агента
scope:
  - конкретные файлы/API
non_goals:
  - что агент не меняет
inputs:
  - существующие модули/PR/контракты
outputs:
  - файлы, API, schema, tests, docs
depends_on:
  - EHC-IDs или PR/commit SHA
shared_files:
  - файлы, требующие согласования интегратора
threats:
  - злоупотребления и негативные сценарии
acceptance:
  - проверяемые критерии
tests:
  - команды и сценарии
evidence:
  - CI run, logs, digest, screenshots/test report
migration_rollback:
  - совместимость и откат
```

Агент не берёт задачу, если не может объяснить зависимости или критерий приёмки. Сначала публикует ADR/вопрос интегратору, а не изобретает несовместимый контракт.

## 4. Матрица владельцев потоков

| Роль | Ответственность | Не имеет права |
|---|---|---|
| Архитектор/интегратор | контракты, ADR, ownership, merge coordination, E2E | подменять отсутствие реализации зелёным статусом документа |
| Security agent | threat model, key/trust/revocation review | менять криптографический протокол без ADR |
| Adapter agent | Adapter OS, manifests, capabilities | создавать второй registry |
| Identity/consent agent | verifier, consent provider | самостоятельно выдавать согласия/идентичность |
| Transport agent | SUCP/·22 integration, replay, queue | создавать параллельный транспорт/mailbox |
| Semantics agent | receipts, fidelity, human evidence | выводить понимание из доставки/ML score |
| UX/AT agent | ·21/·22 interaction and AT tests | менять policy/security gate ради «удобства» |
| Verification agent | two-client harness, CI, conformance | принимать unit tests как доказательство E2E |

## 5. Зависимости и известные точки координации

Следующие номера PR/workstreams были перечислены в текущем integration note и должны быть перепроверены на актуальность перед стартом:
- #110 — intent → existing doors;
- #114 — EIR live capability discovery;
- #174 — identity Gate 2;
- #175 — Rust SUCP core;
- #194 — three-runtime conformance;
- #202 — key lifecycle;
- #213 — SNG Intent Engine/PWA;
- #216 — accessibility/direct P2P;
- #219 — durable SUCP mailbox;
- #221 — EHC/SNG orchestration v0.1.

Эти номера — ориентиры для проверки, не гарантия открытого/слитого состояния. Агенты должны получить актуальные head/base SHA, CI и фактические API перед тем, как строить зависимости.

## 6. Реестр статуса на момент создания дорожной карты

| Компонент | Статус | Что доказано / чего не хватает |
|---|---|---|
| SNG-MSG/1 | IMPLEMENTED (существующий канон) | Есть смысловой конверт; интеграционные тесты EHC должны проверить границы |
| EHC planner/route authorization | IMPLEMENTED в PR #221, не в main | 24/24 contract tests; exact-head protocol-verify, zizmor, летопись-страж и CodeQL — PASS; PR Draft, не E2E |
| Adapter OS communication bridge | IMPLEMENTED в PR #221, не в main | Использует существующий AdapterRegistry из `src/core.mjs`; локальный prototype only, trust callback внешний |
| Receipt state machine | IMPLEMENTED в PR #221, не в main | Runtime model; не подключена к реальному SUCP delivery evidence и не durable |
| Consent durable provider | BLOCKED / provider не найден в проверенном main | Нужны owner/API/schema, durable audit и revoke-vs-execute; ·53 не считать consent store |
| Identity/human-action verifier | PR-ONLY / BLOCKED для EHC execute | Gate 2 PR #174 не слит; нужен отдельный plan-bound human-action proof; browser gesture не identity |
| Signed adapter manifests + chain | BLOCKED / внешний trust provider | Нужны подписи, root, expiry, rollback и revocation |
| E2EE/key lifecycle | EXPERIMENTAL на main; расширения PR-ONLY | Main SUCP implementation status перечисляет forward-secrecy/ratchet/revocation/recovery gaps; PR #175/#202 не слиты |
| Real two-client delivery | BLOCKED | Локальные TTS/vibration не являются доставкой |
| Durable mailbox/replay | BLOCKED / SUCP workstream | Проверить #219 и интегрировать существующий mailbox |
| Fidelity evaluator | BLOCKED / comparator PR-only | PR #119 compares supplied annotations; no automatic proposition extraction or validated human-reviewed corpus |
| stop-and-delete-derived | BLOCKED | Нужны provenance graph и deletion coordinator; implementation не найден в проверенном срезе |
| Independent security audit | BLOCKED | Не заявлять production-ready |

Статусы этой таблицы нужно обновлять по фактическому main/PR состоянию. Если другой PR уже реализовал пункт, укажи его SHA, тесты и границы вместо повторной разработки.

## 7. Приоритет ближайшего исполнения

1. **Сначала EHC-000…005:** сверить реальность и закрепить contracts/ADRs.
2. Затем параллельно запустить **EHC-110…170** (trust, revocation, capability, identity, consent) по согласованным интерфейсам.
3. Одновременно подготовить two-client test harness и протоколные тест-векторы.
4. После G1 — planner/policy; после G2 — executor/SUCP; после G3 — receipts/fidelity.
5. Deletion/audit проектировать уже на волне 0, реализовывать после определения provenance/storage.
6. UI вести по API-контракту и тестировать на реальных AT, не после «готовности всего».
7. Интегратор не допускает PR к merge, если он ломает инварианты, не имеет негативных тестов или объявляет внешнюю зависимость без проверки.

## 8. Итоговый release checklist

- [ ] Все G0–G7 пройдены.
- [ ] Все EHC-* задачи имеют evidence и статус не ниже TESTED.
- [ ] Сквозной A↔B сценарий воспроизводится из чистой установки.
- [ ] Два независимых клиента совместимы по опубликованным контрактам.
- [ ] Security/privacy/accessibility/performance результаты приложены.
- [ ] Удаление и отзыв проверены после restart/restore/offline.
- [ ] Независимый аудит завершён, критические/высокие находки закрыты или формально приняты с компенсирующими мерами.
- [ ] Документация и operational runbooks совпадают с фактическим кодом.
- [ ] Все заявления о стандартах/соответствии подтверждены конкретным аудитом/сертификацией.

**Никакой процент готовности не рассчитывается по числу закрытых карточек.** Релиз определяется прохождением контрольных ворот, а не суммой галочек.


## 9. Результат EHC-000 и уточнение зависимостей (2026-12-12)

Актуальная ревизия и архитектурные решения записаны отдельно:
- [EHC-000 source audit](./EHC_v3.2_AUDIT_000.md)
- [ADR-001 canonical boundaries](./adr/ADR-EHC-001-canonical-boundaries.md)
- [ADR-002 consent/identity/trust](./adr/ADR-EHC-002-consent-identity-trust.md)
- [ADR-003 branch integration/evidence](./adr/ADR-EHC-003-branch-integration-evidence.md)

**Проверенный baseline main:** `fd5c110b768761b0353b04c84451d3ea19fb1f7a`.

**Ключевые корректировки:**
- SNG-P2P transport in ТКАНЬ — локальный BroadcastChannel; межустройственная передача относится к LINK/SUCP.
- AdapterRegistry уже находится в `БИБЛИОТЕКИ/adapter-os/src/core.mjs`; отдельный registry запрещён.
- ·53 не является подтверждённым consent provider.
- Identity proof, human-action proof и consent record — разные доказательства.
- PR #221 exact-head checks: 24/24 EHC tests + protocol-verify + zizmor + летопись-страж + CodeQL — PASS; Draft, not merged.
- PR #222: documentation PR based on #221; CodeQL ещё был in progress на snapshot, остальные наблюдаемые checks — PASS.
- Существенные SUCP/identity/semantic branches diverged от main; сначала reconciliation/rebase, затем exact-head CI.

**Открытые агентские work packages:**
- [EHC-001/002 diagrams + threat model (#229)](https://github.com/rtynbirf/singulyar/issues/229)
- [EHC-110/120 Adapter OS trust/revocation (#223)](https://github.com/rtynbirf/singulyar/issues/223)
- [EHC-140/150 Gate 2 identity + human-action proof (#224)](https://github.com/rtynbirf/singulyar/issues/224)
- [EHC-160/170 consent authority + revoke race (#225)](https://github.com/rtynbirf/singulyar/issues/225)
- [EHC-310/320/330 SUCP executor/mailbox/replay (#226)](https://github.com/rtynbirf/singulyar/issues/226)
- [EHC-410 durable receipt verifier (#227)](https://github.com/rtynbirf/singulyar/issues/227)
- [EHC-440/450 semantic fidelity evidence (#228)](https://github.com/rtynbirf/singulyar/issues/228)
- [EHC-510/520/530 provenance and deletion (#230)](https://github.com/rtynbirf/singulyar/issues/230)

Эти потоки можно исследовать параллельно. Изменять общие контракты/канонические файлы можно только после EHC-004 и согласования интегратора. Любая реализация обязана работать на отдельной ветке от актуального main и иметь свой exact-head CI.



## 10. EHC-001/002 — design artifacts committed

- [EHC-001 sequence flows](./EHC_v3.2_SEQUENCE_FLOWS.md): plan/choice/authorize/send/receipts, revoke-vs-execute, offline/retry/restart, stop-processing/deletion.
- [EHC-002 data-flow inventory and threat model](./EHC_v3.2_DATAFLOW_THREAT_MODEL.md): DF-01…DF-16, trust boundaries, T-01…T-16, P0/P1 blockers, negative-test matrix.
- Both documents explicitly distinguish confirmed main components from PR-only and missing providers.
- G0 remains OPEN: design artifacts exist; owner/deployment inventory, threat review and EHC-004 contract freeze are not yet completed.



## 11. EHC-004 — contracts and first executable vertical slice

**Implementation branch:** `feat/ehc-004-versioned-contracts`  
**Stacked PR:** [#231](https://github.com/rtynbirf/singulyar/pull/231), based on PR #221 (planner/receipt runtime).

- Eight v1.0 JSON Schema contracts are added under `schemas/ehc/`: AdapterTrustEvidence, CapabilitySnapshot, ConsentRecord, HumanActionProof, EHCPlan, TransportReceipt, FidelityReport, DeletionReceipt.
- Existing `SNG-COMM-PLAN/0.1` and `SNG-COMM-RECEIPT/0.1` are reused, not forked.
- [EHC-004 contract/API specification](./EHC_v3.2_EHC-004_CONTRACTS.md) defines digest binding, state/fail-closed rules, provider interfaces and error taxonomy.
- `ИНСТРУМЕНТЫ/test_ehc_004_contracts.mjs` checks the eight contract invariants.
- `ИНСТРУМЕНТЫ/test_ehc_vertical_slice.mjs` exercises SNG-MSG creation → route planning → explicit human action → injected counterparty-consent provider → authorization → route execution → delivery receipt verification → receipt state advancement.
- Test providers are deterministic in-memory doubles. This is not production identity/consent/trust, durable storage, or real two-device transport.
- **Status:** implementation committed to stacked PR #231; exact-head CI result pending. Do not merge before the base PR #221 is reviewed and integrated.



## 11. EHC-004 — contracts draft and first executable flow (2026-12-12)

- [EHC-004 contract bundle](./EHC_v3.2_CONTRACTS_004.md) — eight versioned definitions in [JSON Schema](../schemas/ehc-v3.2-contracts-0.1.schema.json).
- [Contract invariant tests](../ИНСТРУМЕНТЫ/test_ehc004_contracts.mjs).
- [First executable local integration flow](../ИНСТРУМЕНТЫ/test_ehc004_flow.mjs): SNG-MSG/1 → existing AdapterRegistry bridge → route planner → re-check → local adapter execution.
- New CI workflow: `.github/workflows/ehc-v3-contracts.yml`.
- **Status:** contract draft DESIGNED / review pending; local integration test IMPLEMENTED / exact-head CI pending.
- The flow uses explicitly test-only trust fixtures. Its `executed` result is not delivery. Production publisher trust, consent authority, plan-bound identity-backed action proof, remote SUCP transport/receipt, Fidelity evaluator and deletion coordinator remain BLOCKED.
