// SPDX-License-Identifier: GPL-3.0-or-later
// Quality checks: compare, format, seams, previews, pack report.
// Synthetic patterns only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/core/scale.js');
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
// Mid-tone mix of gradient and checker, opaque.
const scene = (w, h) => make(w, h, (x, y) => {
  const ch = ((x >> 3) + (y >> 3)) & 1;
  return [60 + ch * 100 + Math.round(40 * x / w), 70 + ch * 90, 90 + Math.round(60 * y / h)];
});
// Disc with a soft (anti-aliased) alpha edge.
const softDisc = (w, h, r) => make(w, h, (x, y) => {
  const d = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2);
  const a = Math.max(0, Math.min(1, (r - d) / 2 + 0.5));
  return [200, 120, 60, Math.round(a * 255)];
});
const TAU = 2 * Math.PI;
const periodic = (w, h) => make(w, h, (x, y) => [
  Math.round(128 + 60 * Math.sin(TAU * x / w) + 30 * Math.cos(TAU * 2 * y / h)),
  Math.round(128 + 50 * Math.cos(TAU * (x + y) / w)),
  Math.round(100 + 40 * Math.sin(TAU * 3 * y / h)),
]);
const ramp = (w, h) => make(w, h, (x, y) => [Math.round(220 * x / (w - 1)), Math.round(200 * y / (h - 1)), 90]);
const codes = (r) => r.issues.map((i) => i.code);
const find = (r, code) => r.issues.find((i) => i.code === code);

// Strong unsharp mask (Gaussian blur, amount) for the halo test.
function oversharpen(src, w, h, amount, sigma) {
  const rad = Math.ceil(sigma * 3), k = [];
  let sum = 0;
  for (let i = -rad; i <= rad; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k.push(v); sum += v; }
  const kk = k.map((v) => v / sum);
  const blur = (data, horiz) => {
    const out = new Float32Array(data.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let i = -rad; i <= rad; i++) {
        const xx = horiz ? Math.min(w - 1, Math.max(0, x + i)) : x, yy = horiz ? y : Math.min(h - 1, Math.max(0, y + i));
        s += data[(yy * w + xx) * 4 + c] * kk[i + rad];
      }
      out[(y * w + x) * 4 + c] = s;
    }
    return out;
  };
  const b = blur(blur(src, true), false), out = new Uint8Array(src);
  for (let i = 0; i < src.length; i++) {
    if ((i & 3) === 3) continue;
    out[i] = Math.max(0, Math.min(255, Math.round(src[i] + amount * (src[i] - b[i]))));
  }
  return out;
}

test('exact 2x and 4x bicubic upscale is green', () => {
  for (const f of [2, 4]) {
    for (const img of [scene(32, 32), softDisc(32, 32, 11), periodic(32, 32)]) {
      const up = S.upscale(img, 32, 32, f, 'bicubic');
      const r = Q.compare(img, 32, 32, up, 32 * f, 32 * f);
      assert.equal(r.level, 'green', JSON.stringify(r.issues));
      assert.equal(r.factorOk, true);
      assert.equal(r.factor, f);
      assert.ok(r.colorShift < 3 && Math.abs(r.lumaShift) < 3, 'shift ' + r.colorShift);
      assert.ok(r.halo < 0.005, 'halo ' + r.halo);
    }
  }
});

test('plain bicubic of noise and hard checker shows no halo', () => {
  const noise = require('./synthetic.js').pattern('noise', 32, 32, 7);
  const checker = make(32, 32, (x, y) => (((x >> 2) + (y >> 2)) & 1 ? [230, 230, 230] : [25, 25, 25]));
  for (const img of [noise, checker]) {
    const r = Q.compare(img, 32, 32, S.upscale(img, 32, 32, 2, 'bicubic'), 64, 64);
    assert.ok(!codes(r).includes('halo'), 'halo ' + r.halo);
  }
});

test('colour shift +25 on red is red "color"', () => {
  const img = scene(32, 32), up = S.upscale(img, 32, 32, 2, 'bicubic');
  for (let i = 0; i < up.length; i += 4) up[i] = Math.min(255, up[i] + 25);
  const r = Q.compare(img, 32, 32, up, 64, 64);
  const it = find(r, 'color');
  assert.ok(it && it.level === 'red', JSON.stringify(r.issues));
  assert.match(it.text, /warmer/);
  assert.equal(r.level, 'red');
  assert.ok(r.colorShift > 20 && r.lumaShift > 5);
  // small shift: yellow
  const up2 = S.upscale(img, 32, 32, 2, 'bicubic');
  for (let i = 0; i < up2.length; i += 4) for (let c = 0; c < 3; c++) up2[i + c] = Math.min(255, up2[i + c] + 10);
  const r2 = Q.compare(img, 32, 32, up2, 64, 64);
  assert.equal(find(r2, 'color').level, 'yellow');
  assert.match(find(r2, 'color').text, /brighter/);
  // a strong, even brightness shift is a colour issue, not a halo
  const up3 = S.upscale(img, 32, 32, 2, 'bicubic');
  for (let i = 0; i < up3.length; i += 4) for (let c = 0; c < 3; c++) up3[i + c] = Math.min(255, up3[i + c] + 40);
  const r3 = Q.compare(img, 32, 32, up3, 64, 64);
  assert.equal(find(r3, 'color').level, 'red');
  assert.ok(!find(r3, 'halo'), JSON.stringify(r3.issues));
});

test('contrast change is "contrast"', () => {
  const img = scene(32, 32), up = S.upscale(img, 32, 32, 2, 'bicubic');
  for (let i = 0; i < up.length; i += 4) for (let c = 0; c < 3; c++) up[i + c] = Math.max(0, Math.min(255, Math.round(128 + (up[i + c] - 128) * 1.4)));
  const r = Q.compare(img, 32, 32, up, 64, 64);
  assert.ok(find(r, 'contrast'), JSON.stringify(r));
  assert.ok(r.histDist > 0.25);
  assert.equal(Q.compare(img, 32, 32, S.upscale(img, 32, 32, 2, 'bicubic'), 64, 64).histDist < 0.05, true);
  // only edges and texture, no flat areas: no histogram verdict
  const noise = require('./synthetic.js').pattern('noise', 32, 32, 3);
  assert.equal(Q.compare(noise, 32, 32, S.upscale(noise, 32, 32, 2, 'bicubic'), 64, 64).histDist, null);
});

test('alpha dropped is red "alpha_lost"', () => {
  const img = softDisc(32, 32, 11), up = S.upscale(img, 32, 32, 2, 'bicubic');
  for (let i = 3; i < up.length; i += 4) up[i] = 255;
  const r = Q.compare(img, 32, 32, up, 64, 64);
  assert.equal(find(r, 'alpha_lost').level, 'red');
  assert.equal(r.level, 'red');
  assert.ok(!codes(r).includes('alpha_shape'));
});

test('eroded alpha shape is "alpha_shape"', () => {
  const img = softDisc(32, 32, 12);
  const mild = S.upscale(softDisc(32, 32, 11.75), 32, 32, 2, 'bicubic');
  const r1 = Q.compare(img, 32, 32, mild, 64, 64);
  assert.equal(find(r1, 'alpha_shape').level, 'yellow', JSON.stringify(r1));
  const hard = S.upscale(softDisc(32, 32, 9), 32, 32, 2, 'bicubic');
  const r2 = Q.compare(img, 32, 32, hard, 64, 64);
  assert.equal(find(r2, 'alpha_shape').level, 'red');
  assert.ok(r2.alphaIoU < 0.9 && r2.alphaDiff > 5);
});

test('soft alpha made hard is "alpha_edge"', () => {
  const img = softDisc(32, 32, 11), up = S.upscale(img, 32, 32, 4, 'nearest');
  const r0 = Q.compare(img, 32, 32, up, 128, 128);
  assert.ok(!codes(r0).includes('alpha_edge'));
  for (let i = 3; i < up.length; i += 4) up[i] = up[i] >= 128 ? 255 : 0;
  const r = Q.compare(img, 32, 32, up, 128, 128);
  assert.ok(r.edgeLoss > 0.5, 'edgeLoss ' + r.edgeLoss);
  assert.equal(find(r, 'alpha_edge').level, 'yellow');
});

test('heavy sharpening is "halo", plain bicubic is not', () => {
  const img = scene(32, 32), up = S.upscale(img, 32, 32, 2, 'bicubic');
  assert.ok(!codes(Q.compare(img, 32, 32, up, 64, 64)).includes('halo'));
  const sharp = oversharpen(up, 64, 64, 2.5, 1.5);
  const r = Q.compare(img, 32, 32, sharp, 64, 64);
  const it = find(r, 'halo');
  assert.ok(it, 'halo ' + r.halo);
  assert.match(it.text, /reduce sharpening/);
  const harder = oversharpen(up, 64, 64, 4, 2);
  assert.equal(find(Q.compare(img, 32, 32, harder, 64, 64), 'halo').level, 'red');
});

test('size not an exact multiple is a "factor" issue', () => {
  const img = scene(32, 32);
  const up = S.resize(img, 32, 32, 65, 65, 'bicubic');
  const r = Q.compare(img, 32, 32, up, 65, 65);
  assert.equal(r.factorOk, false);
  assert.equal(find(r, 'factor').level, 'yellow');
  const wide = S.resize(img, 32, 32, 96, 64, 'bicubic');
  const r2 = Q.compare(img, 32, 32, wide, 96, 64);
  assert.equal(find(r2, 'factor').level, 'red');
  const r3 = Q.compare(img, 32, 32, S.upscale(img, 32, 32, 3, 'bicubic'), 96, 96);
  assert.equal(r3.factorOk, true);
  assert.equal(find(r3, 'factor').level, 'yellow');
});

test('formatIssue: BC1 with soft alpha is red', () => {
  assert.equal(Q.formatIssue('BC1', 'full').code, 'bc1_soft');
  assert.equal(Q.formatIssue('BC1', 'full').level, 'red');
  assert.equal(Q.formatIssue('BC1', '1bit'), null);
  assert.equal(Q.formatIssue('BC3', 'full'), null);
  assert.equal(Q.formatIssue('RGBA8', 'none'), null);
});

test('seamScore: periodic ~1, ramp has a visible seam', () => {
  const p = Q.seamScore(periodic(64, 64), 64, 64);
  assert.ok(p.max < 1.3, JSON.stringify(p));
  assert.equal(Q.seamLevel(p), 'green');
  const s = Q.seamScore(ramp(64, 64), 64, 64);
  assert.ok(s.x > 20 && s.y > 20, JSON.stringify(s));
  assert.equal(Q.seamLevel(s), 'red');
  // half a period: cut in the middle of a periodic pattern
  const half = make(64, 64, (x) => [Math.round(128 + 100 * Math.cos(Math.PI * x / 64)), 128, 128]);
  assert.ok(Q.seamScore(half, 64, 64).x > 2);
  assert.equal(Q.seamLevel(1.7), 'yellow');
  assert.deepEqual(Q.seamScore(new Uint8Array(16 * 16 * 4).fill(77), 16, 16), { x: 1, y: 1, max: 1 });
});

test('seamlessWrap tiles where plain bicubic shows a seam', () => {
  const img = periodic(32, 32);
  const plain = Q.seamScore(S.upscale(img, 32, 32, 2, 'bicubic'), 64, 64);
  const wrap = Q.seamlessWrap(img, 32, 32, 2, 'bicubic');
  assert.equal(wrap.length, 64 * 64 * 4);
  const ws = Q.seamScore(wrap, 64, 64);
  assert.ok(ws.max < 1.3, JSON.stringify(ws));
  assert.ok(ws.max < plain.max - 0.3, JSON.stringify({ ws, plain }));
  // same as an interior cut of the upscaled 3x3 tiling
  const t = Q.tile3x3(img, 32, 32);
  const big = S.upscale(t.data, 96, 96, 2, 'bicubic');
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const a = (y * 64 + x) * 4, b = ((y + 64) * 192 + x + 64) * 4;
      for (let c = 0; c < 4; c++) assert.ok(Math.abs(wrap[a + c] - big[b + c]) <= 1);
    }
  }
  for (const m of ['nearest', 'scale2x', 'crisp']) assert.equal(Q.seamlessWrap(img, 32, 32, 4, m).length, 128 * 128 * 4);
});

test('seamlessBlend removes the seam and keeps the interior', () => {
  const w = 64, h = 48, img = ramp(w, h);
  const out = Q.seamlessBlend(img, w, h, 6);
  const before = Q.seamScore(img, w, h), after = Q.seamScore(out, w, h);
  assert.ok(after.max < 2 && after.max < before.max / 5, JSON.stringify({ before, after }));
  for (let y = 6; y < h - 6; y++) {
    for (let x = 6; x < w - 6; x++) for (let c = 0; c < 4; c++) assert.equal(out[(y * w + x) * 4 + c], img[(y * w + x) * 4 + c]);
  }
  // alpha seam too; default band = max(4, min/16) = 4
  const al = make(w, h, (x) => [100, 100, 100, Math.round(255 * x / (w - 1))]);
  const ab = Q.seamlessBlend(al, w, h);
  assert.ok(Math.abs(ab[(w - 1) * 4 + 3] - ab[3]) < 20);
  assert.equal(ab[(10 * w + 4) * 4 + 3], al[(10 * w + 4) * 4 + 3]);
  assert.notEqual(ab[(10 * w + 3) * 4 + 3], al[(10 * w + 3) * 4 + 3]);
  // seamless input stays (nearly) untouched
  const p = periodic(64, 64), pb = Q.seamlessBlend(p, 64, 64);
  let md = 0;
  for (let i = 0; i < p.length; i++) md = Math.max(md, Math.abs(p[i] - pb[i]));
  assert.ok(md <= 6, 'max change ' + md);
});

test('tile3x3 sizes and content', () => {
  const img = scene(40, 20);
  const t = Q.tile3x3(img, 40, 20);
  assert.deepEqual([t.w, t.h, t.data.length], [120, 60, 120 * 60 * 4]);
  for (let c = 0; c < 4; c++) assert.equal(t.data[((25 * 120) + 85) * 4 + c], img[(5 * 40 + 5) * 4 + c]);
  const s = Q.tile3x3(img, 40, 20, 60);
  assert.ok(Math.max(s.w, s.h) <= 60 && s.w === 60 && s.h === 30, s.w + 'x' + s.h);
});

test('mipPreview and compressPreview', () => {
  const img = softDisc(32, 32, 11);
  const m = Q.mipPreview(img, 32, 32, 3);
  assert.deepEqual(m.map((l) => [l.w, l.h, l.level]), [[32, 32, 0], [16, 16, 1], [8, 8, 2]]);
  assert.equal(Q.mipPreview(img, 32, 32, 20).length, 6);
  const bc1 = Q.compressPreview(img, 32, 32, 'BC1'), bc3 = Q.compressPreview(img, 32, 32, 'BC3');
  assert.equal(bc1.length, img.length);
  const soft = (d) => { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0 && d[i] < 255) n++; return n; };
  assert.equal(soft(bc1), 0);
  assert.ok(soft(bc3) > 10);
  const cp = Q.compressPreview(img, 32, 32, 'RGBA8');
  assert.notEqual(cp, img);
  assert.deepEqual(cp, img);
});

test('packReport sorts red, yellow, green and counts', () => {
  const g = { issues: [], level: 'green' };
  const y = { issues: [{ level: 'yellow', code: 'halo', text: '' }], level: 'yellow' };
  const rep = Q.packReport([
    { hash: 'bb', category: 'ground', results: [{ slot: 'diffuse', compare: g, fmt: 'BC1', alphaKind: 'none' }] },
    { hash: 'aa', category: 'menu', results: [{ slot: 'diffuse', compare: y, fmt: 'BC3', alphaKind: 'full' }] },
    { hash: 'cc', category: 'hud', results: [{ slot: 'diffuse', compare: g, fmt: 'BC1', alphaKind: 'full' }] },
    { hash: 'ab', category: 'menu', results: [{ slot: 'diffuse', compare: g, fmt: 'RGBA8', alphaKind: 'full' }] },
  ]);
  assert.deepEqual(rep.rows.map((r) => [r.hash, r.level]), [['cc', 'red'], ['aa', 'yellow'], ['ab', 'green'], ['bb', 'green']]);
  assert.deepEqual(rep.totals, { red: 1, yellow: 1, green: 2 });
  assert.equal(rep.rows[0].issues[0].code, 'bc1_soft');
});

test('compare is fast enough at 2048x2048', () => {
  const img = scene(512, 512), up = S.upscale(img, 512, 512, 4, 'nearest');
  const t0 = Date.now();
  const r = Q.compare(img, 512, 512, up, 2048, 2048);
  const ms = Date.now() - t0;
  assert.equal(r.factor, 4);
  assert.ok(ms < 3000, ms + ' ms');
  const t1 = Date.now();
  Q.seamScore(up, 2048, 2048); Q.seamlessBlend(up, 2048, 2048); Q.tile3x3(up, 2048, 2048, 1024);
  assert.ok(Date.now() - t1 < 3000, (Date.now() - t1) + ' ms');
});
