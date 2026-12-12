# EHC-004 — versioned data contracts / 0.1

**Статус: DESIGNED (PROPOSED FOR REVIEW).** Это замороженный draft формата, не реализация trust/consent/identity/transport/deletion authorities.

Schema: `schemas/ehc-v3.2-contracts-0.1.schema.json` (JSON Schema 2020-12). Восемь определений находятся в `$defs`.

| Contract | Назначение | Обязательные инварианты |
|---|---|---|
| `AdapterTrustEvidence` | Проверяемое утверждение о publisher, manifest и trust root | Digest манифеста, статус VALID/INVALID/UNKNOWN/EXPIRED/REVOKED, epoch отзыва, срок действия, ссылка на доказательство. Registry membership не является trust evidence. |
| `CapabilitySnapshot` | Снимок существующего AdapterRegistry | Монотонная revision, capturedAt/expiresAt, явное UNKNOWN/EXPERIMENTAL/UNAVAILABLE и privacyClass. |
| `ConsentRecord` | Версионированное согласие субъекта | Subject/device, recipient, purpose, resource, scopes, expiry/revocation, issuer и audit reference. Согласие не выводится из human action. |
| `HumanActionProof` | Одноразовое подтверждение действия | Actor/device, digest плана, recipient, purpose, scopes, nonce, expiry, method и evidence reference. `test-only` допустим только в тестовом контуре. |
| `EHCPlan` | Неизменяемый план исполнения | SNG-MSG/1 reference, snapshot/trust/consent refs, маршрут, expiry и digests policy/capability/manifests/recipient/message. |
| `TransportReceipt` | Событие существующего транспорта | Message/plan binding, обе стороны/device IDs, event/idempotency/sequence, транспорт, время и evidence reference. QUEUED/ACCEPTED не равно DELIVERED. |
| `FidelityReport` | Ограниченный отчёт о преобразовании смысла | Исходное/целевое представление, transformations, losses, ambiguities, evaluator/corpus/review refs. По умолчанию NOT_ASSESSED; confidence nullable. |
| `DeletionReceipt` | Отчёт о прекращении обработки и удалении | Request/scope, stoppedProcessing, per-target result и evidence refs. PARTIAL/PENDING/UNREACHABLE/RETAINED_BY_POLICY не маскируются как COMPLETED. |

## Совместимость и правила отказа

- Все протоколы versioned с суффиксом `/0.1`; несовместимое изменение требует новой версии и migration notes.
- Unknown enum/version, missing evidence, stale expiry, digest mismatch или unavailable verifier означают отказ (fail closed).
- References указывают на authority-owned evidence; сама JSON-структура не доказывает подпись, identity, consent или факт доставки.
- `SNG-MSG/1` остаётся каноническим сообщением. EHCPlan и TransportReceipt хранят только ссылку на его ID, не копируют тело.
- AdapterRegistry остаётся единственным registry. LINK/SUCP остаётся транспортной границей. Никакого BroadcastChannel-as-network.
- Схема не навязывает способ подписи, хранилище, криптографию, транзакции revoke-vs-execute или физическое удаление: это отдельные providers/work packages.

## Первое исполняемое соединение

`ИНСТРУМЕНТЫ/test_ehc004_flow.mjs` связывает SNG-MSG/1 → существующий Adapter OS bridge → planner → повторную проверку адаптера/authorization → локальный executor. Адаптер и verifier в этом тесте — явно test fixtures. Успешный результат означает только `executed` локальное представление; тест запрещает трактовать его как `delivered`.

Проверка:

```sh
node --test ИНСТРУМЕНТЫ/test_ehc004_contracts.mjs ИНСТРУМЕНТЫ/test_ehc004_flow.mjs
```

**Не входит в этот результат:** production publisher trust root, durable consent authority, plan-bound identity-backed HumanActionProof, remote LINK/SUCP delivery, verified receiver receipt, calibrated Fidelity evaluator, provenance/deletion coordinator. Пока эти providers отсутствуют, production cross-device execution остаётся BLOCKED.
