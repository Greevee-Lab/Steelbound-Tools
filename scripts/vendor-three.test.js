// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { convert, names } = require('./vendor-three.js');

test('vendor-three: module wrapper to a classic script with a global THREE', () => {
  assert.deepStrictEqual(names(' a, b as c ,d '), [['a', 'a'], ['b', 'c'], ['d', 'd']]);
  assert.throws(() => names('a-b'), /unexpected name/);
  const core = ['const A = 1;', 'class B { v() { return A + 1; } }', 'const hidden = 5;', 'export { A, B, hidden };', ''].join('\n');
  const mod = ["import { A, B as BB } from './three.core.js';", "export { A } from './three.core.js';", 'class R { x() { return new BB().v() + A; } }', 'export { R as WebGLRenderer };', ''].join('\n');
  const out = convert(core, mod, { 'x.js': '00' });
  const ctx = {};
  ctx.globalThis = ctx;
  vm.runInNewContext(out, ctx);
  assert.deepStrictEqual(Object.keys(ctx.THREE).sort(), ['A', 'WebGLRenderer']);
  assert.strictEqual(new ctx.THREE.WebGLRenderer().x(), 3);
  assert.ok(Object.isFrozen(ctx.THREE));
  assert.throws(() => convert(core.replace('export {', 'export default {'), mod, {}), /unexpected/);
  assert.throws(() => convert(core, mod + '\nimport("x");', {}), /dynamic import/);
});
