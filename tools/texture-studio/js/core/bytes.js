// SPDX-License-Identifier: GPL-3.0-or-later
// bytes.js - small byte helpers shared by the core modules (browser + Node).
// CRC-32, SHA-256, little-endian writers, (de)compression streams.
(function () {
  'use strict';

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8, crc) {
    let c = (crc === undefined ? 0xFFFFFFFF : (crc ^ 0xFFFFFFFF)) >>> 0;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // ---------------------------------------------------------------- SHA-256
  // Pure JS fallback (works without a secure context); crypto.subtle is used
  // when available because it is much faster for large DDS files.
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

  function sha256Js(u8) {
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const W = new Uint32Array(64);
    const len = u8.length;
    const total = ((len + 9 + 63) >> 6) << 6;
    const tail = new Uint8Array(total - (len & ~63));
    tail.set(u8.subarray(len & ~63));
    tail[len & 63] = 0x80;
    const bits = len * 8;
    const tv = new DataView(tail.buffer);
    tv.setUint32(tail.length - 4, bits >>> 0);
    tv.setUint32(tail.length - 8, Math.floor(bits / 0x100000000));
    const full = len & ~63;
    const block = (src, off) => {
      for (let i = 0; i < 16; i++) {
        const p = off + i * 4;
        W[i] = (src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3];
      }
      for (let i = 16; i < 64; i++) {
        const a = W[i - 15], b = W[i - 2];
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const mj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + mj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    };
    for (let off = 0; off < full; off += 64) block(u8, off);
    for (let off = 0; off < tail.length; off += 64) block(tail, off);
    let hex = '';
    for (let i = 0; i < 8; i++) hex += (H[i] >>> 0).toString(16).padStart(8, '0');
    return hex;
  }

  async function sha256Hex(u8) {
    const subtle = (typeof crypto !== 'undefined' && crypto && crypto.subtle) ? crypto.subtle : null;
    if (subtle) {
      try {
        const d = new Uint8Array(await subtle.digest('SHA-256', u8));
        let hex = '';
        for (let i = 0; i < d.length; i++) hex += d[i].toString(16).padStart(2, '0');
        return hex;
      } catch (e) { /* fall through to the JS version */ }
    }
    return sha256Js(u8);
  }

  // ---------------------------------------------------------------- streams
  async function pipeBytes(u8, Ctor, fmt) {
    const stream = new Blob([u8]).stream().pipeThrough(new Ctor(fmt));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  // Decompress with a hard limit on the output size (decompression bombs):
  // stops reading and throws as soon as more than maxOut bytes come out.
  async function inflateBounded(u8, fmt, maxOut) {
    if (!(maxOut >= 0)) return pipeBytes(u8, DecompressionStream, fmt);
    const reader = new Blob([u8]).stream().pipeThrough(new DecompressionStream(fmt)).getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxOut) {
        try { await reader.cancel(); } catch (e) { /* already closed */ }
        const err = new Error('data unpacks to more than ' + maxOut + ' bytes');
        err.code = 'too_large';
        throw err;
      }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let p = 0;
    for (const c of parts) { out.set(c, p); p += c.length; }
    return out;
  }
  const inflateZlib = (u8, maxOut) => inflateBounded(u8, 'deflate', maxOut);
  const deflateZlib = (u8) => pipeBytes(u8, CompressionStream, 'deflate');
  const inflateRaw = (u8, maxOut) => inflateBounded(u8, 'deflate-raw', maxOut);
  const deflateRaw = (u8) => pipeBytes(u8, CompressionStream, 'deflate-raw');

  // ---------------------------------------------------------------- LE I/O
  class ByteWriter {
    constructor(size) { this.u8 = new Uint8Array(size); this.dv = new DataView(this.u8.buffer); this.p = 0; }
    u8w(v) { this.u8[this.p++] = v & 0xFF; return this; }
    u16(v) { this.dv.setUint16(this.p, v, true); this.p += 2; return this; }
    u32(v) { this.dv.setUint32(this.p, v >>> 0, true); this.p += 4; return this; }
    u64(v) { // v: Number up to 2^53
      this.dv.setUint32(this.p, v % 0x100000000, true);
      this.dv.setUint32(this.p + 4, Math.floor(v / 0x100000000), true);
      this.p += 8; return this;
    }
    bytes(b) { this.u8.set(b, this.p); this.p += b.length; return this; }
    ascii(s) { for (let i = 0; i < s.length; i++) this.u8[this.p++] = s.charCodeAt(i) & 0xFF; return this; }
    done() { return this.p === this.u8.length ? this.u8 : this.u8.subarray(0, this.p); }
  }

  const rd16 = (u8, p) => u8[p] | (u8[p + 1] << 8);
  const rd32 = (u8, p) => (u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16) | (u8[p + 3] << 24)) >>> 0;
  const rd64 = (u8, p) => rd32(u8, p) + rd32(u8, p + 4) * 0x100000000;

  const utf8 = (s) => new TextEncoder().encode(s);
  const fromUtf8 = (u8) => new TextDecoder('utf-8', { fatal: true }).decode(u8);

  const api = { crc32, sha256Hex, sha256Js, inflateZlib, deflateZlib, inflateRaw, deflateRaw,
    ByteWriter, rd16, rd32, rd64, utf8, fromUtf8 };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.bytes = api; }
})();
