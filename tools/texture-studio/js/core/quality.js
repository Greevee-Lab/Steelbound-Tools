// SPDX-License-Identifier: GPL-3.0-or-later
// quality.js - quality checks for replacement textures, no AI: compares an
// upscaled result with its original (size factor, colour/brightness shift,
// alpha shape, halos from over-sharpening), checks the DDS format against the
// alpha kind, measures and fixes wrap-around seams, and builds previews (3x3
// tiling, mip levels, BC compression). Straight RGBA8 in and out.
// Browser: load after scale.js, dds.js and bc.js (registers SBTS.quality).
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : (globalThis.SBTS = globalThis.SBTS || {});
  // Resolved on first use, so the script order only matters at call time.
  const SC = () => (NODE ? require('./scale.js') : NS.scale);
  const DDS = () => (NODE ? require('./dds.js') : NS.dds);
  const BC = () => (NODE ? require('./bc.js') : NS.bc);

  // Thresholds (yellow = worth a look, red = very likely wrong).
  const T = {
    COLOR_YELLOW: 6, COLOR_RED: 16,        // |mean shift| of R/G/B or luma, 0..255 levels
    HIST_YELLOW: 0.25, HIST_RED: 0.5,      // L1 distance of 32-bin luma histograms, 0..2,
    FLAT_RANGE: 24, FLAT_MIN_PX: 16, FLAT_MIN_SHARE: 0.05, // ... over locally flat pixels only
    ALPHA_DIFF_YELLOW: 12,                 // mean |alpha difference|, 0..255
    IOU_YELLOW: 0.97, IOU_RED: 0.9,        // IoU of the alpha >= 128 masks
    EDGE_LOSS_YELLOW: 0.5, EDGE_MIN_PX: 16, // share of soft alpha edge pixels that became hard
    HALO_TOL: 16, HALO_REL: 0.12,          // luma tolerance around the local original range: TOL + REL * range
    HALO_YELLOW: 0.02, HALO_RED: 0.08,     // share of pixels outside that range
    SEAM_YELLOW: 1.4, SEAM_RED: 2.0,       // seam score (1 = seamless)
  };
  const RANK = { green: 0, yellow: 1, red: 2 };
  const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);
  const lum = (r, g, b) => r * 0.299 + g * 0.587 + b * 0.114;
  const clamp8 = (v) => (v < 0 ? 0 : (v > 255 ? 255 : Math.round(v)));
  const issue = (level, code, text) => ({ level, code, text });
  const signed = (v) => (v >= 0 ? '+' : '') + Math.round(v);

  // Alpha-weighted box filter to any smaller (or equal) size, like
  // share.js fitInto: transparent pixels do not darken the colour.
  function boxDown(src, sw, sh, dw, dh) {
    const out = new Uint8Array(dw * dh * 4);
    for (let y = 0; y < dh; y++) {
      const y0 = Math.floor(y * sh / dh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sh / dh));
      for (let x = 0; x < dw; x++) {
        const x0 = Math.floor(x * sw / dw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sw / dw));
        let r = 0, g = 0, b = 0, a = 0, rr = 0, gg = 0, bb = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let o = (yy * sw + x0) * 4, e = (yy * sw + x1) * 4; o < e; o += 4) {
            const al = src[o + 3];
            r += src[o] * al; g += src[o + 1] * al; b += src[o + 2] * al; a += al;
            rr += src[o]; gg += src[o + 1]; bb += src[o + 2]; n++;
          }
        }
        const o = (y * dw + x) * 4;
        if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
        else { out[o] = Math.round(rr / n); out[o + 1] = Math.round(gg / n); out[o + 2] = Math.round(bb / n); }
        out[o + 3] = Math.round(a / n);
      }
    }
    return out;
  }

  function hasTransparency(img) {
    for (let i = 3; i < img.length; i += 4) if (img[i] !== 255) return true;
    return false;
  }

  // 32-bin luma histogram with linear (soft) binning, so a 1-level shift does
  // not jump a whole bin. Weighted; normalised to sum 1.
  function addHist(hist, l, wt) {
    const p = (l < 0 ? 0 : (l > 255 ? 255 : l)) / 8 - 0.5, b = Math.floor(p), f = p - b;
    if (b >= 0) hist[b] += wt * (1 - f); else hist[0] += wt * (1 - f);
    if (b + 1 <= 31) hist[b + 1] += wt * f; else hist[31] += wt * f;
  }

  // 1 where the original is locally flat (5x5 luma range <= FLAT_RANGE):
  // there any decent upscale keeps the value, so blur or sharpness of edges
  // does not count as a contrast change.
  function flatMask(orig, ow, oh) {
    const l = new Float32Array(ow * oh), m = new Uint8Array(ow * oh);
    for (let i = 0; i < ow * oh; i++) l[i] = lum(orig[i * 4], orig[i * 4 + 1], orig[i * 4 + 2]);
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        let mn = 255, mx = 0;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(oh - 1, y + 2); yy++) {
          for (let xx = Math.max(0, x - 2); xx <= Math.min(ow - 1, x + 2); xx++) {
            const v = l[yy * ow + xx]; if (v < mn) mn = v; if (v > mx) mx = v;
          }
        }
        m[y * ow + x] = mx - mn <= T.FLAT_RANGE ? 1 : 0;
      }
    }
    return m;
  }

  function histL1(ha, hb) {
    let sa = 0, sb = 0, d = 0;
    for (let k = 0; k < 32; k++) { sa += ha[k]; sb += hb[k]; }
    for (let k = 0; k < 32; k++) d += Math.abs((sa ? ha[k] / sa : 0) - (sb ? hb[k] / sb : 0));
    return d;
  }

  // Colour, histogram and alpha metrics of the downscaled result vs. orig.
  function colorAlpha(orig, down, n, flat) {
    let ws = 0, wsO = 0, hw = 0, hwO = 0;
    const mo = [0, 0, 0], md = [0, 0, 0], moO = [0, 0, 0], mdO = [0, 0, 0];
    const ho = new Float64Array(32), hd = new Float64Array(32), hoO = new Float64Array(32), hdO = new Float64Array(32);
    let aDiff = 0, inter = 0, uni = 0, soft = 0, lost = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4, ao = orig[o + 3], ad = down[o + 3];
      const wt = ao * ad / 65025, wo = ao / 255; // both visible / original visible
      for (let c = 0; c < 3; c++) { mo[c] += orig[o + c] * wt; md[c] += down[o + c] * wt; moO[c] += orig[o + c] * wo; mdO[c] += down[o + c] * wo; }
      ws += wt; wsO += wo;
      aDiff += Math.abs(ao - ad);
      const mO = ao >= 128, mD = ad >= 128;
      if (mO && mD) inter++;
      if (mO || mD) uni++;
      if (ao >= 8 && ao <= 247) { soft++; if (ad <= 3 || ad >= 252) lost++; }
    }
    // Too little common visible area (alpha lost/changed): fall back to the original's alpha.
    const common = ws >= 1;
    const W = common ? ws : wsO, A = common ? mo : moO, B = common ? md : mdO;
    const d = [0, 0, 0];
    if (W > 0) for (let c = 0; c < 3; c++) d[c] = (B[c] - A[c]) / W;
    // Histogram shape on flat pixels, mean luma shift removed (that is 'color').
    const dl = lum(d[0], d[1], d[2]);
    for (let i = 0; i < n; i++) {
      if (!flat[i]) continue;
      const o = i * 4, ao = orig[o + 3], ad = down[o + 3];
      const wt = ao * ad / 65025, wo = ao / 255;
      const lo = lum(orig[o], orig[o + 1], orig[o + 2]), ld = lum(down[o], down[o + 1], down[o + 2]) - dl;
      if (wt) { addHist(ho, lo, wt); addHist(hd, ld, wt); hw += wt; }
      if (wo) { addHist(hoO, lo, wo); addHist(hdO, ld, wo); hwO += wo; }
    }
    const hW = common ? hw : hwO, minFlat = Math.max(T.FLAT_MIN_PX, T.FLAT_MIN_SHARE * n);
    return {
      d, histDist: hW >= minFlat ? (common ? histL1(ho, hd) : histL1(hoO, hdO)) : null,
      alphaDiff: aDiff / n, alphaIoU: uni ? inter / uni : 1,
      edgeLoss: soft >= T.EDGE_MIN_PX ? lost / soft : 0,
    };
  }

  // Share of result pixels whose luma lies more than HALO_TOL outside the
  // min..max luma of the original texels that feed them (the 4x4 bicubic
  // support around the mapped position). A smooth upscale stays inside that
  // range; sharpening halos and ringing go beyond it.
  // shift: mean luma shift of img (taken out first, so a plain colour or
  // brightness change is reported as such, not as halos)
  function haloShare(orig, ow, oh, img, w, h, shift) {
    const sh = shift || 0;
    const W1 = ow + 1, H1 = oh + 1, BIG = 1e9;
    const lo = new Float32Array(ow * oh);
    for (let i = 0; i < ow * oh; i++) lo[i] = orig[i * 4 + 3] >= 16 ? lum(orig[i * 4], orig[i * 4 + 1], orig[i * 4 + 2]) : -1;
    // window [b-1, b+2] for b = -1 .. n-1, stored at b+1
    const rmin = new Float32Array(oh * W1), rmax = new Float32Array(oh * W1);
    for (let y = 0; y < oh; y++) {
      for (let b = -1; b < ow; b++) {
        let mn = BIG, mx = -BIG;
        for (let x = Math.max(0, b - 1); x <= Math.min(ow - 1, b + 2); x++) {
          const v = lo[y * ow + x];
          if (v >= 0) { if (v < mn) mn = v; if (v > mx) mx = v; }
        }
        rmin[y * W1 + b + 1] = mn; rmax[y * W1 + b + 1] = mx;
      }
    }
    const wmin = new Float32Array(H1 * W1), wmax = new Float32Array(H1 * W1);
    for (let b = -1; b < oh; b++) {
      for (let x = 0; x < W1; x++) {
        let mn = BIG, mx = -BIG;
        for (let y = Math.max(0, b - 1); y <= Math.min(oh - 1, b + 2); y++) {
          const a = rmin[y * W1 + x], c = rmax[y * W1 + x];
          if (a < mn) mn = a; if (c > mx) mx = c;
        }
        wmin[(b + 1) * W1 + x] = mn; wmax[(b + 1) * W1 + x] = mx;
      }
    }
    const bx = new Int32Array(w);
    for (let x = 0; x < w; x++) bx[x] = Math.min(ow - 1, Math.max(-1, Math.floor((x + 0.5) * ow / w - 0.5))) + 1;
    let count = 0, over = 0;
    const t = T.HALO_TOL, rel = T.HALO_REL;
    for (let y = 0; y < h; y++) {
      const by = Math.min(oh - 1, Math.max(-1, Math.floor((y + 0.5) * oh / h - 0.5))) + 1;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (img[o + 3] < 128) continue;
        const k = by * W1 + bx[x], mn = wmin[k], mx = wmax[k];
        if (mn > mx) continue;
        count++;
        const l = lum(img[o], img[o + 1], img[o + 2]) - sh;
        const tol = t + rel * (mx - mn);
        if (l < mn - tol || l > mx + tol) over++;
      }
    }
    return count ? over / count : 0;
  }

  function colorText(d, maxShift, luma) {
    const words = [];
    if (Math.abs(luma) >= T.COLOR_YELLOW) words.push(luma > 0 ? 'brighter' : 'darker');
    const warm = d[0] - d[2];
    if (Math.abs(warm) >= T.COLOR_YELLOW) words.push(warm > 0 ? 'warmer' : 'cooler');
    else if (Math.abs(d[1] - (d[0] + d[2]) / 2) >= T.COLOR_YELLOW) words.push(d[1] > (d[0] + d[2]) / 2 ? 'greener' : 'more magenta');
    return 'Colours are up to ' + Math.round(maxShift) + ' levels off the original' + (words.length ? ' (' + words.join(', ') + ')' : '') +
      ': R ' + signed(d[0]) + ', G ' + signed(d[1]) + ', B ' + signed(d[2]) + '. Check colour/levels settings of the upscaler.';
  }

  // Compare an upscaled result (img, w x h) with its original (ow x oh).
  // opts: { factors: [2, 4] } accepted integer factors.
  function compare(orig, ow, oh, img, w, h, opts) {
    const o = opts || {};
    const okFactors = o.factors || [2, 4];
    const issues = [];
    const f = w / ow;
    const factorOk = Number.isInteger(f) && f >= 1 && h === oh * f;
    if (!factorOk) {
      const sameAspect = Math.abs(w * oh - h * ow) <= Math.max(ow, oh); // within ~1 px
      issues.push(issue(sameAspect ? 'yellow' : 'red', 'factor', sameAspect
        ? 'Size ' + w + 'x' + h + ' is not an exact multiple of ' + ow + 'x' + oh + ' – resize to exactly 2x or 4x.'
        : 'Aspect ratio differs: ' + w + 'x' + h + ' vs. original ' + ow + 'x' + oh + ' – the texture will be stretched.'));
    } else if (okFactors.indexOf(f) < 0) {
      issues.push(issue('yellow', 'factor', 'Scaled ' + f + 'x – 2x or 4x is expected.'));
    }

    const down = (w === ow && h === oh) ? img : boxDown(img, w, h, ow, oh);
    const n = ow * oh;
    const m = colorAlpha(orig, down, n, flatMask(orig, ow, oh));
    const colorShift = Math.max(Math.abs(m.d[0]), Math.abs(m.d[1]), Math.abs(m.d[2]));
    const lumaShift = lum(m.d[0], m.d[1], m.d[2]);
    if (colorShift > T.COLOR_YELLOW) issues.push(issue(colorShift > T.COLOR_RED ? 'red' : 'yellow', 'color', colorText(m.d, colorShift, lumaShift)));
    if (m.histDist !== null && m.histDist > T.HIST_YELLOW) {
      issues.push(issue(m.histDist > T.HIST_RED ? 'red' : 'yellow', 'contrast',
        'Brightness distribution differs from the original (contrast or gamma changed) – check contrast/gamma settings.'));
    }

    const alphaO = hasTransparency(orig), alphaI = hasTransparency(img);
    const res = {
      factorOk, factor: factorOk ? f : w / ow, colorShift, lumaShift, histDist: m.histDist,
      alphaDiff: null, alphaIoU: null, edgeLoss: null, halo: 0, issues, level: 'green',
    };
    if (alphaO || alphaI) {
      res.alphaDiff = m.alphaDiff; res.alphaIoU = m.alphaIoU; res.edgeLoss = m.edgeLoss;
      if (alphaO && !alphaI) {
        issues.push(issue('red', 'alpha_lost', 'The original has transparency but the result is fully opaque – keep the alpha channel (or copy it from the original).'));
      } else {
        if (m.alphaIoU < T.IOU_YELLOW || m.alphaDiff > T.ALPHA_DIFF_YELLOW) {
          issues.push(issue(m.alphaIoU < T.IOU_RED ? 'red' : 'yellow', 'alpha_shape',
            'Transparent area changed shape (overlap ' + Math.round(m.alphaIoU * 100) + '%, mean alpha difference ' + Math.round(m.alphaDiff) +
            ') – keep the original alpha or upscale it separately.'));
        }
        if (m.edgeLoss > T.EDGE_LOSS_YELLOW) {
          issues.push(issue('yellow', 'alpha_edge', 'Soft alpha edges became hard (' + Math.round(m.edgeLoss * 100) + '% of edge pixels) – use a smooth alpha upscale.'));
        }
      }
    }

    res.halo = haloShare(orig, ow, oh, img, w, h, lumaShift);
    if (res.halo > T.HALO_YELLOW) {
      issues.push(issue(res.halo > T.HALO_RED ? 'red' : 'yellow', 'halo',
        'Bright/dark rims along edges (' + (res.halo * 100).toFixed(1) + '% of pixels overshoot the original) – reduce sharpening.'));
    }
    for (const it of issues) res.level = worst(res.level, it.level);
    return res;
  }

  // DDS format vs. alpha kind ('none' | '1bit' | 'full' from png.js alphaKind).
  function formatIssue(fmt, alphaKind) {
    if (fmt === 'BC1' && alphaKind === 'full') {
      return issue('red', 'bc1_soft', 'BC1 keeps only on/off transparency – soft alpha edges are lost. Use BC3.');
    }
    return null;
  }

  // Wrap-around discontinuity: mean |last - first| column (row) divided by
  // the mean |difference| of adjacent columns (rows) inside. ~1 = seamless.
  function seamScore(img, w, h) {
    const EPS = 0.5;
    let sx = 0, ix = 0, sy = 0, iy = 0;
    for (let y = 0; y < h; y++) {
      const r = y * w * 4;
      for (let c = 0; c < 4; c++) sx += Math.abs(img[r + (w - 1) * 4 + c] - img[r + c]);
      for (let i = r, e = r + (w - 1) * 4; i < e; i++) ix += Math.abs(img[i + 4] - img[i]);
    }
    const stride = w * 4, last = (h - 1) * stride;
    for (let i = 0; i < stride; i++) sy += Math.abs(img[last + i] - img[i]);
    for (let i = 0; i < last; i++) iy += Math.abs(img[i + stride] - img[i]);
    const x = w > 1 ? (sx / (h * 4) + EPS) / (ix / (h * (w - 1) * 4) + EPS) : 1;
    const yv = h > 1 ? (sy / (w * 4) + EPS) / (iy / ((h - 1) * w * 4) + EPS) : 1;
    return { x, y: yv, max: Math.max(x, yv) };
  }
  function seamLevel(score) {
    const s = typeof score === 'object' && score ? score.max : score;
    return s > T.SEAM_RED ? 'red' : (s > T.SEAM_YELLOW ? 'yellow' : 'green');
  }

  // 3x3 repetition for a tiling preview; long side reduced to <= maxSide.
  function tile3x3(img, w, h, maxSide) {
    let tw = w, th = h, t = img;
    if (maxSide && 3 * Math.max(w, h) > maxSide) {
      const s = maxSide / (3 * Math.max(w, h));
      tw = Math.max(1, Math.floor(w * s)); th = Math.max(1, Math.floor(h * s));
      t = boxDown(img, w, h, tw, th);
    }
    const W = tw * 3, H = th * 3, out = new Uint8Array(W * H * 4), rb = tw * 4;
    for (let y = 0; y < H; y++) {
      const src = t.subarray((y % th) * rb, (y % th + 1) * rb);
      for (let k = 0; k < 3; k++) out.set(src, (y * W + k * tw) * 4);
    }
    return { data: out, w: W, h: H };
  }

  // Upscale a tiling texture so the result tiles too: pad by wrap-around
  // content, upscale, crop the centre.
  function seamlessWrap(orig, ow, oh, factor, method) {
    const p = 4, pw = ow + 2 * p, ph = oh + 2 * p;
    const pad = new Uint8Array(pw * ph * 4);
    for (let y = 0; y < ph; y++) {
      const sy = ((y - p) % oh + oh) % oh;
      for (let x = 0; x < pw; x++) {
        const sx = ((x - p) % ow + ow) % ow, s = (sy * ow + sx) * 4, d = (y * pw + x) * 4;
        pad[d] = orig[s]; pad[d + 1] = orig[s + 1]; pad[d + 2] = orig[s + 2]; pad[d + 3] = orig[s + 3];
      }
    }
    const up = SC().upscale(pad, pw, ph, factor, method);
    const UW = pw * factor, nw = ow * factor, nh = oh * factor, off = p * factor;
    const out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) out.set(up.subarray(((y + off) * UW + off) * 4, ((y + off) * UW + off + nw) * 4), y * nw * 4);
    return out;
  }

  // Remove the wrap-around jump of any image: per row (then per column) the
  // jump across the seam minus the expected gradient is spread linearly over
  // `band` pixels on both sides (half each). Pixels beyond the band stay.
  function seamlessBlend(img, w, h, band) {
    const B = band === undefined ? Math.max(4, Math.round(Math.min(w, h) / 16)) : Math.max(1, Math.round(band));
    const f = new Float32Array(img.length);
    for (let i = 0; i < img.length; i++) f[i] = img[i];
    const fix = (base, n, step, bnd) => { // one line of n samples, stride step
      if (n < 3 || bnd < 1) return;
      const first = base, last = base + (n - 1) * step;
      const jump = f[first] - f[last];
      const grad = ((f[first + step] - f[first]) + (f[last] - f[last - step])) / 2;
      const e = (jump - grad) / 2;
      if (e === 0) return;
      for (let k = 0; k < bnd; k++) {
        const r = e * (bnd - k) / bnd;
        f[last - k * step] += r; f[first + k * step] -= r;
      }
    };
    const bx = Math.min(B, w >> 1), by = Math.min(B, h >> 1);
    for (let y = 0; y < h; y++) for (let c = 0; c < 4; c++) fix(y * w * 4 + c, w, 4, bx);
    for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) fix(x * 4 + c, h, w * 4, by);
    const out = new Uint8Array(img.length);
    for (let i = 0; i < f.length; i++) out[i] = clamp8(f[i]);
    return out;
  }

  // Mip levels 0..levels-1 ("how it looks from a distance").
  function mipPreview(img, w, h, levels) {
    const n = levels === undefined ? 4 : levels;
    if (!(n > 0)) return [];
    // Same filter as the exported DDS mip chain (alpha-weighted 2x2 box).
    return DDS().mipChain(img, w, h).slice(0, n).map((l, i) => ({ data: l.data, w: l.w, h: l.h, level: i }));
  }

  // What the game shows after block compression.
  function compressPreview(img, w, h, fmt) {
    if (fmt !== 'BC1' && fmt !== 'BC3') return new Uint8Array(img);
    const bc = BC();
    return bc.decode(bc.encode(img, w, h, fmt), w, h, fmt);
  }

  // items: [{hash, category, results: [{slot, compare, fmt, alphaKind}]}]
  // -> { rows: [{hash, category, slot, level, issues}] red first, totals }.
  function packReport(items) {
    const rows = [];
    for (const it of items || []) {
      for (const r of it.results || []) {
        const cmp = r.compare || r.result || {};
        const list = (cmp.issues || []).slice();
        const fi = formatIssue(r.fmt, r.alphaKind);
        if (fi) list.push(fi);
        let level = cmp.level || 'green';
        for (const x of list) level = worst(level, x.level);
        rows.push({ hash: it.hash, category: it.category, slot: r.slot, level, issues: list });
      }
    }
    rows.sort((a, b) => (RANK[b.level] - RANK[a.level]) || String(a.hash).localeCompare(String(b.hash)) ||
      String(a.slot === undefined ? '' : a.slot).localeCompare(String(b.slot === undefined ? '' : b.slot)));
    const totals = { red: 0, yellow: 0, green: 0 };
    for (const r of rows) totals[r.level]++;
    return { rows, totals };
  }

  const api = {
    THRESHOLDS: T, compare, formatIssue, seamScore, seamLevel, tile3x3, seamlessWrap, seamlessBlend,
    mipPreview, compressPreview, packReport, boxDown,
  };
  if (NODE) module.exports = api;
  else NS.quality = api;
})();
