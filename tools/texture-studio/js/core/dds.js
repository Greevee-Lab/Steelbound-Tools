// SPDX-License-Identifier: GPL-3.0-or-later
// dds.js - DDS writer (RGBA8, BC1, BC3, full mip chain) and header parser
// following the .sbpack format rules (PACK_FORMAT section 2 and V5/V8).
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const BC = NODE ? require('./bc.js') : globalThis.SBTS.bc;
  const B = NODE ? require('./bytes.js') : globalThis.SBTS.bytes;

  const FORMATS = ['RGBA8', 'BC1', 'BC3'];

  function fullChain(w, h) {
    let n = 1, t = Math.max(w, h);
    while (t > 1) { t >>= 1; n++; }
    return n;
  }

  // Next mip level: 2x2 box filter, colour weighted by alpha (no dark fringes
  // around transparent pixels). Odd sizes drop the last row/column.
  function halve(src, w, h) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const out = new Uint8Array(nw * nh * 4);
    const sx = w > 1 ? 2 : 1, sy = h > 1 ? 2 : 1;
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let j = 0; j < sy; j++) {
          for (let i = 0; i < sx; i++) {
            const s = ((y * sy + j) * w + (x * sx + i)) * 4;
            const al = src[s + 3];
            r += src[s] * al; g += src[s + 1] * al; b += src[s + 2] * al; a += al; n++;
          }
        }
        const d = (y * nw + x) * 4;
        if (a > 0) {
          out[d] = Math.round(r / a); out[d + 1] = Math.round(g / a); out[d + 2] = Math.round(b / a);
        } else { // fully transparent: plain average keeps the colour
          let rr = 0, gg = 0, bb = 0;
          for (let j = 0; j < sy; j++) for (let i = 0; i < sx; i++) {
            const s = ((y * sy + j) * w + (x * sx + i)) * 4;
            rr += src[s]; gg += src[s + 1]; bb += src[s + 2];
          }
          out[d] = Math.round(rr / n); out[d + 1] = Math.round(gg / n); out[d + 2] = Math.round(bb / n);
        }
        out[d + 3] = Math.round(a / n);
      }
    }
    return { w: nw, h: nh, data: out };
  }

  function mipChain(rgba, w, h) {
    const lv = [{ w, h, data: rgba }];
    while (lv[lv.length - 1].w > 1 || lv[lv.length - 1].h > 1) {
      const t = lv[lv.length - 1];
      lv.push(halve(t.data, t.w, t.h));
    }
    return lv;
  }

  function levelBytes(fmt, w, h) {
    if (fmt === 'RGBA8') return w * h * 4;
    return Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * (fmt === 'BC1' ? 8 : 16);
  }

  // RGBA8 -> DDS bytes. opts.mips: true (full chain, default) or false.
  // opts.yieldFn: optional async callback between levels (keeps the UI alive).
  async function encodeDDS(rgba, w, h, fmt, opts) {
    opts = opts || {};
    if (FORMATS.indexOf(fmt) < 0) throw new Error('unsupported DDS format ' + fmt);
    const levels = opts.mips === false ? [{ w, h, data: rgba }] : mipChain(rgba, w, h);
    const payload = [];
    let total = 0;
    for (const l of levels) {
      const d = fmt === 'RGBA8' ? l.data : BC.encode(l.data, l.w, l.h, fmt);
      payload.push(d); total += d.length;
      if (opts.yieldFn) await opts.yieldFn();
    }
    const hw = new B.ByteWriter(128);
    const DDSD_CAPS = 0x1, DDSD_HEIGHT = 0x2, DDSD_WIDTH = 0x4, DDSD_PITCH = 0x8,
      DDSD_PIXELFORMAT = 0x1000, DDSD_MIPMAPCOUNT = 0x20000, DDSD_LINEARSIZE = 0x80000;
    const comp = fmt !== 'RGBA8';
    let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | DDSD_MIPMAPCOUNT;
    flags |= comp ? DDSD_LINEARSIZE : DDSD_PITCH;
    hw.ascii('DDS ').u32(124).u32(flags).u32(h).u32(w)
      .u32(comp ? levelBytes(fmt, w, h) : w * 4).u32(0).u32(levels.length);
    for (let i = 0; i < 11; i++) hw.u32(0);
    // DDS_PIXELFORMAT
    if (comp) {
      hw.u32(32).u32(0x4).ascii(fmt === 'BC1' ? 'DXT1' : 'DXT5').u32(0).u32(0).u32(0).u32(0).u32(0);
    } else { // DDPF_RGB | DDPF_ALPHAPIXELS, R in the low byte (= R8G8B8A8)
      hw.u32(32).u32(0x41).u32(0).u32(32).u32(0x000000FF).u32(0x0000FF00).u32(0x00FF0000).u32(0xFF000000);
    }
    const DDSCAPS_COMPLEX = 0x8, DDSCAPS_TEXTURE = 0x1000, DDSCAPS_MIPMAP = 0x400000;
    hw.u32(DDSCAPS_TEXTURE | (levels.length > 1 ? (DDSCAPS_COMPLEX | DDSCAPS_MIPMAP) : 0)).u32(0).u32(0).u32(0).u32(0);
    const head = hw.done();
    const out = new Uint8Array(128 + total);
    out.set(head, 0);
    let p = 128;
    for (const d of payload) { out.set(d, p); p += d.length; }
    return { bytes: out, fmt, w, h, mips: levels.length };
  }

  const DX10_FMT = { 71: 'BC1', 72: 'BC1', 74: 'BC2', 75: 'BC2', 77: 'BC3', 78: 'BC3', 98: 'BC7', 99: 'BC7', 28: 'RGBA8', 29: 'RGBA8' };

  // Header parser with the same rules as the launcher/client check.
  function parseDDS(u8) {
    const rd = B.rd32;
    if (u8.length < 128 || u8[0] !== 0x44 || u8[1] !== 0x44 || u8[2] !== 0x53 || u8[3] !== 0x20 || rd(u8, 4) !== 124) {
      throw new Error('bad DDS magic/size');
    }
    const h = rd(u8, 12), w = rd(u8, 16);
    let mips = (rd(u8, 8) & 0x20000) ? rd(u8, 28) : 1;
    mips = mips || 1;
    const pf = rd(u8, 80), bits = rd(u8, 88);
    const fourcc = String.fromCharCode(u8[84], u8[85], u8[86], u8[87]);
    let fmt = null, off = 128;
    if (pf & 4) {
      if (fourcc === 'DXT1') fmt = 'BC1';
      else if (fourcc === 'DXT3' || fourcc === 'DXT2') fmt = 'BC2'; // explicit 4-bit alpha, as the client loads it
      else if (fourcc === 'DXT5' || fourcc === 'DXT4') fmt = 'BC3';
      else if (fourcc === 'DX10') {
        if (u8.length < 148) throw new Error('truncated DX10 header');
        fmt = DX10_FMT[rd(u8, 128)] || null;
        off = 148;
      }
    } else if ((pf & 0x40) && bits === 32) fmt = 'RGBA8';
    if (!fmt || !w || !h || w > 16384 || h > 16384) throw new Error('unsupported DDS format/size');
    return { w, h, fmt, mips, off, fourcc };
  }

  // Level 0 of an RGBA8/BC1/BC2/BC3 DDS as RGBA8 (previews of existing packs).
  function decodeDDSLevel0(u8) {
    const d = parseDDS(u8);
    const n = levelBytes(d.fmt === 'BC2' ? 'BC3' : d.fmt, d.w, d.h);
    if (d.off + n > u8.length) throw new Error('DDS data truncated');
    const src = u8.subarray(d.off, d.off + n);
    if (d.fmt === 'RGBA8') {
      const rmask = B.rd32(u8, 92);
      const out = new Uint8Array(src);
      if (rmask === 0x00FF0000) for (let i = 0; i < out.length; i += 4) { const t = out[i]; out[i] = out[i + 2]; out[i + 2] = t; }
      return { w: d.w, h: d.h, data: out };
    }
    if (d.fmt === 'BC7') throw new Error('BC7 preview is not supported');
    return { w: d.w, h: d.h, data: BC.decode(src, d.w, d.h, d.fmt) };
  }

  const api = { FORMATS, fullChain, mipChain, levelBytes, encodeDDS, parseDDS, decodeDDSLevel0 };
  if (NODE) module.exports = api;
  else globalThis.SBTS.dds = api;
})();
