# SINGULAR-32 — execution ledger / next implementation slice
Updated: 2026-12-23
Branch: `rumu`

## Operating rule
World-class practices are a quality benchmark and source of tested patterns, not a template, authority, or limit. Emerge a system-native solution. Improve the existing SINGULAR-32 organism; do not fork its player, stage, song model, or runtime.

## Product invariants
- The audience member/listener is the perceptual protagonist. Do not populate the stage with animals or substitute performers.
- A song skin is the stage's complete artistic treatment: architecture, scenic decoration, materials, lighting, palette, composition, motion and transitions — not merely a background image.
- A new song may require a new skin, but reuse compatible stage infrastructure and controls.
- Script, dramaturgy and direction are distinct, collaborating production functions.
- Audio measurements may modulate dynamics; never claim that amplitude analysis understands lyrics or semantics.
- Every semantic or visual choice must be traceable to a song-level brief, lyric/music evidence, dramaturgical decision and director's cue.
- Manual skin selection remains possible; automatic selection must be explainable and reversible.

## Current implementation slice
- Existing stage HTML is extended in-place.
- Runtime module: `js/s32-production-engine.js`.
- First authored production profile: RUVSON — «А что если да» (`VfnGUIhaK2Y`).
- Current profile contains timed script beats, dramaturgical movement/tension and a semantic stage-world model (space, transformation, spatial layers, symbolic motifs).
- Runtime `1.7.1` projects authored profiles into a versioned skin registry, validates compatible registrations, renders the authored spatial/scenic grammar into the existing stage, exposes a manual selector in the existing control panel, and accepts additional authored song profiles at runtime through `registerProfile()`.
- Manual selection is reversible through `selectSkin(songId, skinId)` or the in-panel selector; choose automatic mode to restore automatic selection. The override persists across timeline updates; newly registered compatible skins refresh the selector.
- Existing stage integration exposes the resolved skin ID and selection source as `data-s32-skin` and `data-s32-skin-source`.
- The legacy page controller now defers to the production engine's script phase and scene motion whenever a matching profile exists; legacy behavior remains only as an engine-absent fallback.
- The runtime can mount its scenic layer when the stage DOM appears after the engine's first initialization.
- Scenic visibility is keyed to the resolved `data-s32-skin`, not the original RUVSON-only skin selector; newly registered song skins therefore reveal the shared scenic layer. Contract coverage guards this.
- The first implementation is a manually authored profile, not generalized AI semantic comprehension.
- No E2E/browser test or Pages deployment is claimed until run evidence exists.

## Next engineering tasks (ordered)
1. ~~Add deterministic unit tests for profile schema, cue ordering, cue selection boundaries, unknown-song behavior and reduced-motion behavior.~~ Implemented in `tests/production-engine-contract.mjs`; CI executes it in the Pages build.
2. ~~Add a scene/skin registry contract: stable skin ID, song associations, assets, required capabilities, version, provenance and manual override.~~ Implemented in runtime `1.5.0`; registry validates stable IDs, known song associations and cue ordering; manual override is reversible, seek-safe and available in the existing UI. `registerProfile()` admits new authored song dramaturgy and direction profiles without editing the engine's internal profile table.
3. Move remaining stage activation and visual rendering from the legacy song-specific conditionals into registry-driven skin activation, preserving existing IDs and backwards compatibility.
4. Add a production brief artifact per song: whole-work interpretation, lyric segments, musical evidence, dramatic progression, visual thesis, anti-literalization checks and director's rationale.
5. Expand the semantic world grammar: spatial architecture, depth, symbolic motifs, materials, light, movement and transitions. Do not substitute generic interiors, furniture catalogues or random props for a song-specific scenic world.
6. Implement review gates and feedback loops between script, dramaturgy, direction and QC; revisions invalidate only affected downstream artifacts.
7. Run browser regression and Pages smoke test; attach evidence to this ledger.

## Acceptance criteria
- Existing player, lyrics, controls and song catalogue continue working.
- Each skin changes the full scenic composition, not just color/background.
- No automatically generated human/animal stage performers.
- Song-specific objects and gestures are justified by whole-work context.
- Manual override survives automatic updates.
- Cue timelines are deterministic and seek-safe.
- Tests cover boundary times, missing profile, unknown song and switching songs.
- Claims of deployed/working status are backed by browser or CI evidence.

## Work log
- 2026-12-23: first integrated production runtime and authored skin committed on `rumu`; files fetched back for source verification.
- 2026-12-23: Pages run `51410873081` completed successfully for commit `f40f65c`; its named deterministic production-engine contract step passed.
- 2026-12-23: runtime expanded to versioned, extensible skin registry (`1.2.0`) with validated registrations and reversible manual override; contract tests expanded accordingly.
- 2026-12-23: existing stage now publishes the resolved skin ID and selection source as data attributes.
- 2026-12-23: removed duplicate song-phase and stage-motion writes from the legacy page controller; the production engine is now authoritative when a profile exists, with legacy behavior retained only as a fallback if the engine is absent.
- 2026-12-23: hardened stage mounting so a late-created stage DOM still receives the scenic layer; contract test added.
- 2026-12-23: added `registerProfile()` so additional authored song profiles can join the live runtime through a validated public API; contract tests cover valid and invalid registration.
- 2026-12-23: bumped runtime to `1.5.0`; added a contract test for live profile registration.
- 2026-12-23: runtime `1.6.0–1.7.1` replaces generic interior dressing with a semantic stage-world model; adds world-schema and domestic-furnishing rejection; the world model is returned by runtime updates.
- 2026-12-23: added `docs/S32_WORLD_PRODUCTION_CONTRACT.md`, defining 12 production phases, world-profile schema, gates, QC and integration invariants.
- Pending: obtain successful CI for the latest engine/controller/profile-registry/visibility changes, then add browser regression and Pages smoke evidence.


## AAPS creative-specialty production cycles — 2026-12-23

Added four versioned specifications under `docs/production/specialties/`:
- `SCW-01-SCREENWRITER-PRODUCTION-CYCLE.md` — full screenwriter cycle.
- `DRAM-01-DRAMATURGY-PRODUCTION-CYCLE.md` — full dramaturgy cycle.
- `DIR-01-DIRECTING-PRODUCTION-CYCLE.md` — full directing cycle.
- `THREE-SPECIALTY-PRODUCTION-PIPELINE.md` — cross-cycle contracts, gates, orchestration, handoffs and integration tests.

The production model follows the completeness principle of `ПРОИЗВОДСТВО(4).txt`: intake/research/concept, specialized production operations, QC, approval, handoff, change control, archive/postmortem and continuous improvement. The three roles have distinct responsibilities; the director's scene/scenography model explicitly does not equate scene with room/interior or require props, furniture, textiles, crowds, people or animals.

Existing AAPS cycles (including C12/C14) are to be reused as specialized downstream capabilities, not duplicated. These are design specifications committed to the repository; runtime orchestration, UI wiring and CI verification remain implementation work and are not claimed complete.
