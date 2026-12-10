//! Native WebRTC DataChannel transport primitive.
//! Exchange SDP and trickled ICE JSON over authenticated LINK signaling;
//! SUCP ciphertext bytes, not plaintext, are carried by this channel.
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};
use webrtc::{
    api::APIBuilder,
    data_channel::{data_channel_message::DataChannelMessage, data_channel_state::RTCDataChannelState, RTCDataChannel},
    ice_transport::{ice_candidate::RTCIceCandidateInit, ice_server::RTCIceServer},
    peer_connection::{
        configuration::RTCConfiguration, peer_connection_state::RTCPeerConnectionState,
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
}

pub struct WebRtcDataChannel {
    peer: Arc<RTCPeerConnection>,
    channel: Arc<Mutex<Option<Arc<RTCDataChannel>>>>,
    events: mpsc::UnboundedReceiver<WebRtcEvent>,
    event_tx: mpsc::UnboundedSender<WebRtcEvent>,
}

impl WebRtcDataChannel {
    pub async fn new() -> Result<Self, webrtc::Error> {
        Self::new_with_ice_servers(Vec::new()).await
    }

    /// Construct a native peer with deployment-provided STUN/TURN servers.
    /// TURN credentials should be short-lived and supplied by the authenticated
    /// signaling/control plane; they are never persisted in the delivery journal.
    pub async fn new_with_ice_servers(ice_servers: Vec<RTCIceServer>) -> Result<Self, webrtc::Error> {
        let api = APIBuilder::new().build();
        let peer = Arc::new(api.new_peer_connection(RTCConfiguration {
            ice_servers,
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
        let offer = self.peer.create_offer(None).await?;
        self.peer.set_local_description(offer).await?;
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
        let encoded = serde_json::to_vec(record)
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
