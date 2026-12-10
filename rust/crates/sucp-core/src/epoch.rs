//! Monotonic group/application epoch key schedule.
//! Each epoch is derived from the previous epoch key with HKDF-SHA-256.
//! Rotation is one-way: old key material is zeroized and cannot be requested again.
use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EpochError { InvalidContext, EpochExhausted, NonMonotonic }

pub struct EpochKeySchedule {
    context: Vec<u8>,
    epoch: u32,
    key: [u8; 32],
}

impl EpochKeySchedule {
    pub fn new(root_key: [u8; 32], context: &[u8]) -> Result<Self, EpochError> {
        if context.is_empty() || context.len() > 1024 { return Err(EpochError::InvalidContext); }
        let hk = Hkdf::<Sha256>::new(Some(b"SUCP-EPOCH-ROOT-v1"), &root_key);
        let mut key = [0u8; 32];
        let mut info = b"SUCP-EPOCH-KEY-v1".to_vec();
        info.extend_from_slice(context);
        hk.expand(&info, &mut key).map_err(|_| EpochError::InvalidContext)?;
        Ok(Self { context: context.to_vec(), epoch: 0, key })
    }

    pub fn epoch(&self) -> u32 { self.epoch }
    pub fn current_key(&self) -> &[u8; 32] { &self.key }

    /// Advance exactly one epoch. Call only after the protocol's authenticated
    /// epoch-change control message has been accepted by every authorized peer.
    pub fn rotate(&mut self, next_epoch: u32) -> Result<&[u8; 32], EpochError> {
        if self.epoch == u32::MAX { return Err(EpochError::EpochExhausted); }
        if next_epoch != self.epoch + 1 { return Err(EpochError::NonMonotonic); }
        let hk = Hkdf::<Sha256>::new(Some(&self.epoch.to_be_bytes()), &self.key);
        let mut next = [0u8; 32];
        let mut info = b"SUCP-EPOCH-ROTATE-v1".to_vec();
        info.extend_from_slice(&(next_epoch).to_be_bytes());
        info.extend_from_slice(&self.context);
        hk.expand(&info, &mut next).map_err(|_| EpochError::InvalidContext)?;
        self.key.zeroize();
        self.key = next;
        self.epoch = next_epoch;
        Ok(&self.key)
    }
}

impl Drop for EpochKeySchedule {
    fn drop(&mut self) { self.key.zeroize(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn epoch_rotation_is_monotonic_and_changes_key_material() {
        let mut schedule = EpochKeySchedule::new([7; 32], b"conversation:alpha").unwrap();
        let first = *schedule.current_key();
        assert_eq!(schedule.rotate(2), Err(EpochError::NonMonotonic));
        assert_eq!(schedule.epoch(), 0);
        let second = *schedule.rotate(1).unwrap();
        assert_ne!(first, second);
        assert_eq!(schedule.epoch(), 1);
        assert_eq!(schedule.rotate(1), Err(EpochError::NonMonotonic));
        let third = *schedule.rotate(2).unwrap();
        assert_ne!(second, third);
    }
}
