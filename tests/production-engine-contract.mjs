import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'js/s32-production-engine.js'), 'utf8');

function makeElement(tagName = 'div') {
  return {
    tagName, children: [], dataset: {}, style: { values: {}, setProperty(k, v) { this.values[k] = String(v); } },
    className: '', id: '', hidden: false, textContent: '',
    appendChild(child) { this.children.push(child); if (child.id) elements.set(child.id, child); return child; },
    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; },
    get firstChild() { return this.children[0] || null; },
    setAttribute() {}
  };
}
const elements = new Map();
const house = makeElement(); house.id = 's32House'; elements.set(house.id, house);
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
assert.equal(engine.version, '1.7.2');
assert.equal(typeof engine.update, 'function');
assert.equal(typeof engine.ensure, 'function');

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
const alternateSkin = {
  id: 'test-alternate-skin', version: '0.1.0', songIds: [profile.id],
  assets: { mode: 'test-fixture', external: [] },
  capabilities: ['architecture', 'decoration'],
  provenance: { kind: 'contract-test-fixture' },
  direction: { ...profile.direction, skin: 'test-alternate-skin' }
};
assert.equal(engine.registerSkin(alternateSkin).ok, true, 'valid compatible skin can join the registry');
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
  script: { beats: [{ at: 0, key: 'opening', purpose: 'start' }] },
  dramaturgy: { thesis: 'A coherent authored thesis', tension: [{ at: 0, v: 0.4 }] },
  direction: {
    ...profile.direction, skin: 'contract-skin-002',
    cues: [{ ...profile.direction.cues[0], at: 0, key: 'opening' }]
  }
};
assert.equal(engine.registerProfile(addedProfile).ok, true, 'new authored song profile joins the live engine');
assert.ok(engine.profiles['contract-song-002']);
assert.equal(engine.update({ songId: 'contract-song-002', time: 0, energy: 0 }).visualSkin, 'contract-skin-002');
assert.equal(engine.registerProfile(addedProfile).reason, 'duplicate-profile');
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

elements.delete('s32House');
elements.delete('s32Decor'); /* имитируем страницу, где сцены ещё нет вовсе */
engine.ensure();
assert.equal(elements.has('s32Decor'), false, 'runtime tolerates stage DOM that is not mounted yet');
elements.set('s32House', house);
engine.ensure();
assert.ok(elements.has('s32Decor'), 'runtime mounts the scenic layer when the stage appears later');

const first = engine.update({ songId: profile.id, time: 0, energy: 0 });
assert.equal(first.visualSkin, profile.direction.skin);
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

console.log('production engine contract: OK');
