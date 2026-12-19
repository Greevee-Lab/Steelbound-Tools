// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-gpu.js - WebGPU backend for upscale-net.js: the same primitives as
// the CPU backend (conv, unary, binary, gather, concat, resize, pad, view) as
// small compute shaders. Runs inside the upscale worker (upscale-run.js), so
// a slow or broken model never blocks the page and Cancel can always stop it.
// Buffers are reused between tiles (pool by size); weights are uploaded once.
function sbtsUpscaleGpu() {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NET = NODE ? require('./upscale-net.js') : globalThis.SBTS.upNet;
  const { prod, resizeTaps, UNARY, BINARY } = NET;
  const WG = 256;
  // work in one GPU step (one convolution of one tile): long steps can make
  // the graphics driver reset (Windows TDR). Tiles are sized below this
  // (upscale-tile.js); this is the last check before a dispatch.
  const MAX_STEP_MACS = 16e9;
  class GpuError extends Error { constructor(msg) { super(msg); this.name = 'GpuError'; this.gpu = true; } }

  const HEAD = `
fn gidx(wg: vec3<u32>, li: u32) -> u32 { return (wg.y * 65535u + wg.x) * ${WG}u + li; }
`;
  const ERF = `
fn erf_(x: f32) -> f32 {
  let s = sign(x); let a = abs(x); let t = 1.0 / (1.0 + 0.3275911 * a);
  let y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-a * a);
  return s * y;
}`;
  const UNARY_CASES = {
    identity: 'y = x;', relu: 'y = max(x, 0.0);', leakyrelu: 'y = select(p.a * x, x, x >= 0.0);', sigmoid: 'y = 1.0 / (1.0 + exp(-x));',
    tanh: 'y = tanh(clamp(x, -20.0, 20.0));', elu: 'y = select(p.a * (exp(x) - 1.0), x, x >= 0.0);', hardsigmoid: 'y = clamp(p.a * x + p.b, 0.0, 1.0);',
    hardswish: 'y = x * clamp(x / 6.0 + 0.5, 0.0, 1.0);', softplus: 'y = select(log(1.0 + exp(x)), x, x > 20.0);', erf: 'y = erf_(x);', neg: 'y = -x;',
    abs: 'y = abs(x);', sqrt: 'y = sqrt(x);', exp: 'y = exp(x);', floor: 'y = floor(x);', ceil: 'y = ceil(x);', round: 'y = round(x);', clip: 'y = clamp(x, p.a, p.b);',
  };
  const BINARY_CASES = {
    add: 'y = a + b;', sub: 'y = a - b;', mul: 'y = a * b;', div: 'y = a / b;', pow: 'y = pow(a, b);', max: 'y = max(a, b);', min: 'y = min(a, b);',
    prelu: 'y = select(a * b, a, a >= 0.0);', equal: 'y = select(0.0, 1.0, a == b);',
  };
  const sw = (cases, names) => names.map((n, i) => `case ${i}u: { ${cases[n]} }`).join('\n      ');
  const SHADERS = {
    unary: `struct P { n: u32, f: u32, a: f32, b: f32 }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
${HEAD}${ERF}
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  let x = src[i]; var y = x;
  switch p.f {
      ${sw(UNARY_CASES, UNARY)}
      default: { }
  }
  dst[i] = y;
}`,
    binary: `struct P { n: u32, rank: u32, f: u32, z: u32, od0: vec4<u32>, od1: vec4<u32>, sa0: vec4<i32>, sa1: vec4<i32>, sb0: vec4<i32>, sb1: vec4<i32> }
@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
${HEAD}
fn od(k: u32) -> u32 { if (k < 4u) { return p.od0[k]; } return p.od1[k - 4u]; }
fn sa(k: u32) -> i32 { if (k < 4u) { return p.sa0[k]; } return p.sa1[k - 4u]; }
fn sb(k: u32) -> i32 { if (k < 4u) { return p.sb0[k]; } return p.sb1[k - 4u]; }
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  var r = i; var ia = 0; var ib = 0;
  for (var k = i32(p.rank) - 1; k >= 0; k = k - 1) {
    let d = od(u32(k)); let q = r % d; r = r / d;
    ia = ia + i32(q) * sa(u32(k)); ib = ib + i32(q) * sb(u32(k));
  }
  let a = A[ia]; let b = B[ib]; var y = a;
  switch p.f {
      ${sw(BINARY_CASES, BINARY)}
      default: { }
  }
  dst[i] = y;
}`,
    gather: `struct P { n: u32, rank: u32, off: i32, z: u32, od0: vec4<u32>, od1: vec4<u32>, s0: vec4<i32>, s1: vec4<i32> }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
${HEAD}
fn od(k: u32) -> u32 { if (k < 4u) { return p.od0[k]; } return p.od1[k - 4u]; }
fn st(k: u32) -> i32 { if (k < 4u) { return p.s0[k]; } return p.s1[k - 4u]; }
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  var r = i; var s = p.off;
  for (var k = i32(p.rank) - 1; k >= 0; k = k - 1) { let d = od(u32(k)); let q = r % d; r = r / d; s = s + i32(q) * st(u32(k)); }
  dst[i] = src[s];
}`,
    concat: `struct P { n: u32, rowIn: u32, rowOut: u32, at: u32 }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
${HEAD}
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  let o = i / p.rowIn; let k = i % p.rowIn;
  dst[o * p.rowOut + p.at + k] = src[i];
}`,
    // 4 output channels per invocation (groups = 1); weights as vec4 [M/4][C][KH][KW]
    conv4: `struct P { C: u32, H: u32, W: u32, M4: u32, OH: u32, OW: u32, KH: u32, KW: u32, sy: u32, sx: u32, dy: u32, dx: u32, pt: i32, pl: i32, M: u32, z: u32 }
@group(0) @binding(0) var<storage, read> x: array<f32>;
@group(0) @binding(1) var<storage, read> w: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> bias: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> dst: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let ox = gid.x; let oy = gid.y; let mb = gid.z;
  if (ox >= p.OW || oy >= p.OH || mb >= p.M4) { return; }
  var acc = bias[mb];
  let iy0 = i32(oy * p.sy) - p.pt; let ix0 = i32(ox * p.sx) - p.pl;
  var wi = mb * p.C * p.KH * p.KW;
  let H = i32(p.H); let W = i32(p.W);
  for (var c = 0u; c < p.C; c = c + 1u) {
    let xb = c * p.H * p.W;
    for (var ky = 0u; ky < p.KH; ky = ky + 1u) {
      let iy = iy0 + i32(ky * p.dy);
      let rowOk = iy >= 0 && iy < H;
      for (var kx = 0u; kx < p.KW; kx = kx + 1u) {
        let ix = ix0 + i32(kx * p.dx);
        if (rowOk && ix >= 0 && ix < W) { acc = acc + w[wi] * x[xb + u32(iy) * p.W + u32(ix)]; }
        wi = wi + 1u;
      }
    }
  }
  let m = mb * 4u; let plane = p.OH * p.OW; let o = oy * p.OW + ox;
  dst[m * plane + o] = acc.x;
  if (m + 1u < p.M) { dst[(m + 1u) * plane + o] = acc.y; }
  if (m + 2u < p.M) { dst[(m + 2u) * plane + o] = acc.z; }
  if (m + 3u < p.M) { dst[(m + 3u) * plane + o] = acc.w; }
}`,
    // grouped convolution: one output channel per invocation
    conv1: `struct P { C: u32, H: u32, W: u32, M: u32, OH: u32, OW: u32, KH: u32, KW: u32, sy: u32, sx: u32, dy: u32, dx: u32, pt: i32, pl: i32, Cg: u32, Mg: u32 }
@group(0) @binding(0) var<storage, read> x: array<f32>;
@group(0) @binding(1) var<storage, read> w: array<f32>;
@group(0) @binding(2) var<storage, read> bias: array<f32>;
@group(0) @binding(3) var<storage, read_write> dst: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let ox = gid.x; let oy = gid.y; let m = gid.z;
  if (ox >= p.OW || oy >= p.OH || m >= p.M) { return; }
  var acc = bias[m];
  let grp = m / p.Mg;
  let iy0 = i32(oy * p.sy) - p.pt; let ix0 = i32(ox * p.sx) - p.pl;
  var wi = m * p.Cg * p.KH * p.KW;
  for (var ci = 0u; ci < p.Cg; ci = ci + 1u) {
    let xb = (grp * p.Cg + ci) * p.H * p.W;
    for (var ky = 0u; ky < p.KH; ky = ky + 1u) {
      let iy = iy0 + i32(ky * p.dy);
      for (var kx = 0u; kx < p.KW; kx = kx + 1u) {
        let ix = ix0 + i32(kx * p.dx);
        if (iy >= 0 && iy < i32(p.H) && ix >= 0 && ix < i32(p.W)) { acc = acc + w[wi] * x[xb + u32(iy) * p.W + u32(ix)]; }
        wi = wi + 1u;
      }
    }
  }
  dst[(m * p.OH + oy) * p.OW + ox] = acc;
}`,
    resize: `struct P { n: u32, H: u32, W: u32, OH: u32, OW: u32, tH: u32, tW: u32, z: u32 }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read> yi: array<i32>;
@group(0) @binding(2) var<storage, read> yw: array<f32>;
@group(0) @binding(3) var<storage, read> xi: array<i32>;
@group(0) @binding(4) var<storage, read> xw: array<f32>;
@group(0) @binding(5) var<storage, read_write> dst: array<f32>;
@group(0) @binding(6) var<uniform> p: P;
${HEAD}
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  let ox = i % p.OW; let oy = (i / p.OW) % p.OH; let c = i / (p.OW * p.OH);
  let cb = c * p.H * p.W;
  var s = 0.0;
  for (var a = 0u; a < p.tH; a = a + 1u) {
    let wy = yw[oy * p.tH + a];
    let rb = cb + u32(yi[oy * p.tH + a]) * p.W;
    for (var k = 0u; k < p.tW; k = k + 1u) { s = s + wy * xw[ox * p.tW + k] * src[rb + u32(xi[ox * p.tW + k])]; }
  }
  dst[i] = s;
}`,
    pad: `struct P { n: u32, H: u32, W: u32, OH: u32, OW: u32, pt: i32, pl: i32, mode: u32, value: f32, z0: u32, z1: u32, z2: u32 }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
${HEAD}
fn pidx(i: i32, n: i32, mode: u32) -> i32 {
  if (i >= 0 && i < n) { return i; }
  if (mode == 2u) { return clamp(i, 0, n - 1); }
  if (mode == 3u) { return ((i % n) + n) % n; }
  if (n == 1) { return 0; }
  let q = 2 * (n - 1); var m = ((i % q) + q) % q; if (m >= n) { m = q - m; } return m;
}
@compute @workgroup_size(${WG}) fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let i = gidx(wg, li); if (i >= p.n) { return; }
  let ox = i32(i % p.OW); let oy = i32((i / p.OW) % p.OH); let c = i / (p.OW * p.OH);
  let iy = oy - p.pt; let ix = ox - p.pl;
  let H = i32(p.H); let W = i32(p.W);
  if (p.mode == 0u) {
    if (iy < 0 || iy >= H || ix < 0 || ix >= W) { dst[i] = p.value; return; }
    dst[i] = src[c * p.H * p.W + u32(iy) * p.W + u32(ix)];
    return;
  }
  dst[i] = src[c * p.H * p.W + u32(pidx(iy, H, p.mode)) * p.W + u32(pidx(ix, W, p.mode))];
}`,
  };
  const PAD_MODE = { constant: 0, reflect: 1, edge: 2, wrap: 3 };

  // ------------------------------------------------------------ backend
  async function create(opts) {
    const gpu = (opts && opts.gpu) || (typeof navigator !== 'undefined' && navigator.gpu);
    if (!gpu) throw new Error('WebGPU is not available');
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const lim = adapter.limits;
    const want = Math.min(lim.maxStorageBufferBindingSize, lim.maxBufferSize, 1024 * 1024 * 1024);
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: want, maxBufferSize: want } });
    // any error the GPU reports later stops the backend: the next step throws
    // a GpuError (the studio then offers the processor), never a hang
    let lost = null;
    device.lost.then((info) => { lost = lost || ('the graphics card was lost: ' + ((info && info.message) || 'device lost')); });
    device.onuncapturederror = (ev) => { lost = lost || ('the graphics card reported an error: ' + ((ev && ev.error && ev.error.message) || 'unknown')); };
    const alive = () => { if (lost) throw new GpuError(lost); };
    const info = adapter.info || {};
    const pipes = new Map();
    function pipe(name) {
      if (!pipes.has(name)) {
        const module = device.createShaderModule({ code: SHADERS[name] });
        pipes.set(name, device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } }));
      }
      return pipes.get(name);
    }
    // Memory held on the card, all of it counted:
    // - live: results in use (the run budget of upscale-net limits them),
    // - pooled: freed results kept for reuse; never more than the run limit
    //   together with live (a new buffer first destroys pooled ones to make
    //   room), and after every tile only the sizes that tile used,
    // - consts: weights and constants; after every tile only those that tile used,
    // - pending: buffers destroyed while work sent to the card may still use
    //   them (the card frees them when that work is done); above a quarter of
    //   the run limit the run waits for the card (settle).
    const pool = new Map(); // size -> [GPUBuffer]
    const USAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    let live = 0, pooled = 0, constBytes = 0, pending = 0, limit = (opts && opts.runBytes) || 1024 * 1048576;
    let usedSizes = new Set();
    // destroyed now: work already sent keeps it until done, nothing new can use it
    const retire = (b) => { flush(); pending += b.size || 0; b.destroy(); };
    function alloc(n) {
      const size = Math.max(16, Math.ceil(n * 4 / 256) * 256);
      if (size > want) throw new GpuError('a tensor is too large for this graphics card (' + Math.round(size / 1048576) + ' MB)');
      const l = pool.get(size);
      usedSizes.add(size);
      if (l && l.length) { pooled -= size; live += size; return { buf: l.pop(), size, refs: 1 }; }
      // a new buffer: pooled buffers of other sizes make room first
      if (pooled + live + size > limit) shrink(pooled + live + size - limit);
      live += size;
      return { buf: device.createBuffer({ size, usage: USAGE }), size, refs: 1 };
    }
    // destroys pooled buffers until need bytes are free: sizes this tile has
    // not used first, then the others
    function shrink(need) {
      for (const pass of [0, 1]) {
        for (const [size, l] of pool) {
          if (need <= 0) return;
          if (pass === 0 && usedSizes.has(size)) continue;
          while (l.length && need > 0) { retire(l.pop()); pooled -= size; need -= size; }
          if (!l.length) pool.delete(size);
        }
      }
    }
    function release(st) {
      if (--st.refs > 0 || st.fixed) return;
      live -= st.size;
      if (pooled + live + st.size > limit) { retire(st.buf); return; }
      if (!pool.has(st.size)) pool.set(st.size, []);
      pool.get(st.size).push(st.buf);
      pooled += st.size;
    }
    // end of a tile: drop pooled sizes and constants this tile did not use
    let tick = 1;
    const consts = new Set(); // {t, layout, st, used}
    function trim() {
      for (const [size, l] of pool) {
        if (usedSizes.has(size)) continue;
        for (const b of l) retire(b);
        pooled -= size * l.length;
        pool.delete(size);
      }
      usedSizes = new Set();
      for (const c of consts) {
        if (c.used === tick) continue;
        retire(c.st.buf);
        constBytes -= c.st.bytes;
        consts.delete(c);
        const m = constCache.get(c.t);
        if (m && m[c.layout] === c.st) delete m[c.layout];
      }
      tick++;
    }
    let enc = null, temps = [];
    const encoder = () => (enc = enc || device.createCommandEncoder());
    function flush() {
      if (!enc) return;
      device.queue.submit([enc.finish()]);
      enc = null;
      for (const b of temps) { pending += b.size || 0; b.destroy(); }
      temps = [];
    }
    function uniform(words) {
      // words: [['u'|'i'|'f', value], ...] -> 16-byte aligned buffer
      const n = Math.ceil(words.length / 4) * 4, ab = new ArrayBuffer(n * 4), dv = new DataView(ab);
      words.forEach(([t, v], i) => { if (t === 'f') dv.setFloat32(i * 4, v, true); else if (t === 'i') dv.setInt32(i * 4, v, true); else dv.setUint32(i * 4, v >>> 0, true); });
      const b = device.createBuffer({ size: ab.byteLength, usage: GPUBufferUsage.UNIFORM, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(ab));
      b.unmap();
      temps.push(b);
      return b;
    }
    function dispatch(name, bufs, uni, groups) {
      alive();
      const pl = pipe(name);
      const entries = bufs.map((b, i) => ({ binding: i, resource: { buffer: b } }));
      entries.push({ binding: bufs.length, resource: { buffer: uni } });
      const bg = device.createBindGroup({ layout: pl.getBindGroupLayout(0), entries });
      const pass = encoder().beginComputePass();
      pass.setPipeline(pl);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(groups[0], groups[1] || 1, groups[2] || 1);
      pass.end();
    }
    const lin = (n) => { const g = Math.ceil(n / WG); return [Math.min(g, 65535), Math.ceil(g / 65535)]; };
    const act = (dims, st) => ({ dims: dims.slice(), st });
    const vec8 = (a, t) => { const o = []; for (let i = 0; i < 8; i++) o.push([t, i < a.length ? a[i] : (t === 'u' ? 1 : 0)]); return o; };
    const constCache = new WeakMap();
    function constBuf(t, layout) {
      let m = constCache.get(t);
      if (!m) { m = {}; constCache.set(t, m); }
      if (m[layout]) m[layout].entry.used = tick;
      else {
        let data = t.data instanceof Float32Array ? t.data : Float32Array.from(t.data);
        if (layout === 'w4') {
          // [M][Cg][KH][KW] -> vec4 blocks [M/4][Cg][KH][KW][4]
          const [M, Cg, KH, KW] = t.dims, M4 = Math.ceil(M / 4), per = Cg * KH * KW, o = new Float32Array(M4 * per * 4);
          for (let m = 0; m < M; m++) for (let k = 0; k < per; k++) o[((m >> 2) * per + k) * 4 + (m & 3)] = data[m * per + k];
          data = o;
        } else if (layout === 'b4') { const o = new Float32Array(Math.ceil(data.length / 4) * 4); o.set(data); data = o; }
        if (!data.length) data = new Float32Array(4);
        if (data.byteLength > want) throw new GpuError('the weights of one layer are too large for this graphics card (' + Math.round(data.byteLength / 1048576) + ' MB, at most ' + Math.round(want / 1048576) + ' MB)');
        const bytes = Math.max(16, Math.ceil(data.byteLength / 16) * 16);
        const st = { buf: device.createBuffer({ size: bytes, usage: USAGE }), size: 0, refs: 1, fixed: true, bytes };
        flush();
        device.queue.writeBuffer(st.buf, 0, data.buffer, data.byteOffset, data.byteLength);
        st.entry = { t, layout, st, used: tick };
        consts.add(st.entry);
        constBytes += bytes;
        m[layout] = st;
      }
      return m[layout];
    }
    // a convolution without bias: one zero bias per weight tensor (not one per tile)
    const zeros = new WeakMap();
    function zeroBias(w) {
      if (!zeros.has(w)) zeros.set(w, NET.tensor([w.dims[0]], 'f', new Float32Array(w.dims[0])));
      return zeros.get(w);
    }
    // Resize tables: at most 0.5 MB each (upscale-net limits every side), counted
    // by the run budget of upscale-net; destroyed right after their step is sent
    function tableBuf(arr) {
      const size = Math.max(16, Math.ceil(arr.byteLength / 16) * 16);
      if (size > want || size > limit) throw new GpuError('a resize table is too large for this graphics card (' + Math.round(size / 1048576) + ' MB)');
      const b = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      flush();
      device.queue.writeBuffer(b, 0, arr.buffer, arr.byteOffset, arr.byteLength);
      temps.push(b);
      return b;
    }

    const be = {
      name: 'webgpu',
      adapterInfo: [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'WebGPU',
      maxBuffer: want,
      fromConst(t) { return act(t.dims, constBuf(t, 'plain')); },
      view(x, dims) { x.st.refs++; return act(dims, x.st); },
      free(x) { if (x && x.st && !x.freed) { x.freed = true; release(x.st); } },
      upload(data, dims) {
        const st = alloc(data.length);
        flush();
        device.queue.writeBuffer(st.buf, 0, data.buffer, data.byteOffset, data.byteLength);
        return act(dims, st);
      },
      async download(x) {
        flush();
        const n = prod(x.dims), size = Math.ceil(n * 4 / 4) * 4;
        const rb = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const e = device.createCommandEncoder();
        e.copyBufferToBuffer(x.st.buf, 0, rb, 0, size);
        device.queue.submit([e.finish()]);
        try { await rb.mapAsync(GPUMapMode.READ); } catch (e) { alive(); throw new GpuError('reading the result from the graphics card failed: ' + (e && e.message ? e.message : e)); }
        alive();
        const out = new Float32Array(rb.getMappedRange().slice(0));
        rb.unmap(); rb.destroy();
        return out;
      },
      unary(x, fn, a, b) {
        const n = prod(x.dims), st = alloc(n);
        dispatch('unary', [x.st.buf, st.buf], uniform([['u', n], ['u', UNARY.indexOf(fn)], ['f', a || 0], ['f', b || 0]]), lin(n));
        return act(x.dims, st);
      },
      binary(fn, A, B, out) {
        if (out.length > 8) throw new Error('too many dimensions');
        const n = prod(out), st = alloc(n);
        const sa = NET.bStrides(A.dims, out), sb = NET.bStrides(B.dims, out);
        dispatch('binary', [A.st.buf, B.st.buf, st.buf], uniform([['u', n], ['u', out.length], ['u', BINARY.indexOf(fn)], ['u', 0]].concat(vec8(out, 'u'), vec8(sa, 'i'), vec8(sb, 'i'))), lin(n));
        return act(out, st);
      },
      gather(x, out, off, strides) {
        const n = prod(out), st = alloc(n);
        if (n) dispatch('gather', [x.st.buf, st.buf], uniform([['u', n], ['u', out.length], ['i', off], ['u', 0]].concat(vec8(out, 'u'), vec8(strides, 'i'))), lin(n));
        return act(out, st);
      },
      concat(xs, axis, out) {
        const st = alloc(prod(out)), inner = prod(out.slice(axis + 1)), rowOut = out[axis] * inner;
        let at = 0;
        for (const x of xs) {
          const n = prod(x.dims), rowIn = x.dims[axis] * inner;
          if (n) dispatch('concat', [x.st.buf, st.buf], uniform([['u', n], ['u', rowIn], ['u', rowOut], ['u', at]]), lin(n));
          at += rowIn;
        }
        return act(out, st);
      },
      conv(x, w, b, p) {
        const [, C, H, W] = x.dims, [M, Cg, KH, KW] = w.dims, [, , OH, OW] = p.out;
        const macs = prod(p.out) * Cg * KH * KW;
        if (macs > MAX_STEP_MACS) throw new GpuError('one step is too much work for the graphics card (' + Math.round(macs / 1e9) + ' billion operations) – use a smaller tile or the processor');
        const st = alloc(prod(p.out));
        const common = [['u', C], ['u', H], ['u', W]];
        if (p.group === 1) {
          const M4 = Math.ceil(M / 4);
          const bias = constBuf(b || zeroBias(w), 'b4');
          dispatch('conv4', [x.st.buf, constBuf(w, 'w4').buf, bias.buf, st.buf], uniform(common.concat([['u', M4], ['u', OH], ['u', OW], ['u', KH], ['u', KW],
            ['u', p.strides[0]], ['u', p.strides[1]], ['u', p.dil[0]], ['u', p.dil[1]], ['i', p.pads[0]], ['i', p.pads[1]], ['u', M], ['u', 0]])),
          [Math.ceil(OW / 8), Math.ceil(OH / 8), M4]);
        } else {
          const bias = constBuf(b || zeroBias(w), 'plain');
          dispatch('conv1', [x.st.buf, constBuf(w, 'plain').buf, bias.buf, st.buf], uniform(common.concat([['u', M], ['u', OH], ['u', OW], ['u', KH], ['u', KW],
            ['u', p.strides[0]], ['u', p.strides[1]], ['u', p.dil[0]], ['u', p.dil[1]], ['i', p.pads[0]], ['i', p.pads[1]], ['u', Cg], ['u', M / p.group]])),
          [Math.ceil(OW / 8), Math.ceil(OH / 8), M]);
        }
        // one convolution per submit: the driver never gets one very long step
        flush();
        return act(p.out, st);
      },
      resize(x, out, p) {
        const [, C, H, W] = x.dims, OH = out[2], OW = out[3], n = C * OH * OW, st = alloc(n);
        const ty = resizeTaps(H, OH, p.scaleH, p), tx = resizeTaps(W, OW, p.scaleW, p);
        dispatch('resize', [x.st.buf, tableBuf(ty.idx), tableBuf(ty.w), tableBuf(tx.idx), tableBuf(tx.w), st.buf],
          uniform([['u', n], ['u', H], ['u', W], ['u', OH], ['u', OW], ['u', ty.taps], ['u', tx.taps], ['u', 0]]), lin(n));
        return act(out, st);
      },
      pad(x, out, pads, mode, value) {
        const [, C, H, W] = x.dims, OH = out[2], OW = out[3], n = C * OH * OW, st = alloc(n);
        dispatch('pad', [x.st.buf, st.buf], uniform([['u', n], ['u', H], ['u', W], ['u', OH], ['u', OW], ['i', pads[0]], ['i', pads[1]], ['u', PAD_MODE[mode]], ['f', value || 0], ['u', 0], ['u', 0], ['u', 0]]), lin(n));
        return act(out, st);
      },
      liveBytes: () => live,
      // live, pooled and constant buffers on the card
      memory: () => ({ live, pooled, consts: constBytes, pending }),
      // called by the run between steps: waits for the card when much
      // destroyed memory may still be in use by sent work
      settle() {
        if (pending <= limit / 4) return null;
        flush();
        return device.queue.onSubmittedWorkDone().then(() => { pending = 0; alive(); });
      },
      // the memory limit of one run (upscale-net budget): the pool keeps at most this much together with live
      setLimit(bytes) { if (bytes > 0) limit = bytes; },
      trim,
      // runs fn (one tile) and turns validation and out-of-memory errors of
      // the GPU calls inside into a GpuError
      async scope(fn) {
        alive();
        device.pushErrorScope('validation');
        device.pushErrorScope('out-of-memory');
        let res, err = null;
        try { res = await fn(); } catch (e) { err = e; }
        try { trim(); } catch (e) { err = err || e; }
        flush();
        const oom = await device.popErrorScope(), val = await device.popErrorScope();
        if (oom) throw new GpuError('the graphics card ran out of memory (' + oom.message + ')');
        if (val) throw new GpuError('the graphics card refused a step (' + val.message + ')');
        if (err) throw err;
        alive();
        return res;
      },
      async idle() { flush(); await device.queue.onSubmittedWorkDone(); pending = 0; },
      destroy() {
        flush();
        for (const l of pool.values()) for (const b of l) b.destroy();
        for (const c of consts) c.st.buf.destroy();
        pool.clear(); consts.clear(); pooled = 0; constBytes = 0;
        device.destroy();
      },
    };
    // compile every shader once up front: a driver problem shows here, not in the middle of a run
    for (const k of Object.keys(SHADERS)) pipe(k);
    return be;
  }

  const api = { create, SHADERS, GpuError, MAX_STEP_MACS };
  if (NODE) module.exports = api;
  return api;
}
if (typeof module === 'object' && module.exports) sbtsUpscaleGpu();
else { globalThis.SBTS.upGpu = sbtsUpscaleGpu(); globalThis.SBTS.workerParts.push(['upGpu', sbtsUpscaleGpu]); }
