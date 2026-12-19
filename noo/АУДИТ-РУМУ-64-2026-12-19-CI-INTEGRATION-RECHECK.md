# РУМУ ·64 — CI и интеграционный recheck 2026-12-19

## Проверяемые refs

- PR: #259 (Draft)
- Head commit проверенного набора CI: `6bc612718706687dcdcd76a757f7e8eefbf6b3ae`
- Сравнение ветки с `rumu`: **148 ahead / 37 behind** на момент проверки.

## CI по точному HEAD

### pull_request

Все девять найденных workflow завершились `success`:

| Workflow | Run |
|---|---:|
| Spatial shell regression | 50511455915 |
| Deploy СИНГУЛЯР РУМУ to Pages | 50511455893 |
| Workflow security lint (zizmor) | 50511456045 |
| летопись-страж | 50511456358 |
| Оракулы дома зелёные (sovereign check) | 50511455890 |
| Pull Request Conformance Checks | 50511455947 |
| GENESIS integrity | 50511455934 |
| protocol-verify | 50511456363 |
| CodeQL | 50511456013 |

**CI verdict: PASS for the listed pull_request workflows on this exact HEAD.**

Это не означает, что художественные deliverables созданы или приняты, и не отменяет необходимости сверить историю ветки с base.

## Художественный пакет

Повторно прочитан `noo/РУМУ-КАДРЫ/art-pack-manifest.v1.json`. Все восемь deliverables остаются:

- CS-01…CS-05: `PENDING_RENDER`;
- KF-01…KF-03: `PENDING_RENDER`;
- `render_sha256=null`;
- `approval_status=PENDING`;
- `qc_status=NOT_RUN`.

Исходные reference-файлы не являются готовыми модельными листами или keyframes. В манифесте также подтверждено, что исходные файлы с расширением .png фактически JPEG; переименование без миграции запрещено.

## Интеграционный вердикт

| Контроль | Статус |
|---|---|
| Указанные PR CI checks | PASS |
| 5 character model sheets | NOT_RENDERED |
| 3 pilot keyframes | NOT_RENDERED |
| SHA-256 рендеров | NOT_AVAILABLE |
| Художественная приёмка | NOT_APPROVED |
| Сверка 148 ahead / 37 behind | REQUIRED |
| Merge readiness | BLOCKED |

**Следующий технический шаг:** не сливать PR и не выполнять force-push. Сначала получить file-level reconciliation для 37 commits behind и 148 commits ahead, выделить собственные изменения PR #259, проверить конфликтующие пути и подготовить отдельный безопасный план интеграции. Рендеры вести независимо от Git reconciliation, по одному deliverable, фиксируя digest и QC до любого статуса APPROVED.
