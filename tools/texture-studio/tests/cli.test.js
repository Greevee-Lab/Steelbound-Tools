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
    assert.equal(r.status, 0, r.stderr + r.stdout);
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
    // same files, lossless and without 2x from 4x
    r = run('build-pack.js', [exp, up, '--out', pack, '--name', 'CLI Pack', '--author', 'Tester', '--version', '1.0.1', '--license', 'CC0-1.0', '--format', 'lossless', '--no-from4']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const res2 = await P.validatePack(new Blob([fs.readFileSync(pack)]), { game: 'sb' });
    assert.ok(res2.manifest.entries.every((e) => e.variants.x4.fmt === 'RGBA8' && !e.variants.x2));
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
