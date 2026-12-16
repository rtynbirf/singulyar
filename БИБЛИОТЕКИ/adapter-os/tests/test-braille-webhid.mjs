// Contract tests for the WebHID transport boundary. No hardware is simulated as physically verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrailleWebHidAdapter, webHidSupport } from '../adapters/braille-webhid.mjs';

function fixture() {
  const calls = [];
  const device = {
    vendorId: 0x1234, productId: 0x5678, productName: 'Test HID device', opened: false,
    async open() { this.opened = true; calls.push(['open']); },
    async close() { this.opened = false; calls.push(['close']); },
    async sendReport(id, data) { calls.push(['sendReport', id, [...data]]); }
  };
  const hid = {
    async getDevices() { return [device]; },
    async requestDevice({ filters }) { calls.push(['requestDevice', filters]); return [device]; }
  };
  return { calls, device, navigatorLike: { hid } };
}

test('reports WebHID unavailable without navigator HID API', () => {
  assert.equal(webHidSupport({}).status, 'unavailable');
});

test('requires a verified vendor/product profile and does not guess a device protocol', async () => {
  const f = fixture();
  const adapter = createBrailleWebHidAdapter({ navigatorLike: f.navigatorLike });
  const result = await adapter.requestFromUserGesture();
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /verified device profile/);
});

test('discovers paired device, requests user-selected device, sends profile-encoded report and disconnects', async () => {
  const f = fixture();
  const adapter = createBrailleWebHidAdapter({
    navigatorLike: f.navigatorLike,
    profile: { vendorId: 0x1234, productId: 0x5678, encode: text => ({ reportId: 2, data: new TextEncoder().encode(text) }) }
  });
  const found = await adapter.discover();
  assert.equal(found.status, 'paired');
  assert.equal(found.devices[0].productName, 'Test HID device');
  const connected = await adapter.requestFromUserGesture();
  assert.equal(connected.status, 'connected');
  assert.equal(adapter.state, 'connected');
  const sent = await adapter.sendText('HELLO');
  assert.equal(sent.ok, true);
  assert.equal(sent.physicalRefreshVerified, false);
  assert.deepEqual(f.calls.find(c => c[0] === 'sendReport'), ['sendReport', 2, [72,69,76,76,79]]);
  await adapter.disconnect();
  assert.equal(adapter.state, 'disconnected');
});

test('refuses send before connection and rejects malformed encoder frames', async () => {
  const f = fixture();
  const adapter = createBrailleWebHidAdapter({ navigatorLike: f.navigatorLike,
    profile: { vendorId: 0x1234, productId: 0x5678, encode: () => ({ data: [1,2,3] }) }
  });
  assert.equal((await adapter.sendText('x')).status, 'disconnected');
  await adapter.requestFromUserGesture();
  assert.equal((await adapter.sendText('x')).status, 'encode-error');
});
