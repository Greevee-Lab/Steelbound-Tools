// SPDX-License-Identifier: GPL-3.0-or-later
// "Share on GameBanana" tests: page addresses, versions, pack projects,
// manifest "links" (V15), limits, texts, the upload zip and the preview
// sheets. Synthetic images and made-up hashes only, no network.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Z = require('../js/core/zip.js');
const B = require('../js/core/bytes.js');
const P = require('../js/core/sbpack.js');
const PNG = require('../js/core/png.js');
const SH = require('../js/core/share.js');
const { pattern, fakeHash } = require('./synthetic.js');

const META = { id: 'tester.share-pack', name: 'Share Pack', version: '1.2.0', author: 'Tester',
  license: 'CC-BY-4.0', description: 'Generated patterns only.', game: 'sb' };

function item(label, w, h, opts) {
  opts = opts || {};
  const v = {};
  for (const slot of opts.slots || ['x4']) {
    const f = slot === 'x2' ? 2 : 4;
    v[slot] = { rgba: pattern(opts.pat || 'rings', w * f, h * f, 3), w: w * f, h: h * f, fmt: 'RGBA8' };
  }
  return { hash: fakeHash(label), category: opts.category || 'cockpit', kind: opts.kind || 'manual', orig: { w, h, fmt: 'DXT1' }, variants: v };
}
async function pack(meta, items) { return (await P.buildPack(meta, items)).blob; }
async function readZip(blob) {
  const zr = await new Z.ZipReader(blob).open();
  return { zr, names: zr.entries.map((e) => e.name) };
}

test('GameBanana page address: normalized, strict form only', () => {
  assert.deepEqual(SH.normGbUrl(''), { url: '' });
  assert.equal(SH.normGbUrl('https://gamebanana.com/mods/123456').url, 'https://gamebanana.com/mods/123456');
  assert.equal(SH.normGbUrl(' http://www.GameBanana.com/mods/42/ ').url, 'https://gamebanana.com/mods/42');
  assert.equal(SH.normGbUrl('gamebanana.com/mods/7?tab=files#x').url, 'https://gamebanana.com/mods/7');
  for (const bad of ['https://gamebanana.com/tools/5', 'https://evil.example/mods/5', 'https://gamebanana.com.evil.example/mods/5',
    'https://gamebanana.com/mods/abc', 'https://gamebanana.com/mods/0', 'javascript:alert(1)', 'https://gamebanana.com/mods/12345678901']) {
    assert.ok(SH.normGbUrl(bad).error, bad);
  }
  assert.equal(SH.normSubmitUrl('https://gamebanana.com/mods/add?gameid=1').url, 'https://gamebanana.com/mods/add?gameid=1');
  assert.ok(SH.normSubmitUrl('http://gamebanana.com/x').error);
  assert.ok(SH.normSubmitUrl('https://example.com/').error);
  assert.deepEqual(SH.normSubmitUrl(''), { url: '' });
});

test('versions: next patch/minor/major, order, pre-release', () => {
  assert.equal(SH.nextVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(SH.nextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(SH.nextVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(SH.nextVersion('1.3.0-beta.1', 'patch'), '1.3.0');
  assert.equal(SH.nextVersion('rubbish', 'patch'), '1.0.0');
  assert.equal(SH.cmpVersion('1.10.0', '1.9.9'), 1);
  assert.equal(SH.cmpVersion('1.0.0-rc', '1.0.0'), -1);
  assert.equal(SH.cmpVersion('2.0.0', '2.0.0'), 0);
});

test('pack projects: fixed id, proposed version, update must go up, page kept', () => {
  let pr = {};
  assert.equal(SH.proposeVersion(pr[META.id]), '1.0.0');
  pr = SH.recordBuild(pr, Object.assign({}, META, { version: '1.0.0' }), '', '2026-12-01');
  assert.equal(SH.proposeVersion(pr[META.id], 'patch'), '1.0.1');
  assert.equal(SH.proposeVersion(pr[META.id], 'minor'), '1.1.0');
  assert.match(SH.versionCheck(pr[META.id], '1.0.0'), /already built/);
  assert.match(SH.versionCheck(pr[META.id], '0.9.0'), /lower/);
  assert.equal(SH.versionCheck(pr[META.id], '1.0.1'), null);
  pr = SH.setProjectGb(pr, META.id, 'gamebanana.com/mods/555');
  assert.equal(pr[META.id].gb, 'https://gamebanana.com/mods/555');
  pr = SH.recordBuild(pr, Object.assign({}, META, { version: '1.1.0' }), undefined, '2026-12-02');
  assert.equal(pr[META.id].gb, 'https://gamebanana.com/mods/555', 'page stays when not given');
  assert.equal(pr[META.id].lastVersion, '1.1.0');
  assert.deepEqual(pr[META.id].builds.map((b) => b.version), ['1.0.0', '1.1.0']);
  assert.throws(() => SH.setProjectGb(pr, META.id, 'https://example.com/mods/1'));
});

test('manifest links: written by buildPack, V15 yellow when wrong, older fields untouched', async () => {
  const meta = Object.assign({}, META, { links: SH.linksFor('https://gamebanana.com/mods/99') });
  const blob = await pack(meta, [item('l1', 8, 8)]);
  const res = await P.validatePack(blob, { game: 'sb' });
  assert.equal(res.verdict, 'green', res.findings.map(P.findingText).join('; '));
  assert.deepEqual(res.manifest.links, { gamebanana: 'https://gamebanana.com/mods/99' });
  assert.equal(res.manifest.format_version, 1);
  // no links -> no field
  const plain = await P.validatePack(await pack(META, [item('l2', 8, 8)]), {});
  assert.equal('links' in plain.manifest, false);
  // checkMeta rejects a bad page before building
  assert.ok(P.checkMeta(Object.assign({}, META, { links: { gamebanana: 'https://example.com/mods/1' } })).length);
  // V15 cases on a raw manifest value
  const r = (v) => P.linkFindings(v).map((f) => f.level + ' ' + f.rule + ' ' + f.reason + ' ' + f.detail);
  assert.deepEqual(r(undefined), []);
  assert.deepEqual(r({ gamebanana: 'https://gamebanana.com/mods/1', source: 'https://example.org/x', other: 5 }), []);
  assert.deepEqual(r('https://gamebanana.com/mods/1'), ['yellow V15 bad_link links']);
  assert.deepEqual(r([]), ['yellow V15 bad_link links']);
  assert.deepEqual(r({ gamebanana: 'https://www.gamebanana.com/mods/1' }), ['yellow V15 bad_link gamebanana']);
  assert.deepEqual(r({ gamebanana: 'http://gamebanana.com/mods/1' }), ['yellow V15 bad_link gamebanana']);
  assert.deepEqual(r({ gamebanana: 12 }), ['yellow V15 bad_link gamebanana']);
  assert.deepEqual(r({ source: 'ftp://x' }), ['yellow V15 bad_link source']);
  for (const s of ['https://example.org/a b', 'https://exämple.org/', 'https://', 'https://x/"<>']) assert.deepEqual(r({ source: s }), ['yellow V15 bad_link source'], s);
  assert.deepEqual(r({ gamebanana: 'https://gamebanana.com/mods/1\n' }), ['yellow V15 bad_link gamebanana']);
});

test('limits: license, author, AI answer, red verdict; mostly upscaled warns', () => {
  const st = { count: 4, derived: 3, own: 1, x2: 0, x4: 4, cats: { cockpit: 4 }, size: 1 };
  let c = SH.shareCheck(META, 'green', st, { ai: '' });
  assert.equal(c.errors.length, 1);
  assert.match(c.errors[0], /AI used/);
  assert.match(c.warnings.join(' '), /mostly contains upscaled original game artwork/);
  c = SH.shareCheck(Object.assign({}, META, { license: '', author: ' ' }), 'red', st, { ai: 'no' });
  assert.equal(c.errors.length, 3);
  c = SH.shareCheck(META, 'yellow', { count: 4, derived: 2, own: 2, cats: {} }, { ai: 'yes' });
  assert.deepEqual(c.errors, []);
  assert.equal(c.warnings.length, 1, 'half derived is not "mostly"');
  c = SH.shareCheck(META, 'green', { count: 2, derived: 2, own: 0, cats: {} }, { ai: 'no', gb: 'https://example.com' });
  assert.equal(c.errors.length, 1);
  assert.match(c.warnings.join(' '), /No preview images/);
});

test('split suggestion only for big packs with several categories', () => {
  const m = { id: 'tester.big-pack' };
  const big = { size: 300 * 1048576, cats: { cockpit: 10, font_hud: 30, ground: 5 } };
  const s = SH.splitSuggestion(m, big);
  assert.deepEqual(s.map((p) => p.id), ['tester.big-pack-font-hud', 'tester.big-pack-cockpit', 'tester.big-pack-ground']);
  for (const p of s) assert.ok(P.ID_RE.test(p.id), p.id);
  assert.equal(SH.splitSuggestion(m, { size: 300 * 1048576, cats: { cockpit: 3 } }), null);
  assert.equal(SH.splitSuggestion(m, { size: 10, cats: big.cats }), null);
  assert.ok(SH.splitSuggestion(m, { size: 2 * 1048576, cats: big.cats }, 1));
});

test('texts: description, README, LICENSE, checklist with and without game page', () => {
  const st = SH.packStats({ entries: [{ hash: 'a', category: 'cockpit', variants: { x4: {} } }, { hash: 'b', category: 'font_hud', kind: 'mixed', variants: { x2: {}, x4: {} } }] });
  assert.equal(st.count, 2); assert.equal(st.own, 1); assert.equal(st.derived, 1);
  const d = SH.descriptionText(META, st, { ai: 'yes', credits: 'Tester, Friend' });
  assert.match(d, /Share Pack 1\.2\.0 – texture pack for Steel Battalion/);
  assert.match(d, /2 textures \(Cockpit 1, HUD & fonts 1\), 2× and 4× detail/);
  assert.match(d, /AI usage: yes/);
  assert.match(d, /Credits: Tester, Friend/);
  assert.match(d, /Steelbound does not provide, host or recommend texture packs\./);
  assert.match(d, /tester\.share-pack-1\.2\.0\.zip/);
  const r = SH.readmeText(META, st, { ai: 'no', gb: 'https://gamebanana.com/mods/9' });
  assert.match(r, /AI usage: no/);
  assert.match(r, /Page: +https:\/\/gamebanana\.com\/mods\/9/);
  assert.match(SH.licenseText(META, 2026), /Copyright \(c\) 2026 Tester[\s\S]*Attribution 4\.0/);
  assert.match(SH.licenseText(Object.assign({}, META, { license: 'All rights reserved' }), 2026), /All rights reserved\./);
  assert.match(SH.licenseText(Object.assign({}, META, { license: 'My Own License 1' }), 2026), /License: My Own License 1/);
  const c0 = SH.checklistText(META, st, { ai: 'no' }, '');
  assert.match(c0, /no GameBanana game page yet/);
  assert.match(c0, /After the upload: copy the address/);
  const c1 = SH.checklistText(META, st, { ai: 'no' }, 'https://gamebanana.com/mods/add/1');
  assert.match(c1, /Open the submission page: https:\/\/gamebanana\.com\/mods\/add\/1/);
  const c2 = SH.checklistText(META, st, { ai: 'yes', gb: 'https://gamebanana.com/mods/9' }, 'https://gamebanana.com/x',
    { split: [{ id: 'tester.share-pack-cockpit', label: 'Cockpit', count: 1 }] });
  assert.match(c2, /Update: open your mod page https:\/\/gamebanana\.com\/mods\/9/);
  assert.doesNotMatch(c2, /After the upload/);
  assert.match(c2, /AI Usage: yes/);
  assert.match(c2, /Split into parts/);
  assert.match(c2, /- Cockpit \(1 textures\)/);
  for (const t of [d, r, c0, c1, c2]) assert.doesNotMatch(t, /\n\n\n/);
});

test('preview sheets: grid PNGs, own textures only, round robin by category', async () => {
  const imgs = [];
  for (let i = 0; i < 14; i++) imgs.push({ rgba: pattern(i % 2 ? 'text' : 'checker', 64, 32, i), w: 64, h: 32 });
  const sh = await SH.previewSheets(imgs);
  assert.deepEqual(sh.map((s) => s.name), ['preview/preview-01.png', 'preview/preview-02.png']);
  const p1 = await PNG.decodePNG(sh[0].png);
  assert.equal(p1.w, 4 * 256 + 5 * 8);
  assert.equal(p1.h, 3 * 256 + 4 * 8);
  const p2 = await PNG.decodePNG(sh[1].png);
  assert.equal(p2.w, 2 * 256 + 3 * 8);
  assert.equal(p2.h, 256 + 2 * 8);
  const ents = [
    { hash: 'b1', category: 'cockpit', variants: {} }, { hash: 'b0', category: 'cockpit', variants: {} },
    { hash: 'a0', category: 'font_hud', variants: {} }, { hash: 'zz', category: 'font_hud', kind: 'mixed', variants: {} },
    { hash: 'yy', category: 'ground', kind: 'ai', variants: {} },
  ];
  assert.deepEqual(SH.previewPick(ents, 10).map((e) => e.hash), ['b0', 'a0', 'b1']);
  assert.deepEqual(SH.previewPick(ents, 1).map((e) => e.hash), ['b0']);
});

test('prepareGameBanana: upload zip with one pack + README + LICENSE, texts, previews of own textures', async () => {
  const meta = Object.assign({}, META, { links: SH.linksFor('https://gamebanana.com/mods/77') });
  const items = [item('p1', 16, 16, { category: 'cockpit' }), item('p2', 8, 16, { category: 'font_hud', pat: 'text' }),
    item('p3', 16, 16, { category: 'ground', kind: 'mixed', pat: 'gradient' })];
  const blob = await pack(meta, items);
  const r = await SH.prepareGameBanana(blob, { ai: 'no', gb: 'https://gamebanana.com/mods/77', year: 2026 });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.deepEqual(r.warnings, []);
  assert.equal(r.folder, 'tester.share-pack-1.2.0-gamebanana');
  assert.deepEqual(r.files.map((f) => f.path), ['tester.share-pack-1.2.0.zip', 'description_en.txt', 'checklist.txt', 'preview/preview-01.png']);
  assert.equal(r.previews, 2, 'scaled original (kind mixed) is not shown');
  const up = await readZip(r.files[0].data);
  assert.deepEqual(up.names, ['tester.share-pack-1.2.0.sbpack', 'README.txt', 'LICENSE.txt']);
  assert.equal(up.zr.entry('tester.share-pack-1.2.0.sbpack').method, 0, 'pack stored');
  const inner = new Blob([await up.zr.read('tester.share-pack-1.2.0.sbpack')]);
  assert.equal(inner.size, blob.size);
  assert.equal((await P.validatePack(inner, { game: 'sb' })).verdict, 'green');
  assert.match(B.fromUtf8(await up.zr.read('README.txt')), /AI usage: no/);
  assert.match(B.fromUtf8(await up.zr.read('LICENSE.txt')), /Copyright \(c\) 2026 Tester/);
  const pv = await PNG.decodePNG(r.files[3].data);
  assert.equal(pv.w, 2 * 256 + 3 * 8);
});

test('prepareGameBanana: blocked without AI answer or with a red pack; warns on missing page in pack', async () => {
  const blob = await pack(META, [item('q1', 8, 8)]);
  let r = await SH.prepareGameBanana(blob, {});
  assert.equal(r.ok, false);
  assert.deepEqual(r.files, []);
  assert.match(r.errors.join(' '), /AI used/);
  r = await SH.prepareGameBanana(blob, { ai: 'yes', gb: 'https://gamebanana.com/mods/5' });
  assert.equal(r.ok, true);
  assert.match(r.warnings.join(' '), /does not carry your mod page/);
  assert.equal(r.files.filter((f) => f.path.startsWith('preview/')).length, 1);
  r = await SH.prepareGameBanana(new Blob([B.utf8('not a zip')]), { ai: 'no' });
  assert.equal(r.ok, false);
  // all scaled originals: warning, no preview files
  const d = await pack(Object.assign({}, META, { id: 'tester.scaled' }), [item('s1', 8, 8, { kind: 'mixed' }), item('s2', 8, 8, { kind: 'mixed' })]);
  r = await SH.prepareGameBanana(d, { ai: 'yes' });
  assert.equal(r.ok, true);
  assert.match(r.warnings.join(' '), /mostly contains upscaled/);
  assert.equal(r.files.filter((f) => f.path.startsWith('preview/')).length, 0);
});

test('CLI gb-export: example export from self-made patterns, blocked without AI answer', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const cli = path.join(__dirname, '..', 'cli', 'gb-export.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sbts-gb-'));
  try {
    let r = spawnSync(process.execPath, [cli, '--example', tmp], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const dir = path.join(tmp, 'example.synthetic-patterns-1.0.0-gamebanana');
    const files = fs.readdirSync(dir).sort();
    assert.deepEqual(files, ['checklist.txt', 'description_en.txt', 'example.synthetic-patterns-1.0.0.zip', 'preview']);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'preview')), ['preview-01.png']);
    assert.match(r.stdout, /3 in previews/);
    const up = await readZip(new Blob([fs.readFileSync(path.join(dir, 'example.synthetic-patterns-1.0.0.zip'))]));
    const packFile = path.join(tmp, 'p.sbpack');
    fs.writeFileSync(packFile, await up.zr.read('example.synthetic-patterns-1.0.0.sbpack'));
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'b')], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AI used/);
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'c'), '--ai', 'yes', '--page', 'gamebanana.com/mods/1', '--submit', 'https://gamebanana.com/mods/add'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const chk = fs.readFileSync(path.join(tmp, 'c', 'example.synthetic-patterns-1.0.0-gamebanana', 'checklist.txt'), 'utf8');
    assert.match(chk, /Update: open your mod page https:\/\/gamebanana\.com\/mods\/1/);
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'd'), '--ai', 'no', '--submit', 'https://example.com/'], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    // existing files only with --overwrite (nothing written before), never through links
    const cdir = path.join(tmp, 'c', 'example.synthetic-patterns-1.0.0-gamebanana');
    fs.writeFileSync(path.join(cdir, 'checklist.txt'), 'mine');
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'c'), '--ai', 'no'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already exists; use --overwrite/);
    assert.equal(fs.readFileSync(path.join(cdir, 'checklist.txt'), 'utf8'), 'mine');
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'c'), '--ai', 'no', '--overwrite'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(fs.readFileSync(path.join(cdir, 'checklist.txt'), 'utf8'), /checklist/);
    r = spawnSync(process.execPath, [cli, '--example', tmp], { encoding: 'utf8' });
    assert.equal(r.status, 1, 'example again without --overwrite');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(tmp, 'e'));
    fs.symlinkSync(outside, path.join(tmp, 'e', 'example.synthetic-patterns-1.0.0-gamebanana'), 'junction');
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'e'), '--ai', 'no', '--overwrite'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is a link \(symlink or junction\)/);
    assert.deepEqual(fs.readdirSync(outside), []);
    fs.symlinkSync(outside, path.join(tmp, 'f'), 'junction');
    r = spawnSync(process.execPath, [cli, packFile, path.join(tmp, 'f'), '--ai', 'no'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is a link \(symlink or junction\)/);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
