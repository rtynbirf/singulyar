# WP01–WP09: трассировка требований WO-0 в acceptance

**База исходников:** `main` commit `cd3da1da39ce965bb41fd470c2e4ef89ed50394d`.
**Статус:** интеграционная карта требований и тестов. Не означает, что тесты уже запущены или WP закрыты.

## Уже существующие нормативные документы — не дублировать и не переписывать

В репозитории уже есть отдельный пакет ·19 → ·21 → ·22:
- [Архитектура связки ·19→·21→·22](../../../../docs/АРХИТЕКТУРА_СВЯЗКА_19_21_22.md)
- [ТЗ связки ·19→·21→·22](../../../../docs/ТЗ_СВЯЗКА_19_21_22.md)
- [Дорожная карта ·19→·21→·22](../../../../docs/ДОРОЖНАЯ_КАРТА_СВЯЗКА_19_21_22.md)
- [План приёмки ·19→·21→·22](../../../../docs/ПРИЁМКА_СВЯЗКА_19_21_22.md)
- [Фактический аудит baseline ·19→·21→·22](../../../../docs/ФАКТИЧЕСКИЙ_АУДИТ_BASELINE_19_21_22.md)

Эти документы уже фиксируют границы Intent / Event-Message / Meaning payload / Representation / Channel / Transport / Storage, архитектурные обязанности органов и A-01…A-12 acceptance checks. Данный crosswalk связывает их с WP и найденными в WO-0 разрывами. При конфликте сначала сверять исходный документ и код; не создавать параллельный канон.

## Общие правила статуса

- `SOURCE_INSPECTED`: исходник прочитан, поведение не доказано.
- `TEST_DEFINED`: acceptance сформулирован, тест не запускался.
- `PASS_AT_SHA`: есть текущий лог/артефакт на указанном SHA.
- `FIELD_UNKNOWN`: требуется физическое устройство/assistive technology/реальная сеть.
- `BLOCKED`: есть конкретный блокер.

Все WP в этой карте начинаются как `TEST_DEFINED` или `FIELD_UNKNOWN`, если не приложено доказательство. Ни один WP здесь не закрывается.

## Трассировка

| WP | Орган / система | Требование из WO-0 | Acceptance / проверка | Связанные исходные проверки | Gate |
|---|---|---|---|---|---|
| WP01 Протокол и conformance | ·30, ·21, ·22, LINK | единый versioned envelope для Intent, Event/Message, Meaning, Representation ref, Channel, Transport, Storage; schema одинаково интерпретируется Rust/JS/Python | положительные/отрицательные vectors; malformed JSON; неизвестные поля; boundary; canonical errors; deterministic replay; один conformance runner | A-06, A-07, A-09, A-10, A-11 | один SHA + все runtime vectors |
| WP02 Криптография | ·19, ·22, ·54, ·24 | ключ не входит в payload; identity binding и consent отдельно; шифрование/подпись не скрывают метаданные от пользователя | key lifecycle create/rotate/revoke/recover; tamper/replay/downgrade; nonce uniqueness; plaintext/log leak; cross-runtime vectors; threat review | A-09, A-12 + отдельный crypto suite | security review + независимый verifier |
| WP03 WSS/TURN/transport | ·22, ·30, ·54, LINK | signaling отдельно от media/data; transport adapter не знает смысл; честные transport states | direct P2P, TURN-only relay↔relay, ICE restart, disconnect/reconnect, fallback exhaustion, relay plaintext prohibition | A-05, A-06, A-11 | Chromium/Firefox/WebKit + mixed runtime |
| WP04 Медиа/представления | ·21, ·22, ·17, ·18, ·54 | representation выбирается на стороне получателя; отсутствие API не блокирует базовый текст | аудио/видео sendrecv, renegotiation, device loss, captions/TTS/Braille/haptic fallback, cancel/replay, permissions | A-02, A-04, A-05 + manual M-01…M-04 | браузеры + field tests |
| WP05 Durable delivery | ·22, ·30, ·53, ·24 | локальная запись ≠ accepted ≠ sent ≠ received ≠ durable commit ≠ ACK; ·53 не говорит «доставлено» без реальной передачи | state machine contract; exactly-once logical apply; idempotency; crash at each boundary; replay; ack hold; inbox/outbox durability | A-06, A-07, A-11 | crash matrix + durable store evidence |
| WP06 Backup/Relay | ·30, ·22, ·38 | ciphertext backup; ключи вне backup; restore проверяет integrity; relay retention/quotas видимы | backup/restore; wrong-key non-destructive; key rotation; TTL/quota; offsite restore drill; relay metadata audit | A-09, A-11, A-12 + dedicated backup suite | restore drill на чистом окружении |
| WP07 Совместимость и доступность | ·19, ·21, ·22, ·53, ·51 | PERSON≠DEVICE; representation≠access; не делать browser/device assumption | Chromium/Firefox/WebKit; keyboard; NVDA/VoiceOver/TalkBack; Braille; switch access; offline; narrow viewport; actual devices | A-01…A-08, M-01…M-04 | automation + field report |
| WP08 Нагрузки и здоровье | ·38, ·15, ·22, relay | здоровье не сводится к зелёному процессу; stale/unknown/degraded явно различимы | load/soak; queue growth; backpressure; memory; reconnect storms; stale metric injection; degraded-mode visibility | health contract + A-11/A-12 | thresholds approved + repeatable load artifact |
| WP09 CI/Release/Evidence | все органы | все gates привязаны к одному SHA; документы/артефакты не расходятся с исходниками | immutable test manifest; workflow matrix; artifact provenance; SBOM; reproducible build; rollback; no merge on UNKNOWN/FAIL | все A-01…A-12 + release checklist | один SHA, все mandatory jobs green |

## Приёмка коммуникационного контура (A-01…A-12)

| ID | Область | Дополнение WO-0 |
|---|---|---|
| A-01 | ·19 identity | отдельно доказать локальную личность при недоступности сервера; отсутствие обязательной регистрации |
| A-02 | ·21 representation | исходный payload неизменен; TTS/Braille/haptic — получательское представление |
| A-03 | ·22 channels/fallback | fallback не меняет смысл и не перескакивает через consent |
| A-04 | browser ·22 | тестировать реальные источники/скрипты, не только UI controls |
| A-05 | cross-context call | signalling и media/data plane измерять отдельно |
| A-06 | cross-device text | relay получает только то, что допускает утверждённая crypto boundary |
| A-07 | bridge logic | запрет echo-loop и бесконечной ретрансляции |
| A-08 | browser bridge | реальный ·21↔·22 message flow, не mocked event |
| A-09 | payload security | tamper/replay/downgrade/metadata leakage |
| A-10 | fallback exhaustion | каждое состояние заканчивается доставленным, локально сохранённым или честным отказом |
| A-11 | delivery reliability | crash/restart и retry без ложного exactly-once |
| A-12 | diagnostic privacy | секреты/PII/plaintext отсутствуют в логах |

## Обязательные отрицательные тесты

1. ·53: нажать «сохранить локально»; UI и журнал обязаны остаться `local_only`, а получатель не должен получить событие.
2. Transport adapter fake-loopback: `accepted_by_transport` не может превратиться в `delivered`.
3. Удалить/отключить signaling: локальная личность и локальная запись остаются доступны; P2P не заявляет connected.
4. Отказать в разрешении микрофона/камеры: нет автоматического повторного запроса без действия человека; текстовый путь сохраняется.
5. Изменить capability получателя: представление меняется, смысловой payload и event id не меняются.
6. Включить relay-only: доказать выбранную relay candidate pair, не только наличие relay candidates.
7. Подать stale health metric: состояние должно стать stale/unknown, не healthy.
8. Повторить одно событие с тем же id и новым transport session: одна логическая операция, явная история попыток.

## Согласование зависимостей

- WP01 блокирует интеграцию WP02 и WP05: schema, event identity, error taxonomy.
- WP02 и WP03 совместно определяют security boundary signaling/data plane.
- WP03 и WP04 согласуют negotiation/media lifecycle.
- WP05 и WP06 согласуют durable commit, backup snapshot и replay.
- WP07 проверяет сквозной UX всех WP; не отдельный «browser polish».
- WP08 задаёт эксплуатационные сигналы для WP03/WP05/WP06.
- WP09 собирает доказательства, но не заменяет ни один domain test.

## Что нужно для изменения статуса

Каждый тестовый результат прикладывает: branch, commit SHA, workflow run, точную команду/окружение, ожидаемое/фактическое, лог или trace, verifier, статус. При смене SHA результат старого SHA остаётся историческим и не переносится автоматически.
