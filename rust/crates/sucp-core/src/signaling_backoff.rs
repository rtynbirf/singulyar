//! WP03: deterministic reconnect/backoff policy for the signaling transport.
//!
//! Full-jitter exponential backoff (AWS-style): each attempt sleeps a random
//! duration in `[0, min(base << attempt, max)]`. Full jitter is the industry
//! best practice for reconnect storms because it spreads retry load evenly
//! instead of synchronising clients on every step. The RNG is a seeded
//! SplitMix64 so the policy is fully deterministic and unit-testable; the
//! peer seeds it from OS entropy at startup.
use rand_core::RngCore;

/// SplitMix64: tiny, high-quality, deterministic — enough for jitter.
#[derive(Debug, Clone)]
pub struct SplitMix64(u64);

impl SplitMix64 {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }
}

impl RngCore for SplitMix64 {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn next_u32(&mut self) -> u32 {
        (self.next_u64() >> 32) as u32
    }
    fn fill_bytes(&mut self, dest: &mut [u8]) {
        for chunk in dest.chunks_mut(8) {
            let value = self.next_u64().to_le_bytes();
            chunk.copy_from_slice(&value[..chunk.len()]);
        }
    }
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(dest);
        Ok(())
    }
}

/// One scheduled reconnect attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconnectAttempt {
    /// Zero-based attempt index.
    pub index: u32,
    /// How long to wait before this attempt, in milliseconds.
    pub delay_ms: u64,
    /// The un-jittered exponential cap this delay was drawn under.
    pub ceiling_ms: u64,
}

/// Full-jitter exponential backoff with a hard attempt budget.
#[derive(Debug, Clone)]
pub struct BackoffPolicy {
    base_ms: u64,
    max_ms: u64,
    max_attempts: u32,
    attempt: u32,
    rng: SplitMix64,
}

impl BackoffPolicy {
    /// Build a policy; panics-free: degenerate inputs are normalised
    /// (zero base becomes 1 ms, zero max becomes the base, zero attempts
    /// becomes 1) so `next_attempt` always makes progress.
    pub fn new(base_ms: u64, max_ms: u64, max_attempts: u32, seed: u64) -> Self {
        let base_ms = base_ms.max(1);
        let max_ms = max_ms.max(base_ms);
        let max_attempts = max_attempts.max(1);
        Self {
            base_ms,
            max_ms,
            max_attempts,
            attempt: 0,
            rng: SplitMix64::new(seed),
        }
    }

    /// The next attempt, or `None` when the attempt budget is exhausted.
    /// A successful connection calls [`reset`](Self::reset) to restore the
    /// full budget and the base delay.
    pub fn next_attempt(&mut self) -> Option<ReconnectAttempt> {
        if self.attempt >= self.max_attempts {
            return None;
        }
        let ceiling_ms = self
            .base_ms
            .saturating_mul(1u64 << self.attempt.min(62))
            .min(self.max_ms);
        // Full jitter: uniform in [0, ceiling]. A zero floor keeps the very
        // first immediate retry cheap without synchronising peers.
        let delay_ms = if ceiling_ms == 0 {
            0
        } else {
            self.rng.next_u64() % (ceiling_ms + 1)
        };
        let result = ReconnectAttempt { index: self.attempt, delay_ms, ceiling_ms };
        self.attempt += 1;
        Some(result)
    }

    /// Successful reconnect: restore the full attempt budget and base delay.
    pub fn reset(&mut self) {
        self.attempt = 0;
    }

    pub fn attempts_used(&self) -> u32 {
        self.attempt
    }

    pub fn max_attempts(&self) -> u32 {
        self.max_attempts
    }

    pub fn base_ms(&self) -> u64 {
        self.base_ms
    }

    pub fn max_ms(&self) -> u64 {
        self.max_ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attempts_are_bounded_and_exhaustion_is_honest() {
        let mut policy = BackoffPolicy::new(100, 5_000, 4, 0xC0FFEE);
        for expected in 0..4u32 {
            let attempt = policy
                .next_attempt()
                .unwrap_or_else(|| panic!("attempt {expected} must exist"));
            assert_eq!(attempt.index, expected);
        }
        assert!(policy.next_attempt().is_none(), "budget exhausted");
        assert_eq!(policy.attempts_used(), 4);
    }

    #[test]
    fn delays_respect_full_jitter_bounds_and_cap() {
        let mut policy = BackoffPolicy::new(100, 400, 8, 42);
        let ceilings = [100, 200, 400, 400, 400, 400, 400, 400];
        for (index, ceiling) in ceilings.iter().enumerate() {
            let attempt = policy.next_attempt().expect("attempt exists");
            assert_eq!(attempt.index as usize, index);
            assert_eq!(attempt.ceiling_ms, *ceiling, "exponential ceiling then cap");
            assert!(attempt.delay_ms <= attempt.ceiling_ms, "full jitter bound");
        }
    }

    #[test]
    fn same_seed_same_sequence() {
        let mut a = BackoffPolicy::new(50, 1_000, 5, 7);
        let mut b = BackoffPolicy::new(50, 1_000, 5, 7);
        for _ in 0..5 {
            assert_eq!(a.next_attempt(), b.next_attempt());
        }
        let mut c = BackoffPolicy::new(50, 1_000, 5, 8);
        let mut differs = false;
        for _ in 0..5 {
            if a_clone_next(&mut c) != a_clone_next(&mut b) {
                differs = true;
            }
        }
        assert!(differs, "different seeds must produce different jitter");
    }

    fn a_clone_next(policy: &mut BackoffPolicy) -> Option<ReconnectAttempt> {
        policy.next_attempt()
    }

    #[test]
    fn reset_restores_full_budget() {
        let mut policy = BackoffPolicy::new(100, 1_000, 3, 9);
        for _ in 0..3 {
            let _ = policy.next_attempt();
        }
        assert!(policy.next_attempt().is_none());
        policy.reset();
        assert_eq!(policy.attempts_used(), 0);
        assert!(policy.next_attempt().is_some(), "budget restored");
        assert!(policy.next_attempt().is_some());
        assert!(policy.next_attempt().is_some());
        assert!(policy.next_attempt().is_none());
    }

    #[test]
    fn degenerate_inputs_make_progress() {
        let mut policy = BackoffPolicy::new(0, 0, 0, 1);
        let attempt = policy.next_attempt().expect("degenerate policy still retries");
        assert_eq!(attempt.index, 0);
        assert!(attempt.ceiling_ms >= 1);
        assert!(attempt.delay_ms <= attempt.ceiling_ms);
    }

    #[test]
    fn no_attempt_exceeds_max_delay() {
        let mut policy = BackoffPolicy::new(10_000, 60_000, 20, 0xDEAD_BEEF);
        for _ in 0..20 {
            let attempt = policy.next_attempt().expect("attempt exists");
            assert!(attempt.delay_ms <= attempt.ceiling_ms);
            assert!(attempt.ceiling_ms <= 60_000);
        }
    }
}
