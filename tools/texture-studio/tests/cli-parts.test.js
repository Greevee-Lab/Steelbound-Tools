// SPDX-License-Identifier: GPL-3.0-or-later
// Command line chain for big packs: bulk-export -> test upscaler ->
// build-pack --split-mb (parts) -> gb-export with all parts. Every part green,
// no texture lost or doubled, stable parts across versions with
// --parts-state, unchanged parts marked in the checklist. Synthetic data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require('../js/core/sbpack.js');
const Z = require('../js/core/zip.js');
const BU = require('../js/core/bulk.js');
const SI = require('./synthetic-image.js');
const { upscaleFolder } = require('./fake-upscaler.js');

const CLI = path.join(__dirname, '..', 'cli');
const run = (tool, args) => spawnSync(process.execPath, [path.join(CLI, tool)].concat(args), { encoding: 'utf8', windowsHide: true });
const blob = (f) => new Blob([fs.readFileSync(f)]);

test('CLI: build-pack --split-mb and gb-export with all parts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbts-cli-parts-'));
  try {
    const iso = path.join(dir, 'game.iso');
    fs.writeFileSync(iso, SI.syntheticGame('sb').image);
    const exp = path.join(dir, 'exp'), up = path.join(dir, 'up'), out = path.join(dir, 'parts'), state = path.join(dir, 'parts.json');
    assert.equal(run('bulk-export.js', [iso, exp]).status, 0);
    await upscaleFolder(exp, up, { factor: 4 });
    const man = BU.parseManifest(fs.readFileSync(path.join(exp, 'manifest.json'), 'utf8'));
    const base = [exp, up, '--name', 'CLI Pack', '--author', 'Tester', '--license', 'CC0-1.0', '--split-mb', '0.06', '--parts-state', state, '--out', out];
    // usage: --out must be a folder, --parts-state needs --split-mb
    assert.equal(run('build-pack.js', [exp, up, '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'x', '--split-mb', '1', '--out', path.join(dir, 'x.sbpack')]).status, 64);
    assert.equal(run('build-pack.js', [exp, up, '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'x', '--parts-state', state, '--out', path.join(dir, 'x.sbpack')]).status, 64);
    assert.equal(run('build-pack.js', base.concat(['--version', '1.0.0', '--id', 'tester.cli-pack.part2'])).status, 64);
    let r = run('build-pack.js', base.concat(['--version', '1.0.0']));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /check: GREEN \(\d+ parts\)/);
    const files = fs.readdirSync(out).filter((f) => /\.sbpack$/.test(f)).sort();
    assert.ok(files.length >= 2, files.join());
    const seen = new Set();
    for (const f of files) {
      assert.ok(fs.statSync(path.join(out, f)).size <= 60000, f);
      const v = await P.validatePack(blob(path.join(out, f)), { game: 'sb' });
      assert.equal(v.verdict, 'green', f);
      assert.match(v.manifest.id, /^tester\.cli-pack\.part\d+$/);
      for (const e of v.entries) { assert.ok(!seen.has(e.hash), 'twice ' + e.hash); seen.add(e.hash); }
    }
    assert.deepEqual(Array.from(seen).sort(), Array.from(new Set(man.textures.map((t) => t.hash))).sort());
    const st1 = JSON.parse(fs.readFileSync(state, 'utf8'));
    assert.equal(st1.format, 'sbts-parts');
    assert.equal(st1.list.length, files.length);
    // existing parts are kept without --overwrite
    r = run('build-pack.js', base.concat(['--version', '1.0.0']));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /already exists; use --overwrite/);
    // --pages: one page per part; the same page twice, or --pages without --split-mb, is refused
    assert.equal(run('build-pack.js', base.concat(['--version', '1.1.0', '--pages', 'gamebanana.com/mods/5,gamebanana.com/mods/5'])).status, 64);
    assert.equal(run('build-pack.js', [exp, up, '--name', 'a', '--author', 'b', '--version', '1.0.0', '--license', 'x', '--pages', 'gamebanana.com/mods/5', '--out', path.join(dir, 'x.sbpack')]).status, 64);
    // next version, same files, now with the page of part 1 and 2: same parts, all unchanged
    r = run('build-pack.js', base.concat(['--version', '1.1.0', '--pages', 'gamebanana.com/mods/701, https://gamebanana.com/mods/702']));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal((r.stdout.match(/unchanged since 1\.0\.0/g) || []).length, files.length);
    const st2 = JSON.parse(fs.readFileSync(state, 'utf8'));
    assert.deepEqual(st2.assign, st1.assign);
    assert.deepEqual(st2.pages, { 1: 'https://gamebanana.com/mods/701', 2: 'https://gamebanana.com/mods/702' });
    const links = [];
    for (const f of fs.readdirSync(out).filter((x) => /-1\.1\.0\.sbpack$/.test(x)).sort()) {
      const v = await P.validatePack(blob(path.join(out, f)), { game: 'sb' });
      assert.equal(v.verdict, 'green', f);
      links[P.ID_RE.test(v.manifest.id) ? Number(/part(\d+)$/.exec(v.manifest.id)[1]) : 0] = v.manifest.links ? v.manifest.links.gamebanana : '';
    }
    assert.equal(links[1], 'https://gamebanana.com/mods/701');
    assert.equal(links[2], 'https://gamebanana.com/mods/702');
    for (const l of links.slice(3)) assert.equal(l, '');
    // a state file of another pack is refused
    assert.equal(run('build-pack.js', base.concat(['--version', '1.2.0', '--id', 'other.pack'])).status, 2);
    // GameBanana folder for all parts
    const parts2 = fs.readdirSync(out).filter((f) => /-1\.1\.0\.sbpack$/.test(f)).map((f) => path.join(out, f));
    const gb = path.join(dir, 'gb');
    r = run('gb-export.js', parts2.concat([gb, '--ai', 'no', '--limit-mb', '0.06', '--parts-state', state]));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const folder = path.join(gb, 'tester.cli-pack-1.1.0-gamebanana');
    const zips = fs.readdirSync(folder).filter((f) => /\.zip$/.test(f));
    assert.equal(zips.length, parts2.length);
    for (const z of zips) {
      const zr = await new Z.ZipReader(blob(path.join(folder, z))).open();
      assert.deepEqual(zr.entries.map((e) => e.name).filter((n) => !/\.sbpack$/.test(n)).sort(), ['LICENSE.txt', 'README.txt']);
    }
    const cl = fs.readFileSync(path.join(folder, 'checklist.txt'), 'utf8');
    assert.equal((cl.match(/unchanged since 1\.0\.0/g) || []).length, parts2.length);
    // pages from --parts-state: part 1 and 2 open their page, the others get a new page
    assert.match(cl, /Open its page https:\/\/gamebanana\.com\/mods\/701/);
    assert.match(cl, /Open its page https:\/\/gamebanana\.com\/mods\/702/);
    assert.equal((cl.match(/\[ \] New page/g) || []).length, parts2.length - 2);
    for (let no = 1; no <= parts2.length; no++) {
      const d = fs.readFileSync(path.join(folder, 'description_part' + no + '_en.txt'), 'utf8');
      assert.match(d, /Install all parts/);
      if (no !== 1) assert.match(d, /mods\/701/);
    }
    // --page (one page) does not fit parts; --pages overrides the state
    r = run('gb-export.js', parts2.concat([path.join(dir, 'gbx'), '--ai', 'no', '--limit-mb', '0.06', '--page', 'gamebanana.com/mods/1']));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /use --pages/);
    r = run('gb-export.js', parts2.concat([path.join(dir, 'gbp'), '--ai', 'no', '--limit-mb', '0.06', '--parts-state', state, '--pages', ',gamebanana.com/mods/9']));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const clp = fs.readFileSync(path.join(dir, 'gbp', 'tester.cli-pack-1.1.0-gamebanana', 'checklist.txt'), 'utf8');
    assert.match(clp, /Open its page https:\/\/gamebanana\.com\/mods\/9\b/);
    assert.doesNotMatch(clp, /mods\/70[12]/);
    // the same folder again: only with --overwrite
    r = run('gb-export.js', parts2.concat([gb, '--ai', 'no', '--limit-mb', '0.06', '--parts-state', state]));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already exists; use --overwrite/);
    r = run('gb-export.js', parts2.concat([gb, '--ai', 'no', '--limit-mb', '0.06', '--parts-state', state, '--overwrite']));
    assert.equal(r.status, 0, r.stderr);
    // only one part: refused
    r = run('gb-export.js', [parts2[0], path.join(dir, 'gb1'), '--ai', 'no', '--limit-mb', '0.06']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /expected part 1 to \d/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
