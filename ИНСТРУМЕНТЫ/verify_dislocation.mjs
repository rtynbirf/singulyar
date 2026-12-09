#!/usr/bin/env node
/**
 * Dislocation contract verifier.
 * Validates the producer payload locally or the published runtime endpoint.
 * Exit non-zero on missing provenance, stale data, malformed relay records or HTTP errors.
 */
import { readFile } from 'node:fs/promises';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith('--')) args.set(process.argv[i], process.argv[++i]);
}
const maxAge = Number(args.get('--max-age-seconds') || 3600);
const url = args.get('--url');
const file = args.get('--file') || 'data/дислокация.json';
const expectedSha = args.get('--expected-sha') || process.env.GITHUB_SHA || null;

async function fail(message) {
  console.error('DISLOCATION_VERIFY_FAIL:', message);
  process.exitCode = 1;
}
try {
  let payload;
  if (url) {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    console.log('HTTP_STATUS=' + response.status);
    if (!response.ok) throw new Error('published endpoint returned HTTP ' + response.status);
    payload = await response.json();
  } else {
    payload = JSON.parse(await readFile(file, 'utf8'));
  }

  if (payload?.схема !== 1) throw new Error('unsupported schema');
  if (!Array.isArray(payload.релеи) || payload.релеи.length === 0) throw new Error('relay list is empty');
  if (!payload.источник_sha || !/^[0-9a-f]{40}$/i.test(payload.источник_sha)) throw new Error('missing/invalid source SHA');
  if (!payload.run_id || !/^\\d+$/.test(String(payload.run_id))) throw new Error('missing workflow run ID');
  if (!payload.генерация || !Number.isFinite(Date.parse(payload.генерация))) throw new Error('invalid generation timestamp');
  const age = Math.floor((Date.now() - Date.parse(payload.генерация)) / 1000);
  if (age < -60 || age > maxAge) throw new Error('stale/future payload: age=' + age + 's max=' + maxAge + 's');
  if (expectedSha && payload.источник_sha !== expectedSha) throw new Error('source SHA mismatch: expected ' + expectedSha + ' got ' + payload.источник_sha);
  for (const [i, relay] of payload.релеи.entries()) {
    if (typeof relay.url !== 'string' || typeof relay.жив !== 'boolean' || !(relay.мс === null || Number.isFinite(relay.мс))) {
      throw new Error('invalid relay record at index ' + i);
    }
  }
  console.log('DISLOCATION_VERIFY=PASS');
  console.log('SOURCE_SHA=' + payload.источник_sha);
  console.log('RUN_ID=' + payload.run_id);
  console.log('AGE_SECONDS=' + age);
  console.log('RELAYS=' + payload.релеи.length);
  console.log('LIVE_RELAYS=' + payload.релеи.filter(x => x.жив).length);
} catch (error) {
  await fail(error?.stack || String(error));
}
