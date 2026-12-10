//! Runtime adapter that makes the SUCP session use the durable journal.
//!
//! Construct this only after a fresh handshake. Keep the LinkSession owned by
//! this wrapper so callers cannot accidentally send with its volatile counter.

use crate::link::LinkSession;
use crate::session::SessionError;
use crate::store::{DeliveryStore, Direction, StoreError};
use crate::TransportKind;
use sha2::{Digest, Sha256};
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
}

impl DurableLinkSession {
    /// Bind a negotiating or active session to its local journal. Registration is lazy
    /// so the adapter can own the session throughout the handshake.
    pub fn new(session: LinkSession, store: DeliveryStore) -> Result<Self, DurableError> {
        // Handshakes are still in progress when the runtime creates this adapter.
        // Register only after the session becomes active and keys are available.
        Ok(Self { session, store, registered: false })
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

    /// Authenticate/decrypt first, then durably commit event-id and replay
    /// identity before exposing plaintext to application code. None means the
    /// event was already committed and must not be applied a second time.
    pub fn decrypt_once(&mut self, record: &Value) -> Result<Option<Vec<u8>>, DurableError> {
        self.ensure_registered()?;
        let plaintext = self.session.decrypt_record(record)?;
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
        let accepted = self.store.accept_inbox(
            event_id, session_id, epoch, direction, sequence, &payload,
        )?;
        Ok(if accepted { Some(plaintext) } else { None })
    }

    pub fn acknowledge(&mut self, event_id: &str) -> Result<bool, DurableError> {
        Ok(self.store.acknowledge_outbox(event_id)?)
    }

    /// Pending ciphertexts are returned in insertion order for reconnect replay.
    pub fn pending_outbox(&self) -> Result<Vec<(String, String)>, DurableError> {
        Ok(self.store.pending_outbox()?)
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

    pub fn active(&self) -> bool { self.session.active() }
}
