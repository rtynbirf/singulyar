# SUCP Threat Model — Initial Engineering Draft

**Status:** Scope template only. Not an independent security audit or claim that controls are complete.

## Assets
Peer identity keys/bindings; ephemeral session secrets, traffic keys, nonces and transcript state; message plaintext/metadata; durable outbox/inbox and replay state; Relay ciphertext and snapshot key; backup generations/keys; TURN/signaling credentials; browser identity storage and application origin.

## Trust boundaries
Browser origin/JS context; native peer and local DB; peer network/TURN; LINK signaling; Relay mailbox/storage; backup destination/operator host; CI runners/build dependencies/release artifacts.

## Threat actors/failures
Network attacker (observe/replay/delay/modify); malicious peer; compromised signaling/Relay; same-origin XSS or dependency compromise; local host/account compromise or stolen backup; malicious dependency/build artifact/CI runner; operator error, key loss, disk full, corruption and process crash.

## Questions to resolve with code and tests
1. Is peer identity bound to handshake transcript and expected identity?
2. Are downgrade, replay, reflection and unknown-version attacks rejected?
3. Are nonce/sequence uniqueness and key separation maintained across restart/replay?
4. What forward-secrecy and post-compromise recovery properties exist?
5. How are identity changes, revocation and key rotation authenticated and shown to users?
6. What metadata is visible to signaling, TURN and Relay operators?
7. Can same-origin script access plaintext or invoke identity operations?
8. How are TURN/signaling credentials scoped, rotated and revoked?
9. Can snapshot/backup/restore expose data or roll state backward?
10. What happens under malicious payloads, resource exhaustion and reconnect floods?

Map each threat to source, invariant, test, residual risk and reviewer. Include negative tests. Preserve these distinctions: non-extractable browser keys do not defend against XSS; encrypted server snapshots do not establish E2EE; signaling TLS is not media E2EE; DataChannel encryption is not a reviewed SFrame design. Independent crypto audit remains separate.
