/**
 * СИНГУЛЯР · Web Crypto API Engine (v1.1)
 * ECDH P-256 + HKDF-SHA-256 + AES-256-GCM.
 * Private session keys are non-extractable; callers compare the SAS out-of-band.
 */
(function (window) {
  'use strict';
  const DOMAIN = 'singulyar-human-contour/v1.3';
  const encoder = new TextEncoder();

  function bytesToBase64(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
    }
    return btoa(binary);
  }
  function base64ToBytes(value) {
    const binary = atob(String(value));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  function hex(bytes) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
  function concat(...parts) {
    const arrays = parts.map(p => p instanceof Uint8Array ? p : new Uint8Array(p));
    const out = new Uint8Array(arrays.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of arrays) { out.set(part, offset); offset += part.length; }
    return out;
  }

  const SingulyarCrypto = {
    async generateKeyPair() {
      if (!window.crypto || !window.crypto.subtle) throw new Error('WebCrypto недоступен');
      const keyPair = await window.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits']
      );
      const exportedPub = await window.crypto.subtle.exportKey('raw', keyPair.publicKey);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', exportedPub);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const fingerprint = hashArray.slice(0, 16).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
      return { keyPair, publicKeyRaw: exportedPub, fingerprint };
    },

    async deriveSessionKey(privateKey, ownPublicKeyRaw, peerPublicKeyRaw) {
      if (!privateKey || !ownPublicKeyRaw || !peerPublicKeyRaw) throw new Error('Для вывода сессии нужны оба публичных ключа и приватный ключ своей стороны');
      const own = new Uint8Array(ownPublicKeyRaw);
      const peer = peerPublicKeyRaw instanceof Uint8Array ? peerPublicKeyRaw : new Uint8Array(peerPublicKeyRaw);
      if (own.length !== 65 || peer.length !== 65 || own[0] !== 4 || peer[0] !== 4) throw new Error('Ожидаются публичные ключи P-256 в формате uncompressed raw (65 байт)');
      const peerKey = await window.crypto.subtle.importKey('raw', peer, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const sharedSecret = new Uint8Array(await window.crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, privateKey, 256));
      const ownHex = hex(own), peerHex = hex(peer);
      const first = ownHex < peerHex ? own : peer;
      const second = ownHex < peerHex ? peer : own;
      const context = concat(encoder.encode(DOMAIN + '\u0000'), first, second);
      const salt = new Uint8Array(await window.crypto.subtle.digest('SHA-256', encoder.encode(DOMAIN + '/HKDF-SHA-256/salt')));
      const material = await window.crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
      const key = await window.crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt, info: context }, material,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
      );
      const fingerprintBytes = new Uint8Array(await window.crypto.subtle.digest('SHA-256', concat(context, sharedSecret)));
      const fingerprint = hex(fingerprintBytes.subarray(0, 16)).toUpperCase();
      sharedSecret.fill(0);
      return { key, fingerprint };
    },

    async encryptPayload(payload, aesKey) {
      const iv = window.crypto.getRandomValues(new Uint8Array(12));
      const encodedData = encoder.encode(JSON.stringify(payload));
      const ciphertextBuffer = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encodedData);
      return { ciphertext: bytesToBase64(ciphertextBuffer), iv: bytesToBase64(iv), algorithm: 'AES-256-GCM', version: 2 };
    },

    async decryptPayload(encryptedObj, aesKey) {
      if (!encryptedObj || encryptedObj.algorithm !== 'AES-256-GCM' || encryptedObj.version !== 2) throw new Error('Неподдерживаемый формат защищённого конверта');
      const iv = base64ToBytes(encryptedObj.iv);
      if (iv.length !== 12) throw new Error('Некорректный IV AES-GCM');
      const ciphertext = base64ToBytes(encryptedObj.ciphertext);
      const decryptedBuffer = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
      return JSON.parse(new TextDecoder().decode(decryptedBuffer));
    }
  };
  window.SingulyarCrypto = SingulyarCrypto;
})(window);
