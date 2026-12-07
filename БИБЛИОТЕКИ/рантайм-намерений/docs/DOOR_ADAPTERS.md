# Door adapters: discovery and execution boundary

## Ownership

Each door owns its adapter. An adapter registers itself in the page-local
`SNG_DOOR_ADAPTERS` registry under its door id. The registry is a discovery
index, not a central compiler or execution authority.

`SNG_EIR_ADAPTER.discoverDoorAdapters()` reads the registry and returns the
adapter id, version, declared capability and live probe status. A missing
adapter, an unavailable door and an adapter that needs user context remain
distinct states.

## Implemented adapters

| Door | Capability | Verified behavior | Explicit boundary |
|---|---|---|---|
| ·20 ФОНЕТИКА | `singulyar.s20.phonetics.romanize.v1` | Local phonetic romanization and syllable readback | Not translation; no TTS playback; no network dispatch |
| ·24 ПОЧТА | `singulyar.s24.mail.draft.v1` | Live probe; fail-closed when no existing identity is present | Local draft only; no identity creation; no send; actual draft persistence with an existing identity remains untested |

## EIR boundary

The Python EIR currently accepts an Agent-Message/0.1 route proposal, validates
its capability and origin, stores the effect in SQLite, and confirms the
postcondition. It does **not** execute the selected browser door. Door adapter
discovery and EIR task execution are separate contracts.

Before a door can be executed through EIR, the system still needs an explicit
execution protocol with:
- a registered capability and exact input schema;
- user consent for the specific side effect;
- idempotent task identity and correlation;
- browser-side dispatch and an execution receipt;
- independent postcondition verification;
- append-only evidence linked to code and workflow commits.

## Open work

- Connect the browser door registry to a permissioned EIR execution/acknowledgement protocol.
- Add and verify adapters for the remaining doors.
- Test S24 draft persistence in an isolated browser context with a test identity.
- Run G-D1 with real human formulations and independent quality scoring.

Unknown or unimplemented capability is not inferred from a nearby door. For
example, text translation remains UNKNOWN while the catalog has no translator
door; ·20 is phonetic romanization, not translation.
