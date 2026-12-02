// SPDX-License-Identifier: GPL-3.0-or-later
// Format core tests: conformance with the client's recorded decisions, canonical
// form, cleaning, editing checks, angle math, preview of moved buildings.
// Self-made data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const MV = require('../js/core/mapvar.js');
const { cases } = require('./conformance/cases.js');
const expected = require('./conformance/expected.json');

const bytes = (s) => new Uint8Array(Buffer.from(s, 'utf8'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// made-up local paths, split so the repository check does not take them for real ones
const U = 'Us' + 'ers', HM = '/ho' + 'me/';

test('conformance: same decision and checksum as the client core on every case', () => {
  const list = cases();
  assert.equal(Object.keys(expected.cases).length, list.length, 'expected.json covers every case (re-record with run-client.js --record)');
  let valid = 0;
  for (const c of list) {
    const e = expected.cases[c.name];
    assert.ok(e, 'case recorded: ' + c.name);
    assert.equal(e.input_sha256, sha(c.bytes), 'case unchanged since recording: ' + c.name);
    const r = MV.check(new Uint8Array(c.bytes));
    const got = r.ok ? 'OK ' + r.hash64 : 'INVALID';
    assert.equal(got, e.client, c.name + (r.ok ? '' : ' (' + r.error + ')'));
    if (r.ok) valid++;
  }
  assert.ok(valid >= 40 && list.length - valid >= 100, 'both valid and invalid cases');
});

test('canonical form: fixed order, cleaned, sorted, ASCII, round trip', () => {
  const src = '{"license":"CC0-1.0","bases":[{"id":5,"yaw":-90},{"id":1,"pos":[1.5,2.25]}],"map":4,"name":"Zoë  test","game":"loc","format_version":1,"format":"steelbound-map-variant","author":"me C:\\\\' + U + '\\\\x"}';
  const r = MV.check(bytes(src));
  assert.ok(r.ok, r.error);
  assert.equal(r.text, [
    '{',
    '  "format": "steelbound-map-variant",',
    '  "format_version": 1,',
    '  "game": "loc",',
    '  "map": 4,',
    '  "name": "Zo\\u00eb test",',
    '  "author": "me",',
    '  "license": "CC0-1.0",',
    '  "variant_version": 1,',
    '  "bases": [',
    '    { "id": 1, "pos": [1.5, 2.25] },',
    '    { "id": 5, "yaw": 270 }',
    '  ]',
    '}',
    ''].join('\n'));
  const again = MV.check(bytes(r.text));
  assert.ok(again.ok);
  assert.equal(again.text, r.text);
  assert.equal(again.hash64, r.hash64);
  assert.match(r.hash64, /^[0-9A-F]{16}$/);
  assert.equal(r.sha256.slice(0, 16).toUpperCase(), r.hash64);
});

test('editing: validate refuses what the client would refuse', () => {
  const v = MV.emptyVariant();
  assert.throws(() => MV.validate(v), MV.MvError); // map -1, no name
  v.map = 3; v.name = 'n'; v.license = 'CC0-1.0';
  assert.ok(MV.validate(v));
  v.bases.push({ id: 2, set: MV.SET.POS, x_cm: 1400001, z_cm: 0 });
  assert.throws(() => MV.validate(v), /pos/);
  v.bases[0].x_cm = 1400000;
  assert.ok(MV.validate(v));
  v.bases.push({ id: 2, set: MV.SET.SIDE, side: 1 });
  assert.throws(() => MV.validate(v), /repeated/);
  v.bases.pop();
  v.ctc_home = [1, 1];
  assert.throws(() => MV.validate(v), /ctc/);
  v.ctc_home = [1, 2];
  v.time_limit_s = 30;
  assert.throws(() => MV.validate(v), /time_limit/);
  v.time_limit_s = 0;
  v.name = 'x'.repeat(64);
  assert.throws(() => MV.validate(v), /name/);
  v.name = 'ok';
  v.license = 'my license';
  assert.throws(() => MV.validate(v), /license/);
});

test('written files are read back with the same checksum (editor -> client path)', () => {
  const v = MV.emptyVariant();
  Object.assign(v, { map: 7, name: 'Round trip', author: 'tester', license: 'CC-BY-SA-4.0', description: 'a\n\n\nb', modes: MV.MODE.conquest | MV.MODE.capture_the_container, variant_version: 4, time_limit_s: 600, ctc_home: [3, 1] });
  v.bases.push({ id: 3, set: MV.SET.POS | MV.SET.YAW | MV.SET.SIDE | MV.SET.STRENGTH, x_cm: 612345, z_cm: 98765, yaw_cdeg: 1500, side: MV.SIDE_NEUTRAL, strength: MV.STRENGTH_INVULN });
  v.starts.push({ id: 2, set: MV.SET.POS | MV.SET.Y | MV.SET.YAW, x_cm: 500000, y_cm: 7605, z_cm: 400000, yaw_cdeg: 18000 });
  const c = MV.checksum(v);
  const r = MV.check(bytes(c.text));
  assert.ok(r.ok, r.error);
  assert.equal(r.hash64, c.hash64);
  assert.equal(r.variant.description, 'a\n\nb');
  assert.deepEqual(r.variant.bases[0], v.bases[0]);
  assert.deepEqual(r.variant.starts[0], v.starts[0]);
});

// ---- single buildings (format_version 2)
const HEAD1 = '{"format":"steelbound-map-variant","format_version":1,"game":"loc","map":3,"name":"n","license":"CC0-1.0"';
const HEAD2 = HEAD1.replace('"format_version":1', '"format_version":2');

test('buildings: read, canonical form (after the start points, sorted by index), round trip', () => {
  const r = MV.check(bytes(HEAD2 + ',"buildings":[{"yaw":45.5,"type":942,"index":7},{"index":2,"type":940,"pos":[1000.25,2000]}]}'));
  assert.ok(r.ok, r.error);
  assert.equal(r.variant.format_version, 2);
  assert.deepEqual(r.variant.buildings, [
    { index: 7, type: 942, set: MV.SET.YAW, x_cm: 0, z_cm: 0, yaw_cdeg: 4550 },
    { index: 2, type: 940, set: MV.SET.POS, x_cm: 100025, z_cm: 200000, yaw_cdeg: 0 },
  ]);
  assert.ok(r.text.includes('"format_version": 2,'));
  assert.ok(r.text.endsWith(',\n  "buildings": [\n    { "index": 2, "type": 940, "pos": [1000.25, 2000] },\n    { "index": 7, "type": 942, "yaw": 45.5 }\n  ]\n}\n'), r.text);
  const again = MV.check(bytes(r.text));
  assert.ok(again.ok && again.text === r.text && again.hash64 === r.hash64);
  // order of the keys: buildings after battle_royal_starts, before ctc
  const full = MV.check(bytes(HEAD2 + ',"ctc":{"home":[0,1]},"buildings":[{"index":1,"type":946,"yaw":-90}],"battle_royal_starts":[{"id":0,"yaw":1}]}'));
  assert.ok(full.ok, full.error);
  const at = (k) => full.text.indexOf('"' + k + '"');
  assert.ok(at('battle_royal_starts') < at('buildings') && at('buildings') < at('ctc'), full.text);
  assert.ok(full.text.includes('{ "index": 1, "type": 946, "yaw": 270 }'));
});

test('buildings: version 1 files stay version 1, the core writes the stored version', () => {
  const v1 = MV.check(bytes(HEAD1 + ',"match":{"time_limit_s":300}}'));
  assert.ok(v1.ok && v1.text.includes('"format_version": 1,') && !v1.text.includes('buildings'));
  const v2 = MV.check(bytes(HEAD2 + ',"buildings":[]}'));
  assert.ok(v2.ok && v2.text.includes('"format_version": 2,') && !v2.text.includes('buildings'), 'empty list: version 2 kept, no key written');
  assert.notEqual(v1.hash64, v2.hash64);
  assert.equal(MV.emptyVariant().format_version, MV.FORMAT_VERSION_BASE);
  assert.equal(MV.FORMAT_VERSION, 3);
});

test('buildings: refused like the client', () => {
  const bad = {
    'buildings in version 1': HEAD1 + ',"buildings":[{"index":1,"type":940,"yaw":1}]}',
    'empty list in version 1': HEAD1 + ',"buildings":[]}',
    'version 4': HEAD1.replace('"format_version":1', '"format_version":4') + '}',
    'not a building type': HEAD2 + ',"buildings":[{"index":1,"type":936,"yaw":1}]}',
    'type missing': HEAD2 + ',"buildings":[{"index":1,"yaw":1}]}',
    'index missing': HEAD2 + ',"buildings":[{"type":940,"yaw":1}]}',
    'index 4096': HEAD2 + ',"buildings":[{"index":4096,"type":940,"yaw":1}]}',
    'index -1': HEAD2 + ',"buildings":[{"index":-1,"type":940,"yaw":1}]}',
    'no change': HEAD2 + ',"buildings":[{"index":1,"type":940}]}',
    'repeated index': HEAD2 + ',"buildings":[{"index":1,"type":940,"yaw":1},{"index":1,"type":942,"yaw":2}]}',
    'pos outside': HEAD2 + ',"buildings":[{"index":1,"type":940,"pos":[14000.01,5]}]}',
    'pos with y': HEAD2 + ',"buildings":[{"index":1,"type":940,"pos":[1,2,3]}]}',
    'unknown key': HEAD2 + ',"buildings":[{"index":1,"type":940,"yaw":1,"side":0}]}',
    'entry not an object': HEAD2 + ',"buildings":[5]}',
    'not a list': HEAD2 + ',"buildings":{}}',
    '65 entries': HEAD2 + ',"buildings":[' + Array.from({ length: 65 }, (_, i) => '{"index":' + i + ',"type":944,"yaw":' + i + '}').join(',') + ']}',
  };
  for (const [what, text] of Object.entries(bad)) assert.equal(MV.check(bytes(text)).ok, false, what);
  assert.match(MV.check(bytes(bad['buildings in version 1'])).error, /format_version 2/);
  const ok64 = MV.check(bytes(HEAD2 + ',"buildings":[' + Array.from({ length: 64 }, (_, i) => '{"index":' + i * 7 + ',"type":944,"yaw":' + i + '}').join(',') + ']}'));
  assert.ok(ok64.ok && ok64.variant.buildings.length === 64, ok64.error);
});

test('buildings: validate refuses what the client would refuse', () => {
  const v = MV.emptyVariant();
  Object.assign(v, { map: 3, name: 'n', license: 'CC0-1.0' });
  v.buildings.push({ index: 1, type: 940, set: MV.SET.YAW, x_cm: 0, z_cm: 0, yaw_cdeg: 100 });
  assert.throws(() => MV.validate(v), /format_version/); // version 1 with buildings
  assert.throws(() => MV.write(v), MV.MvError);
  v.format_version = 2;
  assert.ok(MV.validate(v));
  v.buildings[0].type = 0x3a8;
  assert.throws(() => MV.validate(v), /buildings/);
  v.buildings[0].type = 946;
  v.buildings.push({ index: 1, type: 940, set: MV.SET.POS, x_cm: 5, z_cm: 5, yaw_cdeg: 0 });
  assert.throws(() => MV.validate(v), /repeated/);
  v.buildings[1].index = 4096;
  assert.throws(() => MV.validate(v), /buildings/);
  v.buildings[1].index = 4095; v.buildings[1].x_cm = MV.XZ_MAX + 1;
  assert.throws(() => MV.validate(v), /pos/);
  v.buildings[1].x_cm = MV.XZ_MAX; v.buildings[1].set = 0;
  assert.throws(() => MV.validate(v), /buildings/);
  v.buildings[1].set = MV.SET.POS | MV.SET.SIDE;
  assert.throws(() => MV.validate(v), /buildings/);
  v.buildings[1].set = MV.SET.POS;
  v.format_version = 4;
  assert.throws(() => MV.validate(v), /format_version/);
  v.format_version = 2;
  const c = MV.checksum(v);
  const r = MV.check(bytes(c.text));
  assert.ok(r.ok && r.hash64 === c.hash64, r.error);
  assert.deepEqual(r.variant.buildings.map((e) => e.index), [1, 4095]);
});

test('preview: single buildings after the bases, absolute, only where the expected type stands (like the client)', () => {
  // same layout as the client's self test: base 0 with two buildings, one building alone, another object, a missing index
  const objs = [
    { index: 0, type: 0x3a8, kind: 'base', baseId: 0, x: 100000, z: 100000, yaw: 0, side: 0 },
    { index: 1, type: 0x3ac, kind: 'part', x: 103000, z: 100000, yaw: Math.fround(0.5) },
    { index: 2, type: 0x3ae, kind: 'part', x: 100000, z: 104000, yaw: Math.fround(0.25) },
    { index: 3, type: 0x3b2, kind: 'part', x: 400000, z: 400000, yaw: 1 },
    { index: 4, type: 0x111, kind: 'other', x: 500000, z: 500000, yaw: 0 },
  ];
  const r = MV.check(bytes(HEAD2 + ',"bases":[{"id":0,"pos":[2000,2000]}],"buildings":[' +
    '{"index":2,"type":942,"pos":[1100,1200],"yaw":180},{"index":3,"type":946,"yaw":90},' +
    '{"index":4,"type":940,"pos":[1,1]},{"index":9,"type":940,"pos":[1,1]}]}'));
  assert.ok(r.ok, r.error);
  const st = {};
  const out = MV.applyToObjects(r.variant, objs, st);
  assert.deepEqual([st.buildings_set, st.buildings_missing, st.missing], [2, 2, [4, 9]]);
  assert.deepEqual([out[1].x, out[1].z, out[1].single], [203000, 200000, undefined], 'building 1 follows its base');
  assert.deepEqual([out[2].x, out[2].z, out[2].yaw, out[2].single], [110000, 120000, Math.fround(Math.PI), MV.SET.POS | MV.SET.YAW], 'building 2 on its own (absolute)');
  assert.deepEqual([out[3].x, out[3].z, out[3].yaw, out[3].single], [400000, 400000, Math.fround(Math.PI / 2), MV.SET.YAW], 'building 3 only turned');
  assert.deepEqual(out[4], objs[4], 'other type at the index: unchanged');
  // only buildings, no bases: the base and its other building stay
  const r2 = MV.check(bytes(HEAD2 + ',"buildings":[{"index":1,"type":940,"pos":[50,60]}]}'));
  const out2 = MV.applyToObjects(r2.variant, objs);
  assert.deepEqual([out2[1].x, out2[1].z, out2[0].x, out2[2].x], [5000, 6000, 100000, 100000]);
  assert.equal(objs[1].x, 103000, 'input unchanged');
});

test('cleaning: paths, mail, control characters, spaces', () => {
  assert.equal(MV.sanitizeText('  hi\tthere  C:\\' + U + '\\a\\b.json  someone@example.org ok ', 64, false), 'hi there ok');
  assert.equal(MV.sanitizeText('one\r\ntwo\n\n\n\nthree', 512, true), 'one\ntwo\n\nthree');
  assert.equal(MV.sanitizeText('one\ntwo', 64, false), 'one two');
  assert.equal(MV.sanitizeText('a\u0001b\u007fc', 64, false), 'abc');
  assert.equal(MV.sanitizeText('see ' + HM + 'me/x and ~/y and file:z and appdata', 64, false), 'see and and and');
});

test('angles: deterministic sin/cos and conversions', () => {
  for (const d of [0, 4500, 9000, 13500, 18000, 27000, 35999, -9000, 72000]) {
    const [s, c] = MV.sincosCdeg(d);
    const r = d * Math.PI / 18000;
    assert.ok(Math.abs(s - Math.sin(r)) < 1e-12 && Math.abs(c - Math.cos(r)) < 1e-12, 'cdeg ' + d);
  }
  assert.equal(MV.sincosCdeg(9000)[0], 1);
  assert.equal(MV.radToCdeg(Math.fround(Math.PI)), 18000);
  assert.equal(MV.radToCdeg(Math.fround(-Math.PI / 2)), 27000);
  assert.equal(MV.cdegToRad(27000), Math.fround(-Math.PI / 2));
  assert.equal(MV.cdegToRad(18000), Math.fround(Math.PI));
});

test('preview: buildings follow their base (nearest base within 300 m), like the client', () => {
  const objs = [
    { kind: 'base', baseId: 0, x: 100000, z: 100000, yaw: 0, side: 0 },
    { kind: 'base', baseId: 1, x: 300000, z: 100000, yaw: 0, side: 1 },
    { kind: 'part', x: 118000, z: 100000, yaw: 0 },  // 180 m east of base 0 (ring)
    { kind: 'part', x: 100000, z: 129000, yaw: 0.5 }, // 290 m north of base 0
    { kind: 'part', x: 100000, z: 131000, yaw: 0 },  // 310 m: belongs to no base
    { kind: 'part', x: 290000, z: 100000, yaw: 0 },  // base 1
  ];
  const v = MV.emptyVariant();
  v.bases.push({ id: 0, set: MV.SET.POS | MV.SET.YAW, x_cm: 500000, z_cm: 600000, yaw_cdeg: 9000 });
  const out = MV.applyToObjects(v, objs);
  assert.equal(out[0].x, 500000);
  assert.equal(out[0].yaw, Math.fround(Math.PI / 2));
  // rotated by +90 deg: east offset (dx=18000) -> forward (sin, cos) turns, x/z per the client formula
  assert.deepEqual([out[2].x, out[2].z], [500000, 600000 - 18000]);
  assert.deepEqual([out[3].x, out[3].z], [500000 + 29000, 600000]);
  assert.equal(out[3].yaw, Math.fround(Math.fround(0.5) + Math.fround(Math.PI / 2)));
  assert.equal(out[4].x, 100000, 'outside 300 m stays');
  assert.equal(out[5].x, 290000, 'other base stays');
  assert.equal(objs[0].x, 100000, 'input unchanged');
});

// ---------------------------------------------------------------- other map objects (format_version 3)
const HEAD3 = HEAD1.replace('"format_version":1', '"format_version":3');

test('objects: version 3 read and written in the fixed order, after buildings', () => {
  const r = MV.check(bytes(HEAD3 + ',"objects":[{"yaw":12.25,"type":840,"index":30},{"index":4,"type":974,"pos":[700.5,800]}],'
    + '"buildings":[{"index":2,"type":940,"yaw":10}]}'));
  assert.ok(r.ok, r.error);
  assert.ok(r.text.includes('"format_version": 3,'));
  assert.ok(r.text.includes('"buildings": [\n    { "index": 2, "type": 940, "yaw": 10 }\n  ],\n'
    + '  "objects": [\n    { "index": 4, "type": 974, "pos": [700.5, 800] },\n    { "index": 30, "type": 840, "yaw": 12.25 }\n  ]'), r.text);
  const again = MV.check(bytes(r.text));
  assert.ok(again.ok && again.hash64 === r.hash64 && again.text === r.text);
  assert.ok(MV.isMovableObjectType(840) && MV.isMovableObjectType(0) && MV.isMovableObjectType(0xfffe));
  for (const t of [0x3a8, 0x3ac, 0x3ae, 0x3b0, 0x3b2, 0x4a0, 0xffff, -1, 840.5]) assert.equal(MV.isMovableObjectType(t), false, String(t));
});

test('objects: refused like the client', () => {
  const bad = {
    'objects in version 1': HEAD1 + ',"objects":[{"index":1,"type":840,"yaw":1}]}',
    'objects in version 2': HEAD2 + ',"objects":[{"index":1,"type":840,"yaw":1}]}',
    'base type': HEAD3 + ',"objects":[{"index":1,"type":936,"yaw":1}]}',
    'building type': HEAD3 + ',"objects":[{"index":1,"type":946,"yaw":1}]}',
    'start point type': HEAD3 + ',"objects":[{"index":1,"type":1184,"yaw":1}]}',
    'end marker': HEAD3 + ',"objects":[{"index":1,"type":65535,"yaw":1}]}',
    'no change': HEAD3 + ',"objects":[{"index":1,"type":840}]}',
    'repeated index': HEAD3 + ',"objects":[{"index":1,"type":840,"yaw":1},{"index":1,"type":842,"yaw":2}]}',
    'index also in buildings': HEAD3 + ',"buildings":[{"index":1,"type":940,"yaw":1}],"objects":[{"index":1,"type":840,"yaw":2}]}',
    'unknown key': HEAD3 + ',"objects":[{"index":1,"type":840,"yaw":1,"y":0}]}',
    '65 entries': HEAD3 + ',"objects":[' + Array.from({ length: 65 }, (_, i) => '{"index":' + i + ',"type":840,"yaw":' + i + '}').join(',') + ']}',
  };
  for (const [what, text] of Object.entries(bad)) assert.equal(MV.check(bytes(text)).ok, false, what);
  assert.match(MV.check(bytes(bad['objects in version 2'])).error, /format_version 3/);
});

test('objects: validate needs version 3 and a movable type', () => {
  const v = MV.emptyVariant();
  Object.assign(v, { map: 3, name: 'n', license: 'CC0-1.0', format_version: 2 });
  v.objects.push({ index: 5, type: 840, set: MV.SET.POS, x_cm: 100, z_cm: 200, yaw_cdeg: 0 });
  assert.throws(() => MV.validate(v), /format_version below 3/);
  v.format_version = 3;
  assert.ok(MV.validate(v));
  v.objects[0].type = 0x3b0;
  assert.throws(() => MV.validate(v), /objects/);
});

test('preview: other objects only where the type stands and the flags are 0 (like the client)', () => {
  const objs = [
    { kind: 'base', index: 0, type: 0x3a8, flags: 0x8000, baseId: 0, x: 100000, z: 100000, yaw: 0 },
    { kind: 'other', index: 1, type: 0x348, flags: 0, x: 300000, z: 300000, yaw: 0 },
    { kind: 'other', index: 2, type: 0x348, flags: 1, x: 310000, z: 300000, yaw: 0 },
    { kind: 'other', index: 3, type: 0x3e2, flags: 0x2004, x: 320000, z: 300000, yaw: 0 },
  ];
  const r = MV.check(bytes(HEAD3 + ',"objects":[{"index":1,"type":840,"pos":[1234.5,2345],"yaw":90},{"index":2,"type":840,"pos":[1,1]},'
    + '{"index":3,"type":994,"pos":[1,1]},{"index":9,"type":840,"pos":[1,1]}]}'));
  assert.ok(r.ok, r.error);
  const st = {};
  const out = MV.applyToObjects(r.variant, objs, st);
  assert.equal(st.objects_set, 1);
  assert.equal(st.objects_missing, 3);
  assert.deepEqual(st.objectsMissing, [2, 3, 9]);
  assert.equal(out[1].x, 123450); assert.equal(out[1].z, 234500);
  assert.ok(Math.abs(out[1].yaw - Math.PI / 2) < 1e-6);
  assert.equal(out[2].x, 310000); assert.equal(out[3].x, 320000);
});
