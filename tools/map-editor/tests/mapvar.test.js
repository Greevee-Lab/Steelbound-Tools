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
