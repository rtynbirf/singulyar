//! WP03: TURN credential lifecycle (coturn REST / `use-auth-secret` scheme).
//!
//! Short-lived TURN credentials keep a leaked static password useless: the
//! username is an absolute expiry timestamp in seconds since the UNIX epoch
//! and the credential is `base64(HMAC-SHA1(secret, username))` — the exact
//! wire scheme coturn's `use-auth-secret` mode validates. Both the JS
//! signaling server and this Rust core implement byte-identical issuance,
//! pinned by a shared test vector in both languages.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use hmac::{Hmac, Mac};
use sha1::Sha1;

/// Reasonable policy bounds for TURN credential TTLs (milliseconds).
pub const TURN_TTL_MIN_MS: u64 = 5_000;
pub const TURN_TTL_MAX_MS: u64 = 24 * 60 * 60 * 1_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnCredentials {
    /// Expiry timestamp in seconds since the epoch — the coturn username.
    pub username: String,
    /// `base64(HMAC-SHA1(secret, username))` — the coturn credential.
    pub credential: String,
    /// Issuance instant, milliseconds.
    pub issued_at_ms: u64,
    /// Absolute expiry, milliseconds (`username * 1000`).
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnError {
    EmptySecret,
    SecretTooLong,
    TtlOutOfRange,
    Expired,
    MalformedUsername,
    CredentialMismatch,
}

impl std::fmt::Display for TurnError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::EmptySecret => "TURN secret must not be empty",
            Self::SecretTooLong => "TURN secret exceeds 256 bytes",
            Self::TtlOutOfRange => "TURN credential TTL out of policy bounds",
            Self::Expired => "TURN credentials expired",
            Self::MalformedUsername => "TURN username is not an expiry timestamp",
            Self::CredentialMismatch => "TURN credential does not match the secret",
        };
        f.write_str(text)
    }
}
impl std::error::Error for TurnError {}

fn hmac_sha1(secret: &str, username: &str) -> Result<String, TurnError> {
    if secret.is_empty() {
        return Err(TurnError::EmptySecret);
    }
    if secret.len() > 256 {
        return Err(TurnError::SecretTooLong);
    }
    let mut mac = Hmac::<Sha1>::new_from_slice(secret.as_bytes())
        .map_err(|_| TurnError::EmptySecret)?;
    mac.update(username.as_bytes());
    Ok(BASE64.encode(mac.finalize().into_bytes()))
}

/// Issue short-lived TURN credentials valid until `now_ms + ttl_ms`,
/// truncated to the whole second exactly like coturn's REST scheme.
pub fn issue_turn_credentials(
    secret: &str,
    now_ms: u64,
    ttl_ms: u64,
) -> Result<TurnCredentials, TurnError> {
    if secret.is_empty() {
        return Err(TurnError::EmptySecret);
    }
    if secret.len() > 256 {
        return Err(TurnError::SecretTooLong);
    }
    if ttl_ms < TURN_TTL_MIN_MS || ttl_ms > TURN_TTL_MAX_MS {
        return Err(TurnError::TtlOutOfRange);
    }
    let expires_at_ms = (now_ms + ttl_ms) / 1_000 * 1_000;
    let username = (expires_at_ms / 1_000).to_string();
    let credential = hmac_sha1(secret, &username)?;
    Ok(TurnCredentials {
        username,
        credential,
        issued_at_ms: now_ms,
        expires_at_ms,
    })
}

/// Verify a credential triple: signature first (constant-time), then expiry.
pub fn verify_turn_credentials(
    secret: &str,
    username: &str,
    credential: &str,
    now_ms: u64,
) -> Result<(), TurnError> {
    let expected = hmac_sha1(secret, username)?;
    // hmac::verify_slice performs a constant-time comparison.
    let mut mac = Hmac::<Sha1>::new_from_slice(secret.as_bytes())
        .map_err(|_| TurnError::EmptySecret)?;
    mac.update(username.as_bytes());
    let candidate = BASE64
        .decode(credential.as_bytes())
        .map_err(|_| TurnError::CredentialMismatch)?;
    mac.verify_slice(&candidate)
        .map_err(|_| TurnError::CredentialMismatch)?;
    let expiry_seconds: u64 = username
        .parse()
        .map_err(|_| TurnError::MalformedUsername)?;
    let _ = expected;
    if now_ms >= expiry_seconds.saturating_mul(1_000) {
        return Err(TurnError::Expired);
    }
    Ok(())
}

/// Parse the absolute expiry encoded in a TURN username, milliseconds.
pub fn turn_username_expiry_ms(username: &str) -> Result<u64, TurnError> {
    username
        .parse::<u64>()
        .map(|seconds| seconds.saturating_mul(1_000))
        .map_err(|_| TurnError::MalformedUsername)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cross-language pinned vector: computed once with Node
    /// (`crypto.createHmac("sha1", secret).update(username).digest("base64")`)
    /// and asserted byte-identically here, proving JS and Rust issue the same
    /// coturn credentials from the same secret and window.
    const SECRET: &str = "wp03-turn-secret-vector-0123456789abcdef";
    const USERNAME: &str = "1765300000";
    const EXPECTED_CREDENTIAL: &str = "3icmMQe20N2uF6nnzadPb9l3jOs=";

    fn hmac_expected() -> String {
        hmac_sha1(SECRET, USERNAME).expect("vector computes")
    }

    #[test]
    fn issuance_produces_expiry_username_and_signed_credential() {
        let creds = issue_turn_credentials(SECRET, 1_765_300_000_000, 300_000)
            .expect("credentials issue");
        assert_eq!(creds.username, "1765300300");
        assert_eq!(creds.expires_at_ms, 1_765_300_300_000);
        assert_eq!(
            creds.credential,
            hmac_sha1(SECRET, &creds.username).expect("expected signature computes"),
            "credential is base64(HMAC-SHA1(secret, username))"
        );
        // The pinned cross-language vector lives in its own test below.
    }

    #[test]
    fn verification_accepts_live_and_refuses_expired() {
        let creds = issue_turn_credentials(SECRET, 1_765_300_000_000, 300_000).unwrap();
        verify_turn_credentials(SECRET, &creds.username, &creds.credential, 1_765_300_299_999)
            .expect("one ms before expiry still valid");
        let error = verify_turn_credentials(
            SECRET,
            &creds.username,
            &creds.credential,
            1_765_300_300_000,
        )
        .expect_err("at expiry the credential is dead");
        assert_eq!(error, TurnError::Expired);
    }

    #[test]
    fn verification_refuses_wrong_secret_and_tampered_credential() {
        let creds = issue_turn_credentials(SECRET, 1_765_300_000_000, 300_000).unwrap();
        assert_eq!(
            verify_turn_credentials("another-secret", &creds.username, &creds.credential, 0),
            Err(TurnError::CredentialMismatch)
        );
        let mut tampered = creds.credential.clone();
        tampered.replace_range(0..1, "A");
        assert_eq!(
            verify_turn_credentials(SECRET, &creds.username, &tampered, 0),
            Err(TurnError::CredentialMismatch)
        );
        // A non-numeric username with a self-consistent signature reaches the
        // expiry parse and is refused as malformed (signature first, shape
        // second — the same order coturn validates).
        let signed_malformed = hmac_sha1(SECRET, "not-a-number").expect("hmac computes");
        assert_eq!(
            verify_turn_credentials(SECRET, "not-a-number", &signed_malformed, 0),
            Err(TurnError::MalformedUsername)
        );
        // A non-numeric username with an unrelated credential is refused as
        // a signature mismatch before the shape check runs.
        assert_eq!(
            verify_turn_credentials(SECRET, "not-a-number", &creds.credential, 0),
            Err(TurnError::CredentialMismatch)
        );
    }

    #[test]
    fn rotation_produces_a_new_window_and_new_signature() {
        let first = issue_turn_credentials(SECRET, 1_765_300_000_000, 300_000).unwrap();
        let second = issue_turn_credentials(SECRET, 1_765_300_310_000, 300_000).unwrap();
        assert_ne!(first.username, second.username, "window advanced");
        assert_ne!(first.credential, second.credential, "signature rotated");
        assert!(second.expires_at_ms > first.expires_at_ms);
        // The old window is expired from the perspective of the new one.
        assert_eq!(
            verify_turn_credentials(SECRET, &first.username, &first.credential, second.issued_at_ms),
            Err(TurnError::Expired)
        );
        verify_turn_credentials(SECRET, &second.username, &second.credential, second.issued_at_ms)
            .expect("fresh window verifies");
    }

    #[test]
    fn ttl_bounds_are_enforced() {
        assert_eq!(
            issue_turn_credentials(SECRET, 0, TURN_TTL_MIN_MS - 1).unwrap_err(),
            TurnError::TtlOutOfRange
        );
        assert_eq!(
            issue_turn_credentials(SECRET, 0, TURN_TTL_MAX_MS + 1).unwrap_err(),
            TurnError::TtlOutOfRange
        );
        assert!(issue_turn_credentials(SECRET, 0, TURN_TTL_MIN_MS).is_ok());
        assert!(issue_turn_credentials(SECRET, 0, TURN_TTL_MAX_MS).is_ok());
    }

    #[test]
    fn secret_rules() {
        assert_eq!(
            issue_turn_credentials("", 0, 60_000).unwrap_err(),
            TurnError::EmptySecret
        );
        let long = "x".repeat(257);
        assert_eq!(
            issue_turn_credentials(&long, 0, 60_000).unwrap_err(),
            TurnError::SecretTooLong
        );
        assert_eq!(
            turn_username_expiry_ms("oops"),
            Err(TurnError::MalformedUsername)
        );
        assert_eq!(
            turn_username_expiry_ms("1765300300"),
            Ok(1_765_300_300_000)
        );
    }

    #[test]
    fn cross_language_vector_matches_node_issuance() {
        // The exact credential Node's crypto.createHmac("sha1", secret)
        // .update(username).digest("base64") produces for the frozen pair
        // above. If Rust ever drifts from the JS issuance, this test fails.
        assert_eq!(hmac_expected(), EXPECTED_CREDENTIAL);
        // And the full triple verifies end-to-end against a wall-clock far in
        // the past (the encoded expiry is 2025-12-09T18:26:40Z).
        verify_turn_credentials(SECRET, USERNAME, EXPECTED_CREDENTIAL, 1_764_000_000_000)
            .expect("pinned vector verifies");
        verify_turn_credentials(SECRET, USERNAME, EXPECTED_CREDENTIAL, 1_765_300_100_000)
            .expect_err("pinned vector is expired for a later clock");
    }
}
