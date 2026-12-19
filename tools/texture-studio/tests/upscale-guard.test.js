// SPDX-License-Identifier: GPL-3.0-or-later
// The AI upscaler against hostile model files: constant parts that would take
// gigabytes (refused fast and with little memory, in a child process with a
// memory limit), reader limits, GPU errors (simulated device), wrap with
// transparent texels.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');
const O = require('../js/core/upscale-onnx.js');
const N = require('../js/core/upscale-net.js');
const T = require('../js/core/upscale-tile.js');
const G = require('../js/core/upscale-gpu.js');
const R = require('../js/core/upscale-run.js');
const W = require('./onnx-writer.js');
const { BOMBS, RUN_BOMBS, upscalerWith, viewsModel, poolLeakModel, intConstModel } = require('./onnx-bombs.js');

const load = (bytes) => N.analyze(N.compile(O.parse(bytes)));

test('constant bombs: every one refused with a ModelError in under 1.5 s, peak memory of the process stays low', () => {
  // own process with a small heap: a missing limit shows as a crash or a time-out here
  const script = [
    "const O = require(" + JSON.stringify(path.join(__dirname, '..', 'js', 'core', 'upscale-onnx.js')) + ");",
    "const N = require(" + JSON.stringify(path.join(__dirname, '..', 'js', 'core', 'upscale-net.js')) + ");",
    "const { BOMBS } = require(" + JSON.stringify(path.join(__dirname, 'onnx-bombs.js')) + ");",
    "const out = {};",
    "for (const [k, make] of Object.entries(BOMBS)) {",
    "  const bytes = make(), t0 = Date.now();",
    "  try { N.analyze(N.compile(O.parse(bytes))); out[k] = { ok: true }; }",
    "  catch (e) { out[k] = { model: e instanceof O.ModelError, msg: e.message, ms: Date.now() - t0, size: bytes.length }; }",
    "}",
    "out.maxRssMB = process.resourceUsage().maxRSS / 1024;",
    "process.stdout.write(JSON.stringify(out));",
  ].join('\n');
  const res = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=192', '-e', script], { timeout: 60000, encoding: 'utf8' }));
  for (const k of Object.keys(BOMBS)) {
    const r = res[k];
    assert.ok(r && !r.ok, k + ' must be refused');
    assert.ok(r.model, k + ' must end with a ModelError, got: ' + r.msg);
    assert.ok(r.ms < 1500, k + ' took ' + r.ms + ' ms');
    assert.match(r.msg, /too much from its constants|too large|invalid size/, k);
  }
  assert.ok(res.maxRssMB < 600, 'peak memory ' + Math.round(res.maxRssMB) + ' MB');
});

test('constant budget: a model within it still works, the folded parts not used later are dropped', async () => {
  // a few small constant computations (shape arithmetic) are fine
  const bytes = upscalerWith([
    { op: 'Expand', inputs: ['one', 'small'], outputs: ['e'] },
    { op: 'Add', inputs: ['e', 'e'], outputs: ['e2'] },
  ], [{ name: 'one', dims: [1], data: [1] }, { name: 'small', dims: [1], data: [4096], type: 'i' }]);
  const net = N.compile(O.parse(bytes));
  assert.strictEqual(N.analyze(net).factor, 2);
  assert.deepStrictEqual(Array.from(net.consts.keys()).sort(), ['b', 'w']);
  const y = await N.run(net, N.CPU, N.CPU.upload(new Float32Array(3 * 8 * 8).fill(0.5), [1, 3, 8, 8]));
  assert.deepStrictEqual(y.dims, [1, 3, 16, 16]);
});

test('reader limits: lists, inputs, attributes, dimensions, double data, prototype keys, broken nodes', () => {
  const big = (k) => new Array(k).fill('x');
  // an operation with too many inputs (the reader stops at the limit, not after 60 million)
  assert.throws(() => O.parse(upscalerWith([{ op: 'Concat', inputs: big(O.LIMITS.maxNodeIO + 1), outputs: ['q'], attrs: { axis: 0 } }])), /too many inputs/);
  // a tensor with 9 dimensions
  assert.throws(() => O.parse(upscalerWith([], [{ name: 'd9', dims: new Array(9).fill(1), data: [1] }])), /too many values for the size/);
  // an attribute list over the limit
  assert.throws(() => O.parse(upscalerWith([{ op: 'Identity', inputs: ['w'], outputs: ['q'], attrs: { long: new Array(O.LIMITS.maxAttrList + 1).fill(1) } }])), /too many values for an attribute/);
  // millions of single numbers instead of raw data
  const n = O.LIMITS.maxListValues + 8;
  const packed = new Uint8Array(n).fill(1);
  // TensorProto: dims [n] (field 1), type int64 (field 2 = 7), int64_data packed (field 7)
  const tensorBytes = [];
  const varint = (v) => { const o = []; do { let b = v & 0x7f; v = Math.floor(v / 128); if (v) b |= 0x80; o.push(b); } while (v); return o; };
  tensorBytes.push(8, ...varint(n), 16, 7, 0x3a, ...varint(n));
  const tb = new Uint8Array(tensorBytes.length + n);
  tb.set(tensorBytes); tb.set(packed, tensorBytes.length);
  const graph = [0x2a, ...varint(tb.length)];
  const gbytes = new Uint8Array(graph.length + tb.length); gbytes.set(graph); gbytes.set(tb, graph.length);
  const head = [8, 8, 0x3a, ...varint(gbytes.length)];
  const full = new Uint8Array(head.length + gbytes.length); full.set(head); full.set(gbytes, head.length);
  assert.throws(() => O.parse(full), /too many/);
  // double data that ends inside a value
  const dbl = new Uint8Array([8, 1, 16, 11, 0x52, 5, 1, 2, 3, 4, 5]);
  const g2 = [0x2a, dbl.length, ...dbl], m2 = new Uint8Array([8, 8, 0x3a, g2.length, ...g2]);
  assert.throws(() => O.parse(m2), O.ModelError);
  // attribute and metadata names are plain keys, no prototype change
  const m = O.parse(upscalerWith([{ op: 'Identity', inputs: ['w'], outputs: ['q'], attrs: { ['__proto__']: 1 } }]));
  const node = m.graph.nodes[2];
  assert.strictEqual(Object.getPrototypeOf(node.attrs), null);
  assert.strictEqual(node.attrs['__proto__'], 1);
  assert.strictEqual(Object.getPrototypeOf(m.meta), null);
  // an Identity without its input ends with a ModelError, not a TypeError
  assert.throws(() => load(upscalerWith([{ op: 'Identity', inputs: [''], outputs: ['q'] }])), (e) => e instanceof O.ModelError && /broken/.test(e.message));
});

// ------------------------------------------------------------ simulated WebGPU device
function fakeGpu(opts) {
  const o = Object.assign({ maxBuf: 64 * 1024 * 1024 }, opts || {});
  globalThis.GPUBufferUsage = { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, MAP_READ: 1 };
  globalThis.GPUMapMode = { READ: 1 };
  // live: bytes of buffers created and not destroyed (maxLive the most at any time)
  const st = { submits: 0, scopes: [], scopeErr: null, onLost: null, device: null, live: 0, maxLive: 0, made: 0 };
  const buffer = (d) => {
    st.live += d.size; st.maxLive = Math.max(st.maxLive, st.live);
    if (d.usage === (128 | 4 | 8)) st.made++;
    let gone = false;
    return { size: d.size, getMappedRange: () => new ArrayBuffer(d.size), unmap() {}, destroy() { if (!gone) { gone = true; st.live -= d.size; } }, mapAsync: async () => { if (st.mapFail) throw new Error('map failed'); } };
  };
  const device = {
    lost: new Promise((res) => { st.onLost = res; }),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: buffer,
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }), copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { submit() { st.submits++; }, writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    pushErrorScope(f) { st.scopes.push(f); },
    popErrorScope: async () => { const f = st.scopes.pop(); const e = st.scopeErr && st.scopeErr.filter === f ? st.scopeErr : null; return e ? { message: e.message } : null; },
    destroy() {},
  };
  st.device = device;
  const gpu = { requestAdapter: async () => ({ limits: { maxStorageBufferBindingSize: o.maxBuf, maxBufferSize: o.maxBuf }, info: { vendor: 'test' }, requestDevice: async () => device }) };
  return { gpu, st };
}

test('GPU: errors become a GpuError (lost device, uncaptured error, out of memory, refused step), never a hang', async () => {
  const net = N.compile(O.parse(upscalerWith()));
  const x = () => new Float32Array(3 * 16 * 16).fill(0.25);
  // working device: one submit per convolution, result in a scope
  let { gpu, st } = fakeGpu();
  let be = await G.create({ gpu });
  const before = st.submits;
  const y = await be.scope(async () => N.run(net, be, be.upload(x(), [1, 3, 16, 16])));
  assert.deepStrictEqual(y.dims, [1, 3, 32, 32]);
  assert.ok(st.submits > before, 'the convolution is submitted on its own');
  // out of memory inside a tile
  st.scopeErr = { filter: 'out-of-memory', message: 'no memory' };
  await assert.rejects(be.scope(async () => N.run(net, be, be.upload(x(), [1, 3, 16, 16]))), (e) => e.gpu && /out of memory/.test(e.message));
  // validation error
  st.scopeErr = { filter: 'validation', message: 'bad binding' };
  await assert.rejects(be.scope(async () => N.run(net, be, be.upload(x(), [1, 3, 16, 16]))), (e) => e.gpu && /refused a step/.test(e.message));
  st.scopeErr = null;
  // an error outside any scope stops the backend
  st.device.onuncapturederror({ error: { message: 'driver said no' } });
  await assert.rejects(async () => N.run(net, be, be.upload(x(), [1, 3, 16, 16])), (e) => e.gpu && /driver said no/.test(e.message));
  // lost device
  ({ gpu, st } = fakeGpu());
  be = await G.create({ gpu });
  st.onLost({ message: 'reset' });
  await new Promise((r) => setTimeout(r, 0));
  await assert.rejects(be.scope(async () => N.run(net, be, be.upload(x(), [1, 3, 16, 16]))), (e) => e.gpu && /lost/.test(e.message));
  // weights larger than the device allows
  ({ gpu, st } = fakeGpu({ maxBuf: 1024 }));
  be = await G.create({ gpu });
  await assert.rejects(async () => N.run(net, be, be.upload(new Float32Array(3 * 4 * 4), [1, 3, 4, 4])), (e) => e.gpu && /weights of one layer are too large/.test(e.message));
  // one convolution over the work limit is refused before it is dispatched
  ({ gpu, st } = fakeGpu({ maxBuf: 1 << 30 }));
  be = await G.create({ gpu });
  const wBig = N.tensor([64, 64, 9, 9], 'f', new Float32Array(64 * 64 * 81));
  const xa = be.upload(new Float32Array(64 * 512 * 512), [1, 64, 512, 512]);
  assert.throws(() => be.conv(xa, wBig, null, { pads: [4, 4, 4, 4], strides: [1, 1], dil: [1, 1], group: 1, out: [1, 64, 512, 512] }), (e) => e.gpu && /too much work/.test(e.message));
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

// one tile on a backend as the worker runs it
async function gpuTile(be, net, s, maxBytes) {
  if (be.setLimit) be.setLimit(maxBytes);
  return be.scope(async () => {
    const x = be.upload(new Float32Array(3 * s * s).fill(0.5), [1, 3, s, s]);
    try {
      const y = await N.run(net, be, x, null, { maxBytes });
      await be.download(y);
      be.free(y);
      return y.dims;
    } finally { be.free(x); }
  });
}

test('views keep the values of their base counted (meta measure, run budget, GPU buffers)', async () => {
  // budget backend: freeing the base first keeps the values while a view lives
  const bb = N.budgetBackend(N.CPU, 1 << 20, null);
  const a = bb.upload(new Float32Array(1000), [1, 1, 10, 100]);
  const v = bb.view(a, [1, 1000]), v2 = bb.view(v, [1000]);
  bb.free(a); assert.strictEqual(bb.budget.live, 4000);
  bb.free(v); assert.strictEqual(bb.budget.live, 4000);
  bb.free(v2); bb.free(v2); assert.strictEqual(bb.budget.live, 0);
  // meta backend: 20 images of 8H × 8H stay alive through their views
  const one = 3 * 128 * 128 * 4;
  const net20 = N.compile(O.parse(viewsModel(20)));
  assert.ok(N.dryRun(net20, 16, 16).stats.peak >= 20 * one, 'the measure counts the images held by views');
  // the run: 50 images of 196 KB do not fit 8 MB (before, only one counted)
  const net50 = N.compile(O.parse(viewsModel(50)));
  await assert.rejects(N.run(net50, N.CPU, N.CPU.upload(new Float32Array(3 * 256).fill(0.5), [1, 3, 16, 16]), null, { maxBytes: 8 << 20 }),
    (e) => e instanceof O.ModelError && /more memory while it runs/.test(e.message));
  const ok = await N.run(net20, N.CPU, N.CPU.upload(new Float32Array(3 * 256).fill(0.5), [1, 3, 16, 16]), null, { maxBytes: 8 << 20 });
  assert.deepStrictEqual(ok.dims, [1, 3, 64, 64]);
  // GPU: every buffer held by a view comes back once the view is freed
  const { gpu } = fakeGpu();
  const be = await G.create({ gpu });
  assert.deepStrictEqual(await gpuTile(be, net20, 16, 8 << 20), [1, 3, 64, 64]);
  assert.strictEqual(be.memory().live, 0, 'no buffer stays live after the tile');
  await assert.rejects(gpuTile(be, net50, 16, 8 << 20), (e) => e instanceof O.ModelError);
  assert.strictEqual(be.memory().live, 0, 'a stopped run gives its buffers back');
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

test('GPU pool: freed buffers kept only up to the run limit, after a tile only the sizes it used', async () => {
  // 100 branches of a different size each: about 0.8 to 1.4 MB per branch at a 32 px tile
  const net = N.compile(O.parse(poolLeakModel(100)));
  const { gpu, st } = fakeGpu();
  const be = await G.create({ gpu });
  const L = 4 << 20;
  assert.deepStrictEqual(await gpuTile(be, net, 32, L), [1, 3, 128, 128]);
  assert.ok(st.maxLive <= 2 * L, 'buffers on the card at most twice the run limit (' + st.maxLive + ' bytes)');
  const m1 = be.memory();
  assert.strictEqual(m1.live, 0);
  assert.ok(m1.pooled <= L, 'pool within the run limit');
  // another tile size: the sizes of the first tile are dropped from the pool
  st.maxLive = st.live;
  assert.deepStrictEqual(await gpuTile(be, net, 40, L), [1, 3, 160, 160]);
  assert.ok(st.maxLive <= 2 * L + m1.pooled + m1.consts, 'second tile: ' + st.maxLive + ' bytes');
  assert.ok(be.memory().pooled <= L);
  assert.ok(st.live <= L + be.memory().consts + 4096, 'after the tile only the pool and the constants stay (' + st.live + ' bytes)');
  be.destroy();
  assert.strictEqual(st.live, 0, 'destroy frees every buffer');
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

test('GPU constants: an integer constant is converted once, tiles of one size upload nothing new, unused constants are dropped', async () => {
  const net = N.compile(O.parse(intConstModel(100)));
  const { gpu, st } = fakeGpu();
  const be = await G.create({ gpu });
  const L = 64 << 20;
  await gpuTile(be, net, 16, L);
  const c1 = be.memory().consts;
  // weights, the integer constant once (not 100 times), the value from the shape
  assert.ok(c1 <= 4096, 'constants on the card: ' + c1 + ' bytes');
  const made = st.made;
  for (let i = 0; i < 20; i++) await gpuTile(be, net, 16, L);
  assert.strictEqual(st.made, made, 'no buffer made for 20 more tiles of the same size');
  assert.strictEqual(be.memory().consts, c1);
  // six other sizes: the shape values of old sizes are dropped, at most 4 sizes kept on the processor side
  for (const s of [20, 24, 28, 32, 36, 40]) await gpuTile(be, net, s, L);
  assert.ok(be.memory().consts <= c1, 'constants of other sizes are dropped');
  assert.ok(net.runFold.size <= N.RUN_FOLD.sizes);
  be.destroy();
  assert.strictEqual(st.live, 0);
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

test('GPU tiles: the largest convolution of a tile stays under the work limit; the cost limit is 100 million per pixel', () => {
  const heavy = { receptive: 16, bytesPerPixel: 4096, maxTensorPerPixel: 1024, macsPerPixel: 18e6, maxConvPerPixel: 600e3, align: 1 };
  const t = T.tileOptions(heavy, 'webgpu', 1 << 30);
  const input = t.tile + 2 * t.ctx + 16;
  assert.ok(input * input * heavy.maxConvPerPixel <= T.GPU_STEP_MACS, 'tile ' + t.tile);
  assert.ok(T.GPU_STEP_MACS * 2 <= G.MAX_STEP_MACS);
  assert.strictEqual(N.LIMITS.maxMacsPerPixel, 100e6);
  const light = T.tileOptions({ receptive: 16, bytesPerPixel: 2048, maxTensorPerPixel: 512, macsPerPixel: 1.2e6, maxConvPerPixel: 37e3, align: 1 }, 'webgpu', 1 << 30);
  assert.ok(light.tile >= 300, 'small models keep large tiles (' + light.tile + ')');
});

test('wrap with transparent texels: alpha and colour continue across the edges (shifted texture gives the shifted result)', async () => {
  const r = R.LocalRunner.open(W.tinyUpscaler({ factor: 2 }));
  const n = 24, mk = (sx) => {
    const d = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const X = (x + sx) % n, o = (y * n + x) * 4;
      const inside = ((X + 3) % 12 < 6) && ((y + 2) % 8 < 5);
      d[o] = (X * 10) % 256; d[o + 1] = (y * 9) % 256; d[o + 2] = 128; d[o + 3] = inside ? 255 : 0;
    }
    return { w: n, h: n, data: d };
  };
  const a = await R.upscaleImage(r, mk(0), { wrap: true, alpha: 'auto' });
  const b = await R.upscaleImage(r, mk(n / 2), { wrap: true, alpha: 'auto' });
  const W2 = n * 2, sh = n; // b is a shifted by half the width
  let maxA = 0, maxC = 0;
  for (let y = 0; y < W2; y++) for (let x = 0; x < W2; x++) {
    const ia = (y * W2 + ((x + sh) % W2)) * 4, ib = (y * W2 + x) * 4;
    maxA = Math.max(maxA, Math.abs(a.data[ia + 3] - b.data[ib + 3]));
    if (a.data[ia + 3]) for (let k = 0; k < 3; k++) maxC = Math.max(maxC, Math.abs(a.data[ia + k] - b.data[ib + k]));
  }
  assert.strictEqual(maxA, 0, 'alpha differs by ' + maxA);
  assert.ok(maxC <= 3, 'visible colour differs by ' + maxC);
  // bicubic with wrap is exact for a texture that repeats
  const t = mk(0), up = T.bicubic(t.data, n, n, 2, true), up2 = T.bicubic(mk(n / 2).data, n, n, 2, true);
  let md = 0;
  for (let y = 0; y < W2; y++) for (let x = 0; x < W2; x++) for (let k = 0; k < 4; k++) md = Math.max(md, Math.abs(up[(y * W2 + ((x + sh) % W2)) * 4 + k] - up2[(y * W2 + x) * 4 + k]));
  assert.strictEqual(md, 0);
});

test('model check for "Add model file" runs only in a worker (no reading on the page)', () => {
  const fs = require('fs');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'js', 'app', 'upscale-ui.js'), 'utf8');
  assert.ok(!/O\.parse\(|upOnnx\.parse\(|N\.compile\(/.test(ui), 'the page never parses a model');
  assert.ok(/R\.checkModel\(/.test(ui));
  assert.strictEqual(typeof R.checkModel, 'function');
  assert.strictEqual(R.inspect, undefined);
});

test('run-time bombs: models that grow faster than the image, or loop over sizes of 0, are refused in under 1 s with little memory', () => {
  // own process with a small heap; the review's model (values grow with H^6) included
  const script = [
    "const O = require(" + JSON.stringify(path.join(__dirname, '..', 'js', 'core', 'upscale-onnx.js')) + ");",
    "const N = require(" + JSON.stringify(path.join(__dirname, '..', 'js', 'core', 'upscale-net.js')) + ");",
    "const R = require(" + JSON.stringify(path.join(__dirname, '..', 'js', 'core', 'upscale-run.js')) + ");",
    "const { RUN_BOMBS } = require(" + JSON.stringify(path.join(__dirname, 'onnx-bombs.js')) + ");",
    "(async () => {",
    "const out = {};",
    "for (const [k, make] of Object.entries(RUN_BOMBS)) {",
    "  const bytes = make(), t0 = Date.now();",
    "  try {",
    "    const r = R.LocalRunner.open(bytes);",
    // a model that passes the check meets the real tile sizes of a run
    "    for (const s of [96, 128, 144, 160, 400]) await r.runTile(new Float32Array(3 * s * s).fill(0.5), s, s);",
    "    out[k] = { ok: true };",
    "  } catch (e) { out[k] = { model: e instanceof O.ModelError, msg: e.message, ms: Date.now() - t0, size: bytes.length }; }",
    "}",
    "out.maxRssMB = process.resourceUsage().maxRSS / 1024;",
    "process.stdout.write(JSON.stringify(out));",
    "})();",
  ].join('\n');
  const res = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=192', '-e', script], { timeout: 60000, encoding: 'utf8' }));
  for (const k of Object.keys(RUN_BOMBS)) {
    const r = res[k];
    assert.ok(r && !r.ok, k + ' must be refused');
    assert.ok(r.model, k + ' must end with a ModelError, got: ' + r.msg);
    assert.ok(r.ms < 1000, k + ' took ' + r.ms + ' ms');
    assert.ok(r.size < (k === 'views' ? 65536 : 4096), k + ' is a small file');
  }
  assert.match(res.superlinear.msg, /grows with the image size/);
  assert.match(res.oneSize.msg, /MB for a 144 × 144 tile/);
  assert.match(res.manyCopies.msg, /too much memory .* per pixel/);
  assert.match(res.zeroGather.msg, /too large/);
  assert.match(res.zeroLate.msg, /too large/);
  assert.match(res.views.msg, /too much memory .* per pixel/);
  assert.match(res.resizeTable.msg, /per side/);
  assert.match(res.resizeTableBig.msg, /per side/);
  assert.ok(res.maxRssMB < 300, 'peak memory ' + Math.round(res.maxRssMB) + ' MB');
});

test('run budget: every result is counted before it is made; over the limit the run ends with a ModelError', async () => {
  const net = N.compile(O.parse(W.tinyUpscaler({ factor: 2 })));
  const x = () => N.CPU.upload(new Float32Array(3 * 64 * 64).fill(0.25), [1, 3, 64, 64]);
  // the tiny model needs about 4 values of 12 channels at 64 × 64
  const ok = await N.run(net, N.CPU, x(), null, { maxBytes: 4 << 20 });
  assert.deepStrictEqual(ok.dims, [1, 3, 128, 128]);
  await assert.rejects(N.run(net, N.CPU, x(), null, { maxBytes: 300 * 1024 }), (e) => e instanceof O.ModelError && /more memory while it runs/.test(e.message));
  // counted like the meta backend: a view shares its base, freed results give memory back
  const be = N.budgetBackend(N.CPU, 1 << 20, null);
  const a = be.upload(new Float32Array(1000), [1, 1, 10, 100]);
  const v = be.view(a, [1, 1000]);
  assert.strictEqual(be.budget.live, 4000);
  be.free(v); assert.strictEqual(be.budget.live, 4000);
  be.free(a); be.free(a); assert.strictEqual(be.budget.live, 0);
  assert.throws(() => be.upload(new Float32Array(1), [1, 1, 1024, 1024]), O.ModelError);
  // the default limit holds without options too
  assert.ok(N.RUN_BYTES <= 1024 * 1048576);
});

test('sizes: every dimension and the loop passes are limited, also when another dimension is 0', () => {
  assert.strictEqual(N.sizeOf([2, 3, 4]), 24);
  assert.strictEqual(N.sizeOf([1 << 20, 0]), 0);
  assert.throws(() => N.sizeOf([1e12, 1, 0]), (e) => e instanceof O.ModelError && /too large/.test(e.message));
  assert.throws(() => N.sizeOf([1 << 14, 1 << 14, 0]), (e) => e instanceof O.ModelError && /too large/.test(e.message));
  assert.strictEqual(N.loopsOf([5, 0, 7]), 35);
});

test('graph inputs and outputs: at most 16, weights listed as inputs (older exports) do not count, long lists stop early', () => {
  const { manyInputs } = require('./onnx-bombs.js');
  assert.doesNotThrow(() => O.parse(manyInputs(15)));
  assert.throws(() => O.parse(manyInputs(16)), (e) => e instanceof O.ModelError && /too many inputs/.test(e.message));
  const t0 = Date.now();
  assert.throws(() => O.parse(manyInputs(60000)), (e) => e instanceof O.ModelError && /too many inputs/.test(e.message));
  assert.ok(Date.now() - t0 < 1000);
  // an older export: the weights are graph inputs as well
  const old = W.model({
    nodes: [{ op: 'Conv', inputs: ['input', 'w', 'b'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'DepthToSpace', inputs: ['c'], outputs: ['output'], attrs: { blocksize: 2, mode: 'CRD' } }],
    inits: [{ name: 'w', dims: [12, 3, 3, 3], data: new Array(324).fill(0.01) }, { name: 'b', dims: [12], data: new Array(12).fill(0) }]
      .concat(Array.from({ length: 30 }, (v, i) => ({ name: 'u' + i, dims: [1], data: [0] }))),
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }, { name: 'w', dims: [12, 3, 3, 3] }, { name: 'b', dims: [12] }]
      .concat(Array.from({ length: 30 }, (v, i) => ({ name: 'u' + i, dims: [1] }))),
    outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  assert.strictEqual(load(old).factor, 2);
});

test('memory per worker: CPU tiles fit 256 MB of values, a run at most 512 MB; tiles never larger than the measured size', () => {
  const MB = 1048576;
  for (const bpp of [600, 10e3, 40e3, 64 * 1024]) {
    const info = { receptive: 16, bytesPerPixel: bpp, maxTensorPerPixel: bpp / 4, macsPerPixel: 1.2e6, maxConvPerPixel: 37e3, align: 1 };
    const t = T.tileOptions(info, 'cpu', 0), side = t.tile + 2 * t.overlap + 2 * t.ctx;
    assert.ok(side * side * bpp <= T.MEM.cpuTile || t.tile === 32, bpp + ': tile ' + t.tile);
    assert.ok(T.runBytes(info, 'cpu', 0) <= 512 * MB);
    for (const be of ['cpu', 'webgpu']) {
      const o = T.tileOptions(info, be, 1 << 30);
      assert.ok(o.tile + 2 * o.overlap + 2 * o.ctx <= N.LIMITS.maxTile, be + ' tile ' + o.tile);
    }
  }
  assert.strictEqual(N.LIMITS.maxBytesPerPixel, 64 * 1024);
  // GPU: one step stays short (about 8 GMAC per tile, 16 GMAC hard)
  assert.ok(T.GPU_STEP_MACS <= 8e9 && G.MAX_STEP_MACS <= 16e9);
});

test('runner: a tile that does not finish in time ends the workers with a clear error', async () => {
  const killed = [];
  const box = { tile: () => new Promise(() => {}), kill() { killed.push(1); } };
  const r = Object.assign(Object.create(R.WorkerRunner.prototype), { boxes: [box], free: [box], queue: [], tileMs: 50, maxBytes: 1 << 20 });
  const t0 = Date.now();
  await assert.rejects(r.runTile(new Float32Array(3), 1, 1), (e) => e.timeout && /took longer than/.test(e.message));
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(killed.length, 1);
  assert.ok(R.TILE_MS <= 180000);
});

test('Resize tables: every side limited, the tables counted by the measure and the run budget, GPU stays within twice the limit', async () => {
  const { resizeTableModel } = require('./onnx-bombs.js');
  // a side above the limit is refused before any table is made
  assert.throws(() => N.resizeTaps(4, N.LIMITS.maxResizeSide + 1, 1, { mode: 'cubic' }), O.ModelError);
  const p = { mode: 'cubic', coord: 'half_pixel', nearest: 'round_prefer_floor', cubicA: -0.75, excludeOutside: false, scaleH: 1, scaleW: 4096 };
  const out = [1, 1, 1, 16384], tables = N.resizeTableBytes(out, p);
  assert.strictEqual(tables, (1 + 16384) * 4 * 8);
  // the measure: the tables count in the peak while the step runs
  const m = N.metaBackend(1);
  m.resize({ dims: [1, 1, 1, 4] }, out, p);
  assert.ok(m.stats.peak >= 16384 * 4 + tables, 'peak ' + m.stats.peak);
  // the run budget: the result alone fits 200 KB, with its tables it does not
  const bb = N.budgetBackend(N.CPU, 200 * 1024, null);
  const x = bb.upload(new Float32Array(4).fill(1), [1, 1, 1, 4]);
  assert.throws(() => bb.resize(x, out, p), (e) => e instanceof O.ModelError && /more memory while it runs/.test(e.message));
  assert.strictEqual(bb.budget.live, 16);
  const ok = N.budgetBackend(N.CPU, 1 << 20, null);
  const y = ok.resize(ok.upload(new Float32Array(4).fill(1), [1, 1, 1, 4]), out, p);
  assert.strictEqual(y.data.length, 16384);
  // the review's model, run without the model check: the long side is refused
  // on the CPU and on the card before anything large is made
  const net = N.compile(O.parse(resizeTableModel(380)));
  await assert.rejects(N.run(net, N.CPU, N.CPU.upload(new Float32Array(3 * 144 * 144).fill(0.5), [1, 3, 144, 144]), null, { maxBytes: 125 << 20 }),
    (e) => e instanceof O.ModelError && /per side/.test(e.message));
  const { gpu, st } = fakeGpu({ maxBuf: 1 << 30 });
  const be = await G.create({ gpu });
  const L = 64 << 20;
  await assert.rejects(gpuTile(be, net, 384, L), (e) => e instanceof O.ModelError && /per side/.test(e.message));
  assert.ok(st.maxLive <= 2 * L, 'buffers on the card ' + st.maxLive + ' bytes');
  assert.strictEqual(be.memory().live, 0, 'a stopped run gives its buffers back');
  be.destroy();
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

test('GPU pool: a new buffer first destroys pooled buffers of other sizes; the next tile waits for destroyed buffers before its upload', async () => {
  const { gpu, st } = fakeGpu();
  const be = await G.create({ gpu });
  const L = 1 << 20;
  be.setLimit(L);
  // fill the pool with 4 buffers of 256 KB (a quarter of the limit each)
  const xs = [0, 1, 2, 3].map(() => be.upload(new Float32Array(65536), [1, 1, 256, 256]));
  xs.forEach((x) => be.free(x));
  assert.strictEqual(be.memory().pooled, L);
  // a buffer of another size: pooled ones go first, pooled + live stays at the limit
  const y = be.upload(new Float32Array(131072), [1, 1, 512, 256]);
  const mm = be.memory();
  assert.ok(mm.pooled + mm.live <= L, 'pooled ' + mm.pooled + ' + live ' + mm.live);
  assert.ok(st.live <= L + 4096, 'buffers on the card ' + st.live);
  be.free(y);
  // settle: above a quarter of the limit destroyed and possibly in use, the run waits for the card
  assert.ok(be.memory().pending > L / 4);
  const w = be.settle();
  assert.ok(w && typeof w.then === 'function');
  await w;
  assert.strictEqual(be.memory().pending, 0);
  be.destroy();
  // the worker tile waits too: settle is called before the upload of the input
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'js', 'core', 'upscale-run.js'), 'utf8');
  assert.match(src, /be\.settle && be\.settle\(\);\s*if \(wait\) await wait;\s*const x = be\.upload/);
  delete globalThis.GPUBufferUsage; delete globalThis.GPUMapMode;
});

test('wide 4× models (ESRGAN: 64 channels at the output size) are accepted, measured and run at a smaller largest tile', async () => {
  // Resize ×4 -> Conv 3->64 -> LeakyRelu -> Conv 64->3: about 1024 values per input pixel in one tensor;
  // at LIMITS.maxTile (416 × 400) that tensor would pass the value limit of one tensor
  const w1 = Array.from({ length: 64 * 3 * 9 }, (v, i) => ((i * 37) % 17 - 8) / 200), w2 = Array.from({ length: 3 * 64 * 9 }, (v, i) => ((i * 13) % 11 - 5) / 400);
  const wide = W.model({
    nodes: [
      { op: 'Resize', inputs: ['input', '', 'scales'], outputs: ['up'], attrs: { mode: 'nearest', coordinate_transformation_mode: 'asymmetric', nearest_mode: 'floor' } },
      { op: 'Conv', inputs: ['up', 'w1'], outputs: ['c1'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'LeakyRelu', inputs: ['c1'], outputs: ['a1'], attrs: { alpha: { f: 0.2 } } },
      { op: 'Conv', inputs: ['a1', 'w2'], outputs: ['c2'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'Add', inputs: ['c2', 'up'], outputs: ['output'] },
    ],
    inits: [{ name: 'w1', dims: [64, 3, 3, 3], data: w1 }, { name: 'w2', dims: [3, 64, 3, 3], data: w2 }, { name: 'scales', dims: [4], data: [1, 1, 4, 4] }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  const info = load(wide);
  assert.strictEqual(info.factor, 4);
  assert.ok(info.maxTile < N.LIMITS.maxTile && info.maxTile >= 300, 'largest tile ' + info.maxTile);
  assert.ok(info.maxTile * info.maxTile * info.maxTensorPerPixel / 4 <= (1 << 27), 'the largest tile keeps every tensor within the value limit');
  for (const be of ['cpu', 'webgpu']) {
    const o = T.tileOptions(info, be, 1 << 30);
    assert.ok(o.tile + 2 * o.overlap + 2 * o.ctx <= info.maxTile, be + ' tile ' + o.tile);
  }
  // narrow models keep the full largest tile
  assert.strictEqual(load(W.tinyUpscaler({ factor: 4 })).maxTile, N.LIMITS.maxTile);
  // and it runs (CPU, a small texture)
  const r = R.LocalRunner.open(wide);
  const img = { w: 20, h: 12, data: new Uint8Array(20 * 12 * 4).map((v, i) => (i % 4 === 3 ? 255 : (i * 29) & 255)) };
  const res = await R.upscaleImage(r, img, {});
  assert.strictEqual(res.w, 80); assert.strictEqual(res.h, 48);
});

test('wide model that needs sizes in steps of 32: measured above the second size or refused, never run above its measured tile', () => {
  // SpaceToDepth(32) + DepthToSpace(32) force the alignment 32; Resize ×4 -> Conv 3->800 makes about
  // 12800 values per input pixel in one tensor (within 64 KB per pixel): the largest tile would round to 96 × 64,
  // no more pixels than the second size (64 × 96) - the growth check would say nothing
  const C = 800;
  const w1 = Array.from({ length: C * 3 * 9 }, (v, i) => ((i * 7) % 13 - 6) / 500), w2 = Array.from({ length: 3 * C * 9 }, (v, i) => ((i * 5) % 11 - 5) / 5000);
  const m = W.model({
    nodes: [
      { op: 'SpaceToDepth', inputs: ['input'], outputs: ['s'], attrs: { blocksize: 32 } },
      { op: 'DepthToSpace', inputs: ['s'], outputs: ['x'], attrs: { blocksize: 32, mode: 'DCR' } },
      { op: 'Resize', inputs: ['x', '', 'scales'], outputs: ['up'], attrs: { mode: 'nearest', coordinate_transformation_mode: 'asymmetric', nearest_mode: 'floor' } },
      { op: 'Conv', inputs: ['up', 'w1'], outputs: ['c1'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'Conv', inputs: ['c1', 'w2'], outputs: ['c2'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'Add', inputs: ['c2', 'up'], outputs: ['output'] },
    ],
    inits: [{ name: 'w1', dims: [C, 3, 3, 3], data: w1 }, { name: 'w2', dims: [3, C, 3, 3], data: w2 }, { name: 'scales', dims: [4], data: [1, 1, 4, 4] }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  assert.throws(() => load(m), (e) => e instanceof O.ModelError && /too large/.test(e.message));
  // the same model with fewer channels is accepted: measured at 128 or more, tiles within it
  const c2 = 64, m2 = W.model({
    nodes: [
      { op: 'SpaceToDepth', inputs: ['input'], outputs: ['s'], attrs: { blocksize: 32 } },
      { op: 'DepthToSpace', inputs: ['s'], outputs: ['x'], attrs: { blocksize: 32, mode: 'DCR' } },
      { op: 'Resize', inputs: ['x', '', 'scales'], outputs: ['up'], attrs: { mode: 'nearest', coordinate_transformation_mode: 'asymmetric', nearest_mode: 'floor' } },
      { op: 'Conv', inputs: ['up', 'w1'], outputs: ['c1'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'Conv', inputs: ['c1', 'w2'], outputs: ['c2'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'Add', inputs: ['c2', 'up'], outputs: ['output'] },
    ],
    inits: [{ name: 'w1', dims: [c2, 3, 3, 3], data: w1.slice(0, c2 * 27) }, { name: 'w2', dims: [3, c2, 3, 3], data: w2.slice(0, 3 * c2 * 9) }, { name: 'scales', dims: [4], data: [1, 1, 4, 4] }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
  const info = load(m2);
  assert.strictEqual(info.align, 32);
  assert.ok(info.maxTile >= 96 && info.maxTile % 32 === 0, 'largest tile ' + info.maxTile);
  for (const be of ['cpu', 'webgpu']) {
    const p = T.planTiles(1000, 700, T.tileOptions(info, be, 1 << 30));
    for (const t of p.tiles) assert.ok(t.iw <= info.maxTile && t.ih <= info.maxTile, be + ': tile input ' + t.iw + ' × ' + t.ih + ' above ' + info.maxTile);
  }
});

test('tile options: the model input never exceeds the measured largest tile, whatever the numbers (32 texel floor, odd values)', () => {
  const base = { factor: 4, channels: 3, macsPerPixel: 2e6, maxConvPerPixel: 1e6, bytesPerPixel: 4096, maxTensorPerPixel: 2048 };
  for (const align of [1, 2, 4, 8, 16, 32, 64]) {
    for (const maxTile of [64, 96, 128, 200, 339, 416, 5000, 0, -5, NaN, undefined]) {
      for (const receptive of [1, 9, 16, 40]) {
        const info = Object.assign({}, base, { align, maxTile, receptive });
        const cap = Number.isFinite(maxTile) && maxTile > 0 ? Math.min(N.LIMITS.maxTile, maxTile) : N.LIMITS.maxTile;
        for (const be of ['cpu', 'webgpu']) {
          const o = T.tileOptions(info, be, 1 << 30);
          assert.ok(Number.isInteger(o.tile) && o.tile >= 1, 'tile ' + o.tile);
          const p = T.planTiles(777, 513, o);
          for (const t of p.tiles) assert.ok(t.iw <= Math.max(align, Math.floor(cap / align) * align) && t.ih <= Math.max(align, Math.floor(cap / align) * align), [be, align, maxTile, receptive, t.iw, t.ih].join(' '));
        }
      }
    }
  }
});
