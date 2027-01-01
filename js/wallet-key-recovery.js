/* СИНГУЛЯР ·25 — переносимое восстановление ключа подписи.
 * Пароль не отправляется и не сохраняется. Формат — зашифрованный PKCS#8 + публичный JWK.
 * PBKDF2-SHA-256 (310k) -> AES-256-GCM. */
(function (root) {
  'use strict';
  var subtle = function () {
    var c = root.crypto || (typeof require === 'function' ? require('node:crypto').webcrypto : null);
    if (!c || !c.subtle) throw new Error('WebCrypto недоступен');
    return c;
  };
  var enc = function (s) { return new TextEncoder().encode(s); };
  var b64 = function (buf) {
    var a = new Uint8Array(buf), s = '';
    for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    if (typeof btoa === 'function') return btoa(s);
    return Buffer.from(a).toString('base64');
  };
  var unb64 = function (s) {
    if (typeof atob === 'function') {
      var raw = atob(s), a = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) a[i] = raw.charCodeAt(i);
      return a;
    }
    return new Uint8Array(Buffer.from(s, 'base64'));
  };
  function passwordBytes(password) {
    if (typeof password !== 'string' || password.length < 12)
      throw new TypeError('Пароль восстановления: минимум 12 символов');
    return enc(password);
  }
  async function derive(password, salt) {
    var c = subtle();
    var material = await c.subtle.importKey('raw', passwordBytes(password), 'PBKDF2', false, ['deriveKey']);
    return c.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: 310000, hash: 'SHA-256' },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function exportBundle(privateKey, publicJwk, password, deviceId) {
    var c = subtle();
    if (!privateKey || privateKey.type !== 'private' || privateKey.extractable !== true)
      throw new TypeError('Закрытый ключ должен быть экспортируемым для создания резервной копии');
    if (!publicJwk || publicJwk.kty !== 'EC' || publicJwk.crv !== 'P-256')
      throw new TypeError('Ожидается публичный ключ ECDSA P-256');
    var salt = c.getRandomValues(new Uint8Array(16));
    var iv = c.getRandomValues(new Uint8Array(12));
    var pkcs8 = await c.subtle.exportKey('pkcs8', privateKey);
    var key = await derive(password, salt);
    var cipher = await c.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, pkcs8);
    if (typeof deviceId !== 'string' || !deviceId.trim()) throw new TypeError('deviceId обязателен для восстановления автономного устройства');
    return Object.freeze({
      protocol: 'singulyar.wallet-key-recovery/1',
      deviceId: deviceId.trim(),
      kdf: 'PBKDF2-SHA-256', iterations: 310000, cipher: 'AES-256-GCM',
      salt: b64(salt), iv: b64(iv), ciphertext: b64(cipher), publicJwk: publicJwk
    });
  }
  async function importBundle(bundle, password) {
    var c = subtle();
    if (!bundle || bundle.protocol !== 'singulyar.wallet-key-recovery/1' ||
        bundle.kdf !== 'PBKDF2-SHA-256' || bundle.iterations !== 310000 ||
        bundle.cipher !== 'AES-256-GCM' || !bundle.publicJwk || typeof bundle.deviceId !== 'string' || !bundle.deviceId.trim())
      throw new TypeError('Формат резервной копии не поддерживается');
    var salt = unb64(bundle.salt), iv = unb64(bundle.iv), ciphertext = unb64(bundle.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 32)
      throw new TypeError('Повреждённая резервная копия');
    var key = await derive(password, salt);
    var pkcs8;
    try {
      pkcs8 = await c.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, ciphertext);
    } catch (_) {
      throw new Error('Не удалось открыть копию: неверный пароль или файл повреждён');
    }
    var privateKey = await c.subtle.importKey('pkcs8', pkcs8,
      { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    var publicKey = await c.subtle.importKey('jwk', bundle.publicJwk,
      { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
    var challenge = c.getRandomValues(new Uint8Array(32));
    var signature = await c.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, challenge);
    var valid = await c.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, signature, challenge);
    if (!valid) throw new Error('Пара ключей резервной копии не совпадает');
    return Object.freeze({ privateKey: privateKey, publicJwk: bundle.publicJwk, deviceId: bundle.deviceId });
  }
  var api = Object.freeze({ exportBundle: exportBundle, importBundle: importBundle });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SingulyarWalletKeyRecovery = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
