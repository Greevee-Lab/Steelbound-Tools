// SPDX-License-Identifier: GPL-3.0-or-later
// Crisp text/HUD helpers: "Keep text crisp" upscale and "Smooth alpha edges".
// Synthetic patterns only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/core/scale.js');
const BC = require('../js/core/bc.js');
const { pattern } = require('./synthetic.js');

const DARK = [20, 30, 40], BRIGHT = [240, 230, 200], INK = [230, 180, 40];

// Slanted edge (x = 0.4 * y + 6): bright left, dark right, opaque. With
// alpha: INK opaque on the left, transparent black on the right.
function slant(w, h, alpha) {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const on = x + 0.5 < 0.4 * (y + 0.5) + 6, o = (y * w + x) * 4;
      const c = alpha ? (on ? INK : [0, 0, 0]) : (on ? BRIGHT : DARK);
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = alpha ? (on ? 255 : 0) : 255;
    }
  }
  return d;
}
function disc(w, h, r) {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2, dy = y + 0.5 - h / 2, on = dx * dx + dy * dy < r * r, o = (y * w + x) * 4;
      if (on) { d[o] = INK[0]; d[o + 1] = INK[1]; d[o + 2] = INK[2]; d[o + 3] = 255; }
    }
  }
  return d;
}
const lum = (d, i) => d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
// Two neighbouring source texels per output index (as in the scaler).
function nb(n, f, o) {
  const b = Math.floor((o + 0.5) / f - 0.5);
  return [Math.min(n - 1, Math.max(0, b)), Math.min(n - 1, Math.max(0, b + 1))];
}

// Per row: sub-pixel x where the value crosses the middle (bright -> dark),
// plus the number of pixels strictly between 5 % and 95 % of the step.
function rows(img, w, h, val, lo, hi, y0, y1) {
  const out = [];
  for (let y = y0; y < y1; y++) {
    let cross = null, mid = 0;
    const mv = (lo + hi) / 2;
    for (let x = 0; x < w; x++) {
      const v = val(img, y * w + x), t = (v - lo) / (hi - lo);
      if (t > 0.05 && t < 0.95) mid++;
      if (cross === null && x > 0) {
        const p = val(img, y * w + x - 1);
        if (p >= mv && v < mv) cross = x - 1 + (p - mv) / (p - v);
      }
    }
    out.push({ cross, mid });
  }
  return out;
}
function stairs(r) {
  let steps = 0, maxJump = 0;
  for (let i = 1; i < r.length; i++) {
    const j = Math.abs(r[i].cross - r[i - 1].cross);
    if (j >= 2) steps++; // a stair step: jump of at least half a source texel (4x)
    maxJump = Math.max(maxJump, j);
  }
  return { steps, maxJump, width: r.reduce((s, x) => s + x.mid, 0) / r.length };
}

test('crisp: flat images and flat 2x2 areas stay exact', () => {
  const flat = new Uint8Array(6 * 5 * 4).fill(77);
  for (const f of [2, 4]) assert.ok(S.upscale(flat, 6, 5, f, 'crisp').every((v) => v === 77), 'flat ' + f);
  for (const [img, w, h] of [[slant(24, 24, false), 24, 24], [pattern('checker', 32, 32, 1), 32, 32], [slant(24, 24, true), 24, 24]]) {
    const f = 4, out = S.crispUpscale(img, w, h, f), nw = w * f;
    let flatN = 0;
    for (let oy = 0; oy < h * f; oy++) {
      const [ya, yb] = nb(h, f, oy);
      for (let ox = 0; ox < nw; ox++) {
        const [xa, xb] = nb(w, f, ox), q = [ya * w + xa, ya * w + xb, yb * w + xa, yb * w + xb];
        if (!q.every((i) => img.subarray(i * 4, i * 4 + 4).every((v, c) => v === img[q[0] * 4 + c]))) continue;
        flatN++;
        const o = (oy * nw + ox) * 4;
        if (img[q[0] * 4 + 3] === 0) assert.equal(out[o + 3], 0, 'transparent stays transparent');
        else for (let c = 0; c < 4; c++) assert.equal(out[o + c], img[q[0] * 4 + c], 'flat at ' + ox + ',' + oy);
      }
    }
    assert.ok(flatN > nw * h, 'enough flat pixels checked');
  }
});

test('crisp: output stays inside the local 2x2 range (no halo, no overshoot)', () => {
  const cases = [['noise', 16, 12], ['rings', 24, 24], ['checker', 20, 20], ['gradient', 16, 16], ['text', 32, 24]];
  for (const [kind, w, h] of cases) {
    const img = pattern(kind, w, h, 5), bl = S.bleed(img, w, h, 4);
    for (const f of [2, 4]) {
      const out = S.crispUpscale(img, w, h, f), nw = w * f;
      for (let oy = 0; oy < h * f; oy++) {
        const [ya, yb] = nb(h, f, oy);
        for (let ox = 0; ox < nw; ox++) {
          const [xa, xb] = nb(w, f, ox), q = [ya * w + xa, ya * w + xb, yb * w + xa, yb * w + xb], o = (oy * nw + ox) * 4;
          for (let c = 0; c < 4; c++) {
            const vs = q.map((i) => bl[i * 4 + c]);
            const mn = Math.round(Math.min(...vs)), mx = Math.round(Math.max(...vs));
            assert.ok(out[o + c] >= mn && out[o + c] <= mx, kind + ' x' + f + ' at ' + ox + ',' + oy + ' ch ' + c + ': ' + out[o + c] + ' not in ' + mn + '..' + mx);
          }
        }
      }
    }
  }
});

test('crisp: slanted glyph edge has fewer stairs than nearest and a narrower edge than bicubic', () => {
  const w = 24, h = 24, f = 4, img = slant(w, h, false), nw = w * f;
  const lo = Math.min(lum(img, 0), lum(img, w - 1)), hi = Math.max(lum(img, 0), lum(img, w - 1));
  const meas = (m) => stairs(rows(S.upscale(img, w, h, f, m), nw, h * f, lum, lo, hi, 8, h * f - 8));
  const crisp = meas('crisp'), near = meas('nearest'), bic = meas('bicubic');
  assert.ok(near.steps >= 5 && near.maxJump >= 3.5, 'nearest is a staircase ' + JSON.stringify(near));
  assert.ok(crisp.steps < near.steps && crisp.steps <= 1, 'fewer stair steps ' + JSON.stringify({ crisp, near }));
  assert.ok(crisp.maxJump <= 2, 'smooth contour ' + JSON.stringify(crisp));
  assert.ok(crisp.width <= 2, 'edge width <= 2 px ' + JSON.stringify(crisp));
  assert.ok(bic.width >= 3 && bic.width > crisp.width + 1, 'bicubic is wider ' + JSON.stringify({ crisp, bic }));
  // the same for the alpha edge of a cut-out glyph
  const ga = slant(w, h, true), av = (d, i) => d[i * 4 + 3];
  const ma = (m) => stairs(rows(S.upscale(ga, w, h, f, m), nw, h * f, av, 0, 255, 8, h * f - 8));
  const ca = ma('crisp'), na = ma('nearest'), ba = ma('bicubic');
  assert.ok(ca.steps < na.steps && ca.maxJump <= 2 && ca.width <= 2, 'alpha edge ' + JSON.stringify({ ca, na }));
  assert.ok(ba.width > ca.width + 1, 'bicubic alpha edge is wider ' + JSON.stringify({ ca, ba }));
});

test('crisp: semi-transparent edge pixels carry the glyph colour (no dark fringe)', () => {
  const w = 24, h = 24, out = S.upscale(slant(w, h, true), w, h, 4, 'crisp');
  let semi = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    if (out[i + 3] < 255) semi++;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(out[i + c] - INK[c]) <= 1, 'colour at ' + i / 4);
  }
  assert.ok(semi > 0, 'soft alpha edge exists');
});

test('crisp: 512x512 -> 2048x2048 in a few seconds', () => {
  const img = pattern('text', 512, 512, 3), t = Date.now();
  const out = S.upscale(img, 512, 512, 4, 'crisp');
  const ms = Date.now() - t;
  assert.equal(out.length, 2048 * 2048 * 4);
  assert.ok(ms < 8000, 'took ' + ms + ' ms');
});

function nearEdge(a, w, h, x, y, r) {
  const v = a(x, y);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy));
    if (a(xx, yy) !== v) return true;
  }
  return false;
}

test('smoothAlpha: flat areas unchanged, soft edge, mask kept, edge colour, BC3 keeps it and BC1 not', () => {
  const cases = [[disc(32, 32, 9.3), 32, 32], [pattern('text', 32, 24, 1), 32, 24]];
  for (const [img, w, h] of cases) {
    const out = S.smoothAlpha(img, w, h, 1);
    const aIn = (x, y) => img[(y * w + x) * 4 + 3];
    let semi = 0, inter = 0, uni = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, a = out[i + 3];
        if (!nearEdge(aIn, w, h, x, y, 3)) {
          assert.equal(a, img[i + 3], 'flat alpha at ' + x + ',' + y);
          if (a > 0) for (let c = 0; c < 3; c++) assert.equal(out[i + c], img[i + c], 'flat colour');
        } else if (a > 0 && a < 255) {
          semi++;
          assert.ok(nearEdge(aIn, w, h, x, y, 1), 'soft alpha only next to the edge');
        }
        const mi = img[i + 3] >= 128, mo = a >= 128;
        if (mi && mo) inter++;
        if (mi || mo) uni++;
      }
    }
    assert.ok(semi > 0, 'edge texels get intermediate alpha');
    assert.ok(inter / uni > 0.97, 'threshold-0.5 mask kept, IoU ' + (inter / uni).toFixed(3));
  }
  // coloured glyph on transparent black: no dark fringe in the soft edge
  const g = disc(32, 32, 9.3), sm = S.smoothAlpha(g, 32, 32, 1);
  for (let i = 0; i < sm.length; i += 4) {
    if (sm[i + 3] === 0) continue;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(sm[i + c] - INK[c]) <= 1, 'edge colour at ' + i / 4);
  }
  // radius 2 gives a wider soft edge than radius 1
  const cnt = (d) => { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0 && d[i] < 255) n++; return n; };
  assert.ok(cnt(S.smoothAlpha(g, 32, 32, 2)) > cnt(sm), 'radius 2 is wider');
  // BC3 keeps the intermediate alpha, BC1 has only 0/255
  const rt = (fmt) => BC.decode(BC.encode(sm, 32, 32, fmt), 32, 32, fmt);
  assert.ok(cnt(rt('BC3')) > 0, 'BC3 keeps soft alpha');
  assert.equal(cnt(rt('BC1')), 0, 'BC1 only hard alpha');
});

// Grey disc with 1-bit alpha and anti-aliasing baked into the colour against
// black (dark opaque rim texels), like console menu fonts. outline = a
// deliberate near-black 1-px outline instead.
function aaDisc(n, r, outline) {
  const ss = 8, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let cov = 0, inner = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const dx = x + (sx + 0.5) / ss - n / 2, dy = y + (sy + 0.5) / ss - n / 2, dd = Math.hypot(dx, dy);
          if (dd < r) cov++;
          if (dd < r - 1) inner++;
        }
      }
      cov /= ss * ss; inner /= ss * ss;
      if (cov <= 0.15) continue;
      const v = outline ? (inner > 0.5 ? 200 : 12) : Math.round(200 * cov), o = (y * n + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
    }
  }
  return d;
}
const overBg = (d, i, bg) => { const a = d[i * 4 + 3] / 255; return lum(d, i) * a + bg * (1 - a); };

test('baked glyph anti-aliasing: detection, same look on black, no dark fringe', () => {
  const n = 32, g = aaDisc(n, 10, false), o = aaDisc(n, 10, true);
  assert.equal(S.isBlackAAGlyph(g, n, n), true, 'baked AA detected');
  assert.equal(S.isBlackAAGlyph(o, n, n), false, 'deliberate outline kept');
  assert.equal(S.isBlackAAGlyph(disc(n, n, 9.3), n, n), false, 'coloured glyph without dark rim');
  const c = S.glyphCoverage(g, n, n);
  let semi = 0;
  for (let i = 0; i < n * n; i++) {
    assert.ok(Math.abs(overBg(c, i, 0) - overBg(g, i, 0)) <= 2, 'same on black at ' + i);
    if (c[i * 4 + 3] > 0 && c[i * 4 + 3] < 255) semi++;
  }
  assert.ok(semi > 20, 'rim became partial coverage');
  const f = 4, nn = n * f, bg = 128;
  const dark = (d) => { let k = 0; for (let i = 0; i < nn * nn; i++) if (overBg(d, i, bg) < bg - 24) k++; return k; };
  const old = S.crispUpscale(g, n, n, f, 1, false), neu = S.upscale(g, n, n, f, 'crisp');
  assert.ok(dark(old) > 40, 'without coverage: dark fringe ' + dark(old));
  assert.ok(dark(neu) < dark(old) / 4, 'with coverage: ' + dark(neu) + ' vs ' + dark(old));
  // (upscale also puts the original colour back under fully transparent texels)
  const a = S.upscale(o, n, n, f, 'crisp'), b = S.restoreHidden(S.crispUpscale(o, n, n, f, 1, false), nn, nn, o, n, n);
  assert.ok(a.every((v, i) => v === b[i]), 'outline font unchanged by auto');
});
