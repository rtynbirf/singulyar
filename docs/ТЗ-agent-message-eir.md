# Техническое задание · Agent Message ↔ EIR ↔ Polymat-Hive

Версия: 0.1-draft  
Статус: прототип реализован; live E2E и независимый аудит не пройдены  
Дата фиксации: 2026-12-04

## 1. Назначение

Обеспечить проверяемую передачу результата триаж-агента Polymat-Hive в контракт Agent Message v0.1 и выполнение ограниченного GitHub Issues side effect через существующий Emergent Intent Runtime (EIR) проекта Singulyar.

Система должна сохранять различие между:
- корректностью структуры сообщения;
- разрешением на действие;
- фактом выполнения внешнего эффекта;
- независимой оценкой истинности/качества результата агента.

Подтверждение записи комментария не является подтверждением истинности триажа и не даёт права выставлять Agent Message `SUCCESS`.

## 2. Область работ

### Входит в текущий прототип

1. Канонический контракт Agent Message v0.1: JSON Schema, документация и JS validator.
2. Receipt builder: `reply.json` → provenance-bound `PARTIAL/PENDING` envelope.
3. Bridge: Agent Message → существующие EIR `Intent`, `Capability`, `Policy`, `Runtime`, verifier и ledger.
4. GitHub Issues adapter: allowlisted labels + один комментарий с task marker и SHA-256 fingerprint.
5. Postcondition readback: повторное чтение issue/comments после записи.
6. Recovery: timeout после возможного side effect → readback; недоступность чтения → `UNKNOWN`, без слепого повтора.
7. Evidence export: SQLite ledger → JSONL + checkpoint summary; Actions artifact с retention 30 дней.
8. CI: Node/Python suites, EIR package checks, exact caller commit fetch, reproducible ZIP и SHA256 verification.

### Не входит в текущий прототип

- автоматическое слияние PR или изменение файлов репозитория;
- произвольные GitHub API операции;
- выдача прав на основании поля `permissions` из сообщения;
- автоматическое согласие на medium/high/critical;
- выполнение critical-risk действий;
- независимый auditor agent и выдача `SUCCESS`;
- постоянная межзапусковая летопись вместо run-scoped SQLite + 30-day artifact;
- гарантия exactly-once для произвольных параллельных callers;
- доказательство live E2E до запуска на отдельном тестовом issue.

## 3. Участники и границы доверия

| Участник | Доверенная функция | Не считается доказательством |
|---|---|---|
| Polymat-Hive triage agent | Предложить labels, summary, plan | Содержание модели не считается истиной |
| Receipt builder | Нормализовать/ограничить текст, проверить структуру, связать issue/run refs | Не оценивает семантическую правильность |
| Agent Message validator | Проверить контракт и lifecycle invariants | Не выдаёт разрешение на действие |
| EIR Policy | Решить, разрешена ли конкретная capability | Message permissions не являются grants |
| EIR Runtime | Исполнить intent через точную capability и adapter | HTTP 2xx не является postcondition |
| GitHubIssueAdapter | Изменить issue и выполнить readback | Не подтверждает истинность triage |
| Independent auditor | В будущей фазе независимо оценить результат | Не должен совпадать с executor agent |
| Evidence ledger | Сохранить последовательность событий и ссылки | Hash chain без внешнего anchor не доказывает внешний источник |

## 4. Контракт и переходы

Обязательные поля и типы определяются `docs/agent-message-0.1.schema.json`.

Текущая цепочка:
`ASSIGNED → EIR Intent → Policy → Adapter → readback → PARTIAL/PENDING + evidence`.

Правила:
- Bridge принимает только `ASSIGNED` или `RUNNING`.
- `capability_id` разрешается точно; fallback на другую capability запрещён.
- `permissions` — декларация-заявка. Реальный grant определяется EIR Policy.
- `consent_ref` — ссылка на решение, а не само согласие.
- medium/high требуют действующего решения существующей Policy.
- critical блокируется до появления отдельного проверяемого critical-risk gate.
- Runtime `CONFIRMED` означает только подтверждённый внешний side effect.
- `SUCCESS` требует независимого auditor PASS, evidence и artifact; в текущем интеграционном пути недостижим.

## 5. Внешний эффект и идемпотентность

Операция ограничена capability `github.issue.triage`:
- target: repository + issue number;
- labels: только allowlist;
- comment: один task-bound marker;
- fingerprint: SHA-256 от нормализованного результата.

Readback считается подтверждённым, только если найден ровно один marker данного task ID и все требуемые labels присутствуют. Конфликт fingerprint или дубли marker не исправляются молча.

Перед любым write adapter проверяет существующий marker. Поэтому конфликт того же task ID с другим результатом отклоняется до добавления labels.

Повтор после timeout не выполняется вслепую: сначала проверяется удалённое состояние. `UNAVAILABLE` не трактуется как `ABSENT`.

Caller workflow сериализует триаж по issue через GitHub Actions concurrency group. Это снижает риск гонки внутри этого caller, но не является транзакционной exactly-once гарантией для независимых параллельных callers: GitHub Issues API не предоставляет атомарную операцию idempotency-key + comment.

## 6. Безопасность и supply chain

- Workflow permissions задаются явно и минимально: caller — `contents: read`, `issues: write`.
- Composite actions закреплены полными commit SHA.
- В workflow не добавляются новые секреты; используется встроенный `github.token`.
- Model output считается untrusted; labels allowlisted, display text bounded и neutralized.
- Runtime не выполняет действие по одним лишь claims сообщения.
- Bundle builder проверяет, что runtime dependency bytes совпадают с точным action source commit.
- ZIP содержит manifest и SHA256SUMS; сборка повторно открывает архив и проверяет каждую запись.
- CI artifact хранится 30 дней; это не постоянное хранилище доказательств.

### Практики и стандарты, положенные в основу

- NIST SP 800-218 SSDF: secure SDLC, защита компонентов, проверяемые требования/риски и provenance. Версия 1.1 — опубликованная финальная; SP 800-218 Rev. 1 / 1.2 на дату документа — draft, не объявляется обязательным нормативом.
- SLSA 1.2: provenance связывает артефакт с исходниками и способом сборки. Текущий manifest + SHA256SUMS — локальная проверка целостности, но не подписанная SLSA/in-toto attestation и не заявление о достижении SLSA Build Level.
- GitHub Actions Secure Use: full-length SHA pinning, least-privilege token permissions, аудит сторонних actions. Для репозиториев, где доступно, workflow dependency lockfile — следующий уровень управления транзитивными зависимостями.
- AWS Well-Architected REL04-BP04: mutating operations должны быть идемпотентны; retry после потерянного ответа безопасен только при наличии стабильного ключа и проверки результата.

Официальные источники:
- NIST SP 800-218 SSDF 1.1 (final): https://csrc.nist.gov/pubs/sp/800/218/final
- NIST SSDF publications (SP 800-218 Rev. 1 / 1.2 отмечен как draft): https://csrc.nist.gov/projects/ssdf/publications
- SLSA specification 1.2 (approved): https://slsa.dev/spec/v1.2/
- SLSA 1.2 build provenance: https://slsa.dev/spec/v1.2/build-provenance
- GitHub Actions Secure Use: https://docs.github.com/en/actions/reference/security/secure-use
- GitHub workflow dependency lockfiles: https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles
- AWS Well-Architected REL04-BP04: https://docs.aws.amazon.com/wellarchitected/latest/framework/rel04-bp04.html

## 7. Проверки и критерии приёмки

Текущая CI-проверка должна подтверждать:
- исходные repository conformance checks;
- Node protocol + receipt builder tests;
- Python bridge, adapter, dispatch и EIR integration tests;
- package `scripts/check.py`;
- получение точного caller commit;
- проверку action pins и совпадения runtime bytes с pinned action commit;
- сборку ZIP, CRC и SHA256 verification;
- upload artifact.

Функциональные инварианты:
1. Неизвестная capability не подменяется похожей.
2. Permission claim без EIR Policy grant не даёт права.
3. Critical всегда блокируется.
4. Повтор того же task/result не создаёт второй комментарий.
5. Другой fingerprint под тем же task ID блокируется до любых writes.
6. Timeout после POST восстанавливается чтением, если состояние доступно.
7. Недоступное чтение остаётся UNKNOWN.
8. Дубли marker не проходят проверку cardinality.
9. Runtime CONFIRMED не повышает протокол до SUCCESS.
10. SUCCESS невозможен без независимого auditor PASS.

## 8. Состояние на дату фиксации

- CI conformance run для commit `9677e9437cd9495ecfefadf458541a97715b405f`: PASS, включая сборку ZIP и upload artifact.
- `protocol-verify`, `летопись-страж`, sovereign oracle и `zizmor`: PASS на том же снимке.
- CodeQL: выполнялся на момент последней проверки.
- После этого Pentad добавил только ledger/state files; эти изменения не меняли код интеграции.
- PR Singulyar #100 и caller PR Polymat-Hive #16 остаются draft.
- Live test issue не запускался; live E2E = UNKNOWN.
- Независимый auditor agent не подключён; Agent Message остаётся PARTIAL/PENDING.

## 9. Условия перехода к production

Production promotion запрещён, пока не выполнены все пункты:
- caller PR review и явное решение владельца о включении issue-trigger;
- отдельный тестовый issue с заранее зафиксированными expected labels/comment;
- проверка реального Actions artifact, comment URL, readback и evidence ledger;
- тесты replay, collision, duplicate delivery, timeout, rate limit, unavailable readback и concurrency;
- независимый auditor, не совпадающий с executor;
- постоянное внешне закреплённое хранилище evidence с retention policy;
- формализованный consent resolver и риск-модель;
- проверенная provenance attestation для выпускаемого bundle.

До этого система — ограниченный проверенный prototype, не production-ready automation.
