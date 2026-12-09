/**
 * SUCP Gate 2 — независимая JS-реализация identity-контракта (аккаунт → устройство).
 *
 * Контракт: GATE-2.md. Каноническая сериализация — тот же JCS-подмножество из sucp.mjs
 * (одна каноническая форма на весь протокол). Криптография: Ed25519 по RFC 8032
 * (чистый BigInt, ноль зависимостей; работает в Node и в браузере).
 *
 * Спецификация вывода зафиксирована векторами test-vectors-gate2.json:
 *   account_id  = hex( sha256("sucp-gate2-id-v1" || canonical(account_public_jwk))[:16] )  // 128 бит, 32 hex
 *   device_id   = b64url( sha256("sucp-gate2-id-v1" || canonical(device_jwk_pair))[:16] )   // 22 символа
 *   fingerprint = hex( sha256("sucp-gate2-fp-v1" || canonical({account_id, device_id, device_public_keys})) )
 *   sas         = str( BigInt(sha256("sucp-gate2-sas-v1" || canonical(sorted([fp_a, fp_b])))[:12]) mod 10^30 ).zfill(30)
 * Сертификат устройства и манифест подписаны РУТОВЫМ ключом аккаунта (Ed25519, детерминированный).
 * Порядок отказов верификатора зафиксирован и совпадает с identity.py.
 */
import { canonicalJSON } from "./sucp.mjs";

const enc = new TextEncoder();

// ---------- Ed25519 (RFC 8032), чистый BigInt ----------

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const D = mod(-121665n * modPow(121666n, P - 2n, P));
const I = modPow(2n, (P - 1n) / 4n, P);

function modPow(base, exp, m) {
  let r = 1n;
  base %= m;
  if (base < 0n) base += m;
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % m;
    base = (base * base) % m;
    exp >>= 1n;
  }
  return r;
}
/** JS-% сохраняет знак делимого, python-% — нет; для согласованности нормализуем в [0, m). */
function mod(v, m = P) {
  const r = v % m;
  return r < 0n ? r + m : r;
}
function inv(x) {
  return modPow(x, P - 2n, P);
}
function xrecover(y) {
  const xx = mod((y * y - 1n) * inv(mod(D * y * y + 1n)));
  let x = modPow(xx, (P + 3n) / 8n, P);
  if (mod(x * x - xx) !== 0n) x = mod(x * I);
  if (x % 2n !== 0n) x = P - x;
  return x;
}
const By = mod(4n * inv(5n));
const Bx = xrecover(By);
const B = [Bx % P, By % P, 1n, mod(Bx * By)];
const IDENT = [0n, 1n, 1n, 0n];

function edwardsAdd(Pt, Qt) {
  const [x1, y1, z1, t1] = Pt;
  const [x2, y2, z2, t2] = Qt;
  const a = mod((y1 - x1) * (y2 - x2));
  const b = mod((y1 + x1) * (y2 + x2));
  const c = mod(t1 * 2n * D * t2);
  const d = mod(z1 * 2n * z2);
  const e = mod(b - a);
  const f = mod(d - c);
  const g = mod(d + c);
  const h = mod(b + a);
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function scalarmult(Pt, e) {
  let Q = IDENT;
  let base = Pt;
  while (e > 0n) {
    if (e & 1n) Q = edwardsAdd(Q, base);
    base = edwardsAdd(base, base);
    e >>= 1n;
  }
  return Q;
}
function pointCompress(Pt) {
  const [x, y, z] = Pt;
  const zi = inv(z);
  const px = mod(x * zi);
  const py = mod(y * zi);
  const out = new Uint8Array(32);
  const n = py | ((px & 1n) << 255n);
  for (let i = 0; i < 32; i++) out[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return out;
}
function pointDecompress(s) {
  if (s.length !== 32) return null;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(s[i]);
  const sign = y >> 255n;
  y &= (1n << 255n) - 1n;
  if (y >= P) return null;
  const xx = mod((y * y - 1n) * inv(mod(D * y * y + 1n)));
  let x = modPow(xx, (P + 3n) / 8n, P);
  if (mod(x * x - xx) !== 0n) x = mod(x * I);
  if (x % 2n !== sign) x = P - x;
  return [x, y, 1n, mod(x * y)];
}
function bytesToBigInt(b) {
  let r = 0n;
  for (let i = b.length - 1; i >= 0; i--) r = (r << 8n) | BigInt(b[i]);
  return r;
}
function bigIntTo32(n) {
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 0; i < 32; i++) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

// SHA-512 недоступен синхронно в webcrypto — реализуем не требуется:
// Ed25519 требует SHA-512. В Node 24 есть node:crypto; в браузере — асинхронный subtle.
// Для синхронного API пары используем собственный SHA-512 (RFC 6234, компактная реализация).

function sha512(msg) {
  // компактный SHA-512 (BigInt, RFC 6234)
  const K = [
    0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
    0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
    0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
    0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
    0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
    0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
    0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
    0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
    0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
    0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
    0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
    0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
    0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
    0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
    0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
    0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
    0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
    0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
    0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
    0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
  ];
  const H = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
  ];
  const l = msg.length;
  const bitLen = BigInt(l) * 8n;
  const padded = new Uint8Array(Math.ceil((l + 17) / 128) * 128);
  padded.set(msg);
  padded[l] = 0x80;
  const lenBytes = new Uint8Array(16);
  let v = bitLen;
  for (let i = 15; i >= 0; i--) { lenBytes[i] = Number(v & 0xffn); v >>= 8n; }
  padded.set(lenBytes, padded.length - 16);
  const w = new Array(80);
  const rotr = (x, n) => (x >> BigInt(n)) | (x << BigInt(64 - n));
  const mask = (1n << 64n) - 1n;
  for (let off = 0; off < padded.length; off += 128) {
    for (let t = 0; t < 16; t++) {
      let x = 0n;
      for (let i = 0; i < 8; i++) x = (x << 8n) | BigInt(padded[off + t * 8 + i]);
      w[t] = x;
    }
    for (let t = 16; t < 80; t++) {
      const s0 = rotr(w[t - 15], 1) ^ rotr(w[t - 15], 8) ^ (w[t - 15] >> 7n);
      const s1 = rotr(w[t - 2], 19) ^ rotr(w[t - 2], 61) ^ (w[t - 2] >> 6n);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) & mask;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 80; t++) {
      const S1 = rotr(e, 14) ^ rotr(e, 18) ^ rotr(e, 41);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) & mask;
      const S0 = rotr(a, 28) ^ rotr(a, 34) ^ rotr(a, 39);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) & mask;
      h = g; g = f; f = e;
      e = (d + t1) & mask;
      d = c; c = b; b = a;
      a = (t1 + t2) & mask;
    }
    for (let i = 0; i < 8; i++) H[i] = (H[i] + [a, b, c, d, e, f, g, h][i]) & mask;
  }
  const out = new Uint8Array(64);
  for (let i = 0; i < 8; i++) {
    let v2 = H[i];
    for (let j = 7; j >= 0; j--) { out[i * 8 + j] = Number(v2 & 0xffn); v2 >>= 8n; }
  }
  return out;
}

function sha256(msg) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const l = msg.length;
  const padded = new Uint8Array(Math.ceil((l + 9) / 64) * 64);
  padded.set(msg);
  padded[l] = 0x80;
  const bitLen = BigInt(l) * 8n;
  for (let i = 0; i < 8; i++) padded[padded.length - 1 - i] = Number((bitLen >> BigInt(8 * i)) & 0xffn);
  const w = new Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = (padded[off + t * 4] << 24) | (padded[off + t * 4 + 1] << 16) | (padded[off + t * 4 + 2] << 8) | padded[off + t * 4 + 3];
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj + t1) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = t2 | 0;
    }
    const acc = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) H[i] = (H[i] + acc[i]) | 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (H[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (H[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (H[i] >>> 8) & 0xff;
    out[i * 4 + 3] = H[i] & 0xff;
  }
  return out;
}

function sha256Hex(bytes) {
  return [...sha256(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function _secretExpand(seed) {
  const h = sha512(seed);
  let a = 0n;
  for (let i = 31; i >= 0; i--) a = (a << 8n) | BigInt(h[i]);
  a &= (1n << 254n) - 8n;
  a |= 1n << 254n;
  return [a, h.subarray(32)];
}

export function ed25519Public(seed) {
  const [a] = _secretExpand(seed);
  return pointCompress(scalarmult(B, a));
}

export function ed25519Sign(seed, msg) {
  const [a, prefix] = _secretExpand(seed);
  const A = pointCompress(scalarmult(B, a));
  const r = bytesToBigInt(sha512(concat(prefix, msg))) % L;
  const R = pointCompress(scalarmult(B, r));
  const h = bytesToBigInt(sha512(concat(R, A, msg))) % L;
  const s = (r + h * a) % L;
  return concat(R, bigIntTo32(s));
}

export function ed25519Verify(pub, msg, sig) {
  if (sig.length !== 64 || pub.length !== 32) return false;
  const A = pointDecompress(pub);
  if (!A) return false;
  const Rs = sig.subarray(0, 32);
  const R = pointDecompress(Rs);
  if (!R) return false;
  const s = bytesToBigInt(sig.subarray(32));
  if (s >= L) return false;
  const h = bytesToBigInt(sha512(concat(Rs, pub, msg))) % L;
  const left = scalarmult(B, s);
  const right = edwardsAdd(R, scalarmult(A, h));
  return bytesEqual(pointCompress(left), pointCompress(right));
}

function concat(...arrs) {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

// ---------- кодировки ----------

function b64u(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function sha256HexOfText(text) {
  return sha256Hex(enc.encode(text));
}

// ---------- Gate 2: аккаунт, устройство, сертификат, манифест ----------

export const ID_DOMAIN = "sucp-gate2-id-v1";
export const FP_DOMAIN = "sucp-gate2-fp-v1";
export const SAS_DOMAIN = "sucp-gate2-sas-v1";

const PACKAGE_FIELDS = new Set(["v", "kind", "account", "device", "certificate", "manifest", "fingerprint"]);
const ACCOUNT_FIELDS = new Set(["account_id", "account_public_key"]);
const DEVICE_FIELDS = new Set(["device_id", "device_public_keys"]);
const DEVICE_KEYS_FIELDS = new Set(["signing", "ecdh"]);

export class Account {
  constructor(seed) {
    this.seed = seed;
    this.public = ed25519Public(seed);
    this.publicJwk = { kty: "OKP", crv: "Ed25519", x: b64u(this.public) };
    this.accountId = sha256HexOfText(ID_DOMAIN + canonicalJSON(this.publicJwk)).slice(0, 32);
  }
  sign(payload) {
    return b64u(ed25519Sign(this.seed, enc.encode(canonicalJSON(payload))));
  }
}

export class Device {
  constructor(seed) {
    this.seed = seed;
    this.signingPub = ed25519Public(seed);
    this.signingJwk = { kty: "OKP", crv: "Ed25519", x: b64u(this.signingPub) };
    const d = sha512(concat(enc.encode("sucp-gate2-ecdh"), seed));
    this.ecdhJwk = { kty: "EC", crv: "P-256", x: b64u(d.subarray(0, 32)), y: b64u(d.subarray(32, 64)) };
    this.publicKeys = { signing: this.signingJwk, ecdh: this.ecdhJwk };
    this.deviceId = b64u(sha256(enc.encode(ID_DOMAIN + canonicalJSON(this.publicKeys))).subarray(0, 16));
  }
}

export function fingerprint(accountId, device) {
  const basis = { account_id: accountId, device_id: device.deviceId, device_public_keys: device.publicKeys };
  return sha256HexOfText(FP_DOMAIN + canonicalJSON(basis));
}

export function issueCertificate(account, device, epoch) {
  const payload = {
    v: 2,
    kind: "device-certificate",
    account_id: account.accountId,
    account_public_key: account.publicJwk,
    device_id: device.deviceId,
    device_public_keys: device.publicKeys,
    epoch,
  };
  return { payload, signature: account.sign(payload) };
}

export function issueManifest(account, devices, epoch) {
  const payload = {
    v: 2,
    kind: "device-manifest",
    account_id: account.accountId,
    epoch,
    devices: [...devices].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([device_id, status]) => ({ device_id, status })),
  };
  return { payload, signature: account.sign(payload) };
}

export function buildPackage(account, device, certificate, manifest) {
  return {
    v: 2,
    kind: "device-package",
    account: { account_id: account.accountId, account_public_key: account.publicJwk },
    device: { device_id: device.deviceId, device_public_keys: device.publicKeys },
    certificate,
    manifest,
    fingerprint: fingerprint(account.accountId, device),
  };
}

export function sas(fpA, fpB) {
  const basis = [fpA, fpB].sort();
  const digest = sha256(enc.encode(SAS_DOMAIN + canonicalJSON(basis)));
  let v = 0n;
  for (let i = 0; i < 12; i++) v = (v << 8n) | BigInt(digest[i]);
  return (v % 10n ** 30n).toString().padStart(30, "0");
}
export function sasGroups(s) {
  return s.match(/.{5}/g).join(" ");
}
export function qrPayload(package_) {
  return canonicalJSON(package_);
}

// ---------- верификатор (fail-closed, порядок отказов зафиксирован) ----------

export class VerifyState {
  constructor() {
    this.epochSeen = new Map();
    this.manifestSeen = new Map(); // signature -> epoch на момент приёма
  }
}

function reject(reason) {
  return { valid: false, reason };
}
function accept(dup) {
  return { valid: true, reason: dup ? "OK_DUPLICATE" : "OK" };
}

function ed25519VerifyJwk(jwk, payload, signature) {
  try {
    return ed25519Verify(unb64u(jwk.x), enc.encode(canonicalJSON(payload)), unb64u(signature));
  } catch (_) {
    return false;
  }
}

function isHex32(s) {
  return typeof s === "string" && s.length === 32 && /^[0-9a-f]{32}$/.test(s);
}
function idOk(s) {
  return typeof s === "string" && s.length >= 8 && s.length <= 128 && /^[A-Za-z0-9_-]+$/.test(s);
}
function intOk(v) {
  return typeof v === "number" && Number.isInteger(v) && !Number.isNaN(v);
}

export function verifyPackage(pkg, state = new VerifyState()) {
  if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) return reject("REJECT_NOT_OBJECT");
  for (const k of Object.keys(pkg)) {
    if (!PACKAGE_FIELDS.has(k)) return reject("REJECT_UNKNOWN_FIELD");
  }
  for (const k of PACKAGE_FIELDS) {
    if (!(k in pkg)) return reject("REJECT_MISSING_FIELD");
  }
  if (pkg.v !== 2 || typeof pkg.v !== "number") return reject("REJECT_FAIL_CLOSED_VERSION");
  if (pkg.kind !== "device-package") return reject("REJECT_KIND");

  const acc = pkg.account;
  const dev = pkg.device;
  for (const [obj, fields] of [[acc, ACCOUNT_FIELDS], [dev, DEVICE_FIELDS]]) {
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return reject("REJECT_TYPE");
    const keys = new Set(Object.keys(obj));
    for (const f of fields) if (!keys.has(f)) return reject("REJECT_MISSING_FIELD");
    for (const k of Object.keys(obj)) if (!fields.has(k)) return reject("REJECT_UNKNOWN_FIELD");
  }
  if (!isHex32(acc.account_id)) return reject("REJECT_VALUE");
  const apub = acc.account_public_key;
  if (apub === null || typeof apub !== "object" || apub.kty !== "OKP" || apub.crv !== "Ed25519" || typeof apub.x !== "string") {
    return reject("REJECT_VALUE");
  }
  if (!idOk(dev.device_id)) return reject("REJECT_VALUE");
  const dpk = dev.device_public_keys;
  if (dpk === null || typeof dpk !== "object" || Array.isArray(dpk)) return reject("REJECT_TYPE");
  for (const k of Object.keys(dpk)) if (!DEVICE_KEYS_FIELDS.has(k)) return reject("REJECT_UNKNOWN_FIELD");
  for (const f of DEVICE_KEYS_FIELDS) if (!(f in dpk)) return reject("REJECT_MISSING_FIELD");
  const ecdh = dpk.ecdh;
  if (ecdh === null || typeof ecdh !== "object" || ecdh.kty !== "EC" || ecdh.crv !== "P-256") return reject("REJECT_VALUE");
  const signing = dpk.signing;
  if (signing === null || typeof signing !== "object" || signing.kty !== "OKP" || signing.crv !== "Ed25519") {
    return reject("REJECT_VALUE");
  }

  const cert = pkg.certificate;
  const man = pkg.manifest;
  for (const obj of [cert, man]) {
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return reject("REJECT_TYPE");
    if (new Set(Object.keys(obj)).size !== 2 || !("payload" in obj) || !("signature" in obj)) {
      return reject("REJECT_MISSING_FIELD");
    }
    if (obj.payload === null || typeof obj.payload !== "object" || typeof obj.signature !== "string") {
      return reject("REJECT_TYPE");
    }
  }

  const cp = cert.payload;
  if (cp.v !== 2 || cp.kind !== "device-certificate") return reject("REJECT_KIND");
  if (cp.account_id !== acc.account_id) return reject("REJECT_ACCOUNT_MISMATCH");
  if (JSON.stringify(cp.account_public_key) !== JSON.stringify(apub)) return reject("REJECT_KEY_SUBSTITUTION");
  if (cp.device_id !== dev.device_id || JSON.stringify(cp.device_public_keys) !== JSON.stringify(dpk)) {
    return reject("REJECT_KEY_SUBSTITUTION");
  }
  const cepoch = cp.epoch;
  if (!intOk(cepoch) || cepoch < 0) return reject("REJECT_VALUE");
  if (!ed25519VerifyJwk(apub, cp, cert.signature)) return reject("REJECT_WRONG_SIGNER");

  const mp = man.payload;
  if (mp.v !== 2 || mp.kind !== "device-manifest") return reject("REJECT_KIND");
  if (mp.account_id !== acc.account_id) return reject("REJECT_ACCOUNT_MISMATCH");
  const mepoch = mp.epoch;
  if (!intOk(mepoch) || mepoch < 0) return reject("REJECT_VALUE");
  const devices = mp.devices;
  if (!Array.isArray(devices)) return reject("REJECT_TYPE");
  for (const d of devices) {
    if (d === null || typeof d !== "object" || Array.isArray(d)) return reject("REJECT_TYPE");
    if (new Set(Object.keys(d)).size !== 2 || !("device_id" in d) || !("status" in d)) return reject("REJECT_MISSING_FIELD");
    if (typeof d.device_id !== "string" || (d.status !== "active" && d.status !== "revoked")) return reject("REJECT_VALUE");
  }
  const ids = devices.map((d) => d.device_id);
  if (ids.join(",") !== [...ids].sort().join(",")) return reject("REJECT_VALUE");
  if (!ed25519VerifyJwk(apub, mp, man.signature)) return reject("REJECT_WRONG_SIGNER");
  if (mepoch < cepoch) return reject("REJECT_STALE_EPOCH");

  const entry = devices.find((d) => d.device_id === dev.device_id);
  if (!entry) return reject("REJECT_DEVICE_UNKNOWN");
  if (entry.status !== "active") return reject("REJECT_REVOKED_DEVICE");

  const seenEpoch = state.epochSeen.get(acc.account_id);
  const seenSigEpoch = state.manifestSeen.get(man.signature);
  if (seenSigEpoch !== undefined && seenEpoch !== undefined && seenEpoch > mepoch) return reject("REJECT_REPLAY");
  let dup = false;
  if (seenEpoch !== undefined) {
    if (mepoch < seenEpoch) return reject("REJECT_STALE_EPOCH");
    dup = seenSigEpoch !== undefined;
  }

  const fp = pkg.fingerprint;
  if (typeof fp !== "string" || fp.length !== 64) return reject("REJECT_VALUE");
  const basis = { account_id: acc.account_id, device_id: dev.device_id, device_public_keys: dpk };
  if (fp !== sha256HexOfText(FP_DOMAIN + canonicalJSON(basis))) return reject("REJECT_FINGERPRINT_MISMATCH");

  state.epochSeen.set(acc.account_id, Math.max(mepoch, seenEpoch ?? 0));
  state.manifestSeen.set(man.signature, mepoch);
  return accept(dup);
}

export function verifyRawQr(text, state = new VerifyState()) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch (_) {
    return reject("REJECT_MALFORMED_JSON");
  }
  return verifyPackage(pkg, state);
}
