// SPDX-License-Identifier: GPL-3.0-or-later
// Built-in AI upscaler: ONNX reader, model checks, operations, tiles and
// blending, padding, alpha, and the built-in model against its PyTorch reference.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const O = require('../js/core/upscale-onnx.js');
const N = require('../js/core/upscale-net.js');
const T = require('../js/core/upscale-tile.js');
const R = require('../js/core/upscale-run.js');
const W = require('./onnx-writer.js');

const VENDOR = path.join(__dirname, '..', 'vendor', 'realesrgan');
function bundledBytes() {
  const src = fs.readFileSync(path.join(VENDOR, 'realesr-general-x4v3.onnx.js'), 'utf8');
  const m = src.match(/= `\n([A-Za-z0-9+/=\n]+)`;/);
  return new Uint8Array(Buffer.from(m[1].replace(/\s+/g, ''), 'base64'));
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const refuse = (bytes, re) => assert.throws(() => N.analyze(N.compile(O.parse(bytes))), (e) => e instanceof O.ModelError && re.test(e.message), String(re));
const img = (w, h, fn) => { const d = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fn(x, y), o = (y * w + x) * 4; d[o] = v[0]; d[o + 1] = v[1]; d[o + 2] = v[2]; d[o + 3] = v.length > 3 ? v[3] : 255; } return { w, h, data: d }; };
const maxDiff = (a, b, skipAlpha) => { let m = 0; for (let i = 0; i < a.length; i++) { if (skipAlpha && i % 4 === 3) continue; m = Math.max(m, Math.abs(a[i] - b[i])); } return m; };

test('built-in model: vendor file decodes to the pinned ONNX, matches vendor.json and MODELS.md', () => {
  const bytes = bundledBytes();
  const vj = JSON.parse(fs.readFileSync(path.join(VENDOR, 'vendor.json'), 'utf8'));
  assert.strictEqual(sha(bytes), vj.source.onnx_sha256);
  assert.strictEqual(sha(fs.readFileSync(path.join(VENDOR, 'realesr-general-x4v3.onnx.js'))), vj.files['realesr-general-x4v3.onnx.js']);
  assert.strictEqual(sha(fs.readFileSync(path.join(VENDOR, 'LICENSE'))), vj.files.LICENSE);
  assert.match(fs.readFileSync(path.join(VENDOR, 'LICENSE'), 'utf8'), /BSD 3-Clause License/);
  const md = fs.readFileSync(path.join(__dirname, '..', 'MODELS.md'), 'utf8');
  assert.ok(md.includes(vj.source.onnx_sha256) && md.includes(vj.source.weights_sha256) && md.includes(vj.source.weights));
  const store = fs.readFileSync(path.join(__dirname, '..', 'js', 'app', 'upscale-store.js'), 'utf8');
  assert.ok(store.includes(vj.source.onnx_sha256), 'the studio checks the same SHA-256');
});

test('built-in model: info (4×, any size) and output equal to the PyTorch reference', async () => {
  const net = N.compile(O.parse(bundledBytes()));
  const info = N.analyze(net);
  assert.strictEqual(info.factor, 4);
  assert.strictEqual(info.align, 1);
  assert.strictEqual(info.params, 1213300);
  const ref = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'realesr-general-x4v3.ref.json'), 'utf8'));
  const [, C, H, Wd] = ref.input, x = new Float32Array(C * H * Wd);
  for (let c = 0; c < C; c++) for (let y = 0; y < H; y++) for (let xx = 0; xx < Wd; xx++) x[(c * H + y) * Wd + xx] = ((xx * 7 + y * 13 + c * 29) % 32) / 31;
  const out = await N.run(net, N.CPU, N.CPU.upload(x, [1, C, H, Wd]));
  assert.deepStrictEqual(out.dims, ref.output);
  let md = 0;
  ref.values.forEach((v, i) => { md = Math.max(md, Math.abs(out.data[i * ref.step] - v)); });
  assert.ok(md < 1e-4, 'max difference ' + md);
});

test('model files that are not usable are refused with a clear message', () => {
  assert.throws(() => O.parse(new Uint8Array(4096).map((v, i) => (i * 131 + 7) & 255)), /not an ONNX model/);
  assert.throws(() => O.parse(new Uint8Array([0x50, 0x4b, 3, 4, ...new Array(60).fill(0)])), /PyTorch file/);
  assert.throws(() => O.parse(new Uint8Array([0x80, 0x02, ...new Array(60).fill(0)])), /pickle/);
  assert.throws(() => O.parse(new Uint8Array(8)), /too small/);
  const good = W.tinyUpscaler();
  assert.throws(() => O.parse(good.subarray(0, good.length - 40)), O.ModelError, 'cut off');
  // too large: checked before anything is read
  const keep = O.LIMITS.maxFileBytes;
  O.LIMITS.maxFileBytes = 100;
  try { assert.throws(() => O.parse(good), /larger than/); } finally { O.LIMITS.maxFileBytes = keep; }
  const io = { inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'h', 'w'] }] };
  refuse(W.model(Object.assign({ nodes: [{ op: 'MatMul', inputs: ['input', 'm'], outputs: ['output'] }], inits: [{ name: 'm', dims: [4, 4], data: new Array(16).fill(0) }] }, io)), /MatMul \(transformer/);
  refuse(W.model(Object.assign({ nodes: [{ op: 'Relu', inputs: ['input'], outputs: ['output'], domain: 'com.example' }] }, io)), /com\.example\.Relu \(custom/);
  refuse(W.model(Object.assign({ nodes: [{ op: 'If', inputs: ['input'], outputs: ['output'], attrs: { then_branch: { graph: true } } }] }, io)), /sub graphs/);
  refuse(W.model({ nodes: [{ op: 'Add', inputs: ['input', 'b'], outputs: ['output'] }], inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }, { name: 'b', dims: [1, 3, 'h', 'w'] }], outputs: io.outputs }), /exactly one image input/);
  refuse(W.model({ nodes: [{ op: 'Relu', inputs: ['input'], outputs: ['output'] }], inputs: [{ name: 'input', dims: [1, 1, 'h', 'w'] }], outputs: io.outputs }), /1 color channels/);
  refuse(W.model(Object.assign({ nodes: [{ op: 'Relu', inputs: ['input'], outputs: ['output'] }] }, io)), /scales by 1×/);
  refuse(W.tinyUpscaler({ factor: 3 }), /scales by 3×/);
  const keepMacs = N.LIMITS.maxMacsPerPixel;
  N.LIMITS.maxMacsPerPixel = 100;
  try { refuse(W.tinyUpscaler(), /too much computing/); } finally { N.LIMITS.maxMacsPerPixel = keepMacs; }
  refuse(W.model(Object.assign({ nodes: [{ op: 'Relu', inputs: ['nothing'], outputs: ['output'] }] }, io)), /broken/);
});

test('external weight files are refused (data_location = external)', () => {
  const m = W.model({ nodes: [{ op: 'Add', inputs: ['input', 'b'], outputs: ['output'] }], inits: [{ name: 'b', dims: [1], data: [1], external: true }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'h', 'w'] }] });
  assert.throws(() => O.parse(m), /external data/);
});

test('model info: factor, size rule (pixel unshuffle needs even sizes), cost', () => {
  const tiny = N.analyze(N.compile(O.parse(W.tinyUpscaler())));
  assert.strictEqual(tiny.factor, 2);
  assert.strictEqual(tiny.align, 1);
  assert.strictEqual(tiny.macsPerPixel, 12 * 27);
  // SpaceToDepth(2) -> conv (12 -> 48) -> DepthToSpace(4): 2x, sizes must be even
  const w = new Array(48 * 12 * 9).fill(0.01);
  const unshuffle = W.model({
    nodes: [
      { op: 'SpaceToDepth', inputs: ['input'], outputs: ['s'], attrs: { blocksize: 2 } },
      { op: 'Conv', inputs: ['s', 'w'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'DepthToSpace', inputs: ['c'], outputs: ['output'], attrs: { blocksize: 4, mode: 'CRD' } },
    ],
    inits: [{ name: 'w', dims: [48, 12, 3, 3], data: w }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  const info = N.analyze(N.compile(O.parse(unshuffle)));
  assert.strictEqual(info.factor, 2);
  assert.strictEqual(info.align, 2);
});

test('float16 weights give the same result as float32', async () => {
  const a = N.compile(O.parse(W.tinyUpscaler({ half: false }))), b = N.compile(O.parse(W.tinyUpscaler({ half: true })));
  const x = new Float32Array(3 * 6 * 7).map((v, i) => (i % 13) / 13);
  const ya = await N.run(a, N.CPU, N.CPU.upload(x, [1, 3, 6, 7])), yb = await N.run(b, N.CPU, N.CPU.upload(x.slice(), [1, 3, 6, 7]));
  assert.deepStrictEqual(ya.dims, [1, 3, 12, 14]);
  assert.ok(maxDiff(ya.data, yb.data) < 1e-3);
});

test('operations: conv (stride, dilation, groups) against a plain reference', () => {
  const ref = (x, C, H, Wd, w, M, Cg, K, s, d, p, g) => {
    const OH = Math.floor((H + 2 * p - d * (K - 1) - 1) / s) + 1, OW = Math.floor((Wd + 2 * p - d * (K - 1) - 1) / s) + 1, out = new Float32Array(M * OH * OW);
    for (let m = 0; m < M; m++) for (let oy = 0; oy < OH; oy++) for (let ox = 0; ox < OW; ox++) {
      let acc = 0;
      const grp = Math.floor(m / (M / g));
      for (let ci = 0; ci < Cg; ci++) for (let ky = 0; ky < K; ky++) for (let kx = 0; kx < K; kx++) {
        const iy = oy * s - p + ky * d, ix = ox * s - p + kx * d;
        if (iy >= 0 && iy < H && ix >= 0 && ix < Wd) acc += w[((m * Cg + ci) * K + ky) * K + kx] * x[((grp * Cg + ci) * H + iy) * Wd + ix];
      }
      out[(m * OH + oy) * OW + ox] = acc;
    }
    return { out, OH, OW };
  };
  for (const [C, M, g, s, d, p, K] of [[4, 8, 1, 1, 1, 1, 3], [4, 8, 1, 2, 1, 1, 3], [4, 4, 2, 1, 2, 2, 3], [3, 5, 1, 1, 1, 0, 1], [6, 6, 6, 1, 1, 1, 3]]) {
    const H = 7, Wd = 9, Cg = C / g;
    const x = new Float32Array(C * H * Wd).map((v, i) => Math.sin(i * 0.7));
    const w = new Float32Array(M * Cg * K * K).map((v, i) => Math.cos(i * 0.3));
    const r = ref(x, C, H, Wd, w, M, Cg, K, s, d, p, g);
    const y = N.CPU.conv(N.CPU.upload(x, [1, C, H, Wd]), N.tensor([M, Cg, K, K], 'f', w), null, { pads: [p, p, p, p], strides: [s, s], dil: [d, d], group: g, out: [1, M, r.OH, r.OW] });
    assert.ok(maxDiff(y.data, r.out) < 1e-4, [C, M, g, s, d, p, K].join(','));
  }
});

test('operations: depth to space (DCR, CRD), pixel shuffle as reshape + transpose, resize, pad', async () => {
  // pixel shuffle written as Reshape -> Transpose -> Reshape equals DepthToSpace CRD
  const io = { inputs: [{ name: 'input', dims: [1, 3, 4, 5] }], outputs: [{ name: 'output', dims: [1, 3, 8, 10] }] };
  const conv = { op: 'Conv', inputs: ['input', 'w'], outputs: ['c'], attrs: { kernel_shape: [1, 1] } };
  const w = { name: 'w', dims: [12, 3, 1, 1], data: Array.from({ length: 36 }, (v, i) => ((i * 7) % 11) / 11 - 0.5) };
  const viaD2S = W.model(Object.assign({ nodes: [conv, { op: 'DepthToSpace', inputs: ['c'], outputs: ['output'], attrs: { blocksize: 2, mode: 'CRD' } }], inits: [w] }, io));
  const viaRT = W.model(Object.assign({
    nodes: [conv, { op: 'Reshape', inputs: ['c', 's1'], outputs: ['r1'] }, { op: 'Transpose', inputs: ['r1'], outputs: ['t'], attrs: { perm: [0, 1, 4, 2, 5, 3] } }, { op: 'Reshape', inputs: ['t', 's2'], outputs: ['output'] }],
    inits: [w, { name: 's1', dims: [6], data: [1, 3, 2, 2, 4, 5], type: 'i' }, { name: 's2', dims: [4], data: [1, 3, 8, 10], type: 'i' }],
  }, io));
  const x = new Float32Array(60).map((v, i) => (i % 9) / 9);
  const a = await N.run(N.compile(O.parse(viaD2S)), N.CPU, N.CPU.upload(x, [1, 3, 4, 5]));
  const b = await N.run(N.compile(O.parse(viaRT)), N.CPU, N.CPU.upload(x, [1, 3, 4, 5]));
  assert.deepStrictEqual(a.dims, [1, 3, 8, 10]);
  assert.ok(maxDiff(a.data, b.data) < 1e-6);
  // DCR: channel blocks first
  const c = N.CPU.upload(Float32Array.from({ length: 4 }, (v, i) => i), [1, 4, 1, 1]);
  const dcr = N.lowerNode({ op: 'DepthToSpace', attrs: { blocksize: 2 }, inputs: ['x'], outputs: ['y'] }, [{ a: c }], 17, N.CPU)[0].a;
  assert.deepStrictEqual(Array.from(dcr.data), [0, 1, 2, 3]);
  // resize: nearest asymmetric floor x2, linear half_pixel
  const r1 = N.CPU.resize(N.CPU.upload(Float32Array.of(1, 2, 3, 4), [1, 1, 2, 2]), [1, 1, 4, 4], { mode: 'nearest', coord: 'asymmetric', nearest: 'floor', scaleH: 2, scaleW: 2 });
  assert.deepStrictEqual(Array.from(r1.data), [1, 1, 2, 2, 1, 1, 2, 2, 3, 3, 4, 4, 3, 3, 4, 4]);
  const r2 = N.CPU.resize(N.CPU.upload(Float32Array.of(0, 4), [1, 1, 1, 2]), [1, 1, 1, 4], { mode: 'linear', coord: 'half_pixel', nearest: 'floor', scaleH: 1, scaleW: 2 });
  assert.deepStrictEqual(Array.from(r2.data), [0, 1, 3, 4]);
  // pad modes
  const p = N.CPU.upload(Float32Array.of(1, 2, 3), [1, 1, 1, 3]);
  const pad = (mode) => Array.from(N.CPU.pad(p, [1, 1, 1, 7], [0, 2, 0, 2], mode, 9).data);
  assert.deepStrictEqual(pad('constant'), [9, 9, 1, 2, 3, 9, 9]);
  assert.deepStrictEqual(pad('reflect'), [3, 2, 1, 2, 3, 2, 1]);
  assert.deepStrictEqual(pad('edge'), [1, 1, 1, 2, 3, 3, 3]);
  assert.deepStrictEqual(pad('wrap'), [2, 3, 1, 2, 3, 1, 2]);
});

test('operations: shapes computed in the graph (Shape, Gather, Concat, Div) for a dynamic Resize', async () => {
  // out size = input size * 2 computed from Shape, like many PyTorch exports
  const m = W.model({
    nodes: [
      { op: 'Shape', inputs: ['input'], outputs: ['sh'] },
      { op: 'Slice', inputs: ['sh', 'st', 'en'], outputs: ['hw'] },
      { op: 'Mul', inputs: ['hw', 'two'], outputs: ['hw2'] },
      { op: 'Concat', inputs: ['nc', 'hw2'], outputs: ['sizes'], attrs: { axis: 0 } },
      { op: 'Resize', inputs: ['input', '', '', 'sizes'], outputs: ['output'], attrs: { mode: 'nearest', coordinate_transformation_mode: 'asymmetric', nearest_mode: 'floor' } },
    ],
    inits: [{ name: 'st', dims: [1], data: [2], type: 'i' }, { name: 'en', dims: [1], data: [4], type: 'i' }, { name: 'two', dims: [1], data: [2], type: 'i' }, { name: 'nc', dims: [2], data: [1, 3], type: 'i' }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  const net = N.compile(O.parse(m));
  assert.strictEqual(N.analyze(net).factor, 2);
  const y = await N.run(net, N.CPU, N.CPU.upload(Float32Array.from({ length: 3 * 2 * 3 }, (v, i) => i), [1, 3, 2, 3]));
  assert.deepStrictEqual(y.dims, [1, 3, 4, 6]);
  assert.deepStrictEqual(Array.from(y.data.slice(0, 6)), [0, 0, 1, 1, 2, 2]);
});

test('tiles: cores cover the image once, blend weights add up to 1, sizes follow the alignment', () => {
  for (const [w, h, tile, ov, al] of [[100, 37, 32, 8, 1], [64, 64, 64, 8, 1], [257, 129, 48, 6, 4], [9, 300, 40, 8, 2]]) {
    const plan = T.planTiles(w, h, { tile, overlap: ov, ctx: 5, align: al });
    const cover = new Uint8Array(w * h);
    for (const t of plan.tiles) {
      for (let y = t.y0; y < t.y1; y++) for (let x = t.x0; x < t.x1; x++) cover[y * w + x]++;
      assert.ok(t.iw % al === 0 && t.ih % al === 0);
      assert.ok(t.ix <= t.bx0 - 5 && t.ix + t.iw >= t.bx1 + 5 && t.iy <= t.by0 - 5 && t.iy + t.ih >= t.by1 + 5);
    }
    assert.ok(cover.every((c) => c === 1));
    const f = 4;
    for (let Y = 0; Y < h * f; Y += 3) {
      for (let X = 0; X < w * f; X += 5) {
        let sum = 0;
        for (const t of plan.tiles) {
          if (X < t.bx0 * f || X >= t.bx1 * f || Y < t.by0 * f || Y >= t.by1 * f) continue;
          sum += T.axisWeight(X, f, t.x0, t.x1, t.col, plan.cols, plan.ov) * T.axisWeight(Y, f, t.y0, t.y1, t.row, plan.rows, plan.ov);
        }
        assert.ok(Math.abs(sum - 1) < 1e-6, 'weights at ' + X + ',' + Y + ' sum ' + sum);
      }
    }
  }
});

test('upscale: tiled result equals the one-tile result (no tile edges), exactly 2× / 4×', async () => {
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 2 }));
  const src = img(50, 34, (x, y) => [(x * 13) & 255, ((x ^ y) & 4) ? 220 : 30, (y * 9) & 255]);
  const one = await R.upscaleImage(r, src, { tile: 64 });
  const many = await R.upscaleImage(r, src, { tile: 12 });
  assert.strictEqual(one.tiles, 1);
  assert.ok(many.tiles > 6);
  assert.strictEqual(one.w, 100); assert.strictEqual(one.h, 68);
  assert.ok(maxDiff(one.data, many.data) <= 1, 'max ' + maxDiff(one.data, many.data));
  const r4 = R.LocalRunner.open(W.tinyUpscaler({ factor: 4 }));
  const res4 = await R.upscaleImage(r4, src, {});
  assert.strictEqual(res4.data.length, 200 * 136 * 4);
  assert.strictEqual(R.toSlot(res4, 50, 34, 2).length, 100 * 68 * 4);
});

test('upscale: wrap padding makes a tiling texture continue across its edges (no seams)', async () => {
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 2, seed: 3 }));
  const n = 16, src = img(n, n, (x, y) => [(x * 37 + y * 11) & 255, (x * 5) & 255, (y * 23) & 255]);
  const wrapped = await R.upscaleImage(r, src, { wrap: true });
  // the same texture three times in a row: its middle copy is the reference
  const big = img(3 * n, 3 * n, (x, y) => { const o = ((y % n) * n + (x % n)) * 4; return [src.data[o], src.data[o + 1], src.data[o + 2]]; });
  const ref = await R.upscaleImage(r, big, {});
  let m = 0;
  for (let y = 0; y < 2 * n; y++) for (let x = 0; x < 2 * n; x++) for (let k = 0; k < 3; k++) {
    m = Math.max(m, Math.abs(wrapped.data[(y * 2 * n + x) * 4 + k] - ref.data[((y + 2 * n) * 6 * n + x + 2 * n) * 4 + k]));
  }
  assert.ok(m <= 1, 'max ' + m);
  const mirrored = await R.upscaleImage(r, src, {});
  assert.ok(maxDiff(mirrored.data, wrapped.data) > 1, 'mirror differs at the edges');
});

test('upscale: alpha kept apart (cut-out stays 0/255, opaque stays 255, original alpha, no dark fringe)', async () => {
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 2 }));
  // white cut-out on transparent black
  const cut = img(20, 12, (x) => (x < 10 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  const a = await R.upscaleImage(r, cut, {});
  const alphas = new Set(); for (let i = 3; i < a.data.length; i += 4) alphas.add(a.data[i]);
  assert.deepStrictEqual(Array.from(alphas).sort((p, q) => p - q), [0, 255]);
  // RGB next to the edge is not pulled to black: the transparent texels got the bled colour
  let minRgb = 255;
  for (let y = 0; y < 24; y++) for (let x = 16; x < 20; x++) minRgb = Math.min(minRgb, a.data[(y * 40 + x) * 4]);
  assert.ok(minRgb > 200, 'no dark fringe (' + minRgb + ')');
  const opaque = await R.upscaleImage(r, img(8, 8, (x, y) => [x * 20, y * 20, 100]), {});
  for (let i = 3; i < opaque.data.length; i += 4) assert.strictEqual(opaque.data[i], 255);
  const soft = img(8, 8, (x) => [200, 100, 50, x * 30]);
  const orig = await R.upscaleImage(r, soft, { alpha: 'orig' });
  assert.strictEqual(orig.data[3], 0); assert.strictEqual(orig.data[(15) * 4 + 3], 210);
  const viaModel = await R.upscaleImage(r, soft, { alpha: 'ai' });
  assert.ok(viaModel.data[(15) * 4 + 3] > 150, 'alpha through the model');
});

test('upscale: strength 0 is the bicubic result, sharpen changes edges only when asked', async () => {
  const SC = require('../js/core/scale.js');
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 2 }));
  const src = img(10, 10, (x, y) => [x * 25, y * 25, ((x + y) & 1) * 255]);
  const s0 = await R.upscaleImage(r, src, { strength: 0 });
  const bic = SC.resize(src.data, 10, 10, 20, 20, 'bicubic');
  assert.ok(maxDiff(s0.data, bic, true) <= 1);
  const plain = await R.upscaleImage(r, src, {}), sharp = await R.upscaleImage(r, src, { sharpen: 1 });
  assert.ok(maxDiff(plain.data, sharp.data) > 0);
});

test('worker source holds only the three core modules and no network or eval', () => {
  for (const f of ['upscale-onnx.js', 'upscale-net.js', 'upscale-gpu.js', 'upscale-tile.js', 'upscale-run.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'core', f), 'utf8');
    assert.ok(!/\b(fetch|XMLHttpRequest|eval|importScripts|WebSocket)\s*\(|new Function/.test(src), f);
  }
  const G = require('../js/core/upscale-gpu.js');
  for (const fn of N.UNARY) if (fn !== 'identity') assert.ok(G.SHADERS.unary.includes('case ' + N.UNARY.indexOf(fn) + 'u'), fn);
  for (const fn of N.BINARY) assert.ok(G.SHADERS.binary.includes('case ' + N.BINARY.indexOf(fn) + 'u'), fn);
});

test('padIndex: reflect, edge, wrap', () => {
  assert.deepStrictEqual([-3, -2, -1, 0, 3, 4, 5, 6].map((i) => N.padIndex(i, 4, 'reflect')), [3, 2, 1, 0, 3, 2, 1, 0]);
  assert.deepStrictEqual([-2, -1, 4, 5].map((i) => N.padIndex(i, 4, 'edge')), [0, 0, 3, 3]);
  assert.deepStrictEqual([-5, -1, 4, 9].map((i) => N.padIndex(i, 4, 'wrap')), [3, 3, 0, 1]);
  assert.strictEqual(N.padIndex(-3, 1, 'reflect'), 0);
});
