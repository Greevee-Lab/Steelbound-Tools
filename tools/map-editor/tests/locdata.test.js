// SPDX-License-Identifier: GPL-3.0-or-later
// Game data reader and edit model tests with a self-made mini game only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const LD = require('../js/core/locdata.js');
const XD = require('../js/core/xdvdfs.js');
const MV = require('../js/core/mapvar.js');
const SC = require('../js/app/scene.js');
const SG = require('./synthetic-game.js');

const memReader = (buf) => ({ size: buf.length, read: async (o, l) => new Uint8Array(buf.buffer, buf.byteOffset + o, l) });

async function openSynthetic(opts) {
  const { image } = SG.syntheticGame(opts);
  return LD.openGame(await LD.imageSource(memReader(image), XD));
}

test('image: recognises the made-up release and reads maps, starts, ground, container tables', async () => {
  const g = await openSynthetic();
  const m0 = await LD.loadMap(g, 0);
  assert.equal(m0.bases.length, 3);
  assert.equal(m0.parts.length, 15);
  assert.deepEqual(m0.bases.map((b) => b.baseId), [0, 1, 2]);
  assert.deepEqual(m0.bases.map((b) => b.strength), [300, 999, 120]);
  assert.equal(m0.bases[0].x, 300000);
  assert.ok(m0.starts && m0.starts.length === 10 && m0.startsEnabled);
  assert.ok(m0.ground && m0.ground.length === LD.GRID * LD.GRID);
  assert.ok(Math.abs(LD.heightAt(m0.ground, 0, 0) - SG.groundHeight(0, 0, 0)) < 0.01);
  assert.ok(Math.abs(LD.heightAt(m0.ground, 5000 * 10, 5000 * 20) - SG.groundHeight(10, 20, 0)) < 0.01);
  assert.deepEqual(m0.ctc.home, [0, 2]);
  assert.equal(m0.ctc.sides[0], 1);
  const m1 = await LD.loadMap(g, 1);
  assert.equal(m1.ground, null, 'no ground file -> flat');
  assert.deepEqual(m1.bases.map((b) => b.baseId), [0, 3]);
  const m2 = await LD.loadMap(g, 2);
  assert.equal(m2.starts, null, 'no start file');
  const m9 = await LD.loadMap(g, 9);
  assert.equal(m9.bases.length, 0);
});

test('image: other releases and other games are refused', async () => {
  await assert.rejects(openSynthetic({ badCall: true }), /not supported/);
  await assert.rejects(openSynthetic({ titleId: 0x43430002 }), /Steel Battalion/);
  await assert.rejects(openSynthetic({ titleId: 0x12345678 }), /not Line of Contact/);
  await assert.rejects(LD.imageSource(memReader(Buffer.alloc(200000)), XD), /not an Xbox game image/);
});

test('unpacked folder: picked game folder or its parent, case-insensitive', async () => {
  const { tree } = SG.syntheticGame();
  const entries = [];
  const walk = (node, p) => { for (const k of Object.keys(node)) { const v = node[k]; if (Buffer.isBuffer(v)) entries.push({ path: p + k, file: v }); else walk(v, p + k + '/'); } };
  walk(tree, 'MyGames/LoC/');
  entries.push({ path: 'MyGames/other/default.xbe.txt', file: Buffer.from('x') });
  const src = LD.folderSource(entries, async (b) => new Uint8Array(b));
  const g = await LD.openGame(src);
  const m0 = await LD.loadMap(g, 0);
  assert.equal(m0.bases.length, 3);
  assert.ok(m0.ground);
});

test('parsers refuse damaged data', () => {
  assert.throws(() => LD.parseXbe(new Uint8Array(100)), /not an Xbox program/);
  assert.equal(LD.parseGround(new Uint8Array(10)), null);
  const g = SG.gnd(0);
  g.writeFloatLE(NaN, 400);
  assert.equal(LD.parseGround(new Uint8Array(g)), null);
  assert.equal(LD.parseRstart(new Uint8Array(10)), null);
});

test('edit model: move, turn, side, strength, revert; buildings follow; limits', async () => {
  const g = await openSynthetic();
  const md = await LD.loadMap(g, 0);
  const v = MV.emptyVariant();
  Object.assign(v, { map: 0, name: 'Edit test', license: 'CC0-1.0' });
  assert.equal(SC.moveBase(v, md, 1, 500000.4, 600000.6), '');
  assert.deepEqual(v.bases[0], { id: 1, set: MV.SET.POS, x_cm: 500000, z_cm: 600001, yaw_cdeg: 0, side: 0, strength: 0 });
  let d = SC.display(md, v, 0);
  const b1 = d.bases.find((b) => b.id === 1);
  assert.deepEqual([b1.x, b1.z, b1.ox], [500000, 600001, 700000]);
  assert.equal(d.parts.filter((p) => p.moved).length, 5, 'ring + core building moved');
  // moving back to the original clears the change
  SC.moveBase(v, md, 1, 700000, 900000);
  assert.equal(v.bases.length, 0);
  // turn: Q/E steps, wrap around, back to original clears
  SC.rotateBase(v, md, 0, -1500);
  assert.equal(v.bases[0].yaw_cdeg, 34500);
  SC.rotateBase(v, md, 0, 1500);
  assert.equal(v.bases.length, 0);
  // side and strength: explicit values, null = original
  SC.setBaseSide(v, md, 2, 0);
  SC.setBaseStrength(v, md, 2, 999);
  d = SC.display(md, v, 0);
  assert.equal(d.bases.find((b) => b.id === 2).side, 0);
  assert.equal(d.bases.find((b) => b.id === 2).strength, 999);
  assert.equal(SC.display(md, v, 2).bases.find((b) => b.id === 1).side, 0, 'capture the container: side from the container table');
  SC.setBaseSide(v, md, 2, null);
  SC.setBaseStrength(v, md, 2, null);
  assert.equal(v.bases.length, 0);
  assert.match(SC.moveBase(v, md, 7, 1, 1), /not on this map/);
  // start points: height follows the made-up ground
  SC.moveStart(v, md, 3, 400000, 500000);
  assert.equal(v.starts[0].set, MV.SET.POS | MV.SET.Y);
  assert.equal(v.starts[0].y_cm, Math.round(LD.heightAt(md.ground, 400000, 500000)));
  SC.rotateStart(v, md, 3, 9000);
  assert.ok(v.starts[0].set & MV.SET.YAW);
  assert.equal(SC.display(md, v, 1).starts.length, 10);
  assert.equal(SC.display(md, v, 0).starts.length, 0, 'start points only in Battle Royal');
  SC.revertStart(v, 3);
  assert.equal(v.starts.length, 0);
  // the result is a valid file that reads back the same
  SC.moveBase(v, md, 0, 123456, 654321);
  SC.setBaseSide(v, md, 0, 2);
  const c = MV.checksum(v);
  const r = MV.check(new Uint8Array(Buffer.from(c.text)));
  assert.ok(r.ok && r.hash64 === c.hash64);
});

test('edit model: at most 16 bases change; body ignores the version number', () => {
  const md = { map: 4, bases: Array.from({ length: 20 }, (_, i) => ({ kind: 'base', baseId: i, x: 100000 + i * 100000, z: 100000, yaw: 0, side: 0, strength: 100 })), parts: [], starts: null, ctc: null, ground: null };
  const v = MV.emptyVariant();
  Object.assign(v, { map: 4, name: 'Many', license: 'CC0-1.0' });
  for (let i = 0; i < 16; i++) assert.equal(SC.setBaseSide(v, md, i, 1), '');
  assert.match(SC.setBaseSide(v, md, 16, 1), /at most 16/);
  assert.equal(SC.setBaseSide(v, md, 3, 0), '', 'changing an existing entry still works');
  const a = SC.body(v);
  v.variant_version = 7;
  assert.equal(SC.body(v), a);
});

test('edit model: single buildings - move, turn, reset, absolute against their base, version 2 only with them', async () => {
  const g = await openSynthetic();
  const md = await LD.loadMap(g, 0);
  // made-up map 0: starts 0..9, base 0 at index 10 with its buildings at 11..15
  const p12 = md.parts.find((p) => p.index === 12);
  assert.equal(p12.type, 0x3ae);
  const v = MV.emptyVariant();
  Object.assign(v, { map: 0, name: 'Buildings', license: 'CC0-1.0' });
  const sel = { kind: 'building', id: 12 };
  assert.equal(SC.edit.move(v, md, sel, 400000.4, 410000.6), '');
  assert.deepEqual(v.buildings, [{ index: 12, type: 942, set: MV.SET.POS, x_cm: 400000, z_cm: 410001, yaw_cdeg: 0 }]);
  assert.equal(v.format_version, 2, 'version 2 with single buildings');
  let d = SC.display(md, v, 0);
  let it = SC.itemOf(d, sel);
  assert.deepEqual([it.x, it.z, it.changed, it.ox], [400000, 410001, MV.SET.POS, p12.x]);
  // the base moves its other buildings, the single one stays where it is
  SC.moveBase(v, md, 0, 500000, 500000);
  d = SC.display(md, v, 0);
  it = SC.itemOf(d, sel);
  assert.deepEqual([it.x, it.z], [400000, 410001]);
  assert.equal(d.parts.filter((p) => p.index >= 11 && p.index <= 15 && p.moved && !p.changed).length, 4);
  // turn: Q/E steps from the heading it has with its base; back to that heading clears the turn
  const inh = SC.inheritedBuilding(v, md, 12);
  assert.equal(SC.edit.yaw(v, md, sel), MV.radToCdeg(p12.yaw));
  SC.edit.rotate(v, md, sel, 1500);
  assert.equal(v.buildings[0].yaw_cdeg, (MV.radToCdeg(p12.yaw) + 1500) % 36000);
  assert.equal(v.buildings[0].set, MV.SET.POS | MV.SET.YAW);
  // moved back onto the place its base gives it: only the heading stays its own
  SC.edit.move(v, md, sel, inh.x, inh.z);
  assert.equal(v.buildings[0].set, MV.SET.YAW);
  d = SC.display(md, v, 0);
  it = SC.itemOf(d, sel);
  assert.deepEqual([it.x, it.z, it.yaw], [inh.x, inh.z, MV.cdegToRad(v.buildings[0].yaw_cdeg)], 'position from the base, heading its own');
  SC.edit.rotate(v, md, sel, -1500);
  assert.equal(v.buildings.length, 0, 'no change left: entry removed');
  assert.equal(v.format_version, 1, 'version 1 again without single buildings');
  // reset, file round trip
  SC.edit.move(v, md, { kind: 'building', id: 15 }, 123456, 234567);
  SC.edit.rotate(v, md, { kind: 'building', id: 11 }, 100);
  const c = MV.checksum(v);
  const r = MV.check(new Uint8Array(Buffer.from(c.text)));
  assert.ok(r.ok && r.hash64 === c.hash64 && c.text.includes('"format_version": 2,'), r.error);
  assert.deepEqual(r.variant.buildings.map((e) => [e.index, e.type]), [[11, 940], [15, 940]]);
  assert.equal(SC.edit.revert(v, { kind: 'building', id: 15 }), '');
  assert.equal(SC.revertBuilding(v, 11), '');
  assert.deepEqual([v.buildings.length, v.format_version], [0, 1]);
  // limits and refusals
  assert.match(SC.moveBuilding(v, md, 3, 1, 1), /no building #3/, 'a start placeholder is no building');
  v.buildings = Array.from({ length: 64 }, (_, i) => ({ index: 1000 + i, type: 940, set: MV.SET.YAW, x_cm: 0, z_cm: 0, yaw_cdeg: 1 }));
  assert.match(SC.moveBuilding(v, md, 12, 1, 1), /at most 64/);
  // an entry whose index holds another type in this copy is shown as missing and changes nothing
  v.bases = [];
  v.buildings = [{ index: 12, type: 940, set: MV.SET.POS, x_cm: 1, z_cm: 1, yaw_cdeg: 0 }];
  d = SC.display(md, v, 0);
  assert.deepEqual(d.buildingsMissing, [12]);
  assert.equal(SC.itemOf(d, sel).x, md.parts.find((p) => p.index === 12).x);
  assert.equal(SC.itemOf(d, sel).changed, 0);
});

test('the disc image reader is the Texture Studio one, kept identical', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const a = fs.readFileSync(path.join(__dirname, '../js/core/xdvdfs.js'));
  const b = fs.readFileSync(path.join(__dirname, '../../texture-studio/js/core/xdvdfs.js'));
  assert.ok(a.equals(b), 'copy differs - update tools/map-editor/js/core/xdvdfs.js');
});

// ------------------------------------------------------------------ map image (mapNNrgb.tga)
const px = (im, row, col) => Array.from(im.rgba.subarray((row * im.w + col) * 4, (row * im.w + col) * 4 + 4));

test('map image: read north-up from both row orders and both bit depths', () => {
  const n = LD.GRID;
  for (const opts of [{}, { bpp: 24 }, { topFirst: true }, { bpp: 24, topFirst: true }]) {
    const im = LD.parseTga(SG.tga(opts));
    assert.ok(im, JSON.stringify(opts));
    assert.equal(im.w, n); assert.equal(im.h, n);
    // row 0 = north edge (largest z), column 0 = west edge
    assert.deepEqual(px(im, 0, n - 1), SG.QUARTER_RGB[3].concat(255), 'north-east');
    assert.deepEqual(px(im, 0, 0), SG.QUARTER_RGB[2].concat(255), 'north-west');
    assert.deepEqual(px(im, n - 1, n - 1), SG.QUARTER_RGB[1].concat(255), 'south-east');
    assert.deepEqual(px(im, n - 1, 0), SG.QUARTER_RGB[0].concat(255), 'south-west');
  }
  const small = LD.parseTga(SG.tga({ size: 4 }));
  assert.equal(small.w, 4);
});

test('map image: anything but a plain true-colour file is refused (relief stays)', () => {
  const good = SG.tga({ size: 8 });
  const mod = (fn) => { const b = Buffer.from(good); fn(b); return b; };
  assert.equal(LD.parseTga(null), null);
  assert.equal(LD.parseTga(good.subarray(0, 17)), null, 'too short for a header');
  assert.equal(LD.parseTga(good.subarray(0, 18 + 8 * 8 * 4 - 1)), null, 'pixels cut off');
  assert.equal(LD.parseTga(mod((b) => { b[2] = 10; })), null, 'run-length packed');
  assert.equal(LD.parseTga(mod((b) => { b[2] = 1; })), null, 'colour-mapped');
  assert.equal(LD.parseTga(mod((b) => { b[1] = 1; })), null, 'with colour map');
  assert.equal(LD.parseTga(mod((b) => { b[16] = 16; })), null, '16 bit');
  assert.equal(LD.parseTga(mod((b) => { b[17] |= 0x10; })), null, 'right to left');
  assert.equal(LD.parseTga(mod((b) => { b.writeUInt16LE(0, 12); })), null, 'no width');
  assert.equal(LD.parseTga(mod((b) => { b.writeUInt16LE(LD.TGA_MAX_SIDE + 1, 14); })), null, 'too high');
  assert.equal(LD.parseTga(mod((b) => { b[0] = 255; })), null, 'id field pushes the pixels past the end');
  assert.ok(LD.parseTga(mod((b) => { b[0] = 0; })), 'unchanged file reads');
});

test('map image: loaded with the map at run time, any spelling, missing is fine', async () => {
  const g = await openSynthetic();
  const m0 = await LD.loadMap(g, 0), m1 = await LD.loadMap(g, 1), m2 = await LD.loadMap(g, 2);
  assert.ok(m0.mapImage && m0.mapImage.w === LD.GRID);
  assert.ok(m1.mapImage, 'MAP01RGB.tga');
  assert.deepEqual(px(m1.mapImage, 0, LD.GRID - 1), SG.QUARTER_RGB[3].concat(255));
  assert.equal(m2.mapImage, null);
  const d = SC.display(m0, MV.emptyVariant(), 0);
  assert.equal(d.mapImage, m0.mapImage);
});

// ---------------------------------------------------------------- real sizes and other objects
test('collision shapes: read from ATARI.bin by the index each object names; buildings, bases and objects get real sizes', async () => {
  const g = await openSynthetic();
  const m0 = await LD.loadMap(g, 0);
  assert.equal(m0.shapes, true);
  const byType = (t) => m0.parts.find((p) => p.type === t);
  assert.deepEqual(byType(0x3ae).shape.min, [-1000, 0, -1500]);
  assert.deepEqual(byType(0x3ae).shape.max, [1000, 800, 1500]);
  assert.equal(byType(0x3ac).shape.boxes.length, 2, 'leaves only (the grouping parent is not a box of its own)');
  assert.deepEqual(byType(0x3ac).shape.boxes.find((b) => b.cx === 0), { cx: 0, cy: 150, cz: -400, hx: 500, hy: 150, hz: 20 });
  assert.deepEqual(byType(0x3ac).shape.min, [-500, 0, -420], 'size from the leaves, not from the larger parent');
  assert.equal(byType(0x3ae).shape.source, 'collision');
  assert.deepEqual(m0.bases[0].shape.boxes, [{ cx: -1500, cy: 1000, cz: -1500, hx: 1000, hy: 1000, hz: 1000 }]);
  const src = (o) => (o.shape ? o.shape.source : null);
  assert.deepEqual(m0.others.map((o) => [o.index, o.type, o.flags, src(o)]),
    [[28, 0x3ce, 0, 'model'], [29, 0x348, 0, 'collision'], [30, 0x348, 1, 'collision'], [31, 0x350, 0, 'model'], [32, 0x4d4, 9, null]],
    'without a readable collision shape the model gives the size (31: shape of three parts); 32 has neither');
  const coll = await openSynthetic({ noModels: true });
  const c0 = await LD.loadMap(coll, 0);
  assert.equal(c0.shapes, true);
  assert.equal(c0.parts.find((p) => p.type === 0x3b2).shape, null, 'no collision shape and no MODEL.bin -> null');
  assert.deepEqual(c0.others.map(src), [null, 'collision', 'collision', null, null]);
  const none = await openSynthetic({ noShapes: true });
  const n0 = await LD.loadMap(none, 0);
  assert.equal(n0.shapes, false);
  assert.ok(n0.objects.every((o) => o.shape === null), 'without ATARI.bin and MODEL.bin every object has no shape');
});

test('models: objects without a collision shape get the outline of their own model (pieces, parts, turned parts)', async () => {
  const g = await openSynthetic();
  const m0 = await LD.loadMap(g, 0);
  const huts = m0.parts.find((p) => p.type === 0x3b2).shape;
  assert.equal(huts.source, 'model');
  assert.equal(huts.approx, false);
  assert.deepEqual(huts.boxes, [{ cx: -1000, cy: 150, cz: 0, hx: 300, hy: 150, hz: 200 }, { cx: 900, cy: 300, cz: 100, hx: 200, hy: 300, hz: 300 }],
    'two separate pieces in one strip (joined by repeated vertices) -> two boxes, not one block');
  assert.deepEqual([huts.min, huts.max], [[-1300, 0, -200], [1100, 600, 400]]);
  const shed = m0.others.find((o) => o.index === 31).shape;
  assert.deepEqual([shed.min, shed.max], [[-600, 0, -400], [600, 500, 400]], '16-byte vertices');
  const mast = m0.others.find((o) => o.index === 28).shape;
  assert.equal(mast.approx, true, 'a turned part is only bounded');
  assert.equal(mast.boxes.length, 2);
  assert.deepEqual(mast.boxes[0], { cx: 0, cy: 500, cz: 0, hx: 50, hy: 500, hz: 50 }, 'the unturned mast is exact');
  const arm = mast.boxes[1], reachCm = Math.hypot(600, 20, 20);
  assert.ok(Math.abs(arm.cx) < 1e-9 && Math.abs(arm.cy - 900) < 1e-9 && Math.abs(arm.cz) < 1e-9, 'cube around the arm\'s origin (900 cm up the mast)');
  for (const h of [arm.hx, arm.hy, arm.hz]) assert.ok(Math.abs(h - reachCm) < 1e-9, 'holds the arm in any turn');
});

test('models: damaged or unusual entries are refused (no shape, no crash)', () => {
  const good = SG.modelEntry(SG.MODELS[0x3b2]);
  assert.ok(LD.parseModel(new Uint8Array(good)));
  assert.equal(LD.parseModel(null), null);
  assert.equal(LD.parseModel(new Uint8Array([0x50, 0, 0, 0])), null, 'unused entry');
  const H = 0x50, part = H + good[H + 8 + 8] + (good[H + 9] << 8);
  const mut = (f, e = Buffer.from(good)) => { f(e); return LD.parseModel(new Uint8Array(e)); };
  assert.equal(mut((e) => e.writeUInt32LE(0x7fffff, 0)), null, 'part list outside');
  assert.equal(mut((e) => { e[H] = 1; }), null, 'no part with vertices');
  assert.equal(mut((e) => { e[H] = LD.MODEL_MAX_PARTS + 1; }), null, 'too many parts');
  assert.equal(mut((e) => { e[H + e.readUInt16LE(H + 2) + 1] = 1; }), null, 'a part hangs on itself');
  assert.equal(mut((e) => { e[H + e.readUInt16LE(H + 2) + 1] = 5; }), null, 'parent beyond the parts');
  // parents later in the list are fine, a loop of parents is not
  const chain = (p1, p2) => SG.modelEntry([
    { parent: p1, t: [0, 100, 0], r: [0, 0, 0], stride: 20, boxes: [[0, 50, 0, 50, 50, 50]] },
    { parent: p2, t: [1000, 0, 0], r: [0, 0, 0], stride: 20, boxes: [[0, 50, 0, 50, 50, 50]] },
  ]);
  const later = LD.parseModel(new Uint8Array(chain(2, 0)));
  assert.deepEqual(later.boxes.map((b) => [b.cx, b.cy]), [[1000, 150], [1000, 50]], 'part 1 hangs on part 2 (listed after it): 1000 + 0, 0 + 100');
  assert.equal(LD.parseModel(new Uint8Array(chain(2, 1))), null, 'parts 1 and 2 hang on each other');
  assert.equal(mut((e) => e.writeUInt32LE(5, part + 0x20)), null, 'not a triangle strip');
  assert.equal(mut((e) => e.writeUInt32LE(e.readUInt32LE(part + 0x1c) - 4, part + 0x1c)), null, 'unknown vertex size');
  assert.equal(mut((e) => e.writeUInt32LE(0x7fffff, part + 0x1c)), null, 'vertices outside');
  assert.equal(mut((e) => e.writeUInt16LE(e.readUInt16LE(part + 0x26) + 1, part + 0x26)), null, 'triangle count does not fit the index list');
  assert.equal(mut((e) => e.writeFloatLE(NaN, part)), null, 'origin not a number');
  assert.equal(mut((e) => e.writeFloatLE(3e6, part + 4)), null, 'origin 30 km away');
  const lists = good.readUInt32LE(0x18), firstIndex = lists + good.readUInt32LE(lists);
  assert.equal(mut((e) => e.writeUInt16LE(999, firstIndex + 4)), null, 'index beyond the vertices');
  // all vertices in one point: no surface
  const flat = SG.modelEntry([{ parent: 0, t: [0, 0, 0], r: [0, 0, 0], stride: 20, boxes: [[5, 5, 5, 0, 0, 0]] }]);
  assert.equal(LD.parseModel(new Uint8Array(flat)), null, 'a model without area is no shape');
});

test('models: many pieces are merged into a few boxes, the closest first; boxes inside others are dropped', () => {
  const box = (x, z, h = 50) => ({ min: [x - h, 0, z - h], max: [x + h, 100, z + h] });
  const pieces = [];
  for (let k = 0; k < 10; k++) pieces.push(box(k * 120, 0));          // a row of crates
  for (let k = 0; k < 10; k++) pieces.push(box(5000 + k * 120, 3000)); // another row far away
  pieces.push(box(0, 0, 10));                                          // inside the first crate
  const m = LD.mergePieces(pieces, 2);
  assert.deepEqual(m, [{ min: [-50, 0, -50], max: [1130, 100, 50] }, { min: [4950, 0, 2950], max: [6130, 100, 3050] }]);
  assert.equal(LD.mergePieces(pieces, 32).length, 20, 'few enough: only the inner box goes');
  const many = SG.modelEntry([{ parent: 0, t: [0, 0, 0], r: [0, 0, 0], stride: 20, boxes: Array.from({ length: 40 }, (_, k) => [k * 700 - 14000, 100, 0, 100, 100, 100]) }]);
  assert.equal(LD.parseModel(new Uint8Array(many)).boxes.length, LD.MODEL_MAX_BOXES);
});

test('collision shapes: damaged or unusual entries are refused (no shape, no crash)', () => {
  const good = SG.atariBin();
  const bin = LD.parseBin0(new Uint8Array(good));
  assert.equal(bin.count, SG.SHAPES.length);
  assert.equal(bin.entry(-1), null); assert.equal(bin.entry(bin.count), null); assert.equal(bin.entry(1.5), null);
  assert.equal(LD.parseBin0(null), null);
  assert.equal(LD.parseBin0(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), null, 'not BIN0');
  const head = Buffer.from(good.subarray(0, 8)); head.writeUInt32LE(0x10000, 4);
  assert.equal(LD.parseBin0(new Uint8Array(head)), null, 'count beyond the file');
  const entry = (i) => Buffer.from(bin.entry(i));
  assert.ok(LD.parseAtari(entry(1)));
  assert.equal(LD.parseAtari(entry(5)), null, 'more than one part: frames of the parts unknown');
  const mut = (i, f) => { const e = entry(i); f(e); return LD.parseAtari(new Uint8Array(e)); };
  assert.equal(mut(1, (e) => e.writeInt32LE(0, 0)), null, 'radius 0');
  assert.equal(mut(1, (e) => e.writeUInt32LE(0x7fff0000, 0x10)), null, 'tree outside');
  assert.equal(mut(1, (e) => e.writeUInt32LE(6, 0x10)), null, 'tree not aligned');
  assert.equal(mut(1, (e) => e.writeInt32LE(-0x20, 0x18 + 0x18)), null, 'sibling backwards (loop)');
  assert.equal(mut(1, (e) => e.writeInt32LE(0x20, 0x18 + 0x18)), null, 'sibling beyond the end');
  assert.equal(mut(1, (e) => e.writeInt16LE(1, 0x18 + 0x12)), null, 'child beyond the end');
  assert.equal(mut(1, (e) => e.writeInt32LE(3000000, 0x18)), null, 'centre 30 km away');
  // a chain of children deeper than the limit, and more nodes than the limit
  const deep = (n, kids) => {
    const nodes = [];
    for (let k = 0; k < n; k++) { const b = Buffer.alloc(LD.ATARI_NODE); b.writeUInt16LE(100, 12); b.writeUInt16LE(100, 14); b.writeUInt16LE(100, 16); if (kids && k < n - 1) b.writeInt16LE(1, 0x12); if (!kids && k < n - 1) b.writeInt32LE(LD.ATARI_NODE, 0x18); nodes.push(b); }
    const h = Buffer.alloc(0x18); h.writeInt32LE(500, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(8, 0x10);
    return new Uint8Array(Buffer.concat([h].concat(nodes)));
  };
  assert.ok(LD.parseAtari(deep(10, true)));
  assert.equal(LD.parseAtari(deep(40, true)), null, 'too deep');
  assert.ok(LD.parseAtari(deep(100, false)));
  assert.equal(LD.parseAtari(deep(LD.ATARI_MAX_NODES + 1, false)), null, 'too many nodes');
});

