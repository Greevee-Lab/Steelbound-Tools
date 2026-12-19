// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-tile.js - the image side of the studio's own upscaler: cuts a
// texture into tiles for the model and puts the results back together.
//
// - Tiles overlap: every tile carries extra context around it (cut off after
//   the model) and neighbouring tiles share a blend band where their results
//   fade into each other with linear weights that add up to exactly 1, so
//   there are no tile edges.
// - Outside the texture the context is filled by wrapping (tiling textures,
//   for example ground: no seams when the texture repeats) or by mirroring.
// - Colour of fully transparent texels is bled from their neighbours first
//   (no dark fringes); the alpha channel is scaled separately (bicubic, kept
//   hard for cut-out alpha, the original alpha, or through the model).
// - Optional: strength (mix with a bicubic result) and sharpening.
// Results are exactly factor × the original size.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const SC = NODE ? require('./scale.js') : globalThis.SBTS.scale;
  const NET = NODE ? require('./upscale-net.js') : globalThis.SBTS.upNet;

  // Core boundaries of n tiles over len pixels.
  function cuts(len, tile) {
    const n = Math.max(1, Math.ceil(len / tile)), b = [];
    for (let k = 0; k <= n; k++) b.push(Math.round(k * len / n));
    return b;
  }

  // Tiles for a w × h image. opts: {tile, overlap, ctx, align}
  // Each tile: core [x0,x1)×[y0,y1), blend area [bx0,bx1)×[by0,by1) (core plus
  // the blend band, inside the image) and the model input [ix, ix+iw)×[iy, iy+ih)
  // (blend area plus context, may reach outside the image, iw/ih multiples of align).
  function planTiles(w, h, opts) {
    const o = Object.assign({ tile: 256, overlap: 8, ctx: 16, align: 1 }, opts || {});
    const bx = cuts(w, o.tile), by = cuts(h, o.tile);
    const minCore = (b) => Math.min(...b.slice(1).map((v, i) => v - b[i]));
    // the blend band must not reach the next band: at most half a core
    const ov = Math.max(0, Math.min(o.overlap, Math.floor(minCore(bx) / 2), Math.floor(minCore(by) / 2)));
    const tiles = [];
    for (let r = 0; r < by.length - 1; r++) {
      for (let c = 0; c < bx.length - 1; c++) {
        const t = { row: r, col: c, x0: bx[c], x1: bx[c + 1], y0: by[r], y1: by[r + 1] };
        t.bx0 = c > 0 ? t.x0 - ov : 0; t.bx1 = c < bx.length - 2 ? t.x1 + ov : w;
        t.by0 = r > 0 ? t.y0 - ov : 0; t.by1 = r < by.length - 2 ? t.y1 + ov : h;
        t.ix = t.bx0 - o.ctx; t.iy = t.by0 - o.ctx;
        const al = Math.max(1, o.align);
        t.iw = Math.ceil((t.bx1 - t.bx0 + 2 * o.ctx) / al) * al;
        t.ih = Math.ceil((t.by1 - t.by0 + 2 * o.ctx) / al) * al;
        tiles.push(t);
      }
    }
    return { tiles, ov, bx, by, rows: by.length - 1, cols: bx.length - 1 };
  }

  // Blend weight along one axis for output pixel X (factor f) of a tile whose
  // core is [c0, c1) on an axis cut into n tiles (index k), band half-width ov.
  function axisWeight(X, f, c0, c1, k, n, ov) {
    if (!ov) return 1;
    const u = (X + 0.5) / f;
    let wgt = 1;
    if (k > 0) wgt *= Math.max(0, Math.min(1, (u - (c0 - ov)) / (2 * ov)));
    if (k < n - 1) wgt *= Math.max(0, Math.min(1, ((c1 + ov) - u) / (2 * ov)));
    return wgt;
  }

  // RGBA (straight, 0..255, Float32Array or bytes) region -> model input CHW Float32 [3, ih, iw]
  // mode 'wrap' | 'reflect'; range 1 (0..1) or 255; bgr: swap channel order.
  function extract(rgba, w, h, t, mode, range, bgr, channel) {
    const { ix, iy, iw, ih } = t, out = new Float32Array(3 * iw * ih), s = (range === 255 ? 1 : 1 / 255);
    const pm = mode === 'wrap' ? 'wrap' : 'reflect';
    const xs = new Int32Array(iw);
    for (let x = 0; x < iw; x++) xs[x] = NET.padIndex(ix + x, w, pm);
    const plane = iw * ih;
    for (let y = 0; y < ih; y++) {
      const sy = NET.padIndex(iy + y, h, pm), row = sy * w;
      for (let x = 0; x < iw; x++) {
        const si = (row + xs[x]) * 4, o = y * iw + x;
        if (channel !== undefined) { const v = rgba[si + channel] * s; out[o] = v; out[plane + o] = v; out[2 * plane + o] = v; continue; }
        const r = rgba[si] * s, g = rgba[si + 1] * s, b = rgba[si + 2] * s;
        out[o] = bgr ? b : r; out[plane + o] = g; out[2 * plane + o] = bgr ? r : b;
      }
    }
    return out;
  }

  // Collects tile results band by band (one row of tiles plus the blend band
  // in memory) and writes finished rows as 0..255 into out (RGBA, alpha untouched).
  class Blender {
    constructor(plan, w, h, f, out, opts) {
      this.p = plan; this.f = f; this.OW = w * f; this.OH = h * f; this.out = out;
      this.range = (opts && opts.range) === 255 ? 1 : 255; this.bgr = !!(opts && opts.bgr); this.channel = opts ? opts.channel : undefined;
      this.row = -1; this.acc = null; this.accY0 = 0; this.accY1 = 0; this.done = 0;
    }
    startRow(r) {
      const { by, ov } = this.p, f = this.f;
      const y0 = (r > 0 ? by[r] - ov : 0) * f, y1 = (r < this.p.rows - 1 ? by[r + 1] + ov : by[r + 1]) * f;
      const acc = new Float32Array((y1 - y0) * this.OW * 3);
      if (this.acc && this.accY1 > y0) acc.set(this.acc.subarray((y0 - this.accY0) * this.OW * 3, (this.accY1 - this.accY0) * this.OW * 3));
      this.acc = acc; this.accY0 = y0; this.accY1 = y1; this.row = r;
    }
    // t: tile, data: model output CHW [3, ih*f, iw*f]
    add(t, data) {
      if (t.row !== this.row) { if (this.row >= 0) this.finishRow(); this.startRow(t.row); }
      const f = this.f, OW = this.OW, tw = t.iw * f, th = t.ih * f, plane = tw * th, p = this.p, sc = this.range;
      const ox = (t.bx0 - t.ix) * f, oy = (t.by0 - t.iy) * f;
      const X0 = t.bx0 * f, X1 = t.bx1 * f, Y0 = t.by0 * f, Y1 = t.by1 * f;
      const wx = new Float32Array(X1 - X0);
      for (let X = X0; X < X1; X++) wx[X - X0] = axisWeight(X, f, t.x0, t.x1, t.col, p.cols, p.ov);
      for (let Y = Y0; Y < Y1; Y++) {
        const wy = axisWeight(Y, f, t.y0, t.y1, t.row, p.rows, p.ov);
        if (!wy) continue;
        const srow = (oy + Y - Y0) * tw + ox, arow = (Y - this.accY0) * OW;
        for (let X = X0; X < X1; X++) {
          const wgt = wy * wx[X - X0];
          if (!wgt) continue;
          const si = srow + X - X0, ai = (arow + X) * 3;
          const c0 = data[si], c1 = data[plane + si], c2 = data[2 * plane + si];
          this.acc[ai] += wgt * sc * (this.bgr ? c2 : c0);
          this.acc[ai + 1] += wgt * sc * c1;
          this.acc[ai + 2] += wgt * sc * (this.bgr ? c0 : c2);
        }
      }
    }
    // rows that no later tile touches are final
    finishRow() {
      const r = this.row, { by, ov } = this.p, f = this.f;
      const end = r < this.p.rows - 1 ? (by[r + 1] - ov) * f : this.OH;
      const OW = this.OW, out = this.out, ch = this.channel;
      for (let Y = Math.max(this.done, this.accY0); Y < end; Y++) {
        const arow = (Y - this.accY0) * OW;
        for (let X = 0; X < OW; X++) {
          const ai = (arow + X) * 3, o = (Y * OW + X) * 4;
          if (ch !== undefined) { const v = (this.acc[ai] + this.acc[ai + 1] + this.acc[ai + 2]) / 3; out[o + ch] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v); continue; }
          for (let k = 0; k < 3; k++) { const v = this.acc[ai + k]; out[o + k] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }
        }
      }
      this.done = Math.max(this.done, end);
    }
    finish() { if (this.row >= 0) this.finishRow(); this.acc = null; }
  }

  function alphaKind(rgba) {
    let any = false;
    for (let i = 3; i < rgba.length; i += 4) {
      const a = rgba[i];
      if (a === 255) continue;
      if (a !== 0) return 'full';
      any = true;
    }
    return any ? '1bit' : 'none';
  }

  // Bicubic f× of RGBA bytes; wrap: the texture continues across its edges
  // (scaled with a wrapped border of 2 texels, then cut out: exact, no seams).
  function bicubic(src, w, h, f, wrap) {
    if (!wrap) return SC.resize(src, w, h, w * f, h * f, 'bicubic');
    const P = 2, pw = w + 2 * P, ph = h + 2 * P, pad = new Uint8Array(pw * ph * 4);
    for (let y = 0; y < ph; y++) {
      const sy = NET.padIndex(y - P, h, 'wrap');
      for (let x = 0; x < pw; x++) { const si = (sy * w + NET.padIndex(x - P, w, 'wrap')) * 4, o = (y * pw + x) * 4; for (let k = 0; k < 4; k++) pad[o + k] = src[si + k]; }
    }
    const up = SC.resize(pad, pw, ph, pw * f, ph * f, 'bicubic'), OW = w * f, OH = h * f, out = new Uint8Array(OW * OH * 4);
    for (let y = 0; y < OH; y++) out.set(up.subarray(((y + P * f) * pw * f + P * f) * 4, ((y + P * f) * pw * f + P * f + OW) * 4), y * OW * 4);
    return out;
  }

  // Alpha of the result (when the model does not handle it): 'auto' = bicubic,
  // kept hard (threshold) for cut-out alpha; 'orig' = the original alpha scaled.
  function scaleAlpha(src, w, h, f, out, mode, kind, wrap) {
    const OW = w * f, OH = h * f;
    if (kind === 'none') { for (let i = 3; i < out.length; i += 4) out[i] = 255; return; }
    if (mode === 'orig') { const c = SC.copyAlpha(out, OW, OH, src, w, h); for (let i = 3; i < out.length; i += 4) out[i] = c[i]; return; }
    const a = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { const v = src[i * 4 + 3]; a[i * 4] = v; a[i * 4 + 1] = v; a[i * 4 + 2] = v; a[i * 4 + 3] = 255; }
    const up = bicubic(a, w, h, f, wrap);
    const hard = kind === '1bit';
    for (let i = 0; i < OW * OH; i++) { const v = up[i * 4]; out[i * 4 + 3] = hard ? (v >= 128 ? 255 : 0) : v; }
  }

  // Strength: 1 = model result, 0 = bicubic result (only RGB).
  function mixClassic(out, src, w, h, f, strength, wrap) {
    if (strength >= 1) return;
    const cl = bicubic(src, w, h, f, wrap), s = Math.max(0, strength);
    for (let i = 0; i < out.length; i += 4) for (let k = 0; k < 3; k++) out[i + k] = Math.round(cl[i + k] + s * (out[i + k] - cl[i + k]));
  }
  // Unsharp mask (3×3 box), amount 0..1 (RGB only).
  function sharpen(out, w, h, amount, wrap) {
    if (!(amount > 0)) return;
    const src = new Uint8Array(out), m = wrap ? 'wrap' : 'edge';
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        for (let k = 0; k < 3; k++) {
          let s = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = NET.padIndex(y + dy, h, m);
            for (let dx = -1; dx <= 1; dx++) s += src[(yy * w + NET.padIndex(x + dx, w, m)) * 4 + k];
          }
          const v = src[o + k] + amount * (src[o + k] - s / 9);
          out[o + k] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
        }
      }
    }
  }

  // work of the largest convolution of one GPU tile (Windows resets a driver
  // after about 2 s; slow integrated chips stay well below that)
  const GPU_STEP_MACS = 8e9;
  // Memory per worker: a tile is sized so its values fit *Tile; *Run is the
  // hard limit a run may use (upscale-net budgetBackend), set by the runner.
  const MB = 1048576;
  const MEM = { cpuTile: 256 * MB, cpuRun: 512 * MB, gpuTile: 640 * MB, gpuRun: 896 * MB };
  // Tile settings for a model analysis (upscale-net analyze) and backend.
  function tileOptions(info, backend, maxBuffer) {
    const ctx = Math.max(6, Math.min(16, info.receptive || 16)), overlap = 8, align = info.align || 1;
    const bpp = Math.max(1, info.bytesPerPixel || 0);
    let side;
    if (backend === 'webgpu') {
      const byPeak = Math.sqrt(MEM.gpuTile / bpp);
      const byBuf = Math.sqrt((maxBuffer || 128 * MB) / Math.max(1, info.maxTensorPerPixel));
      // the largest convolution of a tile stays a short GPU step (no driver reset)
      const byWork = Math.sqrt(GPU_STEP_MACS / Math.max(1, info.maxConvPerPixel || info.macsPerPixel));
      side = Math.floor(Math.min(384, byPeak, byBuf, byWork) - 2 * ctx - 16);
    } else {
      // CPU: about 30 GMAC per tile at most (a tile stays cancellable and progress
      // moves) and its values within the memory of one worker
      side = Math.floor(Math.min(Math.min(128, Math.sqrt(3e10 / Math.max(1, info.macsPerPixel))) - 2 * ctx, Math.sqrt(MEM.cpuTile / bpp) - 2 * ctx - 2 * overlap));
    }
    // never larger than the largest tile the model was measured at (upscale-net
    // analyze): the model input (core, blend bands and context, rounded up to
    // the alignment) stays within it, also when the 32 texel floor would not
    const measured = Number.isFinite(info.maxTile) && info.maxTile > 0 ? Math.min(NET.LIMITS.maxTile, info.maxTile) : NET.LIMITS.maxTile;
    const most = Math.floor(measured / align) * align - 2 * ctx - 2 * overlap;
    side = Math.min(Math.max(32, Math.min(side, most)), Math.max(1, most));
    return { tile: side, overlap, ctx, align };
  }
  // The hard memory limit for one run of a tile on this backend: the largest
  // tile's values (as measured) with room to spare, never above MEM.*Run.
  function runBytes(info, backend, maxBuffer) {
    const o = tileOptions(info, backend, maxBuffer), al = o.align;
    const side = Math.ceil((o.tile + 2 * o.overlap + 2 * o.ctx) / al) * al;
    const est = Math.max(1, info.bytesPerPixel || 0) * side * side + 2 * 3 * 4 * side * side;
    return backend === 'webgpu' ? MEM.gpuRun : Math.min(MEM.cpuRun, Math.max(64 * MB, Math.ceil(2 * est)));
  }

  const api = { GPU_STEP_MACS, MEM, runBytes, bicubic, cuts, planTiles, axisWeight, extract, Blender, alphaKind, scaleAlpha, mixClassic, sharpen, tileOptions };
  if (NODE) module.exports = api;
  else globalThis.SBTS.upTile = api;
})();
