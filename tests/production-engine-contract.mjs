import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'js/s32-production-engine.js'), 'utf8');

function makeElement(tagName = 'div') {
  return {
    tagName, children: [], dataset: {}, style: { values: {}, setProperty(k, v) { this.values[k] = String(v); } },
    className: '', id: '', hidden: false, textContent: '',
    appendChild(child) { this.children.push(child); child.parentNode=this; if (child.id) elements.set(child.id, child); return child; },
    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; },
    get firstChild() { return this.children[0] || null; },
    setAttribute() {}
  };
}
const elements = new Map();
let house = null;
const canvas = makeElement(); canvas.id = 'canvas'; elements.set(canvas.id, canvas);
const panel = makeElement(); panel.id = 'panelCtl'; elements.set(panel.id, panel);
const head = makeElement('head');
const document = {
  head,
  createElement: makeElement,
  getElementById(id) { return elements.get(id) || null; }
};
const window = {};
vm.runInNewContext(source, { window, document, Math });
const engine = window.S32_PRODUCTION_ENGINE;

assert.ok(engine, 'runtime publishes S32_PRODUCTION_ENGINE');
assert.equal(engine.version, '1.8.1');
assert.equal(typeof engine.update, 'function');
assert.equal(typeof engine.ensure, 'function');
assert.equal(typeof engine.assessParentArtifactFreshness, 'function');
const lineageProfile = {
  provenance: { parentArtifacts: [
    { artifactId: 'meaning-brief', version: '2', ref: 'sha256:mb2' },
    { artifactId: 'beat-map', version: '4', ref: 'sha256:bm4' }
  ] }
};
assert.equal(engine.assessParentArtifactFreshness(lineageProfile, [
  { artifactId: 'meaning-brief', version: '2', ref: 'sha256:mb2' },
  { artifactId: 'beat-map', version: '4', ref: 'sha256:bm4' }
]).status, 'CURRENT', 'unchanged parent artifacts preserve freshness');
const changedParent = engine.assessParentArtifactFreshness(lineageProfile, [
  { artifactId: 'meaning-brief', version: '3', ref: 'sha256:mb3' },
  { artifactId: 'beat-map', version: '4', ref: 'sha256:bm4' }
]);
assert.equal(changedParent.status, 'STALE', 'changed Meaning Brief invalidates dependent review');
assert.equal(changedParent.reviewRequired, true);
assert.equal(engine.assessParentArtifactFreshness(lineageProfile, [
  { artifactId: 'meaning-brief', version: '2', ref: 'sha256:mb2' }
]).status, 'UNKNOWN', 'missing current parent is not silently treated as fresh');
assert.equal(engine.assessParentArtifactFreshness({ provenance: {} }, []).status, 'UNKNOWN',
  'profiles without recorded parent lineage remain explicitly unknown');


const gateProfile = { provenance: { parentArtifacts: [
  { artifactId: 'meaning-brief', version: '2', ref: 'sha256:mb2' },
  { artifactId: 'beat-map', version: '4', ref: 'sha256:bm4' },
  { artifactId: 'world-blueprint', version: '1', ref: 'sha256:wb1' }
] } };
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W03', [
  { artifactId: 'meaning-brief', version: '2', ref: 'sha256:mb2' }
], ['meaning-brief']).status, 'READY', 'W03 is ready when its declared parent is current');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W03', [
  { artifactId: 'meaning-brief', version: '3', ref: 'sha256:mb3' }
], ['meaning-brief']).status, 'BLOCKED', 'changed Meaning Brief blocks only gates that declare it');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W07', [
  { artifactId: 'world-blueprint', version: '1', ref: 'sha256:wb1' }
], ['world-blueprint']).status, 'READY', 'unrelated gate remains ready when its own parent is current');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W06', [], ['unrecorded-parent']).status, 'HOLD',
  'missing lineage is held, never treated as ready');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W06', [], ['meaning-brief']).status, 'HOLD',
  'recorded but unavailable current parent is held for evidence, not treated as an invalid gate');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W06', [], ['meaning-brief', 'meaning-brief']).status, 'UNKNOWN',
  'duplicate dependency declarations remain an invalid contract');
assert.equal(engine.assessProductionGateReadiness(gateProfile, 'W13', [], ['meaning-brief']).status, 'UNKNOWN',
  'unknown gates are not silently accepted');

assert.equal(typeof engine.detectUndeclaredDependencySignals, 'function');
const undeclaredSignal = engine.detectUndeclaredDependencySignals(
  ['meaning-brief', 'beat-map'],
  ['meaning-brief', 'world-blueprint']
);
assert.equal(undeclaredSignal.status, 'UNDECLARED_DEPENDENCY_SIGNAL',
  'observed downstream change outside declared lineage raises a hidden-dependency signal');
assert.deepEqual(Array.from(undeclaredSignal.undeclaredArtifactIds), ['world-blueprint']);
assert.equal(undeclaredSignal.assurance, 'OBSERVATION_SIGNAL_ONLY',
  'an observed signal is not proof of a causal dependency');
const noUndeclaredSignal = engine.detectUndeclaredDependencySignals(
  ['meaning-brief', 'beat-map'],
  ['meaning-brief']
);
assert.equal(noUndeclaredSignal.status, 'NO_SIGNAL_IN_OBSERVED_CHANGES',
  'absence of a signal is limited to the supplied observation');
assert.equal(engine.detectUndeclaredDependencySignals(['meaning-brief'], ['meaning-brief', ''])
  .status, 'UNKNOWN', 'malformed observation is not accepted');
assert.equal(engine.detectUndeclaredDependencySignals(['meaning-brief', 'meaning-brief'], [])
  .status, 'UNKNOWN', 'duplicate declarations are rejected');

assert.equal(typeof engine.assessControlledDependencyEvidence, 'function');
const controlledTrials = [
  { pairId:'pair-1', runId:'treatment-1', arm:'TREATMENT', unitRef:'unit:treatment-1', protocolRef:'protocol:fixture-v1', assignmentMethod:'RANDOMIZED', assignmentRef:'allocation:pair-1', measurementRef:'measurement:world-blueprint-v1', temporalRef:'timeline:pair-1', contextRef:'fixture-context-v1', confoundersRef:'fixture-controls-v1', intervention:{artifactId:'meaning-brief',before:'A',after:'B'}, outcome:{artifactId:'world-blueprint',before:'X',after:'Y'} },
  { pairId:'pair-1', runId:'control-1', arm:'CONTROL', unitRef:'unit:control-1', protocolRef:'protocol:fixture-v1', assignmentMethod:'RANDOMIZED', assignmentRef:'allocation:pair-1', measurementRef:'measurement:world-blueprint-v1', temporalRef:'timeline:pair-1', contextRef:'fixture-context-v1', confoundersRef:'fixture-controls-v1', intervention:{artifactId:'meaning-brief',before:'A',after:'A'}, outcome:{artifactId:'world-blueprint',before:'X',after:'X'} },
  { pairId:'pair-2', runId:'treatment-2', arm:'TREATMENT', unitRef:'unit:treatment-2', protocolRef:'protocol:fixture-v1', assignmentMethod:'RANDOMIZED', assignmentRef:'allocation:pair-2', measurementRef:'measurement:world-blueprint-v1', temporalRef:'timeline:pair-2', contextRef:'fixture-context-v1', confoundersRef:'fixture-controls-v1', intervention:{artifactId:'meaning-brief',before:'A',after:'C'}, outcome:{artifactId:'world-blueprint',before:'X',after:'Z'} },
  { pairId:'pair-2', runId:'control-2', arm:'CONTROL', unitRef:'unit:control-2', protocolRef:'protocol:fixture-v1', assignmentMethod:'RANDOMIZED', assignmentRef:'allocation:pair-2', measurementRef:'measurement:world-blueprint-v1', temporalRef:'timeline:pair-2', contextRef:'fixture-context-v1', confoundersRef:'fixture-controls-v1', intervention:{artifactId:'meaning-brief',before:'A',after:'A'}, outcome:{artifactId:'world-blueprint',before:'X',after:'X'} }
];
const controlledEvidence = engine.assessControlledDependencyEvidence(controlledTrials);
assert.equal(controlledEvidence.status, 'REPEATED_CONTROLLED_EFFECT_SIGNAL',
  'repeated intervention effects against matched controls support a causal hypothesis');
assert.equal(controlledEvidence.assurance, 'CAUSAL_EVIDENCE_NOT_PROOF',
  'controlled observations are not represented as proof of causation');
assert.equal(controlledEvidence.protocolStatus, 'DECLARATIONS_COMPLETE_NOT_VERIFIED',
  'protocol references are checked for completeness but are not claimed as authenticated evidence');
assert.equal(engine.assessControlledDependencyEvidence(controlledTrials.map((row,index)=>index===0?(({unitRef,...rest})=>rest)(row):row)).status, 'UNKNOWN',
  'missing experimental-unit provenance blocks interpretation');
assert.equal(engine.assessControlledDependencyEvidence(controlledTrials.map((row,index)=>index===1?({...row,unitRef:'unit:treatment-1'}):row)).reason, 'reused-experimental-unit',
  'reusing one experimental unit cannot masquerade as an independent replication');
assert.equal(engine.assessControlledDependencyEvidence(controlledTrials.map((row,index)=>index===1?({...row,assignmentRef:'allocation:other'}):row)).reason, 'matched-pair-protocol-context-or-measures-differ',
  'treatment and control must share the same recorded assignment protocol');
const mismatchedBaseline = controlledTrials.map((row,index) => index===1 ? {...row, outcome:{...row.outcome,before:'different-baseline'}} : row);
assert.equal(engine.assessControlledDependencyEvidence(mismatchedBaseline).reason, 'matched-pair-baselines-differ',
  'treatment and control must begin from the same measured outcome state');
const mismatchedInterventionBaseline = controlledTrials.map((row,index) => index===1 ? {...row, intervention:{...row.intervention,before:'different-input'}} : row);
assert.equal(engine.assessControlledDependencyEvidence(mismatchedInterventionBaseline).reason, 'matched-pair-baselines-differ',
  'treatment and control must begin from the same intervention state');
const noEffectTrials = controlledTrials.map(row => ({...row, outcome:{...row.outcome, after:row.outcome.before}}));
assert.equal(engine.assessControlledDependencyEvidence(noEffectTrials).status, 'NO_EFFECT_OBSERVED');
const confoundedTrials = controlledTrials.map(row => ({...row, confoundersRef:row.runId}));
assert.equal(engine.assessControlledDependencyEvidence(confoundedTrials).status, 'UNKNOWN',
  'unmatched confounder context cannot support causal inference');
assert.equal(engine.assessControlledDependencyEvidence(controlledTrials.slice(0, 2)).status, 'UNKNOWN',
  'one matched pair is insufficient for repeated evidence');
const mixedTrials = controlledTrials.map((row,index) => index===2 ? {...row,outcome:{...row.outcome,after:row.outcome.before}} : row);
assert.equal(engine.assessControlledDependencyEvidence(mixedTrials).status, 'INCONCLUSIVE',
  'mixed treatment effects remain inconclusive');
assert.equal(engine.assessControlledDependencyEvidence(controlledTrials.map(row=>({...row,runId:'duplicate'}))).status, 'UNKNOWN',
  'reused run identifiers are not independent replications');

const profile = engine.profiles.VfnGUIhaK2Y;
assert.ok(profile, 'known song profile is registered');
assert.equal(profile.id, 'VfnGUIhaK2Y');
assert.ok(profile.script.beats.length > 0, 'profile contains script beats');
assert.ok(profile.direction.skin, 'profile has a stable visual skin id');
assert.equal(profile.direction.skin, 'threshold-of-possibility', 'world identity names the semantic stage concept');
assert.ok(profile.direction.palette.length > 0, 'profile has a palette');
assert.ok(profile.direction.architecture, 'profile has architectural direction');
assert.ok(profile.direction.objects.length > 0, 'profile has decorative objects');
assert.ok(profile.direction.cues.length > 0, 'profile has visual cues');
assert.ok(profile.direction.world.space, 'profile defines the conceptual stage space');
assert.ok(profile.direction.world.transformation, 'profile defines how the world transforms');
assert.ok(profile.direction.world.spatialLayers.length > 0, 'profile defines spatial depth layers');
assert.ok(profile.direction.world.symbolicMotifs.length > 0, 'profile defines meaning-bearing visual motifs');
assert.equal(typeof engine.listSkins, 'function');
assert.equal(typeof engine.getSkin, 'function');
assert.equal(typeof engine.registerSkin, 'function');
assert.equal(typeof engine.selectSkin, 'function');
assert.equal(typeof engine.resolveSkin, 'function');
assert.equal(typeof engine.syncSkinControl, 'function');
assert.equal(typeof engine.registerProfile, 'function');
assert.equal(typeof engine.validateWorldIdentity, 'function');
assert.equal(typeof engine.compareWorldProfileContinuity, 'function');
assert.equal(engine.validateWorldIdentity(profile).status, 'PASS');
assert.equal(engine.validateWorldIdentity(profile).provenanceStatus, 'PARTIAL');
assert.equal(profile.identity.status, 'PROVISIONAL');

const registeredSkins = engine.listSkins();
assert.equal(registeredSkins.length, 1, 'authored profiles are projected into the shared skin registry');
const registeredSkin = engine.getSkin(profile.direction.skin);
assert.equal(registeredSkin.id, profile.direction.skin);
assert.equal(registeredSkin.version, '1.0.0');
assert.deepEqual(Array.from(registeredSkin.songIds), [profile.id]);
assert.ok(registeredSkin.capabilities.includes('architecture'));
assert.ok(registeredSkin.capabilities.includes('decoration'));
assert.equal(registeredSkin.provenance.kind, 'authored-production-profile');
assert.equal(engine.resolveSkin(profile.id).selectedBy, 'automatic');

const clone = value => JSON.parse(JSON.stringify(value));
const mutableRevision = clone(profile);
mutableRevision.direction.palette = mutableRevision.direction.palette.slice().reverse();
const mutableContinuity = engine.compareWorldProfileContinuity(profile, mutableRevision);
assert.equal(mutableContinuity.status, 'PASS', 'declared mutable visual changes preserve structural continuity');
assert.ok(mutableContinuity.changedMutablePaths.includes('direction.palette'));
const lineageBase = clone(profile);
lineageBase.provenance.parentArtifacts = [
  { artifactId: 'meaning-brief', version: '2', ref: 'sha256:meaning-brief-v2' },
  { artifactId: 'beat-map', version: '4', ref: 'sha256:beat-map-v4' }
];
const lineageUnchanged = clone(lineageBase);
assert.equal(engine.compareWorldProfileContinuity(lineageBase, lineageUnchanged).status, 'PASS',
  'unchanged parent artifact lineage preserves continuity');
const lineageChanged = clone(lineageBase);
lineageChanged.provenance.parentArtifacts[0] = {
  artifactId: 'meaning-brief', version: '3', ref: 'sha256:meaning-brief-v3'
};
const changedLineageContinuity = engine.compareWorldProfileContinuity(lineageBase, lineageChanged);
assert.equal(changedLineageContinuity.status, 'PARTIAL',
  'changed parent lineage cannot silently pass as continuous');
assert.equal(changedLineageContinuity.reason, 'parent-artifact-lineage-changed');
assert.equal(changedLineageContinuity.reviewRequired, true);
const lineageDropped = clone(lineageBase);
delete lineageDropped.provenance.parentArtifacts;
assert.equal(engine.compareWorldProfileContinuity(lineageBase, lineageDropped).reason,
  'parent-artifact-lineage-changed', 'dropping recorded parent lineage requires review');
const essentialRevision = clone(profile);
essentialRevision.direction.world.space += ' / changed';
const provisionalContinuity = engine.compareWorldProfileContinuity(profile, essentialRevision);
assert.equal(provisionalContinuity.status, 'PARTIAL', 'essential change in a provisional profile requires review');
assert.ok(provisionalContinuity.changedEssentialPaths.includes('direction.world.space'));
const approvedBase = clone(profile);
approvedBase.identity.status = 'APPROVED';
approvedBase.identity.approvalRef = 'human-review:fixture-001';
approvedBase.provenance.status = 'VERIFIED';
approvedBase.provenance.author = 'test-fixture';
approvedBase.provenance.createdAt = '2026-12-27T00:00:00Z';
approvedBase.provenance.verifiedBy = 'reviewer-fixture';
approvedBase.provenance.verificationRef = 'review:fixture-001';
const approvedRevision = clone(approvedBase);
approvedRevision.direction.world.space += ' / changed';
assert.equal(engine.compareWorldProfileContinuity(approvedBase, approvedRevision).status, 'FAIL');
const boundaryRevision = clone(profile);
boundaryRevision.identity.boundary.excludes.push('new-external-system');
assert.equal(engine.compareWorldProfileContinuity(profile, boundaryRevision).status, 'PARTIAL');
const differentUnit = clone(profile);
differentUnit.identity.unitId = 's32-world:another-unit';
assert.equal(engine.compareWorldProfileContinuity(profile, differentUnit).reason, 'different-unit');
const missingIdentity = clone(profile);
delete missingIdentity.identity;
assert.equal(engine.compareWorldProfileContinuity(profile, missingIdentity).status, 'UNKNOWN');
const missingProvenance = clone(profile);
delete missingProvenance.provenance;
assert.equal(engine.validateWorldIdentity(missingProvenance).status, 'UNKNOWN');

const falselyVerified = clone(profile);
falselyVerified.provenance.status = 'VERIFIED';
falselyVerified.provenance.author = 'UNKNOWN';
falselyVerified.provenance.createdAt = 'UNKNOWN';
assert.equal(engine.validateWorldIdentity(falselyVerified).status, 'UNKNOWN',
  'VERIFIED provenance cannot retain unknown author and creation time');
const unattestedVerified = clone(profile);
unattestedVerified.provenance.status = 'VERIFIED';
unattestedVerified.provenance.author = 'reviewed-author';
unattestedVerified.provenance.createdAt = '2026-12-27T00:00:00Z';
assert.equal(engine.validateWorldIdentity(unattestedVerified).reason, 'verified-provenance-missing-attestation',
  'VERIFIED provenance requires explicit verifier and verification reference');
const unresolvedIdentity = clone(profile);
unresolvedIdentity.identity.essentialPaths.push('direction.notDeclared');
assert.equal(engine.validateWorldIdentity(unresolvedIdentity).status, 'UNKNOWN');
const falselyApproved = clone(profile);
falselyApproved.identity.status = 'APPROVED';
falselyApproved.identity.approvalRef = 'human-review:missing-provenance';
assert.equal(engine.validateWorldIdentity(falselyApproved).status, 'UNKNOWN',
  'approval cannot pass while provenance remains partial');

const alternateSkin = {
  id: 'test-alternate-skin', version: '0.1.0', songIds: [profile.id],
  assets: { mode: 'test-fixture', external: [] },
  capabilities: ['architecture', 'decoration'],
  provenance: { kind: 'contract-test-fixture' },
  direction: { ...profile.direction, skin: 'test-alternate-skin' }
};
assert.equal(engine.registerSkin(alternateSkin).ok, true, 'valid compatible skin can join the registry');
const identityBreakingSkin = { ...alternateSkin, id: 'identity-breaking-skin', direction: { ...profile.direction, world: { ...profile.direction.world, space: 'a different authored world' } } };
assert.equal(engine.registerSkin(identityBreakingSkin).reason, 'world-identity-review-required');
assert.equal(engine.registerSkin(alternateSkin).reason, 'duplicate-skin', 'registry rejects duplicate stable IDs');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-world', direction: { ...profile.direction, world: null } }).reason,
  'incomplete-world-model', 'registry rejects a skin without a semantic spatial model');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-interior', direction: { ...profile.direction, objects: [['chair', 'chair']] } }).reason,
  'domestic-interior-object-not-stage-space', 'registry rejects generic domestic furnishing as a substitute for scenography');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-order', direction: { cues: [{ at: 5 }, { at: 1 }] } }).reason, 'unsorted-cues');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-start', direction: { ...profile.direction, cues: [{ ...profile.direction.cues[0], at: 1 }] } }).reason, 'missing-zero-cue');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-objects', direction: { ...profile.direction, objects: [] } }).reason, 'missing-decoration-catalogue');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'bad-time', direction: { ...profile.direction, cues: [{ ...profile.direction.cues[0], at: -1 }] } }).reason, 'invalid-cue-time');

assert.equal(engine.selectSkin(profile.id, 'test-alternate-skin').ok, true);
assert.equal(engine.update({ songId: profile.id, time: 0, energy: 0 }).visualSkin, 'test-alternate-skin',
  'manual override selects a separately registered compatible skin');
assert.equal(elements.get('s32Decor').dataset.skinId, 'test-alternate-skin');
assert.equal(elements.get('s32Decor').children.length, 12, 'switching skins replaces, rather than stacks, decorative nodes');
const skinSelect = elements.get('s32SkinSelect');
assert.ok(skinSelect, 'manual skin selector is mounted in the existing control panel');
assert.equal(skinSelect.children.length, 3, 'selector lists automatic mode and every compatible registered skin');
assert.equal(skinSelect.value, 'test-alternate-skin');
assert.equal(engine.registerSkin({ ...alternateSkin, id: 'late-registered-skin' }).ok, true);
engine.update({ songId: profile.id, time: 7.3, energy: 0 });
assert.equal(skinSelect.children.length, 4, 'selector refreshes when a new compatible skin is registered at runtime');
const addedProfile = {
  id: 'contract-song-002', title: 'A new song profile',
  script: { notion: 'A coherent authored premise', beats: [{ at: 0, key: 'opening', purpose: 'start' }] },
  dramaturgy: { thesis: 'A coherent authored thesis', movement: ['opening'], tension: [{ at: 0, v: 0.4 }] },
  direction: {
    ...profile.direction, skin: 'contract-skin-002',
    cues: [{ ...profile.direction.cues[0], at: 0, key: 'opening' }]
  },
  provenance: { status: 'PARTIAL', author: 'UNKNOWN', createdAt: 'UNKNOWN', sourceRefs: ['test:contract-song-002#profile'], note: 'test fixture' },
  identity: { ...profile.identity, unitId: 's32-world:contract-song-002', evidenceRefs: ['test:contract-song-002#profile'] }
};
assert.equal(engine.registerProfile(addedProfile).ok, true, 'new authored song profile joins the live engine');
assert.ok(engine.profiles['contract-song-002']);
assert.equal(engine.update({ songId: 'contract-song-002', time: 0, energy: 0 }).visualSkin, 'contract-skin-002');
assert.equal(engine.registerProfile(addedProfile).reason, 'duplicate-profile');
assert.equal(engine.registerProfile({ ...addedProfile, id: 'missing-identity-profile', identity: undefined }).reason, 'incomplete-world-identity');
assert.equal(engine.registerProfile({ ...addedProfile, id: 'missing-provenance-profile', provenance: undefined }).reason, 'incomplete-world-identity');
assert.equal(engine.registerProfile({ ...addedProfile, id: 'bad-profile', script: { beats: [{ at: 2 }] } }).reason, 'invalid-script-timeline');


/* сцена снова показывает песню-профиля — селектор перезвязывается к ней,
   ручной выбор переживает смену песен */
engine.update({ songId: profile.id, time: 7.3, energy: 0 });
assert.equal(skinSelect.value, 'test-alternate-skin',
  'dropdown keeps the manual choice across song updates');
skinSelect.value = '';
skinSelect.onchange();
assert.equal(engine.resolveSkin(profile.id).selectedBy, 'automatic',
  'manual selector restores automatic selection without a page reload');

engine.selectSkin(profile.id, 'test-alternate-skin'); /* выбор возвращают — дальше он держится */
assert.equal(engine.update({ songId: profile.id, time: 7.3, energy: 0 }).selectedBy, 'manual',
  'manual override persists across automatic timeline updates');
assert.equal(engine.selectSkin(profile.id, null).manual, false);
assert.equal(engine.update({ songId: profile.id, time: 0, energy: 0 }).visualSkin, profile.direction.skin);

assert.equal(engine.selectSkin('unknown-song', profile.direction.skin).reason, 'unknown-song');
assert.equal(engine.selectSkin(profile.id, 'missing-skin').reason, 'unknown-skin');


for (const [label, rows] of [
  ['script beats', profile.script.beats],
  ['dramaturgy tension', profile.dramaturgy.tension],
  ['direction cues', profile.direction.cues]
]) {
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i].at >= rows[i - 1].at, label + ' must be sorted by time');
  }
}
assert.equal(profile.script.beats[0].at, 0, 'script starts at time zero');
assert.equal(profile.direction.cues[0].at, 0, 'cue timeline starts at time zero');

engine.ensure();
house = elements.get('s32House');
assert.ok(house, 'runtime creates the scenic host when the live stage only provides #canvas');
assert.equal(house.parentNode, canvas, 'scenic host is mounted inside the existing stage');
assert.ok(elements.has('s32Decor'), 'runtime mounts the scenic layer inside its host');

const first = engine.update({ songId: profile.id, time: 0, energy: 0 });
assert.equal(first.visualSkin, profile.direction.skin);
assert.equal(canvas.dataset.s32Skin, profile.direction.skin);
assert.equal(first.worldIdentity.status, 'PROVISIONAL');
assert.equal(first.provenanceStatus, 'PARTIAL');
assert.equal(first.world.space, profile.direction.world.space);
assert.equal(first.scriptBeat, 'threshold');
assert.equal(elements.get('s32Decor').dataset.phase, 'threshold');
assert.equal(elements.get('s32Decor').hidden, false);
assert.equal(elements.get('s32Decor').dataset.skinId, profile.direction.skin);
assert.equal(elements.get('s32Decor').children.length, 12, 'decoration nodes are generated from the registered object catalogue');
assert.ok(elements.get('s32Decor').children.every(node => node.dataset.object),
  'each generated scenic element retains its catalogue identity');

const manual = engine.selectSkin(profile.id, profile.direction.skin);
assert.equal(manual.ok, true);
assert.equal(manual.manual, true);
const manualUpdate = engine.update({ songId: profile.id, time: 0, energy: 0 });
assert.equal(manualUpdate.selectedBy, 'manual', 'manual skin choice takes precedence over automatic selection');
assert.equal(manualUpdate.visualSkin, profile.direction.skin);
assert.equal(engine.selectSkin(profile.id, null).manual, false, 'clearing selection restores automatic skin choice');
assert.equal(engine.update({ songId: profile.id, time: 0, energy: 0 }).selectedBy, 'automatic');

assert.equal(house.style.values['--open'], '0.08');

assert.equal(engine.update({ songId: profile.id, time: 7.299, energy: 0.5 }).scriptBeat, 'threshold',
  'cue boundary is exclusive before its timestamp');
assert.equal(engine.update({ songId: profile.id, time: 7.3, energy: 0.5 }).scriptBeat, 'permission',
  'cue becomes active exactly at its timestamp');
assert.equal(engine.update({ songId: profile.id, time: 22.36, energy: 1 }).scriptBeat, 'reframing');
assert.equal(engine.update({ songId: profile.id, time: 80, energy: 1 }).scriptBeat, 'flight',
  'times after the final cue retain the final phase');

engine.update({ songId: profile.id, time: 73.44, energy: 0.2 });
assert.equal(engine.update({ songId: profile.id, time: 7.3, energy: 0.2 }).scriptBeat, 'permission',
  'backward seeking recomputes phase deterministically');
assert.equal(elements.get('s32Decor').dataset.phase, 'permission');

assert.equal(engine.update({ songId: 'unknown-song', time: 10, energy: 0 }), null,
  'unknown song returns null');
assert.equal(elements.get('s32Decor').hidden, true, 'unknown song hides the scenic layer');
assert.equal(canvas.dataset.s32Skin, undefined, 'unknown song clears the active world skin marker');

for (const [key, value] of Object.entries(profile.direction)) {
  if (key === 'objects') {
    const catalogue = value.map(item => item.join(' ')).join(' ').toLowerCase();
    assert.doesNotMatch(catalogue, /человек|люди|животн|птиц|кот|собак|исполнител/,
      'scenic object catalogue must not introduce performers or animals');
  }
}
assert.ok(source.includes('.canvas[data-s32-skin]:not([data-s32-skin=""]) .s32-decor{opacity:1}'),
  'every registered skin, not only the first song, reveals the scenic layer');
assert.ok(source.includes('@media(prefers-reduced-motion:reduce)'),
  'production scene respects the reduced-motion preference');
assert.equal(head.children.filter(node => node.id === 's32ProductionEngineStyle').length, 1,
  'runtime injects its stylesheet once');
const sceneSource = fs.readFileSync(path.join(process.cwd(), 'СИНГУЛЯР_32_СЦЕНА.html'), 'utf8');
assert.ok(sceneSource.includes('<script src="js/s32-production-engine.js?v=1.8.1" defer></script>'));
assert.ok(!sceneSource.includes('assets/scene-world-01.js'));
assert.ok(sceneSource.includes('window.S32_PRODUCTION_ENGINE.update'));
assert.ok(sceneSource.includes('songId: трекС32.id') && sceneSource.includes('time: симТ'));
assert.ok(sceneSource.includes('function энергияС32'));


assert.equal(typeof engine.assessEvidenceRecordIntegrity, 'function');
const requiredEvidence = [
  {ref:'protocol:1',kind:'PROTOCOL',claims:{version:1,method:'matched-pairs'}},
  {ref:'assignment:1',kind:'ASSIGNMENT',claims:{pairId:'p1',arm:'TREATMENT',unit:'u1'}}
];
const validEvidence = requiredEvidence.map(row=>({ref:row.ref,kind:row.kind,content:JSON.stringify(row.claims)}));
const evidenceMatch = engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence);
assert.equal(evidenceMatch.status,'CONTENT_MATCHED','document content is compared with the claims relied upon');
assert.equal(evidenceMatch.assurance,'CONTENT_CONSISTENCY_ONLY','content agreement is not represented as authenticity or truth');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence.slice(0,1)).reason,'evidence-record-missing:assignment:1');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence.map((row,i)=>i===1?({...row,content:JSON.stringify({pairId:'p1',arm:'CONTROL',unit:'u1'})}):row)).status,'CONTRADICTED',
  'tampered or contradictory document claims are not accepted');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence.map((row,i)=>i===0?({...row,kind:'ASSIGNMENT'}):row)).status,'CONTRADICTED',
  'evidence kind must match its declared role');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,[...validEvidence,validEvidence[0]]).reason,'duplicate-evidence-reference');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence.map((row,i)=>i===0?({...row,content:'not-json'}):row)).status,'CONTRADICTED');
assert.equal(engine.assessEvidenceRecordIntegrity(requiredEvidence,validEvidence.map((row,i)=>i===0?({...row,content:JSON.stringify({...requiredEvidence[0].claims,extra:'unclaimed'})}):row)).status,'CONTRADICTED',
  'unexpected additions are surfaced rather than silently ignored');

assert.equal(typeof engine.assessEvidenceProvenanceGraph,'function');
const provenanceGraph = [
 {ref:'evidence:a',sourceId:'archive:A',author:'declared-author-A',createdAt:'2026-12-01T10:00:00Z',parentRefs:[]},
 {ref:'evidence:b',sourceId:'archive:B',author:'declared-author-B',createdAt:'2026-12-02T10:00:00Z',parentRefs:[]},
 {ref:'evidence:c',sourceId:'derived:C',author:'declared-author-C',createdAt:'2026-12-03T10:00:00Z',parentRefs:['evidence:a']}
];
assert.equal(engine.assessEvidenceProvenanceGraph(provenanceGraph).status,'SHARED_PROVENANCE_ROOT',
 'a derived record sharing an ancestor is not counted as independent corroboration');
assert.equal(engine.assessEvidenceProvenanceGraph(provenanceGraph.slice(0,2)).status,'DISTINCT_DECLARED_ROOTS',
 'separate declared roots are reported without claiming authenticated independence');
assert.equal(engine.assessEvidenceProvenanceGraph([...provenanceGraph.slice(0,2),{...provenanceGraph[2],parentRefs:['missing:root']}]).status,'UNKNOWN',
 'unresolved lineage cannot be treated as an independent source');
assert.equal(engine.assessEvidenceProvenanceGraph([...provenanceGraph.slice(0,2),{...provenanceGraph[2],parentRefs:['evidence:a'],ref:'evidence:a'}]).status,'UNKNOWN',
 'duplicate provenance references are rejected');
assert.equal(engine.assessEvidenceProvenanceGraph([
 {...provenanceGraph[0],parentRefs:['evidence:cycle']},
 {...provenanceGraph[1],ref:'evidence:cycle',parentRefs:['evidence:a']}
]).status,'CONTRADICTED','cyclic provenance is rejected');
assert.equal(engine.assessEvidenceProvenanceGraph([{...provenanceGraph[0],author:'UNKNOWN'}]).status,'UNKNOWN',
 'unknown authorship is not upgraded by the provenance graph');
assert.equal(typeof engine.assessEvidenceIndependence,'function');
const independenceRecords = [
 {ref:'evidence:independent-a',controllerId:'org:alpha',informationRootIds:['dataset:one','protocol:shared']},
 {ref:'evidence:independent-b',controllerId:'org:beta',informationRootIds:['dataset:two']}
];
const declaredIndependent = engine.assessEvidenceIndependence(independenceRecords);
assert.equal(declaredIndependent.status,'NO_DECLARED_OVERLAP','distinct declared controllers and information roots are reported without claiming verified independence');
assert.equal(declaredIndependent.assurance,'DECLARED_INDEPENDENCE_METADATA_ONLY');
assert.equal(engine.assessEvidenceIndependence([{...independenceRecords[0],controllerId:'org:shared'},{...independenceRecords[1],controllerId:'org:shared'}]).status,'DECLARED_DEPENDENCE_SIGNAL','a shared declared controller is surfaced');
assert.equal(engine.assessEvidenceIndependence([{...independenceRecords[0],informationRootIds:['dataset:common']},{...independenceRecords[1],informationRootIds:['dataset:common']}]).status,'DECLARED_DEPENDENCE_SIGNAL','a shared declared information basis is surfaced');
assert.equal(engine.assessEvidenceIndependence([{...independenceRecords[0],controllerId:'org:shared',informationRootIds:['dataset:common']},{...independenceRecords[1],controllerId:'org:shared',informationRootIds:['dataset:common']}]).sharedInformationRoots.length,1,'shared controller and information lineage are both reported');
assert.equal(engine.assessEvidenceIndependence([independenceRecords[0],{...independenceRecords[1],controllerId:'UNKNOWN'}]).status,'UNKNOWN','missing controller identity cannot be treated as independence');
assert.equal(engine.assessEvidenceIndependence([independenceRecords[0],{...independenceRecords[1],informationRootIds:[]}]).status,'UNKNOWN','missing information lineage cannot be treated as independence');
assert.equal(engine.assessEvidenceIndependence([independenceRecords[0],{...independenceRecords[1],ref:'evidence:independent-a'}]).status,'UNKNOWN','duplicate evidence identifiers are rejected');
assert.equal(engine.assessEvidenceIndependence([independenceRecords[0],{...independenceRecords[1],informationRootIds:['dataset:two','dataset:two']}]).status,'UNKNOWN','duplicate roots inside one record are rejected rather than mistaken for cross-record dependence');

assert.equal(typeof engine.auditEvidenceSetStructure,'function');
const evidenceInventory=[
 {ref:'evidence:one-a',originId:'source:original-one'},
 {ref:'evidence:one-b',originId:'source:original-one'},
 {ref:'evidence:two',originId:'source:original-two'},
 {ref:'evidence:omitted',originId:'source:original-three'}
];
const evidenceSet=[
 {ref:'evidence:one-a',content:'{"claim":"alpha","count":1}',controllerChainIds:['publisher:local','agency:shared-parent'],informationRootIds:['dataset:alpha']},
 {ref:'evidence:one-b',content:'{ "count": 1, "claim": "alpha" }',controllerChainIds:['publisher:other','agency:shared-parent'],informationRootIds:['dataset:alpha']},
 {ref:'evidence:two',content:'{"claim":"beta"}',controllerChainIds:['publisher:third'],informationRootIds:['dataset:beta']}
];
const structureAudit=engine.auditEvidenceSetStructure(evidenceInventory,evidenceSet);
assert.equal(structureAudit.status,'STRUCTURE_MANIPULATION_SIGNAL');
assert.ok(structureAudit.signals.some(signal=>signal.type==='OMITTED_DECLARED_EVIDENCE'),'declared but unsubmitted evidence is surfaced');
assert.ok(structureAudit.signals.some(signal=>signal.type==='SOURCE_FRAGMENTATION_SIGNAL'),'multiple records mapped to one declared origin are not counted as separate origins');
assert.ok(structureAudit.signals.some(signal=>signal.type==='SHARED_CONTROLLER_CHAIN_SIGNAL'),'shared intermediary controller is detected through declared controller chains');
assert.ok(structureAudit.signals.some(signal=>signal.type==='SHARED_INFORMATION_BASIS_SIGNAL'),'shared information basis is detected');
assert.ok(structureAudit.signals.some(signal=>signal.type==='DUPLICATE_CONTENT_SIGNAL'),'identical structured content is detected despite JSON formatting and key-order changes');
assert.equal(structureAudit.assurance,'DECLARED_EVIDENCE_SET_STRUCTURE_ONLY');
const cleanStructureAudit=engine.auditEvidenceSetStructure(
 [{ref:'evidence:clean-a',originId:'source:clean-a'},{ref:'evidence:clean-b',originId:'source:clean-b'}],
 [
  {ref:'evidence:clean-a',content:'{"claim":"a"}',controllerChainIds:['controller:a'],informationRootIds:['root:a']},
  {ref:'evidence:clean-b',content:'{"claim":"b"}',controllerChainIds:['controller:b'],informationRootIds:['root:b']}
 ]);
assert.equal(cleanStructureAudit.status,'NO_DECLARED_STRUCTURE_SIGNAL','absence of declared overlap is not upgraded to verified independence');
assert.equal(engine.auditEvidenceSetStructure(evidenceInventory,[...evidenceSet,{...evidenceSet[0],ref:'evidence:unexpected'}]).status,'UNKNOWN',
 'records outside the declared inventory are not silently incorporated');
assert.equal(engine.auditEvidenceSetStructure(evidenceInventory,[...evidenceSet.slice(0,2),evidenceSet[2],{...evidenceSet[2],ref:'evidence:two'}]).status,'UNKNOWN',
 'duplicate evidence identifiers invalidate the audit');


assert.equal(typeof engine.auditEvidenceIntakeCoverage,'function');
const intakeScope={scopeId:'audit:pilot-01',authorityRef:'registry:external-01',snapshotRef:'snapshot:2026-12-27T12:00Z',cutoff:'2026-12-27T12:00:00Z',sequenceStart:10,sequenceEnd:11};
const intakeLedger=[
 {receiptId:'receipt:10',sequence:10,evidenceRef:'evidence:intake-a',receivedAt:'2026-12-27T10:00:00Z',sourceRef:'channel:upload',scopeId:'audit:pilot-01',snapshotRef:'snapshot:2026-12-27T12:00Z'},
 {receiptId:'receipt:11',sequence:11,evidenceRef:'evidence:intake-b',receivedAt:'2026-12-27T11:00:00Z',sourceRef:'channel:archive',scopeId:'audit:pilot-01',snapshotRef:'snapshot:2026-12-27T12:00Z'}
];
const intakeInventory=[
 {ref:'evidence:intake-a',intakeReceiptId:'receipt:10'},
 {ref:'evidence:intake-b',intakeReceiptId:'receipt:11'}
];
const intakeSupplied=[{ref:'evidence:intake-a'},{ref:'evidence:intake-b'}];
const intakeMatch=engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger,intakeInventory,intakeSupplied);
assert.equal(intakeMatch.status,'DECLARED_INTAKE_COVERAGE_MATCHED');
assert.equal(intakeMatch.assurance,'UNAUTHENTICATED_INTAKE_DECLARATION');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger,intakeInventory,[intakeSupplied[0]]).signals[0].type,'RECEIVED_EVIDENCE_OMITTED_FROM_AUDIT_SET');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger.slice(1),intakeInventory,intakeSupplied).status,'UNKNOWN','sequence gaps invalidate completeness claims');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger,intakeInventory,[...intakeSupplied,{ref:'evidence:unregistered'}]).status,'UNKNOWN','unregistered supplied evidence cannot be silently included');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,[...intakeLedger,{...intakeLedger[1],receiptId:'receipt:12',sequence:12,evidenceRef:'evidence:intake-c'}],intakeInventory,intakeSupplied).status,'UNKNOWN','ledger entries outside the declared sequence boundary invalidate the audit');
assert.equal(engine.auditEvidenceIntakeCoverage({...intakeScope,authorityRef:''},intakeLedger,intakeInventory,intakeSupplied).status,'UNKNOWN','missing external authority reference cannot support an intake audit');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger.map((row,index)=>index?row:{...row,scopeId:'audit:other'}),intakeInventory,intakeSupplied).status,'UNKNOWN','receipts from another audit scope cannot be mixed into this ledger');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger.map((row,index)=>index?row:{...row,snapshotRef:'snapshot:other'}),intakeInventory,intakeSupplied).status,'UNKNOWN','receipts from another ledger snapshot cannot be mixed into this audit');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger.map((row,index)=>index?row:{...row,receivedAt:'2026-12-27T13:00:00Z'}),intakeInventory,intakeSupplied).status,'UNKNOWN','receipts after the fixed cutoff are rejected');
assert.equal(engine.auditEvidenceIntakeCoverage(intakeScope,intakeLedger,[...intakeInventory,{ref:'evidence:unreceipted',intakeReceiptId:'receipt:missing'}],intakeSupplied).signals[0].type,'INVENTORY_ITEM_WITHOUT_MATCHING_RECEIPT');


const selfDeclaredRegistrar = engine.auditEvidenceIntakeCoverage(
  {...intakeScope,authorityRef:'self-issued:registrar-passport'},
  intakeLedger,intakeInventory,intakeSupplied
);
assert.equal(selfDeclaredRegistrar.status,'DECLARED_INTAKE_COVERAGE_MATCHED',
  'the intake evaluator only compares declared scope and ledger data');
assert.equal(selfDeclaredRegistrar.assurance,'UNAUTHENTICATED_INTAKE_DECLARATION',
  'a caller-supplied authority reference must never upgrade itself into authenticated registrar authority');
assert.ok(selfDeclaredRegistrar.limitations.some(item=>item.includes('does not authenticate signatures')),
  'the result must retain its explicit authentication boundary');


assert.equal(typeof engine.assessEvidenceIntakeTrust,'function');
const trustedAdapters={
 verifyPassport:async scope=>({status:'VERIFIED',authorityRef:scope.authorityRef,scopeId:scope.scopeId,snapshotRef:scope.snapshotRef,subjectRef:'registrar:node-01',publicKeyFingerprint:'sha256:key-01',passportRef:'passport:registrar-01'}),
 verifyAuthority:async scope=>({status:'VERIFIED',authorityRef:scope.authorityRef,scopeId:scope.scopeId,subjectRef:'registrar:node-01',publicKeyFingerprint:'sha256:key-01',validFrom:'2026-01-01T00:00:00Z',validUntil:'2027-01-01T00:00:00Z',revokedAt:null}),
 verifyLedgerCheckpoint:async scope=>({status:'VERIFIED',scopeId:scope.scopeId,snapshotRef:scope.snapshotRef,sequenceStart:scope.sequenceStart,sequenceEnd:scope.sequenceEnd,headHash:'a'.repeat(64),checkpointRef:'eir-checkpoint:01',witnessRef:'external-witness:01',verifierRef:'ohca-independent-verifier:01'})
};
const trustedIntake=await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,trustedAdapters);
assert.equal(trustedIntake.status,'ADAPTER_ATTESTATIONS_ACCEPTED','the gate accepts structurally consistent adapter attestations without claiming to authenticate adapter identity');
assert.equal(trustedIntake.assurance,'ADAPTER_OUTPUTS_CONSISTENT_NOT_AUTHENTICATED_BY_ENGINE');
assert.equal(trustedIntake.reviewRequired,true,'adapter outputs alone cannot close the production trust decision');
const invalidCutoffScope={...intakeScope,cutoff:'not-a-timestamp'};
assert.equal((await engine.assessEvidenceIntakeTrust(invalidCutoffScope,intakeLedger,intakeInventory,intakeSupplied,trustedAdapters)).reason,'invalid-audit-cutoff',
 'an invalid audit cutoff cannot bypass registrar authority validity checks');
const invalidAuthorityDates={...trustedAdapters,verifyAuthority:async scope=>({...await trustedAdapters.verifyAuthority(scope),validFrom:'not-a-timestamp'})};
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,invalidAuthorityDates)).status,'UNKNOWN',
 'invalid authority validity dates must fail closed');
assert.ok(trustedIntake.limitations.some(item=>item.includes('canonical implementations')),
  'the trust boundary must disclose that adapter identity and governance remain external prerequisites');
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,{})).status,'UNKNOWN',
 'missing node-passport/OHCA/EIR adapters must fail closed');
const mismatchedAuthority={...trustedAdapters,verifyAuthority:async scope=>({...await trustedAdapters.verifyAuthority(scope),subjectRef:'registrar:other'})};
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,mismatchedAuthority)).status,'UNKNOWN',
 'passport identity and OHCA-authorized subject must match');
const revokedAuthority={...trustedAdapters,verifyAuthority:async scope=>({...await trustedAdapters.verifyAuthority(scope),revokedAt:'2026-12-27T11:00:00Z'})};
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,revokedAuthority)).status,'UNKNOWN',
 'registrar authority revoked before the audit cutoff must not authenticate intake');
const wrongCheckpoint={...trustedAdapters,verifyLedgerCheckpoint:async scope=>({...await trustedAdapters.verifyLedgerCheckpoint(scope),snapshotRef:'snapshot:other'})};
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,wrongCheckpoint)).status,'UNKNOWN',
 'an EIR checkpoint for another snapshot must not authenticate this intake');
const failedPassport={...trustedAdapters,verifyPassport:async scope=>({...await trustedAdapters.verifyPassport(scope),status:'INVALID'})};
assert.equal((await engine.assessEvidenceIntakeTrust(intakeScope,intakeLedger,intakeInventory,intakeSupplied,failedPassport)).status,'UNKNOWN',
 'invalid node-passport signature must not be upgraded to trusted intake');

console.log('production engine contract: OK');
