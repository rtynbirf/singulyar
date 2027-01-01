import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../js/wallet-key-recovery.js');

test('зашифрованная резервная копия восстанавливает ту же пару ECDSA', async () => {
  const pair = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, true, ['sign','verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const bundle = await R.exportBundle(pair.privateKey, pub, 'correct horse battery staple', 'wallet-device-01');
  assert.equal(bundle.protocol, 'singulyar.wallet-key-recovery/1');
  assert.equal(bundle.deviceId, 'wallet-device-01');
  assert.equal(typeof bundle.ciphertext, 'string');
  const restored = await R.importBundle(bundle, 'correct horse battery staple');
  assert.equal(restored.deviceId, 'wallet-device-01');
  const msg = new TextEncoder().encode('СИНГУЛЯР recovery proof');
  const sig = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'}, restored.privateKey, msg);
  const verifyKey = await crypto.subtle.importKey('jwk', pub, {name:'ECDSA',namedCurve:'P-256'}, true, ['verify']);
  assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'}, verifyKey, sig, msg), true);
});

test('неверный пароль отклоняется', async () => {
  const pair = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, true, ['sign','verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const bundle = await R.exportBundle(pair.privateKey, pub, 'correct horse battery staple', 'wallet-device-01');
  await assert.rejects(() => R.importBundle(bundle, 'wrong password here'), /неверный пароль/);
});

test('слабый пароль и повреждённая копия отклоняются', async () => {
  const pair = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'}, true, ['sign','verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  await assert.rejects(() => R.exportBundle(pair.privateKey, pub, 'short'), /минимум 12/);
  const bundle = await R.exportBundle(pair.privateKey, pub, 'correct horse battery staple', 'wallet-device-01');
  await assert.rejects(() => R.importBundle({...bundle, iv:'AA=='}, 'correct horse battery staple'), /повреждённая/i);
});
