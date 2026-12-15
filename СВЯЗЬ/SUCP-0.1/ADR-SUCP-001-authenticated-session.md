# ADR-SUCP-001 — Канонический транскрипт и аутентифицированная сессия

- Статус: ACCEPTED FOR IMPLEMENTATION (экспериментальный протокол; не production approval)
- Дата: 2026-12-09
- Область: SUCP 1:1 session establishment, traffic keys, recovery
- Контекст: LINK 0.7.0 / SUCP-0.1

## Контекст и фактическая база

В текущем исходном коде LINK 0.7.0 используются WebCrypto, долговременные ECDH P-256 ключи, Ed25519 подпись identity/key packages и подпись ciphertext envelopes. Криптографические примитивы эфемерного P-256 handshake уже присутствуют в `public/sucp-crypto.js`, но они не подключены к живому `public/sucp-client.js` send/receive path. Действующий `encryptMessage/decryptMessage` по-прежнему выводит ключ из статического ECDH.

Решение ниже использует существующую фактическую идентичность Ed25519. Не вводим параллельный ECDSA-формат только ради копирования внешнего предложения: смена алгоритма потребует миграции формата ключей и повторного pinning. Долговременный ECDH не участвует в выводе traffic secrets.

## Решения

### 1. Канонизация

Выбирается строгий JSON-профиль, совместимый с моделью RFC 8785 (JCS), для текущих SUCP-структур. Ключи объектов сортируются по UTF-16 code units; массивы сохраняют порядок; числа сериализуются ECMAScript JSON-правилом. Запрещены undefined, функции, bigint, символы, NaN/Infinity, циклические ссылки, sparse arrays и объекты не-JSON типов. В wire-формате разрешены только JSON-значения.

Все подписи, transcript hashes, Finished MACs и AAD вычисляются по одним и тем же каноническим UTF-8 байтам. Любая будущая смена формата требует новой версии протокола и тест-векторов; не допускается тихая смена сериализатора.

### 2. Идентичность и suite

- Долговременный signing identity: Ed25519, как уже реализовано в LINK 0.7.0.
- Session key agreement: эфемерный ECDH P-256, свежая пара на каждую полную сессию.
- KDF: HKDF-SHA-256.
- AEAD: AES-256-GCM с 96-bit nonce и 128-bit tag.
- Поддерживается ровно один suite в первой версии. Никакого автоматического downgrade/fallback на статический ECDH.
- Подписывается полный transcript: protocol/version, suite, conversation/device context, оба nonce, оба ephemeral public key, роли и все поля Offer/Answer.

### 3. Полный handshake

1. HELLO: версия, список допустимых suites (пока один), ephemeral public key A, nonce A (32 случайных байта), session ID, контекст.
2. HELLO_ACK: выбранный suite, ephemeral public key B, nonce B (32 случайных байта), ссылка на HELLO/session ID.
3. AUTH_A: Ed25519 подпись канонического полного transcript с ролью A.
4. AUTH_B: Ed25519 подпись того же transcript с ролью B.
5. FIN_A / FIN_B: HMAC-SHA-256 с отдельным ключом подтверждения, domain-separated метками роли и transcript hash. Ни одна сторона не активирует сессию до проверки подписи и Finished другой стороны.

Идентичности сверяются с уже закреплёнными/pinned signing keys. Подписанный пакет сам по себе не делает ключ доверенным. Первичное доверие требует независимого сравнения fingerprint/SAS пользователями либо другого уже принятого механизма доверия.

Handshake state machine строго одноразовый: незавершённый или прерванный transcript уничтожается; сообщения от старой сессии, неправильной роли, повторного session ID или несоответствующего контекста отклоняются.

### 4. Traffic keys, sequence и replay

HKDF выдаёт раздельные ключи и nonce bases для A→B и B→A, плюс resumption master и key-update secret. Ключи направлений никогда не совпадают.

Каждый зашифрованный record содержит session ID, epoch, direction, sequence number, event ID и ciphertext. Nonce строится из уникального для направления/эпохи 96-bit base с XOR-наложением 64-bit sequence. Sequence монотонен и не сбрасывается внутри epoch. Приёмник проверяет session/epoch/direction и replay window ДО помещения события в журнал; дубликаты и слишком старые sequence отбрасываются. AEAD AAD включает канонические routing/sequence metadata.

Не допускается повторное использование nonce при одном traffic key. При исчерпании счётчика или потере состояния — новая сессия, не угадывание счётчика.

### 5. Key update и Forward Secrecy

Key update создаёт новую эфемерную P-256 пару и аутентифицирует переход текущим update secret. Новый epoch выводится через HKDF с новым ECDH shared secret и transcript update. Старый epoch закрывается после подтверждения перехода обеими сторонами; ограниченное окно старого epoch допускается только для уже отправленных пакетов с однозначным sequence и коротким лимитом.

Триггеры (10 минут или 1 MiB на направление) являются начальными эксплуатационными параметрами и должны быть конфигурируемы в тестах. После подтверждённого перехода ссылки на старые CryptoKey удаляются из состояния приложения; браузер не гарантирует детерминированное zeroization памяти. Forward Secrecy заявляется только после доказательства, что живой send/receive path использует эфемерные traffic keys и старые ключи не позволяют расшифровать новую эпоху.

### 6. Resumption и восстановление

Resumption — только PSK-DHE: свежий ephemeral ECDH обязателен при каждом возобновлении. Ticket содержит случайный ticket ID, защищённый PSK reference, epoch, expiry (не более 24 часов), ожидаемые sequence/cursor и идентификаторы устройств. Ticket одноразовый; сервер хранит использованные ticket IDs до expiry. Клиент хранит секрет тикета локально в IndexedDB; сервер видит только opaque ticket/authenticator и не получает plaintext или PSK.

При коротком сетевом jitter сначала пытаемся сохранить существующий DataChannel/ICE transport без лишнего handshake. При закрытии канала выполняется ICE restart/reconnect; затем PSK-DHE resumption. Просроченный, повторный ticket, несовпадение counters/epoch или повреждённое состояние приводит к полному handshake. Незавершённый AUTH не возобновляется.

Доставка после reconnect опирается на устойчивый event ID, relay cursor, локальную outbox и идемпотентный ACK. Сообщение считается доставленным только после подтверждения получателя; relay dedup и клиентский dedup должны иметь общий event ID, но replay защиты уровня record не заменяют.

## Последствия

- Первичный handshake дороже статического ECDH, зато session keys привязаны к pinned identities и свежему transcript.
- В первой версии нет negotiation выбора нескольких suites: это намеренное упрощение против downgrade.
- Потеря ключевого/sequence состояния требует полного handshake.
- Resumption tickets требуют устойчивого серверного single-use registry; текущая in-memory/JSON snapshot relay реализация сама по себе не является production-grade ticket store.
- WebRTC и Relay — транспорты одного и того же зашифрованного record; смена транспорта не меняет session keys, event IDs или sequence semantics.

## Обязательные gates до заявления о защищённой связи

- Побайтовое равенство transcript hash на обоих узлах.
- FIN mutation test: отключение проверки FIN должно ломать тест.
- MITM замена ephemeral keys должна быть отклонена.
- Replay одного AUTH, record, ticket и sequence должен быть отклонён.
- Невалидная кривая/ключ, downgrade, неправильная роль и неправильный context должны fail closed.
- ROT-02: record новой эпохи не расшифровывается старым traffic key.
- Resumption single-use, expiry, interrupted AUTH, counter mismatch и цикл обрывов ×5.
- Playwright: два изолированных browser contexts, локальный LINK relay, реальный RTCPeerConnection/DataChannel, offline/online через CDP, ноль потерь/дубликатов в журнале.
- Три повторных CI прогона без flaky failures и независимый криптографический review.

До закрытия этих gates статус остаётся EXPERIMENTAL / NOT AUDITED.