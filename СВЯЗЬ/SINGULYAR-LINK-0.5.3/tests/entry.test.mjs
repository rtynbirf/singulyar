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
  for (const attr of ['href', 'src']) assert.equal(html.includes(attr + '="/'), false, 'absolute root asset URL found in HTML');
  assert.ok(html.includes('./compat.js'));
  assert.ok(sw.includes('./compat.js'));
});

test('PWA scope and icons are relative to the installed subpath', () => {
  assert.equal(manifest.id, './');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) assert.ok(icon.src.startsWith('./'));
});

test('direct mode opens the serverless peer-to-peer panel', () => {
  assert.ok(app.includes('get("mode") === "direct"'));
  assert.ok(app.includes('direct.open = true'));
  assert.ok(html.includes('id="duet"'));
});

test('capability detection is local and does not transmit a device fingerprint', () => {
  assert.ok(compat.includes('RTCPeerConnection'));
  assert.ok(compat.includes('navigator.mediaDevices'));
  for (const forbidden of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket']) assert.equal(compat.includes(forbidden), false);
});

test('capability card judges only by real WebRTC globals', () => {
  assert.equal(compat.includes('window.RTCDataChannel'), false, 'глобала window.RTCDataChannel не существует: канал судится по RTCPeerConnection');
  assert.ok(compat.includes("has(window.RTCPeerConnection)"));
});

test('service worker cache uses relative paths and a new cache version', () => {
  assert.ok(sw.includes('singulyar-link-5'));
  assert.ok(sw.includes('"./"'));
});

test('production container installs locked dependencies before start', () => {
  const dockerfile = read('../Dockerfile');
  assert.ok(dockerfile.includes('COPY package*.json ./'));
  assert.ok(dockerfile.includes('RUN npm ci --omit=dev'));
  assert.ok(dockerfile.includes('server/index.mjs'));
});
