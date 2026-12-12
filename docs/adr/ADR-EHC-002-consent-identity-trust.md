# ADR-EHC-002 — identity, human action, consent и adapter trust

- **Статус:** ACCEPTED как security boundary; конкретные provider APIs pending.
- **Дата:** 2026-12-12.

## Контекст

В PR #221 planner вызывает внешние callbacks `verifyAdapterTrust`, `verifyHumanAction`, consent checks и permission checks. Это правильные seams, но не реализации доверенных authorities. В локальном prototype exact object identity подтверждает только принадлежность текущему bundled runtime; `event.isTrusted` доказывает browser user gesture, но не личность, полномочия, согласие другого субъекта или криптографическую привязку к плану.

Gate 2 identity implementation описана в PR #174, но PR не слит и ветка diverged от main. Проверенный PR ·53 (#162) относится к восстановлению DataChannel, не к согласию.

## Решение

### 1. Разделить четыре доказательства

- **Identity proof:** кто субъект и какое устройство действует.
- **Human action proof:** конкретный человек совершил конкретное действие над конкретным digest плана, с nonce/expiry и защитой от повтора.
- **Consent record:** субъект разрешил конкретную цель/получателя/scopes/resource на ограниченный срок; это разрешение независимо от нажатия кнопки.
- **Adapter trust evidence:** какой издатель подписал конкретную версию манифеста/адаптера и не отозван ли он.

Ни одно из этих доказательств не заменяет другое.

### 2. Fail-closed contract

Для каждого provider:
- `verify(...)` возвращает структурированный результат `VALID | INVALID | UNKNOWN | EXPIRED | REVOKED`, proof reference и проверенные subject/resource/purpose/digest.
- timeout, unavailable provider, stale cache, unknown key, unknown schema/version, revoked state → отказ.
- проверки выполняются при построении плана для объяснения, при подтверждении пользователем и атомарно непосредственно перед side effect.
- план содержит expiry и digests policy/capability/adapter manifests/recipient/message.
- execute должен иметь сериализуемую границу с revoke: transaction/lease или другой доказуемый linearization point.

### 3. Consent model

ConsentRecord обязана связывать:
- consent ID/version;
- subject and device;
- recipient/counterparty;
- purpose;
- resource/adapter and scopes;
- grantedAt/expiresAt/revokedAt;
- policy version;
- human-action proof reference;
- issuer/provider and audit event reference.

Consent grant/deny/revoke выполняется только через назначенный consent authority. EHC не выдаёт согласие самостоятельно. Согласие отправителя не заменяет согласие получателя или владельца устройства. Нет durable authority — cross-device execution блокируется.

### 4. Adapter trust

- AdapterRegistry остаётся реестром доступности, не trust root.
- Signed manifest привязан к adapter ID, version, publisher, digest, capability/privacy claims, expiry and revocation epoch.
- Верификация подписи и цепочки выполняется существующим trust provider после выбора канонического trust root; EHC не реализует собственную криптографию.
- Unknown/experimental adapters не повышаются до READY автоматически.
- Snapshot должен иметь monotonic revision/freshness; execute перепроверяет тот же digest и актуальную revocation state.

### 5. Human action

Browser `isTrusted` может быть одним сигналом о жесте в локальном UI, но не authorization proof. Production proof должен быть связан с actor/device identity, plan digest, recipient, purpose, scopes, nonce, expiry и replay guard. При необходимости используется WebAuthn/канонический механизм, выбранный отдельным ADR после аудита существующего identity stack.

## Открытые вопросы, которые не блокируют контракты

- Где размещается consent authority и кто его оператор?
- Какая транзакционная/lease модель гарантирует revoke-vs-execute?
- Какой существующий trust root подписывает adapter manifests?
- Как Gate 2 identity API будет версионирован для browser и native clients?

Эти вопросы должны быть закрыты до production integration. До этого интерфейсы допускают только mock/test providers, явно маркированные как тестовые.
