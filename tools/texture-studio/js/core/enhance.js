// SPDX-License-Identifier: GPL-3.0-or-later
// enhance.js - classic image enhancement, no AI: Lanczos-3 upscale, an
// edge-directed pixel-art upscaler in the spirit of xBR, Gaussian unsharp
// mask and an edge-preserving (bilateral) denoise. Straight RGBA8 in and out.
// Browser: load after scale.js (registers SBTS.enhance).
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : (globalThis.SBTS = globalThis.SBTS || {});
  const SC = () => (NODE ? require('./scale.js') : NS.scale);
  const clamp8 = (v) => (v < 0 ? 0 : (v > 255 ? 255 : Math.round(v)));

  // ---- Lanczos-3 (premultiplied alpha, clamped edges) ----
  function sinc(x) { if (x === 0) return 1; const p = Math.PI * x; return Math.sin(p) / p; }
  function lanczos3(x) { return Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0; }
  function taps(n, no) { // 6 taps per output index along one axis
    const f = no / n, idx = new Int32Array(no * 6), wt = new Float32Array(no * 6);
    for (let o = 0; o < no; o++) {
      const c = (o + 0.5) / f - 0.5, b = Math.floor(c) - 2;
      let sum = 0;
      for (let k = 0; k < 6; k++) { const v = lanczos3(c - (b + k)); wt[o * 6 + k] = v; sum += v; }
      for (let k = 0; k < 6; k++) { wt[o * 6 + k] /= sum; idx[o * 6 + k] = Math.min(n - 1, Math.max(0, b + k)); }
    }
    return { idx, wt };
  }
  function lanczos(src, w, h, factor) {
    const nw = w * factor, nh = h * factor, n = w * h;
    const pm = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const a = src[i * 4 + 3] / 255;
      pm[i * 4] = src[i * 4] * a; pm[i * 4 + 1] = src[i * 4 + 1] * a; pm[i * 4 + 2] = src[i * 4 + 2] * a; pm[i * 4 + 3] = src[i * 4 + 3];
    }
    const ax = taps(w, nw), ay = taps(h, nh);
    const tmp = new Float32Array(h * nw * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let k = 0; k < 6; k++) {
          const s = (y * w + ax.idx[x * 6 + k]) * 4, t = ax.wt[x * 6 + k];
          r += pm[s] * t; g += pm[s + 1] * t; b += pm[s + 2] * t; a += pm[s + 3] * t;
        }
        const o = (y * nw + x) * 4; tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b; tmp[o + 3] = a;
      }
    }
    const out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let k = 0; k < 6; k++) {
          const s = (ay.idx[y * 6 + k] * nw + x) * 4, t = ay.wt[y * 6 + k];
          r += tmp[s] * t; g += tmp[s + 1] * t; b += tmp[s + 2] * t; a += tmp[s + 3] * t;
        }
        const o = (y * nw + x) * 4, k = a > 0.5 ? 255 / a : 0;
        out[o] = clamp8(r * k); out[o + 1] = clamp8(g * k); out[o + 2] = clamp8(b * k); out[o + 3] = clamp8(a);
      }
    }
    return out;
  }

  // ---- xBR-like edge-directed 2x (applied twice for 4x) ----
  // Every source pixel E becomes a 2x2 block. For each corner the rule of
  // 2xBR decides whether a diagonal edge cuts that corner: compare the
  // gradient across the "/" direction (e) with the one across "\" (i);
  // if the "/" edge is weaker and E differs from both orthogonal neighbours,
  // the corner sub-pixel is blended halfway towards the closer neighbour.
  // Straight edges and flat areas stay exact copies (sharp, no blur).
  const EQ = 12; // colours closer than this count as equal
  function xbr2x(src, w, h) {
    const nw = w * 2, out = new Uint8Array(nw * h * 2 * 4);
    const lu = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) lu[i] = src[i * 4] * 0.299 + src[i * 4 + 1] * 0.587 + src[i * 4 + 2] * 0.114;
    const at = (x, y) => (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x)));
    const d = (p, q) => { // colour + alpha distance
      const a = p * 4, b = q * 4;
      return Math.abs(lu[p] - lu[q]) + 0.5 * (Math.abs(src[a] - src[b]) + Math.abs(src[a + 2] - src[b + 2])) + Math.abs(src[a + 3] - src[b + 3]);
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const E = at(x, y);
        for (let c = 0; c < 4; c++) {
          const sx = (c & 1) ? 1 : -1, sy = (c & 2) ? 1 : -1; // corner direction
          const n = (u, v) => at(x + sx * u, y + sy * v);
          const F = n(1, 0), H = n(0, 1), I = n(1, 1);
          let pick = -1;
          if (d(E, F) > EQ && d(E, H) > EQ) {
            const e = d(E, n(1, -1)) + d(E, n(-1, 1)) + d(I, n(2, 0)) + d(I, n(0, 2)) + 4 * d(H, F);
            const i = d(H, n(-1, 0)) + d(H, n(1, 2)) + d(F, n(2, 1)) + d(F, n(0, -1)) + 4 * d(E, I);
            if (e < i) pick = d(E, F) <= d(E, H) ? F : H;
          }
          const o = ((2 * y + (sy > 0 ? 1 : 0)) * nw + 2 * x + (sx > 0 ? 1 : 0)) * 4, e4 = E * 4;
          if (pick < 0) { out[o] = src[e4]; out[o + 1] = src[e4 + 1]; out[o + 2] = src[e4 + 2]; out[o + 3] = src[e4 + 3]; continue; }
          const p4 = pick * 4, ae = src[e4 + 3], ap = src[p4 + 3], as = ae + ap;
          for (let k = 0; k < 3; k++) out[o + k] = as ? Math.round((src[e4 + k] * ae + src[p4 + k] * ap) / as) : (src[e4 + k] + src[p4 + k]) >> 1;
          out[o + 3] = (ae + ap + 1) >> 1;
        }
      }
    }
    return out;
  }
  function xbrLike(src, w, h, factor) {
    let d = src, cw = w, ch = h, f = factor;
    while (f > 1 && f % 2 === 0) { d = xbr2x(d, cw, ch); cw *= 2; ch *= 2; f /= 2; }
    if (f > 1) return SC().nearest(d, cw, ch, w * factor, h * factor); // odd rest: nearest
    return d === src ? new Uint8Array(src) : d;
  }

  // ---- Gaussian blur of RGB (alpha-weighted), used by unsharp ----
  function gaussRGB(src, w, h, sigma) {
    const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-i * i / (2 * sigma * sigma)); sum += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    const n = w * h, a = new Float32Array(n * 4); // premultiplied rgb + weight
    for (let i = 0; i < n; i++) {
      const al = src[i * 4 + 3] / 255 + 1e-4;
      a[i * 4] = src[i * 4] * al; a[i * 4 + 1] = src[i * 4 + 1] * al; a[i * 4 + 2] = src[i * 4 + 2] * al; a[i * 4 + 3] = al;
    }
    const pass = (inp, horiz) => {
      const o = new Float32Array(n * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
          for (let i = -r; i <= r; i++) {
            const xx = horiz ? Math.min(w - 1, Math.max(0, x + i)) : x, yy = horiz ? y : Math.min(h - 1, Math.max(0, y + i));
            const s = (yy * w + xx) * 4, t = k[i + r];
            s0 += inp[s] * t; s1 += inp[s + 1] * t; s2 += inp[s + 2] * t; s3 += inp[s + 3] * t;
          }
          const d = (y * w + x) * 4; o[d] = s0; o[d + 1] = s1; o[d + 2] = s2; o[d + 3] = s3;
        }
      }
      return o;
    };
    const b = pass(pass(a, true), false);
    for (let i = 0; i < n; i++) { const wt = b[i * 4 + 3]; b[i * 4] /= wt; b[i * 4 + 1] /= wt; b[i * 4 + 2] /= wt; }
    return b; // rgb (straight) in slots 0..2
  }

  // Unsharp mask on RGB: v + amount * (v - blur) where the local difference
  // (luma) exceeds threshold. amount 0..2, radius = Gaussian sigma (px).
  function unsharp(src, w, h, amount, radius, threshold) {
    const out = new Uint8Array(src);
    const amt = Math.max(0, Math.min(2, +amount || 0));
    if (!amt) return out;
    const sigma = radius > 0 ? radius : 1, thr = threshold > 0 ? threshold : 0;
    const b = gaussRGB(src, w, h, sigma);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const dr = src[o] - b[o], dg = src[o + 1] - b[o + 1], db = src[o + 2] - b[o + 2];
      if (Math.abs(dr * 0.299 + dg * 0.587 + db * 0.114) < thr) continue;
      out[o] = clamp8(src[o] + amt * dr); out[o + 1] = clamp8(src[o + 1] + amt * dg); out[o + 2] = clamp8(src[o + 2] + amt * db);
    }
    return out;
  }

  // Edge-preserving denoise: 5x5 bilateral filter on RGB (alpha untouched,
  // transparent neighbours do not count). strength 0..1 sets the range sigma
  // (0 = off, 1 = 40 levels): noise below that is averaged, steps above stay.
  function denoise(src, w, h, strength) {
    const out = new Uint8Array(src);
    const s = Math.max(0, Math.min(1, +strength || 0));
    if (!s) return out;
    const sr = 40 * s, R = 2, ss = 1.5;
    const range = new Float32Array(256);
    for (let i = 0; i < 256; i++) range[i] = Math.exp(-i * i / (2 * sr * sr));
    const sp = new Float32Array((2 * R + 1) * (2 * R + 1));
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) sp[(j + R) * (2 * R + 1) + i + R] = Math.exp(-(i * i + j * j) / (2 * ss * ss));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (!src[o + 3]) continue;
        let r = 0, g = 0, b = 0, ws = 0;
        for (let j = -R; j <= R; j++) {
          const yy = Math.min(h - 1, Math.max(0, y + j));
          for (let i = -R; i <= R; i++) {
            const q = (yy * w + Math.min(w - 1, Math.max(0, x + i))) * 4;
            if (!src[q + 3]) continue;
            const diff = (Math.abs(src[q] - src[o]) + Math.abs(src[q + 1] - src[o + 1]) + Math.abs(src[q + 2] - src[o + 2])) / 3;
            const wt = sp[(j + R) * (2 * R + 1) + i + R] * range[diff | 0] * src[q + 3];
            r += src[q] * wt; g += src[q + 1] * wt; b += src[q + 2] * wt; ws += wt;
          }
        }
        if (ws > 0) { out[o] = clamp8(r / ws); out[o + 1] = clamp8(g / ws); out[o + 2] = clamp8(b / ws); }
      }
    }
    return out;
  }

  const api = { lanczos, xbrLike, unsharp, denoise };
  if (NODE) module.exports = api;
  else NS.enhance = api;
})();
