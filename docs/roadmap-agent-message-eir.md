# Дорожная карта · Agent Message ↔ EIR ↔ Polymat-Hive

Дата: 2026-12-04  
Версия плана: 0.1  
Правило: переход между этапами определяется проверяемым gate, не календарной датой и не заявлением исполнителя.

## Карта этапов

| Этап | Результат | Gate / доказательство | Состояние |
|---|---|---|---|
| 0. Контракт | Agent Message v0.1, JSON Schema, JS validator | Node tests; negative cases; SUCCESS requires independent PASS | Реализовано, CI PASS |
| 1. Runtime bridge | Точный capability → существующий EIR Policy/Runtime/verifier/ledger | Python tests: capability scoping, policy, duplicate task, unknown, consent | Реализовано, CI PASS |
| 2. GitHub effect | Labels + comment через EIR adapter | Readback; replay; collision; timeout recovery; no blind retry | Реализовано в тестовом адаптере; live UNKNOWN |
| 3. Caller transport | Polymat-Hive workflow → receipt → EIR action | Caller PR #16, exact action SHA, event binding, issue concurrency | Код в draft PR; live UNKNOWN |
| 4. Reproducible handoff | ZIP source + docs + tests + caller + manifest/checksums | Exact source/caller pins; byte comparison; ZIP CRC; all SHA256SUMS | Артефакт собран и проверен |
| 5. Live acceptance | Отдельный тестовый issue и реальный Actions run | Issue comment, labels, readback, evidence artifact, recovery test | Не начат; требуется отдельное решение владельца |
| 6. Independent audit | Независимый auditor оценивает содержимое triage | Auditor identity != executor; evidence refs; PASS/REJECT/COUNTEREXAMPLE | Не реализовано |
| 7. Durable genealogy | Долгоживущий append-only evidence store | External checkpoint/anchor, retention, restore, branch reconciliation | Не реализовано |
| 8. Production hardening | Consent resolver, risk gates, concurrency control, provenance attestation | Security review + threat model + fault-injection + release gate | Не реализовано |

## Этап 5 · Live acceptance

Запускать только на специально созданном тестовом issue, не на реальном пользовательском запросе.

Порядок:
1. Зафиксировать issue URL, входной текст и ожидаемый результат до запуска.
2. Убедиться, что caller PR #16 прошёл review и владелец явно разрешил включение workflow.
3. Запустить workflow один раз.
4. Сохранить Actions run URL, receipt JSON, комментарий, список labels и artifact.
5. Сверить remote state readback с expected postcondition.
6. Повторить workflow с тем же receipt: второй комментарий не должен появиться.
7. Повторить с изменённым fingerprint при том же task ID: действие должно завершиться отказом до записи labels/comment.
8. Смоделировать timeout после POST и недоступное readback; первое должно восстановиться чтением, второе остаться UNKNOWN.
9. Сверить ledger hash chain и checkpoint; отдельно отметить, что это не внешний криптографический anchor.

Gate: все проверки воспроизводимы по ссылкам и артефактам; ни один UNKNOWN не превращён в PASS.

## Этап 6 · Независимый аудитор

Требования:
- отдельный agent_id и независимый контекст проверки;
- аудит не использует вывод executor как доказательство;
- проверяет исходный issue, evidence refs, ограничения и контрпримеры;
- может вернуть PASS, REJECT, COUNTEREXAMPLE или UNKNOWN;
- executor не может сам себе выдать PASS;
- verdict append-only; пересмотр добавляется новой записью, прежняя не удаляется.

Gate: отрицательные тесты показывают, что self-approval и verdict без evidence отвергаются.

## Этап 7 · Долговременная летопись

Текущий SQLite ledger живёт внутри одного workflow run; JSONL/checkpoint сохраняются как 30-day artifact. Этого недостаточно для Nemoy Svidetel.

Нужно:
- постоянное append-only хранилище с отдельными write/read identities;
- внешний checkpoint/anchor, независимый от того же runner и той же БД;
- экспорт и восстановление из snapshot;
- reconciliation ветвей без destructive overwrite;
- проверка целостности и retention;
- маркировка отсутствующего/недоступного evidence как UNKNOWN, не ABSENT.

Gate: независимый процесс восстанавливает историю и проверяет цепочку без доступа к исходному runner.

## Этап 8 · Production hardening

- Consent resolver: ссылка consent_ref должна разрешаться в действующее, субъектно и предметно ограниченное решение.
- Risk model: отдельные проверяемые gates для medium/high/critical; никакого автоматического повышения риска.
- Idempotency: сериализация issue workflow сохраняется; для независимых callers — атомарный idempotency store/lease либо серверный посредник. До этого exactly-once не заявлять.
- Supply chain: SLSA 1.2/in-toto provenance attestation с digest артефакта, source commit, builder identity и параметрами сборки. Текущие SHA256SUMS — integrity check, не provenance attestation.
- Workflow dependencies: full SHA pins уже используются; оценить GitHub dependency lockfile, если функция доступна для данного плана/репозитория.
- Security: threat model, least privilege, secret exposure review, CodeQL/zizmor, fault injection, abuse cases.
- Observability: run ID, task ID, trace ID, evidence refs, latency, retries, UNKNOWN rate, collision count; не писать токены и полные чувствительные payloads в логи.

Gate: каждый production claim подтверждается CI, security review, live test evidence и отдельным auditor verdict.

## Приоритет ближайшей работы

1. Дождаться завершения CodeQL на проверенном кодовом снимке.
2. Провести review двух draft PR без merge и без включения workflow.
3. Получить явное разрешение владельца на тестовый issue.
4. Выполнить live acceptance и приложить evidence artifact.
5. Только затем подключать independent auditor.
6. После этого проектировать долговременную летопись и внешнее anchoring.

## Стоп-условия

Немедленно остановить продвижение, если:
- capability разрешается не точно;
- scope token шире нужного;
- readback недоступен или противоречив;
- повтор приводит к дублированию;
- fingerprint collision не блокируется;
- auditor совпадает с executor;
- ledger integrity не проходит;
- provenance или артефакт не воспроизводятся.

UNKNOWN — допустимый результат проверки. Подмена UNKNOWN на PASS запрещена.
