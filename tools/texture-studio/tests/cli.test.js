// SPDX-License-Identifier: GPL-3.0-or-later
// The command line chain without a browser: synthetic game image ->
// cli/bulk-export.js -> test upscaler -> cli/build-pack.js -> green pack.
// Plus: the tools write only into the given output folder. Synthetic data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const PNG = require('../js/core/png.js');
const P = require('../js/core/sbpack.js');
const BU = require('../js/core/bulk.js');
const SI = require('./synthetic-image.js');
const C = require('../cli/common.js');
const { upscaleFolder } = require('./fake-upscaler.js');

const CLI = path.join(__dirname, '..', 'cli');
const run = (tool, args) => spawnSync(process.execPath, [path.join(CLI, tool)].concat(args), { encoding: 'utf8', windowsHide: true });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sbts-cli-'));
const listAll = (d) => C.walk(d, '', []).map((f) => f.path).sort();

test('CLI chain: image -> bulk-export -> upscaler -> build-pack (green)', async () => {
  const dir = tmp();
  try {
    const gsb = SI.syntheticGame('sb');
    const iso = path.join(dir, 'game.iso');
    fs.writeFileSync(iso, gsb.image);
    const exp = path.join(dir, 'export'), up = path.join(dir, 'upscaled'), pack = path.join(dir, 'out', 'bulk.sbpack');
    let r = run('bulk-export.js', [iso, exp, '--alpha-separate']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const man = BU.parseManifest(fs.readFileSync(path.join(exp, 'manifest.json'), 'utf8'));
    const want = Array.from(new Set(gsb.expect.filter((x) => x.hash).map((x) => x.hash))).sort();
    assert.deepEqual(man.textures.map((t) => t.hash).sort(), want);
    for (const t of man.textures) {
      const s = PNG.pngSize(new Uint8Array(fs.readFileSync(path.join(exp, ...t.file.split('/')))));
      assert.deepEqual([s.w, s.h], [t.w, t.h], t.file);
      assert.equal(!!t.alphaFile, t.alphaKind !== 'none');
    }
    assert.ok(fs.existsSync(path.join(exp, 'HOW-TO-UPSCALE.txt')));
    await upscaleFolder(exp, up, { factor: 4, extras: true });
    r = run('build-pack.js', [exp, up, '--out', pack, '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.0', '--license', 'CC0-1.0',
      '--report', path.join(dir, 'out', 'report.txt')]);
    // green pack, but one file was refused (other shape): exit 1
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /1 file was refused or failed/);
    assert.match(r.stdout, /check: GREEN/);
    assert.match(r.stdout, /Refused: other shape than the original \(1\)/);
    assert.match(r.stdout, /Unknown files \(no hash of this game\) \(1\)/);
    assert.match(r.stdout, /Resized to the nearest slot \(1\)/);
    assert.match(r.stdout, new RegExp('Alpha masks used \\(' + man.textures.filter((t) => t.alphaFile).length + '\\)'));
    const res = await P.validatePack(new Blob([fs.readFileSync(pack)]), { game: 'sb' });
    assert.equal(res.verdict, 'green');
    assert.equal(res.manifest.entries.length, want.length);
    assert.ok(res.manifest.entries.every((e) => e.variants.x2 && e.variants.x4));
    assert.equal(res.manifest.id, 'tester.cli-pack');
    // textures with alpha keep it (BC3), opaque ones are BC1
    for (const e of res.manifest.entries) {
      const t = man.textures.find((x) => x.hash === e.hash);
      assert.equal(e.variants.x4.fmt, t.alphaKind === 'none' ? 'BC1' : 'BC3', e.hash);
    }
    assert.deepEqual(listAll(path.join(dir, 'out')), ['bulk.sbpack', 'report.txt']);
    // same files, lossless and without 2x from 4x: the existing pack only with --overwrite
    const before = fs.readFileSync(pack);
    const args2 = [exp, up, '--out', pack, '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.1', '--license', 'CC0-1.0', '--format', 'lossless', '--no-from4'];
    r = run('build-pack.js', args2);
    assert.equal(r.status, 2, r.stderr + r.stdout);
    assert.match(r.stderr, /already exists; use --overwrite/);
    assert.ok(fs.readFileSync(pack).equals(before));
    r = run('build-pack.js', args2.concat(['--overwrite']));
    assert.equal(r.status, 1, r.stderr + r.stdout);
    const res2 = await P.validatePack(new Blob([fs.readFileSync(pack)]), { game: 'sb' });
    assert.ok(res2.manifest.entries.every((e) => e.variants.x4.fmt === 'RGBA8' && !e.variants.x2));
    // a clean upscale (every file used): exit 0
    const up2 = path.join(dir, 'upscaled2');
    await upscaleFolder(exp, up2, { factor: 2 });
    r = run('build-pack.js', [exp, up2, '--out', path.join(dir, 'out', 'clean.sbpack'), '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.0', '--license', 'CC0-1.0']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /check: GREEN/);
    const res3 = await P.validatePack(new Blob([fs.readFileSync(path.join(dir, 'out', 'clean.sbpack'))]), { game: 'sb' });
    assert.ok(res3.manifest.entries.every((e) => e.kind === 'mixed'));
    // --kind / --ai-list: AI hashes get kind ai, the rest --kind; a bad list is a usage error
    const aiList = path.join(dir, 'ai.txt');
    fs.writeFileSync(aiList, '# AI upscaled\n' + want[0] + '\n\n');
    r = run('build-pack.js', [exp, up2, '--out', path.join(dir, 'out', 'kind.sbpack'), '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.0', '--license', 'CC0-1.0',
      '--kind', 'manual', '--ai-list', aiList]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const res4 = await P.validatePack(new Blob([fs.readFileSync(path.join(dir, 'out', 'kind.sbpack'))]), { game: 'sb' });
    for (const e of res4.manifest.entries) assert.equal(e.kind, e.hash === want[0] ? 'ai' : 'manual', e.hash);
    fs.writeFileSync(aiList, 'not-a-hash\n');
    r = run('build-pack.js', [exp, up2, '--out', path.join(dir, 'out', 'kind2.sbpack'), '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.0', '--license', 'CC0-1.0', '--ai-list', aiList]);
    assert.equal(r.status, 64, r.stderr + r.stdout);
    assert.match(r.stderr, /--ai-list line 1 is not a texture hash/);
    r = run('build-pack.js', [exp, up2, '--out', path.join(dir, 'out', 'kind3.sbpack'), '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.0', '--license', 'CC0-1.0', '--kind', 'robot']);
    assert.equal(r.status, 64, r.stderr + r.stdout);
    assert.ok(!fs.existsSync(path.join(dir, 'out', 'kind2.sbpack')) && !fs.existsSync(path.join(dir, 'out', 'kind3.sbpack')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: categories, minimum size, flat folders; usage errors', async () => {
  const dir = tmp();
  try {
    const at = SI.atlasXpr();
    const iso = path.join(dir, 'loc.iso');
    fs.writeFileSync(iso, SI.xiso({ 'default.xbe': SI.xbeStub(SI.TITLE.loc), media: { bin: { 'ATLAS.bin': SI.bin0([at.xpr]) } } }));
    const exp = path.join(dir, 'exp');
    let r = run('bulk-export.js', [iso, exp, '--flat', '--only-category', 'unknown,buildings', '--min-size', '2048']);
    assert.equal(r.status, 0, r.stderr);
    const man = BU.parseManifest(fs.readFileSync(path.join(exp, 'manifest.json'), 'utf8'));
    assert.equal(man.game, 'loc');
    assert.ok(man.textures.length >= 1 && man.textures.every((t) => t.w >= 2048 && t.file === t.hash + '.png'), JSON.stringify(man.textures));
    assert.equal(run('bulk-export.js', [iso]).status, 64);
    assert.equal(run('bulk-export.js', [iso, exp, '--only-category', 'nope']).status, 64);
    assert.equal(run('bulk-export.js', [iso, exp, '--bogus']).status, 64);
    assert.equal(run('build-pack.js', [exp, exp, '--out', path.join(dir, 'x.zip'), '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'x']).status, 64);
    assert.equal(run('build-pack.js', [exp, exp, '--out', path.join(dir, 'x.sbpack'), '--name', 'a', '--author', 'b', '--version', 'one', '--license', 'x']).status, 64);
    // nothing matched -> nothing built, red
    const empty = path.join(dir, 'empty');
    fs.mkdirSync(empty);
    r = run('build-pack.js', [exp, empty, '--out', path.join(dir, 'x.sbpack'), '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'CC0-1.0']);
    assert.equal(r.status, 2);
    assert.equal(fs.existsSync(path.join(dir, 'x.sbpack')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: no path from a manifest or file name leads out of the folders', async () => {
  const dir = tmp();
  try {
    const w = C.outWriter(path.join(dir, 'out'));
    for (const bad of ['../x.png', 'a/../../x.png', '/etc/x', 'C:/x.png', 'C:x.png', 'a\\..\\..\\x.png', '', 'a//b', 'a/./b', 'x\0.png']) {
      assert.throws(() => w.write(bad, 'x'), /outside the output folder/, JSON.stringify(bad));
    }
    w.write('ok/fine.png', 'x');
    assert.deepEqual(listAll(dir), ['out/ok/fine.png']);
    // an export manifest pointing outside the export folder is refused
    const exp = path.join(dir, 'exp'), up = path.join(dir, 'up');
    fs.mkdirSync(exp); fs.mkdirSync(up);
    const h = '0123456789abcdef';
    fs.writeFileSync(path.join(dir, 'secret.png'), await PNG.encodePNG(new Uint8Array(16 * 4).fill(255), 4, 4));
    fs.writeFileSync(path.join(exp, 'manifest.json'), JSON.stringify({ format: 'steelbound-texture-export', version: 1, game: 'sb',
      textures: [{ hash: h, file: '../secret.png', w: 4, h: 4, alpha: 'full', category: 'menu' }] }));
    fs.writeFileSync(path.join(up, h + '_x4.png'), await PNG.encodePNG(new Uint8Array(16 * 16 * 4).fill(255), 16, 16));
    const r = run('build-pack.js', [exp, up, '--out', path.join(dir, 'p.sbpack'), '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'CC0-1.0']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unsafe file name/);
    assert.equal(fs.existsSync(path.join(dir, 'p.sbpack')), false);
    // the tools contain no network code
    for (const f of ['bulk-export.js', 'build-pack.js', 'common.js']) {
      assert.doesNotMatch(fs.readFileSync(path.join(CLI, f), 'utf8'), /require\(['"](https?|net|dgram|tls|dns)['"]\)|fetch\(/, f);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// fake game image of Steel Battalion and its export folder
async function sbExport(dir) {
  const gsb = SI.syntheticGame('sb');
  const iso = path.join(dir, 'game.iso');
  fs.writeFileSync(iso, gsb.image);
  return iso;
}
const snapshot = (d) => Object.fromEntries(listAll(d).map((f) => [f, fs.readFileSync(path.join(d, ...f.split('/'))).toString('base64')]));

test('CLI: an earlier export is not overwritten without --overwrite; empty exports fail', async () => {
  const dir = tmp();
  try {
    const iso = await sbExport(dir);
    const exp = path.join(dir, 'exp');
    let r = run('bulk-export.js', [iso, exp]);
    assert.equal(r.status, 0, r.stderr);
    const full = BU.parseManifest(fs.readFileSync(path.join(exp, 'manifest.json'), 'utf8'));
    // an upscaled file was written into the export folder by mistake
    const t0 = full.textures[0];
    fs.writeFileSync(path.join(exp, ...t0.file.split('/')), 'my upscaled work');
    const before = snapshot(exp);
    // same export again: stops, nothing changed
    r = run('bulk-export.js', [iso, exp]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already has \d+ PNG files and manifest\.json of an earlier export \(\d+ textures\).*--overwrite/);
    assert.deepEqual(snapshot(exp), before);
    // a smaller export into the same folder: stops and says the manifest would shrink
    const cat = full.textures[0].category;
    r = run('bulk-export.js', [iso, exp, '--only-category', cat]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /manifest\.json would then list only these/);
    assert.deepEqual(snapshot(exp), before);
    // nothing left after the filters: exit 1, nothing written
    const none = path.join(dir, 'none');
    r = run('bulk-export.js', [iso, none, '--min-size', '4096']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /nothing to export/);
    assert.equal(fs.existsSync(none), false);
    // other files in the folder are no clash
    const other = path.join(dir, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'notes.txt'), 'x');
    assert.equal(run('bulk-export.js', [iso, other]).status, 0);
    // --overwrite replaces the earlier export (a smaller one says so)
    r = run('bulk-export.js', [iso, exp, '--only-category', cat, '--overwrite']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /note: .*would then list only these/);
    const part = BU.parseManifest(fs.readFileSync(path.join(exp, 'manifest.json'), 'utf8'));
    assert.ok(part.textures.length < full.textures.length && part.textures.every((t) => t.category === cat));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: never writes or reads through links (junctions / symlinks) in the output', async () => {
  const dir = tmp();
  try {
    const iso = await sbExport(dir);
    const outside = path.join(dir, 'OUTSIDE');
    fs.mkdirSync(outside);
    const link = (target, p) => fs.symlinkSync(target, p, 'junction');
    // every category folder of the output is a junction to OUTSIDE
    const exp = path.join(dir, 'exp');
    fs.mkdirSync(exp);
    for (const c of require('../js/core/dump.js').DUMP_CATEGORIES) link(outside, path.join(exp, c));
    let r = run('bulk-export.js', [iso, exp]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /is a link \(symlink or junction\).*; nothing written/);
    assert.deepEqual(listAll(outside), []);
    assert.deepEqual(listAll(exp), []); // stopped before writing anything (no manifest either)
    // the output folder itself is a junction
    const expLink = path.join(dir, 'exp-link');
    link(outside, expLink);
    r = run('bulk-export.js', [iso, expLink, '--flat']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the output folder is a link/);
    assert.deepEqual(listAll(outside), []);
    // the writer itself: links on the way are refused, also for reading
    const w = C.outWriter(path.join(dir, 'w'));
    w.write('a/ok.png', 'x');
    link(outside, path.join(dir, 'w', 'b'));
    assert.throws(() => w.write('b/x.png', 'x'), /folder b is a link/);
    fs.writeFileSync(path.join(outside, 'secret.png'), 'x');
    assert.throws(() => w.read('b/secret.png'), /folder b is a link/);
    assert.deepEqual(listAll(outside), ['secret.png']);
    // build-pack: --out and --report in a linked folder are refused, nothing built there
    const good = path.join(dir, 'good');
    assert.equal(run('bulk-export.js', [iso, good]).status, 0);
    const up = path.join(dir, 'up');
    await upscaleFolder(good, up, { factor: 4 });
    const args = [good, up, '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'CC0-1.0'];
    r = run('build-pack.js', args.concat(['--out', path.join(expLink, 'p.sbpack')]));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /the folder of --out is a link/);
    r = run('build-pack.js', args.concat(['--out', path.join(dir, 'p.sbpack'), '--report', path.join(expLink, 'r.txt')]));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /the folder of --report is a link/);
    assert.deepEqual(listAll(outside), ['secret.png']);
    assert.equal(fs.existsSync(path.join(dir, 'p.sbpack')), false);
    // a symlinked output file (needs the right to make symlinks on Windows)
    let fileLink = path.join(dir, 'p2.sbpack');
    try { fs.symlinkSync(path.join(outside, 'secret.png'), fileLink, 'file'); } catch (e) { fileLink = null; }
    if (fileLink) {
      r = run('build-pack.js', args.concat(['--out', fileLink, '--overwrite']));
      assert.equal(r.status, 2);
      assert.match(r.stderr, /--out is a link/);
      assert.equal(fs.readFileSync(path.join(outside, 'secret.png'), 'utf8'), 'x');
    }
    // --report: an existing file only with --overwrite, never the same file as --out
    const rep = path.join(dir, 'report.txt');
    fs.writeFileSync(rep, 'keep');
    r = run('build-pack.js', args.concat(['--out', path.join(dir, 'p.sbpack'), '--report', rep]));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--report .* already exists; use --overwrite/);
    assert.equal(fs.readFileSync(rep, 'utf8'), 'keep');
    assert.equal(run('build-pack.js', args.concat(['--out', path.join(dir, 'p.sbpack'), '--report', path.join(dir, 'P.sbpack')])).status, 64);
    r = run('build-pack.js', args.concat(['--out', path.join(dir, 'p.sbpack'), '--report', rep, '--overwrite']));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(fs.readFileSync(rep, 'utf8'), /Imported \(\d+\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: a manifest with another game name is refused before anything is built', async () => {
  const dir = tmp();
  try {
    const exp = path.join(dir, 'exp'), up = path.join(dir, 'up');
    fs.mkdirSync(exp); fs.mkdirSync(up);
    for (const g of ['constructor', '__proto__', 'xbox']) {
      fs.writeFileSync(path.join(exp, 'manifest.json'), '{"format":"steelbound-texture-export","version":1,"game":' + JSON.stringify(g) + ',"textures":[]}');
      const r = run('build-pack.js', [exp, up, '--out', path.join(dir, 'p.sbpack'), '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'CC0-1.0']);
      assert.equal(r.status, 2, g);
      assert.match(r.stderr, /game must be "sb" or "loc"/, g);
      assert.equal(fs.existsSync(path.join(dir, 'p.sbpack')), false);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
