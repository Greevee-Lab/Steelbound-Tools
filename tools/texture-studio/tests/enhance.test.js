// SPDX-License-Identifier: GPL-3.0-or-later
// Classic enhancement: Lanczos, xBR-like, unsharp mask, bilateral denoise.
// Synthetic patterns only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/core/scale.js');
const E = require('../js/core/enhance.js');
const Q = require('../js/core/quality.js');

function make(w, h, fn) {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = fn(x, y), o = (y * w + x) * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c.length > 3 ? c[3] : 255;
    }
  }
  return d;
}
const lum = (d, i) => d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
const LO = [30, 40, 50], HI = [220, 200, 180];
const vEdge = (w, h) => make(w, h, (x) => (x < w / 2 ? HI : LO));
// Pixel-art diagonal: bright where x < y.
const diag = (w, h) => make(w, h, (x, y) => (x < y ? HI : LO));
// Mean distance of the per-row mid crossing from the ideal 45 degree line.
function diagError(img, w, h) {
  const mid = (lum(img, 0) + lum(img, w - 1)) / 2;
  let err = 0;
  for (let y = 0; y < h; y++) {
    let cross = 0;
    for (let x = 0; x < w; x++) if (lum(img, y * w + x) > mid) cross++;
    err += Math.abs(cross - (y + 0.5)); // ideal: x < y + 0.5 in output pixels
  }
  return err / h;
}
let seed = 9;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed >>> 8) / 16777216; };
const variance = (img, w, x0, x1, y0, y1) => {
  let s = 0, s2 = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = img[(y * w + x) * 4]; s += v; s2 += v * v; n++; }
  return s2 / n - (s / n) * (s / n);
};

test('all functions return the right size', () => {
  const img = make(12, 8, (x, y) => [x * 20, y * 30, 100, 200]);
  for (const f of [2, 4]) {
    assert.equal(E.lanczos(img, 12, 8, f).length, 12 * f * 8 * f * 4);
    assert.equal(E.xbrLike(img, 12, 8, f).length, 12 * f * 8 * f * 4);
  }
  assert.equal(E.xbrLike(img, 12, 8, 3).length, 36 * 24 * 4);
  assert.equal(E.unsharp(img, 12, 8, 1, 1, 0).length, img.length);
  assert.equal(E.denoise(img, 12, 8, 0.5).length, img.length);
});

test('identity at amount 0 / strength 0, alpha untouched', () => {
  const img = make(16, 16, (x, y) => [(x * 37) & 255, (y * 53) & 255, (x * y) & 255, (x * 16) & 255]);
  const u = E.unsharp(img, 16, 16, 0, 2, 0), d = E.denoise(img, 16, 16, 0);
  assert.deepEqual(u, img); assert.notEqual(u, img);
  assert.deepEqual(d, img); assert.notEqual(d, img);
  const u2 = E.unsharp(img, 16, 16, 1.5, 1, 0), d2 = E.denoise(img, 16, 16, 1);
  for (let i = 3; i < img.length; i += 4) { assert.equal(u2[i], img[i]); assert.equal(d2[i], img[i]); }
});

test('lanczos keeps a constant image constant and is green in compare', () => {
  const c = make(10, 10, () => [90, 140, 200, 180]);
  const up = E.lanczos(c, 10, 10, 4);
  for (let i = 0; i < up.length; i += 4) assert.deepEqual([up[i], up[i + 1], up[i + 2], up[i + 3]], [90, 140, 200, 180]);
  const grad = make(32, 32, (x, y) => [x * 6, y * 6, 128]);
  const g = E.lanczos(grad, 32, 32, 2);
  assert.equal(Q.compare(grad, 32, 32, g, 64, 64).level, 'green');
  // transparent pixels do not bleed their colour
  const half = make(8, 8, (x) => (x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 0]));
  const h2 = E.lanczos(half, 8, 8, 2);
  for (let i = 0; i < h2.length; i += 4) if (h2[i + 3] > 20) assert.ok(h2[i + 2] < 10 && h2[i] > 245, 'pixel ' + (i / 4));
});

test('xbrLike keeps a hard vertical edge sharp', () => {
  const img = vEdge(16, 16);
  for (const f of [2, 4]) {
    const up = E.xbrLike(img, 16, 16, f), w = 16 * f;
    assert.deepEqual(up, S.upscale(img, 16, 16, f, 'nearest'));
    for (let y = 0; y < 16 * f; y++) {
      for (let x = 0; x < w; x++) {
        const v = lum(up, y * w + x);
        assert.ok(v === lum(up, 0) || v === lum(up, w - 1), 'intermediate value at ' + x + ',' + y);
      }
    }
  }
});

test('xbrLike makes diagonal edges smoother than nearest', () => {
  const img = diag(16, 16);
  for (const f of [2, 4]) {
    const w = 16 * f;
    const en = diagError(S.upscale(img, 16, 16, f, 'nearest'), w, w);
    const ex = diagError(E.xbrLike(img, 16, 16, f), w, w);
    assert.ok(ex < en * 0.7, f + 'x: xbr ' + ex.toFixed(3) + ' vs nearest ' + en.toFixed(3));
  }
});

test('unsharp increases edge contrast', () => {
  const img = S.upscale(vEdge(16, 16), 16, 16, 2, 'bicubic'), w = 32;
  const sh = E.unsharp(img, w, w, 1, 1.5, 0);
  const row = 16 * w;
  const grad = (d) => lum(d, row + 15) - lum(d, row + 16);
  assert.ok(grad(sh) > grad(img) + 10, grad(sh) + ' vs ' + grad(img));
  // flat areas stay
  assert.equal(sh[(row + 2) * 4], img[(row + 2) * 4]);
  // threshold above the local contrast: nothing changes
  assert.deepEqual(E.unsharp(img, w, w, 1, 1.5, 255), img);
});

test('denoise reduces noise on a flat field but keeps a step edge', () => {
  const w = 32, h = 32;
  const img = make(w, h, (x) => {
    const base = x < 16 ? 60 : 190, n = Math.round((rnd() - 0.5) * 24);
    return [base + n, base + n, base + n];
  });
  const d = E.denoise(img, w, h, 0.6);
  const v0 = variance(img, w, 2, 13, 0, h), v1 = variance(d, w, 2, 13, 0, h);
  assert.ok(v1 < v0 * 0.5, v1 + ' vs ' + v0);
  for (let y = 0; y < h; y++) {
    assert.ok(d[(y * w + 15) * 4] < 90, 'left of edge row ' + y);
    assert.ok(d[(y * w + 16) * 4] > 160, 'right of edge row ' + y);
  }
});

test('enhance is fast enough for 512 -> 2048', () => {
  const img = make(512, 512, (x, y) => [(x * 7) & 255, (y * 5) & 255, (x ^ y) & 255]);
  let t = Date.now();
  E.lanczos(img, 512, 512, 4);
  const tl = Date.now() - t; t = Date.now();
  E.xbrLike(img, 512, 512, 4);
  const tx = Date.now() - t;
  assert.ok(tl < 6000 && tx < 6000, 'lanczos ' + tl + ' ms, xbr ' + tx + ' ms');
});
