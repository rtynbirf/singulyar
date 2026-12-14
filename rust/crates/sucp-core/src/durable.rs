//! Runtime adapter that makes the SUCP session use the durable journal.
//!
//! Construct this only after a fresh handshake. Keep the LinkSession owned by
//! this wrapper so callers cannot accidentally send with its volatile counter.

use crate::link::LinkSession;
use crate::session::SessionError;
use crate::store::{DeliveryStore, Direction, StoreError};
use crate::TransportKind;
use sha2::{Digest, Sha256};
use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm, Nonce};
use rand_core::{OsRng, RngCore};
use serde_json::Value;

#[derive(Debug)]
pub enum DurableError {
    Session(SessionError),
    Store(StoreError),
    SequenceMismatch,
    InvalidRecord,
}
impl std::fmt::Display for DurableError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{self:?}") }
}
impl std::error::Error for DurableError {}
impl From<SessionError> for DurableError {
    fn from(value: SessionError) -> Self { Self::Session(value) }
}
impl From<StoreError> for DurableError {
    fn from(value: StoreError) -> Self { Self::Store(value) }
}

pub struct DurableLinkSession {
    session: LinkSession,
    store: DeliveryStore,
    registered: bool,
    journal_key: Option<[u8; 32]>,
}

impl DurableLinkSession {
    /// Bind a negotiating or active session to its local journal. Registration is lazy
    /// so the adapter can own the session throughout the handshake.
    pub fn new(session: LinkSession, store: DeliveryStore) -> Result<Self, DurableError> {
        // Handshakes are still in progress when the runtime creates this adapter.
        // Register only after the session becomes active and keys are available.
        Ok(Self { session, store, registered: false, journal_key: None })
    }

    /// Construct with a caller-managed, stable 256-bit local journal key. The key
    /// must be supplied again after process restart; it is never stored in SQLite.
    pub fn new_with_journal_key(
        session: LinkSession, store: DeliveryStore, journal_key: [u8; 32],
    ) -> Result<Self, DurableError> {
        Ok(Self { session, store, registered: false, journal_key: Some(journal_key) })
    }

    fn ensure_registered(&mut self) -> Result<(), DurableError> {
        if self.registered { return Ok(()); }
        let session_id = self.session.session_id().ok_or(DurableError::InvalidRecord)?;
        let (tx_key, rx_key) = self.session.traffic_keys()?;
        let mut hasher = Sha256::new();
        hasher.update(tx_key);
        hasher.update(rx_key);
        let key_binding: [u8; 32] = hasher.finalize().into();
        self.store.register_session(session_id, 0, &key_binding)?;
        self.registered = true;
        Ok(())
    }

    /// Reserve sequence durably, encrypt with that sequence, and persist the
    /// exact ciphertext before returning it to the caller for network send.
    pub fn encrypt_for_send(
        &mut self, metadata: Value, plaintext: &[u8],
    ) -> Result<Value, DurableError> {
        self.ensure_registered()?;
        let session_id = self.session.session_id().ok_or(DurableError::InvalidRecord)?.to_owned();
        let direction = self.session.tx_direction();
        let sequence = self.store.reserve_sequence(&session_id, 0, direction)?;
        let record = self.session.encrypt_record(metadata, plaintext)?;
        if record["sequence"].as_u64() != Some(sequence as u64) {
            // The sequence reservation remains consumed. A gap is safe; reuse is not.
            return Err(DurableError::SequenceMismatch);
        }
        let event_id = record["event_id"].as_str().ok_or(DurableError::InvalidRecord)?;
        let payload = serde_json::to_string(&record).map_err(|_| DurableError::InvalidRecord)?;
        self.store.enqueue_outbox(event_id, &session_id, 0, direction, sequence, &payload)?;
        Ok(record)
    }

    /// Store the logical message under the local journal key, then create and
    /// persist a session-specific ciphertext. The event_id and metadata remain
    /// stable across future sessions; only the transport ciphertext changes.
    pub fn queue_for_send(
        &mut self, metadata: Value, plaintext: &[u8],
    ) -> Result<Value, DurableError> {
        let key = self.journal_key.ok_or(DurableError::InvalidRecord)?;
        let event_id = metadata["event_id"].as_str().ok_or(DurableError::InvalidRecord)?.to_owned();
        let metadata_text = serde_json::to_string(&metadata).map_err(|_| DurableError::InvalidRecord)?;
        let mut nonce = [0u8; 12];
        OsRng.fill_bytes(&mut nonce);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| DurableError::InvalidRecord)?;
        let protected = cipher.encrypt(Nonce::from_slice(&nonce), Payload { msg: plaintext, aad: event_id.as_bytes() })
            .map_err(|_| DurableError::InvalidRecord)?;
        self.store.enqueue_logical(&event_id, &metadata_text, &nonce, &protected)?;
        self.encrypt_logical_item(&event_id, metadata, plaintext)
    }

    fn encrypt_logical_item(
        &mut self, event_id: &str, metadata: Value, plaintext: &[u8],
    ) -> Result<Value, DurableError> {
        self.ensure_registered()?;
        let session_id = self.session.session_id().ok_or(DurableError::InvalidRecord)?.to_owned();
        let direction = self.session.tx_direction();
        let sequence = self.store.reserve_sequence(&session_id, 0, direction)?;
        let record = self.session.encrypt_record(metadata, plaintext)?;
        if record["sequence"].as_u64() != Some(sequence as u64) {
            return Err(DurableError::SequenceMismatch);
        }
        let payload = serde_json::to_string(&record).map_err(|_| DurableError::InvalidRecord)?;
        let attempt_id = format!("att_{}", {
            let mut bytes=[0u8;16]; OsRng.fill_bytes(&mut bytes);
            bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
        });
        self.store.supersede_outbox_attempts(event_id)?;
        self.store.enqueue_outbox_attempt(event_id,&attempt_id,&session_id,0,direction,sequence,&payload)?;
        Ok(record)
    }

    /// Re-encrypt every unacknowledged logical message using this freshly
    /// negotiated session. Old session ciphertext attempts are superseded first.
    pub fn replay_pending_logical(&mut self) -> Result<Vec<Value>, DurableError> {
        let key = self.journal_key.ok_or(DurableError::InvalidRecord)?;
        let pending = self.store.pending_logical()?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| DurableError::InvalidRecord)?;
        let mut records=Vec::with_capacity(pending.len());
        for (event_id, metadata_text, nonce_bytes, protected) in pending {
            let nonce: [u8;12] = nonce_bytes.try_into().map_err(|_| DurableError::InvalidRecord)?;
            let plaintext = cipher.decrypt(Nonce::from_slice(&nonce), Payload { msg: &protected, aad: event_id.as_bytes() })
                .map_err(|_| DurableError::InvalidRecord)?;
            let metadata: Value = serde_json::from_str(&metadata_text).map_err(|_| DurableError::InvalidRecord)?;
            records.push(self.encrypt_logical_item(&event_id,metadata,&plaintext)?);
        }
        Ok(records)
    }

    /// Authenticate/decrypt first, then durably commit event-id and replay
    /// identity before exposing plaintext to application code. None means the
    /// event was already committed and must not be applied a second time.
    pub fn decrypt_once(&mut self, record: &Value) -> Result<Option<Vec<u8>>, DurableError> {
        self.ensure_registered()?;
        let session_id = record["session_id"].as_str().ok_or(DurableError::InvalidRecord)?;
        let event_id = record["event_id"].as_str().ok_or(DurableError::InvalidRecord)?;
        let epoch = record["epoch"].as_u64().filter(|n| *n <= u32::MAX as u64)
            .ok_or(DurableError::InvalidRecord)? as u32;
        let sequence = record["sequence"].as_u64().filter(|n| *n <= u32::MAX as u64)
            .ok_or(DurableError::InvalidRecord)? as u32;
        let direction = match record["direction"].as_str() {
            Some("a2b") => Direction::AToB,
            Some("b2a") => Direction::BToA,
            _ => return Err(DurableError::InvalidRecord),
        };
        let payload = serde_json::to_string(record).map_err(|_| DurableError::InvalidRecord)?;
        let transport_event_id = Self::transport_event_id(record)?;

        // A byte-identical envelope already present in the durable inbox was
        // authenticated on an earlier run. Restore a missing ACK journal row
        // without requiring old session keys (which must not survive restart).
        // A different attempt is authenticated below with the active session.
        if self.store.restore_ack_for_exact_replay(
            &transport_event_id,event_id,session_id,epoch,direction,sequence,&payload,
        )? {
            return Ok(None);
        }
        let plaintext = self.session.decrypt_record(record)?;
        let accepted = if let Some(key) = self.journal_key {
            let mut nonce = [0u8; 12];
            OsRng.fill_bytes(&mut nonce);
            let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| DurableError::InvalidRecord)?;
            let protected = cipher.encrypt(
                Nonce::from_slice(&nonce),
                Payload { msg: &plaintext, aad: event_id.as_bytes() },
            ).map_err(|_| DurableError::InvalidRecord)?;
            self.store.accept_inbox_with_effect_and_transport_event(
                &transport_event_id, event_id, session_id, epoch, direction, sequence,
                &payload, &nonce, &protected,
            )?
        } else {
            self.store.accept_inbox_with_transport_event(
                &transport_event_id, event_id, session_id, epoch, direction, sequence, &payload,
            )?
        };
        Ok(if accepted { Some(plaintext) } else { None })
    }

    /// Stable independent identifier for this authenticated transport frame.
    /// It is derived from the logical event and transport coordinates, not used
    /// as the logical inbox key.
    pub fn transport_event_id(record: &Value) -> Result<String, DurableError> {
        let event_id = record["event_id"].as_str().ok_or(DurableError::InvalidRecord)?;
        let session_id = record["session_id"].as_str().ok_or(DurableError::InvalidRecord)?;
        let epoch = record["epoch"].as_u64().ok_or(DurableError::InvalidRecord)?;
        let direction = record["direction"].as_str().ok_or(DurableError::InvalidRecord)?;
        let sequence = record["sequence"].as_u64().ok_or(DurableError::InvalidRecord)?;
        let material = format!("sucp-transport-v1\\0{session_id}\\0{epoch}\\0{direction}\\0{sequence}\\0{event_id}");
        let digest = Sha256::digest(material.as_bytes());
        let suffix = digest[..16].iter().map(|byte| format!("{byte:02x}")).collect::<String>();
        Ok(format!("tx_{suffix}"))
    }

    pub fn mark_transport_ack_sent(&mut self, transport_event_id: &str) -> Result<bool, DurableError> {
        Ok(self.store.mark_transport_ack_sent(transport_event_id)?)
    }

    /// Return durable transport ACKs that have not yet been written to a
    /// transport. This is intentionally independent of the current session:
    /// after a restart they are sent inside the newly authenticated channel,
    /// while retaining the original transport_event_id.
    pub fn pending_transport_acks(&self) -> Result<Vec<(String, String)>, DurableError> {
        Ok(self.store.pending_transport_acks()?)
    }

    /// Retire a pending ACK only after the sender confirms that its matching
    /// outbox attempt was durably acknowledged.
    pub fn confirm_transport_ack(
        &mut self, transport_event_id: &str, event_id: &str,
    ) -> Result<bool, DurableError> {
        Ok(self.store.confirm_transport_ack(transport_event_id,event_id)?)
    }

    /// Resolve a peer ACK to the exact persisted ciphertext attempt using its
    /// transport_event_id. A logical event_id alone is never sufficient.
    pub fn acknowledge_transport(
        &mut self, event_id: &str, transport_event_id: &str,
    ) -> Result<Option<String>, DurableError> {
        Ok(self.store.acknowledge_outbox_transport(event_id, transport_event_id)?)
    }
    /// Recover a previously accepted application effect after restart. The
    /// plaintext is decrypted from the local AEAD-protected effect journal.
    /// Pass event_id unchanged to the external sink as its idempotency key.
    pub fn claim_application_effect(
        &mut self, event_id: &str, worker_id: &str, now_ms: u64, lease_ms: u64,
    ) -> Result<Option<Vec<u8>>, DurableError> {
        let key = self.journal_key.ok_or(DurableError::InvalidRecord)?;
        let Some((nonce, protected)) = self.store.claim_application_effect(
            event_id, worker_id, now_ms, lease_ms,
        )? else { return Ok(None); };
        let nonce: [u8; 12] = nonce.try_into().map_err(|_| DurableError::InvalidRecord)?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| DurableError::InvalidRecord)?;
        let plaintext = cipher.decrypt(
            Nonce::from_slice(&nonce),
            Payload { msg: &protected, aad: event_id.as_bytes() },
        ).map_err(|_| DurableError::InvalidRecord)?;
        Ok(Some(plaintext))
    }

    pub fn complete_application_effect(
        &mut self, event_id: &str, worker_id: &str,
    ) -> Result<bool, DurableError> {
        Ok(self.store.complete_application_effect(event_id, worker_id)?)
    }

    pub fn release_application_effect(
        &mut self, event_id: &str, worker_id: &str,
    ) -> Result<bool, DurableError> {
        Ok(self.store.release_application_effect(event_id, worker_id)?)
    }

    pub fn pending_application_effects(&self) -> Result<Vec<String>, DurableError> {
        Ok(self.store.pending_application_effects()?)
    }

    pub fn acknowledge(&mut self, event_id: &str) -> Result<bool, DurableError> {
        Ok(self.store.acknowledge_outbox(event_id)?)
    }

    /// Pending ciphertexts are returned in insertion order for reconnect replay.
    pub fn pending_outbox(&self) -> Result<Vec<(String, String)>, DurableError> {
        Ok(self.store.pending_outbox()?)
    }

    pub fn pending_logical_count(&self) -> Result<usize, DurableError> {
        Ok(self.store.pending_logical_count()?)
    }

    pub fn inbox_count(&self) -> Result<usize, DurableError> {
        Ok(self.store.inbox_count()?)
    }

    pub fn start_link_message(&mut self, to: &str) -> Result<Value, DurableError> {
        Ok(self.session.start_link_message(to)?)
    }

    pub fn receive_link_message(&mut self, to: &str, payload: &Value) -> Result<Option<Value>, DurableError> {
        Ok(self.session.receive_link_message(to, payload)?)
    }

    pub fn transport_lost(&mut self) -> Result<(), DurableError> {
        self.session.transport_lost().map_err(|_| DurableError::InvalidRecord)
    }

    pub fn reconnect(&mut self, transport: TransportKind) -> Result<(), DurableError> {
        self.session.reconnect(transport).map_err(|_| DurableError::InvalidRecord)
    }

    pub fn session_id(&self) -> Option<&str> { self.session.session_id() }

    pub fn active(&self) -> bool { self.session.active() }
}


#[cfg(test)]
mod transport_identity_vector_tests {
    use super::DurableLinkSession;
    use serde_json::Value;

    #[test]
    fn rust_transport_attempt_ids_match_shared_cross_language_vectors() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../protocol/vectors/sucp-identity-v1.json"
        )).unwrap();
        for vector in fixture["transport_vectors"].as_array().unwrap() {
            let actual = DurableLinkSession::transport_event_id(&vector["input"]).unwrap();
            assert_eq!(actual, vector["transport_event_id"].as_str().unwrap(),
                "{}", vector["id"]);
        }
    }
}
