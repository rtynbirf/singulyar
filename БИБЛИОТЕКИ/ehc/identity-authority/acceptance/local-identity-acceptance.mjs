import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign, verify, randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, '..', 'server.mjs');
const port = Number(process.env.EHC_ACCEPTANCE_PORT || 18080);
const base = 'http://127.0.0.1:' + port;
const dataDir = await mkdtemp(join(tmpdir(), 'ehc-identity-acceptance-'));
const issuer = generateKeyPairSync('ed25519');
const device = generateKeyPairSync('ed25519');
const pem = key => key.export({ type: 'spki', format: 'pem' });
const issuerPrivatePem = issuer.privateKey.export({ type: 'pkcs8', format: 'pem' });
const issuerKeyId = 'issuer-local-acceptance';
const deviceKeyId = 'device-key-local-acceptance';
const token = 'local-enrollment-' + randomUUID() + randomUUID();
const canonical = value => value === null || typeof value !== 'object'
  ? JSON.stringify(value)
  : Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
    : '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';

let child;
let passed = 0;
const check = (condition, label) => {
  if (!condition) throw new Error('FAIL: ' + label);
  passed++;
  process.stdout.write('PASS ' + label + '\n');
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function start() {
  child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: String(port),
      EHC_DATA_DIR: dataDir,
      EHC_IDENTITY_ISSUER_KEY_ID: issuerKeyId,
      EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM: issuerPrivatePem,
      EHC_ENROLLMENT_TOKEN: token
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => process.stdout.write('[identity] ' + chunk));
  child.stderr.on('data', chunk => process.stderr.write('[identity] ' + chunk));
}
async function stop() {
  if (!child) return;
  const current = child;
  child = undefined;
  current.kill('SIGTERM');
  await new Promise(resolve => current.once('exit', resolve));
}
async function waitReady() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(base + '/health');
      if (response.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error('Identity Authority did not become ready');
}
async function post(path, value, authenticated = false) {
  return fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authenticated ? { authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(value)
  });
}

try {
  start();
  await waitReady();
  let response = await fetch(base + '/health');
  let value = await response.json();
  check(value.status === 'ok' && value.protocol === 'EHC-IDENTITY-AUTHORITY/1.0', 'health endpoint');

  response = await post('/v1/device-credentials/enroll', {
    actorId: 'person:test', deviceId: 'device:stand-1',
    keyId: deviceKeyId, publicKeyPem: pem(device.publicKey)
  });
  check(response.status === 401, 'enrollment rejects missing bearer token');

  response = await post('/v1/device-credentials/enroll', {
    actorId: 'person:test', deviceId: 'device:stand-1',
    keyId: deviceKeyId, publicKeyPem: pem(device.publicKey)
  }, true);
  let envelope = await response.json();
  check(response.status === 201 && envelope.credential.status === 'active', 'device enrollment');
  check(verify(null, Buffer.from(canonical(envelope.credential)), issuer.publicKey,
    Buffer.from(envelope.signature.value, 'base64')), 'issuer Ed25519 credential signature');

  const plan = {
    protocol: 'EHC-BROWSER-TTS-PLAN/1.0',
    requestId: randomUUID(), actorId: 'person:test', deviceId: 'device:stand-1',
    recipientId: 'recipient:test', purpose: 'speech-output',
    text: 'Тест локального стенда EHC', language: 'ru-RU', voiceURI: null,
    scopes: ['speech'], rate: 1, pitch: 1, volume: 1
  };
  const planDigest = 'sha256:' + createHash('sha256').update(canonical(plan)).digest('hex');
  response = await post('/v1/human-action/challenges', {
    actorId: plan.actorId, deviceId: plan.deviceId, action: 'grant_own_consent',
    planDigest, recipientId: plan.recipientId, purpose: plan.purpose, scopes: plan.scopes
  });
  check(response.status === 201, 'server-issued one-time human-action challenge');
  const challenge = await response.json();

  const payload = {
    protocol: 'EHC-HUMAN-ACTION/1.0',
    proofId: 'ehc-proof:' + randomUUID(), challengeId: challenge.challengeId,
    actorId: challenge.actorId, deviceId: challenge.deviceId, action: challenge.action,
    planDigest: challenge.planDigest, recipientId: challenge.recipientId,
    purpose: challenge.purpose, scopes: challenge.scopes, nonce: challenge.nonce,
    issuedAt: new Date().toISOString(), expiresAt: challenge.expiresAt,
    verifier: 'ehc-human-action-verifier/1.0',
    verificationRef: 'device-key:' + deviceKeyId
  };
  const proof = {
    ...payload,
    signature: {
      algorithm: 'Ed25519', keyId: deviceKeyId,
      value: sign(null, Buffer.from(canonical(payload)), device.privateKey).toString('base64')
    }
  };
  const tampered = {
    ...proof,
    signature: { ...proof.signature, value: Buffer.alloc(64, 7).toString('base64') }
  };
  response = await post('/v1/human-action/verify', tampered);
  check(response.status === 403, 'tampered device signature rejected');

  response = await post('/v1/human-action/verify', proof);
  let receipt = await response.json();
  check(response.status === 200 && receipt.credential?.protocol === 'EHC-HUMAN-ACTION-VERIFICATION/1.0',
    'valid signed HumanActionProof accepted');
  check(receipt.signature?.algorithm === 'Ed25519' && receipt.signature.keyId === issuerKeyId &&
    verify(null, Buffer.from(canonical(receipt.credential)), issuer.publicKey,
      Buffer.from(receipt.signature.value, 'base64')), 'verification receipt signature');

  response = await post('/v1/human-action/verify', proof);
  check(response.status === 410, 'consumed challenge replay rejected');

  await stop();
  start();
  await waitReady();
  response = await post('/v1/device-credentials/resolve', {
    actorId: 'person:test', deviceId: 'device:stand-1'
  });
  envelope = await response.json();
  check(response.status === 200 && envelope.credential.status === 'active',
    'device credential survives service restart');
  check(verify(null, Buffer.from(canonical(envelope.credential)), issuer.publicKey,
    Buffer.from(envelope.signature.value, 'base64')), 'persisted credential issuer signature');

  const stores = await Promise.all(['credentials.json', 'challenges.json', 'verified-proofs.json']
    .map(async name => ({ name, bytes: (await readFile(join(dataDir, name))).length })));
  check(stores.every(store => store.bytes > 0), 'identity stores persisted on disk');

  response = await post('/v1/device-credentials/revoke', {
    actorId: 'person:test', deviceId: 'device:stand-1'
  }, true);
  let revoked = await response.json();
  check(response.status === 200 && revoked.credential.status === 'revoked', 'device revocation recorded');

  response = await post('/v1/human-action/challenges', {
    actorId: plan.actorId, deviceId: plan.deviceId, action: 'grant_own_consent',
    planDigest, recipientId: plan.recipientId, purpose: plan.purpose, scopes: plan.scopes
  });
  check(response.status === 403, 'revoked device cannot obtain a challenge');

  await stop();
  start();
  await waitReady();
  response = await post('/v1/device-credentials/resolve', {
    actorId: 'person:test', deviceId: 'device:stand-1'
  });
  revoked = await response.json();
  check(response.status === 200 && revoked.credential.status === 'revoked',
    'revocation survives service restart');

  process.stdout.write(JSON.stringify({
    result: 'IDENTITY_AUTHORITY_ACCEPTANCE_PASS',
    checksPassed: passed,
    dataDirectory: dataDir,
    scope: 'Identity Authority only; browser, ConsentAuthority, Gateway and TTS are not exercised'
  }, null, 2) + '\n');
} finally {
  await stop();
}
