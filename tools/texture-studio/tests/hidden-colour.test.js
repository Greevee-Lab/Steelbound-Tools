// SPDX-License-Identifier: GPL-3.0-or-later
// The colour under fully transparent texels after upscaling: Steel Battalion
// draws some HUD and monitor textures additively, so it shows on screen.
// Classic methods, the AI upscaler and the bulk import keep the original
// colour there; soft alpha edges keep their bled colour (no dark rims).
// Synthetic data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SC = require('../js/core/scale.js');
const R = require('../js/core/upscale-run.js');
const PNG = require('../js/core/png.js');
const BU = require('../js/core/bulk.js');
const W = require('./onnx-writer.js');
const { fakeHash } = require('./synthetic.js');

// HUD-like sheet: white marks (opaque core, half-transparent rim) on a
// background of colour bg under alpha 0
function hudSheet(w, h, bg) {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, cx = x % 8, cy = y % 8;
      const core = cx >= 2 && cx <= 4 && cy >= 2 && cy <= 5, rim = !core && cx >= 1 && cx <= 5 && cy >= 1 && cy <= 6;
      if (core || rim) { d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; d[o + 3] = core ? 255 : 128; } else { d[o] = bg[0]; d[o + 1] = bg[1]; d[o + 2] = bg[2]; d[o + 3] = 0; }
    }
  }
  return d;
}
// [count of alpha-0 texels, count of those not equal to bg, darkest channel of texels with alpha > 0]
function check(rgba, bg) {
  let zero = 0, off = 0, minVisible = 255;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) { zero++; if (rgba[i] !== bg[0] || rgba[i + 1] !== bg[1] || rgba[i + 2] !== bg[2]) off++; } else minVisible = Math.min(minVisible, rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return { zero, off, minVisible };
}

test('classic methods: black under alpha 0 stays black after 4×, soft edges keep their colour', () => {
  const w = 24, h = 16, src = hudSheet(w, h, [0, 0, 0]);
  // without the fix the colour bled into transparent texels (against dark rims) stays there: a grey veil
  const raw = SC.crispUpscale(src, w, h, 4, 1, 'auto');
  assert.ok(check(raw, [0, 0, 0]).off > 0, 'the bled colour is there before restoreHidden');
  for (const m of SC.METHODS) {
    for (const f of [2, 4]) {
      const out = SC.upscale(src, w, h, f, m);
      const c = check(out, [0, 0, 0]);
      assert.ok(c.zero > 0, m + ' ' + f + '×: transparent texels left');
      assert.equal(c.off, 0, m + ' ' + f + '×: ' + c.off + ' transparent texels not black');
      if (m !== 'nearest' && m !== 'scale2x') assert.ok(c.minVisible >= 200, m + ' ' + f + '×: dark rim at a soft edge (' + c.minVisible + ')');
    }
  }
  // the source is not changed
  assert.deepEqual(src, hudSheet(w, h, [0, 0, 0]));
});

test('restoreHidden: any uniform colour comes back, the nearest transparent texel wins, wrap, opaque originals', () => {
  const bg = [10, 20, 90];
  const out = SC.upscale(hudSheet(16, 16, bg), 16, 16, 4, 'bicubic');
  assert.equal(check(out, bg).off, 0);
  // 2 × 1: left transparent red, right transparent blue -> 8 × 4, each half its own colour
  const two = new Uint8Array([200, 0, 0, 0, 0, 0, 200, 0]);
  const up = SC.restoreHidden(new Uint8Array(8 * 4 * 4), 8, 4, two, 2, 1);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) assert.equal(up[(y * 8 + x) * 4], x < 4 ? 200 : 0, 'texel ' + x + ',' + y);
  // transparent next to an opaque original texel: the transparent neighbour is used, the opaque one never
  const mix = new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0]);
  // (texels with alpha > 0 are never touched)
  const m = SC.restoreHidden(new Uint8Array(8 * 4 * 4).fill(77), 8, 4, mix, 2, 1);
  assert.ok(m.every((v) => v === 77));
  const z = new Uint8Array(8 * 4 * 4); z.fill(77); for (let i = 3; i < z.length; i += 4) z[i] = 0;
  SC.restoreHidden(z, 8, 4, mix, 2, 1);
  // left half: nearest is opaque; texels 2, 3 still see the transparent right texel in their 2 × 2
  assert.equal(z[0], 77); assert.equal(z[2 * 4], 0); assert.equal(z[5 * 4], 0);
  // own result (the studio's scaling): a transparent texel over opaque originals gets the nearest original colour
  const oz = new Uint8Array(8 * 4 * 4).fill(77); for (let i = 3; i < oz.length; i += 4) oz[i] = 0;
  SC.restoreHidden(oz, 8, 4, mix, 2, 1, false, true);
  assert.equal(oz[0], 255); assert.equal(oz[2 * 4], 0); assert.equal(oz[5 * 4], 0);
  // wrap: the left border sees the right edge of the original
  const wz = new Uint8Array(8 * 4 * 4).fill(77); for (let i = 3; i < wz.length; i += 4) wz[i] = 0;
  SC.restoreHidden(wz, 8, 4, mix, 2, 1, true);
  assert.equal(wz[0], 0);
  // an original without transparent texels changes nothing
  const op = new Uint8Array([1, 2, 3, 255]), same = new Uint8Array(4 * 4 * 4);
  assert.deepEqual(SC.restoreHidden(new Uint8Array(same), 4, 4, op, 1, 1), same);
});

test('AI upscaler: black under alpha 0 stays black after 4× (and the 2× from it), with and without wrap', async () => {
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 4 }));
  const w = 24, h = 16, data = hudSheet(w, h, [0, 0, 0]);
  for (const wrap of [false, true]) {
    for (const alpha of ['auto', 'orig', 'ai']) {
      const res = await R.upscaleImage(r, { w, h, data }, { wrap, alpha });
      const c = check(res.data, [0, 0, 0]);
      assert.ok(c.zero > 0);
      assert.equal(c.off, 0, 'wrap ' + wrap + ', alpha ' + alpha + ': ' + c.off + ' transparent texels not black');
    }
  }
  // a 2× model run twice for 4×
  const r2 = R.LocalRunner.open(W.tinyUpscaler({ factor: 2 }));
  const a = await R.upscaleImage(r2, { w, h, data }, {});
  const b = await R.upscaleImage(r2, a, {});
  assert.equal(check(b.data, [0, 0, 0]).off, 0);
});

test('bulk import (studio and command line): an outside upscale with grey under alpha 0 gets the original colour back', async () => {
  const H = fakeHash('hidden-a'), e = { hash: H, w: 16, h: 16, alphaKind: 'full', category: 'font_hud' };
  const orig = { w: 16, h: 16, data: hudSheet(16, 16, [0, 0, 0]) };
  // an outside upscaler: bled grey under alpha 0 (the veil)
  const up = SC.upscale(orig.data, 16, 16, 4, 'nearest');
  for (let i = 0; i < up.length; i += 4) if (up[i + 3] === 0) { up[i] = 90; up[i + 1] = 90; up[i + 2] = 90; }
  const bytes = await PNG.encodePNG(up, 64, 64);
  const file = { path: H + '_x4.png', size: bytes.length, head: async () => bytes.subarray(0, 64), read: async () => bytes };
  const s = new Map();
  let reads = 0;
  const io = { has: () => false, put: async (h, sl, v) => { s.set(sl, v); }, origRGBA: async () => { reads++; return orig; } };
  for (const alpha of ['auto', 'image', 'orig']) {
    s.clear();
    const R2 = await BU.runImport(await BU.planImport([file], new Map([[H, e]]), { from4: true }), io, { alpha });
    assert.equal(R2.assigned.length, 1, BU.reportText(R2));
    assert.equal(check(s.get('x4').rgba, [0, 0, 0]).off, 0, alpha + ': 4×');
    assert.equal(check(s.get('x2').rgba, [0, 0, 0]).off, 0, alpha + ': 2× from the 4× image');
    // (with the original alpha put back, a soft edge shows what the outside upscaler made there)
    if (alpha !== 'orig') assert.ok(check(s.get('x4').rgba, [0, 0, 0]).minVisible >= 200, alpha + ': ' + check(s.get('x4').rgba, [0, 0, 0]).minVisible);
  }
  assert.ok(reads > 0);
  // an original without transparency is never read for this
  const E2 = { hash: fakeHash('hidden-b'), w: 16, h: 16, alphaKind: 'none', category: 'ground' };
  const ob = await PNG.encodePNG(SC.upscale(orig.data, 16, 16, 4, 'nearest').map((v, i) => (i % 4 === 3 ? 255 : v)), 64, 64);
  const f2 = { path: E2.hash + '_x4.png', size: ob.length, head: async () => ob.subarray(0, 64), read: async () => ob };
  reads = 0;
  await BU.runImport(await BU.planImport([f2], new Map([[E2.hash, E2]]), {}), io, { alpha: 'auto' });
  assert.equal(reads, 0);
});
