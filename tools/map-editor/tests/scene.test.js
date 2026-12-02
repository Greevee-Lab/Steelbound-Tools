// SPDX-License-Identifier: GPL-3.0-or-later
// Edit model tests for real sizes, other objects and the overlap hint, with a self-made mini game only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const LD = require('../js/core/locdata.js');
const XD = require('../js/core/xdvdfs.js');
const MV = require('../js/core/mapvar.js');
const SC = require('../js/app/scene.js');
const SG = require('./synthetic-game.js');

const memReader = (buf) => ({ size: buf.length, read: async (o, l) => new Uint8Array(buf.buffer, buf.byteOffset + o, l) });
async function map0(opts) {
  const { image } = SG.syntheticGame(opts);
  const g = await LD.openGame(await LD.imageSource(memReader(image), XD));
  return LD.loadMap(g, 0);
}
const newVariant = () => Object.assign(MV.emptyVariant(), { map: 0, name: 'n', license: 'CC0-1.0' });

test('footprints: turned like the game (x\' = x cos + z sin, z\' = -x sin + z cos), touching does not count', () => {
  const box = [{ cx: 100, cy: 0, cz: 0, hx: 100, hy: 50, hz: 20 }];
  const [r] = SC.worldRects(box, 1000, 2000, Math.PI / 2);
  assert.ok(Math.abs(r.x - 1000) < 1e-9 && Math.abs(r.z - 1900) < 1e-9, 'local +x points to world -z at 90 degrees');
  const A = { boxes: box, reach: 300 };
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 150, z: 0, yaw: 0 }), true);
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 200, z: 0, yaw: 0 }), false, 'edge to edge');
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 0, z: 35, yaw: 0 }), false, 'within the slack');
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 0, z: 15, yaw: 0 }), true);
  // turned 90 degrees: the long side now runs along z
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 210, z: 100, yaw: Math.PI / 2 }), false);
  assert.equal(SC.footprintsOverlap(A, { x: 0, z: 0, yaw: 0 }, A, { x: 150, z: 100, yaw: Math.PI / 2 }), true);
  // walls are polygons without depth: they still count (50 cm thick), crossing walls overlap, parallel ones 1 m apart not
  const W = { boxes: [{ cx: 0, cy: 100, cz: 0, hx: 300, hy: 100, hz: 0 }], reach: 300 };
  assert.equal(SC.footprintsOverlap(W, { x: 0, z: 0, yaw: 0 }, W, { x: 0, z: 0, yaw: Math.PI / 2 }), true, 'crossing walls');
  assert.equal(SC.footprintsOverlap(W, { x: 0, z: 0, yaw: 0 }, W, { x: 0, z: 100, yaw: 0 }), false, 'parallel walls 1 m apart');
});

test('display: real sizes from the shapes, stand-ins without, other objects listed with movable flag', async () => {
  const md = await map0();
  const d = SC.display(md, newVariant(), 0);
  assert.equal(d.realSizes, true);
  const p = d.parts.find((x) => x.type === 0x3ae);
  assert.deepEqual(p.size, [20, 8, 30]);
  assert.equal(p.exact, true);
  assert.equal(p.sizeFrom, 'collision');
  const q = d.parts.find((x) => x.type === 0x3b2);
  assert.deepEqual([q.exact, q.sizeFrom, q.approx], [true, 'model', false], 'no collision shape: the size of its model');
  assert.deepEqual(q.size, [24, 6, 6]);
  assert.equal(q.boxes.length, 2);
  assert.deepEqual(d.others.map((o) => [o.id, o.movable, o.exact, o.sizeFrom, o.approx]),
    [[28, true, true, 'model', true], [29, true, true, 'collision', false], [30, false, true, 'collision', false], [31, true, true, 'model', false], [32, false, false, null, false]]);
  const coll = SC.display(await map0({ noModels: true }), newVariant(), 0);
  const qc = coll.parts.find((x) => x.type === 0x3b2);
  assert.deepEqual([qc.exact, qc.size], [false, SC.SHAPES.part[0x3b2]], 'without MODEL.bin: the stand-in');
  assert.match(d.others.find((o) => o.id === 30).fixed, /keeps its own height/);
  assert.match(d.others.find((o) => o.id === 32).fixed, /special object/);
  assert.equal(d.bases[0].exact, true);
  assert.deepEqual(d.overlaps, [], 'the original layout reports nothing');
  const none = SC.display(await map0({ noShapes: true }), newVariant(), 0);
  assert.equal(none.realSizes, false);
  assert.ok(none.parts.every((x) => !x.exact) && none.overlaps.length === 0);
});

test('other objects: move, turn, reset; fixed ones refused; version 3 only with them; checksum like the client', async () => {
  const md = await map0();
  const v = newVariant();
  assert.equal(SC.moveObject(v, md, 29, 310000, 330000), '');
  assert.equal(v.format_version, 3);
  assert.deepEqual(v.objects, [{ index: 29, type: 0x348, set: MV.SET.POS, x_cm: 310000, z_cm: 330000, yaw_cdeg: 0 }]);
  assert.equal(SC.rotateObject(v, md, 29, 1500), '');
  assert.equal(v.objects[0].set, MV.SET.POS | MV.SET.YAW);
  assert.equal(v.objects[0].yaw_cdeg, 1500);
  assert.match(SC.moveObject(v, md, 30, 1, 1), /keeps its own height/);
  assert.match(SC.moveObject(v, md, 32, 1, 1), /special object/);
  assert.match(SC.moveObject(v, md, 12, 1, 1), /no object #12/, 'a building is not an "other object"');
  assert.equal(v.objects.length, 1);
  const d = SC.display(md, v, 0);
  const o = d.others.find((x) => x.id === 29);
  assert.equal(o.x, 310000); assert.equal(o.changed, MV.SET.POS | MV.SET.YAW);
  const c = MV.checksum(v);
  const back = MV.check(new TextEncoder().encode(c.text));
  assert.ok(back.ok && back.hash64 === c.hash64 && back.variant.objects.length === 1, back.error);
  // back to the original place and heading: entry gone, version 1 again
  SC.moveObject(v, md, 29, 300000, 330000);
  SC.setObjectYaw(v, md, 29, 0);
  assert.equal(v.objects.length, 0);
  assert.equal(v.format_version, 1);
  SC.moveObject(v, md, 29, 1, 2);
  SC.revertObject(v, 29);
  assert.equal(v.objects.length, 0);
  assert.equal(v.format_version, 1);
  // with single buildings and objects: version 3; without objects: 2
  SC.moveObject(v, md, 29, 5, 6);
  SC.moveBuilding(v, md, 12, 7, 8);
  assert.equal(v.format_version, 3);
  SC.revertObject(v, 29);
  assert.equal(v.format_version, 2);
  // at most 64 objects
  const many = Object.assign({}, md, { others: Array.from({ length: 70 }, (_, i) => ({ index: 100 + i, type: 0x348, flags: 0, x: 1000, z: 1000, yaw: 0 })) });
  const w = newVariant();
  for (let i = 0; i < 64; i++) assert.equal(SC.moveObject(w, many, 100 + i, 5000, 5000), '');
  assert.match(SC.moveObject(w, many, 164, 5000, 5000), /at most 64/);
});

test('overlap hint: only new overlaps of moved items, named in both directions; the game data is not changed', async () => {
  const md = await map0();
  const v = newVariant();
  const b12 = md.parts.find((p) => p.index === 12);
  SC.moveObject(v, md, 29, Math.round(b12.x), Math.round(b12.z)); // the rock onto building #12 (hangar)
  const d = SC.display(md, v, 0);
  assert.deepEqual(d.overlaps, [{ a: { kind: 'object', id: 29 }, b: { kind: 'building', id: 12 } }]);
  assert.deepEqual(SC.overlapsOf(d, { kind: 'building', id: 12 }), [{ kind: 'object', id: 29 }]);
  assert.deepEqual(SC.overlapsOf(d, { kind: 'object', id: 29 }), [{ kind: 'building', id: 12 }]);
  assert.ok(d.others.find((o) => o.id === 29).overlap && d.parts.find((p) => p.index === 12).overlap);
  assert.equal(SC.itemName({ kind: 'object', id: 29 }), 'object #29');
  // a base moved onto the fixed rock: its structure overlaps the rock; buildings carried along keep their relations
  const w = newVariant();
  const rock = md.others.find((o) => o.index === 30);
  SC.moveBase(w, md, 0, rock.x + 1500, rock.z + 1500); // the base's structure sits 15 m south-west of its centre
  const e = SC.display(md, w, 0);
  assert.ok(e.overlaps.some((p) => p.a.kind === 'base' && p.a.id === 0 && p.b.kind === 'object' && p.b.id === 30), JSON.stringify(e.overlaps));
  assert.ok(!e.overlaps.some((p) => p.a.kind === 'building' && p.b.kind === 'base' && p.b.id === 0), 'carried buildings do not overlap their own base anew');
  // the original objects stay untouched
  assert.equal(rock.x, 306000);
});

test('overlap hint: sizes from models count like collision shapes, piece by piece', async () => {
  const md = await map0();
  const huts = md.parts.find((p) => p.type === 0x3b2); // two huts 14 m apart (model, no collision shape)
  const c = Math.cos(huts.yaw), s = Math.sin(huts.yaw);
  const at = (lx, lz) => [Math.round(huts.x + lx * c + lz * s), Math.round(huts.z - lx * s + lz * c)]; // the game's turn
  // the shed (object #31, 12 x 8 m from its model) onto the second hut
  const v = newVariant();
  SC.moveObject(v, md, 31, ...at(900, 100));
  const d = SC.display(md, v, 0);
  assert.deepEqual(SC.overlapsOf(d, { kind: 'object', id: 31 }), [{ kind: 'building', id: huts.index }]);
  // between the huts, turned like them: no overlap - the huts are two boxes, not one block
  const w = newVariant();
  SC.moveObject(w, md, 31, ...at(0, 0));
  SC.setObjectYaw(w, md, 31, MV.radToCdeg(huts.yaw));
  const e = SC.display(md, w, 0);
  assert.deepEqual(SC.overlapsOf(e, { kind: 'object', id: 31 }), []);
});
