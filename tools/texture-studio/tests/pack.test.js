// SPDX-License-Identifier: GPL-3.0-or-later
// Pack tests: ZIP writer/reader, manifest, build + validate (green), and one
// broken pack per validation rule. Synthetic images and made-up hashes only.
//
// Optional cross-checks (skipped when not available):
//   - Python's zipfile reads every archive we write (needs "python" on PATH)
//   - SBPACK_REF=<path to a reference sbpack.py> validates the built packs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const B = require('../js/core/bytes.js');
const Z = require('../js/core/zip.js');
const P = require('../js/core/sbpack.js');
const DDS = require('../js/core/dds.js');
const { pattern, fakeHash } = require('./synthetic.js');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sbts-test-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const blobOf = (u8) => new Blob([u8]);
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

function python() {
  for (const exe of ['python', 'python3']) {
    const r = spawnSync(exe, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return exe;
  }
  return null;
}
const PY = python();

function pyZipInfo(file) {
  const code = 'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nbad=z.testzip()\n' +
    'print(json.dumps({"bad":bad,"e":[[i.filename,i.compress_type,i.file_size] for i in z.infolist()]}))';
  const r = spawnSync(PY, ['-c', code, file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const META = { id: 'tester.synthetic-cockpit', name: 'Synthetic Cockpit', version: '1.0.0',
  author: 'Tester', license: 'CC-BY-4.0', description: 'Generated patterns only.', game: 'sb' };

function item(label, w, h, opts) {
  opts = opts || {};
  const v = {};
  for (const slot of opts.slots || ['x2', 'x4']) {
    const f = slot === 'x2' ? 2 : 4;
    v[slot] = { rgba: pattern(opts.pat || 'gradient', w * f, h * f, 5), w: w * f, h: h * f, fmt: opts.fmt || 'RGBA8' };
  }
  return { hash: fakeHash(label), category: opts.category || 'cockpit', kind: 'manual', orig: { w, h, fmt: 'DXT1' }, variants: v };
}

// Rebuild an archive with modified entries: mods(name, bytes) -> {data, method} | null (drop)
async function rebuild(blob, mods, extra) {
  const zr = await new Z.ZipReader(blob).open();
  const zw = new Z.ZipWriter();
  for (const e of zr.entries) {
    const data = await zr.read(e.name);
    const r = mods ? mods(e.name, data, e) : { data, method: e.method };
    if (r) await zw.add(e.name, r.data, r.method);
  }
  for (const [n, d, m] of extra || []) await zw.add(n, d, m);
  return zw.finish();
}
async function editManifest(blob, fn) {
  return rebuild(blob, (n, d, e) => {
    if (n !== 'manifest.json') return { data: d, method: e.method };
    const m = JSON.parse(B.fromUtf8(d));
    fn(m);
    return { data: B.utf8(JSON.stringify(m)), method: 8 };
  });
}
const reasons = (r) => r.findings.map((f) => f.rule + ':' + f.reason);

test('zip writer: stored + deflate, readable by own reader', async () => {
  const zw = new Z.ZipWriter();
  const big = pattern('noise', 64, 64, 9);
  await zw.add('manifest.json', B.utf8('{"a":1}'), 8);
  await zw.add('x2/0000000000000001.dds', big, 0);
  const blob = zw.finish();
  const zr = await new Z.ZipReader(blob).open();
  assert.deepEqual(zr.entries.map((e) => [e.name, e.method]), [['manifest.json', 8], ['x2/0000000000000001.dds', 0]]);
  assert.deepEqual(Buffer.from(await zr.read('x2/0000000000000001.dds', true)), Buffer.from(big));
  assert.equal(B.fromUtf8(await zr.read('manifest.json', true)), '{"a":1}');
  // stored data sits directly at the offset from the local header
  const all = await bytesOf(blob);
  const off = await zr.dataOffset(zr.entry('x2/0000000000000001.dds'));
  assert.deepEqual(Buffer.from(all.subarray(off, off + big.length)), Buffer.from(big));
  // deterministic output
  const zw2 = new Z.ZipWriter();
  await zw2.add('manifest.json', B.utf8('{"a":1}'), 8);
  await zw2.add('x2/0000000000000001.dds', big, 0);
  assert.deepEqual(Buffer.from(await bytesOf(zw2.finish())), Buffer.from(all));
  await assert.rejects(zw2.add('manifest.json', B.utf8('x'), 8));
});

test('zip writer: ZIP64 records', async () => {
  const zw = new Z.ZipWriter({ forceZip64: true });
  await zw.add('manifest.json', B.utf8('{}'), 8);
  await zw.add('a.dds', new Uint8Array(1000).fill(3), 0);
  const blob = zw.finish();
  const zr = await new Z.ZipReader(blob).open();
  assert.equal(zr.dir.zip64, true);
  assert.equal((await zr.read('a.dds', true)).length, 1000);
  if (PY) {
    const f = path.join(TMP, 'z64.zip');
    fs.writeFileSync(f, await bytesOf(blob));
    const info = pyZipInfo(f);
    assert.equal(info.bad, null);
    assert.deepEqual(info.e.map((x) => x[0]), ['manifest.json', 'a.dds']);
  }
});

test('manifest and ids', () => {
  assert.equal(P.makeId('Jane Doe', 'HD Cockpit (v2)!'), 'janedoe.hd-cockpit-v2');
  assert.ok(P.ID_RE.test(P.makeId('', '')));
  assert.deepEqual(P.checkMeta(META), []);
  assert.ok(P.checkMeta({ ...META, version: '1.0' }).length === 1);
  assert.ok(P.checkMeta({ ...META, id: 'Bad Id' }).length === 1);
  const m = P.makeManifest(META, []);
  assert.equal(m.format, 'sbpack'); assert.equal(m.format_version, 1); assert.equal(m.type, 'texture');
  assert.equal(m.hash_algo, 'sbt1-fnv64');
  assert.deepEqual(m.game, { family: 'steel-battalion', title_id: '43430002' });
  assert.deepEqual(P.makeManifest({ ...META, game: 'loc' }, []).game, { family: 'line-of-contact', title_id: '43430009' });
});

let GOOD = null;
test('build pack -> validate green (SB and LoC)', async () => {
  const items = [item('cockpit-a', 16, 16), item('cockpit-b', 32, 16, { slots: ['x4'], fmt: 'BC1' }),
    item('hud', 16, 8, { slots: ['x2'], fmt: 'BC3', pat: 'text', category: 'font_hud' })];
  let progress = 0;
  const r = await P.buildPack(META, items, { onProgress: () => progress++ });
  assert.equal(progress, 4);
  GOOD = r.blob;
  const v = await P.validatePack(r.blob, { game: 'sb' });
  assert.deepEqual(reasons(v), []);
  assert.equal(v.verdict, 'green');
  assert.equal(v.entries.length, 3);
  // layout: manifest + readme + DDS stored, JSON deflated, no folder entries
  const zr = await new Z.ZipReader(r.blob).open();
  const names = zr.entries.map((e) => e.name);
  assert.deepEqual(names.slice(0, 2), ['manifest.json', 'readme.txt']);
  for (const e of zr.entries) {
    assert.ok(!e.name.endsWith('/'));
    assert.equal(e.method, e.name.endsWith('.dds') ? 0 : 8, e.name);
    assert.ok(P.suffixOk(e.name) && !P.checkPath(e.name));
  }
  const m = r.manifest;
  const e0 = m.entries[0];
  assert.deepEqual(Object.keys(e0.variants), ['x2', 'x4']);
  assert.equal(e0.variants.x2.w, 32); assert.equal(e0.variants.x4.mips, 7);
  assert.equal(e0.variants.x2.file, 'x2/' + e0.hash + '.dds');
  assert.equal(m.entries[2].variants.x2.fmt, 'BC3');
  const loc = await P.buildPack({ ...META, game: 'loc', id: 'tester.synthetic-loc' }, [item('loc-a', 8, 8)]);
  assert.equal((await P.validatePack(loc.blob, { game: 'loc' })).verdict, 'green');
  assert.deepEqual(reasons(await P.validatePack(loc.blob, { game: 'sb' })), ['V2:game_mismatch']);
  assert.deepEqual(reasons(await P.validatePack(r.blob, { game: 'loc' })), ['V2:game_mismatch']);
  fs.writeFileSync(path.join(TMP, 'good-sb.sbpack'), await bytesOf(r.blob));
  fs.writeFileSync(path.join(TMP, 'good-loc.sbpack'), await bytesOf(loc.blob));
  if (PY) {
    const info = pyZipInfo(path.join(TMP, 'good-sb.sbpack'));
    assert.equal(info.bad, null);
    for (const [n, method] of info.e) assert.equal(method, n.endsWith('.dds') ? 0 : 8);
  }
});

test('build refuses bad input', async () => {
  await assert.rejects(P.buildPack({ ...META, version: 'x' }, [item('a', 8, 8)]), /version/);
  const bad = item('a', 8, 8, { slots: ['x2'] });
  bad.variants.x2.w = 20; // aspect mismatch
  await assert.rejects(P.buildPack(META, [bad]), /does not fit/);
  await assert.rejects(P.buildPack(META, [item('a', 8, 8), item('a', 8, 8)]), /twice/);
  await assert.rejects(P.buildPack(META, [{ ...item('a', 8, 8), variants: {} }]), /no 2x or 4x/);
});

test('validation finds each broken rule', async () => {
  assert.ok(GOOD);
  const chk = async (blob, game) => reasons(await P.validatePack(blob, { game: game || 'sb' }));
  // V11 deflated DDS
  assert.ok((await chk(await rebuild(GOOD, (n, d) => ({ data: d, method: n.endsWith('.dds') ? 8 : 8 })))).includes('V11:dds_not_stored'));
  // V9 changed bytes
  assert.ok((await chk(await rebuild(GOOD, (n, d, e) => {
    if (!n.endsWith('.dds')) return { data: d, method: e.method };
    const c = new Uint8Array(d); c[c.length - 1] ^= 0xFF; return { data: c, method: 0 };
  }))).includes('V9:sha_mismatch'));
  // V3 forbidden file, V4 missing file
  assert.ok((await chk(await rebuild(GOOD, null, [['tool.exe', new Uint8Array(4), 0]]))).includes('V3:deny_suffix'));
  assert.ok((await chk(await rebuild(GOOD, null, [['shot.png', new Uint8Array(4), 0]]))).includes('V3:deny_suffix'));
  assert.deepEqual(await chk(await rebuild(GOOD, null, [['preview/own.png', new Uint8Array(4), 0]])), []);
  assert.ok((await chk(await rebuild(GOOD, (n, d, e) => (n.startsWith('x4/') ? null : { data: d, method: e.method })))).includes('V4:file_missing'));
  // V1 manifest problems
  assert.ok((await chk(await rebuild(GOOD, (n, d, e) => (n === 'manifest.json' ? null : { data: d, method: e.method })))).includes('V1:missing_manifest'));
  assert.ok((await chk(await editManifest(GOOD, (m) => { delete m.author; }))).includes('V1:missing_field'));
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.hash_algo = 'md5'; }))).includes('V1:bad_hash_algo'));
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.game = { family: 'other' }; }))).includes('V1:bad_game'));
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries[0].kind = 'magic'; }))).includes('V1:bad_kind'));
  // V5 fmt mismatch, size mismatch
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries[0].variants.x2.fmt = 'BC7'; }))).includes('V5:fmt_mismatch'));
  // V6 aspect, V7 factor (yellow), V8 mips (yellow)
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries[0].orig = { w: 16, h: 8 }; }))).includes('V6:aspect_mismatch'));
  const v7 = await P.validatePack(await editManifest(GOOD, (m) => { m.entries[0].orig = { w: 8, h: 8 }; }), { game: 'sb' });
  assert.ok(reasons(v7).includes('V7:size_not_factor')); assert.equal(v7.verdict, 'yellow');
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries[0].variants.x2.mips = 2; }))).includes('V8:mips_mismatch'));
  // V10 duplicate, V12 unknown category (yellow)
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries.push(m.entries[0]); }))).includes('V10:dup_hash'));
  assert.ok((await chk(await editManifest(GOOD, (m) => { m.entries[0].category = 'faces'; }))).includes('V12:unknown_category'));
  // not a zip at all
  assert.deepEqual(await chk(blobOf(new Uint8Array([1, 2, 3]))), ['V1:not_zip']);
});

test('DXT3 files: BC2 green, BC3 from older tools yellow (client loads by header)', async () => {
  assert.ok(GOOD);
  // entries[2] (hud) is a BC3 (DXT5) variant; turn its DDS into DXT3 and fix the checksum
  const asDxt3 = async (fmt) => {
    let file = null, sha = null;
    const zr = await new Z.ZipReader(GOOD).open();
    const m0 = JSON.parse(B.fromUtf8(await zr.read('manifest.json')));
    file = m0.entries[2].variants.x2.file;
    const patched = await rebuild(GOOD, (n, d, e) => {
      if (n !== file) return { data: d, method: e.method };
      const c = new Uint8Array(d); c.set([0x44, 0x58, 0x54, 0x33], 84); sha = B.sha256Js(c); return { data: c, method: 0 };
    });
    return editManifest(patched, (m) => { m.entries[2].variants.x2.fmt = fmt; m.entries[2].variants.x2.sha256 = sha; });
  };
  const g = await P.validatePack(await asDxt3('BC2'), { game: 'sb' });
  assert.deepEqual(reasons(g), []);
  const y = await P.validatePack(await asDxt3('BC3'), { game: 'sb' });
  assert.deepEqual(reasons(y), ['V5:fmt_dxt3_bc3']);
  assert.equal(y.verdict, 'yellow');
  assert.ok(reasons(await P.validatePack(await asDxt3('BC1'), { game: 'sb' })).includes('V5:fmt_mismatch'));
});

test('overlap of several packs', () => {
  const a = { label: 'A', entries: [{ hash: '1'.repeat(16) }, { hash: '2'.repeat(16) }] };
  const b = { label: 'B', entries: [{ hash: '2'.repeat(16) }, { hash: '3'.repeat(16) }] };
  const c = { label: 'C', entries: [{ hash: '3'.repeat(16), priority: 'fallback' }] };
  const r = P.overlap([a, b, c]);
  assert.deepEqual(r.perPack.map((x) => x.covered), [0, 1, 1]);
  assert.deepEqual(r.perPack[1].coveredBy, { A: 1 });
});

test('reference validator agrees (optional, SBPACK_REF)', { skip: !process.env.SBPACK_REF || !PY }, () => {
  for (const [f, sha] of [['good-sb.sbpack', null], ['good-loc.sbpack', null]]) {
    const r = spawnSync(PY, [process.env.SBPACK_REF, 'validate', path.join(TMP, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^green /m, r.stdout);
    void sha;
  }
});

test('dds files inside the pack parse', async () => {
  const zr = await new Z.ZipReader(GOOD).open();
  for (const e of zr.entries.filter((x) => x.name.endsWith('.dds'))) {
    const d = DDS.parseDDS(await zr.read(e.name));
    assert.ok(d.mips >= 1 && d.w > 0);
  }
});
