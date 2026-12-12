# EHC-001 — сквозные последовательности

Статус: DESIGN; implementation validation pending. Основа: EHC-000 audit SHA fd5c110b768761b0353b04c84451d3ea19fb1f7a и ADR-EHC-001…003. Диаграммы — целевая спецификация, не свидетельство уже работающей реализации.

## Канонические участники

| Участник | Владелец | Граница доказательства |
|---|---|---|
| Человек/UI | ·21 и клиент | UI gesture не доказывает identity или consent |
| Meaning | БИБЛИОТЕКИ/ткань/сообщение.mjs, SNG-MSG/1 | message ID, canonical digest, provenance |
| Object transfer | ткань/протокол.mjs и манифест.mjs, SNG-P2P/1 | целостность объекта, не сеть |
| Capabilities | adapter-os/src/core.mjs | существующие CapabilityModel/AdapterRegistry/MeaningRouter; membership не trust |
| Network/session | LINK/SUCP через ·22 | публичный transport API; main experimental |
| Identity | Gate 2/SUCP provider | PR #174 не слит; пока UNKNOWN |
| Consent | отдельный durable authority | в проверенном main не найден; пока DENY |
| Orchestration | EHC planner PR #221 | PR-only на baseline |
| Receipts | EHC verifier + LINK/SUCP receiver evidence | каждый статус имеет отдельный issuer/proof |
| Fidelity/deletion | отдельные evaluator/coordinator | validated engine и provenance deletion не найдены |

## 1. Основной сценарий plan → choice → authorize → send → receipts

~~~mermaid
sequenceDiagram
    autonumber
    actor A as Человек A
    participant UI as ·21 / UI
    participant MSG as SNG-MSG/1
    participant AO as Adapter OS
    participant EHC as EHC Planner
    participant ID as Identity provider
    participant CA as Consent authority
    participant LINK as LINK/SUCP через ·22
    participant B as Клиент B
    participant RV as Receipt verifier
    A->>UI: Создать сообщение и указать цель
    UI->>MSG: Создать смысловой конверт
    MSG-->>UI: message_id + digest + provenance
    UI->>AO: Запрос capability и health
    AO-->>EHC: CapabilitySnapshot revision/freshness
    EHC->>EHC: Построить маршруты, потери, policy
    EHC-->>UI: Полный список маршрутов и причины статусов
    A->>UI: Явно выбрать маршрут
    UI->>EHC: Выбор связан с plan_digest
    EHC->>ID: Проверить actor/device
    ID-->>EHC: VALID / INVALID / UNKNOWN
    EHC->>CA: Проверить subject/recipient/purpose/scopes
    CA-->>EHC: VALID / DENY / EXPIRED / REVOKED / UNKNOWN
    EHC-->>UI: Показать план, потери, получателя
    A->>UI: Подтвердить точный plan_digest
    UI->>EHC: One-use HumanActionProof
    EHC->>EHC: Повторить trust/identity/consent/policy/freshness checks
    Note over EHC: Атомарная authorize/execute граница; unknown = STOP
    EHC->>LINK: SendRequest(message_ref, plan_digest, idempotency_key)
    LINK->>B: Передать через подтверждённую SUCP session
    B-->>LINK: Receiver-side transport ACK
    LINK-->>RV: TransportReceipt + proof reference
    RV-->>EHC: Проверенный accepted/delivered статус
    B->>RV: Отдельное perceived событие
    B->>RV: Отдельное явное understood подтверждение
    RV-->>UI: Раздельные состояния и provenance
~~~

Правила:
- Не скрывать маршрут только потому, что он вне предпочтений; техническая невозможность и policy refusal объясняются отдельно.
- Маршрут вне предпочтений не исполняется автоматически.
- Пока production identity, consent и plan-bound human-action providers не подключены, cross-device side effect запрещён. Mock разрешён только в тестах.
- accepted не означает delivered; delivered требует проверяемого receiver-side evidence.
- perceived не выводится из ACK/read/open/TTS; understood не выводится из perceived, таймера или ML-score.

## 2. Отзыв согласия и гонка исполнения

~~~mermaid
sequenceDiagram
    autonumber
    actor A as Субъект
    participant CA as Consent authority
    participant EHC as EHC authorize/execute
    participant S as Side-effect boundary
    A->>CA: Revoke(consent_id, version)
    CA->>CA: Durable commit + monotonic version
    CA-->>A: RevocationReceipt
    EHC->>CA: Check immediately before side effect
    CA-->>EHC: REVOKED / newer version
    EHC->>EHC: Abort and invalidate authorization
    EHC-->>S: No side effect
~~~

Проверка и необратимый side effect должны быть сериализованы транзакцией, lease или доказуемой точкой линеаризации. Схема «проверили, затем отправили» недостаточна. Timeout/stale cache/provider unavailable → fail closed.

## 3. Offline, retry, duplicate, restart

~~~mermaid
sequenceDiagram
    autonumber
    participant EHC as EHC executor
    participant O as Durable outbox / SUCP mailbox
    participant LINK as LINK/SUCP
    participant B as Клиент B
    participant RV as Receipt verifier
    EHC->>O: Persist intent(event_id, idempotency_key, plan_digest)
    O-->>EHC: Durable enqueue receipt
    LINK->>B: Delivery attempt
    alt Получатель offline
        LINK-->>O: Queued / retryable
        Note over O: Queued не является delivered
        O->>O: Restart and recover pending intent
        O->>LINK: Retry same logical event_id
    else Получатель доступен
        LINK->>B: Encrypted payload
        B-->>LINK: Receiver-side ACK
        LINK-->>RV: Transport evidence
    end
    RV->>RV: Verify issuer/session/recipient/event/freshness/replay
    RV-->>EHC: Verified receipt или UNKNOWN/INVALID
~~~

Стабильный event_id/idempotency key относится к одному logical send intent. Криптографические nonce/sequence не переиспользуются при новой сессии. Idempotency не гарантирует exactly-once внешнего эффекта без дедупликации на конечном sink. После restart история повторно верифицируется; локальная запись не становится trusted receipt автоматически.

## 4. Stop-processing и deletion

~~~mermaid
sequenceDiagram
    autonumber
    actor A as Субъект
    participant EHC as EHC coordinator
    participant Q as Queues/workers
    participant P as Provenance graph
    participant S as Managed stores/processors
    participant V as Deletion verifier
    A->>EHC: Stop + Delete(source_id, scope)
    EHC->>Q: Cancel jobs, release leases, block new work
    Q-->>EHC: Quiescence evidence / pending workers
    EHC->>P: Resolve source to derived artifacts and targets
    P-->>EHC: Provenance closure + unknown edges
    EHC->>S: Delete or crypto-erase managed targets
    S-->>V: Per-target result + evidence
    V->>V: Verify coverage and exceptions
    V-->>A: DeletionReceipt complete/partial/pending
~~~

Сначала остановить новую обработку, затем вычислить provenance closure, затем удалять. Неуправляемые processors, immutable backups и неизвестные edges остаются pending/retained/unknown, не скрываются.

## 5. G0 exit checklist

- [ ] Каждый шаг имеет owner, API boundary и proof issuer.
- [ ] Все модули подтверждены исходником либо помечены NOT FOUND/PR-ONLY.
- [ ] Identity, human action и consent — независимые gates.
- [ ] Revoke-vs-execute имеет определённую точку линеаризации.
- [ ] Queue/retry/restart не повышает queued/accepted до delivered.
- [ ] Perceived/understood имеют независимые receiver-side evidence.
- [ ] Stop-processing precedes provenance traversal and deletion.
- [ ] Unknown/unreachable/external targets явно отражаются в receipt.
- [ ] Threats связаны с негативными тестами.

## 6. Открытые блокеры

Production consent authority, plan-bound human-action verifier, adapter publisher trust root/revocation, durable outbox and two-client recovery, receiver-side receipt verification, provenance/deletion coordinator и валидированный Fidelity evaluator не подтверждены в проверенном main. G0 design artifacts подготовлены, но G0 остаётся OPEN до review, deployment inventory и согласования EHC-004 contracts.
