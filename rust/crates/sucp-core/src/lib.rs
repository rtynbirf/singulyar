//! Transport-neutral primitives shared by native and WebAssembly SUCP clients.
//! This crate validates event framing, sequence windows and in-process deduplication.

pub mod crypto;
pub mod session;
pub mod link;
pub mod store;
pub mod durable;
pub mod epoch;
pub mod webrtc_transport;
pub mod wire;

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
    InvalidWireData,
    UnsupportedWireVersion,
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

/// Canonical JSON subset used by the current JS SUCP adapter. This deliberately
/// mirrors its sorted-key/compact JSON profile for the shared integer/string/bool
/// fixtures. Keys are sorted by UTF-16 code units (JCS); integral numbers print
/// as plain digits exactly like ECMAScript `String(n)` (2.0 -> "2", -0 -> "0");
/// numbers that cannot round-trip through an ECMAScript Number (|v| >= 2^53,
/// non-integral doubles) are rejected fail-closed instead of silently producing
/// bytes JS would print differently.
pub fn canonical_json(value: &serde_json::Value) -> Result<String, ProtocolError> {
    use serde_json::Value;
    const SAFE: i128 = 9007199254740992; // 2^53
    match value {
        Value::Null => Ok("null".into()),
        Value::Bool(v) => Ok(if *v { "true" } else { "false" }.into()),
        Value::Number(v) => {
            let digits = if let Some(i) = v.as_i64() {
                if (i as i128).abs() >= SAFE { return Err(ProtocolError::InvalidWireData); }
                Some(i.to_string())
            } else if let Some(u) = v.as_u64() {
                if (u as i128) >= SAFE { return Err(ProtocolError::InvalidWireData); }
                Some(u.to_string())
            } else {
                v.as_f64().and_then(|f| {
                    if f.is_finite() && f.fract() == 0.0 && f.abs() < SAFE as f64 {
                        Some((f as i128).to_string())
                    } else { None }
                })
            };
            digits.ok_or(ProtocolError::InvalidWireData)
        }
        Value::String(v) => serde_json::to_string(v).map_err(|_| ProtocolError::InvalidWireData),
        Value::Array(items) => {
            let encoded = items.iter().map(canonical_json).collect::<Result<Vec<_>, _>>()?;
            Ok(format!("[{}]", encoded.join(",")))
        }
        Value::Object(map) => {
            let mut keys = map.keys().collect::<Vec<_>>();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let mut fields = Vec::with_capacity(keys.len());
            for key in keys {
                let k = serde_json::to_string(key).map_err(|_| ProtocolError::InvalidWireData)?;
                fields.push(format!("{}:{}", k, canonical_json(&map[key])?));
            }
            Ok(format!("{{{}}}", fields.join(",")))
        }
    }
}

/// Parse and validate the framing of a SUCP v1 logical envelope against the
/// published 0.1 schema (WP01, issue #185): same decisions, rejection reasons
/// and canonical bytes as `СВЯЗЬ/SUCP-0.1/sucp.mjs` (Gate 1 golden verdict).
/// This checks wire shape only; it does NOT verify Ed25519 signatures or
/// decrypt ciphertext. Those cryptographic checks must be implemented before
/// activation.
pub fn validate_sucp_v1_envelope(raw: &str) -> Result<serde_json::Value, ProtocolError> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| ProtocolError::InvalidWireData)?;
    wire::validate_envelope(&value).map_err(|reason| match reason {
        wire::reason::FAIL_CLOSED_PROTOCOL | wire::reason::FAIL_CLOSED_VERSION => {
            ProtocolError::UnsupportedWireVersion
        }
        _ => ProtocolError::InvalidWireData,
    })?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(s: &str) -> EventId { EventId::parse(s).unwrap() }

    #[test]
    fn shared_js_canonicalization_vectors_match() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        for vector in fixture["canonical_json"].as_array().unwrap() {
            assert_eq!(canonical_json(&vector["value"]).unwrap(), vector["canonical"].as_str().unwrap(),
                "vector {}", vector["name"]);
        }
    }

    #[test]
    fn parses_and_checks_current_sucp_v1_event_framing() {
        // Схема-валидный конверт 0.1 (WP01): длины ID по схеме (event_id >= 22).
        let raw = r#"{"protocol":"sucp","version":1,"conversation_id":"conv_demo_000000000001","event_id":"evt_demo_0000000000000001","sender_account":"acct_demo_000001","sender_device":"dev_demo_0001","scope":{"kind":"group","group_id":"conv_demo_000000000001","epoch":0},"event_type":"message","content_type":"text/plain","crypto":{"suite":"ECDH-P256+HKDF-SHA256+AES-256-GCM/experimental","nonce":"AAAAAAAAAAAAAAAA"},"ciphertext":"AA=="}"#;
        assert!(validate_sucp_v1_envelope(raw).is_ok());
        let bad = raw.replace("\"version\":1", "\"version\":2");
        assert_eq!(validate_sucp_v1_envelope(&bad), Err(ProtocolError::UnsupportedWireVersion));
        // WP01: неизвестные поля и короткие ID больше не проходят.
        let extra = raw.replace("\"ciphertext\":\"AA==\"", "\"ciphertext\":\"AA==\",\"plaintext\":\"leak\"");
        assert_eq!(validate_sucp_v1_envelope(&extra), Err(ProtocolError::InvalidWireData));
        let short_id = raw.replace("evt_demo_0000000000000001", "evt_demo_short");
        assert_eq!(validate_sucp_v1_envelope(&short_id), Err(ProtocolError::InvalidWireData));
        let malformed = raw[..raw.len() / 2].to_string();
        assert_eq!(validate_sucp_v1_envelope(&malformed), Err(ProtocolError::InvalidWireData));
    }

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
    fn lifecycle_rejects_invalid_transitions_and_recovers_after_transport_loss() {
        let mut s = SessionLifecycle::new();
        assert_eq!(s.status(), SessionStatus::Handshaking);
        assert_eq!(s.transport(), None);
        assert_eq!(s.switch_transport(TransportKind::Relay), Err(ProtocolError::SessionNotActive));
        assert_eq!(s.suspend(), Err(ProtocolError::InvalidTransition));
        assert_eq!(s.resume(TransportKind::Relay), Err(ProtocolError::InvalidTransition));
        assert_eq!(s.activate(TransportKind::PeerToPeer), Ok(()));
        assert_eq!(s.activate(TransportKind::Relay), Err(ProtocolError::InvalidTransition));
        assert_eq!(s.switch_transport(TransportKind::Relay), Ok(()));
        assert_eq!(s.status(), SessionStatus::Active);
        assert_eq!(s.transport(), Some(TransportKind::Relay));
        assert_eq!(s.suspend(), Ok(()));
        assert_eq!(s.status(), SessionStatus::Suspended);
        assert_eq!(s.transport(), None);
        assert_eq!(s.suspend(), Err(ProtocolError::InvalidTransition));
        assert_eq!(s.switch_transport(TransportKind::PeerToPeer), Err(ProtocolError::SessionNotActive));
        assert_eq!(s.resume(TransportKind::PeerToPeer), Ok(()));
        assert_eq!(s.status(), SessionStatus::Active);
        assert_eq!(s.transport(), Some(TransportKind::PeerToPeer));
        s.close();
        assert_eq!(s.status(), SessionStatus::Closed);
        assert_eq!(s.transport(), None);
        assert_eq!(s.resume(TransportKind::Relay), Err(ProtocolError::InvalidTransition));
        assert_eq!(s.activate(TransportKind::Relay), Err(ProtocolError::InvalidTransition));
        s.close();
        assert_eq!(s.status(), SessionStatus::Closed);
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
