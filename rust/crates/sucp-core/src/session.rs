//! SUCP-SESSION-1 wire-compatible authenticated ephemeral session.
//! The wire transcript, JWK fields, signatures, HKDF labels and confirmation
//! messages mirror СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-crypto.js.
use crate::crypto::{aes256gcm_decrypt, aes256gcm_encrypt, ed25519_sign, ed25519_verify, p256_ecdh, session_hkdf, CryptoError};
use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine};
use hmac::{Hmac, Mac};
use hkdf::Hkdf;
use p256::{SecretKey, elliptic_curve::sec1::ToEncodedPoint};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionError { State, InvalidMessage, Authentication, KeyDerivation, Crypto(CryptoError) }
impl From<CryptoError> for SessionError { fn from(e: CryptoError) -> Self { Self::Crypto(e) } }
impl std::fmt::Display for SessionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{self:?}") }
}
impl std::error::Error for SessionError {}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Ed25519Jwk {
    pub crv: String, pub kty: String, pub x: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub key_ops: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub ext: Option<bool>,
    #[serde(flatten)] pub extra: BTreeMap<String, Value>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct P256Jwk {
    pub crv: String, pub kty: String, pub x: String, pub y: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub key_ops: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub ext: Option<bool>,
    #[serde(flatten)] pub extra: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub protocol: String,
    pub session_id: String,
    pub nonce: String,
    pub context: Value,
    pub ephemeral_public_key: P256Jwk,
    pub signing_public_key: Ed25519Jwk,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub protocol: String,
    pub session_id: String,
    pub offer_nonce: String,
    pub nonce: String,
    pub ephemeral_public_key: P256Jwk,
    pub signing_public_key: Ed25519Jwk,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SignedOffer { pub offer: Offer, pub signature: String }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SignedAnswer { pub answer: Answer, pub signature: String }

/// A peer identity accepted only after its signed LINK key package and
/// independently supplied fingerprint have both been verified.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrustedIdentity {
    pub ecdh_public_key: P256Jwk,
    pub signing_public_key: Ed25519Jwk,
    signing_bytes: [u8; 32],
    fingerprint: String,
}
/// Derive the long-lived static ECDH identity key from the stable identity seed.
/// This is domain-separated from Ed25519 signing and from all ephemeral session keys.
/// Rejection sampling avoids modulo bias and makes the public fingerprint stable
/// across process restarts without persisting an unencrypted private key.
fn static_identity_ecdh(identity_seed: &[u8;32]) -> Result<SecretKey, SessionError> {
    let hk = Hkdf::<Sha256>::new(Some(b"SUCP-IDENTITY-1/P256"), identity_seed);
    for counter in 0u32..=u32::MAX {
        let mut candidate = [0u8;32];
        let info = format!("SUCP/IDENTITY/P256/{counter}");
        hk.expand(info.as_bytes(), &mut candidate).map_err(|_| SessionError::KeyDerivation)?;
        if let Ok(secret) = SecretKey::from_slice(&candidate) {
            candidate.fill(0);
            return Ok(secret);
        }
        candidate.fill(0);
    }
    Err(SessionError::KeyDerivation)
}

/// Sign the stable logical identity commitment used by the Relay mailbox.
/// SUCP identity commitment v2 signs causal parents with the logical ID,
/// sender identity and plaintext digest. The same canonical parent set must
/// survive re-encryption, retry, Relay recovery and history reconciliation.
/// Parent references are sorted and unique before canonical serialization.
/// The Relay independently verifies the same v2 payload before mailbox commit.
/// Device revocation is resolved separately at every Relay publish boundary.
/// The release gate must consume Rust, browser, Relay and recovery results from one HEAD.
/// Its CI summary is explicit and fails closed if any required matrix is missing.
pub fn create_identity_commitment_proof(
    identity_seed: &[u8;32], logical_message_id: &str, conversation_id: &str,
    sender_account: &str, sender_device: &str, event_type: &str, content_commitment: &str,
    causal_parent_ids: &[String]
) -> Result<Value, SessionError> {
    let Some(digest) = content_commitment.strip_prefix("sha256:") else {
        return Err(SessionError::InvalidMessage);
    };
    if logical_message_id.is_empty() || conversation_id.is_empty() || sender_account.is_empty()
        || sender_device.is_empty() || event_type.is_empty()
        || digest.len() != 64
        || !digest.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        || causal_parent_ids.iter().any(|id| id.is_empty() || id.len() < 16 || id.len() > 128
            || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'))
        || causal_parent_ids.iter().collect::<std::collections::HashSet<_>>().len() != causal_parent_ids.len()
        || causal_parent_ids.windows(2).any(|pair| pair[0] >= pair[1]) {
        return Err(SessionError::InvalidMessage);
    }
    let payload = json!({
        "protocol":"SUCP-IDENTITY-COMMITMENT-2",
        "logical_message_id":logical_message_id,
        "conversation_id":conversation_id,
        "sender_account":sender_account,
        "sender_device":sender_device,
        "event_type":event_type,
        "content_commitment":content_commitment,
        "causal_parent_ids":causal_parent_ids
    });
    let signature = sign_seed(identity_seed, &canonical(&payload)?);
    Ok(json!({"algorithm":"Ed25519","publicKey":identity_jwk(identity_seed),"signature":signature}))
}

/// Build the same public identity package published by the JavaScript LINK client.
/// The identity fingerprint is stable for the lifetime of identity_seed, including restarts.
pub fn create_identity_key_package(
    identity_seed: &[u8;32], account: &str, device: &str, name: &str, link_id: &str, issued_at: u64
) -> Result<(Value, Value), SessionError> {
    let static_ecdh = static_identity_ecdh(identity_seed)?;
    let ecdh = p256_jwk(&static_ecdh)?;
    let signing = identity_jwk(identity_seed);
    let fingerprint = fingerprint_for_keys(&ecdh,&signing)?;
    let payload = json!({
        "protocol":"SUCP-IDENTITY-1","account":account,"device":device,"name":name,
        "linkId":link_id,"publicKey":ecdh,"signingPublicKey":signing,
        "fingerprint":fingerprint,"issuedAt":issued_at
    });
    let proof = json!({"algorithm":"Ed25519","publicKey":signing,
        "signature":sign_seed(identity_seed,&canonical(&payload)?)});
    Ok((payload,proof))
}

impl TrustedIdentity {
    /// Verify the signed SUCP-IDENTITY-1 package and pin its full JS-compatible
    /// SHA-256 fingerprint. The expected fingerprint must come from an
    /// independent trusted channel (QR, voice, in-person comparison, etc.).
    pub fn from_signed_key_package(payload: Value, proof: Value, expected_fingerprint: &str) -> Result<Self, SessionError> {
        if payload["protocol"] != "SUCP-IDENTITY-1" || proof["algorithm"] != "Ed25519" {
            return Err(SessionError::InvalidMessage);
        }
        let ecdh: P256Jwk = serde_json::from_value(payload["publicKey"].clone())
            .map_err(|_| SessionError::InvalidMessage)?;
        let signing: Ed25519Jwk = serde_json::from_value(payload["signingPublicKey"].clone())
            .map_err(|_| SessionError::InvalidMessage)?;
        let proof_key: Ed25519Jwk = serde_json::from_value(proof["publicKey"].clone())
            .map_err(|_| SessionError::InvalidMessage)?;
        if signing != proof_key { return Err(SessionError::Authentication); }
        let signing_bytes = decode_url32(&signing.x)?;
        verify_peer_jwk(&signing, &signing_bytes)?;
        let signature = proof["signature"].as_str().ok_or(SessionError::InvalidMessage)?;
        verify_sig(&signing_bytes, &canonical(&payload)?, signature)?;
        peer_sec1(&ecdh)?;
        let fingerprint = fingerprint_for_keys(&ecdh, &signing)?;
        let normalize = |s: &str| s.chars().filter(|c| !c.is_whitespace()).flat_map(char::to_lowercase).collect::<String>();
        let supplied = normalize(expected_fingerprint);
        let package_fingerprint = payload["fingerprint"].as_str().ok_or(SessionError::InvalidMessage)?;
        if supplied != fingerprint.replace(' ', "") || normalize(package_fingerprint) != fingerprint.replace(' ', "") {
            return Err(SessionError::Authentication);
        }
        Ok(Self { ecdh_public_key: ecdh, signing_public_key: signing, signing_bytes, fingerprint })
    }
    pub fn fingerprint(&self) -> &str { &self.fingerprint }
    pub fn calculate_fingerprint(ecdh: &P256Jwk, signing: &Ed25519Jwk) -> Result<String, SessionError> {
        fingerprint_for_keys(ecdh, signing)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role { Initiator, Responder }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State { New, OfferSent, AwaitingFinish, AwaitingFinishAck, Active, Failed }

pub struct Session {
    role: Role,
    state: State,
    identity_seed: [u8; 32],
    trusted_peer: TrustedIdentity,
    context: Option<Value>,
    ephemeral: Option<SecretKey>,
    offer: Option<Offer>,
    answer: Option<Answer>,
    transcript: Vec<u8>,
    tx_key: Option<[u8; 32]>,
    rx_key: Option<[u8; 32]>,
    confirm_key: Option<[u8; 32]>,
    transcript_hash: Option<String>,
    session_id: Option<String>,
    tx_sequence: u64,
    rx_seen: HashSet<u32>,
}

fn canonical<T: Serialize>(value: &T) -> Result<Vec<u8>, SessionError> {
    let v = serde_json::to_value(value).map_err(|_| SessionError::InvalidMessage)?;
    crate::canonical_json(&v).map(|s| s.into_bytes()).map_err(|_| SessionError::InvalidMessage)
}
#[cfg(test)]
fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }
fn mac(key: &[u8; 32], bytes: &[u8]) -> [u8; 32] {
    let mut h = HmacSha256::new_from_slice(key).expect("HMAC accepts 32-byte key");
    h.update(bytes);
    h.finalize().into_bytes().into()
}
fn identity_jwk(seed: &[u8; 32]) -> Ed25519Jwk {
    use ed25519_dalek::SigningKey;
    let x = SigningKey::from_bytes(seed).verifying_key().to_bytes();
    Ed25519Jwk { crv: "Ed25519".into(), kty: "OKP".into(), x: URL_SAFE_NO_PAD.encode(x),
        key_ops: Some(vec!["verify".into()]), ext: Some(true), extra:BTreeMap::new() }
}
fn decode_url32(s: &str) -> Result<[u8; 32], SessionError> {
    let v = URL_SAFE_NO_PAD.decode(s).map_err(|_| SessionError::InvalidMessage)?;
    v.try_into().map_err(|_| SessionError::InvalidMessage)
}
fn peer_sec1(jwk: &P256Jwk) -> Result<[u8; 65], SessionError> {
    if jwk.kty != "EC" || jwk.crv != "P-256" || jwk.extra.contains_key("d") { return Err(SessionError::InvalidMessage); }
    let x = decode_url32(&jwk.x)?;
    let y = decode_url32(&jwk.y)?;
    let mut out = [0u8; 65]; out[0] = 4; out[1..33].copy_from_slice(&x); out[33..].copy_from_slice(&y);
    p256::PublicKey::from_sec1_bytes(&out).map_err(|_| SessionError::InvalidMessage)?;
    Ok(out)
}
fn p256_jwk(secret: &SecretKey) -> Result<P256Jwk, SessionError> {
    let point = secret.public_key().to_encoded_point(false);
    let x = point.x().ok_or(SessionError::InvalidMessage)?;
    let y = point.y().ok_or(SessionError::InvalidMessage)?;
    Ok(P256Jwk { crv: "P-256".into(), kty: "EC".into(),
        x: URL_SAFE_NO_PAD.encode(x), y: URL_SAFE_NO_PAD.encode(y),
        key_ops: Some(Vec::new()), ext: Some(true), extra:BTreeMap::new() })
}
fn verify_peer_jwk(jwk: &Ed25519Jwk, trusted: &[u8; 32]) -> Result<(), SessionError> {
    if jwk.kty != "OKP" || jwk.crv != "Ed25519" || jwk.extra.contains_key("d") || decode_url32(&jwk.x)? != *trusted {
        return Err(SessionError::Authentication);
    }
    Ok(())
}
fn fingerprint_for_keys(ecdh: &P256Jwk, signing: &Ed25519Jwk) -> Result<String, SessionError> {
    let clean = json!({
        "ecdh": {"crv":ecdh.crv,"kty":ecdh.kty,"x":ecdh.x,"y":ecdh.y},
        "signing": {"crv":signing.crv,"kty":signing.kty,"x":signing.x}
    });
    let digest = Sha256::digest(canonical(&clean)?);
    let compact = digest.iter().map(|b| format!("{b:02x}")).collect::<String>();
    Ok(compact.as_bytes().chunks(4).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join(" "))
}
fn sign_seed(seed: &[u8; 32], bytes: &[u8]) -> String { STANDARD.encode(ed25519_sign(seed, bytes)) }
fn verify_sig(key: &[u8; 32], bytes: &[u8], signature: &str) -> Result<(), SessionError> {
    let raw = STANDARD.decode(signature).map_err(|_| SessionError::InvalidMessage)?;
    let sig: [u8; 64] = raw.try_into().map_err(|_| SessionError::InvalidMessage)?;
    ed25519_verify(key, bytes, &sig).map_err(|_| SessionError::Authentication)
}

impl Session {
    pub fn new_initiator(identity_seed: [u8; 32], trusted_peer: TrustedIdentity, context: Value) -> Self {
        Self::new(identity_seed, trusted_peer, Role::Initiator, Some(context))
    }
    pub fn new_responder(identity_seed: [u8; 32], trusted_peer: TrustedIdentity) -> Self {
        Self::new(identity_seed, trusted_peer, Role::Responder, None)
    }
    fn new(identity_seed: [u8; 32], trusted_peer: TrustedIdentity, role: Role, context: Option<Value>) -> Self {
        Self { role, state: State::New, identity_seed, trusted_peer, context, ephemeral: None,
            offer: None, answer: None, transcript: Vec::new(), tx_key: None, rx_key: None,
            confirm_key: None, transcript_hash: None, session_id: None,
            tx_sequence: 0, rx_seen: HashSet::new() }
    }

    /// Any malformed or unauthenticated message permanently fails this handshake.
    /// A caller must create a fresh Session rather than retrying on tainted state.
    pub fn accept_offer(&mut self, signed: SignedOffer) -> Result<(SignedAnswer, String), SessionError> {
        if self.role != Role::Responder || self.state != State::New { return Err(SessionError::State); }
        let result = self.accept_offer_inner(signed);
        if result.is_err() { self.state = State::Failed; }
        result
    }
    pub fn finish_offer(&mut self, signed: SignedAnswer, confirmation: &str) -> Result<String, SessionError> {
        if self.role != Role::Initiator || self.state != State::OfferSent { return Err(SessionError::State); }
        let result = self.finish_offer_inner(signed, confirmation);
        if result.is_err() { self.state = State::Failed; }
        result
    }
    pub fn create_finish_ack(&mut self, confirmation: &str) -> Result<String, SessionError> {
        if self.role != Role::Responder || self.state != State::AwaitingFinish { return Err(SessionError::State); }
        let result = self.create_finish_ack_inner(confirmation);
        if result.is_err() { self.state = State::Failed; }
        result
    }
    pub fn verify_finish_ack(&mut self, acknowledgement: &str) -> Result<(), SessionError> {
        if self.role != Role::Initiator || self.state != State::AwaitingFinishAck { return Err(SessionError::State); }
        let result = self.verify_finish_ack_inner(acknowledgement);
        if result.is_err() { self.state = State::Failed; }
        result
    }

    /// Initiator: create and sign the exact SUCP-SESSION-1 offer object.
    pub fn create_offer(&mut self) -> Result<SignedOffer, SessionError> {
        if self.role != Role::Initiator || self.state != State::New { return Err(SessionError::State); }
        let ephemeral = SecretKey::random(&mut OsRng);
        let mut sid = [0u8; 24]; let mut nonce = [0u8; 32];
        OsRng.fill_bytes(&mut sid); OsRng.fill_bytes(&mut nonce);
        let offer = Offer { protocol: "SUCP-SESSION-1".into(),
            session_id: URL_SAFE_NO_PAD.encode(sid), nonce: STANDARD.encode(nonce),
            context: self.context.clone().ok_or(SessionError::State)?,
            ephemeral_public_key: p256_jwk(&ephemeral)?,
            signing_public_key: identity_jwk(&self.identity_seed) };
        let signature = sign_seed(&self.identity_seed, &canonical(&offer)?);
        self.session_id = Some(offer.session_id.clone());
        self.ephemeral = Some(ephemeral); self.offer = Some(offer.clone()); self.state = State::OfferSent;
        Ok(SignedOffer { offer, signature })
    }

    /// Responder: authenticate offer, derive the transcript-bound keys, and create answer.
    fn accept_offer_inner(&mut self, signed: SignedOffer) -> Result<(SignedAnswer, String), SessionError> {
        if self.role != Role::Responder || self.state != State::New { return Err(SessionError::State); }
        let offer = signed.offer;
        if offer.protocol != "SUCP-SESSION-1" || offer.session_id.is_empty() { return Err(SessionError::InvalidMessage); }
        verify_peer_jwk(&offer.signing_public_key, &self.trusted_peer.signing_bytes)?;
        verify_sig(&self.trusted_peer.signing_bytes, &canonical(&offer)?, &signed.signature)?;
        peer_sec1(&offer.ephemeral_public_key)?;
        let ephemeral = SecretKey::random(&mut OsRng);
        let mut nonce = [0u8; 32]; OsRng.fill_bytes(&mut nonce);
        let answer = Answer { protocol: "SUCP-SESSION-1".into(), session_id: offer.session_id.clone(),
            offer_nonce: offer.nonce.clone(), nonce: STANDARD.encode(nonce),
            ephemeral_public_key: p256_jwk(&ephemeral)?, signing_public_key: identity_jwk(&self.identity_seed) };
        let transcript_value = json!({"protocol":"SUCP-SESSION-1","offer":offer,"answer":answer});
        let transcript = canonical(&transcript_value)?;
        let peer_point = peer_sec1(&offer.ephemeral_public_key)?;
        let own_bytes = Zeroizing::new(<[u8; 32]>::from(ephemeral.to_bytes()));
        let shared = Zeroizing::new(p256_ecdh(&own_bytes, &peer_point)?);
        self.derive(&shared, &transcript, false)?;
        let confirmation = self.confirm_message(&format!("responder|{}", self.transcript_hash.as_ref().unwrap()))?;
        let signed_answer = SignedAnswer { signature: sign_seed(&self.identity_seed,
            &canonical(&json!({"offer":offer,"answer":answer}))?), answer: answer.clone() };
        self.session_id = Some(offer.session_id.clone()); self.offer = Some(offer); self.answer = Some(answer);
        self.ephemeral = Some(ephemeral); self.transcript = transcript; self.state = State::AwaitingFinish;
        Ok((signed_answer, STANDARD.encode(confirmation)))
    }

    /// Initiator: authenticate answer and responder FINISH, then return initiator FINISH.
    fn finish_offer_inner(&mut self, signed: SignedAnswer, responder_confirmation: &str) -> Result<String, SessionError> {
        if self.role != Role::Initiator || self.state != State::OfferSent { return Err(SessionError::State); }
        let offer = self.offer.as_ref().ok_or(SessionError::State)?.clone();
        let answer = signed.answer;
        if answer.protocol != "SUCP-SESSION-1" || answer.session_id != offer.session_id || answer.offer_nonce != offer.nonce {
            return Err(SessionError::InvalidMessage);
        }
        if let Err(error)=verify_peer_jwk(&answer.signing_public_key, &self.trusted_peer.signing_bytes) {
            eprintln!("SUCP finish_offer: answer signing JWK does not match pinned peer");
            return Err(error);
        }
        let signed_bytes = canonical(&json!({"offer":offer,"answer":answer}))?;
        if let Err(error)=verify_sig(&self.trusted_peer.signing_bytes, &signed_bytes, &signed.signature) {
            eprintln!("SUCP finish_offer: answer signature verification failed");
            return Err(error);
        }
        let transcript = canonical(&json!({"protocol":"SUCP-SESSION-1","offer":offer,"answer":answer}))?;
        let ephemeral = self.ephemeral.as_ref().ok_or(SessionError::State)?;
        let own_bytes = Zeroizing::new(<[u8; 32]>::from(ephemeral.to_bytes()));
        let peer_point = peer_sec1(&answer.ephemeral_public_key)?;
        let shared = Zeroizing::new(p256_ecdh(&own_bytes, &peer_point)?);
        self.derive(&shared, &transcript, true)?;
        let expected = self.confirm_message(&format!("responder|{}", self.transcript_hash.as_ref().unwrap()))?;
        let received = STANDARD.decode(responder_confirmation).map_err(|_| SessionError::InvalidMessage)?;
        if received.as_slice() != expected.as_slice() {
            eprintln!("SUCP finish_offer: responder key confirmation mismatch");
            return Err(SessionError::Authentication);
        }
        let finish = self.confirm_message(&format!("initiator|{}", self.transcript_hash.as_ref().unwrap()))?;
        self.answer = Some(answer); self.transcript = transcript; self.state = State::AwaitingFinishAck;
        Ok(STANDARD.encode(finish))
    }

    /// Responder: verify initiator FINISH and create the JS-compatible FINISH_ACK.
    fn create_finish_ack_inner(&mut self, initiator_confirmation: &str) -> Result<String, SessionError> {
        if self.role != Role::Responder || self.state != State::AwaitingFinish { return Err(SessionError::State); }
        let expected = self.confirm_message(&format!("initiator|{}", self.transcript_hash.as_ref().unwrap()))?;
        let received = STANDARD.decode(initiator_confirmation).map_err(|_| SessionError::InvalidMessage)?;
        if received.as_slice() != expected.as_slice() { return Err(SessionError::Authentication); }
        let ack = self.confirm_message(&format!("finish-ack|responder|{}", self.transcript_hash.as_ref().unwrap()))?;
        self.state = State::Active;
        Ok(STANDARD.encode(ack))
    }

    /// Initiator: verify responder FINISH_ACK. No traffic keys are exposed before this succeeds.
    fn verify_finish_ack_inner(&mut self, acknowledgement: &str) -> Result<(), SessionError> {
        if self.role != Role::Initiator || self.state != State::AwaitingFinishAck { return Err(SessionError::State); }
        let expected = self.confirm_message(&format!("finish-ack|responder|{}", self.transcript_hash.as_ref().unwrap()))?;
        let received = STANDARD.decode(acknowledgement).map_err(|_| SessionError::InvalidMessage)?;
        if received.as_slice() != expected.as_slice() { return Err(SessionError::Authentication); }
        self.state = State::Active;
        Ok(())
    }

    fn derive(&mut self, shared: &[u8; 32], transcript: &[u8], initiator: bool) -> Result<(), SessionError> {
        let a_to_b = Zeroizing::new(session_hkdf(shared, transcript, "A_TO_B").map_err(|_| SessionError::KeyDerivation)?);
        let b_to_a = Zeroizing::new(session_hkdf(shared, transcript, "B_TO_A").map_err(|_| SessionError::KeyDerivation)?);
        let confirm = Zeroizing::new(session_hkdf(shared, transcript, "CONFIRM").map_err(|_| SessionError::KeyDerivation)?);
        let hash = Sha256::digest(transcript);
        self.transcript_hash = Some(STANDARD.encode(hash));
        self.tx_key = Some(if initiator { *a_to_b } else { *b_to_a });
        self.rx_key = Some(if initiator { *b_to_a } else { *a_to_b });
        self.confirm_key = Some(*confirm);
        Ok(())
    }
    fn confirm_message(&self, message: &str) -> Result<[u8; 32], SessionError> {
        let key = self.confirm_key.as_ref().ok_or(SessionError::State)?;
        Ok(mac(key, message.as_bytes()))
    }
    pub fn active(&self) -> bool { self.state == State::Active }
    pub fn session_id(&self) -> Option<&str> { self.session_id.as_deref() }
    /// Wire direction used by this peer for newly encrypted records.
    pub fn tx_direction(&self) -> crate::store::Direction {
        if self.role == Role::Initiator { crate::store::Direction::AToB } else { crate::store::Direction::BToA }
    }
    pub fn transcript_bytes(&self) -> &[u8] { &self.transcript }
    pub fn transcript_hash(&self) -> Option<&str> { self.transcript_hash.as_deref() }
    pub fn traffic_keys(&self) -> Result<(&[u8; 32], &[u8; 32]), SessionError> {
        if !self.active() { return Err(SessionError::State); }
        Ok((self.tx_key.as_ref().ok_or(SessionError::State)?, self.rx_key.as_ref().ok_or(SessionError::State)?))
    }

    /// Encrypt one SUCP session record using the exact WebCrypto v1 header,
    /// deterministic sequence nonce and canonical AAD. Sequence is per sender
    /// direction; it is advanced only after successful encryption.
    pub fn encrypt_record(&mut self, metadata: Value, plaintext: &[u8]) -> Result<Value, SessionError> {
        if !self.active() { return Err(SessionError::State); }
        let fields = metadata.as_object().ok_or(SessionError::InvalidMessage)?;
        if fields.keys().any(|k| ["nonce","ciphertext","metadata","sequence","direction","session_id","protocol","version","epoch"].contains(&k.as_str())) {
            return Err(SessionError::InvalidMessage);
        }
        let sequence = u32::try_from(self.tx_sequence).map_err(|_| SessionError::State)?;
        let sid = self.session_id.as_ref().ok_or(SessionError::State)?;
        let direction = if self.role == Role::Initiator { "a2b" } else { "b2a" };
        let mut header = Map::new();
        header.insert("protocol".into(), Value::String("sucp-session".into()));
        header.insert("version".into(), Value::from(1));
        header.insert("session_id".into(), Value::String(sid.clone()));
        header.insert("epoch".into(), Value::from(0));
        header.insert("direction".into(), Value::String(direction.into()));
        header.insert("sequence".into(), Value::from(sequence));
        for (k,v) in fields { header.insert(k.clone(),v.clone()); }
        header.insert("metadata".into(), metadata);
        let header = Value::Object(header);
        let aad = crate::canonical_json(&header).map_err(|_| SessionError::InvalidMessage)?;
        let mut nonce = [0u8;12];
        let nonce_prefix = Sha256::digest(sid.as_bytes());
        nonce[..8].copy_from_slice(&nonce_prefix[..8]);
        nonce[8..].copy_from_slice(&sequence.to_be_bytes());
        let key = self.tx_key.as_ref().ok_or(SessionError::State)?;
        let ciphertext = aes256gcm_encrypt(key,&nonce,aad.as_bytes(),plaintext)?;
        self.tx_sequence = self.tx_sequence.checked_add(1).ok_or(SessionError::State)?;
        let mut record = header.as_object().cloned().ok_or(SessionError::InvalidMessage)?;
        record.insert("nonce".into(),Value::String(STANDARD.encode(nonce)));
        record.insert("ciphertext".into(),Value::String(STANDARD.encode(ciphertext)));
        Ok(Value::Object(record))
    }

    /// Authenticate and decrypt a v1 record. The replay marker is committed only
    /// after AEAD authentication succeeds, so forged packets cannot burn a seq.
    pub fn decrypt_record(&mut self, record: &Value) -> Result<Vec<u8>, SessionError> {
        if !self.active() || !record.is_object() { return Err(SessionError::State); }
        if record["protocol"] != "sucp-session" || record["version"] != 1
            || record["session_id"].as_str() != self.session_id.as_deref()
            || record["epoch"] != 0
        { return Err(SessionError::InvalidMessage); }
        let expected_direction = if self.role == Role::Initiator { "b2a" } else { "a2b" };
        if record["direction"] != expected_direction { return Err(SessionError::Authentication); }
        let sequence = record["sequence"].as_u64().filter(|n| *n <= u32::MAX as u64)
            .ok_or(SessionError::InvalidMessage)? as u32;
        if self.rx_seen.contains(&sequence) { return Err(SessionError::Authentication); }
        let mut nonce = [0u8;12];
        let nonce_prefix = Sha256::digest(record["session_id"].as_str().ok_or(SessionError::InvalidMessage)?.as_bytes());
        nonce[..8].copy_from_slice(&nonce_prefix[..8]);
        nonce[8..].copy_from_slice(&sequence.to_be_bytes());
        let supplied_nonce = STANDARD.decode(record["nonce"].as_str().ok_or(SessionError::InvalidMessage)?)
            .map_err(|_| SessionError::InvalidMessage)?;
        if supplied_nonce.as_slice() != nonce { return Err(SessionError::Authentication); }
        let ciphertext = STANDARD.decode(record["ciphertext"].as_str().ok_or(SessionError::InvalidMessage)?)
            .map_err(|_| SessionError::InvalidMessage)?;
        let mut header = record.clone();
        let object = header.as_object_mut().ok_or(SessionError::InvalidMessage)?;
        object.remove("nonce"); object.remove("ciphertext");
        let aad = crate::canonical_json(&header).map_err(|_| SessionError::InvalidMessage)?;
        let key = self.rx_key.as_ref().ok_or(SessionError::State)?;
        let plaintext = aes256gcm_decrypt(key,&nonce,aad.as_bytes(),&ciphertext)?;
        self.rx_seen.insert(sequence);
        Ok(plaintext)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.identity_seed.zeroize();
        if let Some(key) = self.tx_key.as_mut() { key.zeroize(); }
        if let Some(key) = self.rx_key.as_mut() { key.zeroize(); }
        if let Some(key) = self.confirm_key.as_mut() { key.zeroize(); }
        self.transcript.zeroize();
        // p256::SecretKey owns the ephemeral scalar and zeroizes on drop.
        drop(self.ephemeral.take());
        self.rx_seen.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn trusted_identity(seed: [u8;32], scalar: u8) -> TrustedIdentity {
        let secret = SecretKey::from_slice(&[scalar;32]).unwrap();
        let ecdh = p256_jwk(&secret).unwrap();
        let signing = identity_jwk(&seed);
        let expected = fingerprint_for_keys(&ecdh,&signing).unwrap();
        let payload = json!({"protocol":"SUCP-IDENTITY-1","publicKey":ecdh,"signingPublicKey":signing,"fingerprint":expected});
        let proof = json!({"algorithm":"Ed25519","publicKey":signing,
            "signature":sign_seed(&seed,&canonical(&payload).unwrap())});
        TrustedIdentity::from_signed_key_package(payload,proof,&expected).unwrap()
    }

    #[test]
    fn session_record_aes_gcm_wire_bytes_match_javascript_golden_vector() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let vector = &fixture["session_record"];
        let decode = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i+2],16).unwrap()).collect()
        };
        let key: [u8;32] = decode(vector["key_hex"].as_str().unwrap()).try_into().unwrap();
        let sid = vector["session_id"].as_str().unwrap().to_owned();
        let metadata = vector["metadata"].clone();
        let mut sender = Session {
            role:Role::Initiator,state:State::Active,identity_seed:[0;32],
            trusted_peer:trusted_identity([2;32],2),context:None,ephemeral:None,offer:None,answer:None,
            transcript:Vec::new(),tx_key:Some(key),rx_key:None,confirm_key:None,transcript_hash:None,
            session_id:Some(sid.clone()),tx_sequence:vector["sequence"].as_u64().unwrap(),
            rx_seen:HashSet::new()
        };
        let actual = sender.encrypt_record(metadata,vector["plaintext"].as_str().unwrap().as_bytes()).unwrap();
        assert_eq!(actual,vector["record"]);
        let mut receiver = Session {
            role:Role::Responder,state:State::Active,identity_seed:[0;32],
            trusted_peer:trusted_identity([1;32],1),context:None,ephemeral:None,offer:None,answer:None,
            transcript:Vec::new(),tx_key:None,rx_key:Some(key),confirm_key:None,transcript_hash:None,
            session_id:Some(sid),tx_sequence:0,rx_seen:HashSet::new()
        };
        assert_eq!(receiver.decrypt_record(&actual).unwrap(),vector["plaintext"].as_str().unwrap().as_bytes());
        assert!(receiver.decrypt_record(&actual).is_err(),"record replay must be rejected");
    }

    #[test]
    fn ed25519_signature_matches_javascript_golden_vector() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let vector = &fixture["session_crypto"]["ed25519"];
        let seed: [u8;32] = URL_SAFE_NO_PAD.decode(vector["seed_base64url"].as_str().unwrap()).unwrap().try_into().unwrap();
        assert_eq!(STANDARD.encode(ed25519_sign(&seed,vector["message_utf8"].as_str().unwrap().as_bytes())),
            vector["signature_base64"].as_str().unwrap());
        let public: [u8;32] = URL_SAFE_NO_PAD.decode(vector["public_key_base64url"].as_str().unwrap()).unwrap().try_into().unwrap();
        let signature: [u8;64] = STANDARD.decode(vector["signature_base64"].as_str().unwrap()).unwrap().try_into().unwrap();
        ed25519_verify(&public,vector["message_utf8"].as_str().unwrap().as_bytes(),&signature).unwrap();
    }

    #[test]
    fn handshake_confirmation_hmacs_match_javascript_golden_vectors() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let k = &fixture["session_crypto"]["hkdf"];
        let decode = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i+2],16).unwrap()).collect()
        };
        let key: [u8;32] = decode(k["confirm_hex"].as_str().unwrap()).try_into().unwrap();
        let transcript_hash = STANDARD.encode(decode(k["transcript_sha256_hex"].as_str().unwrap()));
        let vectors = &fixture["session_crypto"]["confirmations"];
        assert_eq!(hex(&mac(&key,format!("responder|{transcript_hash}").as_bytes())),vectors["responder_hex"].as_str().unwrap());
        assert_eq!(hex(&mac(&key,format!("initiator|{transcript_hash}").as_bytes())),vectors["initiator_hex"].as_str().unwrap());
        assert_eq!(hex(&mac(&key,format!("finish-ack|responder|{transcript_hash}").as_bytes())),vectors["finish_ack_hex"].as_str().unwrap());
    }

    #[test]
    fn identity_fingerprint_matches_javascript_golden_vector() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let ecdh: P256Jwk = serde_json::from_value(fixture["identity_fingerprint"]["ecdh"].clone()).unwrap();
        let signing: Ed25519Jwk = serde_json::from_value(fixture["identity_fingerprint"]["signing"].clone()).unwrap();
        assert_eq!(fingerprint_for_keys(&ecdh,&signing).unwrap(),fixture["identity_fingerprint"]["expected"].as_str().unwrap());
    }

    #[test]
    fn rejects_off_curve_p256_identity_points() {
        let invalid = P256Jwk { crv:"P-256".into(), kty:"EC".into(),
            x:URL_SAFE_NO_PAD.encode([0u8;32]), y:URL_SAFE_NO_PAD.encode([0u8;32]),
            key_ops:None, ext:None, extra:BTreeMap::new() };
        assert_eq!(peer_sec1(&invalid),Err(SessionError::InvalidMessage));
    }

    #[test]
    fn identity_key_package_fingerprint_is_stable_across_process_restarts() {
        let seed = [0x5au8;32];
        let (first, first_proof) = create_identity_key_package(
            &seed,"account","device","Native Rust","link-first",1
        ).unwrap();
        let (second, second_proof) = create_identity_key_package(
            &seed,"account","device","Native Rust","link-second",2
        ).unwrap();
        assert_eq!(first["publicKey"], second["publicKey"]);
        assert_eq!(first["signingPublicKey"], second["signingPublicKey"]);
        assert_eq!(first["fingerprint"], second["fingerprint"]);
        assert_ne!(first["linkId"], second["linkId"]);
        assert_ne!(first["issuedAt"], second["issuedAt"]);
        assert_ne!(first_proof["signature"], second_proof["signature"]);
        let (other, _) = create_identity_key_package(
            &[0x5bu8;32],"account","device","Native Rust","link-third",3
        ).unwrap();
        assert_ne!(first["fingerprint"], other["fingerprint"]);
    }

    #[test]
    fn fingerprint_pin_rejects_wrong_fingerprint_and_tampered_identity_package() {
        let secret = SecretKey::from_slice(&[2u8;32]).unwrap();
        let ecdh = p256_jwk(&secret).unwrap();
        let signing = identity_jwk(&[2u8;32]);
        let fingerprint = fingerprint_for_keys(&ecdh,&signing).unwrap();
        let payload = json!({"protocol":"SUCP-IDENTITY-1","publicKey":ecdh,"signingPublicKey":signing,"fingerprint":fingerprint});
        let proof = json!({"algorithm":"Ed25519","publicKey":signing,
            "signature":sign_seed(&[2u8;32],&canonical(&payload).unwrap())});
        assert_eq!(TrustedIdentity::from_signed_key_package(payload.clone(),proof.clone(),&"00".repeat(32)),
            Err(SessionError::Authentication));
        let bad_proof = json!({"algorithm":"Ed25519","publicKey":signing,"signature":STANDARD.encode([0u8;64])});
        assert_eq!(TrustedIdentity::from_signed_key_package(payload,bad_proof,&fingerprint),
            Err(SessionError::Authentication));
    }

    #[test]
    fn rust_offer_answer_transcript_is_byte_identical_to_js_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let vector = fixture["canonical_json"].as_array().unwrap().iter()
            .find(|v| v["name"] == "session-transcript-shape").unwrap();
        let offer: Offer = serde_json::from_value(vector["value"]["offer"].clone()).unwrap();
        let answer: Answer = serde_json::from_value(vector["value"]["answer"].clone()).unwrap();
        let bytes = canonical(&json!({"protocol":"SUCP-SESSION-1","offer":offer,"answer":answer})).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), vector["canonical"].as_str().unwrap());
    }

    #[test]
    fn matches_shared_js_rust_p256_and_hkdf_vectors() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/fixtures/sucp-js-v1.json"
        )).unwrap();
        let vector = &fixture["session_crypto"];
        let decode = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i+2],16).unwrap()).collect()
        };
        let local: [u8;32] = decode(vector["ecdh"]["local_private_scalar_hex"].as_str().unwrap()).try_into().unwrap();
        let px = decode(vector["ecdh"]["peer_public_x_hex"].as_str().unwrap());
        let py = decode(vector["ecdh"]["peer_public_y_hex"].as_str().unwrap());
        let mut point = vec![4]; point.extend(px); point.extend(py);
        let shared = p256_ecdh(&local, &point).unwrap();
        assert_eq!(shared.to_vec(), decode(vector["ecdh"]["shared_secret_hex"].as_str().unwrap()));

        let transcript = fixture["canonical_json"].as_array().unwrap().iter()
            .find(|v| v["name"] == vector["transcript_vector"]).unwrap()["canonical"].as_str().unwrap();
        let k = &vector["hkdf"];
        let ikm: [u8;32] = decode(k["ikm_hex"].as_str().unwrap()).try_into().unwrap();
        assert_eq!(hex(&Sha256::digest(transcript.as_bytes())), k["transcript_sha256_hex"].as_str().unwrap());
        assert_eq!(hex(&session_hkdf(&ikm, transcript.as_bytes(), "A_TO_B").unwrap()), k["a_to_b_hex"].as_str().unwrap());
        assert_eq!(hex(&session_hkdf(&ikm, transcript.as_bytes(), "B_TO_A").unwrap()), k["b_to_a_hex"].as_str().unwrap());
        assert_eq!(hex(&session_hkdf(&ikm, transcript.as_bytes(), "CONFIRM").unwrap()), k["confirm_hex"].as_str().unwrap());
    }

    #[test]
    fn two_peers_complete_js_profile_handshake_and_derive_opposite_traffic_keys() {
        let mut a = Session::new_initiator([1;32], trusted_identity([2;32],2),
            json!({"conversationId":"conv_demo","initiatorDevice":"dev_a","responderDevice":"dev_b"}));
        let mut b = Session::new_responder([2;32], trusted_identity([1;32],1));
        let offer = a.create_offer().unwrap();
        let (answer, responder_finish) = b.accept_offer(offer).unwrap();
        let initiator_finish = a.finish_offer(answer, &responder_finish).unwrap();
        assert!(!a.active() && !b.active());
        let ack = b.create_finish_ack(&initiator_finish).unwrap();
        a.verify_finish_ack(&ack).unwrap();
        assert!(a.active() && b.active());
        assert_eq!(a.transcript_bytes(), b.transcript_bytes());
        assert_eq!(a.transcript_hash(), b.transcript_hash());
        let (atx, arx) = a.traffic_keys().unwrap();
        let (btx, brx) = b.traffic_keys().unwrap();
        assert_eq!(atx, brx); assert_eq!(arx, btx);
    }

    #[test]
    fn pretrusted_identity_rejects_mitm_offer() {
        let mut responder = Session::new_responder([2;32], trusted_identity([1;32],1));
        let mut attacker = Session::new_initiator([9;32], trusted_identity([2;32],2), json!({"conversationId":"x"}));
        assert_eq!(responder.accept_offer(attacker.create_offer().unwrap()), Err(SessionError::Authentication));
    }

    #[test]
    fn invalid_finish_and_ack_fail_closed_and_require_fresh_session() {
        let mut a = Session::new_initiator([1;32], trusted_identity([2;32],2), json!({"conversationId":"x"}));
        let mut b = Session::new_responder([2;32], trusted_identity([1;32],1));
        let offer = a.create_offer().unwrap();
        let (answer, finish) = b.accept_offer(offer).unwrap();
        let retry_answer = answer.clone();
        let mut bad = finish.into_bytes(); bad[0] = if bad[0] == b'A' { b'B' } else { b'A' };
        assert_eq!(a.finish_offer(answer, std::str::from_utf8(&bad).unwrap()), Err(SessionError::Authentication));
        assert_eq!(a.finish_offer(retry_answer, "AA=="), Err(SessionError::State));
        assert!(!a.active());

        let mut a2 = Session::new_initiator([1;32], trusted_identity([2;32],2), json!({"conversationId":"y"}));
        let mut b2 = Session::new_responder([2;32], trusted_identity([1;32],1));
        let offer2 = a2.create_offer().unwrap();
        let (answer2, responder_finish) = b2.accept_offer(offer2).unwrap();
        let initiator_finish = a2.finish_offer(answer2, &responder_finish).unwrap();
        let mut ack = b2.create_finish_ack(&initiator_finish).unwrap().into_bytes();
        ack[0] = if ack[0] == b'A' { b'B' } else { b'A' };
        assert_eq!(a2.verify_finish_ack(std::str::from_utf8(&ack).unwrap()), Err(SessionError::Authentication));
        assert_eq!(a2.verify_finish_ack("AA=="), Err(SessionError::State));
        assert!(!a2.active());
    }

    #[test]
    fn identity_commitment_proof_requires_a_full_canonical_sha256_digest() {
        let seed = [0x33u8; 32];
        let valid = create_identity_commitment_proof(
            &seed, "logical_message_proof_0001", "conversation_proof_0001",
            "account_proof_0001", "device_proof_0001", "message",
            &format!("sha256:{}", "a".repeat(64)), &[]
        ).unwrap();
        assert_eq!(valid["algorithm"], "Ed25519");
        let public: Ed25519Jwk = serde_json::from_value(valid["publicKey"].clone()).unwrap();
        let signature = valid["signature"].as_str().unwrap();
        let payload = json!({
            "protocol":"SUCP-IDENTITY-COMMITMENT-2",
            "logical_message_id":"logical_message_proof_0001",
            "conversation_id":"conversation_proof_0001",
            "sender_account":"account_proof_0001",
            "sender_device":"device_proof_0001",
            "event_type":"message",
            "content_commitment":format!("sha256:{}", "a".repeat(64)),
            "causal_parent_ids":[]
        });
        verify_sig(&decode_url32(&public.x).unwrap(), &canonical(&payload).unwrap(), signature).unwrap();

        for invalid in [
            "sha256:abc".to_owned(),
            format!("sha256:{}", "A".repeat(64)),
            format!("sha256:{}", "g".repeat(64)),
            "sha256:".to_owned(),
            "sha1:".to_owned() + &"a".repeat(64),
        ] {
            assert_eq!(
                create_identity_commitment_proof(
                    &seed, "logical_message_proof_0001", "conversation_proof_0001",
                    "account_proof_0001", "device_proof_0001", "message", &invalid, &[]
                ),
                Err(SessionError::InvalidMessage),
                "accepted malformed commitment: {invalid}"
            );
        }
    }

    #[test]
    fn identity_commitment_proof_binds_and_validates_causal_parents() {
        let seed = [0x44u8; 32];
        let parents = vec!["logical_parent_message_0001".to_owned()];
        let commitment = format!("sha256:{}", "b".repeat(64));
        let proof = create_identity_commitment_proof(
            &seed, "logical_child_message_0001", "conversation_proof_0001",
            "account_proof_0001", "device_proof_0001", "message", &commitment, &parents
        ).unwrap();
        let public: Ed25519Jwk = serde_json::from_value(proof["publicKey"].clone()).unwrap();
        let payload = json!({
            "protocol":"SUCP-IDENTITY-COMMITMENT-2",
            "logical_message_id":"logical_child_message_0001",
            "conversation_id":"conversation_proof_0001",
            "sender_account":"account_proof_0001",
            "sender_device":"device_proof_0001",
            "event_type":"message",
            "content_commitment":commitment,
            "causal_parent_ids":parents
        });
        verify_sig(&decode_url32(&public.x).unwrap(), &canonical(&payload).unwrap(),
            proof["signature"].as_str().unwrap()).unwrap();

        let duplicate = vec!["logical_parent_message_0001".to_owned(),
            "logical_parent_message_0001".to_owned()];
        assert_eq!(create_identity_commitment_proof(
            &seed, "logical_child_message_0001", "conversation_proof_0001",
            "account_proof_0001", "device_proof_0001", "message", &commitment, &duplicate
        ), Err(SessionError::InvalidMessage));
        let malformed = vec!["bad".to_owned()];
        assert_eq!(create_identity_commitment_proof(
            &seed, "logical_child_message_0001", "conversation_proof_0001",
            "account_proof_0001", "device_proof_0001", "message", &commitment, &malformed
        ), Err(SessionError::InvalidMessage));
    }

}
