// SPDX-License-Identifier: GPL-3.0-or-later
// scale.js - classic pixel scaling, no AI: nearest neighbour, Scale2x (EPX,
// keeps hard edges of pixel art and text), Catmull-Rom bicubic (smooth
// surfaces) and area averaging (shrinking). Straight RGBA8 in and out;
// bicubic/area work on premultiplied colour so transparent pixels do not bleed.
(function () {
  'use strict';

  const METHODS = ['nearest', 'scale2x', 'bicubic'];

  function aligned(src) { return (src.byteOffset % 4) ? new Uint8Array(src) : src; }

  function nearest(src, w, h, nw, nh) {
    src = aligned(src);
    const out = new Uint8Array(nw * nh * 4);
    const out32 = new Uint32Array(out.buffer), src32 = new Uint32Array(src.buffer, src.byteOffset, w * h);
    for (let y = 0; y < nh; y++) {
      const sy = Math.min(h - 1, Math.floor((y + 0.5) * h / nh));
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(w - 1, Math.floor((x + 0.5) * w / nw));
        out32[y * nw + x] = src32[sy * w + sx];
      }
    }
    return out;
  }

  // EPX / AdvMAME2x: exact 2x.
  function scale2x(src, w, h) {
    src = aligned(src);
    const nw = w * 2, nh = h * 2;
    const s = new Uint32Array(src.buffer, src.byteOffset, w * h);
    const out = new Uint8Array(nw * nh * 4);
    const o = new Uint32Array(out.buffer);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : y, yp = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : x, xp = x < w - 1 ? x + 1 : x;
        const P = s[y * w + x], A = s[ym * w + x], Bv = s[y * w + xp], C = s[y * w + xm], D = s[yp * w + x];
        let e0 = P, e1 = P, e2 = P, e3 = P;
        if (A !== D && C !== Bv) {
          if (C === A) e0 = A;
          if (A === Bv) e1 = Bv;
          if (D === C) e2 = C;
          if (Bv === D) e3 = D;
        }
        const r0 = (2 * y) * nw + 2 * x, r1 = r0 + nw;
        o[r0] = e0; o[r0 + 1] = e1; o[r1] = e2; o[r1 + 1] = e3;
      }
    }
    return out;
  }

  function premul(src) {
    const n = src.length / 4, f = new Float32Array(src.length);
    for (let i = 0; i < n; i++) {
      const a = src[i * 4 + 3] / 255;
      f[i * 4] = src[i * 4] * a; f[i * 4 + 1] = src[i * 4 + 1] * a; f[i * 4 + 2] = src[i * 4 + 2] * a; f[i * 4 + 3] = src[i * 4 + 3];
    }
    return f;
  }
  function unpremul(f, out) {
    const n = f.length / 4;
    for (let i = 0; i < n; i++) {
      const raw = f[i * 4 + 3]; // unclamped: bicubic overshoot cancels out
      const a = Math.min(255, Math.max(0, raw));
      const k = raw > 0.5 ? 255 / raw : 0;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(f[i * 4 + c] * k)));
      out[i * 4 + 3] = Math.round(a);
    }
    return out;
  }
  function cubic(t) { // Catmull-Rom (a = -0.5)
    t = Math.abs(t);
    if (t < 1) return 1.5 * t * t * t - 2.5 * t * t + 1;
    if (t < 2) return -0.5 * t * t * t + 2.5 * t * t - 4 * t + 2;
    return 0;
  }

  // Separable resampling with a kernel; used for bicubic (up) and area (down).
  function resample(src, w, h, nw, nh, kind) {
    const pm = premul(src);
    const pass = (data, sw, sh, dw, horiz) => {
      const outW = horiz ? dw : sw, outH = horiz ? sh : dw;
      const res = new Float32Array(outW * outH * 4);
      const sN = horiz ? sw : sh, dN = dw, scale = sN / dN;
      const wts = [];
      for (let d = 0; d < dN; d++) {
        const center = (d + 0.5) * scale - 0.5;
        const list = [];
        if (kind === 'area' && scale > 1) {
          const a0 = d * scale, a1 = (d + 1) * scale;
          for (let s = Math.floor(a0); s < Math.ceil(a1); s++) {
            const cov = Math.min(a1, s + 1) - Math.max(a0, s);
            if (cov > 0) list.push([Math.min(sN - 1, s), cov]);
          }
        } else {
          const base = Math.floor(center);
          for (let s = base - 1; s <= base + 2; s++) list.push([Math.min(sN - 1, Math.max(0, s)), cubic(center - s)]);
        }
        const sum = list.reduce((t, x) => t + x[1], 0) || 1;
        wts.push(list.map(([s, v]) => [s, v / sum]));
      }
      for (let y = 0; y < outH; y++) {
        for (let x = 0; x < outW; x++) {
          const d = horiz ? x : y, list = wts[d];
          let r = 0, g = 0, b = 0, a = 0;
          for (const [s, wt] of list) {
            const si = horiz ? (y * sw + s) * 4 : (s * sw + x) * 4;
            r += data[si] * wt; g += data[si + 1] * wt; b += data[si + 2] * wt; a += data[si + 3] * wt;
          }
          const o = (y * outW + x) * 4;
          res[o] = r; res[o + 1] = g; res[o + 2] = b; res[o + 3] = a;
        }
      }
      return res;
    };
    const hp = pass(pm, w, h, nw, true);
    const vp = pass(hp, nw, h, nh, false);
    return unpremul(vp, new Uint8Array(nw * nh * 4));
  }

  // Upscale by an integer factor (2 or 4) with one of METHODS.
  function upscale(src, w, h, factor, method) {
    if (method === 'scale2x') {
      let d = src, cw = w, ch = h, f = factor;
      while (f > 1) {
        if (f % 2) return nearest(d, cw, ch, w * factor, h * factor); // odd factor: finish nearest
        d = scale2x(d, cw, ch); cw *= 2; ch *= 2; f /= 2;
      }
      return d;
    }
    if (method === 'bicubic') return resample(src, w, h, w * factor, h * factor, 'cubic');
    return nearest(src, w, h, w * factor, h * factor);
  }

  // Any size: shrink with area averaging, grow with bicubic or nearest.
  function resize(src, w, h, nw, nh, method) {
    if (nw === w && nh === h) return new Uint8Array(src);
    if (method === 'nearest') return nearest(src, w, h, nw, nh);
    if (nw <= w && nh <= h) return resample(src, w, h, nw, nh, 'area');
    return resample(src, w, h, nw, nh, 'cubic');
  }

  // Replace the alpha channel of img (w x h) by the alpha of ref (rw x rh), scaled.
  function copyAlpha(img, w, h, ref, rw, rh) {
    const out = new Uint8Array(img);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(rh - 1, Math.floor((y + 0.5) * rh / h));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(rw - 1, Math.floor((x + 0.5) * rw / w));
        out[(y * w + x) * 4 + 3] = ref[(sy * rw + sx) * 4 + 3];
      }
    }
    return out;
  }
  function dropAlpha(img) {
    const out = new Uint8Array(img);
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    return out;
  }

  const api = { METHODS, nearest, scale2x, upscale, resize, copyAlpha, dropAlpha };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.scale = api; }
})();
