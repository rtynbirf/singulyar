//! Native WebRTC DataChannel transport primitive.
//! Exchange SDP and trickled ICE JSON over authenticated LINK signaling;
//! SUCP ciphertext bytes, not plaintext, are carried by this channel.
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, Mutex};
use webrtc::{
    api::APIBuilder,
    data_channel::{data_channel_message::DataChannelMessage, data_channel_state::RTCDataChannelState, RTCDataChannel},
    ice_transport::{
        ice_candidate::RTCIceCandidateInit,
        ice_credential_type::RTCIceCredentialType,
        ice_server::RTCIceServer,
    },
    peer_connection::{
        configuration::RTCConfiguration, peer_connection_state::RTCPeerConnectionState,
        policy::ice_transport_policy::RTCIceTransportPolicy,
        sdp::session_description::RTCSessionDescription,
        RTCPeerConnection,
    },
};

#[derive(Debug)]
pub enum WebRtcEvent {
    IceCandidate(RTCIceCandidateInit),
    DataChannelOpen,
    Data(Vec<u8>),
    DataChannelClosed,
    IceConnectionState(String),
    PeerConnectionState(String),
    IceGatheringState(String),
}

pub struct WebRtcDataChannel {
    peer: Arc<RTCPeerConnection>,
    channel: Arc<Mutex<Option<Arc<RTCDataChannel>>>>,
    events: mpsc::UnboundedReceiver<WebRtcEvent>,
    event_tx: mpsc::UnboundedSender<WebRtcEvent>,
}

impl WebRtcDataChannel {
    /// Build ICE configuration from runtime environment. TURN credentials are
    /// short-lived control-plane inputs and must never enter the durable journal.
    /// SUCP_ICE_URLS accepts comma-separated stun:/turn: URLs; TURN credentials
    /// are supplied separately so deployment secret rotation needs no rebuild.
    fn ice_servers_from_config(urls: Vec<String>, username: &str, credential: &str) -> Vec<RTCIceServer> {
        urls.into_iter().map(|url| {
            let is_turn = url.starts_with("turn:") || url.starts_with("turns:");
            RTCIceServer {
                urls: vec![url],
                username: if is_turn { username.to_owned() } else { String::new() },
                credential: if is_turn { credential.to_owned() } else { String::new() },
                credential_type: if is_turn { RTCIceCredentialType::Password } else { RTCIceCredentialType::Unspecified },
                ..Default::default()
            }
        }).collect()
    }

    pub fn ice_servers_from_env() -> Vec<RTCIceServer> {
        Self::ice_servers_from_env_at(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0))
    }

    /// WP03: TURN credential lifecycle aware ICE configuration.
    ///
    /// When `SUCP_TURN_SECRET` is set, ephemeral coturn REST credentials are
    /// derived for the configured TTL (`SUCP_TURN_TTL_MS`, default 5 minutes)
    /// and verified against `SUCP_TURN_NOW_MS` (a test/deployment clock
    /// override, default: wall clock). Expired or malformed credentials are
    /// refused — the peer never assembles ICE servers from stale secrets.
    /// Static `SUCP_TURN_USERNAME`/`SUCP_TURN_CREDENTIAL` remain supported
    /// for deployments without a shared secret.
    pub fn ice_servers_from_env_at(now_ms: u64) -> Vec<RTCIceServer> {
        let urls = std::env::var("SUCP_ICE_URLS")
            .ok()
            .map(|value| value.split(',').map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned).collect::<Vec<_>>())
            .filter(|urls| !urls.is_empty())
            .unwrap_or_else(|| vec!["stun:stun.l.google.com:19302".to_owned()]);
        let now_override = std::env::var("SUCP_TURN_NOW_MS").ok()
            .and_then(|value| value.trim().parse::<u64>().ok());
        let now_ms = now_override.unwrap_or(now_ms);
        let (username, credential) = match std::env::var("SUCP_TURN_SECRET") {
            Ok(secret) if !secret.trim().is_empty() => {
                let ttl_ms = std::env::var("SUCP_TURN_TTL_MS").ok()
                    .and_then(|value| value.trim().parse::<u64>().ok())
                    .unwrap_or(crate::turn::TURN_TTL_MIN_MS.max(300_000));
                match crate::turn::issue_turn_credentials(secret.trim(), now_ms, ttl_ms) {
                    Ok(creds) => (creds.username, creds.credential),
                    Err(error) => {
                        eprintln!("sucp: TURN credential issuance refused ({error}); no TURN credentials installed");
                        (String::new(), String::new())
                    }
                }
            }
            _ => (
                std::env::var("SUCP_TURN_USERNAME").unwrap_or_default(),
                std::env::var("SUCP_TURN_CREDENTIAL").unwrap_or_default(),
            ),
        };
        Self::ice_servers_from_config(urls, &username, &credential)
    }

    pub async fn new() -> Result<Self, webrtc::Error> {
        Self::new_with_ice_servers(Self::ice_servers_from_env()).await
    }

    /// Construct a native peer with deployment-provided STUN/TURN servers.
    /// TURN credentials should be short-lived and supplied by the authenticated
    /// signaling/control plane; they are never persisted in the delivery journal.
    pub async fn new_with_ice_servers(ice_servers: Vec<RTCIceServer>) -> Result<Self, webrtc::Error> {
        let api = APIBuilder::new().build();
        let ice_transport_policy = match std::env::var("SUCP_ICE_POLICY").as_deref() {
            Ok("relay") => RTCIceTransportPolicy::Relay,
            Ok("all") => RTCIceTransportPolicy::All,
            _ => RTCIceTransportPolicy::Unspecified,
        };
        let peer = Arc::new(api.new_peer_connection(RTCConfiguration {
            ice_servers,
            ice_transport_policy,
            ..Default::default()
        }).await?);
        let (tx, rx) = mpsc::unbounded_channel();
        let candidate_tx = tx.clone();
        peer.on_ice_candidate(Box::new(move |candidate| {
            let tx = candidate_tx.clone();
            Box::pin(async move {
                if let Some(candidate) = candidate {
                    if let Ok(init) = candidate.to_json() {
                        let _ = tx.send(WebRtcEvent::IceCandidate(init));
                    }
                }
            })
        }));
        let ice_state_tx = tx.clone();
        peer.on_ice_connection_state_change(Box::new(move |state| {
            let tx = ice_state_tx.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::IceConnectionState(format!("{state:?}"))); })
        }));
        let peer_state_tx = tx.clone();
        peer.on_peer_connection_state_change(Box::new(move |state| {
            let tx = peer_state_tx.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::PeerConnectionState(format!("{state:?}"))); })
        }));
        let gathering_tx = tx.clone();
        peer.on_ice_gathering_state_change(Box::new(move |state| {
            let tx = gathering_tx.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::IceGatheringState(format!("{state:?}"))); })
        }));
        let channel_slot = Arc::new(Mutex::new(None));
        let incoming_tx = tx.clone();
        let incoming_slot = channel_slot.clone();
        peer.on_data_channel(Box::new(move |channel| {
            let tx = incoming_tx.clone();
            let slot = incoming_slot.clone();
            Box::pin(async move {
                *slot.lock().await = Some(channel.clone());
                Self::bind_channel(channel, tx);
            })
        }));
        Ok(Self { peer, channel: channel_slot, events: rx, event_tx: tx })
    }

    fn bind_channel(channel: Arc<RTCDataChannel>, tx: mpsc::UnboundedSender<WebRtcEvent>) {
        let opened = tx.clone();
        channel.on_open(Box::new(move || {
            let tx = opened.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::DataChannelOpen); })
        }));
        let messages = tx.clone();
        channel.on_message(Box::new(move |message: DataChannelMessage| {
            let tx = messages.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::Data(message.data.to_vec())); })
        }));
        channel.on_close(Box::new(move || {
            let tx = tx.clone();
            Box::pin(async move { let _ = tx.send(WebRtcEvent::DataChannelClosed); })
        }));
    }

    /// Offerer: create the ordered SUCP DataChannel before creating the SDP offer.
    pub async fn create_offer_channel(&self) -> Result<RTCSessionDescription, webrtc::Error> {
        let channel = self.peer.create_data_channel("sucp", None).await?;
        Self::bind_channel(channel.clone(), self.event_tx.clone());
        *self.channel.lock().await = Some(channel);
        // Register the completion waiter before set_local_description: native
        // peers must not signal an SDP offer that is still missing its gathered
        // relay candidates. Trickle callbacks remain enabled and are still sent
        // over LINK, but the initial offer is independently connectable.
        let mut gathering_complete = self.peer.gathering_complete_promise().await;
        let offer = self.peer.create_offer(None).await?;
        self.peer.set_local_description(offer).await?;
        tokio::time::timeout(std::time::Duration::from_secs(15), gathering_complete.recv())
            .await
            .map_err(|_| webrtc::Error::new("ICE gathering timed out before offer could be signaled".to_string()))?;
        self.peer.local_description().await.ok_or_else(|| webrtc::Error::new("local offer unavailable".to_string()))
    }

    pub async fn accept_offer(
        &self, offer: RTCSessionDescription,
    ) -> Result<RTCSessionDescription, webrtc::Error> {
        self.peer.set_remote_description(offer).await?;
        let answer = self.peer.create_answer(None).await?;
        self.peer.set_local_description(answer).await?;
        self.peer.local_description().await.ok_or_else(|| webrtc::Error::new("local answer unavailable".to_string()))
    }

    pub async fn accept_answer(&self, answer: RTCSessionDescription) -> Result<(), webrtc::Error> {
        self.peer.set_remote_description(answer).await
    }

    pub async fn add_ice_candidate(&self, candidate: RTCIceCandidateInit) -> Result<(), webrtc::Error> {
        self.peer.add_ice_candidate(candidate).await
    }

    pub async fn next_event(&mut self) -> Option<WebRtcEvent> { self.events.recv().await }

    pub fn try_next_event(&mut self) -> Result<WebRtcEvent, tokio::sync::mpsc::error::TryRecvError> { self.events.try_recv() }

    pub fn is_open(&self) -> bool {
        self.channel.try_lock().ok()
            .and_then(|guard| guard.as_ref().map(|channel| channel.ready_state() == RTCDataChannelState::Open))
            .unwrap_or(false)
    }

    /// Serialize and send one encrypted SUCP session record.
    ///
    /// The transport deliberately accepts only the encrypted session envelope shape;
    /// application plaintext must be encrypted by LinkSession before reaching WebRTC.
    pub async fn send_sucp_record(&self, record: &serde_json::Value) -> Result<(), webrtc::Error> {
        let valid = record["protocol"].as_str() == Some("sucp-session")
            && record["event_id"].as_str().is_some_and(|v| !v.is_empty())
            && record["nonce"].as_str().is_some_and(|v| !v.is_empty())
            && record["ciphertext"].as_str().is_some_and(|v| !v.is_empty())
            && record["session_id"].as_str().is_some_and(|v| !v.is_empty());
        if !valid {
            return Err(webrtc::Error::new("invalid encrypted SUCP session record".to_string()));
        }
        let frame = serde_json::json!({"kind":"envelope","envelope":record});
        let encoded = serde_json::to_vec(&frame)
            .map_err(|e| webrtc::Error::new(format!("SUCP record serialization failed: {e}")))?;
        self.send(&encoded).await
    }

    /// Only authenticated SUCP ciphertext records should be sent here.
    pub async fn send(&self, ciphertext: &[u8]) -> Result<(), webrtc::Error> {
        let guard = self.channel.lock().await;
        let channel = guard.as_ref().ok_or_else(|| webrtc::Error::new("DataChannel is not attached".to_string()))?;
        if channel.ready_state() != RTCDataChannelState::Open {
            return Err(webrtc::Error::new("DataChannel is not open".to_string()));
        }
        channel.send(&bytes::Bytes::copy_from_slice(ciphertext)).await?;
        Ok(())
    }

    pub async fn close(&self) -> Result<(), webrtc::Error> { self.peer.close().await }
    pub fn connection_state(&self) -> RTCPeerConnectionState {
        self.peer.connection_state()
    }

    pub fn peer_connection(&self) -> Arc<RTCPeerConnection> { self.peer.clone() }
}


#[cfg(test)]
mod turn_lifecycle_tests {
    use super::*;

    // Env vars are process-global; serialize tests that touch them.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn set_env(key: &str, value: Option<&str>) {
        match value {
            Some(v) => std::env::set_var(key, v),
            None => std::env::remove_var(key),
        }
    }

    fn snapshot_turn_env() -> Vec<(&'static str, Option<String>)> {
        ["SUCP_ICE_URLS", "SUCP_TURN_SECRET", "SUCP_TURN_TTL_MS", "SUCP_TURN_NOW_MS", "SUCP_TURN_USERNAME", "SUCP_TURN_CREDENTIAL"]
            .into_iter()
            .map(|key| (key, std::env::var(key).ok()))
            .collect()
    }

    fn restore_env(snapshot: Vec<(&'static str, Option<String>)>) {
        for (key, value) in snapshot {
            set_env(key, value.as_deref());
        }
    }

    #[test]
    fn turn_secret_derives_ephemeral_credentials() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = snapshot_turn_env();
        set_env("SUCP_ICE_URLS", Some("turn:127.0.0.1:3478?transport=udp"));
        set_env("SUCP_TURN_SECRET", Some("unit-test-secret"));
        set_env("SUCP_TURN_NOW_MS", Some("1765300000000"));
        set_env("SUCP_TURN_TTL_MS", Some("300000"));
        let servers = WebRtcDataChannel::ice_servers_from_env_at(0);
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].username, "1765300300");
        assert_eq!(
            servers[0].credential,
            crate::turn::issue_turn_credentials("unit-test-secret", 1_765_300_000_000, 300_000)
                .unwrap()
                .credential
        );
        restore_env(snapshot);
    }

    #[test]
    fn turn_window_rotation_changes_credentials() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = snapshot_turn_env();
        set_env("SUCP_ICE_URLS", Some("turn:127.0.0.1:3478?transport=udp"));
        set_env("SUCP_TURN_SECRET", Some("unit-test-secret"));
        set_env("SUCP_TURN_TTL_MS", Some("60000"));
        set_env("SUCP_TURN_NOW_MS", Some("1765300000000"));
        let first = WebRtcDataChannel::ice_servers_from_env_at(0);
        set_env("SUCP_TURN_NOW_MS", Some("1765300061000"));
        let second = WebRtcDataChannel::ice_servers_from_env_at(0);
        assert_ne!(first[0].username, second[0].username, "window advanced");
        assert_ne!(first[0].credential, second[0].credential, "credential rotated");
        restore_env(snapshot);
    }

    #[test]
    fn static_turn_credentials_still_supported() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = snapshot_turn_env();
        set_env("SUCP_ICE_URLS", Some("turn:127.0.0.1:3478?transport=udp"));
        set_env("SUCP_TURN_SECRET", None);
        set_env("SUCP_TURN_USERNAME", Some("static-user"));
        set_env("SUCP_TURN_CREDENTIAL", Some("static-pass"));
        let servers = WebRtcDataChannel::ice_servers_from_env_at(0);
        assert_eq!(servers[0].username, "static-user");
        assert_eq!(servers[0].credential, "static-pass");
        restore_env(snapshot);
    }

    #[test]
    fn out_of_policy_ttl_refuses_to_install_credentials() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = snapshot_turn_env();
        set_env("SUCP_ICE_URLS", Some("turn:127.0.0.1:3478?transport=udp"));
        set_env("SUCP_TURN_SECRET", Some("unit-test-secret"));
        set_env("SUCP_TURN_TTL_MS", Some("10"));
        set_env("SUCP_TURN_NOW_MS", None);
        let servers = WebRtcDataChannel::ice_servers_from_env_at(1_765_300_000_000);
        assert!(servers[0].username.is_empty(), "refused credentials leave nothing installed");
        assert!(servers[0].credential.is_empty());
        restore_env(snapshot);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[test]
    fn ice_configuration_separates_stun_and_turn_credentials() {
        let servers = WebRtcDataChannel::ice_servers_from_config(
            vec![
                "stun:stun.lab.invalid:3478".to_owned(),
                "turn:turn.lab.invalid:3478?transport=udp".to_owned(),
                "turns:turn.lab.invalid:5349?transport=tcp".to_owned(),
            ],
            "ephemeral-user",
            "ephemeral-secret",
        );
        assert_eq!(servers.len(), 3);
        assert_eq!(servers[0].urls, vec!["stun:stun.lab.invalid:3478"]);
        assert!(servers[0].username.is_empty());
        assert!(servers[0].credential.is_empty());
        assert_eq!(servers[1].urls.len(), 1);
        assert_eq!(servers[1].username, "ephemeral-user");
        assert_eq!(servers[1].credential, "ephemeral-secret");
        assert!(matches!(&servers[1].credential_type, RTCIceCredentialType::Password));
        assert_eq!(servers[2].urls.len(), 1);
        assert_eq!(servers[2].username, "ephemeral-user");
        assert_eq!(servers[2].credential, "ephemeral-secret");
        assert!(matches!(&servers[2].credential_type, RTCIceCredentialType::Password));
    }

    // This exercises two independent native RTCPeerConnections, not a mocked
    // channel. SDP and trickled ICE are exchanged exactly as LINK transports them.
    #[tokio::test]
    async fn native_loopback_datachannel_exchanges_encrypted_sucp_records() {
        let mut alice = WebRtcDataChannel::new().await.expect("alice peer");
        let mut bob = WebRtcDataChannel::new().await.expect("bob peer");

        let offer = alice.create_offer_channel().await.expect("create offer");
        let answer = bob.accept_offer(offer).await.expect("accept offer");
        alice.accept_answer(answer).await.expect("accept answer");

        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        let mut alice_open = false;
        let mut bob_open = false;
        let mut alice_states = Vec::new();
        let mut bob_states = Vec::new();
        let mut candidate_count = 0usize;
        while !(alice_open && bob_open) {
            tokio::select! {
                event = alice.next_event() => match event.expect("alice event stream") {
                    WebRtcEvent::IceCandidate(candidate) => {
                        candidate_count += 1;
                        bob.add_ice_candidate(candidate).await.expect("deliver ICE to bob");
                    },
                    WebRtcEvent::DataChannelOpen => alice_open = true,
                    WebRtcEvent::IceConnectionState(state) => alice_states.push(format!("ice={state}")),
                    WebRtcEvent::PeerConnectionState(state) => alice_states.push(format!("peer={state}")),
                    WebRtcEvent::IceGatheringState(state) => alice_states.push(format!("gathering={state}")),
                    WebRtcEvent::Data(_) | WebRtcEvent::DataChannelClosed => {},
                },
                event = bob.next_event() => match event.expect("bob event stream") {
                    WebRtcEvent::IceCandidate(candidate) => {
                        candidate_count += 1;
                        alice.add_ice_candidate(candidate).await.expect("deliver ICE to alice");
                    },
                    WebRtcEvent::DataChannelOpen => bob_open = true,
                    WebRtcEvent::IceConnectionState(state) => bob_states.push(format!("ice={state}")),
                    WebRtcEvent::PeerConnectionState(state) => bob_states.push(format!("peer={state}")),
                    WebRtcEvent::IceGatheringState(state) => bob_states.push(format!("gathering={state}")),
                    WebRtcEvent::Data(_) | WebRtcEvent::DataChannelClosed => {},
                },
                _ = tokio::time::sleep_until(deadline) => panic!(
                    "native WebRTC DataChannel did not open; alice={:?} {:?}, bob={:?} {:?}, trickled_candidates={candidate_count}",
                    alice.connection_state(), alice_states, bob.connection_state(), bob_states
                ),
            }
        }

        let alice_record = json!({
            "protocol": "sucp-session",
            "event_id": "evt_native_alice_001",
            "session_id": "session_native_loopback",
            "nonce": "AAECAwQFBgcICQoL",
            "ciphertext": "authenticated-ciphertext-alice"
        });
        alice.send_sucp_record(&alice_record).await.expect("alice sends encrypted record");

        let received_by_bob_frame = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(WebRtcEvent::Data(bytes)) = bob.next_event().await {
                    break serde_json::from_slice::<serde_json::Value>(&bytes).expect("record frame JSON");
                }
            }
        }).await.expect("bob receives record");
        assert_eq!(received_by_bob_frame["kind"], "envelope");
        let received_by_bob = received_by_bob_frame["envelope"].clone();
        assert_eq!(received_by_bob, alice_record);
        assert!(received_by_bob.get("plaintext").is_none());

        let bob_record = json!({
            "protocol": "sucp-session",
            "event_id": "evt_native_bob_001",
            "session_id": "session_native_loopback",
            "nonce": "Dw4PEBESExQVFhcY",
            "ciphertext": "authenticated-ciphertext-bob"
        });
        bob.send_sucp_record(&bob_record).await.expect("bob sends encrypted record");

        let received_by_alice_frame = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(WebRtcEvent::Data(bytes)) = alice.next_event().await {
                    break serde_json::from_slice::<serde_json::Value>(&bytes).expect("record frame JSON");
                }
            }
        }).await.expect("alice receives record");
        assert_eq!(received_by_alice_frame["kind"], "envelope");
        let received_by_alice = received_by_alice_frame["envelope"].clone();
        assert_eq!(received_by_alice, bob_record);
        assert!(received_by_alice.get("plaintext").is_none());

        alice.close().await.expect("close alice");
        bob.close().await.expect("close bob");
    }
}
