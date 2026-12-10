# LINK 0.7.0 / 0.7.1 — аудит контрактов

**Исходный срез:** `main` на момент source inspection; базовый commit архитектурного аудита: `cd3da1da39ce965bb41fd470c2e4ef89ed50394d`.
**Назначение:** зафиксировать наблюдаемые границы между ·19 ЧЕЛОВЕК, ·21 ОБЩЕНИЕ, ·22 СВЯЗЬ, LINK relay, GENESIS LFS и OHCA.
**Статус:** SOURCE_INSPECTED + исторические test artifacts. Не runtime/field acceptance; не подтверждение production delivery.

## 1. Источники и идентичность файлов

| Источник | Blob SHA | Что проверено |
|---|---|---|
| `docs/АРХИТЕКТУРА_СВЯЗКА_19_21_22.md` | `70fd32c6a2cc9765607a0183f5a08471ef5a5f54a` | целевые границы Intent / Event / Meaning / Representation / Channel / Transport / Storage |
| `docs/ПРИЁМКА_СВЯЗКА_19_21_22.md` | `45be08b69ba65a24fe3d11a0c89e7574e2fc781a` | A-01…A-12, браузерные, полевые и fault-injection сценарии |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.0/server/index.mjs` | `ff615710c31eb677fde21da120c21f51c1d413b0` | Node HTTP/WebSocket room server, room history, bridge fan-out, STUN/TURN config |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/use-result-transport.js` | `c7cd4c842d98686ee787e5336e42fe39ce9a4924` | отдельный HTTPS capability/result path; one-use capability, idempotency key |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.1/src/singulyar_22_p2p.js` | `208f0f66ee17492c68efaca6f21bd733b2f61088` | девять каналов каскада, статусы и локальный ledger |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.1/src/singulyar_p2p_engine.py` | `a72ec433932b4c22de3c509580084092fc242bbf` | Python cascade, file-backed CH_7/CH_9, append-only journal, state machine |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.1/ohca/bridge/integrate.py` | `0fd97d4bdaef2612705fd28cbcd2ec7bce4ce36f` | отдельный процесс OHCA verifier, honest/bug сценарии, hash check |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.1/ohca/bridge/singulyar_scenarios.py` | `df866fdd8d342bb061f4f0f1c6fe2df61935f377` | S1…S5 fault injection |
| `СВЯЗЬ/SINGULYAR-LINK-0.7.1/ohca/out/integration/RESULTS_INTEGRATION.md` | source artifact | исторический отчёт 6/6 PASS + явные NOT_RUN |

## 2. Контракт ·19 → ·21 → ·22

Целевой контракт архитектурного документа:

- ·19 владеет локальной identity, фактическими capabilities, preferences и consent. Серверная регистрация не должна быть условием существования локальной личности.
- ·22 владеет событием/сообщением, channel registry, routing, transport adapters, delivery state и журналом.
- ·21 владеет получательским представлением: text/TTS/Braille/haptic, fallback, cancellation. Представление не изменяет Meaning.
- Transport не становится источником identity или смысла; ключи не помещаются в payload.
- `accepted_by_transport` не доказывает доставку на устройство; recipient ACK не доказывает прочтение; read требует явного события человека.

Это целевой архитектурный контракт. Его наличие в документе не доказывает, что все текущие страницы/модули его реализуют.

## 3. LINK 0.7.0 server — отдельный сетевой слой

В `server/index.mjs` обнаружены:
- Node HTTP server + WebSocketServer;
- in-memory room map, per-room members и history (ограниченная история сообщений);
- broadcast room messages to connected members и вызов `onRoomMessage` у bridges;
- `/config` возвращает STUN server и добавляет TURN только при наличии `TURN_URL`;
- `/health` сообщает process-level status и counts rooms/clients;
- bridge HTTP handlers вызываются до отдачи static assets.

Следствия для acceptance:
1. In-memory room/history не эквивалентны durable inbox/outbox. Нужны restart/recovery tests и явно описанная retention policy.
2. `/health status=ok` не доказывает здоровье signaling, relay, media, bridge providers или durable delivery.
3. Наличие `TURN_URL` в конфигурации не доказывает, что сессия реально выбрала relay candidate pair. Нужны browser trace/selected candidate pair и TURN-only test.
4. Room broadcast и provider bridge — разные границы; для каждого нужен собственный receipt и failure semantics.
5. Отдельный USE result transport получает short-lived one-use capability от authenticated host session и отправляет результат с Idempotency-Key. Этот контур не следует автоматически отождествлять с пользовательским чатом LINK.

## 4. LINK 0.7.1 browser cascade — локальные каналы названы «доставкой»

В `singulyar_22_p2p.js`:
- CH_1 WebRTC и CH_2 WebSocket mesh возвращают UNAVAILABLE с причиной (в коде отсутствуют signaling/relay URL);
- CH_3 BLE/Wi-Fi Direct, CH_5 FSK, CH_6 QR и CH_8 SMS также UNAVAILABLE;
- CH_4 BroadcastChannel отправляет сообщение вкладкам того же origin;
- CH_7 пишет packet в localStorage;
- CH_9 записывает packet в IndexedDB queue;
- успешный возврат любого `_send` попадает в общий статус `DELIVERED`, после чего пишется ledger.

Это терминологическая ошибка контракта: CH_4 — same-origin broadcast, CH_7 — локальная запись, CH_9 — локальная очередь. Ни один из этих исходов сам по себе не доказывает remote receipt, durable commit на устройстве адресата или human ACK. Кроме того, локальный ledger в localStorage — не доказательство, что адресат получил сообщение.

**Требование:** разделить локальную фиксацию, same-origin broadcast, передачу транспорта, удалённое получение, durable commit получателя и подтверждение человека. Пока статусы не согласованы с WP01, запрещено показывать пользовательское «доставлено» по результату CH_4/CH_7/CH_9.

## 5. LINK 0.7.1 Python engine и OHCA — что действительно подтверждено

Python engine прямо ограничивает реальные headless каналы CH_7/CH_9 файловыми бэкендами:
- CH_7 пишет JSON в локальный каталог storage;
- CH_9 пишет JSON в локальный каталог lfs_queue;
- затем тот же процесс читает записанный файл и пересчитывает hash;
- это positive test MEANING ≠ TRANSPORT на двух локальных путях, а не межустройственная доставка.

OHCA bridge запускает verifier.py отдельным subprocess и передаёт ему байты JSONL-журнала. Сценарии S1…S5 инжектируют нарушения; в сохранённом отчёте указано 6/6 PASS. Базовый OHCA отчёт заявляет 22/22 PASS и 27/27 убитых мутантов.

Границы, явно отмеченные самими артефактами:
- Lean `invariants.lean` — NOT_COMPILED;
- AES-GCM-256 — NOT_IMPLEMENTED;
- CH_1/2/3/5/6/8 в headless среде — UNAVAILABLE;
- пять blocking вопросов OHCA — NOT_RUN.

**Интерпретация:** это полезное доказательство state-machine/journal invariants для конкретного исторического среза и локальных file-backed каналов. Это не доказательство WebRTC, TURN-only, удалённой доставки, шифрования payload AES-GCM или production readiness. Текущая ветка должна повторить эти тесты на своём SHA и сохранить provenance.

## 6. Эквивалентности PID и неизменность функций

Нормативные соответствия модели фиксируются как эквивалентности, а не как конфликт идентичностей или конкурирующие сущности:

- `PID1 ≡ ЧЕЛОВЕК`.
- `PID0/LFS ≡ БЫТИЕ/СУЩЕЕ`.

Эти соответствия сохраняются без переопределения. Функции, закреплённые за PID1 и PID0/LFS, неизменны: аудит и реализация не вправе менять их назначение, дробить эквивалентности на независимые сущности или выводить новые функции из технических названий.

**Zero account / Explicit consent** не опровергает эти эквивалентности и не образует с ними конфликт. Zero account означает, что существование/Бытие не ставится в зависимость от создания аккаунта. Явное согласие регулирует допустимость соответствующих действий системы; оно не является условием существования Человека или Бытия.

Технические аккаунты, сессии, capability и идентификаторы могут выступать средствами реализации только в пределах исходных функций и без подмены PID1 или PID0/LFS. Никакой новый онтологический смысл из факта регистрации или наличия идентификатора не выводится.

**Аудиторское следствие:** WP02/WP07 не должны «решать конфликт identity». Они должны проверять точное сохранение эквивалентностей, неизменность функций и отсутствие программной подмены этих соответствий. Это проверка реализации, а не запрос на изменение модели.

## 7. Contract map: кто что обещает

| Граница | Владелец | Нормативный результат | Что проверять |
|---|---|---|---|
| Intent / local identity | ·19 | локальная identity + consent/capability | offline local identity, revoke, no mandatory registration |
| Meaning / Event | ·22 protocol | immutable meaning + stable event ID/schema | canonical cross-runtime vectors, tamper/replay |
| Representation | ·21 | receiver-side projection | same payload, different recipient representations |
| Channel selection | ·22 | explicit choice/fallback, no consent bypass | fallback exhaustion, permission denial |
| Browser local transport | LINK 0.7.1 CH_4/7/9 | same-origin broadcast or local persistence | never report remote delivery |
| Network room transport | LINK 0.7.0 WebSocket room | server fan-out to current room members | two independent clients, reconnect, duplicate/reorder |
| P2P/media | ·54 + WebRTC | negotiated data/media path | selected candidate pair, TURN-only, ICE restart |
| Provider bridge | LINK bridges | provider-specific ingress/egress | signature/auth, allowlist, anti-echo, receipts |
| Durable storage | ·30 + storage adapter | recoverable local object/ledger | crash/restart, atomicity, restore |
| Health | ·38 + LINK /health | per-component fresh/degraded/unknown | stale metric, partial outage, recovery |

## 8. Required acceptance extensions

См. L-01…L-07 в `WP01-WP09_TRACEABILITY.md`. Минимальный блокирующий набор:
- L-01 exact preservation of PID equivalences and invariant functions;
- L-02 local-vs-remote channel truth;
- L-03 two-client LINK relay receipt;
- L-04 provider bridge boundary and anti-echo;
- L-05 hash integrity separately from author authentication;
- L-06 crash/restart durability;
- L-07 one-SHA manifest for server/browser/Python/OHCA artifacts.

## 9. Статус

- SOURCE_INSPECTED: архитектура ·19→·21→·22, LINK server entrypoint, LINK browser cascade, Python engine, OHCA bridge.
- HISTORICAL_TEST_ARTIFACT: OHCA baseline and integration reports.
- NOT_RUN on current PR HEAD: all LINK runtime, two-client, TURN-only, physical-device, assistive-technology and crash/restart acceptance.
- OWNER_DECISION_REQUIRED: classification of external door ·56; final life-system assignment for 14 unassigned rooms. PID equivalences and their functions are fixed constraints, not owner-decision items.

