//! WP03: live signaling transport gate for LINK/SUCP peers.
//!
//! Enforces, at the socket level, exactly what the WP03 acceptance requires:
//! - a live WSS handshake succeeds only with a certificate that chains to a
//!   trusted root AND matches the host name (rustls full validation);
//! - self-signed, expired and wrong-host certificates are refused before any
//!   SUCP byte crosses the wire;
//! - TCP connect and TLS+WS handshakes are bounded by explicit timeouts so a
//!   dead peer cannot stall the loop forever;
//! - an operator-supplied private CA (`SUCP_TLS_CA`) can be appended to the
//!   platform roots for private deployments — validation itself is never
//!   weakened, only the trust anchor set is extended.
//!
//! tungstenite 0.24 enables rustls without any crypto provider, so the ring
//! provider is selected here explicitly and this module always hands
//! tungstenite its own fully-built `ClientConfig` (`Connector::Rustls`),
//! never letting tungstenite construct a default one.
#[cfg(test)]
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use rustls::pki_types::{CertificateDer, ServerName};
#[cfg(test)]
use rustls::pki_types::PrivateKeyDer;
use rustls::{ClientConfig, RootCertStore};
#[cfg(test)]
use rustls::{ServerConfig, StreamOwned};
#[cfg(test)]
use sha1::{Digest, Sha1};
#[cfg(test)]
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(test)]
use std::net::TcpListener;
use std::net::{TcpStream, ToSocketAddrs};
#[cfg(test)]
use std::sync::{atomic::{AtomicBool, Ordering as AtomicOrdering}};
use std::sync::Arc;
use std::time::Duration;
use tungstenite::client::uri_mode;
use tungstenite::handshake::client::Response as WsResponse;
use tungstenite::stream::{MaybeTlsStream, Mode};
use tungstenite::{client_tls_with_config, Connector, Error as WsError, HandshakeError, WebSocket};

#[cfg(test)]
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Everything that can go wrong before a signaling session exists.
#[derive(Debug)]
pub enum SignalingError {
    /// URL is structurally unusable (bad scheme, missing host, non-wss while
    /// `require_wss` is set).
    InvalidUrl(&'static str),
    /// No TCP endpoint accepted within `connect_timeout`.
    ConnectTimeout(String),
    /// TCP accepted but the TLS+WS handshake did not complete within
    /// `handshake_timeout`.
    HandshakeTimeout,
    /// TLS gate refused the peer certificate (untrusted chain, expired,
    /// wrong host, malformed config).
    TlsRejected(String),
    /// Any other transport/handshake failure.
    Protocol(String),
}

impl std::fmt::Display for SignalingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidUrl(reason) => write!(f, "invalid signaling URL: {reason}"),
            Self::ConnectTimeout(detail) => write!(f, "connect timeout: {detail}"),
            Self::HandshakeTimeout => write!(f, "signaling handshake timeout"),
            Self::TlsRejected(detail) => write!(f, "TLS certificate rejected: {detail}"),
            Self::Protocol(detail) => write!(f, "signaling protocol failure: {detail}"),
        }
    }
}
impl std::error::Error for SignalingError {}

/// True when the error is exactly a TLS certificate gate refusal
/// (untrusted chain, expired leaf, hostname mismatch). The WP03 negative
/// tests match on this, not on message text.
pub fn is_tls_rejection(error: &WsError) -> bool {
    match error {
        WsError::Tls(_) => true,
        WsError::Io(io) => {
            // rustls surfaces validation failures as InvalidData IO errors
            // during the lazy handshake ("invalid peer certificate: ...",
            // "invalid certificate: NotValidForName", ...). Those must
            // classify as TLS rejections, not as generic transport noise.
            io.kind() == std::io::ErrorKind::InvalidData || {
                let text = io.to_string();
                text.contains("certificate")
                    || text.contains("NotValidForName")
                    || text.contains("UnknownIssuer")
                    || text.contains("Expired")
                    || text.contains("tls")
                    || text.contains("TLS")
                    || text.contains("alert")
            }
        }
        _ => false,
    }
}

/// Options for [`connect_signaling`].
#[derive(Debug, Clone)]
pub struct SignalingOptions {
    /// Bound for the TCP connect phase per address.
    pub connect_timeout: Duration,
    /// Bound for the whole TLS+WebSocket handshake (applied as socket
    /// read/write deadlines).
    pub handshake_timeout: Duration,
    /// Refuse `ws://` outright (production posture; `SUCP_REQUIRE_WSS`).
    pub require_wss: bool,
    /// Optional PEM bytes of a private CA appended to the platform roots.
    /// Validation is never disabled — this only extends the trust anchor set.
    pub extra_ca_pem: Option<Vec<u8>>,
}

impl Default for SignalingOptions {
    fn default() -> Self {
        Self {
            connect_timeout: Duration::from_secs(10),
            handshake_timeout: Duration::from_secs(10),
            require_wss: false,
            extra_ca_pem: None,
        }
    }
}

/// Validate a signaling URL the way the native peer must: only `ws://`/`wss://`,
/// non-empty host, and `wss://` mandatory when `require_wss` is set.
pub fn validate_signaling_url(url: &str, require_wss: bool) -> Result<(), SignalingError> {
    let uri: tungstenite::http::Uri = url
        .parse()
        .map_err(|_| SignalingError::InvalidUrl("not a parseable URI"))?;
    let scheme = uri.scheme_str().ok_or(SignalingError::InvalidUrl("missing scheme"))?;
    match scheme {
        "ws" if require_wss => {
            return Err(SignalingError::InvalidUrl(
                "SUCP_REQUIRE_WSS is enabled; signaling URL must use wss://",
            ))
        }
        "ws" | "wss" => {}
        _ => return Err(SignalingError::InvalidUrl("scheme must be ws:// or wss://")),
    }
    match uri.host() {
        Some(host) if !host.trim().is_empty() => Ok(()),
        _ => Err(SignalingError::InvalidUrl("missing host")),
    }
}

fn client_config(extra_ca_pem: Option<&[u8]>) -> Result<ClientConfig, SignalingError> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(pem) = extra_ca_pem {
        let mut reader = std::io::Cursor::new(pem);
        let parsed: Vec<CertificateDer<'_>> = rustls_pemfile::certs(&mut reader)
            .collect::<Result<_, _>>()
            .map_err(|error| SignalingError::TlsRejected(format!("private CA unreadable: {error}")))?;
        if parsed.is_empty() {
            return Err(SignalingError::TlsRejected(
                "private CA PEM contains no certificates".into(),
            ));
        }
        let (added, _ignored) = roots.add_parsable_certificates(parsed);
        if added == 0 {
            return Err(SignalingError::TlsRejected(
                "private CA PEM yielded no usable trust anchors".into(),
            ));
        }
    }
    // ring (not aws-lc): no cmake in the build graph, deterministic CI builds;
    // PQ suites are a documented non-goal for this gate (rustls notes below).
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Ok(ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| SignalingError::TlsRejected(format!("protocol versions: {error}")))?
        .with_root_certificates(roots)
        .with_no_client_auth())
}

/// Open a signaling WebSocket with the full WP03 gate applied.
///
/// Returns the established socket (plain or rustls-wrapped) and the HTTP
/// response of the completed WebSocket handshake.
pub fn connect_signaling(
    url: &str,
    options: &SignalingOptions,
) -> Result<(WebSocket<MaybeTlsStream<TcpStream>>, WsResponse), SignalingError> {
    validate_signaling_url(url, options.require_wss)?;
    let uri: tungstenite::http::Uri = url
        .parse()
        .map_err(|_| SignalingError::InvalidUrl("not a parseable URI"))?;
    let host = uri
        .host()
        .ok_or(SignalingError::InvalidUrl("missing host"))?
        .to_owned();
    let mode = request_mode(&uri)?;
    let port = uri.port_u16().unwrap_or(match mode {
        Mode::Plain => 80,
        Mode::Tls => 443,
    });

    // TCP connect with a hard deadline, trying every resolved address.
    let addrs: Vec<std::net::SocketAddr> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|error| SignalingError::Protocol(format!("DNS resolution failed: {error}")))?
        .collect();
    if addrs.is_empty() {
        return Err(SignalingError::Protocol("DNS resolved to zero addresses".into()));
    }
    let mut last_connect_error = None;
    let mut stream = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, options.connect_timeout) {
            Ok(candidate) => {
                stream = Some(candidate);
                break;
            }
            Err(error) => last_connect_error = Some(format!("{addr}: {error}")),
        }
    }
    let mut stream = stream.ok_or_else(|| {
        SignalingError::ConnectTimeout(
            last_connect_error.unwrap_or_else(|| "no address accepted".into()),
        )
    })?;
    TcpStream::set_nodelay(&mut stream, true)
        .map_err(|error| SignalingError::Protocol(format!("nodelay: {error}")))?;
    // Socket deadlines bound the whole TLS+WS handshake: a stalled peer
    // produces WouldBlock, which the blocking handshake surfaces as
    // Interrupted; we convert that to a typed timeout instead of panicking.
    stream
        .set_read_timeout(Some(options.handshake_timeout))
        .map_err(|error| SignalingError::Protocol(format!("read deadline: {error}")))?;
    stream
        .set_write_timeout(Some(options.handshake_timeout))
        .map_err(|error| SignalingError::Protocol(format!("write deadline: {error}")))?;

    let connector = match mode {
        Mode::Plain => Connector::Plain,
        Mode::Tls => {
            // Hostname is validated by rustls against ServerName below and the
            // chain against the roots; a mismatch aborts before any SUCP byte.
            ServerName::try_from(host.clone())
                .map_err(|_| SignalingError::InvalidUrl("host is not a valid TLS name"))?;
            Connector::Rustls(Arc::new(client_config(options.extra_ca_pem.as_deref())?))
        }
    };

    match client_tls_with_config(url, stream, None, Some(connector)) {
        Ok(pair) => Ok(pair),
        Err(HandshakeError::Failure(error)) => {
            if is_tls_rejection(&error) {
                Err(SignalingError::TlsRejected(error.to_string()))
            } else {
                Err(SignalingError::Protocol(error.to_string()))
            }
        }
        Err(HandshakeError::Interrupted(_)) => Err(SignalingError::HandshakeTimeout),
    }
}

fn request_mode(uri: &tungstenite::http::Uri) -> Result<Mode, SignalingError> {
    uri_mode(uri)
        .map_err(|_| SignalingError::InvalidUrl("scheme must be ws:// or wss://"))
}

/// Minimal single-purpose WebSocket test server used by the TLS gate tests.
/// Accepts TCP, wraps TLS when a certificate is given, answers one WS
/// handshake with a correct `Sec-WebSocket-Accept`, then drains until EOF.
#[cfg(test)]
pub(crate) struct TestWsServer {
    pub port: u16,
    handle: Option<std::thread::JoinHandle<()>>,
    pub shutdown: Arc<AtomicBool>,
}

#[cfg(test)]
pub(crate) struct TestServerCert {
    pub cert_chain_pem: Vec<String>,
    pub key_pem: String,
}

#[cfg(test)]
impl TestWsServer {
    /// Spawn the server; accepts up to `max_connections` clients then exits.
    pub fn spawn(cert: Option<TestServerCert>, max_connections: usize) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind 127.0.0.1:0");
        let port = listener.local_addr().expect("local addr").port();
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_for_thread = shutdown.clone();
        let tls_config = cert.map(|c| server_config(&c));
        let handle = std::thread::spawn(move || {
            let mut served = 0usize;
            while served < max_connections
                && !shutdown_for_thread.load(AtomicOrdering::Relaxed)
            {
                let (socket, _) = match listener.accept() {
                    Ok(pair) => pair,
                    Err(_) => break,
                };
                served += 1;
                let _ = serve_one(socket, tls_config.as_ref());
            }
            drop(listener);
        });
        Self { port, handle: Some(handle), shutdown }
    }

    pub fn url_wss(&self) -> String {
        format!("wss://localhost:{}/ws", self.port)
    }

    pub fn join(&mut self) {
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
impl Drop for TestWsServer {
    fn drop(&mut self) {
        self.shutdown.store(true, AtomicOrdering::Relaxed);
        // Wake the accept loop with a throwaway connection.
        if let Ok(addr) = format!("127.0.0.1:{}", self.port).parse() {
            let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(200));
        }
        self.join();
    }
}

#[cfg(test)]
fn server_config(cert: &TestServerCert) -> ServerConfig {
    let mut certs: Vec<CertificateDer<'_>> = Vec::new();
    for pem in &cert.cert_chain_pem {
        let mut reader = std::io::Cursor::new(pem.as_bytes());
        let parsed = rustls_pemfile::certs(&mut reader)
            .next()
            .expect("test cert PEM parses")
            .expect("test cert parses");
        certs.push(parsed);
    }
    let key: PrivateKeyDer<'_> = {
        let mut reader = std::io::Cursor::new(cert.key_pem.as_bytes().to_vec());
        rustls_pemfile::private_key(&mut reader)
            .expect("test key parses")
            .expect("test key present")
    };
    #[allow(deprecated)]
    ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("protocol versions")
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .expect("server cert/key accepted")
}

#[cfg(test)]
fn serve_one(socket: TcpStream, tls: Option<&ServerConfig>) -> std::io::Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    let _ = socket.set_nodelay(true);
    if let Some(config) = tls {
        let server = rustls::ServerConnection::new(Arc::new(config.clone()))
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
        handshake_one(StreamOwned::new(server, socket))
    } else {
        handshake_one(socket)
    }
}

#[cfg(test)]
fn handshake_one<S: Read + Write>(stream: S) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut request = Vec::new();
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "client closed",
                ))
            }
            Ok(_) if line == "\r\n" || line == "\n" => break,
            Ok(_) => request.extend_from_slice(line.as_bytes()),
            Err(error) => return Err(error),
        }
    }
    let text = String::from_utf8_lossy(&request);
    let key = text
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim().eq_ignore_ascii_case("sec-websocket-key") {
                Some(value.trim().to_owned())
            } else {
                None
            }
        })
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "no WS key"))?;
    let mut hasher = Sha1::new();
    hasher.update(format!("{key}{WS_GUID}").as_bytes());
    let accept = BASE64.encode(hasher.finalize());
    let mut stream = reader.into_inner();
    write!(
        stream,
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    )?;
    stream.flush()?;
    // Drain until the client goes away.
    let mut sink = [0u8; 512];
    loop {
        match stream.read(&mut sink) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    fn pem_time(days_from_now: i64) -> time::OffsetDateTime {
        time::OffsetDateTime::now_utc() + time::Duration::days(days_from_now)
    }

    struct TestCerts {
        ca_pem: String,
        valid_leaf: TestServerCert,
        expired_leaf: TestServerCert,
        wrong_host_leaf: TestServerCert,
        self_signed_leaf: TestServerCert,
    }

    fn signed_leaf(
        dns_name: &str,
        not_before: time::OffsetDateTime,
        not_after: time::OffsetDateTime,
        issuer: Option<(&rcgen::Certificate, &rcgen::KeyPair)>,
    ) -> (TestServerCert, String) {
        let key = rcgen::KeyPair::generate().expect("leaf key");
        let mut params = rcgen::CertificateParams::new(vec![dns_name.to_owned()])
            .expect("leaf params");
        params.is_ca = rcgen::IsCa::NoCa;
        params.not_before = not_before;
        params.not_after = not_after;
        let cert = match issuer {
            Some((ca, ca_key)) => params.signed_by(&key, ca, ca_key).expect("leaf signed"),
            None => params.self_signed(&key).expect("leaf self signed"),
        };
        let pem = cert.pem();
        (TestServerCert { cert_chain_pem: vec![pem.clone()], key_pem: key.serialize_pem() }, pem)
    }

    fn mint_all() -> TestCerts {
        let ca_key = rcgen::KeyPair::generate().expect("ca key");
        let mut ca_params =
            rcgen::CertificateParams::new(Vec::<String>::new()).expect("ca params");
        ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        ca_params.key_usages = vec![
            rcgen::KeyUsagePurpose::KeyCertSign,
            rcgen::KeyUsagePurpose::CrlSign,
        ];
        let ca_cert = ca_params.self_signed(&ca_key).expect("ca cert");

        let (valid_leaf, _) = signed_leaf(
            "localhost",
            pem_time(-1),
            pem_time(14),
            Some((&ca_cert, &ca_key)),
        );
        let (expired_leaf, _) = signed_leaf(
            "localhost",
            pem_time(-30),
            pem_time(-5),
            Some((&ca_cert, &ca_key)),
        );
        let (wrong_host_leaf, _) = signed_leaf(
            "other.host",
            pem_time(-1),
            pem_time(14),
            Some((&ca_cert, &ca_key)),
        );
        let (self_signed_leaf, _) = signed_leaf("localhost", pem_time(-1), pem_time(14), None);

        TestCerts {
            ca_pem: ca_cert.pem(),
            valid_leaf,
            expired_leaf,
            wrong_host_leaf,
            self_signed_leaf,
        }
    }

    fn connect(url: &str, ca_pem: Option<&str>) -> Result<WsResponse, SignalingError> {
        let options = SignalingOptions {
            connect_timeout: Duration::from_secs(3),
            handshake_timeout: Duration::from_secs(3),
            require_wss: false,
            extra_ca_pem: ca_pem.map(|pem| pem.as_bytes().to_vec()),
        };
        connect_signaling(url, &options).map(|(_, response)| response)
    }

    #[test]
    fn url_validation_matrix() {
        assert!(validate_signaling_url("wss://host.example/ws", true).is_ok());
        assert!(validate_signaling_url("ws://host.example/ws", false).is_ok());
        assert!(validate_signaling_url("ws://host.example/ws", true).is_err());
        assert!(validate_signaling_url("http://host.example/ws", false).is_err());
        assert!(validate_signaling_url("wss:///ws", false).is_err());
        assert!(validate_signaling_url("not a url", false).is_err());
    }

    #[test]
    fn live_wss_handshake_passes_with_valid_certificate() {
        let certs = mint_all();
        let server = TestWsServer::spawn(Some(certs.valid_leaf), 4);
        let response = connect(&server.url_wss(), Some(&certs.ca_pem))
            .expect("valid cert + trusted CA must complete the handshake");
        assert_eq!(response.status(), 101);
        // A second connection proves the gate is repeatable, not a fluke.
        let response = connect(&server.url_wss(), Some(&certs.ca_pem))
            .expect("second handshake also passes");
        assert_eq!(response.status(), 101);
        server.shutdown.store(true, Ordering::Relaxed);
    }

    #[test]
    fn tls_gate_refuses_self_signed_certificate() {
        let certs = mint_all();
        let server = TestWsServer::spawn(Some(certs.self_signed_leaf), 4);
        // No private CA: the self-signed leaf chains to nothing the client trusts.
        let error = connect(&server.url_wss(), None).expect_err("untrusted cert must be refused");
        match error {
            SignalingError::TlsRejected(_) => {}
            other => panic!("expected TLS rejection, got: {other}"),
        }
        server.shutdown.store(true, Ordering::Relaxed);
    }

    #[test]
    fn tls_gate_refuses_expired_certificate() {
        let certs = mint_all();
        let server = TestWsServer::spawn(Some(certs.expired_leaf), 4);
        // Even with the issuing CA trusted, an expired leaf must be refused.
        let error = connect(&server.url_wss(), Some(&certs.ca_pem))
            .expect_err("expired cert must be refused");
        match error {
            SignalingError::TlsRejected(_) => {}
            other => panic!("expected TLS rejection, got: {other}"),
        }
        server.shutdown.store(true, Ordering::Relaxed);
    }

    #[test]
    fn tls_gate_refuses_wrong_host_certificate() {
        let certs = mint_all();
        let server = TestWsServer::spawn(Some(certs.wrong_host_leaf), 4);
        // Chain is valid and trusted, but the certificate was issued for
        // other.host while we connect to localhost: hostname gate must fire.
        let error = connect(&server.url_wss(), Some(&certs.ca_pem))
            .expect_err("wrong-host cert must be refused");
        match error {
            SignalingError::TlsRejected(_) => {}
            other => panic!("expected TLS rejection, got: {other}"),
        }
        server.shutdown.store(true, Ordering::Relaxed);
    }

    #[test]
    fn handshake_is_bounded_by_timeout() {
        // Accepts TCP but never speaks: the handshake must fail with the
        // typed timeout, not hang forever.
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                // Hold the socket open without reading or writing anything.
                std::thread::sleep(Duration::from_secs(5));
                drop(stream);
            }
        });
        let options = SignalingOptions {
            connect_timeout: Duration::from_secs(2),
            handshake_timeout: Duration::from_millis(400),
            require_wss: false,
            extra_ca_pem: None,
        };
        let error = connect_signaling(&format!("ws://localhost:{port}/ws"), &options)
            .expect_err("silent peer must time out");
        match error {
            SignalingError::HandshakeTimeout => {}
            other => panic!("expected handshake timeout, got: {other}"),
        }
    }

    #[test]
    fn dead_endpoint_fails_fast_within_deadline() {
        let options = SignalingOptions {
            connect_timeout: Duration::from_millis(300),
            handshake_timeout: Duration::from_secs(1),
            require_wss: false,
            extra_ca_pem: None,
        };
        // Port 9 (discard) on loopback: nothing accepts TCP here.
        let error = connect_signaling("ws://127.0.0.1:9/ws", &options)
            .expect_err("dead endpoint must fail");
        assert!(matches!(
            error,
            SignalingError::ConnectTimeout(_) | SignalingError::Protocol(_)
        ));
    }
}
