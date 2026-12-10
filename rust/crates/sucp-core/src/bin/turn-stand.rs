// Локальный TURN-стенд оператора: та же схема кред, что и у LINK control-plane
// (coturn REST API: username = unix expiry, credential = base64(HMAC-SHA1(secret, username))),
// но без внешней инфраструктуры. Используется e2e-испытанием relay-only ICE policy:
// обе стороны обязаны собрать только relay-кандидаты и провести медиа/данные через стенд.
// Запуск: SUCP_TURN_SECRET=... target/debug/turn-stand
use std::net::IpAddr;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use hmac::{Hmac, Mac};
use sha1::Sha1;
use tokio::net::UdpSocket;
use turn::auth::AuthHandler;
use turn::relay::relay_range::RelayAddressGeneratorRanges;
use turn::server::config::{ConnConfig, ServerConfig};
use turn::server::Server;
use turn::Error;
use util::vnet::net::Net;

struct CoturnRestAuth {
    secret: String,
}

// Схема coturn REST + долгосрочный механизм TURN: клиент получает пароль
// password = base64(HMAC-SHA1(secret, username)) и подписывает MESSAGE-INTEGRITY
// ключом MD5(user:realm:password). Стенд восстанавливает пароль из секрета и
// username и возвращает ровно тот ключ, которым подписал клиент.
impl AuthHandler for CoturnRestAuth {
    fn auth_handle(
        &self,
        username: &str,
        realm: &str,
        _src_addr: std::net::SocketAddr,
    ) -> Result<Vec<u8>, Error> {
        eprintln!("AUTH username={username:?} realm={realm:?}");
        type HmacSha1 = Hmac<Sha1>;
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut mac = HmacSha1::new_from_slice(self.secret.as_bytes())
            .map_err(|_| Error::Other("HMAC accepts any key length".into()))?;
        mac.update(username.as_bytes());
        let credential = STANDARD.encode(mac.finalize().into_bytes());
        let key = turn::auth::generate_auth_key(username, realm, &credential);
        eprintln!("AUTH key len={}", key.len());
        Ok(key)
    }
}

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port: u16 = std::env::var("SUCP_TURN_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3478);
    let secret = std::env::var("SUCP_TURN_SECRET").expect("SUCP_TURN_SECRET required");
    let realm = std::env::var("SUCP_TURN_REALM").unwrap_or_else(|_| "sucp.lab".to_owned());

    let conn = Arc::new(UdpSocket::bind(("127.0.0.1", port)).await?);
    let server = Server::new(ServerConfig {
        conn_configs: vec![ConnConfig {
            conn,
            relay_addr_generator: Box::new(RelayAddressGeneratorRanges {
                relay_address: IpAddr::from_str("127.0.0.1")?,
                address: "127.0.0.1".to_owned(),
                min_port: 49170,
                max_port: 49200,
                max_retries: 10,
                net: Arc::new(Net::new(None)),
            }),
        }],
        realm,
        auth_handler: Arc::new(CoturnRestAuth { secret }),
        channel_bind_timeout: Duration::from_secs(10),
        alloc_close_notify: None,
    })
    .await?;
    eprintln!("TURN_STAND_READY port={port}");
    // Server::new запускает read_loop на каждый conn_config в фоне — держим рантайм.
    tokio::signal::ctrl_c().await?;
    Ok(())
}
