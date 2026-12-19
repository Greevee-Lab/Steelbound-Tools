// SPDX-License-Identifier: GPL-3.0-or-later
// onnx-bombs.js - small hostile model files for the tests: a working 2×
// upscaler plus constant parts that would take gigabytes or minutes to
// compute, and files that try to make the reader allocate a lot. The studio
// must refuse every one of them quickly and without taking much memory.
'use strict';
const W = require('./onnx-writer.js');

// a 2× upscaler (conv + depth to space) with extra nodes and weights
function upscalerWith(extraNodes, extraInits) {
  const M = 12, w = [], b = [];
  for (let i = 0; i < M * 27; i++) w.push(((i * 37) % 19) / 190 - 0.05);
  for (let i = 0; i < M; i++) b.push(0.01 * i);
  return W.model({
    nodes: [
      { op: 'Conv', inputs: ['input', 'w', 'b'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'DepthToSpace', inputs: ['c'], outputs: ['output'], attrs: { blocksize: 2, mode: 'CRD' } },
    ].concat(extraNodes || []),
    inits: [{ name: 'w', dims: [M, 3, 3, 3], data: w }, { name: 'b', dims: [M], data: b }].concat(extraInits || []),
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }],
    outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
}
const zeros = (n) => new Array(n).fill(0);

const BOMBS = {
  // 20 × Where on [2^14,1] × [1,2^14]: 2^28 values each
  where: () => upscalerWith(
    Array.from({ length: 20 }, (v, i) => ({ op: 'Where', inputs: ['wc', 'wx', 'wy'], outputs: ['where' + i] })),
    [{ name: 'wc', dims: [16384, 1], data: zeros(16384), type: 'i' }, { name: 'wx', dims: [1, 16384], data: zeros(16384) }, { name: 'wy', dims: [], data: [0] }]),
  // one Expand to 2^27 values
  expandBig: () => upscalerWith([{ op: 'Expand', inputs: ['one', 'big'], outputs: ['e'] }],
    [{ name: 'one', dims: [1], data: [1] }, { name: 'big', dims: [1], data: [1 << 27], type: 'i' }]),
  // 2000 × Expand to 2^20 values: each is allowed, together they are too much
  expandMany: () => upscalerWith(Array.from({ length: 2000 }, (v, i) => ({ op: 'Expand', inputs: ['one', 'mid'], outputs: ['e' + i] })),
    [{ name: 'one', dims: [1], data: [1] }, { name: 'mid', dims: [1], data: [1 << 20], type: 'i' }]),
  // Gather of 4096 rows of 65536 values (2^28)
  gather: () => upscalerWith([{ op: 'Gather', inputs: ['gd', 'gi'], outputs: ['g'], attrs: { axis: 0 } }],
    [{ name: 'gd', dims: [2, 65536], data: zeros(131072) }, { name: 'gi', dims: [4096], data: zeros(4096), type: 'i' }]),
  // Range of 16 million integers, concatenated 60 times
  concatInt: () => upscalerWith([
    { op: 'Range', inputs: ['r0', 'r1', 'r2'], outputs: ['r'] },
    { op: 'Concat', inputs: new Array(60).fill('r'), outputs: ['cc'], attrs: { axis: 0 } },
  ], [{ name: 'r0', dims: [], data: [0], type: 'i' }, { name: 'r1', dims: [], data: [(1 << 24) - 1], type: 'i' }, { name: 'r2', dims: [], data: [1], type: 'i' }]),
  // a convolution on constants: few values, a lot of work (step budget)
  convConst: () => upscalerWith([
    { op: 'Expand', inputs: ['one', 'cshape'], outputs: ['cx'] },
    { op: 'Expand', inputs: ['one', 'wshape'], outputs: ['cw'] },
    { op: 'Conv', inputs: ['cx', 'cw'], outputs: ['cy'], attrs: { kernel_shape: [9, 9], pads: [4, 4, 4, 4] } },
  ], [{ name: 'one', dims: [1], data: [1] }, { name: 'cshape', dims: [4], data: [1, 64, 256, 256], type: 'i' }, { name: 'wshape', dims: [4], data: [64, 64, 9, 9], type: 'i' }]),
  // Expand to a negative size
  negative: () => upscalerWith([{ op: 'Expand', inputs: ['one', 'neg'], outputs: ['e'] }],
    [{ name: 'one', dims: [1], data: [1] }, { name: 'neg', dims: [2], data: [-4, 5], type: 'i' }]),
};

module.exports = { upscalerWith, BOMBS };

// ------------------------------------------------------------ run-time bombs
// Models that look harmless at the small sizes of a check but whose values
// grow faster than the image (or hang) at the size of a real tile.
const I = (name, data, dims) => ({ name, dims: dims || [data.length], data, type: 'i' });
// H (and W) of the input as [1] integers
const hw = [
  { op: 'Shape', inputs: ['input'], outputs: ['shp'] },
  { op: 'Gather', inputs: ['shp', 'i2'], outputs: ['H'], attrs: { axis: 0 } },
  { op: 'Gather', inputs: ['shp', 'i3'], outputs: ['W'], attrs: { axis: 0 } },
  { op: 'Mul', inputs: ['H', 'four'], outputs: ['H4'] },
  { op: 'Mul', inputs: ['W', 'four'], outputs: ['W4'] },
  { op: 'Concat', inputs: ['one', 'three', 'H4', 'W4'], outputs: ['outSize'], attrs: { axis: 0 } },
];
const hwInits = [I('i2', [2]), I('i3', [3]), I('four', [4]), I('one', [1]), I('three', [3])];
// k images of S × S (S from the nodes before, value 'S'), summed, then scaled to 4H × 4W
function copiesOf(k, sNodes, sInits) {
  const nodes = hw.concat(sNodes, [{ op: 'Concat', inputs: ['one', 'three', 'S', 'S'], outputs: ['big'], attrs: { axis: 0 } }]);
  for (let i = 0; i < k; i++) nodes.push({ op: 'Resize', inputs: ['input', '', '', 'big'], outputs: ['r' + i], attrs: { mode: i % 2 ? 'linear' : 'nearest' } });
  let acc = 'r0';
  for (let i = 1; i < k; i++) { nodes.push({ op: 'Add', inputs: [acc, 'r' + i], outputs: ['s' + i] }); acc = 's' + i; }
  nodes.push({ op: 'Resize', inputs: [acc, '', '', 'outSize'], outputs: ['output'], attrs: { mode: 'nearest' } });
  return W.model({ nodes, inits: hwInits.concat(sInits), inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }] });
}
const RUN_BOMBS = {
  // the review's model: S = min(6600, 1 + H^6 / 1.6e8), three copies. At the
  // check sizes S stays below 430; at a real tile 3 × 523 MB
  superlinear: () => copiesOf(3, [
    { op: 'Mul', inputs: ['H', 'H'], outputs: ['H2'] },
    { op: 'Mul', inputs: ['H2', 'H'], outputs: ['H3'] },
    { op: 'Mul', inputs: ['H3', 'H3'], outputs: ['H6'] },
    { op: 'Div', inputs: ['H6', 'dv'], outputs: ['q'] },
    { op: 'Add', inputs: ['q', 'one'], outputs: ['q1'] },
    { op: 'Min', inputs: ['q1', 'cap'], outputs: ['S'] },
  ], [I('dv', [160000000]), I('cap', [6600])]),
  // grows only at one tile height (144): every check size looks small
  oneSize: () => copiesOf(3, [
    { op: 'Equal', inputs: ['H', 'h144'], outputs: ['eq'] },
    { op: 'Mul', inputs: ['eq', 'cap'], outputs: ['q'] },
    { op: 'Add', inputs: ['q', 'one'], outputs: ['S'] },
  ], [I('h144', [144]), I('cap', [6599])]),
  // grows from a tile height of 100 on, except at the largest check size:
  // passes the model check, the first real tile is refused
  lateGrow: () => copiesOf(3, [
    { op: 'Sub', inputs: ['H', 'h99'], outputs: ['g0'] },
    { op: 'Min', inputs: ['g0', 'one'], outputs: ['g1'] },
    { op: 'Max', inputs: ['g1', 'zero'], outputs: ['ge'] },
    { op: 'Equal', inputs: ['H', 'hTop'], outputs: ['top'] },
    { op: 'Sub', inputs: ['one', 'top'], outputs: ['ne'] },
    { op: 'Mul', inputs: ['ge', 'ne'], outputs: ['on'] },
    { op: 'Mul', inputs: ['on', 'cap'], outputs: ['q'] },
    { op: 'Add', inputs: ['q', 'one'], outputs: ['S'] },
  ], [I('h99', [99]), I('zero', [0]), I('hTop', [416]), I('cap', [6599])]),
  // linear, but 30 copies of the image at 16 × 16: about 90 KB per pixel
  manyCopies: () => copiesOf(30, [{ op: 'Mul', inputs: ['H', 'sixteen'], outputs: ['S'] }], [I('sixteen', [16])]),
  // a size 0 next to a huge dimension: no values, but 10^12 loop passes
  zeroGather: () => upscalerWith([{ op: 'Gather', inputs: ['zg', 'zi'], outputs: ['g'], attrs: { axis: 1 } }],
    [{ name: 'zg', dims: [1e12, 1, 0], data: [] }, I('zi', [0])]),
  // the outer size is max(0, H - 90)^8 next to a size 0: no values, 0 passes at
  // the small check sizes, endless loops at a tile
  zeroLate: () => upscalerWith([
    { op: 'Shape', inputs: ['input'], outputs: ['shp'] },
    { op: 'Gather', inputs: ['shp', 'i2'], outputs: ['H'], attrs: { axis: 0 } },
    { op: 'Sub', inputs: ['H', 'n90'], outputs: ['d0'] },
    { op: 'Max', inputs: ['d0', 'zero'], outputs: ['d'] },
    { op: 'Mul', inputs: ['d', 'd'], outputs: ['d2'] },
    { op: 'Mul', inputs: ['d2', 'd2'], outputs: ['d4'] },
    { op: 'Mul', inputs: ['d4', 'd4'], outputs: ['d8'] },
    { op: 'Concat', inputs: ['d8', 'one', 'zero'], outputs: ['zs'], attrs: { axis: 0 } },
    { op: 'ConstantOfShape', inputs: ['zs'], outputs: ['zc'] },
    { op: 'Gather', inputs: ['zc', 'zi'], outputs: ['zg'], attrs: { axis: 1 } },
  ], [I('i2', [2]), I('n90', [90]), I('zero', [0]), I('one', [1]), I('zi', [0, 0, 0, 0])]),
};
// a working 2× upscaler with n more graph inputs (not weights)
function manyInputs(n) {
  const M = 12;
  return W.model({
    nodes: [
      { op: 'Conv', inputs: ['input', 'w'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
      { op: 'DepthToSpace', inputs: ['c'], outputs: ['output'], attrs: { blocksize: 2, mode: 'CRD' } },
    ],
    inits: [{ name: 'w', dims: [M, 3, 3, 3], data: new Array(M * 27).fill(0.01) }],
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }].concat(Array.from({ length: n }, (v, i) => ({ name: 'x' + i, dims: [] }))),
    outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }],
  });
}

// n images of 8H × 8H, each kept alive by a view (Reshape) until the end; the
// images themselves are freed right after their view is made
function viewsModel(n) {
  const nodes = hw.concat([
    { op: 'Mul', inputs: ['H', 'eight'], outputs: ['S'] },
    { op: 'Concat', inputs: ['one', 'three', 'S', 'S'], outputs: ['big'], attrs: { axis: 0 } },
  ]);
  for (let i = 0; i < n; i++) {
    nodes.push({ op: 'Resize', inputs: ['input', '', '', 'big'], outputs: ['r' + i], attrs: { mode: 'nearest' } });
    nodes.push({ op: 'Reshape', inputs: ['r' + i, 'flat'], outputs: ['v' + i] });
  }
  let acc = null;
  for (let i = 0; i < n; i++) {
    nodes.push({ op: 'Slice', inputs: ['v' + i, 'st0', 'st3', 'ax0'], outputs: ['p' + i] });
    if (acc) nodes.push({ op: 'Add', inputs: [acc, 'p' + i], outputs: ['a' + i] });
    acc = acc ? 'a' + i : 'p' + i;
  }
  nodes.push({ op: 'Reshape', inputs: [acc, 'rgb'], outputs: ['sum'] });
  nodes.push({ op: 'Resize', inputs: ['input', '', '', 'outSize'], outputs: ['up'], attrs: { mode: 'nearest' } });
  nodes.push({ op: 'Add', inputs: ['up', 'sum'], outputs: ['output'] });
  return W.model({ nodes, inits: hwInits.concat([I('eight', [8]), I('flat', [-1]), I('st0', [0]), I('st3', [3]), I('ax0', [0]), I('rgb', [1, 3, 1, 1])]),
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }] });
}
// n branches of a different size each (8H + i), every one freed after use:
// a GPU pool that keeps every freed buffer would grow with n
function poolLeakModel(n) {
  const nodes = hw.concat([{ op: 'Mul', inputs: ['H', 'eight'], outputs: ['S'] }]);
  let acc = null;
  for (let i = 0; i < n; i++) {
    nodes.push({ op: 'Add', inputs: ['S', 'k' + i], outputs: ['S' + i] });
    nodes.push({ op: 'Concat', inputs: ['one', 'three', 'S' + i, 'S' + i], outputs: ['big' + i], attrs: { axis: 0 } });
    nodes.push({ op: 'Resize', inputs: ['input', '', '', 'big' + i], outputs: ['r' + i], attrs: { mode: 'nearest' } });
    nodes.push({ op: 'Resize', inputs: ['r' + i, '', '', 'outSize'], outputs: ['d' + i], attrs: { mode: 'nearest' } });
    if (acc) nodes.push({ op: 'Add', inputs: [acc, 'd' + i], outputs: ['a' + i] });
    acc = acc ? 'a' + i : 'd' + i;
  }
  nodes.push({ op: 'Identity', inputs: [acc], outputs: ['output'] });
  const ks = Array.from({ length: n }, (v, i) => I('k' + i, [i]));
  return W.model({ nodes, inits: hwInits.concat([I('eight', [8])], ks), inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }] });
}
// a 2× upscaler whose result gets an integer constant [1, 3, 1, 1] added n
// times, and a value computed from the shape (the same for every tile of a size)
function intConstModel(n) {
  const M = 12, nodes = [
    { op: 'Conv', inputs: ['input', 'w'], outputs: ['c'], attrs: { kernel_shape: [3, 3], pads: [1, 1, 1, 1] } },
    { op: 'DepthToSpace', inputs: ['c'], outputs: ['a0'], attrs: { blocksize: 2, mode: 'CRD' } },
  ].concat(hw);
  for (let i = 0; i < n; i++) nodes.push({ op: 'Add', inputs: ['a' + i, 'C'], outputs: ['a' + (i + 1)] });
  nodes.push({ op: 'Add', inputs: ['a' + n, 'H4'], outputs: ['output'] });
  return W.model({ nodes, inits: hwInits.concat([{ name: 'w', dims: [M, 3, 3, 3], data: new Array(M * 27).fill(0.01) }, I('C', [1, 2, 3], [1, 3, 1, 1])]),
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }] });
}
// the review's model: 250 images of 8H × 8H kept alive by views
RUN_BOMBS.views = () => viewsModel(250);
// one channel resized to a single row of H·W·k values (cubic: 4 taps), then
// back to 4H × 4W and added to a nearest upscale: values grow only with the
// pixels, but the index and weight tables of the long side take 32 bytes per
// output position
function resizeTableModel(k) {
  const nodes = hw.concat([
    { op: 'Slice', inputs: ['input', 'st0', 'st1', 'ax1'], outputs: ['ch'] },
    { op: 'Mul', inputs: ['H', 'W'], outputs: ['HW'] },
    { op: 'Mul', inputs: ['HW', 'kk'], outputs: ['L'] },
    { op: 'Concat', inputs: ['one', 'one', 'one', 'L'], outputs: ['longSize'], attrs: { axis: 0 } },
    { op: 'Resize', inputs: ['ch', '', '', 'longSize'], outputs: ['long'], attrs: { mode: 'cubic' } },
    { op: 'Concat', inputs: ['one', 'one', 'H4', 'W4'], outputs: ['back'], attrs: { axis: 0 } },
    { op: 'Resize', inputs: ['long', '', '', 'back'], outputs: ['lb'], attrs: { mode: 'cubic' } },
    { op: 'Resize', inputs: ['input', '', '', 'outSize'], outputs: ['up'], attrs: { mode: 'nearest' } },
    { op: 'Add', inputs: ['up', 'lb'], outputs: ['output'] },
  ]);
  return W.model({ nodes, inits: hwInits.concat([I('st0', [0]), I('st1', [1]), I('ax1', [1]), I('kk', [k])]),
    inputs: [{ name: 'input', dims: [1, 3, 'h', 'w'] }], outputs: [{ name: 'output', dims: [1, 3, 'H', 'W'] }] });
}
RUN_BOMBS.resizeTable = () => resizeTableModel(380);
RUN_BOMBS.resizeTableBig = () => resizeTableModel(770);

module.exports.RUN_BOMBS = RUN_BOMBS;
module.exports.viewsModel = viewsModel;
module.exports.poolLeakModel = poolLeakModel;
module.exports.intConstModel = intConstModel;
module.exports.manyInputs = manyInputs;
module.exports.resizeTableModel = resizeTableModel;
