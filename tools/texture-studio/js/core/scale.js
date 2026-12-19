// SPDX-License-Identifier: GPL-3.0-or-later
// scale.js - classic pixel scaling, no AI: nearest neighbour, Scale2x (EPX,
// keeps hard edges of pixel art and text), Catmull-Rom bicubic (smooth
// surfaces), area averaging (shrinking), "crisp" (edge-preserving upscale for
// text and HUD) and smoothAlpha (soft alpha edge from 1-bit alpha). Straight RGBA8 in and out;
// bicubic/area work on premultiplied colour so transparent pixels do not bleed.
(function () {
  'use strict';

  const METHODS = ['nearest', 'scale2x', 'bicubic', 'crisp', 'lanczos', 'xbr'];
  // lanczos and xbr live in enhance.js (looked up when used)
  const EN = () => (typeof module === 'object' && module.exports ? require('./enhance.js') : globalThis.SBTS.enhance);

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

  // Upscale by an integer factor (2 or 4) with one of METHODS. Fully
  // transparent texels keep the colour of the original (restoreHidden).
  function upscale(src, w, h, factor, method) {
    return restoreHidden(upscaleRaw(src, w, h, factor, method), w * factor, h * factor, src, w, h, false, true);
  }
  function upscaleRaw(src, w, h, factor, method) {
    if (method === 'scale2x') {
      let d = src, cw = w, ch = h, f = factor;
      while (f > 1) {
        if (f % 2) return nearest(d, cw, ch, w * factor, h * factor); // odd factor: finish nearest
        d = scale2x(d, cw, ch); cw *= 2; ch *= 2; f /= 2;
      }
      return d === src ? new Uint8Array(src) : d;
    }
    if (method === 'bicubic') return resample(src, w, h, w * factor, h * factor, 'cubic');
    if (method === 'crisp') return crispUpscale(src, w, h, factor, 1, 'auto');
    if (method === 'lanczos') return EN().lanczos(src, w, h, factor);
    if (method === 'xbr') return EN().xbrLike(src, w, h, factor);
    return nearest(src, w, h, w * factor, h * factor);
  }

  // ---------------------------------------------------------------- colour under alpha 0
  // The colour under fully transparent texels is not always hidden: Steel
  // Battalion draws some HUD and monitor textures additively, where it adds
  // to the picture whatever the alpha says. Scaling changes it - colour bled
  // into transparent texels (against dark rims at soft alpha edges), black
  // from premultiplied filters, whatever an AI model makes of it - and on
  // screen a black background turns into a grey veil.
  // Every fully transparent texel of img (w x h, straight RGBA) gets the
  // colour of the original src (sw x sh) back: of the nearest original texel
  // that is fully transparent too, among the 2 x 2 texels around its position
  // (the nearest one first). Texels with alpha > 0 (soft edges) keep their
  // colour. A transparent texel with no transparent original texel around it
  // keeps its colour too (an imported image may cut out new parts), unless
  // own: the result of the studio's own scaling, where such a texel is an
  // artefact of the method (glyph coverage, alpha through the model) - it
  // gets the colour of the nearest original texel.
  // wrap: neighbours across the edges (tiling textures). In place; returns img.
  function restoreHidden(img, w, h, src, sw, sh, wrap, own) {
    if (!img || !src || img.length !== w * h * 4 || src.length !== sw * sh * 4) return img;
    let any = !!own;
    for (let i = 3; !any && i < src.length; i += 4) if (src[i] === 0) any = true;
    if (!any) return img;
    const fx = sw / w, fy = sh / h;
    const at = (v, n) => (v >= 0 && v < n ? v : wrap ? ((v % n) + n) % n : (v < 0 ? 0 : n - 1));
    for (let y = 0; y < h; y++) {
      const cy = (y + 0.5) * fy - 0.5, by = Math.floor(cy);
      const ya = at(by, sh), yb = at(by + 1, sh), dya = cy - by, dyb = by + 1 - cy;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (img[o + 3] !== 0) continue;
        const cx = (x + 0.5) * fx - 0.5, bx = Math.floor(cx);
        const xa = at(bx, sw), xb = at(bx + 1, sw), dxa = cx - bx, dxb = bx + 1 - cx;
        let best = -1, bd = Infinity, s, d;
        s = (ya * sw + xa) * 4; d = dxa * dxa + dya * dya; if (src[s + 3] === 0 && d < bd) { bd = d; best = s; }
        s = (ya * sw + xb) * 4; d = dxb * dxb + dya * dya; if (src[s + 3] === 0 && d < bd) { bd = d; best = s; }
        s = (yb * sw + xa) * 4; d = dxa * dxa + dyb * dyb; if (src[s + 3] === 0 && d < bd) { bd = d; best = s; }
        s = (yb * sw + xb) * 4; d = dxb * dxb + dyb * dyb; if (src[s + 3] === 0 && d < bd) { bd = d; best = s; }
        if (best < 0) {
          if (!own) continue;
          best = (Math.min(sh - 1, Math.floor((y + 0.5) * fy)) * sw + Math.min(sw - 1, Math.floor((x + 0.5) * fx))) * 4;
        }
        img[o] = src[best]; img[o + 1] = src[best + 1]; img[o + 2] = src[best + 2];
      }
    }
    return img;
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

  // ---------------------------------------------------------------- crisp text / HUD
  // Bleed the colour of texels with alpha > 0 into fully transparent
  // neighbours (alpha stays). Otherwise filters and new half-transparent edge
  // texels pull in the (arbitrary, often black) colour of transparent texels.
  // Returns straight RGBA as Float32Array. wrap: neighbours across the edges
  // (tiling textures).
  function bleed(src, w, h, passes, wrap) {
    const n = w * h, out = Float32Array.from(src);
    let have = new Uint8Array(n), cntHave = 0;
    for (let i = 0; i < n; i++) if (src[i * 4 + 3] > 0) { have[i] = 1; cntHave++; }
    if (cntHave === n || cntHave === 0) return out;
    passes = passes || 4;
    for (let p = 0; p < passes; p++) {
      const next = new Uint8Array(have);
      let added = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (have[i]) continue;
          let r = 0, g = 0, b = 0, c = 0;
          for (let dy = -1; dy <= 1; dy++) {
            let yy = y + dy;
            if (wrap) yy = (yy + h) % h; else if (yy < 0 || yy >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              let xx = x + dx;
              if (!dx && !dy) continue;
              if (wrap) xx = (xx + w) % w; else if (xx < 0 || xx >= w) continue;
              const j = yy * w + xx;
              if (!have[j]) continue;
              r += out[j * 4]; g += out[j * 4 + 1]; b += out[j * 4 + 2]; c++;
            }
          }
          if (c) { out[i * 4] = r / c; out[i * 4 + 1] = g / c; out[i * 4 + 2] = b / c; next[i] = 1; added++; }
        }
      }
      if (!added) break;
      have = next;
    }
    return out;
  }

  // Per output index along one axis: 4 Catmull-Rom taps (clamped indices,
  // normalised weights) and the two neighbouring source texels (lo/hi).
  function axisTaps(n, no) {
    const f = no / n, idx = new Int32Array(no * 4), wt = new Float32Array(no * 4), nb = new Int32Array(no * 2);
    for (let o = 0; o < no; o++) {
      const c = (o + 0.5) / f - 0.5, b = Math.floor(c);
      let sum = 0;
      for (let k = 0; k < 4; k++) { const v = cubic(c - (b - 1 + k)); wt[o * 4 + k] = v; sum += v; }
      for (let k = 0; k < 4; k++) { wt[o * 4 + k] /= sum; idx[o * 4 + k] = Math.min(n - 1, Math.max(0, b - 1 + k)); }
      nb[o * 2] = Math.min(n - 1, Math.max(0, b)); nb[o * 2 + 1] = Math.min(n - 1, Math.max(0, b + 1));
    }
    return { idx, wt, nb };
  }

  const EDGE_PX = 1.25; // width of an edge in the output image (pixels)
  const ramp = (t, g) => { const v = (t - 0.5) * g + 0.5; return v < 0 ? 0 : (v > 1 ? 1 : v); };
  const luma = (r, g, b) => r * 0.299 + g * 0.587 + b * 0.114;

  // Sharp, edge-preserving upscale for text and HUD (integer factor >= 2).
  // Catmull-Rom on bled colours gives round contours instead of pixel stairs;
  // then each output value is pulled onto a narrow edge (~1.25 output px) with
  // a contrast ramp inside the min..max range of its 2x2 source texels. Luma
  // drives one ramp along the dark->bright colour axis of that neighbourhood
  // (no colour fringes), alpha has its own ramp. Flat areas stay unchanged and
  // nothing leaves the local range (no halos). strength 0 = plain bicubic.
  // coverage: true = glyphCoverage first, 'auto' = only if isBlackAAGlyph, false/undefined = never.
  function crispUpscale(src, w, h, factor, strength, coverage) {
    if (coverage === 'auto') coverage = isBlackAAGlyph(src, w, h);
    if (coverage) src = glyphCoverage(src, w, h);
    const s = strength === undefined ? 1 : Math.max(0, +strength);
    const mix = Math.min(1, s), nw = w * factor, nh = h * factor;
    const g = Math.max(1, 1 + (factor / EDGE_PX - 1) * s);
    const bl = bleed(src, w, h, 4);
    const lum = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) lum[i] = luma(bl[i * 4], bl[i * 4 + 1], bl[i * 4 + 2]);
    const ax = axisTaps(w, nw), ay = axisTaps(h, nh);
    // horizontal pass: h x nw x 4
    const tmp = new Float32Array(h * nw * 4);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < nw; x++) {
        let r = 0, gg = 0, b = 0, a = 0;
        for (let k = 0; k < 4; k++) {
          const si = (row + ax.idx[x * 4 + k]) * 4, wt = ax.wt[x * 4 + k];
          r += bl[si] * wt; gg += bl[si + 1] * wt; b += bl[si + 2] * wt; a += bl[si + 3] * wt;
        }
        const o = (y * nw + x) * 4;
        tmp[o] = r; tmp[o + 1] = gg; tmp[o + 2] = b; tmp[o + 3] = a;
      }
    }
    const out = new Uint8Array(nw * nh * 4);
    const q = new Int32Array(4), bic = new Float32Array(4), res = new Float32Array(4);
    for (let oy = 0; oy < nh; oy++) {
      const t0 = ay.idx[oy * 4] * nw * 4, t1 = ay.idx[oy * 4 + 1] * nw * 4, t2 = ay.idx[oy * 4 + 2] * nw * 4, t3 = ay.idx[oy * 4 + 3] * nw * 4;
      const w0 = ay.wt[oy * 4], w1 = ay.wt[oy * 4 + 1], w2 = ay.wt[oy * 4 + 2], w3 = ay.wt[oy * 4 + 3];
      const y0 = ay.nb[oy * 2] * w, y1 = ay.nb[oy * 2 + 1] * w;
      for (let ox = 0; ox < nw; ox++) {
        const xo = ox * 4;
        for (let c = 0; c < 4; c++) bic[c] = tmp[t0 + xo + c] * w0 + tmp[t1 + xo + c] * w1 + tmp[t2 + xo + c] * w2 + tmp[t3 + xo + c] * w3;
        const x0 = ax.nb[ox * 2], x1 = ax.nb[ox * 2 + 1];
        q[0] = y0 + x0; q[1] = y0 + x1; q[2] = y1 + x0; q[3] = y1 + x1;
        // colour: luma range of the 2x2 neighbourhood (first min / first max)
        let lo = lum[q[0]], hi = lo, ilo = 0, ihi = 0;
        for (let k = 1; k < 4; k++) {
          const v = lum[q[k]];
          if (v < lo) { lo = v; ilo = k; }
          if (v > hi) { hi = v; ihi = k; }
        }
        const span = hi - lo;
        if (span > 1) {
          const tn = ramp((luma(bic[0], bic[1], bic[2]) - lo) / span, g);
          const cl = q[ilo] * 4, ch = q[ihi] * 4;
          for (let c = 0; c < 3; c++) {
            const sharp = bl[cl + c] + (bl[ch + c] - bl[cl + c]) * tn;
            res[c] = bic[c] + (sharp - bic[c]) * mix;
          }
        } else {
          for (let c = 0; c < 3; c++) res[c] = bic[c];
        }
        // alpha: own ramp in the local alpha range
        let alo = bl[q[0] * 4 + 3], ahi = alo;
        for (let k = 1; k < 4; k++) { const v = bl[q[k] * 4 + 3]; if (v < alo) alo = v; if (v > ahi) ahi = v; }
        const aspan = ahi - alo;
        if (aspan > 1) {
          const sharp = alo + aspan * ramp((bic[3] - alo) / aspan, g);
          res[3] = bic[3] + (sharp - bic[3]) * mix;
        } else res[3] = bic[3];
        // keep every channel inside its local 2x2 range (flat areas exact, no ringing)
        const o = (oy * nw + ox) * 4;
        for (let c = 0; c < 4; c++) {
          let mn = bl[q[0] * 4 + c], mx = mn;
          for (let k = 1; k < 4; k++) { const v = bl[q[k] * 4 + c]; if (v < mn) mn = v; if (v > mx) mx = v; }
          let v = res[c];
          if (s > 0) v = v < mn ? mn : (v > mx ? mx : v);
          v = Math.round(v);
          out[o + c] = v < 0 ? 0 : (v > 255 ? 255 : v);
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- baked glyph anti-aliasing
  // Fonts with 1-bit alpha whose anti-aliasing is baked into the colour
  // against black (dark, opaque rim texels around light grey glyphs): the
  // dark rim texels are really partial coverage. Without converting them,
  // crisp turns them into blotchy dark fringes.
  function coverageParts(src, w, h) {
    const n = w * h, op = new Uint8Array(n), y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      op[i] = src[i * 4 + 3] >= 128 ? 1 : 0;
      y[i] = luma(src[i * 4], src[i * 4 + 1], src[i * 4 + 2]);
    }
    // distance class to the nearest transparent texel (Chebyshev, outside the image counts as opaque)
    const rim = new Uint8Array(n), near = new Uint8Array(n);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx;
        if (!op[i]) continue;
        for (let dy = -2; dy <= 2; dy++) {
          const sy = yy + dy;
          if (sy < 0 || sy >= h) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const sx = xx + dx;
            if (sx < 0 || sx >= w || op[sy * w + sx]) continue;
            near[i] = 1;
            if (dy >= -1 && dy <= 1 && dx >= -1 && dx <= 1) rim[i] = 1;
          }
        }
      }
    }
    return { op, y, rim, near };
  }

  function isBlackAAGlyph(src, w, h) {
    const n = w * h;
    let any0 = false, other = false;
    for (let i = 0; i < n; i++) { const a = src[i * 4 + 3]; if (a === 0) any0 = true; else if (a !== 255) other = true; }
    if (!any0 || other) return false; // only 1-bit alpha
    const P = coverageParts(src, w, h);
    let nr = 0, ni = 0, no = 0, sr = 0, si = 0, sc = 0;
    for (let i = 0; i < n; i++) {
      if (!P.op[i]) continue;
      const r = src[i * 4], g = src[i * 4 + 1], b = src[i * 4 + 2];
      sc += Math.max(r, g, b) - Math.min(r, g, b); no++;
      if (P.rim[i]) { sr += P.y[i]; nr++; }
      if (!P.near[i]) { si += P.y[i]; ni++; }
    }
    if (nr < 16 || ni < 16) return false;
    // rim clearly darker on average but not near black (a near-black rim is a deliberate outline and stays)
    const rm = sr / nr, im = si / ni;
    return sc / no < 24 && rm > 0.3 * im && rm < 0.8 * im;
  }

  // Coverage = luma / brightest opaque texel in the 5x5 neighbourhood, only up
  // to 2 texels from transparency and only where darker. Alpha = coverage,
  // colour = colour / coverage. On black the image stays the same.
  function glyphCoverage(src, w, h) {
    const n = w * h, P = coverageParts(src, w, h), out = new Uint8Array(src);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx;
        if (!P.near[i]) continue;
        let ref = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const sy = yy + dy;
          if (sy < 0 || sy >= h) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const sx = xx + dx, j = sy * w + sx;
            if (sx < 0 || sx >= w || !P.op[j]) continue;
            if (P.y[j] > ref) ref = P.y[j];
          }
        }
        let cov = ref > 0 ? P.y[i] / Math.max(ref, 1e-6) : 1;
        cov = cov < 0 ? 0 : (cov > 1 ? 1 : cov);
        if (cov >= 1) continue;
        const c = Math.max(cov, 1 / 255);
        for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.min(255, Math.round(Math.min(src[i * 4 + k] / c, 255)));
        out[i * 4 + 3] = cov < 0.04 ? 0 : Math.round(cov * 255);
      }
    }
    return out;
  }

  // Separable gaussian blur of a single channel (edge mode: nearest texel).
  function gaussBlur(a, w, h, sigma) {
    const r = Math.floor(4 * sigma + 0.5), k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * i * i / (sigma * sigma)); sum += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    const t = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = 0;
        for (let i = -r; i <= r; i++) v += a[y * w + Math.min(w - 1, Math.max(0, x + i))] * k[i + r];
        t[y * w + x] = v;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = 0;
        for (let i = -r; i <= r; i++) v += t[Math.min(h - 1, Math.max(0, y + i)) * w + x] * k[i + r];
        out[y * w + x] = v;
      }
    }
    return out;
  }

  // Soft alpha edge from hard (1-bit) alpha, same size. radius ~ edge width in
  // pixels (0.5..3). Colours are bled into transparent texels, alpha is
  // blurred lightly (gaussian, sigma = 0.5 * radius) and ramped back to an
  // edge of ~radius pixels around the 0.5 threshold, so the edge stays where
  // it was while the stairs get smoothed. Only texels near an edge change.
  // Needs 8-bit alpha in the pack: BC3 (or RGBA8), not BC1.
  function smoothAlpha(src, w, h, radius) {
    const rad = radius === undefined ? 1 : Math.max(0.1, +radius);
    const n = w * h, bl = bleed(src, w, h, 4);
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = src[i * 4 + 3] / 255;
    const sig = Math.max(0.25, 0.5 * rad);
    const blur = gaussBlur(a, w, h, sig);
    // a gaussian step edge is ~2.5 sigma wide; ramp back to ~radius pixels
    const g = Math.max(1, 2.5 * sig / Math.max(0.5, rad));
    // texels near an edge: 3x3 min != max, then dilated (4-neighbour cross)
    let near = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let mn = 2, mx = -1;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const v = a[yy * w + Math.min(w - 1, Math.max(0, x + dx))];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
          }
        }
        near[y * w + x] = mn !== mx ? 1 : 0;
      }
    }
    for (let it = Math.max(1, Math.ceil(rad)); it > 0; it--) {
      const nx = new Uint8Array(near);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (near[i]) continue;
          if ((x > 0 && near[i - 1]) || (x < w - 1 && near[i + 1]) || (y > 0 && near[i - w]) || (y < h - 1 && near[i + w])) nx[i] = 1;
        }
      }
      near = nx;
    }
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(bl[i * 4 + c])));
      if (near[i]) {
        const v = (blur[i] - 0.5) * g + 0.5;
        out[i * 4 + 3] = Math.round(255 * (v < 0 ? 0 : (v > 1 ? 1 : v)));
      } else out[i * 4 + 3] = src[i * 4 + 3];
    }
    return out;
  }

  const api = { METHODS, nearest, scale2x, upscale, resize, copyAlpha, dropAlpha, bleed, restoreHidden, crispUpscale, smoothAlpha, isBlackAAGlyph, glyphCoverage };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.scale = api; }
})();
