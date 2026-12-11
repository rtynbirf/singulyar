# WP03 TLS-фикстуры (не секреты)

Только для тестов `tests/sucp-wss-tls.e2e.mjs`. Это НЕ деплой-креденшалы:
локальные тестовые удостоверения для `localhost` / `other.host` в изолированном
контуре WP03. Ключи лежат здесь сознательно — сертификаты непубличного
назначения, за пределами тестов не используются.

| Файл | Роль в приёмке |
|---|---|
| `ca-cert.pem` / `ca-key.pem` | тестовый корневой CA (10 лет); якорь доверия клиента |
| `valid-cert.pem` / `valid-key.pem` | валидный лист для `localhost` от CA — живой WSS-handshake проходит |
| `expired-cert.pem` / `expired-key.pem` | лист с датами 2025-11-01…2025-11-05 (всегда просрочен) — негатив №2 |
| `wrong-host-cert.pem` / `wrong-host-key.pem` | валидный лист для `other.host` — негатив №3 (hostname mismatch) |
| `self-signed-cert.pem` / `self-signed-key.pem` | самоподписанный лист без CA — негатив №1 (недоверенный) |

Перегенерация (OpenSSL ≥ 3.4 из-за `-not_before/-not_after`; проверено на 3.5.9):

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca-key.pem -out ca-cert.pem \
  -days 3650 -subj "/CN=WP03 Test Root CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
openssl req -x509 -newkey rsa:2048 -nodes -keyout self-signed-key.pem -out self-signed-cert.pem \
  -days 3650 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost"
# валидный и wrong-host: openssl req -newkey … | openssl x509 -req -CA ca-cert.pem …
# просроченный: те же шаги + -not_before 20251101000000Z -not_after 20251105000000Z
```

Просроченный лист также независимо покрыт в Rust-тестах (`sucp-core/src/signaling_transport.rs`)
через rcgen — там даты вычисляются от текущих часов, поэтому гейт «expired»
не зависит от фикс-дат этих фикстур.
