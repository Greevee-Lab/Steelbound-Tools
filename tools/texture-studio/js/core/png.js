// SPDX-License-Identifier: GPL-3.0-or-later
// png.js - exact PNG decoder/encoder (no canvas, so no premultiplied-alpha
// rounding). Decodes every standard PNG (colour types 0/2/3/4/6, bit depths
// 1-16, tRNS, Adam7) to straight RGBA8; encodes RGBA8.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const B = NODE ? require('./bytes.js') : globalThis.SBTS.bytes;

  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  const MAX_SIDE = 16384;
  const MAX_PIXELS = 16384 * 16384;

  function isPNG(u8) {
    if (!u8 || u8.length < 8) return false;
    for (let i = 0; i < 8; i++) if (u8[i] !== SIG[i]) return false;
    return true;
  }

  function be32(u8, p) { return ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0; }

  // Size only (reads IHDR). Returns {w, h} or null.
  function pngSize(u8) {
    if (!isPNG(u8) || u8.length < 24) return null;
    if (String.fromCharCode(u8[12], u8[13], u8[14], u8[15]) !== 'IHDR' || be32(u8, 8) !== 13) return null;
    return { w: be32(u8, 16), h: be32(u8, 20) };
  }

  // Bytes the image data unpacks to (filter byte per row, all Adam7 passes).
  function rawSize(w, h, bpp, il) {
    const row = (pw) => 1 + Math.ceil((pw * bpp) / 8);
    if (!il) return h * row(w);
    const A7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    let n = 0;
    for (const [x0, y0, dx, dy] of A7) {
      const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
      if (pw > 0 && ph > 0) n += ph * row(pw);
    }
    return n;
  }

  function paeth(a, b, c) {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  }

  // Unfilter one pass in place. Returns the raw scanlines (without filter bytes).
  function unfilter(src, off, w, h, bpp, bypp) {
    const stride = Math.ceil((w * bpp) / 8);
    const out = new Uint8Array(stride * h);
    let p = off;
    for (let y = 0; y < h; y++) {
      const ft = src[p++];
      const row = y * stride, prev = row - stride;
      if (p + stride > src.length) throw new Error('PNG: truncated image data');
      for (let x = 0; x < stride; x++) {
        const raw = src[p + x];
        const a = x >= bypp ? out[row + x - bypp] : 0;
        const b = y > 0 ? out[prev + x] : 0;
        const c = (x >= bypp && y > 0) ? out[prev + x - bypp] : 0;
        let v;
        switch (ft) {
          case 0: v = raw; break;
          case 1: v = raw + a; break;
          case 2: v = raw + b; break;
          case 3: v = raw + ((a + b) >> 1); break;
          case 4: v = raw + paeth(a, b, c); break;
          default: throw new Error('PNG: bad filter type ' + ft);
        }
        out[row + x] = v & 0xFF;
      }
      p += stride;
    }
    return { data: out, stride, used: p - off };
  }

  // opts.maxSide / opts.maxPixels: stricter limits for files from elsewhere
  // (checked before anything is unpacked).
  async function decodePNG(u8, opts) {
    const maxSide = Math.min(MAX_SIDE, (opts && opts.maxSide) || MAX_SIDE);
    const maxPixels = Math.min(MAX_PIXELS, (opts && opts.maxPixels) || MAX_PIXELS);
    if (!isPNG(u8)) throw new Error('not a PNG file');
    let p = 8, ihdr = null, plte = null, trns = null;
    const idat = [];
    let idatLen = 0;
    while (p + 8 <= u8.length) {
      const len = be32(u8, p);
      const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
      const d = p + 8;
      if (d + len > u8.length) throw new Error('PNG: truncated chunk ' + type);
      const body = u8.subarray(d, d + len);
      if (type === 'IHDR') {
        if (len !== 13 || ihdr) throw new Error('PNG: bad IHDR');
        ihdr ={ w: be32(body, 0), h: be32(body, 4), bd: body[8], ct: body[9], cm: body[10], fm: body[11], il: body[12] };
      } else if (type === 'PLTE') plte = body;
      else if (type === 'tRNS') trns = body;
      else if (type === 'IDAT') { idat.push(body); idatLen += len; }
      else if (type === 'IEND') break;
      p = d + len + 4;
    }
    if (!ihdr) throw new Error('PNG: missing IHDR');
    const { w, h, bd, ct, il } = ihdr;
    if (!w || !h || w > maxSide || h > maxSide || w * h > maxPixels) {
      const err = new Error('PNG: unsupported size ' + w + 'x' + h + ' (limit ' + maxSide + ' px per side)');
      err.code = 'too_large';
      throw err;
    }
    if (ihdr.cm !== 0 || ihdr.fm !== 0 || ihdr.il > 1) throw new Error('PNG: unknown compression, filter or interlace method');
    const chan = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
    if (!chan) throw new Error('PNG: bad colour type ' + ct);
    const okBd = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }[ct];
    if (okBd.indexOf(bd) < 0) throw new Error('PNG: bad bit depth ' + bd);
    if (ct === 3 && !plte) throw new Error('PNG: palette missing');
    const all = new Uint8Array(idatLen);
    let q = 0;
    for (const c of idat) { all.set(c, q); q += c.length; }
    const bpp = chan * bd, bypp = Math.max(1, bpp >> 3);
    // never unpack more than the image can hold (decompression bombs)
    const raw = await B.inflateZlib(all, rawSize(w, h, bpp, il));
    const out = new Uint8Array(w * h * 4);

    // tRNS lookups
    let palA = null, keyG = -1, keyR = -1, keyGn = -1, keyB = -1;
    if (trns) {
      if (ct === 3) { palA = new Uint8Array(256).fill(255); palA.set(trns.subarray(0, Math.min(256, trns.length))); }
      else if (ct === 0 && trns.length >= 2) keyG = (trns[0] << 8) | trns[1];
      else if (ct === 2 && trns.length >= 6) { keyR = (trns[0] << 8) | trns[1]; keyGn = (trns[2] << 8) | trns[3]; keyB = (trns[4] << 8) | trns[5]; }
    }
    const maxv = (1 << bd) - 1;
    const scale = (v) => bd === 16 ? Math.round(v / 257) : (bd === 8 ? v : Math.round(v * 255 / maxv));

    const putPass = (data, stride, pw, ph, x0, y0, dx, dy) => {
      if (bd === 8 && (ct === 6 || (ct === 2 && !trns))) { // fast paths (most files)
        for (let y = 0; y < ph; y++) {
          let s = y * stride, o = (((y0 + y * dy) * w) + x0) * 4;
          const step = dx * 4;
          if (ct === 6) {
            for (let x = 0; x < pw; x++, s += 4, o += step) {
              out[o] = data[s]; out[o + 1] = data[s + 1]; out[o + 2] = data[s + 2]; out[o + 3] = data[s + 3];
            }
          } else {
            for (let x = 0; x < pw; x++, s += 3, o += step) {
              out[o] = data[s]; out[o + 1] = data[s + 1]; out[o + 2] = data[s + 2]; out[o + 3] = 255;
            }
          }
        }
        return;
      }
      for (let y = 0; y < ph; y++) {
        const row = y * stride;
        for (let x = 0; x < pw; x++) {
          const samp = (k) => { // k-th sample of pixel x
            if (bd === 8) return data[row + x * chan + k];
            if (bd === 16) { const i = row + (x * chan + k) * 2; return (data[i] << 8) | data[i + 1]; }
            const bit = (x * chan + k) * bd;
            return (data[row + (bit >> 3)] >> (8 - bd - (bit & 7))) & maxv;
          };
          const o = (((y0 + y * dy) * w) + (x0 + x * dx)) * 4;
          let r, g, b, a = 255;
          if (ct === 0) {
            const v = samp(0); r = g = b = scale(v); if (v === keyG) a = 0;
          } else if (ct === 2) {
            const rv = samp(0), gv = samp(1), bv = samp(2);
            r = scale(rv); g = scale(gv); b = scale(bv);
            if (rv === keyR && gv === keyGn && bv === keyB) a = 0;
          } else if (ct === 3) {
            const i = samp(0);
            if (i * 3 + 2 >= plte.length) throw new Error('PNG: palette index out of range');
            r = plte[i * 3]; g = plte[i * 3 + 1]; b = plte[i * 3 + 2]; if (palA) a = palA[i];
          } else if (ct === 4) {
            r = g = b = scale(samp(0)); a = scale(samp(1));
          } else {
            r = scale(samp(0)); g = scale(samp(1)); b = scale(samp(2)); a = scale(samp(3));
          }
          out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
        }
      }
    };

    if (!il) {
      const u = unfilter(raw, 0, w, h, bpp, bypp);
      putPass(u.data, u.stride, w, h, 0, 0, 1, 1);
    } else {
      const A7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
      let off = 0;
      for (const [x0, y0, dx, dy] of A7) {
        const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
        if (pw <= 0 || ph <= 0) continue;
        const u = unfilter(raw, off, pw, ph, bpp, bypp);
        putPass(u.data, u.stride, pw, ph, x0, y0, dx, dy);
        off += u.used;
      }
    }
    const hasAlphaChannel = ct === 4 || ct === 6 || !!trns;
    return { w, h, data: out, hasAlphaChannel, bitDepth: bd, colorType: ct, interlaced: !!il };
  }

  // RGBA8 -> PNG bytes. Adaptive filter per row (minimum sum of absolute values).
  async function encodePNG(rgba, w, h) {
    const stride = w * 4;
    const filtered = new Uint8Array((stride + 1) * h);
    const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
    for (let y = 0; y < h; y++) {
      const row = y * stride, prev = row - stride;
      for (let x = 0; x < stride; x++) {
        const v = rgba[row + x];
        const a = x >= 4 ? rgba[row + x - 4] : 0;
        const b = y > 0 ? rgba[prev + x] : 0;
        const c = (x >= 4 && y > 0) ? rgba[prev + x - 4] : 0;
        cand[0][x] = v;
        cand[1][x] = (v - a) & 0xFF;
        cand[2][x] = (v - b) & 0xFF;
        cand[3][x] = (v - ((a + b) >> 1)) & 0xFF;
        cand[4][x] = (v - paeth(a, b, c)) & 0xFF;
      }
      let best = 0, bestSum = Infinity;
      for (let f = 0; f < 5; f++) {
        let s = 0;
        const cf = cand[f];
        for (let x = 0; x < stride; x++) { const t = cf[x]; s += t < 128 ? t : 256 - t; }
        if (s < bestSum) { bestSum = s; best = f; }
      }
      const o = y * (stride + 1);
      filtered[o] = best;
      filtered.set(cand[best], o + 1);
    }
    const z = await B.deflateZlib(filtered);
    const chunk = (type, body) => {
      const c = new Uint8Array(12 + body.length);
      const dv = new DataView(c.buffer);
      dv.setUint32(0, body.length);
      for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
      c.set(body, 8);
      dv.setUint32(8 + body.length, B.crc32(c.subarray(4, 8 + body.length)));
      return c;
    };
    const ih = new Uint8Array(13);
    const iv = new DataView(ih.buffer);
    iv.setUint32(0, w); iv.setUint32(4, h);
    ih[8] = 8; ih[9] = 6; ih[10] = 0; ih[11] = 0; ih[12] = 0;
    const parts = [new Uint8Array(SIG), chunk('IHDR', ih), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
    const n = parts.reduce((s, x) => s + x.length, 0);
    const outb = new Uint8Array(n);
    let q = 0;
    for (const x of parts) { outb.set(x, q); q += x.length; }
    return outb;
  }

  // 'none' (all 255), '1bit' (only 0/255), 'full'
  function alphaKind(rgba) {
    let k = 'none';
    for (let i = 3; i < rgba.length; i += 4) {
      const a = rgba[i];
      if (a === 255) continue;
      if (a !== 0) return 'full';
      k = '1bit';
    }
    return k;
  }

  const api = { isPNG, pngSize, decodePNG, encodePNG, alphaKind };
  if (NODE) module.exports = api;
  else globalThis.SBTS.png = api;
})();
