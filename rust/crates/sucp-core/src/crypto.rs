//! RustCrypto building blocks matching SUCP-SESSION-1 WebCrypto parameters.
//! Wire adapters must still supply the exact JS transcript bytes and SEC1 keys.
use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm, Nonce};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use p256::{ecdh::diffie_hellman, elliptic_curve::sec1::ToEncodedPoint, PublicKey, SecretKey};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CryptoError { InvalidKey, InvalidSignature, Kdf, Aead }

pub fn ed25519_sign(secret_seed: &[u8; 32], message: &[u8]) -> [u8; 64] {
    SigningKey::from_bytes(secret_seed).sign(message).to_bytes()
}
pub fn ed25519_verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> Result<(), CryptoError> {
    let key = VerifyingKey::from_bytes(public_key).map_err(|_| CryptoError::InvalidKey)?;
    key.verify(message, &Signature::from_bytes(signature)).map_err(|_| CryptoError::InvalidSignature)
}

/// P-256 ECDH using SEC1 uncompressed public points (65 bytes).
pub fn p256_ecdh(secret_bytes: &[u8; 32], peer_sec1: &[u8]) -> Result<[u8; 32], CryptoError> {
    let secret = SecretKey::from_slice(secret_bytes).map_err(|_| CryptoError::InvalidKey)?;
    let peer = PublicKey::from_sec1_bytes(peer_sec1).map_err(|_| CryptoError::InvalidKey)?;
    let shared = diffie_hellman(secret.to_nonzero_scalar(), peer.as_affine());
    Ok((*shared.raw_secret_bytes()).into())
}
pub fn p256_public_sec1(secret_bytes: &[u8; 32]) -> Result<Vec<u8>, CryptoError> {
    let secret = SecretKey::from_slice(secret_bytes).map_err(|_| CryptoError::InvalidKey)?;
    Ok(secret.public_key().to_encoded_point(false).as_bytes().to_vec())
}

/// Mirrors WebCrypto deriveSessionMaterial: salt=SHA256(UTF8(transcript)),
/// info="SUCP/SESSION/1/" + label, IKM=P-256 ECDH shared secret.
pub fn session_hkdf(shared_secret: &[u8; 32], transcript: &[u8], label: &str) -> Result<[u8; 32], CryptoError> {
    let salt = Sha256::digest(transcript);
    let hk = Hkdf::<Sha256>::new(Some(&salt), shared_secret);
    let mut out = [0u8; 32];
    let info = format!("SUCP/SESSION/1/{label}");
    hk.expand(info.as_bytes(), &mut out).map_err(|_| CryptoError::Kdf)?;
    Ok(out)
}
pub fn aes256gcm_encrypt(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKey)?;
    cipher.encrypt(Nonce::from_slice(nonce), Payload { msg: plaintext, aad }).map_err(|_| CryptoError::Aead)
}
pub fn aes256gcm_decrypt(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKey)?;
    cipher.decrypt(Nonce::from_slice(nonce), Payload { msg: ciphertext, aad }).map_err(|_| CryptoError::Aead)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ed25519_sign_verify_and_reject_tampering() {
        let seed = [7u8; 32];
        let sk = SigningKey::from_bytes(&seed);
        let sig = ed25519_sign(&seed, b"SUCP transcript");
        assert!(ed25519_verify(sk.verifying_key().as_bytes(), b"SUCP transcript", &sig).is_ok());
        assert_eq!(ed25519_verify(sk.verifying_key().as_bytes(), b"tampered", &sig), Err(CryptoError::InvalidSignature));
    }
    #[test]
    fn p256_ecdh_is_symmetric_and_hkdf_is_label_separated() {
        let a = [3u8; 32]; let b = [9u8; 32];
        let ap = p256_public_sec1(&a).unwrap(); let bp = p256_public_sec1(&b).unwrap();
        let ab = p256_ecdh(&a, &bp).unwrap(); let ba = p256_ecdh(&b, &ap).unwrap();
        assert_eq!(ab, ba);
        let k1 = session_hkdf(&ab, b"shared transcript", "A_TO_B").unwrap();
        let k2 = session_hkdf(&ba, b"shared transcript", "B_TO_A").unwrap();
        assert_ne!(k1, k2);
    }
    #[test]
    fn aes_gcm_authenticates_ciphertext_and_aad() {
        let key = [0x42; 32]; let nonce = [0x24; 12];
        let ct = aes256gcm_encrypt(&key, &nonce, b"header", b"hello").unwrap();
        assert_eq!(aes256gcm_decrypt(&key, &nonce, b"header", &ct).unwrap(), b"hello");
        assert_eq!(aes256gcm_decrypt(&key, &nonce, b"changed", &ct), Err(CryptoError::Aead));
        let mut bad = ct; bad[0] ^= 1;
        assert_eq!(aes256gcm_decrypt(&key, &nonce, b"header", &bad), Err(CryptoError::Aead));
    }
}
