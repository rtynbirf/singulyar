//! Transport-neutral primitives shared by native and WebAssembly SUCP clients.
//!
//! This crate deliberately does not claim to implement cryptography yet. The
//! payload is ciphertext produced by the authenticated session layer; this
//! crate validates event framing, sequence windows and in-process deduplication.

use std::collections::{HashSet, VecDeque};
use std::fmt;

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct EventId(String);

impl EventId {
    pub fn parse(value: impl Into<String>) -> Result<Self, ProtocolError> {
        let value = value.into();
        if value.is_empty() || value.len() > 128 || !value.is_ascii()
            || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(ProtocolError::InvalidEventId);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str { &self.0 }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EncryptedEvent {
    pub session_id: String,
    pub epoch: u32,
    pub sequence: u64,
    pub event_id: EventId,
    /// Authenticated ciphertext, including the AEAD tag. Never plaintext.
    pub ciphertext: Vec<u8>,
}

impl EncryptedEvent {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if self.session_id.is_empty() || self.session_id.len() > 128
            || !self.session_id.is_ascii()
            || !self.session_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(ProtocolError::InvalidSessionId);
        }
        if self.ciphertext.is_empty() { return Err(ProtocolError::EmptyCiphertext); }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransportKind { Relay, PeerToPeer }

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionStatus { Handshaking, Active, Suspended, Closed }

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProtocolError {
    InvalidEventId,
    InvalidSessionId,
    EmptyCiphertext,
    SessionNotActive,
    Replay,
    TooOld,
    InvalidTransition,
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self)
    }
}
impl std::error::Error for ProtocolError {}

/// Sliding anti-replay window. A separate instance is required per
/// (session, epoch, direction); persistence is intentionally delegated to
/// the storage adapter and is not implied by this in-memory primitive.
pub struct ReplayWindow {
    width: u64,
    highest: Option<u64>,
    seen: HashSet<u64>,
}

impl ReplayWindow {
    pub fn new(width: u64) -> Self {
        Self { width: width.max(1), highest: None, seen: HashSet::new() }
    }

    pub fn accept(&mut self, sequence: u64) -> Result<(), ProtocolError> {
        if self.seen.contains(&sequence) { return Err(ProtocolError::Replay); }
        if let Some(highest) = self.highest {
            if sequence.saturating_add(self.width) <= highest {
                return Err(ProtocolError::TooOld);
            }
            if sequence > highest { self.highest = Some(sequence); }
        } else {
            self.highest = Some(sequence);
        }
        let floor = self.highest.unwrap().saturating_sub(self.width - 1);
        self.seen.retain(|n| *n >= floor);
        self.seen.insert(sequence);
        Ok(())
    }
}

/// Bounded event-id deduplicator for one running process. Durable exactly-once
/// behavior requires a transactional persistent inbox/outbox above this type.
pub struct EventDeduplicator {
    capacity: usize,
    order: VecDeque<EventId>,
    seen: HashSet<EventId>,
}

impl EventDeduplicator {
    pub fn new(capacity: usize) -> Self {
        Self { capacity: capacity.max(1), order: VecDeque::new(), seen: HashSet::new() }
    }

    /// Returns true only for the first observation while the id remains cached.
    pub fn first_seen(&mut self, id: EventId) -> bool {
        if self.seen.contains(&id) { return false; }
        self.seen.insert(id.clone());
        self.order.push_back(id);
        while self.order.len() > self.capacity {
            if let Some(old) = self.order.pop_front() { self.seen.remove(&old); }
        }
        true
    }
}

pub struct SessionLifecycle { status: SessionStatus, transport: Option<TransportKind> }

impl SessionLifecycle {
    pub fn new() -> Self { Self { status: SessionStatus::Handshaking, transport: None } }
    pub fn status(&self) -> SessionStatus { self.status }
    pub fn transport(&self) -> Option<TransportKind> { self.transport }

    pub fn activate(&mut self, transport: TransportKind) -> Result<(), ProtocolError> {
        if self.status != SessionStatus::Handshaking { return Err(ProtocolError::InvalidTransition); }
        self.status = SessionStatus::Active;
        self.transport = Some(transport);
        Ok(())
    }
    pub fn switch_transport(&mut self, transport: TransportKind) -> Result<(), ProtocolError> {
        if self.status != SessionStatus::Active { return Err(ProtocolError::SessionNotActive); }
        self.transport = Some(transport);
        Ok(())
    }
    pub fn suspend(&mut self) -> Result<(), ProtocolError> {
        if self.status != SessionStatus::Active { return Err(ProtocolError::InvalidTransition); }
        self.status = SessionStatus::Suspended;
        self.transport = None;
        Ok(())
    }
    pub fn resume(&mut self, transport: TransportKind) -> Result<(), ProtocolError> {
        if self.status != SessionStatus::Suspended { return Err(ProtocolError::InvalidTransition); }
        self.status = SessionStatus::Active;
        self.transport = Some(transport);
        Ok(())
    }
    pub fn close(&mut self) { self.status = SessionStatus::Closed; self.transport = None; }
}
impl Default for SessionLifecycle { fn default() -> Self { Self::new() } }

#[cfg(test)]
mod tests {
    use super::*;

    fn id(s: &str) -> EventId { EventId::parse(s).unwrap() }

    #[test]
    fn replay_window_accepts_out_of_order_once() {
        let mut w = ReplayWindow::new(64);
        assert_eq!(w.accept(10), Ok(()));
        assert_eq!(w.accept(8), Ok(()));
        assert_eq!(w.accept(10), Err(ProtocolError::Replay));
        assert_eq!(w.accept(100), Ok(()));
        assert_eq!(w.accept(8), Err(ProtocolError::TooOld));
    }

    #[test]
    fn event_ids_are_deduplicated() {
        let mut d = EventDeduplicator::new(2);
        assert!(d.first_seen(id("evt_1")));
        assert!(!d.first_seen(id("evt_1")));
        assert!(d.first_seen(id("evt_2")));
        assert!(d.first_seen(id("evt_3")));
        assert!(d.first_seen(id("evt_1"))); // evicted from bounded cache
    }

    #[test]
    fn transport_switch_does_not_change_event_format() {
        let mut s = SessionLifecycle::new();
        assert_eq!(s.activate(TransportKind::PeerToPeer), Ok(()));
        assert_eq!(s.switch_transport(TransportKind::Relay), Ok(()));
        assert_eq!(s.transport(), Some(TransportKind::Relay));
        assert_eq!(s.suspend(), Ok(()));
        assert_eq!(s.resume(TransportKind::Relay), Ok(()));
        assert_eq!(s.status(), SessionStatus::Active);
    }

    #[test]
    fn rejects_non_url_safe_identifiers_and_empty_ciphertext() {
        assert_eq!(EventId::parse("bad/id"), Err(ProtocolError::InvalidEventId));
        let event = EncryptedEvent {
            session_id: "session_1".into(), epoch: 0, sequence: 0,
            event_id: id("evt_1"), ciphertext: vec![],
        };
        assert_eq!(event.validate(), Err(ProtocolError::EmptyCiphertext));
    }
}
