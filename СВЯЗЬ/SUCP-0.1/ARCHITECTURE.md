# SUCP 0.1 — SINGULYAR Universal Communication Protocol
Статус: архитектурное предложение / implementation baseline. Не объявлять реализованным до прохождения conformance suite.
Дата: 2026-12-09.

## 1. Цель и инварианты

SUCP — протокол коммуникации людей, а не протокол конкретного приложения или браузера. Любой совместимый клиент должен:
1. Иметь переносимую идентичность пользователя и отдельные идентичности устройств.
2. Обмениваться зашифрованными сообщениями асинхронно, даже если получатель офлайн.
3. Поддерживать прямой транспорт, релейный транспорт и смену транспорта без смены идентичности/содержимого.
4. Восстанавливаться после разрыва без потери подтверждённых сообщений и без дублирования доставки на уровне приложения.
5. Представлять содержимое в доступной получателю форме (текст, аудио, субтитры, пиктограммы, брайль и иные адаптеры), не меняя криптографический смысл сообщения.
6. Не доверять серверу маршрутизации plaintext, ключи или право подмены участников.

## 2. Практики, которые принимаем, а не переизобретаем

- 1:1 асинхронное E2EE: Signal PQXDH + Double Ratchet + Sesame-подобное управление несколькими устройствами. Не писать собственный ratchet.
- Группы: MLS (IETF RFC 9420) и архитектурные рекомендации RFC 9750. Не изобретать собственное дерево групповых ключей.
- Реальное время: WebRTC (DTLS-SRTP для медиа, DTLS для DataChannel), ICE/STUN/TURN и ICE restart. Не реализовывать собственный криптографический транспорт поверх RTP.
- NAT traversal и relay discovery: использовать ICE/TURN в браузерах; нативные узлы могут дополнительно использовать libp2p AutoNAT / Circuit Relay v2 / DCUtR. Релей — fallback, а не обещание прямого P2P.
- Форматы и транспорт: versioned envelope, canonical serialization, строгие лимиты, capability negotiation и устойчивые идентификаторы событий.
- Криптографические примитивы — только из проверенных реализаций и стандартных библиотек. Никаких самодельных шифров, KDF или ratchet.

## 3. Слои

### A. Identity
- Account identity: долгоживущий signing public key; private root key остаётся у владельца.
- Device identity: отдельная пара ключей на каждом устройстве, подписанная account key.
- Device manifest: список активных устройств, эпоха, подписи, статус отзыва.
- Контакт проверяется через QR/SAS fingerprint или доверенный ранее канал; смена ключа всегда видима и требует явного подтверждения.
- Key transparency: append-only журнал объявлений/отзывов ключей с независимыми witness-проверками; до внедрения transparency UI показывает «ключ не подтверждён журналом», не притворяется verified.
- Потеря устройства: отзыв device key не должен требовать смены account identity.

### B. Session & E2EE
- 1:1: PQXDH (или актуальный стандартизованный преемник) для установления сессии, Double Ratchet для каждого device-to-device канала.
- Группы: MLS epoch/group state; добавление/удаление участника меняет эпоху. Удалённый участник не получает ключи будущих эпох.
- Каждый device — отдельный криптографический адресат. Нельзя шифровать «на пользователя» одной общей копией ключа.
- Envelope подписывается/аутентифицируется согласно выбранному протоколу; sender/device binding проверяется до отображения.
- История синхронизируется только зашифрованными пакетами/ключами, переданными действующим устройствам по E2EE. Никакого plaintext backup на сервере.
- Вложения: случайный content key на объект, AEAD-шифрование локально, ключ и метаданные — внутри E2EE-сообщения; сервер хранит только ciphertext.
- WebRTC DTLS/SRTP защищает транспорт, но НЕ заменяет E2EE сообщений/сигналинга: сервер сигналинга всё равно считается недоверенным.

### C. SUCP Envelope (логический контракт)
Каждый event содержит:
- protocol = "sucp", version = 1;
- conversation_id, event_id (128+ бит случайности), sender_account, sender_device;
- recipient scope (device/account/group), epoch/session reference;
- event_type, created_at, expires_at (optional), content_type;
- ciphertext + nonce + crypto suite identifier;
- delivery metadata отдельно от зашифрованного payload.
Правила:
- сериализация детерминирована (RFC 8785 JCS либо canonical CBOR после выбора и фиксации профиля);
- event_id — ключ дедупликации; повторная передача того же ciphertext безопасна;
- sequence/ack хранятся по conversation/device, пропуски запрашиваются диапазонами;
- неизвестная обязательная версия/алгоритм отклоняется fail-closed; необязательные capability игнорируются;
- timestamps не являются доказательством порядка: порядок задаётся ratchet/MLS state и серверным cursor как транспортной подсказкой.

### D. Delivery & Store-and-forward
- Сервер хранит только opaque ciphertext envelopes и routing metadata минимального объёма.
- Клиент шифрует до постановки в очередь; офлайн-очередь на сервере не имеет ключей.
- Клиентский outbox хранится в IndexedDB (web) / защищённом системном хранилище (native), имеет состояния queued → sent-to-relay → delivered-to-device → read (последние два только при явном протоколе receipt).
- Exactly-once сеть не обещает. Реализуется at-least-once transport + idempotent event_id + дедупликация, что даёт exactly-once effect на UI.
- ACK означает только конкретный этап; UI не смешивает «принято сервером», «доставлено устройству» и «прочитано».

### E. Connectivity & Recovery
Приоритеты:
1. Прямой WebRTC ICE path (host/srflx/prflx).
2. TURN relay, если прямой путь не поднялся или деградировал.
3. Сохранённый WebSocket/TLS relay для сообщений и сигналинга.
4. Повторные relay endpoints с backoff/jitter и ограничением попыток.
- ICE disconnected: короткий grace period; failed: ICE restart с новой negotiation generation.
- Переключение direct ↔ relay не меняет conversation_id, event_id, E2EE session или payload.
- Сигналинг содержит только подписанные/аутентифицированные opaque negotiation records; сервер не может внедрить чужой fingerprint.
- Не обещать P2P при CGNAT/symmetric NAT/enterprise firewall. Гарантировать понятный fallback через relay, если он доступен.
- TURN credentials — короткоживущие, выданные backend; shared secret никогда не отправляется клиенту.
- Для критических сообщений — доставка через store-and-forward даже если звонок оборвался.

### F. Human Access & Capability negotiation
Клиент объявляет capabilities, а не бренд: media codecs, WebRTC, WebCrypto suites, background execution, local storage, notifications, accessibility output/input, offline model availability.
- Safari/Edge/Chrome/Firefox — только тестовые среды. Отдельно проверяются iOS Safari, iOS installed web app, Android Chrome/WebView, Android Firefox, Windows Edge/Firefox/Chrome, macOS Safari/Firefox/Chrome, Linux Firefox/Chromium.
- UI показывает доступные человеку каналы и честно объясняет недоступные функции.
- Семантическое сообщение отделено от представления: одна запись может отображаться текстом, озвучиваться, показываться субтитрами или пиктограммой. Автоматический перевод/пересказ не подменяет оригинал и помечается как производное представление.
- PWA/веб не может обещать одинаковую работу фонового аудио, push, Bluetooth или vibration на всех ОС. Для этих возможностей предусмотрен native adapter; базовые сообщения остаются доступны через web.

## 4. Безопасность и модель угроз

Защищаем: содержание, вложения, подлинность устройств, целостность/порядок сессии, forward secrecy, post-compromise recovery (если suite это обеспечивает), replay, downgrade, подмену устройства и повторную доставку.

Не обещаем скрыть от relay: IP-адреса, время/объём/частоту трафика, факт общения и приблизительный граф связей. Это traffic-analysis metadata.

Обязательные меры:
- TLS для всех сетевых endpoints; HSTS на production.
- Origin/CSRF защита, проверка WebSocket Origin, rate limits, payload limits, schema validation.
- Device revocation и смена ключа с предупреждением.
- QR/SAS verification, защита от silent key substitution.
- Secure storage: non-extractable WebCrypto keys там, где поддерживается; системный keystore/keychain в native; понятный recovery/export с шифрованием.
- CSP без unsafe-eval; dependency pinning, SBOM, OSV audit, reproducible builds.
- Независимый криптоаудит до заявления «проверено безопасно».

## 5. Важные ограничения текущего репозитория

Проверка GitHub main обнаружила несколько поколений:
- SINGULYAR-LINK-0.5.3 — сервер/клиент, который ранее подключался к Render.
- SINGULYAR-LINK-0.7.0 — отдельное, более новое поколение с мостами SMS/SIP, доступностью, переводом и каталогом платформ.
- SINGULYAR-LINK-0.7.1 — genesis/ledger слой, не замена E2EE транспорта.

Наличие README или теста не доказывает production readiness. В 0.7.0 server config исторически отдаёт ICE servers, а сообщения/история в server hub представлены как обычные объекты. До E2EE-интеграции нельзя утверждать, что сервер не видит plaintext. WebRTC DTLS не закрывает эту дыру для серверной истории и сигналинга.

Не переносить прежний прототипный ECDH P-256 + AES-GCM helper в production без протокола аутентификации, ротации ключей, anti-replay, multi-device и проверенных тестовых векторов.

## 6. План внедрения и критерии выхода

### Gate 0 — baseline
- Выбрать единое активное поколение кода; не развивать одновременно 0.5.3 и 0.7.0 без явного плана миграции.
- CI: unit, integration, browser E2E, dependency/security scan, build artifact.
- Удалённый тест Render отдельно от локального теста.

### Gate 1 — wire protocol
- Опубликовать schema и canonical test vectors.
- Совместимость двух независимых реализаций envelope parser.
- Fuzz malformed/oversized/unknown-version events.
- Idempotency, ack semantics, cursor gaps, reconnect/resume.

### Gate 2 — identity
- Account/device keys, signed device manifest, QR/SAS verification, device revocation.
- Tests: wrong signer, revoked device, key substitution, stale manifest, replay.

### Gate 3 — E2EE
- Интегрировать поддерживаемую библиотеку Signal-compatible для 1:1 и MLS для групп.
- Серверные тесты доказывают, что хранилище и логи содержат только ciphertext.
- Tests: tampering, replay, out-of-order, duplicate, offline prekey, device add/remove, history sharing, epoch change.

### Gate 4 — resilient delivery
- Fault injection: disconnect relay, terminate WS, network offline/online, address change, tab suspend/resume, server restart.
- Проверить отсутствие потери подтверждённых event_id и отсутствие повторов в UI.
- TURN coturn integration test на реальном relay; проверка UDP и TLS/TCP.

### Gate 5 — platform conformance
- Capability matrix по ОС/устройствам/браузерным оболочкам.
- Playwright покрывает Chromium/Firefox/WebKit, но не заменяет iOS Safari/Android WebView physical-device tests.
- Автотесты с throttling/packet loss/latency и сценарии permission denial.

### Gate 6 — release
- Threat model review, независимый cryptographic review, privacy review.
- Подписанные релизные артефакты, SBOM, миграция данных и rollback.
- Никаких заявлений «универсально/безопасно», пока не закрыты соответствующие gates.

## 7. Практические мировые основания

- IETF RFC 9420 — Messaging Layer Security: https://www.rfc-editor.org/rfc/rfc9420.html
- IETF RFC 9750 — MLS Architecture: https://www.rfc-editor.org/rfc/rfc9750.html
- Signal PQXDH: https://signal.org/docs/specifications/pqxdh/
- Signal Double Ratchet (revision 4, 2025-11-04): https://signal.org/docs/specifications/doubleratchet/
- Signal Sesame: https://signal.org/docs/specifications/sesame/
- WebRTC Security Architecture, RFC 8827: https://www.rfc-editor.org/rfc/rfc8827.html
- libp2p hole punching: https://libp2p.io/docs/hole-punching/
- libp2p Circuit Relay v2: https://libp2p.io/docs/circuit-relay/
- Web Platform compatibility data: https://web-platform-tests.org/ and https://wpt.fyi/

## 8. Уникальность SUCP — проверяемая гипотеза

Уникальная часть — не новый шифр и не попытка заменить WebRTC/MLS/Signal. Это единая, транспортно-независимая модель: человек и его устройства сохраняют одну проверяемую идентичность; событие создаётся и шифруется один раз логически; доставка может менять прямой/релейный путь; адресат получает адаптированное представление; подтверждения показывают реальный этап доставки. Эта гипотеза считается подтверждённой только после независимой реализации протокола и межплатформенных conformance tests.
