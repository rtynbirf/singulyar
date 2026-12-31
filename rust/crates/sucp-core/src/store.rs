//! Crash-safe SQLite delivery journal for SUCP.
//!
//! The journal stores ciphertext envelopes, delivery receipts, replay identities,
//! and monotonic per-direction sequence reservations. It never stores traffic keys.
//! Callers must register each freshly negotiated session with a one-way key
//! fingerprint before reserving nonces. A session ID or traffic-key fingerprint
//! can be registered only once in this database.

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::Duration;

#[derive(Debug)]
pub enum StoreError {
    Database(rusqlite::Error),
    InvalidIdentifier,
    SessionAlreadyRegistered,
    UnknownSession,
    SequenceExhausted,
    InvalidPayload,
    LogicalConflict,
}
impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for StoreError {}
impl From<rusqlite::Error> for StoreError {
    fn from(value: rusqlite::Error) -> Self { Self::Database(value) }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Direction { AToB, BToA }
impl Direction {
    fn as_str(self) -> &'static str {
        match self { Self::AToB => "a2b", Self::BToA => "b2a" }
    }
}

pub struct DeliveryStore { connection: Connection }

fn validate_transport_event_identity(
    tx: &rusqlite::Transaction<'_>,
    transport_event_id: &str,
    event_id: &str,
    session_id: &str,
    epoch: u32,
    direction: Direction,
    sequence: u32,
) -> Result<(), StoreError> {
    let coordinate_owner: Option<String> = tx.query_row(
        "SELECT event_id FROM inbox
         WHERE session_id=?1 AND epoch=?2 AND direction=?3 AND sequence=?4",
        params![session_id, epoch, direction.as_str(), sequence],
        |row| row.get(0),
    ).optional()?;
    if coordinate_owner.as_deref().is_some_and(|owner| owner != event_id) {
        return Err(StoreError::LogicalConflict);
    }

    let by_id: Option<(String,String,u32,String,u32)> = tx.query_row(
        "SELECT event_id,session_id,epoch,direction,sequence FROM transport_events
         WHERE transport_event_id=?1",
        params![transport_event_id],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)),
    ).optional()?;
    let by_coordinates: Option<(String,String,String,u32,String,u32)> = tx.query_row(
        "SELECT transport_event_id,event_id,session_id,epoch,direction,sequence FROM transport_events
         WHERE event_id=?1 AND session_id=?2 AND epoch=?3 AND direction=?4 AND sequence=?5",
        params![event_id,session_id,epoch,direction.as_str(),sequence],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
    ).optional()?;
    let expected=(event_id.to_owned(),session_id.to_owned(),epoch,direction.as_str().to_owned(),sequence);
    let expected_coordinates=(transport_event_id.to_owned(),expected.0.clone(),expected.1.clone(),expected.2,expected.3.clone(),expected.4);
    if by_id.as_ref().is_some_and(|row| row != &expected)
        || by_coordinates.as_ref().is_some_and(|row| row != &expected_coordinates) {
        return Err(StoreError::LogicalConflict);
    }
    Ok(())
}

impl DeliveryStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(10))?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS sessions (
                session_id TEXT PRIMARY KEY NOT NULL,
                epoch INTEGER NOT NULL CHECK(epoch >= 0),
                key_fingerprint BLOB NOT NULL UNIQUE CHECK(length(key_fingerprint) = 32)
             );
             CREATE TABLE IF NOT EXISTS sequence_counters (
                session_id TEXT NOT NULL REFERENCES sessions(session_id),
                epoch INTEGER NOT NULL,
                direction TEXT NOT NULL CHECK(direction IN ('a2b','b2a')),
                next_sequence INTEGER NOT NULL CHECK(next_sequence >= 0),
                PRIMARY KEY(session_id, epoch, direction)
             );
             CREATE TABLE IF NOT EXISTS nonce_ledger (
                session_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                direction TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                PRIMARY KEY(session_id, epoch, direction, sequence)
             );
             CREATE TABLE IF NOT EXISTS outbox (
                event_id TEXT PRIMARY KEY NOT NULL,
                session_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                direction TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                payload TEXT NOT NULL,
                acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
                UNIQUE(session_id, epoch, direction, sequence)
             );
             CREATE TABLE IF NOT EXISTS inbox (
                event_id TEXT PRIMARY KEY NOT NULL,
                session_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                direction TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                payload TEXT NOT NULL,
                UNIQUE(session_id, epoch, direction, sequence)
             );
             CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(acknowledged, event_id);
             CREATE TABLE IF NOT EXISTS logical_outbox (
                event_id TEXT PRIMARY KEY NOT NULL,
                metadata TEXT NOT NULL,
                nonce BLOB NOT NULL CHECK(length(nonce) = 12),
                protected_payload BLOB NOT NULL,
                acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1))
             );
             CREATE TABLE IF NOT EXISTS outbox_attempts (
                attempt_id TEXT PRIMARY KEY NOT NULL,
                event_id TEXT NOT NULL REFERENCES logical_outbox(event_id),
                session_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                direction TEXT NOT NULL CHECK(direction IN ('a2b','b2a')),
                sequence INTEGER NOT NULL,
                payload TEXT NOT NULL,
                acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
                UNIQUE(session_id, epoch, direction, sequence)
             );
             CREATE INDEX IF NOT EXISTS logical_outbox_pending ON logical_outbox(acknowledged, event_id);
             CREATE INDEX IF NOT EXISTS outbox_attempts_pending ON outbox_attempts(acknowledged, event_id);
             CREATE TABLE IF NOT EXISTS application_effects (
                event_id TEXT PRIMARY KEY NOT NULL REFERENCES inbox(event_id),
                nonce BLOB NOT NULL CHECK(length(nonce) = 12),
                protected_payload BLOB NOT NULL,
                state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','completed')),
                lease_owner TEXT,
                lease_until_ms INTEGER,
                attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0)
             );
             CREATE INDEX IF NOT EXISTS application_effects_pending
                ON application_effects(state, lease_until_ms);
             CREATE TABLE IF NOT EXISTS transport_events (
                transport_event_id TEXT PRIMARY KEY NOT NULL,
                event_id TEXT NOT NULL REFERENCES inbox(event_id),
                session_id TEXT NOT NULL,
                epoch INTEGER NOT NULL CHECK(epoch >= 0),
                direction TEXT NOT NULL CHECK(direction IN ('a2b','b2a')),
                sequence INTEGER NOT NULL CHECK(sequence >= 0),
                ack_state TEXT NOT NULL DEFAULT 'pending' CHECK(ack_state IN ('pending','sent')),
                created_at_ms INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
                ack_sent_at_ms INTEGER,
                UNIQUE(event_id, session_id, epoch, direction, sequence)
             );
             CREATE INDEX IF NOT EXISTS transport_events_pending_ack
                ON transport_events(ack_state, created_at_ms);"
        )?;
        let has_ack_confirmation: i64 = connection.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('transport_events') WHERE name='ack_confirmed_at_ms'",
            [],
            |row| row.get(0),
        )?;
        if has_ack_confirmation == 0 {
            connection.execute(
                "ALTER TABLE transport_events ADD COLUMN ack_confirmed_at_ms INTEGER",
                [],
            )?;
        }
        Ok(Self { connection })
    }

    /// Register a fresh cryptographic session. Pass SHA-256(key), not the key.
    /// The UNIQUE constraints reject both session-id reuse and key reuse.
    pub fn register_session(
        &mut self, session_id: &str, epoch: u32, traffic_key: &[u8; 32],
    ) -> Result<(), StoreError> {
        validate_identifier(session_id)?;
        let fingerprint = Sha256::digest(traffic_key);
        let result = self.connection.execute(
            "INSERT INTO sessions(session_id, epoch, key_fingerprint) VALUES(?1, ?2, ?3)",
            params![session_id, epoch, fingerprint.as_slice()],
        );
        match result {
            Ok(_) => Ok(()),
            Err(rusqlite::Error::SqliteFailure(code, _))
                if code.code == rusqlite::ErrorCode::ConstraintViolation =>
                    Err(StoreError::SessionAlreadyRegistered),
            Err(error) => Err(StoreError::Database(error)),
        }
    }

    /// Reserve a nonce sequence in a FULL-synchronous SQLite transaction.
    /// A crash after reservation may leave a gap; it can never cause reuse.
    pub fn reserve_sequence(
        &mut self, session_id: &str, epoch: u32, direction: Direction,
    ) -> Result<u32, StoreError> {
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let registered: Option<u32> = tx.query_row(
            "SELECT epoch FROM sessions WHERE session_id=?1",
            params![session_id], |row| row.get(0),
        ).optional()?;
        if registered != Some(epoch) { return Err(StoreError::UnknownSession); }

        tx.execute(
            "INSERT OR IGNORE INTO sequence_counters(session_id,epoch,direction,next_sequence)
             VALUES(?1,?2,?3,0)",
            params![session_id, epoch, direction.as_str()],
        )?;
        let next: u64 = tx.query_row(
            "SELECT next_sequence FROM sequence_counters
             WHERE session_id=?1 AND epoch=?2 AND direction=?3",
            params![session_id, epoch, direction.as_str()], |row| row.get(0),
        )?;
        let sequence = u32::try_from(next).map_err(|_| StoreError::SequenceExhausted)?;
        tx.execute(
            "UPDATE sequence_counters SET next_sequence=?4
             WHERE session_id=?1 AND epoch=?2 AND direction=?3",
            params![session_id, epoch, direction.as_str(), next + 1],
        )?;
        tx.execute(
            "INSERT INTO nonce_ledger(session_id,epoch,direction,sequence) VALUES(?1,?2,?3,?4)",
            params![session_id, epoch, direction.as_str(), sequence],
        )?;
        tx.commit()?;
        Ok(sequence)
    }

    /// Atomically append a received ciphertext and its replay identity.
    /// Returns true only for the first durable acceptance.
    pub fn accept_inbox(
        &mut self, event_id: &str, session_id: &str, epoch: u32,
        direction: Direction, sequence: u32, payload: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "INSERT OR IGNORE INTO inbox(event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![event_id, session_id, epoch, direction.as_str(), sequence, payload],
        )?;
        tx.commit()?;
        Ok(changed == 1)
    }

    /// Atomically persist an authenticated inbox record and its independent
    /// transport receipt. Replays are idempotent; ACK state survives restart.
    pub fn accept_inbox_with_transport_event(
        &mut self, transport_event_id: &str, event_id: &str, session_id: &str,
        epoch: u32, direction: Direction, sequence: u32, payload: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(transport_event_id)?;
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        validate_transport_event_identity(
            &tx,transport_event_id,event_id,session_id,epoch,direction,sequence,
        )?;
        let changed = tx.execute(
            "INSERT OR IGNORE INTO inbox(event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![event_id, session_id, epoch, direction.as_str(), sequence, payload],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO transport_events(transport_event_id,event_id,session_id,epoch,direction,sequence)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![transport_event_id,event_id,session_id,epoch,direction.as_str(),sequence],
        )?;
        tx.commit()?;
        Ok(changed == 1)
    }

    /// Restore the pending transport ACK for a byte-identical frame that was
    /// already authenticated and committed to inbox before a process restart.
    /// Returns false when this is not the exact previously committed frame;
    /// callers must then authenticate it through the active session.
    pub fn restore_ack_for_exact_replay(
        &mut self, transport_event_id: &str, event_id: &str, session_id: &str,
        epoch: u32, direction: Direction, sequence: u32, payload: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(transport_event_id)?;
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let stored: Option<(String,u32,String,u32,String)> = tx.query_row(
            "SELECT session_id,epoch,direction,sequence,payload FROM inbox WHERE event_id=?1",
            params![event_id],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)),
        ).optional()?;
        let expected=(session_id.to_owned(),epoch,direction.as_str().to_owned(),sequence,payload.to_owned());
        if stored.as_ref() != Some(&expected) {
            tx.commit()?;
            return Ok(false);
        }
        let by_id: Option<(String,String,String,u32,String,u32)> = tx.query_row(
            "SELECT transport_event_id,event_id,session_id,epoch,direction,sequence FROM transport_events WHERE transport_event_id=?1",
            params![transport_event_id],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
        ).optional()?;
        let coords: Option<(String,String,String,u32,String,u32)> = tx.query_row(
            "SELECT transport_event_id,event_id,session_id,epoch,direction,sequence FROM transport_events
             WHERE event_id=?1 AND session_id=?2 AND epoch=?3 AND direction=?4 AND sequence=?5",
            params![event_id,session_id,epoch,direction.as_str(),sequence],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
        ).optional()?;
        let expected_coords=(transport_event_id.to_owned(),event_id.to_owned(),session_id.to_owned(),epoch,direction.as_str().to_owned(),sequence);
        if by_id.as_ref().is_some_and(|row| row != &expected_coords)
            || coords.as_ref().is_some_and(|row| row != &expected_coords) {
            return Err(StoreError::LogicalConflict);
        }
        if by_id.is_none() && coords.is_none() {
            tx.execute(
                "INSERT INTO transport_events(transport_event_id,event_id,session_id,epoch,direction,sequence)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![transport_event_id,event_id,session_id,epoch,direction.as_str(),sequence],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// Mark ACK sent only after the transport reports a successful write.
    pub fn mark_transport_ack_sent(&mut self, transport_event_id: &str) -> Result<bool, StoreError> {
        validate_identifier(transport_event_id)?;
        let changed = self.connection.execute(
            "UPDATE transport_events SET ack_state='sent',
                ack_sent_at_ms=CAST(unixepoch('subsec') * 1000 AS INTEGER)
             WHERE transport_event_id=?1 AND ack_confirmed_at_ms IS NULL",
            params![transport_event_id],
        )?;
        Ok(changed == 1)
    }

    /// Confirm that the peer durably retired the exact logical/transport ACK.
    /// Until this arrives, the receiver keeps replaying the ACK after reconnect.
    pub fn confirm_transport_ack(
        &mut self, transport_event_id: &str, event_id: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(transport_event_id)?;
        validate_identifier(event_id)?;
        let changed = self.connection.execute(
            "UPDATE transport_events SET ack_confirmed_at_ms=CAST(unixepoch('subsec') * 1000 AS INTEGER)
             WHERE transport_event_id=?1 AND event_id=?2 AND ack_confirmed_at_ms IS NULL",
            params![transport_event_id,event_id],
        )?;
        Ok(changed == 1)
    }

    pub fn pending_transport_acks(&self) -> Result<Vec<(String, String)>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT transport_event_id,event_id FROM transport_events
             WHERE ack_confirmed_at_ms IS NULL
               AND (ack_sent_at_ms IS NULL OR ack_sent_at_ms <= CAST(unixepoch('subsec') * 1000 AS INTEGER) - 1000)
             ORDER BY created_at_ms,transport_event_id"
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?,row.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    /// Atomically persist an accepted inbox record and its locally encrypted
    /// application-effect payload. A crash cannot leave an accepted inbox item
    /// without a recoverable effect record.
    pub fn accept_inbox_with_effect(
        &mut self, event_id: &str, session_id: &str, epoch: u32,
        direction: Direction, sequence: u32, payload: &str,
        effect_nonce: &[u8; 12], protected_effect: &[u8],
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        if protected_effect.is_empty() { return Err(StoreError::InvalidPayload); }
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "INSERT OR IGNORE INTO inbox(event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![event_id, session_id, epoch, direction.as_str(), sequence, payload],
        )?;
        if changed == 1 {
            tx.execute(
                "INSERT INTO application_effects(event_id,nonce,protected_payload)
                 VALUES(?1,?2,?3)",
                params![event_id, effect_nonce.as_slice(), protected_effect],
            )?;
        }
        tx.commit()?;
        Ok(changed == 1)
    }

    /// Atomically commit inbox, recoverable application effect, and transport ACK journal.
    pub fn accept_inbox_with_effect_and_transport_event(
        &mut self, transport_event_id: &str, event_id: &str, session_id: &str,
        epoch: u32, direction: Direction, sequence: u32, payload: &str,
        effect_nonce: &[u8; 12], protected_effect: &[u8],
    ) -> Result<bool, StoreError> {
        validate_identifier(transport_event_id)?;
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        if protected_effect.is_empty() { return Err(StoreError::InvalidPayload); }
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Both inbox paths share the same identity/conflict validation before
        // any durable effect is inserted. Returning an error drops the whole
        // transaction, so neither inbox nor application_effects can leak.
        validate_transport_event_identity(
            &tx,transport_event_id,event_id,session_id,epoch,direction,sequence,
        )?;
        let changed = tx.execute(
            "INSERT OR IGNORE INTO inbox(event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![event_id, session_id, epoch, direction.as_str(), sequence, payload],
        )?;
        if changed == 1 {
            tx.execute(
                "INSERT INTO application_effects(event_id,nonce,protected_payload) VALUES(?1,?2,?3)",
                params![event_id, effect_nonce.as_slice(), protected_effect],
            )?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO transport_events(transport_event_id,event_id,session_id,epoch,direction,sequence)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![transport_event_id,event_id,session_id,epoch,direction.as_str(),sequence],
        )?;
        tx.commit()?;
        Ok(changed == 1)
    }
    /// Lease an effect for one worker. Expired leases are reclaimable after a
    /// crash. The downstream effect MUST use event_id as its idempotency key:
    /// a crash after the external commit but before complete() can cause retry.
    pub fn claim_application_effect(
        &mut self, event_id: &str, worker_id: &str, now_ms: u64, lease_ms: u64,
    ) -> Result<Option<(Vec<u8>, Vec<u8>)>, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(worker_id)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE application_effects
             SET state='leased', lease_owner=?2, lease_until_ms=?3, attempts=attempts+1
             WHERE event_id=?1 AND state!='completed'
               AND (state='pending' OR lease_until_ms IS NULL OR lease_until_ms<=?4)",
            params![event_id, worker_id, now_ms.saturating_add(lease_ms), now_ms],
        )?;
        let result = if changed == 1 {
            Some(tx.query_row(
                "SELECT nonce,protected_payload FROM application_effects
                 WHERE event_id=?1 AND lease_owner=?2 AND state='leased'",
                params![event_id, worker_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        } else { None };
        tx.commit()?;
        Ok(result)
    }

    pub fn complete_application_effect(
        &mut self, event_id: &str, worker_id: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(worker_id)?;
        let changed = self.connection.execute(
            "UPDATE application_effects SET state='completed',lease_owner=NULL,lease_until_ms=NULL
             WHERE event_id=?1 AND state='leased' AND lease_owner=?2",
            params![event_id, worker_id],
        )?;
        Ok(changed == 1)
    }

    pub fn release_application_effect(
        &mut self, event_id: &str, worker_id: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(worker_id)?;
        let changed = self.connection.execute(
            "UPDATE application_effects SET state='pending',lease_owner=NULL,lease_until_ms=NULL
             WHERE event_id=?1 AND state='leased' AND lease_owner=?2",
            params![event_id, worker_id],
        )?;
        Ok(changed == 1)
    }

    pub fn pending_application_effects(&self) -> Result<Vec<String>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT event_id FROM application_effects WHERE state!='completed' ORDER BY rowid"
        )?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Persist an encrypted envelope before attempting network transmission.
    pub fn enqueue_outbox(
        &mut self, event_id: &str, session_id: &str, epoch: u32,
        direction: Direction, sequence: u32, payload: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let reserved: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM nonce_ledger
             WHERE session_id=?1 AND epoch=?2 AND direction=?3 AND sequence=?4)",
            params![session_id, epoch, direction.as_str(), sequence], |row| row.get(0),
        )?;
        if !reserved { return Err(StoreError::UnknownSession); }
        let changed = tx.execute(
            "INSERT OR IGNORE INTO outbox(event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![event_id, session_id, epoch, direction.as_str(), sequence, payload],
        )?;
        tx.commit()?;
        Ok(changed == 1)
    }

    /// Persist application metadata and locally AEAD-protected content before a
    /// session ciphertext is created. The local key is supplied by the caller and
    /// is deliberately never written to SQLite.
    pub fn enqueue_logical(
        &mut self, event_id: &str, metadata: &str, nonce: &[u8; 12],
        protected_payload: &[u8],
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        let value: serde_json::Value = serde_json::from_str(metadata).map_err(|_| StoreError::InvalidPayload)?;
        if !value.is_object() || value["event_id"].as_str() != Some(event_id) || protected_payload.is_empty() {
            return Err(StoreError::InvalidPayload);
        }
        let changed = self.connection.execute(
            "INSERT OR IGNORE INTO logical_outbox(event_id,metadata,nonce,protected_payload)
             VALUES(?1,?2,?3,?4)",
            params![event_id, metadata, nonce.as_slice(), protected_payload],
        )?;
        if changed == 0 {
            let existing: (String, Vec<u8>, Vec<u8>) = self.connection.query_row(
                "SELECT metadata,nonce,protected_payload FROM logical_outbox WHERE event_id=?1",
                params![event_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
            )?;
            if existing.0 != metadata || existing.1.as_slice() != nonce.as_slice() || existing.2.as_slice() != protected_payload {
                return Err(StoreError::LogicalConflict);
            }
        }
        Ok(changed == 1)
    }

    pub fn pending_logical(&self) -> Result<Vec<(String, String, Vec<u8>, Vec<u8>)>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT event_id,metadata,nonce,protected_payload FROM logical_outbox
             WHERE acknowledged=0 ORDER BY rowid"
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn supersede_outbox_attempts(&mut self, event_id: &str) -> Result<(), StoreError> {
        // Retire every old ciphertext attempt as one indivisible transition.
        // Otherwise SIGKILL between autocommit UPDATEs can leave an obsolete
        // ciphertext pending after a fresh session has already been negotiated.
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("UPDATE outbox SET acknowledged=1 WHERE event_id=?1", params![event_id])?;
        tx.execute("UPDATE outbox_attempts SET acknowledged=1 WHERE event_id=?1", params![event_id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn enqueue_outbox_attempt(
        &mut self, event_id: &str, attempt_id: &str, session_id: &str, epoch: u32,
        direction: Direction, sequence: u32, payload: &str,
    ) -> Result<bool, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(attempt_id)?;
        validate_identifier(session_id)?;
        serde_json::from_str::<serde_json::Value>(payload).map_err(|_| StoreError::InvalidPayload)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let logical_exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM logical_outbox WHERE event_id=?1 AND acknowledged=0)",
            params![event_id], |row| row.get(0),
        )?;
        let reserved: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM nonce_ledger WHERE session_id=?1 AND epoch=?2 AND direction=?3 AND sequence=?4)",
            params![session_id,epoch,direction.as_str(),sequence], |row| row.get(0),
        )?;
        if !logical_exists || !reserved { return Err(StoreError::UnknownSession); }
        let changed=tx.execute(
            "INSERT OR IGNORE INTO outbox_attempts(attempt_id,event_id,session_id,epoch,direction,sequence,payload)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![attempt_id,event_id,session_id,epoch,direction.as_str(),sequence,payload],
        )?;
        tx.commit()?;
        Ok(changed==1)
    }

    /// Accept a transport ACK only when its transport identity resolves to one
    /// persisted ciphertext attempt for this logical event. A valid ACK retires
    /// the logical message and all superseded attempts in one SQLite transaction.
    pub fn acknowledge_outbox_transport(
        &mut self, event_id: &str, transport_event_id: &str,
    ) -> Result<Option<String>, StoreError> {
        validate_identifier(event_id)?;
        validate_identifier(transport_event_id)?;
        let tx = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut statement = tx.prepare(
            "SELECT attempt_id,session_id,epoch,direction,sequence
             FROM outbox_attempts WHERE event_id=?1"
        )?;
        let rows = statement.query_map(params![event_id], |row| Ok((
            row.get::<_,String>(0)?, row.get::<_,String>(1)?, row.get::<_,u32>(2)?,
            row.get::<_,String>(3)?, row.get::<_,u32>(4)?
        )))?;
        let attempts = rows.collect::<Result<Vec<_>, _>>()?;
        drop(statement);
        let mut matched: Option<String> = None;
        for (attempt_id, session_id, epoch, direction, sequence) in attempts {
            let material = format!("sucp-transport-v1\\0{session_id}\\0{epoch}\\0{direction}\\0{sequence}\\0{event_id}");
            let digest = Sha256::digest(material.as_bytes());
            let suffix = digest[..16].iter().map(|byte| format!("{byte:02x}")).collect::<String>();
            let expected = format!("tx_{suffix}");
            if expected == transport_event_id {
                if matched.replace(attempt_id).is_some() {
                    return Err(StoreError::LogicalConflict);
                }
            }
        }
        let Some(attempt_id) = matched else {
            tx.commit()?;
            return Ok(None);
        };
        tx.execute(
            "UPDATE outbox_attempts SET acknowledged=1 WHERE event_id=?1",
            params![event_id],
        )?;
        tx.execute(
            "UPDATE logical_outbox SET acknowledged=1 WHERE event_id=?1",
            params![event_id],
        )?;
        tx.execute(
            "UPDATE outbox SET acknowledged=1 WHERE event_id=?1",
            params![event_id],
        )?;
        tx.commit()?;
        Ok(Some(attempt_id))
    }

    /// ACKs are idempotent across all ciphertext attempts and the logical message.
    pub fn acknowledge_outbox(&mut self, event_id: &str) -> Result<bool, StoreError> {
        let tx=self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut changed=0usize;
        changed+=tx.execute("UPDATE outbox SET acknowledged=1 WHERE event_id=?1 AND acknowledged=0",params![event_id])?;
        changed+=tx.execute("UPDATE outbox_attempts SET acknowledged=1 WHERE event_id=?1 AND acknowledged=0",params![event_id])?;
        changed+=tx.execute("UPDATE logical_outbox SET acknowledged=1 WHERE event_id=?1 AND acknowledged=0",params![event_id])?;
        tx.commit()?;
        Ok(changed>0)
    }

    pub fn pending_outbox(&self) -> Result<Vec<(String, String)>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT event_id,payload FROM (
                SELECT event_id,payload,rowid AS ordering FROM outbox WHERE acknowledged=0
                UNION ALL
                SELECT event_id,payload,rowid AS ordering FROM outbox_attempts WHERE acknowledged=0
             ) ORDER BY ordering"
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn inbox_contains(&self, event_id: &str) -> Result<bool, StoreError> {
        Ok(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM inbox WHERE event_id=?1)",
            params![event_id], |row| row.get(0),
        )?)
    }

    pub fn inbox_count(&self) -> Result<usize, StoreError> {
        Ok(self.connection.query_row("SELECT COUNT(*) FROM inbox", [], |row| row.get(0))?)
    }

    pub fn pending_logical_count(&self) -> Result<usize, StoreError> {
        Ok(self.connection.query_row(
            "SELECT COUNT(*) FROM logical_outbox WHERE acknowledged=0", [], |row| row.get(0),
        )?)
    }
}

fn validate_identifier(value: &str) -> Result<(), StoreError> {
    if value.is_empty() || value.len() > 128 || !value.is_ascii()
        || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    { return Err(StoreError::InvalidIdentifier); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{BufRead, BufReader, Write}, process::{Command, Stdio}, time::{SystemTime, UNIX_EPOCH}};

    fn db_path(label: &str) -> std::path::PathBuf {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("sucp-{label}-{}-{stamp}.sqlite", std::process::id()))
    }
    fn setup(path: &Path) -> DeliveryStore {
        let mut store = DeliveryStore::open(path).unwrap();
        store.register_session("session_restart_test", 0, &[7u8;32]).unwrap();
        store
    }

    #[test]
    fn crash_writer_child() {
        let Ok(path) = std::env::var("SUCP_CRASH_WRITER_DB") else { return; };
        let mut store = setup(Path::new(&path));
        let sequence = store.reserve_sequence("session_restart_test",0,Direction::AToB).unwrap();
        assert_eq!(sequence,0);
        let payload = r#"{"protocol":"sucp-session","sequence":0,"ciphertext":"AA=="}"#;
        assert!(store.enqueue_outbox("evt_restart_1","session_restart_test",0,Direction::AToB,0,payload).unwrap());
        assert!(store.accept_inbox_with_transport_event(
            "tx_restart_ack_1","evt_received_1","session_restart_test",0,
            Direction::BToA,0,payload
        ).unwrap());
        // Simulate a logical message durably queued before any network send.
        let metadata = r#"{"event_id":"evt_logical_crash_1","event_type":"message"}"#;
        assert!(store.enqueue_logical("evt_logical_crash_1",metadata,&[4u8;12],b"protected logical payload").unwrap());
        println!("READY");
        let _=std::io::stdout().flush();
        loop { std::thread::sleep(Duration::from_secs(60)); }
    }

    #[test]
    fn committed_state_survives_sigkill_and_reopen() {
        let path = db_path("restart");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact","store::tests::crash_writer_child","--nocapture"])
            .env("SUCP_CRASH_WRITER_DB",&path)
            .stdout(Stdio::piped())
            .spawn().unwrap();
        let mut output=BufReader::new(child.stdout.take().unwrap());
        let mut ready=false;
        loop {
            let mut line=String::new();
            if output.read_line(&mut line).unwrap()==0 { break; }
            if line.trim()=="READY" { ready=true; break; }
        }
        assert!(ready,"child must commit and signal readiness before forced termination");
        child.kill().unwrap();
        let killed=child.wait().unwrap();
        assert!(!killed.success(),"child must be terminated before graceful exit");
        let mut recovered = DeliveryStore::open(&path).unwrap();
        assert_eq!(recovered.pending_outbox().unwrap().len(),1);
        assert!(recovered.inbox_contains("evt_received_1").unwrap());
        assert_eq!(
            recovered.pending_transport_acks().unwrap(),
            vec![("tx_restart_ack_1".to_owned(),"evt_received_1".to_owned())]
        );
        assert!(recovered.mark_transport_ack_sent("tx_restart_ack_1").unwrap());
        assert!(recovered.pending_transport_acks().unwrap().is_empty());
        std::thread::sleep(Duration::from_millis(1050));
        assert_eq!(recovered.pending_transport_acks().unwrap(),
            vec![("tx_restart_ack_1".to_owned(),"evt_received_1".to_owned())]);
        assert!(recovered.confirm_transport_ack("tx_restart_ack_1","evt_received_1").unwrap());
        assert!(recovered.pending_transport_acks().unwrap().is_empty());
        let logical = recovered.pending_logical().unwrap();
        assert_eq!(logical.len(),1);
        assert_eq!(logical[0].0,"evt_logical_crash_1");
        assert_eq!(logical[0].3.as_slice(),b"protected logical payload");
        assert_eq!(recovered.reserve_sequence("session_restart_test",0,Direction::AToB).unwrap(),1);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn superseding_ciphertext_attempts_retires_all_transports() {
        let path = db_path("supersede");
        let mut store = setup(&path);
        let seq = store.reserve_sequence("session_restart_test", 0, Direction::AToB).unwrap();
        let payload = r#"{"protocol":"sucp-session","event_id":"evt_supersede_1","sequence":0,"ciphertext":"old"}"#;
        assert!(store.enqueue_outbox(
            "evt_supersede_1", "session_restart_test", 0, Direction::AToB, seq, payload
        ).unwrap());
        assert!(store.enqueue_logical(
            "evt_supersede_1",
            r#"{"event_id":"evt_supersede_1","event_type":"message"}"#,
            &[9u8;12], b"protected"
        ).unwrap());
        assert!(store.enqueue_outbox_attempt(
            "evt_supersede_1", "attempt_old_1", "session_restart_test", 0,
            Direction::AToB, seq, payload
        ).unwrap());
        assert_eq!(store.pending_outbox().unwrap().len(), 2);
        store.supersede_outbox_attempts("evt_supersede_1").unwrap();
        assert!(store.pending_outbox().unwrap().is_empty());
        assert_eq!(store.pending_logical_count().unwrap(), 1);
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn transport_event_identity_conflicts_fail_closed_without_partial_writes() {
        let path = db_path("transport-identity-conflicts");
        let mut store = setup(&path);
        let payload = r#"{"protocol":"sucp-session","ciphertext":"AA=="}"#;

        assert!(store.accept_inbox_with_transport_event(
            "tx_identity_1", "evt_identity_1", "session_restart_test", 0,
            Direction::BToA, 10, payload,
        ).unwrap());

        // Exact retry is idempotent.
        assert!(!store.accept_inbox_with_transport_event(
            "tx_identity_1", "evt_identity_1", "session_restart_test", 0,
            Direction::BToA, 10, payload,
        ).unwrap());

        // Same transport ID cannot be rebound to another logical event.
        assert!(matches!(store.accept_inbox_with_transport_event(
            "tx_identity_1", "evt_identity_2", "session_restart_test", 0,
            Direction::BToA, 11, payload,
        ), Err(StoreError::LogicalConflict)));

        // Same authenticated coordinates cannot be claimed by another event.
        assert!(matches!(store.accept_inbox_with_transport_event(
            "tx_identity_2", "evt_identity_2", "session_restart_test", 0,
            Direction::BToA, 10, payload,
        ), Err(StoreError::LogicalConflict)));

        // Same event and coordinates cannot be rebound to a different transport ID.
        assert!(matches!(store.accept_inbox_with_transport_event(
            "tx_identity_2", "evt_identity_1", "session_restart_test", 0,
            Direction::BToA, 10, payload,
        ), Err(StoreError::LogicalConflict)));

        let inbox_count: i64 = store.connection.query_row(
            "SELECT COUNT(*) FROM inbox", [], |row| row.get(0),
        ).unwrap();
        let transport_count: i64 = store.connection.query_row(
            "SELECT COUNT(*) FROM transport_events", [], |row| row.get(0),
        ).unwrap();
        assert_eq!(inbox_count, 1, "conflicting attempts must not append inbox rows");
        assert_eq!(transport_count, 1, "conflicting attempts must not append ACK rows");

        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn transport_event_and_ack_state_are_independent_and_survive_reopen() {
        let path = db_path("transport-events");
        let mut store = setup(&path);
        let payload = r#"{"ciphertext":"AA=="}"#;
        assert!(store.accept_inbox_with_transport_event(
            "tx_evt_1", "evt_logical_1", "session_restart_test", 0,
            Direction::BToA, 4, payload,
        ).unwrap());
        assert!(!store.accept_inbox_with_transport_event(
            "tx_evt_1", "evt_logical_1", "session_restart_test", 0,
            Direction::BToA, 4, payload,
        ).unwrap());
        assert_eq!(store.pending_transport_acks().unwrap().len(), 1);
        drop(store);
        let mut recovered = DeliveryStore::open(&path).unwrap();
        assert_eq!(recovered.pending_transport_acks().unwrap().len(), 1);
        assert!(recovered.mark_transport_ack_sent("tx_evt_1").unwrap());
        assert!(recovered.mark_transport_ack_sent("tx_evt_1").unwrap());
        std::thread::sleep(Duration::from_millis(1050));
        assert_eq!(recovered.pending_transport_acks().unwrap().len(),1);
        assert!(!recovered.confirm_transport_ack("tx_evt_1","evt_wrong").unwrap());
        assert_eq!(recovered.pending_transport_acks().unwrap().len(),1);
        assert!(recovered.confirm_transport_ack("tx_evt_1","evt_logical_1").unwrap());
        assert!(!recovered.confirm_transport_ack("tx_evt_1","evt_logical_1").unwrap());
        assert!(recovered.pending_transport_acks().unwrap().is_empty());
        drop(recovered);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }
    #[test]
    fn transport_ack_must_match_the_exact_persisted_attempt() {
        let path = db_path("attempt-ack-binding");
        let mut store = setup(&path);
        let seq = store.reserve_sequence("session_restart_test", 0, Direction::AToB).unwrap();
        let metadata = r#"{"event_id":"evt_attempt_ack","event_type":"message"}"#;
        assert!(store.enqueue_logical("evt_attempt_ack", metadata, &[3u8;12], b"protected").unwrap());
        let payload = r#"{"event_id":"evt_attempt_ack","session_id":"session_restart_test","epoch":0,"direction":"a2b","sequence":0}"#;
        assert!(store.enqueue_outbox_attempt(
            "evt_attempt_ack", "attempt_exact_1", "session_restart_test", 0,
            Direction::AToB, seq, payload
        ).unwrap());
        let envelope: serde_json::Value = serde_json::from_str(payload).unwrap();
        let transport_id = crate::durable::DurableLinkSession::transport_event_id(&envelope).unwrap();
        assert_eq!(
            store.acknowledge_outbox_transport("evt_attempt_ack", "tx_wrong_attempt").unwrap(),
            None
        );
        assert_eq!(store.pending_logical_count().unwrap(), 1);
        assert_eq!(
            store.acknowledge_outbox_transport("evt_attempt_ack", &transport_id).unwrap(),
            Some("attempt_exact_1".to_owned())
        );
        assert_eq!(store.pending_logical_count().unwrap(), 0);
        assert_eq!(
            store.acknowledge_outbox_transport("evt_attempt_ack", &transport_id).unwrap(),
            Some("attempt_exact_1".to_owned())
        );
        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn acknowledgements_and_inbox_replay_are_idempotent() {
        let path = db_path("idempotency");
        let mut store = setup(&path);
        let payload = r#"{"ciphertext":"AA=="}"#;
        assert_eq!(store.reserve_sequence("session_restart_test",0,Direction::AToB).unwrap(),0);
        assert!(store.enqueue_outbox("evt_out_1","session_restart_test",0,Direction::AToB,0,payload).unwrap());
        assert!(store.acknowledge_outbox("evt_out_1").unwrap());
        assert!(!store.acknowledge_outbox("evt_out_1").unwrap());
        assert!(store.pending_outbox().unwrap().is_empty());
        assert!(store.accept_inbox("evt_in_1","session_restart_test",0,Direction::BToA,0,payload).unwrap());
        assert!(!store.accept_inbox("evt_in_1","session_restart_test",0,Direction::BToA,0,payload).unwrap());
        // A second event cannot claim the same session/direction/sequence.
        assert!(!store.accept_inbox("evt_in_2","session_restart_test",0,Direction::BToA,0,payload).unwrap());
        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn logical_outbox_survives_reopen_and_rejects_event_id_content_conflicts() {
        let path=db_path("logical");
        let mut store=setup(&path);
        let nonce=[3u8;12];
        let metadata=r#"{"event_id":"evt_logical_1","event_type":"message"}"#;
        assert!(store.enqueue_logical("evt_logical_1",metadata,&nonce,b"protected bytes").unwrap());
        assert!(!store.enqueue_logical("evt_logical_1",metadata,&nonce,b"protected bytes").unwrap());
        assert!(matches!(store.enqueue_logical("evt_logical_1",metadata,&nonce,b"different"),Err(StoreError::LogicalConflict)));
        drop(store);
        let recovered=DeliveryStore::open(&path).unwrap();
        let pending=recovered.pending_logical().unwrap();
        assert_eq!(pending.len(),1);
        assert_eq!(pending[0].0,"evt_logical_1");
        assert_eq!(pending[0].3.as_slice(),b"protected bytes");
        drop(recovered);
        let _=std::fs::remove_file(&path);
    }

    #[test]
    fn application_effect_leases_recover_after_crash_and_complete_once() {
        let path = db_path("effects");
        let mut store = setup(&path);
        let payload = r#"{"ciphertext":"AA=="}"#;
        assert!(store.accept_inbox_with_effect(
            "evt_effect_1", "session_restart_test", 0, Direction::BToA, 7,
            payload, &[9u8;12], b"locally-encrypted-effect",
        ).unwrap());
        assert!(!store.accept_inbox_with_effect(
            "evt_effect_1", "session_restart_test", 0, Direction::BToA, 7,
            payload, &[9u8;12], b"locally-encrypted-effect",
        ).unwrap());
        assert!(store.claim_application_effect("evt_effect_1","worker-a",100,50).unwrap().is_some());
        assert!(store.claim_application_effect("evt_effect_1","worker-b",120,50).unwrap().is_none());
        assert!(store.claim_application_effect("evt_effect_1","worker-b",151,50).unwrap().is_some());
        assert!(!store.complete_application_effect("evt_effect_1","worker-a").unwrap());
        assert!(store.complete_application_effect("evt_effect_1","worker-b").unwrap());
        assert!(store.claim_application_effect("evt_effect_1","worker-c",500,50).unwrap().is_none());
        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn session_ids_and_traffic_key_fingerprints_cannot_be_reused() {
        let path = db_path("key-reuse");
        let mut store = setup(&path);
        assert!(matches!(store.register_session("session_restart_test",0,&[8u8;32]),Err(StoreError::SessionAlreadyRegistered)));
        assert!(matches!(store.register_session("session_new",0,&[7u8;32]),Err(StoreError::SessionAlreadyRegistered)));
        assert!(matches!(store.register_session("session_new",0,&[9u8;32]),Ok(())));
        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn sequence_worker_child() {
        let Ok(path) = std::env::var("SUCP_SEQUENCE_WORKER_DB") else { return; };
        let count: usize = std::env::var("SUCP_SEQUENCE_WORKER_COUNT").unwrap().parse().unwrap();
        let mut store = DeliveryStore::open(path).unwrap();
        for _ in 0..count {
            let sequence = store.reserve_sequence("session_restart_test", 0, Direction::AToB).unwrap();
            println!("SEQ:{sequence}");
            let _ = std::io::stdout().flush();
        }
    }

    #[test]
    fn independent_processes_reserve_disjoint_monotonic_sequences() {
        let path = db_path("multi-process-sequences");
        drop(setup(&path));
        let spawn_worker = || {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "store::tests::sequence_worker_child", "--nocapture"])
                .env("SUCP_SEQUENCE_WORKER_DB", &path)
                .env("SUCP_SEQUENCE_WORKER_COUNT", "32")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn().unwrap()
        };
        let first = spawn_worker();
        let second = spawn_worker();
        let first_output = first.wait_with_output().unwrap();
        let second_output = second.wait_with_output().unwrap();
        assert!(first_output.status.success(), "first worker failed: {}", String::from_utf8_lossy(&first_output.stderr));
        assert!(second_output.status.success(), "second worker failed: {}", String::from_utf8_lossy(&second_output.stderr));
        let first_text=String::from_utf8(first_output.stdout).unwrap();
        let second_text=String::from_utf8(second_output.stdout).unwrap();
        let mut sequences=first_text.lines().chain(second_text.lines())
            .filter_map(|line| line.strip_prefix("SEQ:"))
            .map(|value| value.parse::<u32>().unwrap()).collect::<Vec<_>>();
        sequences.sort_unstable();
        assert_eq!(sequences, (0..64).collect::<Vec<_>>(), "concurrent processes must never reserve the same sequence");
        drop(DeliveryStore::open(&path).unwrap());
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn exact_inbox_replay_restores_missing_pending_transport_ack() {
        let path = db_path("restore-exact-ack");
        let mut store = setup(&path);
        let payload = r#"{"event_id":"evt_restore","ciphertext":"AA=="}"#;
        assert!(store.accept_inbox(
            "evt_restore","session_restart_test",0,Direction::BToA,9,payload,
        ).unwrap());
        assert!(store.restore_ack_for_exact_replay(
            "tx_restore","evt_restore","session_restart_test",0,Direction::BToA,9,payload,
        ).unwrap());
        assert!(store.restore_ack_for_exact_replay(
            "tx_restore","evt_restore","session_restart_test",0,Direction::BToA,9,payload,
        ).unwrap());
        assert_eq!(store.pending_transport_acks().unwrap(),vec![("tx_restore".to_owned(),"evt_restore".to_owned())]);
        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn transport_event_identity_and_coordinate_conflicts_fail_closed() {
        let path = db_path("transport-conflicts");
        let mut store = setup(&path);
        let payload = r#"{"ciphertext":"AA=="}"#;
        assert!(store.accept_inbox_with_transport_event(
            "tx_conflict","evt_conflict","session_restart_test",0,Direction::BToA,10,payload,
        ).unwrap());
        assert!(matches!(store.accept_inbox_with_transport_event(
            "tx_conflict","evt_other","session_restart_test",0,Direction::BToA,11,payload,
        ),Err(StoreError::LogicalConflict)));
        assert!(matches!(store.accept_inbox_with_transport_event(
            "tx_other","evt_conflict","session_restart_test",0,Direction::BToA,10,payload,
        ),Err(StoreError::LogicalConflict)));
        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn effect_inbox_path_rejects_transport_conflicts_without_partial_commit() {
        let path = db_path("effect-transport-conflicts");
        let mut store = setup(&path);
        let payload = r#"{"ciphertext":"AA=="}"#;
        let nonce = [9u8; 12];
        assert!(store.accept_inbox_with_effect_and_transport_event(
            "tx_effect_conflict","evt_effect_conflict","session_restart_test",0,
            Direction::BToA,10,payload,&nonce,b"protected-effect",
        ).unwrap());
        assert!(!store.accept_inbox_with_effect_and_transport_event(
            "tx_effect_conflict","evt_effect_conflict","session_restart_test",0,
            Direction::BToA,10,payload,&nonce,b"protected-effect",
        ).unwrap());

        // Reusing a transport ID for another logical event must fail before
        // inbox/effect insertion, even when the sequence coordinates differ.
        assert!(matches!(store.accept_inbox_with_effect_and_transport_event(
            "tx_effect_conflict","evt_effect_other","session_restart_test",0,
            Direction::BToA,11,payload,&nonce,b"other-effect",
        ),Err(StoreError::LogicalConflict)));
        // A second transport ID cannot claim the already-used coordinate tuple.
        assert!(matches!(store.accept_inbox_with_effect_and_transport_event(
            "tx_effect_other","evt_effect_conflict","session_restart_test",0,
            Direction::BToA,10,payload,&nonce,b"other-effect",
        ),Err(StoreError::LogicalConflict)));

        assert_eq!(store.inbox_count().unwrap(),1);
        assert_eq!(
            store.pending_application_effects().unwrap(),
            vec!["evt_effect_conflict".to_owned()],
        );
        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    // A spawned test binary is the libtest harness, which writes its own
    // preamble ("\nrunning 1 test\n") and trailing status lines to worker
    // stdout around the worker's markers. Reading exactly one line therefore
    // races the harness preamble instead of the marker: the SIGKILL recovery
    // test used to read the lone preamble newline, fall into a failure branch
    // that wait()s a worker looping forever, and hang until the CI job
    // timeout. Read until a line carrying the expected marker prefix.
    fn read_worker_marker(reader:&mut BufReader<std::process::ChildStdout>,prefix:&str)->String {
        let mut line=String::new();
        loop {
            line.clear();
            let read=reader.read_line(&mut line).unwrap();
            if read==0 {
                panic!("worker closed stdout before emitting a line starting with {prefix:?}");
            }
            if line.trim_start().starts_with(prefix) {
                return line;
            }
        }
    }

    // Child-process endpoint for the two-database ACK recovery integration test.
    // stdin/stdout stand in for a newly established authenticated transport.
    #[test]
    fn ack_recovery_process_worker() {
        let Ok(role)=std::env::var("SUCP_ACK_RECOVERY_ROLE") else { return; };
        let path=std::env::var("SUCP_ACK_RECOVERY_DB").unwrap();
        let event_id="evt_two_process_recovery";
        let payload=r#"{"event_id":"evt_two_process_recovery","session_id":"session_restart_test","epoch":0,"direction":"a2b","sequence":0,"ciphertext":"AA=="}"#;
        let transport_id=crate::durable::DurableLinkSession::transport_event_id(
            &serde_json::from_str(payload).unwrap()
        ).unwrap();
        if role=="receiver_commit" {
            let mut receiver=setup(Path::new(&path));
            assert!(receiver.accept_inbox_with_transport_event(
                &transport_id,event_id,"session_restart_test",0,Direction::AToB,0,payload,
            ).unwrap());
            println!("INBOX_COMMITTED");
            let _=std::io::stdout().flush();
            loop { std::thread::sleep(std::time::Duration::from_secs(60)); }
        } else if role=="receiver_replay" {
            let mut receiver=DeliveryStore::open(&path).unwrap();
            let pending=receiver.pending_transport_acks().unwrap();
            assert_eq!(pending,vec![(transport_id.to_owned(),event_id.to_owned())]);
            assert!(receiver.mark_transport_ack_sent(&transport_id).unwrap());
            println!("ACK:{transport_id}:{event_id}");
            let _=std::io::stdout().flush();
            let mut line=String::new();
            BufReader::new(std::io::stdin()).read_line(&mut line).unwrap();
            assert_eq!(line.trim(),format!("ACK-CONFIRM:{transport_id}:{event_id}"));
            assert!(receiver.confirm_transport_ack(&transport_id,event_id).unwrap());
            println!("ACK_CONFIRMED");
            let _=std::io::stdout().flush();
        } else if role=="sender" {
            let mut sender=DeliveryStore::open(&path).unwrap();
            let mut line=String::new();
            BufReader::new(std::io::stdin()).read_line(&mut line).unwrap();
            assert_eq!(line.trim(),format!("ACK:{transport_id}:{event_id}"));
            let attempt=sender.acknowledge_outbox_transport(event_id,&transport_id).unwrap();
            assert_eq!(attempt.as_deref(),Some("attempt_two_process_recovery"));
            println!("ACK-CONFIRM:{transport_id}:{event_id}");
            let _=std::io::stdout().flush();
        } else {
            panic!("unknown ACK recovery worker role: {role}");
        }
    }

    #[test]
    fn ack_recovery_survives_sigkill_across_two_processes_and_two_sqlite_databases() {
        let sender_db=db_path("ack-sender");
        let receiver_db=db_path("ack-receiver");
        // Sender has a durable logical event and one exact ciphertext attempt.
        let mut sender=setup(&sender_db);
        assert!(sender.enqueue_logical(
            "evt_two_process_recovery",
            r#"{"event_id":"evt_two_process_recovery","event_type":"message"}"#,
            &[5u8;12],b"protected sender payload",
        ).unwrap());
        assert_eq!(sender.reserve_sequence("session_restart_test",0,Direction::AToB).unwrap(),0);
        let attempt_payload=r#"{"event_id":"evt_two_process_recovery","session_id":"session_restart_test","epoch":0,"direction":"a2b","sequence":0,"ciphertext":"AA=="}"#;
        let transport_id=crate::durable::DurableLinkSession::transport_event_id(
            &serde_json::from_str(attempt_payload).unwrap()
        ).unwrap();
        assert!(sender.enqueue_outbox_attempt(
            "evt_two_process_recovery","attempt_two_process_recovery",
            "session_restart_test",0,Direction::AToB,0,attempt_payload,
        ).unwrap());
        drop(sender);

        let worker=std::env::current_exe().unwrap();
        let spawn_worker=|role:&str,db:&std::path::Path| {
            Command::new(&worker)
                .args(["--exact","store::tests::ack_recovery_process_worker","--nocapture"])
                .env("SUCP_ACK_RECOVERY_ROLE",role)
                .env("SUCP_ACK_RECOVERY_DB",db)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit())
                .spawn().unwrap()
        };

        // Receiver commits inbox+transport event, then is killed before ACK.
        let mut receiver=spawn_worker("receiver_commit",&receiver_db);
        let mut receiver_out=BufReader::new(receiver.stdout.take().unwrap());
        let _line=read_worker_marker(&mut receiver_out,"INBOX_COMMITTED");
        receiver.kill().unwrap(); // Child::kill is SIGKILL on Unix.
        let killed=receiver.wait().unwrap();
        assert!(!killed.success(),"receiver must be forcibly terminated after durable inbox commit");

        // A new receiver process opens its own SQLite DB and replays the ACK.
        let mut receiver=spawn_worker("receiver_replay",&receiver_db);
        let mut receiver_out=BufReader::new(receiver.stdout.take().unwrap());
        let line=read_worker_marker(&mut receiver_out,&format!("ACK:{transport_id}:"));
        assert_eq!(line.trim(),format!("ACK:{transport_id}:evt_two_process_recovery"));

        // Independent sender process opens a different SQLite DB and commits
        // retirement only when the ACK resolves to its exact attempt.
        let mut sender=spawn_worker("sender",&sender_db);
        sender.stdin.as_mut().unwrap().write_all(line.as_bytes()).unwrap();
        sender.stdin.as_mut().unwrap().flush().unwrap();
        let mut sender_out=BufReader::new(sender.stdout.take().unwrap());
        let confirm=read_worker_marker(&mut sender_out,"ACK-CONFIRM:");
        assert_eq!(confirm.trim(),format!("ACK-CONFIRM:{transport_id}:evt_two_process_recovery"));
        assert!(sender.wait().unwrap().success());

        // The receiver durably records ACK-CONFIRM and stops replaying.
        receiver.stdin.as_mut().unwrap().write_all(confirm.as_bytes()).unwrap();
        receiver.stdin.as_mut().unwrap().flush().unwrap();
        let line=read_worker_marker(&mut receiver_out,"ACK_CONFIRMED");
        assert_eq!(line.trim(),"ACK_CONFIRMED");
        assert!(receiver.wait().unwrap().success());

        let sender=DeliveryStore::open(&sender_db).unwrap();
        assert_eq!(sender.pending_logical_count().unwrap(),0);
        assert!(sender.pending_outbox().unwrap().is_empty());
        drop(sender);
        let receiver=DeliveryStore::open(&receiver_db).unwrap();
        assert_eq!(receiver.inbox_count().unwrap(),1);
        assert!(receiver.pending_transport_acks().unwrap().is_empty());
        drop(receiver);
        for path in [&sender_db,&receiver_db] {
            let _=std::fs::remove_file(path);
            let _=std::fs::remove_file(path.with_extension("sqlite-wal"));
            let _=std::fs::remove_file(path.with_extension("sqlite-shm"));
        }
    }

}
