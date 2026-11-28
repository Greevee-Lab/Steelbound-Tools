// SPDX-License-Identifier: GPL-3.0-or-later
// bc.js - BC1 (DXT1) and BC3 (DXT5) block compression and decompression.
// Encoder: principal-axis endpoints + one least-squares refinement, always
// 4-colour mode (no punch-through alpha); BC3 alpha with 8-value mode.
(function () {
  'use strict';

  function to565(r, g, b) {
    const R = Math.min(31, Math.max(0, Math.round(r * 31 / 255)));
    const G = Math.min(63, Math.max(0, Math.round(g * 63 / 255)));
    const Bb = Math.min(31, Math.max(0, Math.round(b * 31 / 255)));
    return (R << 11) | (G << 5) | Bb;
  }
  function from565(c, o, k) {
    const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
    o[k] = (r << 3) | (r >> 2); o[k + 1] = (g << 2) | (g >> 4); o[k + 2] = (b << 3) | (b >> 2);
  }

  const pal = new Float32Array(12);
  const tmp3 = new Uint8Array(3);
  function palette(c0, c1) {
    from565(c0, tmp3, 0); pal[0] = tmp3[0]; pal[1] = tmp3[1]; pal[2] = tmp3[2];
    from565(c1, tmp3, 0); pal[3] = tmp3[0]; pal[4] = tmp3[1]; pal[5] = tmp3[2];
    for (let k = 0; k < 3; k++) {
      pal[6 + k] = (2 * pal[k] + pal[3 + k]) / 3;
      pal[9 + k] = (pal[k] + 2 * pal[3 + k]) / 3;
    }
  }
  const idxBuf = new Uint8Array(16);
  function assign(px, c0, c1) { // px: Float32Array(48) rgb; returns error, fills idxBuf
    palette(c0, c1);
    let err = 0;
    for (let i = 0; i < 16; i++) {
      const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
      let best = 0, bd = Infinity;
      for (let j = 0; j < 4; j++) {
        const dr = r - pal[j * 3], dg = g - pal[j * 3 + 1], db = b - pal[j * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bd) { bd = d; best = j; }
      }
      idxBuf[i] = best; err += bd;
    }
    return err;
  }

  const W4 = [1, 0, 2 / 3, 1 / 3];
  const bestIdx = new Uint8Array(16);
  // Encode 16 RGB pixels (Float32Array(48)) to an 8-byte colour block at out[o].
  function colorBlock(px, out, o) {
    let mr = 0, mg = 0, mb = 0;
    for (let i = 0; i < 16; i++) { mr += px[i * 3]; mg += px[i * 3 + 1]; mb += px[i * 3 + 2]; }
    mr /= 16; mg /= 16; mb /= 16;
    let crr = 0, crg = 0, crb = 0, cgg = 0, cgb = 0, cbb = 0;
    for (let i = 0; i < 16; i++) {
      const r = px[i * 3] - mr, g = px[i * 3 + 1] - mg, b = px[i * 3 + 2] - mb;
      crr += r * r; crg += r * g; crb += r * b; cgg += g * g; cgb += g * b; cbb += b * b;
    }
    let vr = 1, vg = 1, vb = 1;
    for (let it = 0; it < 6; it++) {
      const nr = crr * vr + crg * vg + crb * vb;
      const ng = crg * vr + cgg * vg + cgb * vb;
      const nb = crb * vr + cgb * vg + cbb * vb;
      const l = Math.sqrt(nr * nr + ng * ng + nb * nb);
      if (l < 1e-8) { vr = vg = vb = 0; break; }
      vr = nr / l; vg = ng / l; vb = nb / l;
    }
    let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < 16; i++) {
      const t = (px[i * 3] - mr) * vr + (px[i * 3 + 1] - mg) * vg + (px[i * 3 + 2] - mb) * vb;
      if (t < tmin) tmin = t;
      if (t > tmax) tmax = t;
    }
    let c0 = to565(mr + vr * tmax, mg + vg * tmax, mb + vb * tmax);
    let c1 = to565(mr + vr * tmin, mg + vg * tmin, mb + vb * tmin);
    let err = assign(px, c0, c1);
    bestIdx.set(idxBuf);
    // least-squares refinement with fixed indices
    let aa = 0, bb = 0, ab = 0, axr = 0, axg = 0, axb = 0, bxr = 0, bxg = 0, bxb = 0;
    for (let i = 0; i < 16; i++) {
      const a = W4[bestIdx[i]], b = 1 - a;
      aa += a * a; bb += b * b; ab += a * b;
      axr += a * px[i * 3]; axg += a * px[i * 3 + 1]; axb += a * px[i * 3 + 2];
      bxr += b * px[i * 3]; bxg += b * px[i * 3 + 1]; bxb += b * px[i * 3 + 2];
    }
    const det = aa * bb - ab * ab;
    if (Math.abs(det) > 1e-6) {
      const cl = (v) => Math.min(255, Math.max(0, v));
      const n0 = [cl((axr * bb - bxr * ab) / det), cl((axg * bb - bxg * ab) / det), cl((axb * bb - bxb * ab) / det)];
      const n1 = [cl((bxr * aa - axr * ab) / det), cl((bxg * aa - axg * ab) / det), cl((bxb * aa - axb * ab) / det)];
      const r0 = to565(n0[0], n0[1], n0[2]), r1 = to565(n1[0], n1[1], n1[2]);
      const e2 = assign(px, r0, r1);
      if (e2 < err) { err = e2; c0 = r0; c1 = r1; bestIdx.set(idxBuf); }
    }
    // 4-colour mode needs c0 > c1
    if (c0 < c1) {
      const t = c0; c0 = c1; c1 = t;
      for (let i = 0; i < 16; i++) bestIdx[i] = [1, 0, 3, 2][bestIdx[i]];
    }
    let bits = 0;
    if (c0 !== c1) for (let i = 15; i >= 0; i--) bits = (bits * 4) + bestIdx[i];
    out[o] = c0 & 0xFF; out[o + 1] = c0 >> 8; out[o + 2] = c1 & 0xFF; out[o + 3] = c1 >> 8;
    out[o + 4] = bits & 0xFF; out[o + 5] = (bits >>> 8) & 0xFF; out[o + 6] = (bits >>> 16) & 0xFF; out[o + 7] = (bits >>> 24) & 0xFF;
  }

  // 16 alpha values -> 8-byte BC3 alpha block (8-value mode, a0 > a1).
  function alphaBlock(al, out, o) {
    let a0 = 0, a1 = 255;
    for (let i = 0; i < 16; i++) { if (al[i] > a0) a0 = al[i]; if (al[i] < a1) a1 = al[i]; }
    out[o] = a0; out[o + 1] = a1;
    const av = [a0, a1];
    for (let k = 1; k < 7; k++) av.push(((7 - k) * a0 + k * a1 + 3) / 7 | 0);
    let lo = 0, hi = 0; // 48 bits as two 24-bit halves
    for (let i = 0; i < 16; i++) {
      let best = 0;
      if (a0 !== a1) {
        let bd = Infinity;
        for (let j = 0; j < 8; j++) { const d = Math.abs(al[i] - av[j]); if (d < bd) { bd = d; best = j; } }
      }
      if (i < 8) lo |= best << (3 * i); else hi |= best << (3 * (i - 8));
    }
    out[o + 2] = lo & 0xFF; out[o + 3] = (lo >> 8) & 0xFF; out[o + 4] = (lo >> 16) & 0xFF;
    out[o + 5] = hi & 0xFF; out[o + 6] = (hi >> 8) & 0xFF; out[o + 7] = (hi >> 16) & 0xFF;
  }

  // RGBA8 image -> BC1 or BC3 bytes. Edges are padded by clamping.
  function encode(rgba, w, h, fmt) {
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const bs = fmt === 'BC3' ? 16 : 8;
    const out = new Uint8Array(bw * bh * bs);
    const px = new Float32Array(48), al = new Uint8Array(16);
    let o = 0;
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        for (let j = 0; j < 4; j++) {
          const y = Math.min(h - 1, by * 4 + j);
          for (let i = 0; i < 4; i++) {
            const x = Math.min(w - 1, bx * 4 + i);
            const s = (y * w + x) * 4, k = j * 4 + i;
            px[k * 3] = rgba[s]; px[k * 3 + 1] = rgba[s + 1]; px[k * 3 + 2] = rgba[s + 2]; al[k] = rgba[s + 3];
          }
        }
        if (bs === 16) { alphaBlock(al, out, o); colorBlock(px, out, o + 8); }
        else colorBlock(px, out, o);
        o += bs;
      }
    }
    return out;
  }

  // BC1/BC2/BC3 bytes -> RGBA8 (used for previews and tests).
  function decode(data, w, h, fmt) {
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const bs = fmt === 'BC1' ? 8 : 16;
    const out = new Uint8Array(w * h * 4);
    const cp = new Uint8Array(16);
    let o = 0;
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++, o += bs) {
        const co = fmt === 'BC1' ? o : o + 8;
        const c0 = data[co] | (data[co + 1] << 8), c1 = data[co + 2] | (data[co + 3] << 8);
        from565(c0, cp, 0); cp[3] = 255; from565(c1, cp, 4); cp[7] = 255;
        const four = fmt !== 'BC1' || c0 > c1;
        for (let k = 0; k < 3; k++) {
          if (four) { cp[8 + k] = (2 * cp[k] + cp[4 + k]) / 3 | 0; cp[12 + k] = (cp[k] + 2 * cp[4 + k]) / 3 | 0; }
          else { cp[8 + k] = (cp[k] + cp[4 + k]) >> 1; cp[12 + k] = 0; }
        }
        cp[11] = 255; cp[15] = four ? 255 : 0;
        const bits = (data[co + 4] | (data[co + 5] << 8) | (data[co + 6] << 16) | (data[co + 7] << 24)) >>> 0;
        let av = null, alo = 0, ahi = 0;
        if (fmt === 'BC3') {
          const a0 = data[o], a1 = data[o + 1];
          av = [a0, a1];
          if (a0 > a1) for (let k = 1; k < 7; k++) av.push(((7 - k) * a0 + k * a1) / 7 | 0);
          else { for (let k = 1; k < 5; k++) av.push(((5 - k) * a0 + k * a1) / 5 | 0); av.push(0, 255); }
          alo = data[o + 2] | (data[o + 3] << 8) | (data[o + 4] << 16);
          ahi = data[o + 5] | (data[o + 6] << 8) | (data[o + 7] << 16);
        }
        for (let j = 0; j < 4; j++) {
          const y = by * 4 + j; if (y >= h) continue;
          for (let i = 0; i < 4; i++) {
            const x = bx * 4 + i; if (x >= w) continue;
            const k = j * 4 + i, ci = (bits >>> (2 * k)) & 3, d = (y * w + x) * 4;
            out[d] = cp[ci * 4]; out[d + 1] = cp[ci * 4 + 1]; out[d + 2] = cp[ci * 4 + 2]; out[d + 3] = cp[ci * 4 + 3];
            if (fmt === 'BC3') out[d + 3] = av[k < 8 ? (alo >> (3 * k)) & 7 : (ahi >> (3 * (k - 8))) & 7];
            else if (fmt === 'BC2') out[d + 3] = ((data[o + (k >> 1)] >> ((k & 1) * 4)) & 15) * 17;
          }
        }
      }
    }
    return out;
  }

  const api = { encode, decode };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.bc = api; }
})();
