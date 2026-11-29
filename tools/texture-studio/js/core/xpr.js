// SPDX-License-Identifier: GPL-3.0-or-later
// xpr.js - Xbox texture containers: BIN0 archives with XPR0 resources and
// plain XPR0 files. Describes each texture the way Steelbound uploads it
// (size, format, mip levels), deswizzles 32-bit textures and decodes mip
// levels to RGBA8 exactly like the client's texture dump (same rounding).
// Pure functions on byte arrays; reading the files is done by extract.js.
(function () {
  'use strict';

  const BIN0 = 0x304e4942; // 'BIN0'
  const XPR0 = 0x30525058; // 'XPR0'
  const FMT_NAMES = {
    0x00: 'L8', 0x01: 'AL8', 0x02: 'A1R5G5B5', 0x03: 'X1R5G5B5', 0x04: 'A4R4G4B4', 0x05: 'R5G6B5',
    0x06: 'A8R8G8B8', 0x07: 'X8R8G8B8', 0x0B: 'P8', 0x0C: 'DXT1', 0x0E: 'DXT3', 0x0F: 'DXT5',
    0x10: 'LIN_A1R5G5B5', 0x11: 'LIN_R5G6B5', 0x12: 'LIN_A8R8G8B8', 0x13: 'LIN_L8', 0x16: 'LIN_R8B8',
    0x17: 'LIN_G8B8', 0x19: 'A8', 0x1A: 'A8L8', 0x1B: 'LIN_AL8', 0x1C: 'LIN_X1R5G5B5', 0x1D: 'LIN_A4R4G4B4',
    0x1E: 'LIN_X8R8G8B8', 0x1F: 'LIN_A8', 0x20: 'LIN_A8L8', 0x24: 'YUY2', 0x25: 'UYVY', 0x28: 'V8U8',
  };
  const LINEAR = { 0x12: 4, 0x1E: 4, 0x1C: 2, 0x10: 2, 0x11: 2, 0x1D: 2, 0x13: 1, 0x1B: 1, 0x1F: 1, 0x20: 2, 0x16: 2, 0x17: 2 };
  const fmtName = (c) => FMT_NAMES[c] || ('#' + c.toString(16).padStart(2, '0').toUpperCase());

  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);

  // BIN0 header: magic, count, then count x (offset, size). head = first bytes.
  function bin0Count(head) { return head.length >= 8 && u32(head, 0) === BIN0 ? u32(head, 4) : -1; }
  function bin0Table(tbl, count) {
    const out = [];
    for (let i = 0; i < count; i++) out.push({ off: u32(tbl, i * 8), size: u32(tbl, i * 8 + 4) });
    return out;
  }
  function isXpr(head) { return head.length >= 12 && u32(head, 0) === XPR0; }
  function xprHead(head) { return { total: u32(head, 4), hsize: u32(head, 8) }; }

  // Resource headers inside an XPR0 header block (offsets relative to the XPR).
  // Texture/surface/push-buffer records are 20 bytes, the others 12 bytes.
  function xprResources(hdr) {
    const hsize = u32(hdr, 8), lim = Math.min(hsize, hdr.length);
    const res = [];
    let o = 12;
    while (o + 4 <= lim) {
      const common = u32(hdr, o);
      if (common === 0xffffffff) break;
      if (o + 12 > lim) break;
      const type = (common >>> 16) & 7;
      const big = type === 4 || type === 5 || type === 2;
      if (big && o + 20 > lim) break;
      const data = u32(hdr, o + 4), fmtw = big ? u32(hdr, o + 12) : 0, size = big ? u32(hdr, o + 16) : 0;
      if (common === 0 && data === 0 && fmtw === 0 && size === 0) { o += 4; continue; }
      res.push({ index: res.length, type, data, fmtw, size, dataOff: data !== 0 ? data : hsize });
      o += big ? 20 : 12;
    }
    return res;
  }

  // Texture as the client sees it. Returns null for non-textures.
  // {code, fmt, kind, w, h, mips, pitch, levels:[{off,w,h,pitch,rows,bytes}], skip}
  // skip: reason why the client never uploads it ('format', 'size', 'tiny').
  function describe(r, KIND) {
    if (r.type !== 4) return null;
    const fmtw = r.fmtw, code = (fmtw >>> 8) & 0xff, mips = Math.max(1, (fmtw >>> 16) & 0xf);
    const kind = KIND[code] || 0;
    let w, h, pitch;
    const lin = LINEAR[code] !== undefined;
    if (lin && r.size !== 0) {
      w = (r.size & 0xfff) + 1;
      h = ((r.size >>> 12) & 0xfff) + 1;
      pitch = (((r.size >>> 24) & 0xff) + 1) * 64;
    } else {
      const us = (fmtw >>> 20) & 0xf, vs = (fmtw >>> 24) & 0xf;
      w = 1 << us; h = 1 << vs;
      const t = { code, fmt: fmtName(code), kind, w, h, mips, pitch: 0, levels: [], skip: '' };
      if (!lin && (us === 0 || vs === 0 || us > 12 || vs > 12)) { t.skip = 'size'; return t; }
      if (code === 0x0C || code === 0x0E || code === 0x0F) pitch = (w >>> 2) * (code === 0x0C ? 8 : 16);
      else pitch = w * bitsPer(code) / 8;
    }
    const block = code === 0x0C ? 8 : (code === 0x0E || code === 0x0F) ? 16 : 0;
    const levels = [];
    let off = r.dataOff, lw = w, lh = h, lp = pitch;
    for (let i = 0; i < mips; i++) {
      const rowsN = block ? Math.max(1, (lh + 3) >>> 2) : lh;
      const bytes = lp * rowsN;
      levels.push({ off, w: lw, h: lh, pitch: lp, rows: rowsN, bytes });
      off += bytes;
      if (lw > 1) { lw >>>= 1; lp = block ? Math.max(block, lp >>> 1) : lp >>> 1; }
      if (lh > 1) lh >>>= 1;
    }
    const t = { code, fmt: fmtName(code), kind, w, h, mips, pitch, levels, skip: '' };
    if (!kind) t.skip = 'format';
    else if (kind === 1 && (w < 4 || h < 4)) t.skip = 'tiny';
    return t;
  }
  function bitsPer(code) {
    if ([0x02, 0x03, 0x04, 0x05, 0x10, 0x11, 0x1C, 0x1D, 0x1A, 0x20, 0x28, 0x16, 0x17].indexOf(code) >= 0) return 16;
    if ([0x00, 0x01, 0x0B, 0x13, 0x19, 0x1B, 0x1F].indexOf(code) >= 0) return 8;
    return 32;
  }

  // ------------------------------------------------------------------ swizzle
  // Morton order as the Xbox stores swizzled textures (mask method).
  function swizzleTables(w, h) {
    let mx = 0, my = 0, j = 1;
    for (let i = 1; i < w || i < h; i <<= 1) {
      if (i < w) { mx |= j; j <<= 1; }
      if (i < h) { my |= j; j <<= 1; }
    }
    const xs = new Uint32Array(w), ys = new Uint32Array(h);
    for (let x = 1; x < w; x++) xs[x] = ((xs[x - 1] - mx) & mx) >>> 0;
    for (let y = 1; y < h; y++) ys[y] = ((ys[y - 1] - my) & my) >>> 0;
    return { xs, ys };
  }
  // Swizzled 32-bit texels (src at off) -> linear rows (new array, w*h*4).
  function unswizzle32(src, off, w, h) {
    const { xs, ys } = swizzleTables(w, h);
    const s32 = new Uint32Array(w * h);
    const dst = new Uint32Array(w * h);
    new Uint8Array(s32.buffer).set(src.subarray(off, off + w * h * 4));
    for (let y = 0; y < h; y++) {
      const b = ys[y], row = y * w;
      for (let x = 0; x < w; x++) dst[row + x] = s32[xs[x] | b];
    }
    return new Uint8Array(dst.buffer);
  }
  function swizzle32(lin, w, h) { // for tests and synthetic containers
    const { xs, ys } = swizzleTables(w, h);
    const s = new Uint32Array(new Uint8Array(lin).buffer), d = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[xs[x] | ys[y]] = s[y * w + x];
    return new Uint8Array(d.buffer);
  }

  // ------------------------------------------------------------------ decode
  // Same as the client's dump decoder (bit-replicated 565, (2a+b+1)/3).
  function c565(c, o, k) {
    const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
    o[k] = (r << 3) | (r >> 2); o[k + 1] = (g << 2) | (g >> 4); o[k + 2] = (b << 3) | (b >> 2); o[k + 3] = 255;
  }
  function decodeDxt(code, src, off, w, h, pitch) {
    const out = new Uint8Array(w * h * 4);
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2), bs = code === 0x0C ? 8 : 16;
    const pal = new Uint8Array(16), av = new Uint8Array(8);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const b = off + by * pitch + bx * bs;
        if (b + bs > src.length) continue;
        const co = code === 0x0C ? b : b + 8;
        const c0 = u16(src, co), c1 = u16(src, co + 2);
        c565(c0, pal, 0); c565(c1, pal, 4);
        if (code !== 0x0C || c0 > c1) {
          for (let k = 0; k < 3; k++) {
            pal[8 + k] = ((2 * pal[k] + pal[4 + k] + 1) / 3) | 0;
            pal[12 + k] = ((pal[k] + 2 * pal[4 + k] + 1) / 3) | 0;
          }
          pal[11] = 255; pal[15] = 255;
        } else {
          for (let k = 0; k < 3; k++) { pal[8 + k] = (pal[k] + pal[4 + k]) >> 1; pal[12 + k] = 0; }
          pal[11] = 255; pal[15] = 0;
        }
        const idx = u32(src, co + 4);
        let alo = 0, ahi = 0;
        if (code === 0x0F) {
          av[0] = src[b]; av[1] = src[b + 1];
          if (av[0] > av[1]) for (let i = 1; i < 7; i++) av[i + 1] = (((7 - i) * av[0] + i * av[1] + 3) / 7) | 0;
          else { for (let i = 1; i < 5; i++) av[i + 1] = (((5 - i) * av[0] + i * av[1] + 2) / 5) | 0; av[6] = 0; av[7] = 255; }
          alo = src[b + 2] | (src[b + 3] << 8) | (src[b + 4] << 16);
          ahi = src[b + 5] | (src[b + 6] << 8) | (src[b + 7] << 16);
        }
        for (let i = 0; i < 16; i++) {
          const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
          if (x >= w || y >= h) continue;
          const p = ((idx >>> (2 * i)) & 3) * 4, d = (y * w + x) * 4;
          out[d] = pal[p]; out[d + 1] = pal[p + 1]; out[d + 2] = pal[p + 2]; out[d + 3] = pal[p + 3];
          if (code === 0x0E) out[d + 3] = ((src[b + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
          else if (code === 0x0F) out[d + 3] = av[i < 8 ? (alo >> (3 * i)) & 7 : (ahi >> (3 * (i - 8))) & 7];
        }
      }
    }
    return out;
  }
  // One level -> RGBA8. src holds the level bytes at off (as stored in the file).
  function decodeLevel(t, lv, src, off) {
    const w = lv.w, h = lv.h, code = t.code;
    if (code === 0x0C || code === 0x0E || code === 0x0F) return decodeDxt(code, src, off, w, h, lv.pitch);
    let px = src, po = off, pitch = lv.pitch;
    if (code === 0x06 || code === 0x07) { px = unswizzle32(src, off, w, h); po = 0; pitch = w * 4; }
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const s = po + y * pitch, d0 = y * w * 4;
      for (let x = 0; x < w; x++) {
        const d = d0 + x * 4;
        if (code === 0x1C || code === 0x10) {
          const v = u16(px, s + 2 * x), r = (v >> 10) & 31, g = (v >> 5) & 31, b = v & 31;
          out[d] = (r << 3) | (r >> 2); out[d + 1] = (g << 3) | (g >> 2); out[d + 2] = (b << 3) | (b >> 2);
          out[d + 3] = (v & 0x8000) ? 255 : 0;
        } else if (code === 0x11) {
          c565(u16(px, s + 2 * x), out, d);
        } else if (code === 0x1D) {
          const v = u16(px, s + 2 * x);
          out[d] = ((v >> 8) & 15) * 17; out[d + 1] = ((v >> 4) & 15) * 17; out[d + 2] = (v & 15) * 17; out[d + 3] = ((v >> 12) & 15) * 17;
        } else {
          out[d] = px[s + 4 * x + 2]; out[d + 1] = px[s + 4 * x + 1]; out[d + 2] = px[s + 4 * x];
          out[d + 3] = (code === 0x1E || code === 0x07) ? 255 : px[s + 4 * x + 3];
        }
      }
    }
    return out;
  }
  function canDecode(code) { return [0x0C, 0x0E, 0x0F, 0x06, 0x07, 0x12, 0x1E, 0x1C, 0x10, 0x11, 0x1D].indexOf(code) >= 0; }

  // Transparency of mip 0 straight from the stored bytes, like the dump's
  // alpha_kind: 'none' (opaque), '1bit' (only 0/255) or 'full'.
  function alphaKind(t, src, off) {
    const lv = t.levels[0];
    if (!lv) return 'none';
    const code = t.code;
    if (code === 0x1E || code === 0x07 || code === 0x11) return 'none';
    if (code === 0x0C) {
      const bw = lv.w >> 2, bh = lv.h >> 2;
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const b = off + by * lv.pitch + bx * 8;
        if (u16(src, b) > u16(src, b + 2)) continue;
        const idx = u32(src, b + 4);
        for (let i = 0; i < 16; i++) if (((idx >>> (2 * i)) & 3) === 3) return '1bit';
      }
      return 'none';
    }
    const rgba = decodeLevel(t, lv, src, off);
    let soft = false, cut = false;
    for (let i = 3; i < rgba.length; i += 4) {
      const a = rgba[i];
      if (a === 255) continue;
      if (a === 0) cut = true; else { soft = true; break; }
    }
    return soft ? 'full' : (cut ? '1bit' : 'none');
  }

  const api = { BIN0, XPR0, FMT_NAMES, fmtName, u32, bin0Count, bin0Table, isXpr, xprHead, xprResources, describe,
    swizzleTables, unswizzle32, swizzle32, decodeLevel, decodeDxt, canDecode, alphaKind };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.xpr = api; }
})();
