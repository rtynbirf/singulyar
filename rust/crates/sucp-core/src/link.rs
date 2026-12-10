//! LINK signaling adapter for the SUCP-SESSION-1 handshake.
//! Serializes the exact payloads consumed by LINK's `sucpHandshake` handler.
use crate::session::{Session, SessionError, SignedAnswer, SignedOffer, TrustedIdentity};
use crate::{ProtocolError, SessionLifecycle, SessionStatus, TransportKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum HandshakeSignal {
    Hello { #[serde(rename = "signedOffer")] signed_offer: SignedOffer },
    Answer { #[serde(rename = "signedAnswer")] signed_answer: SignedAnswer, confirmation: String },
    Finish { confirmation: String },
    #[serde(rename = "finish-ack")]
    FinishAck { acknowledgement: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role { Initiator, Responder }

/// Couples SUCP-SESSION-1 to LINK signaling and transport lifecycle.
/// LINK carries these serialized signals unchanged inside payload.sucpHandshake.
pub struct LinkSession {
    role: Role,
    session: Session,
    lifecycle: SessionLifecycle,
}
impl LinkSession {
    pub fn initiator(identity_seed: [u8;32], trusted_peer: TrustedIdentity, context: Value) -> Self {
        Self { role: Role::Initiator, session: Session::new_initiator(identity_seed, trusted_peer, context),
            lifecycle: SessionLifecycle::new() }
    }
    pub fn responder(identity_seed: [u8;32], trusted_peer: TrustedIdentity) -> Self {
        Self { role: Role::Responder, session: Session::new_responder(identity_seed, trusted_peer),
            lifecycle: SessionLifecycle::new() }
    }
    pub fn start(&mut self) -> Result<HandshakeSignal, SessionError> {
        if self.role != Role::Initiator { return Err(SessionError::State); }
        Ok(HandshakeSignal::Hello { signed_offer: self.session.create_offer()? })
    }

    /// Encode a handshake signal as the exact LINK WebSocket signal message.
    pub fn encode_link_message(to: &str, signal: HandshakeSignal) -> Result<Value, SessionError> {
        if to.trim().is_empty() { return Err(SessionError::InvalidMessage); }
        let handshake = serde_json::to_value(signal).map_err(|_| SessionError::InvalidMessage)?;
        Ok(json!({"type":"signal","to":to,"payload":{"sucpHandshake":handshake}}))
    }

    /// Initiator convenience method: begin and wrap the first LINK message.
    pub fn start_link_message(&mut self, to: &str) -> Result<Value, SessionError> {
        Self::encode_link_message(to, self.start()?)
    }

    /// Consume the payload object from a LINK `signal` message and return
    /// the next complete LINK `signal` message addressed to `to`.
    pub fn receive_link_message(&mut self, to: &str, payload: &Value) -> Result<Option<Value>, SessionError> {
        let raw = payload.get("sucpHandshake").cloned().ok_or(SessionError::InvalidMessage)?;
        let signal: HandshakeSignal = serde_json::from_value(raw).map_err(|_| SessionError::InvalidMessage)?;
        self.receive(signal)?.map(|next| Self::encode_link_message(to, next)).transpose()
    }
    pub fn receive(&mut self, signal: HandshakeSignal) -> Result<Option<HandshakeSignal>, SessionError> {
        match (self.role, signal) {
            (Role::Responder, HandshakeSignal::Hello { signed_offer }) => {
                let (signed_answer, confirmation) = self.session.accept_offer(signed_offer)?;
                Ok(Some(HandshakeSignal::Answer { signed_answer, confirmation }))
            }
            (Role::Initiator, HandshakeSignal::Answer { signed_answer, confirmation }) => {
                let confirmation = self.session.finish_offer(signed_answer, &confirmation)?;
                Ok(Some(HandshakeSignal::Finish { confirmation }))
            }
            (Role::Responder, HandshakeSignal::Finish { confirmation }) => {
                let acknowledgement = self.session.create_finish_ack(&confirmation)?;
                self.lifecycle.activate(TransportKind::Relay).map_err(|_| SessionError::State)?;
                Ok(Some(HandshakeSignal::FinishAck { acknowledgement }))
            }
            (Role::Initiator, HandshakeSignal::FinishAck { acknowledgement }) => {
                self.session.verify_finish_ack(&acknowledgement)?;
                self.lifecycle.activate(TransportKind::Relay).map_err(|_| SessionError::State)?;
                Ok(None)
            }
            _ => Err(SessionError::State),
        }
    }
    pub fn active(&self) -> bool {
        self.session.active() && self.lifecycle.status() == SessionStatus::Active
    }
    pub fn transport(&self) -> Option<TransportKind> { self.lifecycle.transport() }
    pub fn switch_transport(&mut self, transport: TransportKind) -> Result<(), ProtocolError> {
        self.lifecycle.switch_transport(transport)
    }
    pub fn transport_lost(&mut self) -> Result<(), ProtocolError> { self.lifecycle.suspend() }
    pub fn reconnect(&mut self, transport: TransportKind) -> Result<(), ProtocolError> {
        self.lifecycle.resume(transport)
    }
    pub fn traffic_keys(&self) -> Result<(&[u8;32], &[u8;32]), SessionError> {
        if !self.active() { return Err(SessionError::State); }
        self.session.traffic_keys()
    }
    pub fn session_id(&self) -> Option<&str> { self.session.session_id() }
    pub fn tx_direction(&self) -> crate::store::Direction { self.session.tx_direction() }
    pub fn encrypt_record(&mut self, metadata: Value, plaintext: &[u8]) -> Result<Value, SessionError> {
        if !self.active() { return Err(SessionError::State); }
        self.session.encrypt_record(metadata,plaintext)
    }
    pub fn decrypt_record(&mut self, record: &Value) -> Result<Vec<u8>, SessionError> {
        if !self.active() { return Err(SessionError::State); }
        self.session.decrypt_record(record)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;
    use serde_json::json;
    use base64::{engine::general_purpose::{STANDARD,URL_SAFE_NO_PAD},Engine};
    use p256::{SecretKey,elliptic_curve::sec1::ToEncodedPoint};
    use crate::crypto::ed25519_sign;
    use crate::session::{Ed25519Jwk,P256Jwk,TrustedIdentity};
    fn trusted(seed: [u8;32], scalar: u8) -> TrustedIdentity {
        let sk=SigningKey::from_bytes(&seed);
        let point=SecretKey::from_slice(&[scalar;32]).unwrap().public_key().to_encoded_point(false);
        let ecdh=P256Jwk{crv:"P-256".into(),kty:"EC".into(),
            x:URL_SAFE_NO_PAD.encode(point.x().unwrap()),y:URL_SAFE_NO_PAD.encode(point.y().unwrap()),
            key_ops:Some(Vec::new()),ext:Some(true),extra:std::collections::BTreeMap::new()};
        let signing=Ed25519Jwk{crv:"Ed25519".into(),kty:"OKP".into(),x:URL_SAFE_NO_PAD.encode(sk.verifying_key().to_bytes()),
            key_ops:Some(vec!["verify".into()]),ext:Some(true),extra:std::collections::BTreeMap::new()};
        let fingerprint=TrustedIdentity::calculate_fingerprint(&ecdh,&signing).unwrap();
        let payload=json!({"protocol":"SUCP-IDENTITY-1","publicKey":ecdh,"signingPublicKey":signing,"fingerprint":fingerprint});
        let canonical=crate::canonical_json(&payload).unwrap();
        let proof=json!({"algorithm":"Ed25519","publicKey":signing,
            "signature":STANDARD.encode(ed25519_sign(&seed,canonical.as_bytes()))});
        TrustedIdentity::from_signed_key_package(payload,proof,&fingerprint).unwrap()
    }

    #[test]
    fn link_signals_complete_handshake_and_survive_transport_reconnect() {
        let mut a = LinkSession::initiator([1;32], trusted([2;32],2),
            json!({"conversationId":"conv","initiatorDevice":"a","responderDevice":"b"}));
        let mut b = LinkSession::responder([2;32], trusted([1;32],1));
        let hello = a.start_link_message("link-b").unwrap();
        assert_eq!(hello["type"],"signal");
        assert_eq!(hello["to"],"link-b");
        assert_eq!(hello["payload"]["sucpHandshake"]["kind"],"hello");
        let answer = b.receive_link_message("link-a",&hello["payload"]).unwrap().unwrap();
        assert_eq!(answer["payload"]["sucpHandshake"]["kind"],"answer");
        let finish = a.receive_link_message("link-b",&answer["payload"]).unwrap().unwrap();
        assert_eq!(finish["payload"]["sucpHandshake"]["kind"],"finish");
        let ack = b.receive_link_message("link-a",&finish["payload"]).unwrap().unwrap();
        assert_eq!(ack["payload"]["sucpHandshake"]["kind"],"finish-ack");
        assert!(b.active());
        assert_eq!(b.transport(), Some(TransportKind::Relay));
        assert_eq!(a.receive_link_message("link-b",&ack["payload"]).unwrap(), None);
        assert!(a.active() && b.active());
        assert_eq!(a.traffic_keys().unwrap().0, b.traffic_keys().unwrap().1);

        let metadata_a = json!({
            "conversation_id":"conversation_sucp_link_test_01",
            "event_id":"evt_rust_sender_000000000001",
            "sender_account":"account_rust_client_0001",
            "sender_device":"device_rust_0001",
            "scope":{"kind":"group","group_id":"conversation_sucp_link_test_01","epoch":0},
            "event_type":"message","content_type":"text/plain; charset=utf-8",
            "created_at":1700000000000u64
        });
        let metadata_b = json!({
            "conversation_id":"conversation_sucp_link_test_01",
            "event_id":"evt_js_sender_000000000001",
            "sender_account":"account_js_client_0001",
            "sender_device":"device_js_0001",
            "scope":{"kind":"group","group_id":"conversation_sucp_link_test_01","epoch":0},
            "event_type":"message","content_type":"text/plain; charset=utf-8",
            "created_at":1700000000001u64
        });
        let rust_record = a.encrypt_record(metadata_a,b"Rust says hello to JS").unwrap();
        let js_record = b.encrypt_record(metadata_b,b"JS says hello to Rust").unwrap();
        assert_eq!(rust_record["protocol"],"sucp-session");
        assert_eq!(rust_record["direction"],"a2b");
        assert_eq!(rust_record["sequence"],0);
        assert_eq!(js_record["direction"],"b2a");
        assert_eq!(js_record["sequence"],0);
        let mut tampered = rust_record.clone();
        tampered["event_id"] = json!("evt_tampered_000000000001");
        assert!(b.decrypt_record(&tampered).is_err());
        assert_eq!(b.decrypt_record(&rust_record).unwrap(),b"Rust says hello to JS");
        assert!(b.decrypt_record(&rust_record).is_err());
        assert_eq!(a.decrypt_record(&js_record).unwrap(),b"JS says hello to Rust");
        assert!(a.decrypt_record(&js_record).is_err());

        let sid = a.session_id().unwrap().to_owned();
        a.switch_transport(TransportKind::PeerToPeer).unwrap();
        b.switch_transport(TransportKind::PeerToPeer).unwrap();
        assert_eq!(a.transport(), Some(TransportKind::PeerToPeer));
        a.transport_lost().unwrap(); b.transport_lost().unwrap();
        assert!(!a.active() && !b.active());
        a.reconnect(TransportKind::Relay).unwrap(); b.reconnect(TransportKind::Relay).unwrap();
        assert!(a.active() && b.active());
        assert_eq!(a.session_id(), Some(sid.as_str()));
        assert_eq!(a.traffic_keys().unwrap().0, b.traffic_keys().unwrap().1);
    }

    #[test]
    fn link_wire_payloads_match_existing_javascript_signal_names_and_fields() {
        let finish = HandshakeSignal::Finish { confirmation: "AA==".into() };
        assert_eq!(serde_json::to_value(finish).unwrap(), json!({"kind":"finish","confirmation":"AA=="}));
        let ack = HandshakeSignal::FinishAck { acknowledgement: "AQ==".into() };
        assert_eq!(serde_json::to_value(ack).unwrap(), json!({"kind":"finish-ack","acknowledgement":"AQ=="}));

        let offer = SignedOffer {
            offer: crate::session::Offer {
                protocol:"SUCP-SESSION-1".into(), session_id:"sid".into(), nonce:"nonce".into(),
                context:json!({"conversationId":"c"}),
                ephemeral_public_key:P256Jwk{crv:"P-256".into(),kty:"EC".into(),x:"x".into(),y:"y".into(),key_ops:None,ext:None,extra:std::collections::BTreeMap::new()},
                signing_public_key:Ed25519Jwk{crv:"Ed25519".into(),kty:"OKP".into(),x:"x".into(),key_ops:None,ext:None,extra:std::collections::BTreeMap::new()},
            }, signature:"sig".into()
        };
        let hello = HandshakeSignal::Hello { signed_offer:offer };
        let hello_json=serde_json::to_value(hello).unwrap();
        assert_eq!(hello_json["kind"],"hello");
        assert!(hello_json.get("signedOffer").is_some());
        assert!(hello_json.get("signed_offer").is_none());

        let answer = SignedAnswer {
            answer:crate::session::Answer {
                protocol:"SUCP-SESSION-1".into(),session_id:"sid".into(),offer_nonce:"nonce".into(),nonce:"nonce2".into(),
                ephemeral_public_key:P256Jwk{crv:"P-256".into(),kty:"EC".into(),x:"x".into(),y:"y".into(),key_ops:None,ext:None,extra:std::collections::BTreeMap::new()},
                signing_public_key:Ed25519Jwk{crv:"Ed25519".into(),kty:"OKP".into(),x:"x".into(),key_ops:None,ext:None,extra:std::collections::BTreeMap::new()},
            }, signature:"sig".into()
        };
        let answer_json=serde_json::to_value(HandshakeSignal::Answer{signed_answer:answer,confirmation:"confirm".into()}).unwrap();
        assert_eq!(answer_json["kind"],"answer");
        assert!(answer_json.get("signedAnswer").is_some());
        assert_eq!(answer_json["confirmation"],"confirm");
    }

    #[test]
    fn logical_outbox_reencrypts_after_fresh_handshake_without_reusing_ciphertext() {
        use crate::durable::DurableLinkSession;
        use crate::store::DeliveryStore;
        use std::time::{SystemTime,UNIX_EPOCH};

        fn pair() -> (LinkSession,LinkSession) {
            let context=json!({"conversationId":"logical-replay-test","initiatorDevice":"a","responderDevice":"b"});
            let mut a=LinkSession::initiator([1;32],trusted([2;32],2),context);
            let mut b=LinkSession::responder([2;32],trusted([1;32],1));
            let hello=a.start_link_message("link-b").unwrap();
            let answer=b.receive_link_message("link-a",&hello["payload"]).unwrap().unwrap();
            let finish=a.receive_link_message("link-b",&answer["payload"]).unwrap().unwrap();
            let ack=b.receive_link_message("link-a",&finish["payload"]).unwrap().unwrap();
            assert!(b.active());
            assert_eq!(a.receive_link_message("link-b",&ack["payload"]).unwrap(),None);
            assert!(a.active());
            (a,b)
        }

        let stamp=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path=std::env::temp_dir().join(format!("sucp-logical-replay-{stamp}.sqlite"));
        let key=[42u8;32];
        let (a1,_b1)=pair();
        let old_session=a1.session_id().unwrap().to_owned();
        let metadata=json!({
            "conversation_id":"logical-replay-test",
            "event_id":"evt_stable_across_sessions_01",
            "sender_account":"acct_a","sender_device":"device_a",
            "scope":{"kind":"group","group_id":"logical-replay-test","epoch":0},
            "event_type":"message","content_type":"text/plain","created_at":1700000000000u64
        });
        let mut first=DurableLinkSession::new_with_journal_key(
            a1,DeliveryStore::open(&path).unwrap(),key
        ).unwrap();
        let old_record=first.queue_for_send(metadata.clone(),b"survive fresh handshake").unwrap();
        assert_eq!(old_record["session_id"],old_session);
        drop(first);
        let disk=DeliveryStore::open(&path).unwrap();
        let stored=disk.pending_logical().unwrap();
        assert_eq!(stored.len(),1);
        assert_ne!(stored[0].3.as_slice(),b"survive fresh handshake",
            "logical message bodies must be AEAD-protected at rest");
        drop(disk);

        let (a2,b2)=pair();
        let new_session=a2.session_id().unwrap().to_owned();
        assert_ne!(old_session,new_session);
        let mut recovered=DurableLinkSession::new_with_journal_key(
            a2,DeliveryStore::open(&path).unwrap(),key
        ).unwrap();
        let replayed=recovered.replay_pending_logical().unwrap();
        assert_eq!(replayed.len(),1);
        assert_eq!(replayed[0]["event_id"],"evt_stable_across_sessions_01");
        assert_eq!(replayed[0]["session_id"],new_session);
        assert_ne!(replayed[0]["ciphertext"],old_record["ciphertext"]);
        let receiver_path=std::env::temp_dir().join(format!("sucp-logical-receiver-{stamp}.sqlite"));
        let mut receiver=DurableLinkSession::new_with_journal_key(
            b2,DeliveryStore::open(&receiver_path).unwrap(),key
        ).unwrap();
        assert_eq!(receiver.decrypt_once(&replayed[0]).unwrap().as_deref(),Some(&b"survive fresh handshake"[..]));
        assert!(receiver.decrypt_once(&replayed[0]).unwrap().is_none(),
            "a repeated ciphertext must be recognized by durable inbox after session replay rejection");
        assert!(recovered.acknowledge("evt_stable_across_sessions_01").unwrap());
        assert!(recovered.replay_pending_logical().unwrap().is_empty());
        drop(recovered);
        drop(receiver);
        let _=std::fs::remove_file(&receiver_path);
        let _=std::fs::remove_file(receiver_path.with_extension("sqlite-wal"));
        let _=std::fs::remove_file(receiver_path.with_extension("sqlite-shm"));
        let _=std::fs::remove_file(&path);
        let _=std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _=std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

}
