// SPDX-License-Identifier: GPL-3.0-or-later
// onnx-writer.js - writes small ONNX models for the tests (protobuf encoding
// of ModelProto / GraphProto / NodeProto / TensorProto): tiny upscalers made
// of known operations, and models the studio must refuse.
'use strict';

function varint(n) {
  const out = [];
  let v = BigInt.asUintN(64, BigInt(n));
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
}
const tag = (f, wt) => varint(f * 8 + wt);
const enc = new TextEncoder();
// no spread of large arrays (call stack limit): copy element by element
function put(out, ...parts) { for (const p of parts) for (let i = 0; i < p.length; i++) out.push(p[i]); return out; }
function lenField(f, bytes) { return put([], tag(f, 2), varint(bytes.length), bytes); }
const str = (f, s) => lenField(f, Array.from(enc.encode(s)));
const vint = (f, n) => [...tag(f, 0), ...varint(n)];
function f32(f, x) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, x, true); return [...tag(f, 5), ...b]; }

// t: {name, dims, data (numbers), type: 'f' (float32) | 'h' (float16) | 'i' (int64)}
function tensor(t) {
  const out = [];
  for (const d of t.dims) put(out, vint(1, d));
  const type = t.type === 'i' ? 7 : t.type === 'h' ? 10 : 1;
  put(out, vint(2, type));
  if (t.name) put(out, str(8, t.name));
  let raw;
  if (type === 7) { raw = new Uint8Array(t.data.length * 8); const dv = new DataView(raw.buffer); t.data.forEach((v, i) => dv.setBigInt64(i * 8, BigInt(v), true)); }
  else if (type === 10) { raw = new Uint8Array(t.data.length * 2); const dv = new DataView(raw.buffer); t.data.forEach((v, i) => dv.setUint16(i * 2, toHalf(v), true)); }
  else { raw = new Uint8Array(new Float32Array(t.data).buffer); }
  put(out, lenField(9, Array.from(raw)));
  if (t.external) put(out, vint(14, 1));
  return out;
}
function toHalf(v) {
  const f = new Float32Array([v]), u = new Uint32Array(f.buffer)[0];
  const s = (u >>> 16) & 0x8000, e = ((u >>> 23) & 0xff) - 127 + 15, m = u & 0x7fffff;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7c00;
  return s | (e << 10) | Math.round(m / 8192);
}
// attribute value: number (int), {f: x} float, [ints], {floats: [...]}, string, {t: tensor}
function attr(name, v) {
  const out = [...str(1, name)];
  if (typeof v === 'string') put(out, vint(20, 3), lenField(4, Array.from(enc.encode(v))));
  else if (typeof v === 'number') put(out, vint(20, 2), vint(3, v));
  else if (Array.isArray(v)) { put(out, vint(20, 7)); const p = []; for (const x of v) put(p, varint(x)); put(out, lenField(8, p)); }
  else if (v && v.f !== undefined) put(out, vint(20, 1), f32(2, v.f));
  else if (v && v.floats) { put(out, vint(20, 6)); const p = []; for (const x of v.floats) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, x, true); put(p, b); } put(out, lenField(7, p)); }
  else if (v && v.t) put(out, vint(20, 4), lenField(5, tensor(v.t)));
  else if (v && v.graph) put(out, vint(20, 5), lenField(6, []));
  return out;
}
function node(n) {
  const out = [];
  for (const i of n.inputs) put(out, str(1, i));
  for (const o of n.outputs) put(out, str(2, o));
  if (n.name) put(out, str(3, n.name));
  put(out, str(4, n.op));
  for (const [k, v] of Object.entries(n.attrs || {})) put(out, lenField(5, attr(k, v)));
  if (n.domain) put(out, str(7, n.domain));
  return out;
}
function valueInfo(v) {
  const dims = [];
  for (const d of v.dims) put(dims, lenField(1, typeof d === 'number' ? vint(1, d) : str(2, d)));
  const tt = [...vint(1, v.elem || 1), ...lenField(2, dims)];
  return [...str(1, v.name), ...lenField(2, lenField(1, tt))];
}
// m: {nodes, inits, inputs, outputs, opset, ir}
function model(m) {
  const g = [];
  for (const n of m.nodes) put(g, lenField(1, node(n)));
  put(g, str(2, 'test'));
  for (const t of m.inits || []) put(g, lenField(5, tensor(t)));
  for (const v of m.inputs) put(g, lenField(11, valueInfo(v)));
  for (const v of m.outputs) put(g, lenField(12, valueInfo(v)));
  const out = put([], vint(1, m.ir || 8), str(2, 'test-writer'), lenField(7, g), lenField(8, put([], str(1, ''), vint(2, m.opset || 17))));
  return new Uint8Array(out);
}

// A tiny 2x upscaler: conv 3->12 (3x3), LeakyRelu, DepthToSpace(2, CRD), plus nearest-upscaled input.
// Deterministic weights from a seed.
function tinyUpscaler(opts) {
  const o = Object.assign({ factor: 2, seed: 7, half: false, mode: 'CRD' }, opts || {});
  const f = o.factor, M = 3 * f * f;
  let s = o.seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return ((s >>> 8) / 16777216 - 0.5) * 0.2; };
  const w = []; for (let i = 0; i < M * 3 * 9; i++) w.push(rnd());
  const b = []; for (let i = 0; i < M; i++) b.push(rnd());
  const type = o.half ? 'h' : 'f';
  return model({
    nodes: [
      { op: 'Conv', inputs: ['input', 'w', 'b'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'LeakyRelu', inputs: ['c'], outputs: ['a'], attrs: { alpha: { f: 0.2 } } },
      { op: 'DepthToSpace', inputs: ['a'], outputs: ['d'], attrs: { blocksize: f, mode: o.mode } },
      { op: 'Resize', inputs: ['input', '', 'scales'], outputs: ['up'], attrs: { mode: 'nearest', coordinate_transformation_mode: 'asymmetric', nearest_mode: 'floor' } },
      { op: 'Add', inputs: ['d', 'up'], outputs: ['output'] },
    ],
    inits: [{ name: 'w', dims: [M, 3, 3, 3], data: w, type }, { name: 'b', dims: [M], data: b, type }, { name: 'scales', dims: [4], data: [1, 1, f, f] }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }],
    outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
}

module.exports = { model, tensor, node, attr, tinyUpscaler, toHalf };
