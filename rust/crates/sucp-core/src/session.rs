//! Authenticated SUCP session handshake (experimental wire profile).
//! Messages are canonical JSON objects; callers transport them unchanged over LINK.
use crate::crypto::{ed25519_sign, ed25519_verify, p256_ecdh, p256_public_sec1, session_hkdf, CryptoError};
use hmac::{Hmac, Mac};
use p256::SecretKey;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionError { State, InvalidMessage, InvalidPeer, Authentication, KeyDerivation, Crypto(CryptoError) }
impl From<CryptoError> for SessionError { fn from(e: CryptoError) -> Self { Self::Crypto(e) } }

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Hello {
    pub protocol: String, pub version: u8, pub role: String,
    pub identity_ed25519: String, pub ephemeral_p256: String, pub nonce: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Auth {
    pub role: String, pub signature: String, pub finished: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct FinishAck { pub role: String, pub finished: String }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role { Initiator, Responder }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State { New, HelloSent, HelloReceived, AuthSent, AuthReceived, FinishSent, Active, Failed }

pub struct Session {
    role: Role, state: State, identity_seed: [u8;32], peer_identity: [u8;32], local_nonce: [u8;16],
    ephemeral: SecretKey, local_hello: Option<Hello>, peer_hello: Option<Hello>,
    transcript: Vec<u8>, tx_key: Option<[u8;32]>, rx_key: Option<[u8;32]>,
    finish_key: Option<[u8;32]>, local_finished: bool, peer_finished: bool,
}
fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }
fn unhex<const N: usize>(s: &str) -> Result<[u8;N], SessionError> {
    if s.len()!=N*2 { return Err(SessionError::InvalidMessage); }
    let mut out=[0u8;N];
    for i in 0..N { out[i]=u8::from_str_radix(&s[i*2..i*2+2],16).map_err(|_|SessionError::InvalidMessage)?; }
    Ok(out)
}
fn canonical<T: Serialize>(v: &T) -> Result<Vec<u8>,SessionError> {
    let value=serde_json::to_value(v).map_err(|_|SessionError::InvalidMessage)?;
    crate::canonical_json(&value).map(|s|s.into_bytes()).map_err(|_|SessionError::InvalidMessage)
}
fn mac(key:&[u8;32], data:&[u8]) -> [u8;32] {
    let mut m=HmacSha256::new_from_slice(key).expect("HMAC accepts 32-byte key"); m.update(data);
    m.finalize().into_bytes().into()
}
impl Session {
    pub fn new_initiator(identity_seed:[u8;32], trusted_peer_ed25519:[u8;32]) -> Self { Self::new(identity_seed,trusted_peer_ed25519,Role::Initiator) }
    pub fn new_responder(identity_seed:[u8;32], trusted_peer_ed25519:[u8;32]) -> Self { Self::new(identity_seed,trusted_peer_ed25519,Role::Responder) }
    fn new(identity_seed:[u8;32],trusted_peer_ed25519:[u8;32],role:Role)->Self {
        let mut local_nonce=[0u8;16];
        OsRng.fill_bytes(&mut local_nonce);
        Self { role,state:State::New,identity_seed,peer_identity:trusted_peer_ed25519,local_nonce,ephemeral:SecretKey::random(&mut OsRng),
            local_hello:None,peer_hello:None,transcript:Vec::new(),tx_key:None,rx_key:None,finish_key:None,
            local_finished:false,peer_finished:false }
    }
    fn make_hello(&self)->Hello {
        use ed25519_dalek::SigningKey;
        let identity=SigningKey::from_bytes(&self.identity_seed).verifying_key().to_bytes();
        let eph: [u8;32]=self.ephemeral.to_bytes().into();
        Hello { protocol:"sucp-session".into(),version:1,
            role:if self.role==Role::Initiator {"initiator"} else {"responder"}.into(),
            identity_ed25519:hex(&identity),ephemeral_p256:hex(&p256_public_sec1(&eph).expect("valid ephemeral")),
            nonce:hex(&self.local_nonce) }
    }
    pub fn start(&mut self)->Result<Hello,SessionError>{
        if self.role!=Role::Initiator || self.state!=State::New {return Err(SessionError::State)}
        let h=self.make_hello(); self.transcript=canonical(&h)?; self.local_hello=Some(h.clone()); self.state=State::HelloSent; Ok(h)
    }
    pub fn receive_hello(&mut self, peer:Hello)->Result<Hello,SessionError>{
        if self.role!=Role::Responder || self.state!=State::New || peer.protocol!="sucp-session" || peer.version!=1 || peer.role!="initiator" {return Err(SessionError::State)}
        unhex::<32>(&peer.identity_ed25519)?; unhex::<65>(&peer.ephemeral_p256)?; unhex::<16>(&peer.nonce)?;
        if unhex::<32>(&peer.identity_ed25519)? != self.peer_identity { return Err(SessionError::Authentication); }
        self.transcript=canonical(&peer)?;
        let local=self.make_hello(); self.transcript.extend(canonical(&local)?);
        self.peer_hello=Some(peer); self.local_hello=Some(local.clone()); self.derive_keys()?; self.state=State::HelloReceived; Ok(local)
    }
    pub fn receive_hello_ack(&mut self, peer:Hello)->Result<(),SessionError>{
        if self.role!=Role::Initiator || self.state!=State::HelloSent || peer.protocol!="sucp-session" || peer.version!=1 || peer.role!="responder" {return Err(SessionError::State)}
        unhex::<32>(&peer.identity_ed25519)?; unhex::<65>(&peer.ephemeral_p256)?; unhex::<16>(&peer.nonce)?;
        if unhex::<32>(&peer.identity_ed25519)? != self.peer_identity { return Err(SessionError::Authentication); }
        self.transcript.extend(canonical(&peer)?); self.peer_hello=Some(peer); self.derive_keys()?; self.state=State::HelloReceived; Ok(())
    }
    fn derive_keys(&mut self)->Result<(),SessionError>{
        let peer=self.peer_hello.as_ref().ok_or(SessionError::State)?;
        let ephemeral_bytes: [u8;32]=self.ephemeral.to_bytes().into();\n        let shared=p256_ecdh(&ephemeral_bytes,&unhex::<65>(&peer.ephemeral_p256)?)?;
        let transcript_hash=Sha256::digest(&self.transcript);
        let master=session_hkdf(&shared,&transcript_hash,"MASTER").map_err(|_|SessionError::KeyDerivation)?;
        self.tx_key=Some(session_hkdf(&master,&self.transcript,if self.role==Role::Initiator {"I2R"} else {"R2I"})?);
        self.rx_key=Some(session_hkdf(&master,&self.transcript,if self.role==Role::Initiator {"R2I"} else {"I2R"})?);
        self.finish_key=Some(session_hkdf(&master,&self.transcript,"FINISH")?); Ok(())
    }
    pub fn make_auth(&mut self)->Result<Auth,SessionError>{
        if self.state!=State::HelloReceived {return Err(SessionError::State)}
        let role=if self.role==Role::Initiator {"initiator"} else {"responder"};
        let mut signed=self.transcript.clone(); signed.extend_from_slice(role.as_bytes());
        let sig=ed25519_sign(&self.identity_seed,&signed);
        let finished=mac(&self.finish_key.ok_or(SessionError::State)?,&self.transcript);
        self.state=State::AuthSent;
        Ok(Auth{role:role.into(),signature:hex(&sig),finished:hex(&finished)})
    }
    pub fn receive_auth(&mut self, auth:Auth)->Result<(),SessionError>{
        if !matches!(self.state,State::HelloReceived|State::AuthSent) {return Err(SessionError::State)}
        let expected=if self.role==Role::Initiator {"responder"} else {"initiator"};
        if auth.role!=expected {return Err(SessionError::Authentication)}
        let peer=self.peer_identity;
        let mut signed=self.transcript.clone(); signed.extend_from_slice(expected.as_bytes());
        let sig=unhex::<64>(&auth.signature)?;
        ed25519_verify(&peer,&signed,&sig).map_err(|_|SessionError::Authentication)?;
        let expected_mac=mac(&self.finish_key.ok_or(SessionError::State)?,&self.transcript);
        if unhex::<32>(&auth.finished)?!=expected_mac {return Err(SessionError::Authentication)}
        self.peer_finished=true; self.state=State::AuthReceived; Ok(())
    }
    pub fn make_finish_ack(&mut self)->Result<FinishAck,SessionError>{
        if self.state!=State::AuthReceived || !self.peer_finished {return Err(SessionError::State)}
        let role=if self.role==Role::Initiator {"initiator"} else {"responder"};
        let mut data=self.transcript.clone(); data.extend_from_slice(b"FINISH_ACK"); data.extend_from_slice(role.as_bytes());
        let finished=mac(&self.finish_key.ok_or(SessionError::State)?,&data);
        self.local_finished=true; self.state=State::FinishSent;
        Ok(FinishAck{role:role.into(),finished:hex(&finished)})
    }
    pub fn receive_finish_ack(&mut self, ack:FinishAck)->Result<(),SessionError>{
        if !matches!(self.state,State::AuthReceived|State::FinishSent) {return Err(SessionError::State)}
        let expected=if self.role==Role::Initiator {"responder"} else {"initiator"};
        if ack.role!=expected {return Err(SessionError::Authentication)}
        let mut data=self.transcript.clone(); data.extend_from_slice(b"FINISH_ACK"); data.extend_from_slice(expected.as_bytes());
        if unhex::<32>(&ack.finished)?!=mac(&self.finish_key.ok_or(SessionError::State)?,&data) {return Err(SessionError::Authentication)}
        self.peer_finished=true;
        if self.local_finished {self.state=State::Active}
        Ok(())
    }
    pub fn active(&self)->bool { self.state==State::Active && self.local_finished && self.peer_finished }
    pub fn traffic_keys(&self)->Result<(&[u8;32],&[u8;32]),SessionError>{
        if !self.active(){return Err(SessionError::State)}
        Ok((self.tx_key.as_ref().ok_or(SessionError::State)?,self.rx_key.as_ref().ok_or(SessionError::State)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_peers_require_mutual_auth_and_finish_ack_before_activation() {
        let mut a=Session::new_initiator([1u8;32], ed25519_dalek::SigningKey::from_bytes(&[2u8;32]).verifying_key().to_bytes());
        let mut b=Session::new_responder([2u8;32], ed25519_dalek::SigningKey::from_bytes(&[1u8;32]).verifying_key().to_bytes());
        let hello=a.start().unwrap();
        let hello_ack=b.receive_hello(hello).unwrap();
        a.receive_hello_ack(hello_ack).unwrap();
        assert!(a.traffic_keys().is_err());
        let auth_a=a.make_auth().unwrap();
        let auth_b=b.make_auth().unwrap();
        a.receive_auth(auth_b).unwrap();
        b.receive_auth(auth_a).unwrap();
        assert!(a.traffic_keys().is_err());
        let ack_a=a.make_finish_ack().unwrap();
        let ack_b=b.make_finish_ack().unwrap();
        a.receive_finish_ack(ack_b).unwrap();
        assert!(!a.active());
        b.receive_finish_ack(ack_a).unwrap();
        assert!(a.active() && b.active());
        let (atx,arx)=a.traffic_keys().unwrap();
        let (btx,brx)=b.traffic_keys().unwrap();
        assert_eq!(atx,brx); assert_eq!(arx,btx);
    }
    #[test]
    fn forged_finish_ack_is_rejected() {
        let mut a=Session::new_initiator([3u8;32], ed25519_dalek::SigningKey::from_bytes(&[4u8;32]).verifying_key().to_bytes());
        let mut b=Session::new_responder([4u8;32], ed25519_dalek::SigningKey::from_bytes(&[3u8;32]).verifying_key().to_bytes());
        let h=a.start().unwrap(); let ha=b.receive_hello(h).unwrap(); a.receive_hello_ack(ha).unwrap();
        let aa=a.make_auth().unwrap(); let ab=b.make_auth().unwrap();
        a.receive_auth(ab).unwrap(); b.receive_auth(aa).unwrap();
        let mut ack=b.make_finish_ack().unwrap(); ack.finished.replace_range(0..2,"ff");
        assert_eq!(a.receive_finish_ack(ack),Err(SessionError::Authentication));
        assert!(!a.active());
    }
}

#[cfg(test)]
mod trust_and_nonce_tests {
    use super::*;
    use ed25519_dalek::SigningKey;

    #[test]
    fn rejects_identity_not_matching_pretrusted_fingerprint_key() {
        let trusted = SigningKey::from_bytes(&[8u8;32]).verifying_key().to_bytes();
        let impostor = SigningKey::from_bytes(&[9u8;32]).verifying_key().to_bytes();
        let mut responder = Session::new_responder([7u8;32], trusted);
        let mut attacker = Session::new_initiator([9u8;32], [0u8;32]);
        let hello = attacker.start().unwrap();
        assert_eq!(responder.receive_hello(hello), Err(SessionError::Authentication));
        assert!(!responder.active());
        let _ = impostor;
    }

    #[test]
    fn independently_generated_handshakes_have_fresh_nonces() {
        let peer = SigningKey::from_bytes(&[2u8;32]).verifying_key().to_bytes();
        let a = Session::new_initiator([1u8;32], peer);
        let b = Session::new_initiator([1u8;32], peer);
        assert_ne!(a.local_nonce, b.local_nonce);
    }
}
