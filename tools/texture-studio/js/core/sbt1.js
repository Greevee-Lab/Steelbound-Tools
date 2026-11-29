// SPDX-License-Identifier: GPL-3.0-or-later
// sbt1.js - the texture ID Steelbound uses to find pack replacements:
// "sbt1-fnv64" (PACK_FORMAT.md section 4). FNV-1a 64 over a 20-byte header
// ("SBT1", Xbox format code, width, height, 0) and the mip-0 bytes of the
// original texture, row by row, without row padding.
//
// The 64-bit arithmetic runs on four 16-bit limbs (plain Numbers, no BigInt)
// so that hashing a whole game image stays fast.
(function () {
  'use strict';

  // Xbox format code -> sbt1 kind, as the client uploads them:
  // 1 = DXT blocks, 2 = linear rows, 3 = swizzled 32-bit (deswizzled first).
  // Codes without a kind are never uploaded by the client and get no ID.
  const KIND = { 0x0C: 1, 0x0E: 1, 0x0F: 1, 0x12: 2, 0x1E: 2, 0x1C: 2, 0x06: 3 };

  // FNV-1a 64: offset basis 0xcbf29ce484222325, prime 0x100000001b3 = 2^40 + 435.
  function Fnv64() { this.h0 = 0x2325; this.h1 = 0x8422; this.h2 = 0x9ce4; this.h3 = 0xcbf2; }
  Fnv64.prototype.update = function (u8, off, len) {
    let h0 = this.h0, h1 = this.h1, h2 = this.h2, h3 = this.h3;
    const end = off + len;
    for (let i = off; i < end; i++) {
      h0 ^= u8[i];
      const t0 = h0 * 435;
      const t1 = h1 * 435 + (t0 >>> 16);
      const t2 = h2 * 435 + (h0 << 8) + (t1 >>> 16);
      h3 = (h3 * 435 + (h1 << 8) + (t2 >>> 16)) & 0xffff;
      h0 = t0 & 0xffff; h1 = t1 & 0xffff; h2 = t2 & 0xffff;
    }
    this.h0 = h0; this.h1 = h1; this.h2 = h2; this.h3 = h3;
    return this;
  };
  Fnv64.prototype.u32 = function (v) {
    const b = [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    return this.update(b, 0, 4);
  };
  Fnv64.prototype.hex = function () {
    const p = (x) => x.toString(16).padStart(4, '0');
    return p(this.h3) + p(this.h2) + p(this.h1) + p(this.h0);
  };
  function fnv64Hex(u8) { return new Fnv64().update(u8, 0, u8.length).hex(); }

  // Bytes per row and number of rows that enter the hash (client mip0_rows).
  function rows(kind, code, w, h) {
    if (kind === 1) return { rowBytes: (w >>> 2) * (code === 0x0C ? 8 : 16), rows: h >>> 2 };
    if (kind === 3) return { rowBytes: w * 4, rows: h };
    return { rowBytes: w * (code === 0x1C ? 2 : 4), rows: h };
  }

  // sbt1 ID as 16 lowercase hex digits, or null if the client would not hash it
  // (for example DXT textures smaller than one 4x4 block).
  // data/off/pitch: mip-0 bytes as uploaded (kind 3: already deswizzled).
  function hash(kind, code, w, h, data, off, pitch) {
    const r = rows(kind, code, w, h);
    if (!r.rowBytes || !r.rows) return null;
    if (off + (r.rows - 1) * pitch + r.rowBytes > data.length) return null;
    const f = new Fnv64();
    f.u32(0x31544253).u32(code).u32(w).u32(h).u32(0);
    for (let y = 0; y < r.rows; y++) f.update(data, off + y * pitch, r.rowBytes);
    const x = f.hex();
    return x === '0000000000000000' ? '0000000000000001' : x;
  }

  // True if every hashed byte is 0: memory that was not loaded yet. The client
  // never replaces or dumps such textures (hd_zero_skip), so they get no entry.
  function isZero(kind, code, w, h, data, off, pitch) {
    const r = rows(kind, code, w, h);
    if (!r.rowBytes || !r.rows) return false;
    for (let y = 0; y < r.rows; y++) {
      const s = off + y * pitch;
      for (let x = 0; x < r.rowBytes; x++) if (data[s + x]) return false;
    }
    return true;
  }

  const api = { KIND, Fnv64, fnv64Hex, rows, hash, isZero };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.sbt1 = api; }
})();
