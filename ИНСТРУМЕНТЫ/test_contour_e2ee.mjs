import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../js/singulyar_crypto.js', import.meta.url), 'utf8');
const sandbox = {
  window: { crypto: webcrypto },
  TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
  btoa: globalThis.btoa || (s => Buffer.from(s, 'binary').toString('base64')),
  atob: globalThis.atob || (s => Buffer.from(s, 'base64').toString('binary'))
};
vm.runInNewContext(source, sandbox);
const C = sandbox.window.SingulyarCrypto;

test('ECDH session keys are non-extractable and derive equal fingerprints on both peers', async () => {
  const a = await C.generateKeyPair();
  const b = await C.generateKeyPair();
  assert.equal(a.keyPair.privateKey.extractable, false);
  assert.equal(b.keyPair.privateKey.extractable, false);
  const sa = await C.deriveSessionKey(a.keyPair.privateKey, a.publicKeyRaw, b.publicKeyRaw);
  const sb = await C.deriveSessionKey(b.keyPair.privateKey, b.publicKeyRaw, a.publicKeyRaw);
  assert.equal(sa.fingerprint, sb.fingerprint);
  assert.equal(sa.key.extractable, false);
});

test('HKDF session key encrypts/decrypts payload between peers', async () => {
  const a = await C.generateKeyPair();
  const b = await C.generateKeyPair();
  const sa = await C.deriveSessionKey(a.keyPair.privateKey, a.publicKeyRaw, b.publicKeyRaw);
  const sb = await C.deriveSessionKey(b.keyPair.privateKey, b.publicKeyRaw, a.publicKeyRaw);
  const payload = { type: 'human-message', text: 'Смысл один — представление твоё', seq: 1 };
  const envelope = await C.encryptPayload(payload, sa.key);
  assert.equal(JSON.stringify(await C.decryptPayload(envelope, sb.key)), JSON.stringify(payload));
});

test('fresh 96-bit IV is generated for each AES-GCM message', async () => {
  const a = await C.generateKeyPair();
  const b = await C.generateKeyPair();
  const sa = await C.deriveSessionKey(a.keyPair.privateKey, a.publicKeyRaw, b.publicKeyRaw);
  const one = await C.encryptPayload({ text: 'same' }, sa.key);
  const two = await C.encryptPayload({ text: 'same' }, sa.key);
  assert.equal(Buffer.from(one.iv, 'base64').length, 12);
  assert.notEqual(one.iv, two.iv);
  assert.notEqual(one.ciphertext, two.ciphertext);
});

test('tampered ciphertext and wrong peer key are rejected', async () => {
  const a = await C.generateKeyPair();
  const b = await C.generateKeyPair();
  const c = await C.generateKeyPair();
  const sa = await C.deriveSessionKey(a.keyPair.privateKey, a.publicKeyRaw, b.publicKeyRaw);
  const sb = await C.deriveSessionKey(b.keyPair.privateKey, b.publicKeyRaw, a.publicKeyRaw);
  const sc = await C.deriveSessionKey(c.keyPair.privateKey, c.publicKeyRaw, a.publicKeyRaw);
  const envelope = await C.encryptPayload({ text: 'private' }, sa.key);
  assert.notEqual(sa.fingerprint, sc.fingerprint);
  await assert.rejects(() => C.decryptPayload(envelope, sc.key));
  const tampered = { ...envelope, ciphertext: Buffer.from(Buffer.from(envelope.ciphertext, 'base64').map((v, i) => i === 0 ? v ^ 1 : v)).toString('base64') };
  await assert.rejects(() => C.decryptPayload(tampered, sb.key));
});

test('legacy or malformed envelopes are rejected explicitly', async () => {
  const a = await C.generateKeyPair();
  const b = await C.generateKeyPair();
  const s = await C.deriveSessionKey(a.keyPair.privateKey, a.publicKeyRaw, b.publicKeyRaw);
  await assert.rejects(() => C.decryptPayload({ algorithm: 'AES-GCM', iv: 'AA==', ciphertext: 'AA==' }, s.key), /Неподдерживаемый формат/);
});
