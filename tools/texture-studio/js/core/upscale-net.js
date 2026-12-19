// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-net.js - runs an ONNX upscale model (read by upscale-onnx.js) on a
// backend: the CPU backend here, the WebGPU backend in upscale-gpu.js, and a
// "meta" backend that only follows the sizes (to check a model before it
// runs: factor, size rules, cost, memory).
//
// Every ONNX operation is lowered to a few primitives each backend offers:
//   conv, unary, binary (with broadcasting), gather (strided copy: transpose,
//   slice, expand, depth-to-space), concat, resize, pad, view (reshape).
// Values are either constants (CPU tensors {dims, dtype 'f'|'i', data}) or
// activations of the backend (objects with .dims). Constant parts of the graph
// are computed once when the model is compiled.
function sbtsUpscaleNet() {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const ONNX = NODE ? require('./upscale-onnx.js') : globalThis.SBTS.upOnnx;
  const { ModelError } = ONNX;
  const fail = (msg) => { throw new ModelError(msg); };

  const prod = (d) => { let p = 1; for (const x of d) p *= x; return p; };
  function stridesOf(d) { const s = new Array(d.length); let k = 1; for (let i = d.length - 1; i >= 0; i--) { s[i] = k; k *= d[i]; } return s; }
  function bcastDims(a, b) {
    const r = Math.max(a.length, b.length), o = [];
    for (let i = 0; i < r; i++) {
      const da = i - (r - a.length) >= 0 ? a[i - (r - a.length)] : 1, db = i - (r - b.length) >= 0 ? b[i - (r - b.length)] : 1;
      if (da !== db && da !== 1 && db !== 1) fail('the model combines tensors of sizes that do not fit (' + a.join('×') + ' and ' + b.join('×') + ')');
      o.push(da === 1 ? db : da);
    }
    return o;
  }
  // strides of dims d read as out (0 where d is broadcast)
  function bStrides(d, out) {
    const s = stridesOf(d), r = out.length, o = new Array(r).fill(0);
    for (let i = 0; i < d.length; i++) { const j = i + r - d.length; o[j] = (d[i] === 1 && out[j] !== 1) ? 0 : s[i]; }
    return o;
  }
  const normAxis = (a, r) => { const x = a < 0 ? a + r : a; if (!(x >= 0 && x < r)) fail('bad axis ' + a); return x; };
  const tensor = (dims, dtype, data) => ({ dims: dims.slice(), dtype, data });
  const ints = (t) => Array.from(t.data, (v) => Math.trunc(v));

  // ------------------------------------------------------------ math (shared names with the GPU shaders)
  const UNARY = ['identity', 'relu', 'leakyrelu', 'sigmoid', 'tanh', 'elu', 'hardsigmoid', 'hardswish', 'softplus', 'erf', 'neg', 'abs', 'sqrt', 'exp', 'floor', 'ceil', 'round', 'clip'];
  const BINARY = ['add', 'sub', 'mul', 'div', 'pow', 'max', 'min', 'prelu', 'equal'];
  const INT_SAFE = new Set(['identity', 'relu', 'neg', 'abs', 'floor', 'ceil', 'round', 'clip']);
  function erf(x) {
    const s = x < 0 ? -1 : 1, a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
    return s * y;
  }
  function roundEven(x) { const r = Math.round(x); return (Math.abs(x % 1) === 0.5 && r % 2 !== 0) ? r - 1 : r; }
  function unaryFn(fn, a, b) {
    switch (fn) {
      case 'identity': return (x) => x;
      case 'relu': return (x) => (x > 0 ? x : 0);
      case 'leakyrelu': return (x) => (x >= 0 ? x : a * x);
      case 'sigmoid': return (x) => 1 / (1 + Math.exp(-x));
      case 'tanh': return Math.tanh;
      case 'elu': return (x) => (x >= 0 ? x : a * (Math.exp(x) - 1));
      case 'hardsigmoid': return (x) => Math.max(0, Math.min(1, a * x + b));
      case 'hardswish': return (x) => x * Math.max(0, Math.min(1, x / 6 + 0.5));
      case 'softplus': return (x) => (x > 20 ? x : Math.log1p(Math.exp(x)));
      case 'erf': return erf;
      case 'neg': return (x) => -x;
      case 'abs': return Math.abs;
      case 'sqrt': return Math.sqrt;
      case 'exp': return Math.exp;
      case 'floor': return Math.floor;
      case 'ceil': return Math.ceil;
      case 'round': return roundEven;
      case 'clip': return (x) => (x < a ? a : x > b ? b : x);
      default: return fail('unknown function ' + fn);
    }
  }
  function binaryFn(fn, isInt) {
    switch (fn) {
      case 'add': return (x, y) => x + y;
      case 'sub': return (x, y) => x - y;
      case 'mul': return (x, y) => x * y;
      case 'div': return isInt ? (x, y) => (y === 0 ? 0 : Math.trunc(x / y)) : (x, y) => x / y;
      case 'pow': return Math.pow;
      case 'max': return (x, y) => (x > y ? x : y);
      case 'min': return (x, y) => (x < y ? x : y);
      case 'prelu': return (x, s) => (x < 0 ? x * s : x);
      case 'equal': return (x, y) => (x === y ? 1 : 0);
      default: return fail('unknown function ' + fn);
    }
  }

  // ------------------------------------------------------------ resize helpers (shared with the GPU backend)
  const COORD = ['half_pixel', 'pytorch_half_pixel', 'align_corners', 'asymmetric', 'tf_half_pixel_for_nn'];
  const NEAREST = ['round_prefer_floor', 'round_prefer_ceil', 'floor', 'ceil'];
  function srcCoord(x, scale, inLen, outLen, mode) {
    switch (mode) {
      case 'half_pixel': return (x + 0.5) / scale - 0.5;
      case 'pytorch_half_pixel': return outLen > 1 ? (x + 0.5) / scale - 0.5 : 0;
      case 'align_corners': return outLen === 1 ? 0 : x * (inLen - 1) / (outLen - 1);
      case 'asymmetric': return x / scale;
      default: return (x + 0.5) / scale; // tf_half_pixel_for_nn
    }
  }
  function nearestIdx(v, mode) {
    if (mode === 'floor') return Math.floor(v);
    if (mode === 'ceil') return Math.ceil(v);
    const f = Math.floor(v);
    if (v - f === 0.5) return mode === 'round_prefer_ceil' ? f + 1 : f;
    return Math.round(v);
  }
  function cubicW(t, a) {
    const x = Math.abs(t);
    if (x <= 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
    if (x < 2) return ((a * x - 5 * a) * x + 8 * a) * x - 4 * a;
    return 0;
  }
  // Resize: every output side is limited (an upscaler needs at most a tile
  // times 8); the index and weight tables then stay below 0.5 MB per side
  const MAX_RESIZE_AXIS = 16384;
  const resizeTapsOf = (p) => (p.mode === 'nearest' ? 1 : p.mode === 'linear' ? 2 : 4);
  // bytes of the tables of one Resize (indices + weights for H and W)
  const resizeTableBytes = (out, p) => (out[2] + out[3]) * resizeTapsOf(p) * 8;
  // per output position: [indices], [weights] (taps 1, 2 or 4), indices clamped to the edge
  function resizeTaps(inLen, outLen, scale, p) {
    if (!(Number.isInteger(outLen) && outLen >= 0 && outLen <= MAX_RESIZE_AXIS)) fail('the model resizes to a side of ' + outLen + ' (at most ' + MAX_RESIZE_AXIS + ')');
    const taps = resizeTapsOf(p);
    const idx = new Int32Array(outLen * taps), w = new Float32Array(outLen * taps);
    const cl = (i) => (i < 0 ? 0 : i >= inLen ? inLen - 1 : i);
    for (let o = 0; o < outLen; o++) {
      const s = srcCoord(o, scale, inLen, outLen, p.coord);
      if (taps === 1) { idx[o] = cl(nearestIdx(s, p.nearest)); w[o] = 1; continue; }
      if (taps === 2) {
        const sc = Math.max(0, Math.min(inLen - 1, s));
        const f = Math.floor(sc), l = sc - f;
        idx[o * 2] = cl(f); idx[o * 2 + 1] = cl(f + 1); w[o * 2] = 1 - l; w[o * 2 + 1] = l;
        continue;
      }
      const f = Math.floor(s), l = s - f;
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const i = f - 1 + k;
        let wk = cubicW(l - (k - 1), p.cubicA);
        if (p.excludeOutside && (i < 0 || i >= inLen)) wk = 0;
        idx[o * 4 + k] = cl(i); w[o * 4 + k] = wk; sum += wk;
      }
      if (p.excludeOutside && sum) for (let k = 0; k < 4; k++) w[o * 4 + k] /= sum;
    }
    return { taps, idx, w };
  }
  // index of a padded position in [0, n) (pad modes for Pad and the tiler)
  function padIndex(i, n, mode) {
    if (i >= 0 && i < n) return i;
    if (mode === 'edge') return i < 0 ? 0 : n - 1;
    if (mode === 'wrap') return ((i % n) + n) % n;
    if (n === 1) return 0;
    const p = 2 * (n - 1); // reflect (no edge repeat)
    let m = ((i % p) + p) % p;
    if (m >= n) m = p - m;
    return m;
  }

  const MAX_VALUES = 1 << 27;
  const bigCheck = (n) => (!(Number.isFinite(n) && n >= 0) ? fail('the model makes a tensor of an invalid size') : n > MAX_VALUES ? fail('the model makes a tensor that is too large (' + n + ' values)') : n);
  // loop passes over dims: a dimension of size 0 still has the others looped over
  const loopsOf = (dims) => { let p = 1; for (const v of dims) p *= Math.max(v, 1); return p; };
  // number of values for dims, checked before anything is allocated; every
  // dimension and the loop passes (sizes 0 counted as 1) are limited as well
  function sizeOf(dims) {
    for (const v of dims) {
      if (!(Number.isInteger(v) && v >= 0)) fail('the model makes a tensor of an invalid size (' + dims.join('×') + ')');
      if (v > MAX_VALUES) fail('the model makes a tensor that is too large (a dimension of ' + v + ')');
    }
    if (loopsOf(dims) > MAX_VALUES) fail('the model makes a tensor that is too large (' + dims.join('×') + ')');
    return bigCheck(prod(dims));
  }

  // ------------------------------------------------------------ constant budget
  // A model is foreign data: the parts of it computed from constants alone
  // (folded once when the model is compiled, shape arithmetic on every run)
  // share one budget for values made and work done. A small file that asks for
  // gigabytes of constants is refused before the memory is taken.
  const FOLD = { maxValues: 1 << 25, maxSteps: 1 << 28, maxInts: 1 << 20 };
  function foldBudget() { return { values: 0, steps: 0 }; }
  // n values made (int values count twice: plain arrays), steps of work
  function charge(bud, n, steps, isInt) {
    // integers are shapes, axes and indices: never millions of them
    if (isInt && n > FOLD.maxInts) fail('the model makes an integer tensor that is too large (' + n + ' values)');
    bud.values += isInt ? 2 * n : n;
    bud.steps += steps;
    if (bud.values > FOLD.maxValues || bud.steps > FOLD.maxSteps) {
      fail('the model computes too much from its constants (more than ' + Math.round(FOLD.maxValues / 1048576) + ' million values or ' + Math.round(FOLD.maxSteps / 1048576) + ' million steps); a real upscale model does not need this');
    }
  }

  // ------------------------------------------------------------ CPU backend (also evaluates constants)
  // Activations are plain tensors {dims, dtype, data}.
  const CPU = {
    name: 'cpu',
    fromConst(t) { return t; },
    view(x, dims) { return tensor(dims, x.dtype, x.data); },
    free() {},
    upload(data, dims) { return tensor(dims, 'f', data); },
    download(x) { return x.data; },
    unary(x, fn, a, b) {
      const f = unaryFn(fn, a, b), n = bigCheck(x.data.length), d = x.data;
      const keepInt = x.dtype === 'i' && INT_SAFE.has(fn), out = keepInt ? new Array(n) : new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = f(d[i]);
      return tensor(x.dims, keepInt ? 'i' : 'f', out);
    },
    binary(fn, A, B, out) {
      const isInt = A.dtype === 'i' && B.dtype === 'i';
      const f = binaryFn(fn, isInt), n = sizeOf(out);
      const res = isInt || fn === 'equal' ? new Array(n) : new Float32Array(n);
      const a = A.data, b = B.data;
      if (a.length === n && b.length === n) for (let i = 0; i < n; i++) res[i] = f(a[i], b[i]);
      else if (b.length === 1 && a.length === n) { const y = b[0]; for (let i = 0; i < n; i++) res[i] = f(a[i], y); }
      else if (a.length === 1 && b.length === n) { const x = a[0]; for (let i = 0; i < n; i++) res[i] = f(x, b[i]); }
      else {
        const sa = bStrides(A.dims, out), sb = bStrides(B.dims, out), r = out.length, idx = new Array(r).fill(0);
        let ia = 0, ib = 0;
        for (let i = 0; i < n; i++) {
          res[i] = f(a[ia], b[ib]);
          for (let k = r - 1; k >= 0; k--) {
            idx[k]++; ia += sa[k]; ib += sb[k];
            if (idx[k] < out[k]) break;
            ia -= sa[k] * out[k]; ib -= sb[k] * out[k]; idx[k] = 0;
          }
        }
      }
      return tensor(out, isInt || fn === 'equal' ? 'i' : 'f', res);
    },
    gather(x, out, off, strides) {
      const n = sizeOf(out), src = x.data, res = x.dtype === 'i' ? new Array(n) : new Float32Array(n);
      const r = out.length, idx = new Array(r).fill(0);
      let s = off;
      for (let i = 0; i < n; i++) {
        res[i] = src[s];
        for (let k = r - 1; k >= 0; k--) {
          idx[k]++; s += strides[k];
          if (idx[k] < out[k]) break;
          s -= strides[k] * out[k]; idx[k] = 0;
        }
      }
      return tensor(out, x.dtype, res);
    },
    concat(xs, axis, out) {
      const isInt = xs.every((x) => x.dtype === 'i');
      const n = sizeOf(out), res = isInt ? new Array(n) : new Float32Array(n);
      const outer = prod(out.slice(0, axis)), inner = prod(out.slice(axis + 1)), rowOut = out[axis] * inner;
      let at = 0;
      for (const x of xs) {
        const row = x.dims[axis] * inner, d = x.data;
        for (let o = 0; o < outer; o++) for (let i = 0; i < row; i++) res[o * rowOut + at + i] = d[o * row + i];
        at += row;
      }
      return tensor(out, isInt ? 'i' : 'f', res);
    },
    // x [1,C,H,W], w [M, C/g, kh, kw]
    conv(x, w, b, p) {
      const [, C, H, W] = x.dims, [M, Cg, KH, KW] = w.dims, [, , OH, OW] = p.out;
      const g = p.group, Mg = M / g, [pt, pl] = p.pads, [sy, sx] = p.strides, [dy, dx] = p.dil;
      const out = new Float32Array(sizeOf(p.out)), xd = x.data, wd = w.data;
      for (let m = 0; m < M; m++) { const bv = b ? b.data[m] : 0; out.fill(bv, m * OH * OW, (m + 1) * OH * OW); }
      // fast path: 4 output channels at once (one input load, four products)
      let m0 = 0;
      if (g === 1 && sx === 1) {
        for (; m0 + 4 <= M; m0 += 4) {
          const o0 = m0 * OH * OW, o1 = o0 + OH * OW, o2 = o1 + OH * OW, o3 = o2 + OH * OW;
          for (let c = 0; c < C; c++) {
            const xb = c * H * W;
            for (let ky = 0; ky < KH; ky++) {
              for (let kx = 0; kx < KW; kx++) {
                const wi = (c * KH + ky) * KW + kx, ws = Cg * KH * KW;
                const w0 = wd[m0 * ws + wi], w1 = wd[(m0 + 1) * ws + wi], w2 = wd[(m0 + 2) * ws + wi], w3 = wd[(m0 + 3) * ws + wi];
                const ox0 = Math.max(0, pl - kx * dx), ox1 = Math.min(OW, W + pl - kx * dx);
                if (ox1 <= ox0) continue;
                for (let oy = 0; oy < OH; oy++) {
                  const iy = oy * sy - pt + ky * dy;
                  if (iy < 0 || iy >= H) continue;
                  const r = oy * OW, irow = xb + iy * W - pl + kx * dx;
                  for (let ox = ox0; ox < ox1; ox++) {
                    const v = xd[irow + ox], q = r + ox;
                    out[o0 + q] += w0 * v; out[o1 + q] += w1 * v; out[o2 + q] += w2 * v; out[o3 + q] += w3 * v;
                  }
                }
              }
            }
          }
        }
      }
      for (let m = m0; m < M; m++) {
        const grp = Math.floor(m / Mg), ob = m * OH * OW;
        for (let ci = 0; ci < Cg; ci++) {
          const c = grp * Cg + ci, xb = c * H * W;
          for (let ky = 0; ky < KH; ky++) {
            for (let kx = 0; kx < KW; kx++) {
              const wv = wd[((m * Cg + ci) * KH + ky) * KW + kx];
              if (wv === 0) continue;
              // valid output x range: 0 <= ox*sx - pl + kx*dx < W
              const ox0 = Math.max(0, Math.ceil((pl - kx * dx) / sx)), ox1 = Math.min(OW, Math.floor((W - 1 + pl - kx * dx) / sx) + 1);
              if (ox1 <= ox0) continue;
              for (let oy = 0; oy < OH; oy++) {
                const iy = oy * sy - pt + ky * dy;
                if (iy < 0 || iy >= H) continue;
                const orow = ob + oy * OW, irow = xb + iy * W - pl + kx * dx;
                if (sx === 1) for (let ox = ox0; ox < ox1; ox++) out[orow + ox] += wv * xd[irow + ox];
                else for (let ox = ox0; ox < ox1; ox++) out[orow + ox] += wv * xd[irow + ox * sx];
              }
            }
          }
        }
      }
      return tensor(p.out, 'f', out);
    },
    resize(x, out, p) {
      const [, C, H, W] = x.dims, OH = out[2], OW = out[3];
      const res = new Float32Array(sizeOf(out)), d = x.data;
      const ty = resizeTaps(H, OH, p.scaleH, p), tx = resizeTaps(W, OW, p.scaleW, p);
      for (let c = 0; c < C; c++) {
        const cb = c * H * W, ob = c * OH * OW;
        for (let oy = 0; oy < OH; oy++) {
          for (let ox = 0; ox < OW; ox++) {
            let s = 0;
            for (let a = 0; a < ty.taps; a++) {
              const wy = ty.w[oy * ty.taps + a];
              if (!wy) continue;
              const rb = cb + ty.idx[oy * ty.taps + a] * W;
              for (let k = 0; k < tx.taps; k++) s += wy * tx.w[ox * tx.taps + k] * d[rb + tx.idx[ox * tx.taps + k]];
            }
            res[ob + oy * OW + ox] = s;
          }
        }
      }
      return tensor(out, 'f', res);
    },
    // pads: [top, left, bottom, right] on H, W
    pad(x, out, pads, mode, value) {
      const [, C, H, W] = x.dims, OH = out[2], OW = out[3], [pt, pl] = pads, d = x.data;
      const res = new Float32Array(sizeOf(out));
      for (let c = 0; c < C; c++) {
        for (let oy = 0; oy < OH; oy++) {
          const iy = oy - pt, yIn = iy >= 0 && iy < H;
          const sy = mode === 'constant' ? iy : padIndex(iy, H, mode);
          for (let ox = 0; ox < OW; ox++) {
            const ix = ox - pl;
            let v;
            if (mode === 'constant') v = (yIn && ix >= 0 && ix < W) ? d[(c * H + iy) * W + ix] : value;
            else v = d[(c * H + sy) * W + padIndex(ix, W, mode)];
            res[(c * OH + oy) * OW + ox] = v;
          }
        }
      }
      return tensor(out, 'f', res);
    },
  };

  // CPU backend for constants: every operation is charged to the budget
  // before its result is allocated.
  function foldBackend(bud) {
    const conv = (p, w) => prod(p.out) * w.dims[1] * w.dims[2] * w.dims[3];
    return Object.assign(Object.create(CPU), {
      budget: bud,
      charge(n, steps, isInt) { charge(bud, n, steps === undefined ? n : steps, isInt); },
      unary(x, fn, a, b) { const n = bigCheck(x.data.length); charge(bud, n, n, x.dtype === 'i'); return CPU.unary(x, fn, a, b); },
      binary(fn, A, B, out) { const n = sizeOf(out); charge(bud, n, loopsOf(out) * Math.max(1, out.length), A.dtype === 'i' || B.dtype === 'i'); return CPU.binary(fn, A, B, out); },
      gather(x, out, off, strides) { const n = sizeOf(out); charge(bud, n, loopsOf(out) * Math.max(1, out.length), x.dtype === 'i'); return CPU.gather(x, out, off, strides); },
      concat(xs, axis, out) { const n = sizeOf(out); charge(bud, n, loopsOf(out) + xs.length * loopsOf(out.slice(0, axis)), xs.some((x) => x.dtype === 'i')); return CPU.concat(xs, axis, out); },
      conv(x, w, b, p) { const n = sizeOf(p.out); charge(bud, n, n + conv(p, w)); return CPU.conv(x, w, b, p); },
      resize(x, out, p) { const n = sizeOf(out); charge(bud, n + resizeTableBytes(out, p) / 4, n * 16 + x.dims[2] + x.dims[3]); return CPU.resize(x, out, p); },
      pad(x, out, pads, mode, value) { const n = sizeOf(out); charge(bud, n, n); return CPU.pad(x, out, pads, mode, value); },
    });
  }

  // ------------------------------------------------------------ meta backend: sizes, cost and memory only
  function metaBackend(inH) {
    const st = { macs: 0, maxConv: 0, live: 0, peak: 0, maxTensor: 0, rf: 0, ops: 0 };
    const mk = (dims, shared) => {
      const bytes = sizeOf(dims) * 4;
      if (!shared) { st.live += bytes; st.peak = Math.max(st.peak, st.live); st.maxTensor = Math.max(st.maxTensor, bytes); }
      return { dims: dims.slice(), bytes: shared ? 0 : bytes, shared: !!shared, refs: 1 };
    };
    const be = {
      name: 'meta', stats: st,
      fromConst(t) { return mk(t.dims); },
      // a view keeps the values of its base alive: they count until the base
      // and every view of it are freed
      view(x, dims) { const base = x.base || x; if (base.refs) base.refs++; return { dims: dims.slice(), bytes: 0, shared: true, base }; },
      free(x) {
        if (!x || x.freed) return;
        x.freed = true;
        const b = x.shared ? x.base : x;
        if (b && b.refs > 0 && --b.refs === 0) st.live -= b.bytes;
      },
      upload(data, dims) { return mk(dims); },
      download() { return null; },
      unary(x) { st.ops++; return mk(x.dims); },
      binary(fn, a, b, out) { st.ops++; return mk(out); },
      gather(x, out) { st.ops++; return mk(out); },
      concat(xs, axis, out) { st.ops++; return mk(out); },
      conv(x, w, b, p) {
        st.ops++;
        const macs = prod(p.out) * w.dims[1] * w.dims[2] * w.dims[3];
        st.macs += macs;
        st.maxConv = Math.max(st.maxConv, macs);
        // receptive field in input pixels: kernel radius at this resolution
        const res = x.dims[2] / inH;
        st.rf += (((w.dims[2] - 1) / 2) * p.dil[0] * p.strides[0]) / res;
        return mk(p.out);
      },
      // the index and weight tables live while the step runs
      resize(x, out, p) { st.ops++; const r = mk(out); st.peak = Math.max(st.peak, st.live + resizeTableBytes(out, p)); return r; },
      pad(x, out) { st.ops++; return mk(out); },
    };
    return be;
  }

  // ------------------------------------------------------------ lowering of ONNX operations
  // Constants derived from a constant are made once per constant (the GPU keeps
  // one buffer per tensor object, so a new object on every use would upload it again)
  const derived = new WeakMap();
  function once(t, key, make) {
    let m = derived.get(t);
    if (!m) { m = new Map(); derived.set(t, m); }
    if (!m.has(key)) m.set(key, make());
    return m.get(key);
  }
  const asFloat = (t) => (t.dtype === 'f' ? t : once(t, 'f', () => tensor(t.dims, 'f', Float32Array.from(t.data))));
  const attr = (n, k, d) => (n.attrs[k] === undefined ? d : n.attrs[k]);
  function lowerNode(node, ins, opset, be) {
    const op = node.op;
    const has = (i) => !!ins[i];
    const isAct = (i) => !!(ins[i] && ins[i].a);
    const dimsOf = (i) => (ins[i].a ? ins[i].a.dims : ins[i].c.dims);
    const A = (i) => {
      if (ins[i].a) return ins[i].a;
      const t = ins[i].c;
      if (be.name === 'cpu') return t;
      return be.fromConst(asFloat(t));
    };
    const K = (i, what) => {
      if (!ins[i]) return null;
      if (ins[i].a) fail('the model computes ' + (what || 'a parameter') + ' of ' + op + ' while it runs, which the studio does not support');
      return ins[i].c;
    };
    const one = (a) => [{ a }];
    // a constant made here: size checked and charged before it is allocated
    const made = (dims, isInt, steps) => { const n = sizeOf(dims); if (be.charge) be.charge(n, steps === undefined ? loopsOf(dims) : steps, isInt); return n; };
    const unary = (fn, a, b) => one(be.unary(A(0), fn, a, b));
    const gather = (x, out, off, strides) => be.gather(x, out, off, strides);
    switch (op) {
      case 'Identity': case 'Dropout': return one(be.view(A(0), dimsOf(0)));
      case 'Cast': {
        const to = attr(node, 'to', 1);
        if (to === 1 || to === 10 || to === 11 || to === 16) {
          if (!isAct(0) && ins[0].c.dtype === 'i') { made(ins[0].c.dims, false); return [{ a: tensor(ins[0].c.dims, 'f', Float32Array.from(ins[0].c.data)) }]; }
          return one(be.view(A(0), dimsOf(0)));
        }
        if (isAct(0)) fail('the model turns image values into integers (Cast), which the studio does not support');
        const t = ins[0].c;
        made(t.dims, true);
        return [{ a: tensor(t.dims, 'i', Array.from(t.data, (v) => (to === 9 ? (v ? 1 : 0) : Math.trunc(v)))) }];
      }
      case 'Constant': {
        const a = node.attrs;
        if (a.value && a.value.dims) { made(a.value.dims, a.value.dtype === 'i'); return [{ a: a.value }]; }
        if (typeof a.value_float === 'number') return [{ a: tensor([], 'f', Float32Array.of(a.value_float)) }];
        if (Array.isArray(a.value_floats)) { made([a.value_floats.length], false); return [{ a: tensor([a.value_floats.length], 'f', Float32Array.from(a.value_floats)) }]; }
        if (typeof a.value_int === 'number') return [{ a: tensor([], 'i', [a.value_int]) }];
        if (Array.isArray(a.value_ints)) { made([a.value_ints.length], true); return [{ a: tensor([a.value_ints.length], 'i', a.value_ints.slice()) }]; }
        return fail('unsupported Constant');
      }
      case 'Relu': return unary('relu');
      case 'LeakyRelu': return unary('leakyrelu', attr(node, 'alpha', 0.01));
      case 'Sigmoid': return unary('sigmoid');
      case 'Tanh': return unary('tanh');
      case 'Elu': return unary('elu', attr(node, 'alpha', 1));
      case 'HardSigmoid': return unary('hardsigmoid', attr(node, 'alpha', 0.2), attr(node, 'beta', 0.5));
      case 'HardSwish': return unary('hardswish');
      case 'Softplus': return unary('softplus');
      case 'Erf': return unary('erf');
      case 'Neg': return unary('neg');
      case 'Abs': return unary('abs');
      case 'Sqrt': return unary('sqrt');
      case 'Exp': return unary('exp');
      case 'Floor': return unary('floor');
      case 'Ceil': return unary('ceil');
      case 'Round': return unary('round');
      case 'Clip': {
        let lo = -3.4e38, hi = 3.4e38;
        if (opset < 11) { lo = attr(node, 'min', lo); hi = attr(node, 'max', hi); } else {
          if (has(1)) lo = K(1, 'the limits').data[0];
          if (has(2)) hi = K(2, 'the limits').data[0];
        }
        return unary('clip', lo, hi);
      }
      case 'Add': case 'Sub': case 'Mul': case 'Div': case 'Pow': case 'Max': case 'Min': case 'PRelu': case 'Equal': {
        if (ins.length !== 2 && (op === 'Max' || op === 'Min')) fail(op + ' with ' + ins.length + ' inputs is not supported');
        let db = dimsOf(1);
        // old exports give PRelu slopes as [C] for [1,C,H,W] inputs
        if (op === 'PRelu' && db.length === 1 && dimsOf(0).length === 4 && db[0] === dimsOf(0)[1] && db[0] !== dimsOf(0)[3] && db[0] > 1) db = [db[0], 1, 1];
        const out = bcastDims(dimsOf(0), db);
        let b = A(1);
        if (db === dimsOf(1)) return one(be.binary(op.toLowerCase(), A(0), b, out));
        const v = be.view(b, db), r = be.binary(op.toLowerCase(), A(0), v, out);
        be.free(v);
        return one(r);
      }
      case 'Where': {
        if (isAct(0) || isAct(1) || isAct(2)) fail('the model chooses values while it runs (Where), which the studio does not support');
        const [c, x, y] = [ins[0].c, ins[1].c, ins[2].c];
        const out = bcastDims(bcastDims(c.dims, x.dims), y.dims);
        const n = made(out, x.dtype === 'i' && y.dtype === 'i', loopsOf(out) * Math.max(1, out.length)), sc = bStrides(c.dims, out), sx = bStrides(x.dims, out), sy = bStrides(y.dims, out), st = stridesOf(out);
        const res = x.dtype === 'i' && y.dtype === 'i' ? new Array(n) : new Float32Array(n);
        for (let i = 0; i < n; i++) {
          let ic = 0, ix = 0, iy = 0, r = i;
          for (let k = 0; k < out.length; k++) { const q = Math.floor(r / st[k]); r -= q * st[k]; ic += q * sc[k]; ix += q * sx[k]; iy += q * sy[k]; }
          res[i] = c.data[ic] ? x.data[ix] : y.data[iy];
        }
        return [{ a: tensor(out, x.dtype === 'i' && y.dtype === 'i' ? 'i' : 'f', res) }];
      }
      case 'Shape': {
        const d = dimsOf(0), r = d.length;
        let s = attr(node, 'start', 0), e = attr(node, 'end', r);
        s = Math.max(0, Math.min(r, s < 0 ? s + r : s)); e = Math.max(0, Math.min(r, e < 0 ? e + r : e));
        return [{ c: tensor([Math.max(0, e - s)], 'i', d.slice(s, e)) }];
      }
      case 'ConstantOfShape': {
        const shape = ints(K(0, 'the shape'));
        const v = node.attrs.value;
        const n = made(shape, !!(v && v.dtype === 'i'));
        if (v && v.dtype === 'i') return [{ a: tensor(shape, 'i', new Array(n).fill(v.data[0])) }];
        return [{ a: tensor(shape, 'f', new Float32Array(n).fill(v ? v.data[0] : 0)) }];
      }
      case 'Range': {
        const [s, l, d] = [K(0).data[0], K(1).data[0], K(2).data[0]];
        const n = Math.max(0, Math.ceil((l - s) / d));
        if (!(n < (1 << 24))) fail('Range is too large');
        const isInt = K(0).dtype === 'i';
        made([n], isInt);
        const res = isInt ? new Array(n) : new Float32Array(n);
        for (let i = 0; i < n; i++) res[i] = s + i * d;
        return [{ a: tensor([n], isInt ? 'i' : 'f', res) }];
      }
      case 'Gather': {
        if (isAct(0) || isAct(1)) fail('the model picks values while it runs (Gather on image data), which the studio does not support');
        const x = ins[0].c, idx = ints(ins[1].c), r = x.dims.length, ax = normAxis(attr(node, 'axis', 0), r);
        const outer = prod(x.dims.slice(0, ax)), inner = prod(x.dims.slice(ax + 1)), n = x.dims[ax];
        const out = x.dims.slice(0, ax).concat(ins[1].c.dims, x.dims.slice(ax + 1));
        const res = x.dtype === 'i' ? [] : new Float32Array(made(out, false));
        if (x.dtype === 'i') made(out, true);
        let k = 0;
        for (let o = 0; o < outer; o++) for (const j0 of idx) { const j = j0 < 0 ? j0 + n : j0; if (j < 0 || j >= n) fail('Gather index out of range'); for (let i = 0; i < inner; i++) res[k++] = x.data[(o * n + j) * inner + i]; }
        return [{ a: tensor(out, x.dtype, res) }];
      }
      case 'Reshape': {
        const d = dimsOf(0), shape = ints(K(1, 'the new shape')), allowZero = attr(node, 'allowzero', 0);
        const out = shape.map((v, i) => (v === 0 && !allowZero ? d[i] : v));
        const neg = out.indexOf(-1);
        if (neg >= 0) { const rest = prod(out.filter((v, i) => i !== neg)); out[neg] = rest ? prod(d) / rest : 0; }
        if (prod(out) !== prod(d) || out.some((v) => !(v >= 0) || v !== Math.floor(v))) fail('Reshape does not fit (' + d.join('×') + ' to ' + shape.join('×') + ')');
        return one(be.view(A(0), out));
      }
      case 'Flatten': {
        const d = dimsOf(0), ax = normAxis(attr(node, 'axis', 1), d.length + 1);
        return one(be.view(A(0), [prod(d.slice(0, ax)), prod(d.slice(ax))]));
      }
      case 'Squeeze': case 'Unsqueeze': {
        const d = dimsOf(0);
        let axes = opset >= 13 ? (has(1) ? ints(K(1, 'the axes')) : null) : attr(node, 'axes', null);
        let out;
        if (op === 'Squeeze') {
          axes = axes ? axes.map((a) => normAxis(a, d.length)) : d.map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0);
          out = d.filter((v, i) => axes.indexOf(i) < 0);
        } else {
          const r = d.length + axes.length;
          axes = axes.map((a) => normAxis(a, r));
          out = [];
          let j = 0;
          for (let i = 0; i < r; i++) out.push(axes.indexOf(i) >= 0 ? 1 : d[j++]);
        }
        return one(be.view(A(0), out));
      }
      case 'Expand': {
        const d = dimsOf(0), out = bcastDims(d, ints(K(1, 'the shape')));
        if (out.length > 6) fail('tensors with more than 6 dimensions are not supported');
        return one(gather(A(0), out, 0, bStrides(d, out)));
      }
      case 'Transpose': {
        const d = dimsOf(0), r = d.length;
        if (r > 6) fail('tensors with more than 6 dimensions are not supported');
        const perm = attr(node, 'perm', d.map((v, i) => r - 1 - i)), s = stridesOf(d);
        return one(gather(A(0), perm.map((p) => d[p]), 0, perm.map((p) => s[p])));
      }
      case 'Slice': {
        const d = dimsOf(0), r = d.length;
        let starts, ends, axes, steps;
        if (opset < 10) { starts = attr(node, 'starts', []); ends = attr(node, 'ends', []); axes = attr(node, 'axes', null); steps = null; } else {
          starts = ints(K(1, 'the slice')); ends = ints(K(2, 'the slice'));
          axes = has(3) ? ints(K(3, 'the slice')) : null; steps = has(4) ? ints(K(4, 'the slice')) : null;
        }
        axes = axes || starts.map((v, i) => i);
        const st = stridesOf(d), out = d.slice(), strides = st.slice();
        let off = 0;
        axes.forEach((a0, i) => {
          const a = normAxis(a0, r), n = d[a], step = steps ? steps[i] : 1;
          if (!step) fail('Slice step 0');
          let s = starts[i], e = ends[i];
          if (s < 0) s += n; if (e < 0) e += n;
          if (step > 0) { s = Math.max(0, Math.min(n, s)); e = Math.max(0, Math.min(n, e)); } else { s = Math.max(-1, Math.min(n - 1, s)); e = Math.max(-1, Math.min(n - 1, e)); }
          out[a] = Math.max(0, Math.ceil((e - s) / step));
          off += (out[a] ? s : 0) * st[a];
          strides[a] = st[a] * step;
        });
        return one(gather(A(0), out, off, strides));
      }
      case 'Split': {
        const d = dimsOf(0), r = d.length, ax = normAxis(attr(node, 'axis', 0), r);
        let sizes = opset >= 13 ? (has(1) ? ints(K(1, 'the split')) : null) : attr(node, 'split', null);
        const nOut = node.outputs.length;
        if (!sizes) {
          const ns = attr(node, 'num_outputs', nOut), each = Math.ceil(d[ax] / ns);
          sizes = []; for (let i = 0, left = d[ax]; i < ns; i++) { sizes.push(Math.min(each, left)); left -= Math.min(each, left); }
        }
        if (sizes.reduce((a, b) => a + b, 0) !== d[ax]) fail('Split sizes do not fit');
        const st = stridesOf(d), x = A(0);
        let at = 0;
        return sizes.map((sz) => { const out = d.slice(); out[ax] = sz; const g = gather(x, out, at * st[ax], st); at += sz; return { a: g }; });
      }
      case 'Concat': {
        const r = dimsOf(0).length, ax = normAxis(attr(node, 'axis', 0), r);
        const list = ins.map((v, i) => i).filter((i) => has(i) && prod(dimsOf(i)) > 0);
        const out = dimsOf(list[0]).slice();
        out[ax] = list.reduce((s, i) => s + dimsOf(i)[ax], 0);
        for (const i of list) { const di = dimsOf(i); if (di.length !== r || di.some((v, k) => k !== ax && v !== out[k])) fail('Concat sizes do not fit'); }
        return one(be.concat(list.map(A), ax, out));
      }
      case 'DepthToSpace': case 'SpaceToDepth': {
        const d = dimsOf(0), b = attr(node, 'blocksize', 0);
        if (d.length !== 4 || !(b >= 1)) fail(op + ' needs a 4D input and a block size');
        const [N, C, H, W] = d;
        let view, perm, out;
        if (op === 'DepthToSpace') {
          if (C % (b * b)) fail('DepthToSpace channels do not fit');
          const crd = attr(node, 'mode', 'DCR') === 'CRD';
          view = crd ? [N, C / (b * b), b, b, H, W] : [N, b, b, C / (b * b), H, W];
          perm = crd ? [0, 1, 4, 2, 5, 3] : [0, 3, 4, 1, 5, 2];
          out = [N, C / (b * b), H * b, W * b];
        } else {
          if (H % b || W % b) fail('SpaceToDepth needs sizes that are multiples of ' + b);
          view = [N, C, H / b, b, W / b, b]; perm = [0, 3, 5, 1, 2, 4]; out = [N, C * b * b, H / b, W / b];
        }
        const s = stridesOf(view);
        const g = gather(A(0), perm.map((p) => view[p]), 0, perm.map((p) => s[p]));
        const v = be.view(g, out);
        be.free(g);
        return one(v);
      }
      case 'BatchNormalization': {
        const d = dimsOf(0), [sc, bi, me, va] = [K(1), K(2), K(3), K(4)], eps = attr(node, 'epsilon', 1e-5), C = d[1];
        if (!(sc && bi && me && va) || [sc, bi, me, va].some((t) => t.data.length !== C)) fail('BatchNormalization parameters do not fit');
        // scale and shift made once per set of parameters (not on every run)
        const cd = [C].concat(new Array(d.length - 2).fill(1));
        const seen = once(sc, 'bn', () => []);
        let hit = seen.find((e) => e.bi === bi && e.me === me && e.va === va && e.eps === eps && e.n === cd.length);
        if (!hit) {
          const a = new Float32Array(C), c = new Float32Array(C);
          for (let i = 0; i < C; i++) { a[i] = sc.data[i] / Math.sqrt(va.data[i] + eps); c[i] = bi.data[i] - me.data[i] * a[i]; }
          hit = { bi, me, va, eps, n: cd.length, pair: [tensor(cd, 'f', a), tensor(cd, 'f', c)] };
          if (seen.length >= 4) seen.shift();
          seen.push(hit);
        }
        const pair = hit.pair;
        const m = be.binary('mul', A(0), be.fromConst(pair[0]), d);
        const r = be.binary('add', m, be.fromConst(pair[1]), d);
        be.free(m);
        return one(r);
      }
      case 'Resize': case 'Upsample': {
        const d = dimsOf(0);
        if (d.length !== 4) fail(op + ' needs a 4D image tensor');
        let scales = null, sizes = null;
        if (op === 'Upsample') scales = opset >= 9 ? Array.from(K(1, 'the scales').data) : attr(node, 'scales', null);
        else if (opset < 11) scales = Array.from(K(1, 'the scales').data);
        else {
          if (has(2) && prod(dimsOf(2)) > 0) scales = Array.from(K(2, 'the scales').data);
          if (has(3) && prod(dimsOf(3)) > 0) sizes = ints(K(3, 'the sizes'));
        }
        if (node.attrs.axes) fail('Resize with axes is not supported');
        if (attr(node, 'antialias', 0)) fail('Resize with antialias is not supported');
        if (attr(node, 'keep_aspect_ratio_policy', 'stretch') !== 'stretch') fail('Resize with keep_aspect_ratio_policy is not supported');
        let out;
        if (sizes) { if (sizes.length !== 4) fail('Resize sizes need 4 values'); out = sizes.slice(); scales = null; }
        else if (scales) { if (scales.length !== 4) fail('Resize scales need 4 values'); out = d.map((v, i) => Math.floor(v * scales[i])); }
        else fail('Resize without scales or sizes');
        if (out[0] !== d[0] || out[1] !== d[1]) fail('Resize may only change height and width');
        if (out[2] > MAX_RESIZE_AXIS || out[3] > MAX_RESIZE_AXIS) fail('Resize to ' + out[2] + ' × ' + out[3] + ' is larger than the studio allows (at most ' + MAX_RESIZE_AXIS + ' per side); an upscaler does not need this');
        let mode = attr(node, 'mode', 'nearest');
        if (mode === 'bilinear') mode = 'linear';
        if (mode !== 'nearest' && mode !== 'linear' && mode !== 'cubic') fail('Resize mode ' + mode + ' is not supported');
        const coord = op === 'Upsample' || opset < 11 ? 'asymmetric' : attr(node, 'coordinate_transformation_mode', 'half_pixel');
        if (COORD.indexOf(coord) < 0) fail('Resize coordinate mode ' + coord + ' is not supported');
        const nearest = op === 'Upsample' || opset < 11 ? 'floor' : attr(node, 'nearest_mode', 'round_prefer_floor');
        if (NEAREST.indexOf(nearest) < 0) fail('Resize nearest mode ' + nearest + ' is not supported');
        const p = { mode, coord, nearest, cubicA: attr(node, 'cubic_coeff_a', -0.75), excludeOutside: !!attr(node, 'exclude_outside', 0),
          scaleH: scales ? scales[2] : out[2] / d[2], scaleW: scales ? scales[3] : out[3] / d[3] };
        if (out[2] === d[2] && out[3] === d[3] && p.mode === 'nearest') return one(be.view(A(0), d));
        return one(be.resize(A(0), out, p));
      }
      case 'Pad': {
        const d = dimsOf(0), r = d.length;
        let pads, mode = attr(node, 'mode', 'constant'), value = 0;
        if (opset < 11) { pads = attr(node, 'pads', []); value = attr(node, 'value', 0); } else {
          pads = ints(K(1, 'the padding'));
          if (has(2) && prod(dimsOf(2)) > 0) value = K(2).data[0];
          if (has(3)) {
            const axes = ints(K(3)).map((a) => normAxis(a, r)), full = new Array(2 * r).fill(0);
            axes.forEach((a, i) => { full[a] = pads[i]; full[a + r] = pads[i + axes.length]; });
            pads = full;
          }
        }
        if (pads.length !== 2 * r || r !== 4) fail('Pad needs a 4D image tensor');
        if (pads.some((v) => v < 0)) fail('Pad with negative values (cropping) is not supported');
        if (pads[0] || pads[1] || pads[4] || pads[5]) fail('Pad may only pad height and width');
        if (['constant', 'reflect', 'edge', 'wrap'].indexOf(mode) < 0) fail('Pad mode ' + mode + ' is not supported');
        const out = [d[0], d[1], d[2] + pads[2] + pads[6], d[3] + pads[3] + pads[7]];
        if ((mode === 'reflect' && (pads[2] >= d[2] || pads[6] >= d[2] || pads[3] >= d[3] || pads[7] >= d[3]))) fail('Pad reflect is larger than the image');
        return one(be.pad(A(0), out, [pads[2], pads[3], pads[6], pads[7]], mode, value));
      }
      case 'Conv': {
        const d = dimsOf(0), w = K(1, 'the weights'), b = has(2) ? K(2, 'the bias') : null;
        if (d.length !== 4 || w.dims.length !== 4) fail('only 2D convolutions are supported');
        if (w.dtype !== 'f') fail('integer weights are not supported');
        const g = attr(node, 'group', 1), [M, Cg, KH, KW] = w.dims;
        if (d[0] !== 1) fail('batch size must be 1');
        if (Cg * g !== d[1] || M % g) fail('Conv weights do not fit the input (' + d[1] + ' channels)');
        const strides = attr(node, 'strides', [1, 1]), dil = attr(node, 'dilations', [1, 1]);
        let pads = attr(node, 'pads', [0, 0, 0, 0]);
        const autoPad = attr(node, 'auto_pad', 'NOTSET');
        const ext = [(KH - 1) * dil[0] + 1, (KW - 1) * dil[1] + 1];
        if (autoPad === 'SAME_UPPER' || autoPad === 'SAME_LOWER') {
          const tot = [0, 1].map((i) => Math.max(0, (Math.ceil(d[2 + i] / strides[i]) - 1) * strides[i] + ext[i] - d[2 + i]));
          const lo = tot.map((t) => (autoPad === 'SAME_UPPER' ? Math.floor(t / 2) : Math.ceil(t / 2)));
          pads = [lo[0], lo[1], tot[0] - lo[0], tot[1] - lo[1]];
        } else if (autoPad === 'VALID') pads = [0, 0, 0, 0];
        const OH = Math.floor((d[2] + pads[0] + pads[2] - ext[0]) / strides[0]) + 1, OW = Math.floor((d[3] + pads[1] + pads[3] - ext[1]) / strides[1]) + 1;
        if (!(OH >= 1 && OW >= 1)) fail('the image is too small for this model');
        if (b && prod(b.dims) !== M) fail('Conv bias does not fit');
        return one(be.conv(A(0), w, b, { pads, strides, dil, group: g, out: [1, M, OH, OW] }));
      }
      case 'ReduceMean': fail('ReduceMean (normalization layers) is not supported yet'); break;
      default: fail('the operation ' + op + ' is not supported');
    }
    return null;
  }

  // Nodes that only see constants (shape arithmetic on Shape results) run on
  // the CPU and stay constants; everything else runs on the backend.
  // fold: the CPU backend with the constant budget of this compile or run.
  function evalNode(n, ins, opset, be, fold) {
    if (ins.every((v) => !v || v.c)) return lower(n, ins, opset, fold).map((o) => o && { c: o.a || o.c });
    return lower(n, ins, opset, be);
  }
  // a broken model ends with a ModelError, not with a JavaScript error
  function lower(n, ins, opset, be) {
    try {
      return lowerNode(n, ins, opset, be);
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) fail('the model is broken at ' + (n.name || n.op) + ' (' + e.message + ')');
      throw e;
    }
  }

  // ------------------------------------------------------------ compile / run
  // model: result of ONNX.parse. Folds the constant parts once.
  function compile(model) {
    const io = ONNX.validate(model);
    const g = model.graph, consts = new Map(g.inits), dyn = [], depends = new Set([io.input.name]);
    const fold = foldBackend(foldBudget());
    // last use of every constant among the constant nodes: freed after it
    const lastConst = new Map();
    g.nodes.forEach((n, i) => { for (const v of n.inputs) if (v) lastConst.set(v, i); });
    const keep = new Set();
    g.nodes.forEach((n, i) => {
      const live = n.inputs.some((v) => depends.has(v));
      if (live) { dyn.push(n); for (const v of n.inputs) if (v && !depends.has(v)) keep.add(v); for (const o of n.outputs) depends.add(o); return; }
      const ins = n.inputs.map((v) => (v === '' ? null : { c: consts.get(v) }));
      const outs = lower(n, ins, model.opset, fold);
      n.outputs.forEach((o, k) => { if (o && outs[k]) consts.set(o, outs[k].a || outs[k].c); });
      for (const v of n.inputs) if (v && lastConst.get(v) === i && !keep.has(v)) consts.delete(v);
      for (const o of n.outputs) if (o && !lastConst.has(o) && o !== io.output.name) consts.delete(o);
    });
    if (!depends.has(io.output.name)) fail('the model output does not depend on the image');
    // only the constants the image path uses stay in memory
    for (const k of Array.from(consts.keys())) if (!keep.has(k)) consts.delete(k);
    // last use of every value -> free it after that node
    const last = new Map();
    dyn.forEach((n, i) => { for (const v of n.inputs) if (v && depends.has(v)) last.set(v, i); for (const o of n.outputs) if (o && !last.has(o)) last.set(o, i); });
    last.delete(io.output.name);
    const freeAfter = dyn.map(() => []);
    for (const [v, i] of last) freeAfter[i].push(v);
    return { input: io.input.name, output: io.output.name, nodes: dyn, consts, opset: model.opset, freeAfter, model };
  }

  // ------------------------------------------------------------ memory budget of one run
  // A hard limit on the values alive at once while the model runs, on every
  // backend (CPU and GPU): every result is counted before it is made, so a model
  // whose values grow faster than the image stops with a ModelError instead of
  // taking gigabytes. Counted like the meta backend measures (a view shares
  // the values of its base: they count until the base and all its views are
  // freed), plus the input of the run.
  const RUN_BYTES = 1024 * 1048576;
  const mbText = (b) => Math.round(b / 1048576) + ' MB';
  function budgetBackend(be, maxBytes, x) {
    const own = new WeakMap();
    const st = { live: x && x.dims ? sizeOf(x.dims) * 4 : 0, peak: 0, max: maxBytes };
    st.peak = st.live;
    // extra: bytes held only while the step runs (Resize tables)
    const take = (dims, extra) => {
      const bytes = sizeOf(dims) * 4;
      if (st.live + bytes + (extra || 0) > maxBytes) fail('the model needs more memory while it runs than the studio allows (' + mbText(st.live + bytes + (extra || 0)) + ', at most ' + mbText(maxBytes) + ' for this tile)');
      return bytes;
    };
    // result -> record {bytes, refs} of the values it holds (shared by its views)
    const made = (r, bytes) => { if (r && typeof r === 'object') own.set(r, { bytes, refs: 1 }); st.live += bytes; st.peak = Math.max(st.peak, st.live); return r; };
    const counted = (k, dimsOf) => function () { const bytes = take(dimsOf.apply(null, arguments)); return made(be[k].apply(be, arguments), bytes); };
    return Object.assign(Object.create(be), {
      budget: st,
      unary: counted('unary', (x) => x.dims),
      binary: counted('binary', (fn, a, b, out) => out),
      gather: counted('gather', (x, out) => out),
      concat: counted('concat', (xs, axis, out) => out),
      conv: counted('conv', (x, w, b, p) => p.out),
      resize(x, out, p) { const bytes = take(out, resizeTableBytes(out, p)); return made(be.resize(x, out, p), bytes); },
      pad: counted('pad', (x, out) => out),
      upload: counted('upload', (data, dims) => dims),
      view(x, dims) {
        const r = be.view(x, dims), rec = own.get(x);
        if (rec && r && typeof r === 'object') { rec.refs++; own.set(r, rec); }
        return r;
      },
      free(t) {
        const rec = t && own.get(t);
        if (rec) { own.delete(t); if (--rec.refs === 0) st.live -= rec.bytes; }
        return be.free(t);
      },
    });
  }

  // Runs the net on backend be for activation x ([1,3,H,W]); returns the output activation.
  // check(): called before every operation, throws to stop (cancel).
  // opts.maxBytes: memory limit for the values of this run (default RUN_BYTES).
  // Values computed from shapes on every run (the same for every tile of one
  // size) are kept for a few sizes when they are small: the GPU then keeps
  // their buffers instead of uploading them for every tile.
  const RUN_FOLD = { sizes: 4, maxValues: 1 << 16 };
  async function run(net, raw, x, check, opts) {
    const be = budgetBackend(raw, (opts && opts.maxBytes) || RUN_BYTES, x);
    const bud = foldBudget(), fold = foldBackend(bud);
    const cache = net.runFold || (net.runFold = new Map()), key = x.dims.join('x');
    const known = cache.get(key), made = known ? null : new Map();
    const env = new Map([[net.input, { a: x }]]);
    try {
      for (let i = 0; i < net.nodes.length; i++) {
        if (check) await check(i, net.nodes.length);
        // GPU: waits for the card when destroyed buffers may still be in use
        const wait = be.settle && be.settle();
        if (wait) await wait;
        const n = net.nodes[i];
        let outs = known && known.get(i);
        if (!outs) {
          const ins = n.inputs.map((v) => (v === '' ? null : env.has(v) ? env.get(v) : net.consts.has(v) ? { c: net.consts.get(v) } : fail('missing value ' + v)));
          outs = evalNode(n, ins, net.opset, be, fold);
          if (made && outs.every((o) => !o || o.c)) made.set(i, outs);
        }
        n.outputs.forEach((o, k) => { if (o && outs[k]) env.set(o, outs[k]); });
        for (const v of net.freeAfter[i]) { const e = env.get(v); if (e && e.a && v !== net.input) be.free(e.a); env.delete(v); }
      }
    } catch (e) {
      // a run that stops (limit, cancel, error) gives back what it holds
      for (const [v, e2] of env) if (e2 && e2.a && v !== net.input) try { be.free(e2.a); } catch (e3) { /* already gone */ }
      throw e;
    }
    if (made && bud.values <= RUN_FOLD.maxValues) {
      if (cache.size >= RUN_FOLD.sizes) cache.delete(cache.keys().next().value);
      cache.set(key, made);
    }
    const out = env.get(net.output);
    if (!out || !out.a) fail('the model output is not an image');
    return out.a;
  }

  // Checks a model with the meta backend: factor, size rule, cost per input pixel.
  const ALIGNS = [1, 2, 4, 8, 16, 32, 64];
  // ESRGAN x4 (RRDB) needs about 18 million operations per pixel
  // (about 10 KB of values per pixel); maxTile: the largest tile side (input
  // pixels, context included) the studio ever runs - the tiler keeps to it
  const LIMITS = { maxMacsPerPixel: 100e6, maxBytesPerPixel: 64 * 1024, maxTile: 416, minTile: 96, growth: 1.5, maxResizeSide: MAX_RESIZE_AXIS };
  function dryRun(net, h, w) {
    const be = metaBackend(h);
    let out;
    // run() is async only for check(); the meta backend is synchronous
    const env = new Map([[net.input, { a: { dims: [1, 3, h, w], bytes: 0 } }]]), fold = foldBackend(foldBudget());
    for (let i = 0; i < net.nodes.length; i++) {
      const n = net.nodes[i];
      const ins = n.inputs.map((v) => (v === '' ? null : env.has(v) ? env.get(v) : net.consts.has(v) ? { c: net.consts.get(v) } : fail('missing value ' + v)));
      const outs = evalNode(n, ins, net.opset, be, fold);
      n.outputs.forEach((o, k) => { if (o && outs[k]) env.set(o, outs[k]); });
      for (const v of net.freeAfter[i]) { const e = env.get(v); if (e && e.a) be.free(e.a); env.delete(v); }
      out = env.get(net.output);
    }
    out = env.get(net.output);
    if (!out || !out.a) fail('the model output is not an image');
    return { dims: out.a.dims, stats: be.stats };
  }
  // memory the compiled constants (weights included) take
  function constBytes(net) {
    let b = 0;
    for (const t of net.consts.values()) if (t && t.data) b += t.data.length * (t.dtype === 'i' ? 8 : 4);
    return b;
  }
  function analyze(net) {
    let first = null, align = 0, firstErr = null;
    for (const a of ALIGNS) {
      const h = Math.max(a, Math.ceil(37 / a) * a), w = Math.max(a, Math.ceil(45 / a) * a);
      try {
        const r = dryRun(net, h, w);
        const d = r.dims;
        if (d.length !== 4 || d[0] !== 1) fail('the model output is not an image [1, 3, H, W] (' + d.join('×') + ')');
        if (d[1] !== 3) fail('the model returns ' + d[1] + ' channels; the studio runs RGB models (3 channels)');
        const f = d[2] / h;
        if (d[3] / w !== f || f !== Math.floor(f)) { if (a === ALIGNS[ALIGNS.length - 1]) fail('the output size is not a whole multiple of the input (' + h + '×' + w + ' → ' + d[2] + '×' + d[3] + ')'); continue; }
        first = { factor: f, h, w, stats: r.stats };
        align = a;
        break;
      } catch (e) {
        if (!(e instanceof ModelError)) throw e;
        if (!firstErr) firstErr = e;
        if (/channels|not an image/.test(e.message)) throw e;
      }
    }
    if (!first) throw firstErr || new ModelError('the model does not run on images');
    const f = first.factor;
    if (f !== 2 && f !== 4) fail('the model scales by ' + f + '×; the studio uses 2× and 4× models' + (f === 1 ? ' (1× clean-up models are not supported yet)' : ''));
    // second size: cost per pixel and the size rule confirmed
    const h2 = align * Math.ceil(64 / align), w2 = align * Math.ceil(80 / align);
    const r2 = dryRun(net, h2, w2);
    if (r2.dims[2] !== h2 * f || r2.dims[3] !== w2 * f) fail('the output size does not follow the input size');
    const px = h2 * w2;
    // a model is foreign data: refuse absurd cost before it ever runs (ESRGAN x4 needs about 18 million per pixel)
    const limits = (st, p) => {
      if (st.macs / p > LIMITS.maxMacsPerPixel) fail('the model needs too much computing (' + Math.round(st.macs / p / 1e6) + ' million operations per pixel, the studio allows ' + LIMITS.maxMacsPerPixel / 1e6 + ')');
      if (st.peak / p > LIMITS.maxBytesPerPixel) fail('the model needs too much memory (' + Math.round(st.peak / p / 1024) + ' KB per pixel, the studio allows ' + LIMITS.maxBytesPerPixel / 1024 + ')');
    };
    limits(r2.stats, px);
    // third size: the largest tile that ever runs. An upscaler grows with the
    // image (cost and memory per pixel stay about the same); a model whose
    // values grow faster than that would only show at the real tile size.
    // A wide model (ESRGAN x4: 64 channels at 4× size, about 1024 values per
    // input pixel) would pass the value limit of one tensor at LIMITS.maxTile;
    // its largest tile is smaller (with room to spare), it is measured there
    // and never runs above it (info.maxTile, upscale-tile tileOptions)
    const valuesPerPx = r2.stats.maxTensor / 4 / px;
    // (both sides, after the alignment, at least LIMITS.minTile: above the
    // second size, so the growth check below means something)
    const side = Math.min(LIMITS.maxTile, Math.floor(Math.sqrt(MAX_VALUES / 1.25 / Math.max(1, valuesPerPx))) + 16);
    const h3 = align * Math.floor(side / align), w3 = align * Math.floor((side - 16) / align), px3 = h3 * w3;
    if (Math.min(h3, w3) < LIMITS.minTile) fail('the model makes a tensor that is too large (' + Math.round(valuesPerPx) + ' values per pixel)');
    const r3 = dryRun(net, h3, w3);
    if (r3.dims[2] !== h3 * f || r3.dims[3] !== w3 * f) fail('the output size does not follow the input size');
    limits(r3.stats, px3);
    for (const [k, what] of [['peak', 'memory'], ['maxTensor', 'memory for one value'], ['macs', 'computing']]) {
      const a = r2.stats[k] / px, b = r3.stats[k] / px3;
      if (b > LIMITS.growth * a + 64) fail('the ' + what + ' per pixel of the model grows with the image size (' + b.toFixed(0) + ' at ' + h3 + ' × ' + w3 + ' against ' + a.toFixed(0) + ' at ' + h2 + ' × ' + w2 + '); an upscaler does not do that');
    }
    const per = (k) => Math.max(r2.stats[k] / px, r3.stats[k] / px3);
    return {
      factor: f, align, channels: 3,
      maxTile: h3,
      macsPerPixel: per('macs'),
      maxConvPerPixel: per('maxConv'),
      constBytes: constBytes(net),
      bytesPerPixel: per('peak'),
      maxTensorPerPixel: per('maxTensor'),
      receptive: Math.ceil(r2.stats.rf),
      ops: net.nodes.length,
      params: net.model.params,
    };
  }

  const api = { LIMITS, FOLD, RUN_FOLD, RUN_BYTES, budgetBackend, loopsOf, foldBackend, foldBudget, sizeOf, compile, run, analyze, dryRun, CPU, metaBackend, lowerNode, UNARY, BINARY, resizeTaps, resizeTableBytes, padIndex, srcCoord, nearestIdx, cubicW, erf, prod, stridesOf, bStrides, tensor };
  if (NODE) module.exports = api;
  return api;
}
if (typeof module === 'object' && module.exports) sbtsUpscaleNet();
else { globalThis.SBTS.upNet = sbtsUpscaleNet(); globalThis.SBTS.workerParts.push(['upNet', sbtsUpscaleNet]); }
