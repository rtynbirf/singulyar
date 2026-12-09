import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const html = read('../public/index.html');
const app = read('../public/app.js');
const sw = read('../public/sw.js');
const manifest = JSON.parse(read('../public/manifest.webmanifest'));
const compat = read('../public/compat.js');

test('static entry uses subpath-safe local asset URLs', () => {
  for (const attr of ['href', 'src']) {
    const re = new RegExp(attr + '=\\"/(?!/)');
    assert.equal(re.test(html), false, 'absolute root asset URL found in HTML');
  }
  assert.match(html, /\\.\\/compat\\.js/);
  assert.match(sw, /\\.\\/compat\\.js/);
});

test('PWA scope and icons are relative to the installed subpath', () => {
  assert.equal(manifest.id, './');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) assert.ok(icon.src.startsWith('./'));
});

test('direct mode opens the serverless peer-to-peer panel', () => {
  assert.match(app, /get\\(\"mode\"\\) === \"direct\"/);
  assert.match(app, /direct\\.open = true/);
  assert.match(html, /id=\\"duet\\"/);
});

test('capability detection is local and does not transmit a device fingerprint', () => {
  assert.match(compat, /RTCPeerConnection/);
  assert.match(compat, /navigator\\.mediaDevices/);
  assert.doesNotMatch(compat, /fetch\\(|XMLHttpRequest|sendBeacon|WebSocket/);
});

test('service worker cache uses relative paths and a new cache version', () => {
  assert.match(sw, /singulyar-link-5/);
  assert.match(sw, /\\[\\"\\.\\/\\"/);
});
