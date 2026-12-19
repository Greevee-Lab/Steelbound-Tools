// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-onnx.js - reads ONNX upscale models (the open file format of many
// upscalers) for the studio's own offline upscaler. A model is data, not code:
// this is a small protobuf reader for the parts of the format a convolutional
// upscale network needs. Everything else is refused with a clear message:
//
// - files over LIMITS.maxFileBytes, external weight files, sub graphs
//   (If/Loop), sparse weights, custom operator domains,
// - operations outside OPS (for example the attention blocks of transformer
//   upscalers), more than one image input or output, inputs that are not
//   [1, 3, H, W] images.
//
// Weights in float32, float16 or bfloat16 become Float32Array; integer
// tensors (shapes, axes) become plain number arrays. The page and the worker
// use the same code (the worker gets it as source text, see upscale-run.js).
function sbtsUpscaleOnnx() {
  'use strict';
  const LIMITS = {
    maxFileBytes: 200 * 1024 * 1024,
    maxNodes: 20000,
    maxParams: 64 * 1024 * 1024,   // float values in all weights together
    maxTensorElems: 1 << 28,
    maxRank: 6,
    maxDims: 8,                    // dims listed for one tensor or value
    maxNodeIO: 64,                 // inputs or outputs of one operation
    maxGraphIO: 16,                // inputs or outputs of the whole model
    maxAttrs: 64,                  // attributes of one operation
    maxAttrList: 4096,             // values in one attribute list
    maxListValues: 1 << 22,        // numbers given one by one (not raw data) in the whole file
  };
  // Operations the studio can run (on the GPU and on the CPU).
  const OPS = new Set([
    'Conv', 'Relu', 'LeakyRelu', 'PRelu', 'Sigmoid', 'Tanh', 'Clip', 'Elu', 'HardSigmoid', 'HardSwish', 'Softplus', 'Erf', 'Neg', 'Abs', 'Sqrt', 'Exp',
    'Add', 'Sub', 'Mul', 'Div', 'Pow', 'Max', 'Min',
    'Concat', 'Split', 'Slice', 'Reshape', 'Transpose', 'Flatten', 'Squeeze', 'Unsqueeze', 'Expand',
    'DepthToSpace', 'SpaceToDepth', 'Resize', 'Upsample', 'Pad', 'BatchNormalization', 'InstanceNormalization',
    'Identity', 'Dropout', 'Cast', 'Constant', 'Shape', 'Gather', 'ConstantOfShape', 'Range', 'Floor', 'Ceil', 'Round',
    'Equal', 'Where', 'ReduceMean',
  ]);
  const FLOAT_TYPES = { 1: 'float32', 10: 'float16', 11: 'float64', 16: 'bfloat16' };
  const INT_TYPES = { 2: 'uint8', 3: 'int8', 4: 'uint16', 5: 'int16', 6: 'int32', 7: 'int64', 9: 'bool', 12: 'uint32', 13: 'uint64' };
  const UNSUPPORTED_HINT = {
    MatMul: 'transformer or attention blocks', Softmax: 'attention blocks', LayerNormalization: 'transformer blocks', Gemm: 'fully connected layers',
    ConvTranspose: 'transposed convolutions', Einsum: 'attention blocks', GridSample: 'image warping', Loop: 'loops', If: 'branches',
  };

  class ModelError extends Error {}
  const fail = (msg) => { throw new ModelError(msg); };

  // ------------------------------------------------------------ protobuf
  class Reader {
    constructor(u8, start, end) { this.b = u8; this.p = start || 0; this.end = end === undefined ? u8.length : end; }
    more() { return this.p < this.end; }
    byte() { if (this.p >= this.end) fail('the file is cut off or not an ONNX model'); return this.b[this.p++]; }
    // varint as Number (int64: exact up to +-2^53, beyond only approximately - used as "very large")
    varint() {
      const start = this.p;
      let v = 0, mul = 1, b;
      for (let i = 0; i < 7; i++) {
        b = this.byte();
        v += (b & 0x7f) * mul;
        if (!(b & 0x80)) return v;
        mul *= 128;
      }
      this.p = start;
      let big = 0n, sh = 0n;
      for (let i = 0; i < 10; i++) {
        b = this.byte();
        big |= BigInt(b & 0x7f) << sh;
        if (!(b & 0x80)) return Number(BigInt.asIntN(64, big));
        sh += 7n;
      }
      return fail('bad number in the model file');
    }
    fixed32f() { if (this.p + 4 > this.end) fail('the file is cut off'); const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 4).getFloat32(0, true); this.p += 4; return v; }
    bytes() { const n = this.varint(); if (n < 0 || this.p + n > this.end) fail('the file is cut off or not an ONNX model'); const s = this.p; this.p += n; return [s, s + n]; }
    str() { const [s, e] = this.bytes(); return new TextDecoder().decode(this.b.subarray(s, e)); }
    sub() { const [s, e] = this.bytes(); return new Reader(this.b, s, e); }
    skip(wt) {
      if (wt === 0) this.varint();
      else if (wt === 1) { this.p += 8; }
      else if (wt === 2) this.bytes();
      else if (wt === 5) { this.p += 4; }
      else fail('not an ONNX model (unknown field type ' + wt + ')');
      if (this.p > this.end) fail('the file is cut off');
    }
    // repeated scalars: packed (wire type 2) or one by one; at most max in out,
    // and every value counts against the file's budget (ctx.list)
    repeated(wt, one, out, max, ctx, what) {
      const add = (v) => {
        out.push(v);
        if (out.length > max) fail('the model lists too many values for ' + what + ' (more than ' + max + ')');
        if (ctx && ++ctx.list > LIMITS.maxListValues) fail('the model lists too many single values (more than ' + LIMITS.maxListValues + '); weights belong in raw data');
      };
      if (wt === 2) { const r = this.sub(); while (r.more()) add(one(r)); } else add(one(this));
    }
    each(fn) {
      while (this.more()) {
        const tag = this.varint(), f = Math.floor(tag / 8), wt = tag & 7;
        if (!fn(f, wt)) this.skip(wt);
      }
    }
  }
  const rv = (r) => r.varint();
  const rf = (r) => r.fixed32f();

  function half(h) {
    const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) return s * m * 5.960464477539063e-8;
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }
  const HALF = (() => { const t = new Float32Array(65536); for (let i = 0; i < 65536; i++) t[i] = half(i); return t; })();
  function bf16(h) { const u = new Uint32Array([h << 16]); return new Float32Array(u.buffer)[0]; }

  function readTensor(r, ctx) {
    const t = { name: '', dims: [], type: 1, raw: null, floats: [], ints: [], doubles: [], external: false };
    const many = LIMITS.maxListValues;
    r.each((f, wt) => {
      if (f === 1) r.repeated(wt, rv, t.dims, LIMITS.maxDims, ctx, 'the size of a tensor');
      else if (f === 2) t.type = r.varint();
      else if (f === 4) r.repeated(wt, rf, t.floats, many, ctx, 'a tensor');
      else if (f === 5 || f === 7 || f === 11) r.repeated(wt, rv, t.ints, many, ctx, 'a tensor');
      else if (f === 8) t.name = r.str();
      else if (f === 9) t.raw = r.bytes();
      else if (f === 10) {
        if (wt !== 2) r.skip(wt);
        else {
          const s = r.sub();
          while (s.more()) {
            if (s.p + 8 > s.end) fail('the file is cut off or not an ONNX model');
            t.doubles.push(new DataView(s.b.buffer, s.b.byteOffset + s.p, 8).getFloat64(0, true));
            s.p += 8;
            if (ctx && ++ctx.list > many) fail('the model lists too many single values (more than ' + many + '); weights belong in raw data');
          }
        }
      }
      else if (f === 13) { t.external = true; r.skip(wt); }
      else if (f === 14) { if (r.varint() === 1) t.external = true; }
      else return false;
      return true;
    });
    if (t.external) fail('the model keeps its weights in a separate file (external data) – use a single-file .onnx model');
    return decodeTensor(t, r.b, ctx);
  }

  function decodeTensor(t, buf, ctx) {
    let n = 1;
    for (const d of t.dims) { if (!(d >= 0) || !Number.isFinite(d)) fail('bad tensor size in ' + (t.name || 'a weight')); n *= d; }
    if (t.dims.length > LIMITS.maxRank && n > 1) fail('tensor ' + t.name + ' has ' + t.dims.length + ' dimensions');
    if (n > LIMITS.maxTensorElems) fail('tensor ' + t.name + ' is too large');
    const ft = FLOAT_TYPES[t.type], it = INT_TYPES[t.type];
    if (!ft && !it) fail('tensor ' + (t.name || '') + ' has an unsupported data type (' + t.type + ')');
    const raw = t.raw ? buf.subarray(t.raw[0], t.raw[1]) : null;
    const dv = raw ? new DataView(raw.buffer, raw.byteOffset, raw.byteLength) : null;
    let data;
    if (ft) {
      if (ctx) { ctx.params += n; if (ctx.params > LIMITS.maxParams) fail('the model is too large (more than ' + LIMITS.maxParams + ' weights)'); }
      data = new Float32Array(n);
      if (raw) {
        const sz = { 1: 4, 10: 2, 11: 8, 16: 2 }[t.type];
        if (raw.length !== n * sz) fail('tensor ' + t.name + ': size does not match its data');
        if (t.type === 1) { if ((raw.byteOffset & 3) === 0) data.set(new Float32Array(raw.buffer, raw.byteOffset, n)); else for (let i = 0; i < n; i++) data[i] = dv.getFloat32(i * 4, true); }
        else if (t.type === 10) for (let i = 0; i < n; i++) data[i] = HALF[dv.getUint16(i * 2, true)];
        else if (t.type === 16) for (let i = 0; i < n; i++) data[i] = bf16(dv.getUint16(i * 2, true));
        else for (let i = 0; i < n; i++) data[i] = dv.getFloat64(i * 8, true);
      } else {
        const src = t.type === 1 ? t.floats : t.type === 11 ? t.doubles : t.ints;
        if (src.length !== n) fail('tensor ' + t.name + ': size does not match its data');
        for (let i = 0; i < n; i++) data[i] = t.type === 10 ? HALF[src[i] & 0xffff] : t.type === 16 ? bf16(src[i] & 0xffff) : src[i];
      }
      return { name: t.name, dims: t.dims, dtype: 'f', data };
    }
    data = new Array(n);
    if (raw) {
      const sz = { 2: 1, 3: 1, 4: 2, 5: 2, 6: 4, 7: 8, 9: 1, 12: 4, 13: 8 }[t.type];
      if (raw.length !== n * sz) fail('tensor ' + t.name + ': size does not match its data');
      for (let i = 0; i < n; i++) {
        const o = i * sz;
        switch (t.type) {
          case 2: case 9: data[i] = dv.getUint8(o); break;
          case 3: data[i] = dv.getInt8(o); break;
          case 4: data[i] = dv.getUint16(o, true); break;
          case 5: data[i] = dv.getInt16(o, true); break;
          case 6: data[i] = dv.getInt32(o, true); break;
          case 12: data[i] = dv.getUint32(o, true); break;
          default: data[i] = Number(t.type === 7 ? dv.getBigInt64(o, true) : dv.getBigUint64(o, true));
        }
      }
    } else {
      if (t.ints.length !== n) fail('tensor ' + t.name + ': size does not match its data');
      for (let i = 0; i < n; i++) data[i] = t.ints[i];
    }
    return { name: t.name, dims: t.dims, dtype: 'i', data };
  }

  function readAttr(r, ctx) {
    const a = { name: '', type: 0 };
    let floats = null, ints = null;
    r.each((f, wt) => {
      if (f === 1) a.name = r.str();
      else if (f === 20) a.type = r.varint();
      else if (f === 2) a.f = r.fixed32f();
      else if (f === 3) a.i = r.varint();
      else if (f === 4) a.s = r.str();
      else if (f === 5) a.t = readTensor(r.sub(), ctx);
      else if (f === 6 || f === 11) fail('the model contains sub graphs (If / Loop), which the studio does not run');
      else if (f === 7) { floats = floats || []; r.repeated(wt, rf, floats, LIMITS.maxAttrList, ctx, 'an attribute'); }
      else if (f === 8) { ints = ints || []; r.repeated(wt, rv, ints, LIMITS.maxAttrList, ctx, 'an attribute'); }
      else if (f === 21) fail('the model uses model-local functions, which the studio does not run');
      else return false;
      return true;
    });
    if (floats) a.floats = floats;
    if (ints) a.ints = ints;
    let v;
    if (a.t) v = a.t;
    else if (a.floats) v = a.floats;
    else if (a.ints) v = a.ints;
    else if (a.f !== undefined && (a.type === 1 || a.type === 0)) v = a.f;
    else if (a.i !== undefined) v = a.i;
    else if (a.s !== undefined) v = a.s;
    else v = a.type === 7 ? [] : a.type === 6 ? [] : undefined;
    if (a.type === 1 && a.f === undefined) v = 0;
    if (a.type === 2 && a.i === undefined) v = 0;
    return [a.name, v];
  }

  function readNode(r, ctx) {
    // attrs without a prototype: names from the file are plain keys
    const n = { op: '', domain: '', name: '', inputs: [], outputs: [], attrs: Object.create(null) };
    let nAttrs = 0;
    r.each((f) => {
      if (f === 1) { n.inputs.push(r.str()); if (n.inputs.length > LIMITS.maxNodeIO) fail('an operation of the model has too many inputs (more than ' + LIMITS.maxNodeIO + ')'); }
      else if (f === 2) { n.outputs.push(r.str()); if (n.outputs.length > LIMITS.maxNodeIO) fail('an operation of the model has too many outputs (more than ' + LIMITS.maxNodeIO + ')'); }
      else if (f === 3) n.name = r.str();
      else if (f === 4) n.op = r.str();
      else if (f === 7) n.domain = r.str();
      else if (f === 5) { if (++nAttrs > LIMITS.maxAttrs) fail('an operation of the model has too many attributes'); const [k, v] = readAttr(r.sub(), ctx); n.attrs[k] = v; }
      else return false;
      return true;
    });
    return n;
  }

  // TypeProto -> {elem, dims: [number|string|null]}
  function readType(r) {
    const out = { elem: 0, dims: null };
    r.each((f) => {
      if (f !== 1) return false;
      const tr = r.sub();
      tr.each((f2) => {
        if (f2 === 1) out.elem = tr.varint();
        else if (f2 === 2) {
          out.dims = [];
          const sr = tr.sub();
          sr.each((f3) => {
            if (f3 !== 1) return false;
            const dr = sr.sub();
            let d = null;
            dr.each((f4) => {
              if (f4 === 1) d = dr.varint();
              else if (f4 === 2) d = dr.str() || null;
              else return false;
              return true;
            });
            out.dims.push(d);
            if (out.dims.length > LIMITS.maxDims) fail('the model describes a value with too many dimensions');
            return true;
          });
        } else return false;
        return true;
      });
      return true;
    });
    return out;
  }
  function readValue(r) {
    const v = { name: '', elem: 0, dims: null };
    r.each((f) => {
      if (f === 1) v.name = r.str();
      else if (f === 2) Object.assign(v, readType(r.sub()));
      else return false;
      return true;
    });
    return v;
  }

  function readGraph(r, ctx) {
    const g = { name: '', nodes: [], inits: new Map(), inputs: [], outputs: [] };
    r.each((f) => {
      if (f === 1) { g.nodes.push(readNode(r.sub(), ctx)); if (g.nodes.length > LIMITS.maxNodes) fail('the model has too many operations'); }
      else if (f === 2) g.name = r.str();
      else if (f === 5) { const t = readTensor(r.sub(), ctx); g.inits.set(t.name, t); }
      // older exports also list every weight as an input: those are counted
      // apart (below); the list itself is bounded while it is read
      else if (f === 11) { if (g.inputs.length >= LIMITS.maxGraphIO + 2 * LIMITS.maxNodes) fail('the model has too many inputs'); g.inputs.push(readValue(r.sub())); }
      else if (f === 12) { if (g.outputs.length >= LIMITS.maxGraphIO) fail('the model has too many outputs (more than ' + LIMITS.maxGraphIO + ')'); g.outputs.push(readValue(r.sub())); }
      else if (f === 15) fail('the model uses sparse weights, which the studio does not read');
      else return false;
      return true;
    });
    if (g.inputs.filter((v) => !g.inits.has(v.name)).length > LIMITS.maxGraphIO) fail('the model has too many inputs (more than ' + LIMITS.maxGraphIO + ')');
    return g;
  }

  // bytes (Uint8Array) -> {graph, opset, irVersion, producer, doc, meta, params}
  function parse(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (bytes.length > LIMITS.maxFileBytes) fail('the file is larger than ' + Math.round(LIMITS.maxFileBytes / 1048576) + ' MB');
    if (bytes.length < 16) fail('not an ONNX model (file too small)');
    // a .pth/.pt file is a zip or pickle: refuse it with a hint
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) fail('this looks like a PyTorch file (.pth / .pt, a zip archive). The studio only reads .onnx models – convert it first (see the model guide)');
    if (bytes[0] === 0x80 && bytes[1] <= 5) fail('this looks like a Python pickle (.pth / .pt). The studio only reads .onnx models – convert it first (see the model guide)');
    const ctx = { params: 0, list: 0 };
    const m = { irVersion: 0, opset: 0, producer: '', doc: '', graph: null, meta: Object.create(null), params: 0 };
    const r = new Reader(bytes);
    try {
      r.each((f) => {
        if (f === 1) m.irVersion = r.varint();
        else if (f === 2) m.producer = r.str();
        else if (f === 6) m.doc = r.str();
        else if (f === 7) { if (m.graph) fail('two graphs'); m.graph = readGraph(r.sub(), ctx); }
        else if (f === 8) {
          const o = { domain: '', version: 0 }, s = r.sub();
          s.each((f2) => { if (f2 === 1) o.domain = s.str(); else if (f2 === 2) o.version = s.varint(); else return false; return true; });
          if (o.domain === '' || o.domain === 'ai.onnx') m.opset = Math.max(m.opset, o.version);
        } else if (f === 14) {
          const kv = { key: '', value: '' }, s = r.sub();
          s.each((f2) => { if (f2 === 1) kv.key = s.str(); else if (f2 === 2) kv.value = s.str(); else return false; return true; });
          if (kv.key && Object.keys(m.meta).length < 64) m.meta[kv.key] = kv.value;
        } else if (f === 25) fail('the model uses model-local functions, which the studio does not run');
        else return false;
        return true;
      });
    } catch (e) {
      if (e instanceof ModelError) throw e;
      fail('not an ONNX model (' + (e && e.message ? e.message : e) + ')');
    }
    if (!m.graph || !m.graph.nodes.length) fail('not an ONNX model (no graph found)');
    if (!m.opset) m.opset = 11;
    if (m.irVersion < 3 || m.irVersion > 12) fail('not an ONNX model (unknown format version ' + m.irVersion + ')');
    m.params = ctx.params;
    return m;
  }

  // Structural checks: one image input [1,3,H,W], one output, known operations.
  function validate(m) {
    const g = m.graph;
    const feeds = g.inputs.filter((v) => !g.inits.has(v.name));
    if (feeds.length !== 1) fail('the model needs ' + feeds.length + ' inputs; the studio runs models with exactly one image input');
    if (g.outputs.length !== 1) fail('the model has ' + g.outputs.length + ' outputs; the studio runs models with exactly one image output');
    const inp = feeds[0];
    if (inp.elem && !FLOAT_TYPES[inp.elem]) fail('the model input is not a float image (type ' + inp.elem + ')');
    if (inp.dims && inp.dims.length !== 4) fail('the model input has ' + inp.dims.length + ' dimensions; an image model takes [1, 3, height, width]');
    if (inp.dims) {
      const [n, c] = inp.dims;
      if (typeof n === 'number' && n !== 1) fail('the model input batch size is ' + n + ' (must be 1 or free)');
      if (typeof c === 'number' && c !== 3) fail('the model takes ' + c + ' color channels; the studio runs RGB models (3 channels)');
    }
    const bad = new Map();
    for (const n of g.nodes) {
      if (n.domain && n.domain !== 'ai.onnx') bad.set(n.domain + '.' + n.op, 'custom operations');
      else if (!OPS.has(n.op)) bad.set(n.op, UNSUPPORTED_HINT[n.op] || '');
    }
    if (bad.size) {
      const list = Array.from(bad.entries()).slice(0, 6).map(([k, v]) => k + (v ? ' (' + v + ')' : '')).join(', ');
      fail('the model uses operations the studio does not run: ' + list + '. Convolutional upscalers (ESRGAN, Real-ESRGAN, Compact and similar) work; for others use an external tool and Bulk › Import upscaled folder');
    }
    // topological order and no undefined inputs
    const known = new Set(g.inits.keys());
    known.add(inp.name);
    known.add('');
    for (const n of g.nodes) {
      for (const i of n.inputs) if (!known.has(i)) fail('the model is broken (operation ' + (n.name || n.op) + ' uses ' + i + ' before it is made)');
      for (const o of n.outputs) known.add(o);
    }
    if (!known.has(g.outputs[0].name)) fail('the model is broken (its output is never made)');
    return { input: inp, output: g.outputs[0] };
  }

  const api = { LIMITS, OPS, ModelError, parse, validate, half };
  if (typeof module === 'object' && module.exports) module.exports = api;
  return api;
}
if (typeof module === 'object' && module.exports) sbtsUpscaleOnnx();
else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.upOnnx = sbtsUpscaleOnnx(); (globalThis.SBTS.workerParts = globalThis.SBTS.workerParts || []).push(['upOnnx', sbtsUpscaleOnnx]); }
