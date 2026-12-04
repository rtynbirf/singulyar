# Срез интеграции v0.2 — обнаружение, транспорт, проверенный результат

**Основа:** EIR v0.3.0 и пакет практической экосистемы на ветке delivery/singulyar-practical-ecosystem-v0.1.
**Статус:** локальный интеграционный срез; не production release и не завершение всей дорожной карты.

## Переиспользовано
- БИБЛИОТЕКИ/рантайм-намерений/src/singulyar_runtime.py: машина состояний, policy gate, adapter execution/recovery и независимый postcondition verifier.
- src/sqlite_ledger.py: долговечный hash-linked append-only журнал.
- src/agent_message_bridge.py: мост Agent Message/0.1 в EIR и запрет самопроверки исполнителя.
- js/transport-adapter.js и БИБЛИОТЕКИ/adapter-os: существующий локальный транспорт/шина браузера; fake-loopback не выдаёт локальное принятие за внешнюю доставку.
- PR #110: существующая маршрутизация повседневных намерений и handoff главная → ·21.

## Добавлено
1. src/capability_discovery.py: READY только после фактических describe(), health() и side-effect-free probe(operation), сверки risk/offline/idempotent/local_only и сохранённого evidence_ref. Нет probe → UNKNOWN; несовпадение → CONTRADICTED.
2. src/agent_mailbox.py: SQLite/WAL mailbox между процессами на одном хосте, idempotency по message_id, worker-specific lease, receive/ack/requeue и лимит размера.
3. src/human_gateway.py: подключаемые resolver-агенты; ноль совпадений → UNKNOWN, несколько → AMBIGUOUS.
4. src/verified_pipeline.py: human text → resolver → live capability gate → coordinator/executor mailbox → EIR Runtime → postcondition verifier → result mailbox.
5. tests/test_discovery_mailbox.py: 14 тестов, включая 10 человеческих формулировок как fixture corpus и один сквозной EIR-путь.

## G-D1: граница доказательства
10 фраз проверяют контракт gateway и возможность зафиксировать ожидаемую маршрутизацию. Это fixture-resolver, не измерение качества LLM или реального человеческого понимания. G-D1 не завершён, пока корпус не прогнан через фактический singulyar-modules.js PR #110 и не проведены испытания с людьми.

## UNKNOWN и ограничения
- Mailbox — локальный межпроцессный transport на одном хосте; межхостовой network/WebRTC transport не реализован.
- SQLite mailbox хранит JSON payload открытым текстом. Не помещать туда секреты/чувствительные данные; шифрование остаётся открытой задачей.
- Exactly-once для внешнего эффекта не обещается; нужны idempotency и EIR readback.
- Старые адаптеры без side-effect-free probe остаются UNKNOWN, не повышаются автоматически.
- Gateway не содержит своей языковой модели; семантическое качество resolver не доказано.
- Сквозной тест использует локальный EIR и тестовый adapter; подключение всех удалённых агентов владельца не подтверждено.
- UI wiring, мобильная приёмка, внешний независимый аудит и реальные G-D1 trials остаются открытыми.
- Hash chain обнаруживает изменение относительно сохранённой контрольной точки, но не доказывает невозможность переписывания базы владельцем хранилища.

## Повторение
Из БИБЛИОТЕКИ/рантайм-намерений:
python -m unittest discover -s tests -v
python scripts/check.py
