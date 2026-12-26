/* Label & Ingredients Maker — keys for the protected library.
   - Owner code -> PBKDF2 -> AES-GCM key that wraps the library's data key.
   - Each store computer makes its own ECDH P-256 key pair; the private key is created non-exportable and
     kept in this browser's IndexedDB, so it can't be copied to another computer. The data key is wrapped
     for that computer's public key (ephemeral ECDH + HKDF-SHA-256 + AES-GCM).
   - A computer's request code is its public key (compressed, 33 bytes) plus a 2-byte checksum, written in
     Crockford base32 (56 characters). */
(function (root) {
  'use strict';
  const subtle = globalThis.crypto.subtle;
  const ITER = 150000;
  const TE = new TextEncoder(), TD = new TextDecoder();
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  const INFO = TE.encode('label-maker computer access v1');

  const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
  function toB64(u8) {
    const b = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(s) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  const sha256 = async (u8) => new Uint8Array(await subtle.digest('SHA-256', u8));

  /* --- data key, owner code, sealed boxes --- */
  const newDataKey = () => subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const importDataKey = (raw) => subtle.importKey('raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  async function codeKey(code, salt, iter) {
    const norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const base = await subtle.importKey('raw', TE.encode(norm), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter || ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function wrapWithCode(dataKey, code, iter) {
    const salt = rand(16), iv = rand(12);
    const raw = await subtle.exportKey('raw', dataKey);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, await codeKey(code, salt, iter), raw);
    return { salt: toB64(salt), iv: toB64(iv), key: toB64(new Uint8Array(ct)) };
  }
  async function unwrapWithCode(slot, code, iter) {
    const raw = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(slot.iv) }, await codeKey(code, fromB64(slot.salt), iter), fromB64(slot.key));
    return importDataKey(raw);
  }
  async function seal(key, obj) {
    const iv = rand(12);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, TE.encode(JSON.stringify(obj)));
    return { iv: toB64(iv), data: toB64(new Uint8Array(ct)) };
  }
  async function unseal(key, box) {
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.data));
    return JSON.parse(TD.decode(pt));
  }

  /* --- P-256 point compression (WebCrypto only exports the 65-byte form) --- */
  const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
  const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
  function modpow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
  const toBig = (u8) => BigInt('0x' + Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join(''));
  function fromBig(n, len) { const hex = n.toString(16).padStart(len * 2, '0'); const out = new Uint8Array(len); for (let i = 0; i < len; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16); return out; }
  function compress(pub65) { const out = new Uint8Array(33); out[0] = 2 + (pub65[64] & 1); out.set(pub65.subarray(1, 33), 1); return out; }
  function decompress(c33) {
    if (c33.length !== 33 || (c33[0] !== 2 && c33[0] !== 3)) throw new Error('bad point');
    const x = toBig(c33.subarray(1));
    if (x >= P) throw new Error('bad point');
    let y2 = (((x * x) % P) * x - 3n * x + B) % P;
    if (y2 < 0n) y2 += P;
    let y = modpow(y2, (P + 1n) / 4n, P);
    if ((y * y) % P !== y2) throw new Error('bad point');
    if ((y & 1n) !== BigInt(c33[0] & 1)) y = P - y;
    const out = new Uint8Array(65); out[0] = 4; out.set(c33.subarray(1), 1); out.set(fromBig(y, 32), 33);
    return out;
  }

  /* --- Crockford base32 --- */
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function b32enc(u8) {
    let bits = 0, val = 0, out = '';
    for (const x of u8) { val = (val << 8) | x; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
  }
  function b32dec(str, len) {
    const out = new Uint8Array(len);
    let bits = 0, val = 0, i = 0;
    for (const ch of str) {
      const v = B32.indexOf(ch);
      if (v < 0) throw new Error('bad char');
      val = ((val << 5) | v) & 0xffff; bits += 5;
      if (bits >= 8) { if (i < len) out[i++] = (val >>> (bits - 8)) & 255; bits -= 8; }
    }
    if (i !== len) throw new Error('short');
    return out;
  }
  const group = (s) => (s.match(/.{1,4}/g) || []).join('-');
  const cleanB32 = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');

  async function deviceId(pub65) { return group(b32enc((await sha256(pub65)).subarray(0, 5))); }
  async function requestCode(pub65) {
    const c = compress(pub65);
    const sum = (await sha256(c)).subarray(0, 2);
    const all = new Uint8Array(35); all.set(c); all.set(sum, 33);
    return group(b32enc(all));
  }
  // accepts the bare code or the whole message a store sent; returns { pub, name } or null
  async function parseRequest(text) {
    const t = String(text || '');
    let raw = null;
    const line = t.match(/request code:\s*([0-9A-Za-z][0-9A-Za-z\s-]{40,})/i);
    if (line) raw = line[1];
    else {
      const runs = t.match(/[0-9A-Za-z]{4}(?:[\s-]+[0-9A-Za-z]{4}){10,}/g);
      raw = runs ? runs.sort((a, b) => b.length - a.length)[0] : t;
    }
    const s = cleanB32(raw).slice(0, 56);
    if (s.length !== 56) return null;
    let all;
    try { all = b32dec(s, 35); } catch (e) { return null; }
    const c = all.subarray(0, 33);
    const sum = (await sha256(c)).subarray(0, 2);
    if (sum[0] !== all[33] || sum[1] !== all[34]) return null;
    let pub;
    try { pub = decompress(c); await subtle.importKey('raw', pub, EC, true, []); } catch (e) { return null; }
    const nm = t.match(/^\s*computer:\s*(.+)$/im);
    const name = nm && !/^\(no name given\)$/i.test(nm[1].trim()) ? nm[1].trim().slice(0, 80) : '';
    return { pub, name };
  }

  /* --- wrapping the data key for one computer --- */
  async function hkdfKey(shared, salt, usages) {
    const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, base, { name: 'AES-GCM', length: 256 }, false, usages);
  }
  async function wrapForDevice(dataKey, pub65) {
    const devPub = await subtle.importKey('raw', pub65, EC, true, []);
    const eph = await subtle.generateKey(EC, true, ['deriveBits']);
    const shared = await subtle.deriveBits({ name: 'ECDH', public: devPub }, eph.privateKey, 256);
    const salt = rand(16), iv = rand(12);
    const raw = await subtle.exportKey('raw', dataKey);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, await hkdfKey(shared, salt, ['encrypt']), raw);
    const epk = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
    return { epk: toB64(epk), salt: toB64(salt), iv: toB64(iv), key: toB64(new Uint8Array(ct)) };
  }
  async function unwrapForDevice(slot, priv) {
    const epk = await subtle.importKey('raw', fromB64(slot.epk), EC, true, []);
    const shared = await subtle.deriveBits({ name: 'ECDH', public: epk }, priv, 256);
    const raw = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(slot.iv) }, await hkdfKey(shared, fromB64(slot.salt), ['decrypt']), fromB64(slot.key));
    return importDataKey(raw);
  }
  const newDeviceKeys = () => subtle.generateKey(EC, false, ['deriveBits']); // private half can't be exported

  /* --- this computer's key, kept in IndexedDB --- */
  function idbOpen() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('label-maker', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('blocked'));
    });
  }
  async function idbGet(k) {
    const d = await idbOpen();
    return new Promise((res, rej) => { const q = d.transaction('keys', 'readonly').objectStore('keys').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  }
  async function idbPut(k, v) {
    const d = await idbOpen();
    return new Promise((res, rej) => { const t = d.transaction('keys', 'readwrite'); t.objectStore('keys').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  let devCache = null;
  async function getDevice(create) {
    if (devCache) return devCache;
    let d = await idbGet('device');
    if (!d && create) {
      const kp = await newDeviceKeys();
      const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
      await idbPut('device', { priv: kp.privateKey, pub, created: Date.now() });
      d = await idbGet('device');
      if (!d) throw new Error('not stored');
    }
    if (!d) return null;
    const pub = new Uint8Array(d.pub);
    devCache = { priv: d.priv, pub, id: await deviceId(pub) };
    return devCache;
  }

  root.LabelKeys = {
    ITER, rand, toB64, fromB64, newDataKey, codeKey, wrapWithCode, unwrapWithCode, seal, unseal,
    compress, decompress, deviceId, requestCode, parseRequest, wrapForDevice, unwrapForDevice, newDeviceKeys, getDevice,
  };
})(typeof window !== 'undefined' ? window : globalThis);
