// braille-webhid.mjs — optional browser transport for real Braille hardware.
// This module deliberately does NOT guess vendor reports or display commands.
// A device profile must provide vendorId/productId and encode(text) -> {reportId?, data: Uint8Array}.
// WebHID is available only in secure contexts and requestDevice() must be called
// from a user gesture. Device protocol compatibility must be verified per model.
export const ver = 'braille-webhid/0.1';
export const ADAPTER_ID = 'output.braille.webhid';

function unsupported(reason) {
  return { ok: false, status: 'unavailable', reason };
}

export function webHidSupport(navigatorLike = globalThis.navigator) {
  if (!navigatorLike) return unsupported('navigator unavailable');
  if (!navigatorLike.hid || typeof navigatorLike.hid.requestDevice !== 'function') {
    return unsupported('WebHID unavailable; use OS accessibility / screen reader');
  }
  if (globalThis.isSecureContext === false) {
    return unsupported('WebHID requires HTTPS or localhost');
  }
  return { ok: true, status: 'available' };
}

export function createBrailleWebHidAdapter({
  navigatorLike = globalThis.navigator,
  profile,
  onStatus = () => {},
} = {}) {
  let device = null;
  const validProfile = profile &&
    Number.isInteger(profile.vendorId) && profile.vendorId >= 0 &&
    Number.isInteger(profile.productId) && profile.productId >= 0 &&
    typeof profile.encode === 'function';

  function status(state, detail = '') {
    const value = { adapter: ADAPTER_ID, state, detail };
    onStatus(value);
    return value;
  }

  async function discover() {
    const support = webHidSupport(navigatorLike);
    if (!support.ok) return support;
    if (!validProfile) return unsupported('A verified device profile (vendorId, productId, encoder) is required');
    try {
      const devices = await navigatorLike.hid.getDevices();
      const matches = devices.filter(d => d.vendorId === profile.vendorId && d.productId === profile.productId);
      return { ok: true, status: matches.length ? 'paired' : 'not-paired', devices: matches.map(d => ({
        vendorId: d.vendorId, productId: d.productId, productName: d.productName || ''
      })) };
    } catch (error) {
      return unsupported('Device enumeration failed: ' + String(error?.message || error));
    }
  }

  async function requestFromUserGesture() {
    const support = webHidSupport(navigatorLike);
    if (!support.ok) return support;
    if (!validProfile) return unsupported('A verified device profile is required');
    try {
      const [selected] = await navigatorLike.hid.requestDevice({
        filters: [{ vendorId: profile.vendorId, productId: profile.productId }]
      });
      if (!selected) return { ok: false, status: 'cancelled', reason: 'No device selected' };
      device = selected;
      await device.open();
      status('connected', device.productName || 'Braille device connected');
      return { ok: true, status: 'connected', device: { vendorId: device.vendorId, productId: device.productId, productName: device.productName || '' } };
    } catch (error) {
      device = null;
      return unsupported('Device connection failed: ' + String(error?.message || error));
    }
  }

  async function sendText(text) {
    if (!device || !device.opened) return { ok: false, status: 'disconnected', reason: 'Connect a supported Braille display first' };
    if (typeof text !== 'string') return { ok: false, status: 'invalid-input', reason: 'Text must be a string' };
    let frame;
    try { frame = profile.encode(text); } catch (error) {
      return { ok: false, status: 'encode-error', reason: String(error?.message || error) };
    }
    if (!frame || !(frame.data instanceof Uint8Array)) {
      return { ok: false, status: 'encode-error', reason: 'Device encoder must return {data: Uint8Array, reportId?}' };
    }
    try {
      await device.sendReport(frame.reportId ?? 0, frame.data);
      status('sent', 'Report delivered to WebHID device API; physical cell refresh is not independently verified');
      return { ok: true, status: 'sent', bytes: frame.data.length, physicalRefreshVerified: false };
    } catch (error) {
      status('error', String(error?.message || error));
      return { ok: false, status: 'send-error', reason: String(error?.message || error) };
    }
  }

  async function disconnect() {
    if (!device) return { ok: true, status: 'already-disconnected' };
    try { if (device.opened) await device.close(); }
    finally { device = null; status('disconnected'); }
    return { ok: true, status: 'disconnected' };
  }

  return Object.freeze({ discover, requestFromUserGesture, sendText, disconnect,
    get state() { return device?.opened ? 'connected' : 'disconnected'; } });
}
