# ВОЛНА 4: 35 ВЕТОК — ПОРЯДОК, ЧЕК-ЛИСТ, КОНФЛИКТЫ

Цель: каждый не-main путь репозитория получает судьбу и доказательство. Никаких
«висящих» веток и дублей незавершённой работы. Стартует после волны 1; батчи 5-7
веток, до 5 агентов параллельно.

## Реестр веток (36 всего, main исключён) — 35 волновых

### Группа S1 — SUCP-контур (4) — ПЕРВЫМИ
1. `audit/sucp-production-readiness-2026-12-10`
2. `final/sucp-production-candidate`
3. `fix/sucp-rtc-teardown-ed25519`
4. `test/sucp-two-client-playwright`
Особенность: это материал незавершённого production-кандидата. Сначала сверить diff
против main, затем — вердикт судьбы; результаты питания для [06-AUDIT-FINAL.md].

### Группа F — feat (8)
`feat/eir-live-discovery-agent-pipeline-v0.2`, `feat/gate2-conformance-identity`,
`feat/humanchoice-use-review-bridge`, `feat/rust-core-foundation`,
`feat/rust-p2p-video`, `feat/semantic-core-agent-package-v0.1`,
`feat/semantic-preservation-kernel-v0.1`, `feat/unified-communication-entry-20261209`

### Группа X — fix (4, кроме SUCP)
`fix/contour-reconnect-device-validation-20261209`, `fix/oracle-cancelled-status`,
`fix/palata-lhci-configfile-2026-12-09`, `fix/s18-minus-track-path-20261209`

### Группа M — agent-message (5)
`agent-message-v0.1`, `agent-message-v0.1-clean`, `agent-message-v0.1-final`,
`agent-message-v0.1-release`, `agent-message-v0.1-verified`

### Группа O — одиночные (7)
`данные-дислокация`, `склад-полимата`, `ci/playwright-s18-browser-e2e-20261209`,
`minus-fond`, `rumu`, `wave/intent-to-useful-door-v1`, `work/roadmap-v1-b1-b2-closure-2026-12-07`

### Группа D — dependabot (7) — ПОСЛЕДНИМИ (само-списываемые)
`dependabot/github_actions/actions/setup-node-7.2.0`,
`dependabot/github_actions/actions/upload-artifact-7.0.2`,
`dependabot/github_actions/github/codeql-action/init-4.39.5`,
`dependabot/github_actions/github/codeql-action/upload-sarif-4.39.5`,
`dependabot/github_actions/rtynbirf/assembly-protocol/…/ledger-guard.yml-…`,
`dependabot/github_actions/rtynbirf/assembly-protocol/…/protocol.yml-…`,
`dependabot/github_actions/rtynbirf/khozyain/…/witness.yml-…`
Вердикт по умолчанию: обновить пины в main одним конфиг-коммитом и удалить ветки —
если CI зелёный. Иначе dismiss-ветки с пометкой.

## Чек-лист ветки (6 пунктов, все обязательны)

1. **Diff против main:** `GET /repos/rtynbirf/singulyar/compare/main…<ветка>` —
   что изменилось, впереди или позади, есть ли уникальные коммиты.
2. **Содержание:** что несёт ветка; жив ли её смысл после тактов К30-К33.
3. **Конфликт:** мержится ли в main без конфликта (проверка merge-коммитом в памяти
   или локально в worktree).
4. **Вердикт судьбы** — ровно один:
   - `влить` — содержимое нужно: PR/merge, затем удалить ветку;
   - `обновить` — нужно, но устарело: реbase/перенос изменений, затем `влить`;
   - `архив` — смысл жив, работа не завершена: содержимое зафиксировать в архив-ветке
     `archive/<имя>` и пометить в ЖУРНАЛЕ;
   - `удалить` — смысл умер (перекрыт main, дубликат, эксперимент завершён): удалить.
5. **Исполнение:** сделать действие из вердикта; удалить ветку при `влить`/`удалить`.
6. **Доказательство:** строка в ЖУРНАЛЕ LEDGER.md + отметка в таблице этого документа
   (колонки: ветка, вердикт, sha/ссылка, агент, дата).

## Веточный вердикт не равен алертному слову

Ветка проходит свои 6 пунктов; если в её diff есть код с открытыми алертами — алерты
разбираются по [03-PROTOCOL-VERDICTS.md] отдельно, только на main. Не dismissing
алерты «ради ветки».

## Конфликты

- Заявка батча через leases/ (см. регламент 07). Одна ветка = один агент в моменте.
- Два агента не правят один и тот же файл в main одновременно: если пересечение —
  второй ждёт sha первого в ЖУРНАЛЕ.
- Спорный вердикт (например, `удалить` для ветки с живыми данными) — статус `спор`,
  вопрос владельцу в ЖУРНАЛЕ, ветку не трогать до решения.

## DoD волны 4

35/35 строк с вердиктом и доказательством; в `GET /repos/…/branches` остались только
main и archive/*; счётчик W4 в LEDGER = 35.
