// SPDX-License-Identifier: GPL-3.0-or-later
// Parts tests: big packs split into several complete packs ("Part 1 of 3").
// Limits, grouping by category, no texture lost or doubled, every part green,
// all parts together without conflicts, stable assignment across versions,
// changed parts, GameBanana folder for all parts. Synthetic images only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/core/bytes.js');
const Z = require('../js/core/zip.js');
const P = require('../js/core/sbpack.js');
const DDS = require('../js/core/dds.js');
const PT = require('../js/core/parts.js');
const { pattern, fakeHash } = require('./synthetic.js');

const META = { id: 'tester.big-pack', name: 'Big Pack', version: '1.0.0', author: 'Tester', license: 'CC-BY-4.0', description: 'Generated patterns only.', game: 'sb' };
const CATS = ['cockpit', 'font_hud', 'ground', 'buildings', 'effects'];

// Item with lazy images (like the app) and sizes for the plan.
function item(label, side, category, fmt, seed) {
  const v = {};
  for (const [slot, f] of [['x2', 2], ['x4', 4]]) {
    const w = side * f;
    v[slot] = { w, h: w, fmt: fmt || 'RGBA8', load: async () => ({ rgba: pattern('noise', w, w, seed || 1), w, h: w }) };
  }
  return { hash: fakeHash(label), category, kind: 'manual', orig: { w: side, h: side, fmt: 'DXT1' }, variants: v };
}
function items(n, side, fmt) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(item('t' + i, side, CATS[i % CATS.length], fmt, i + 1));
  return out;
}
const sized = (its) => its.map((it) => ({ hash: it.hash, category: it.category, bytes: PT.itemBytes(it) }));
function allHashes(plan) { return plan.parts.flatMap((p) => p.hashes); }

test('ddsBytes is the exact size of the written DDS', async () => {
  for (const [w, h, fmt] of [[64, 64, 'RGBA8'], [128, 32, 'BC1'], [96, 40, 'BC3'], [7, 5, 'BC1'], [1, 1, 'RGBA8']]) {
    const enc = await DDS.encodeDDS(pattern('gradient', w, h, 1), w, h, fmt);
    assert.equal(PT.ddsBytes(w, h, fmt), enc.bytes.length, w + 'x' + h + ' ' + fmt);
  }
});

test('plan: every texture exactly once, limit kept, categories grouped', () => {
  const its = sized(items(40, 16));
  const limit = PT.limitBytes(0.6); // 600 KB per part
  const plan = PT.planParts(its, { limit });
  const hs = allHashes(plan);
  assert.equal(hs.length, its.length);
  assert.equal(new Set(hs).size, its.length);
  assert.ok(plan.parts.length > 1, 'split into parts');
  for (const p of plan.parts) assert.ok(p.bytes <= limit - PT.reserve(limit), 'part ' + p.no + ' ' + p.bytes);
  // HUD & fonts and cockpit come first, ground/buildings later
  const first = Object.keys(plan.parts[0].cats);
  assert.ok(first.indexOf('font_hud') >= 0 || first.indexOf('cockpit') >= 0, JSON.stringify(plan.parts.map((p) => p.cats)));
  // a category that fits into one part is not spread over two
  const cats = {};
  for (const p of plan.parts) for (const c of Object.keys(p.cats)) (cats[c] = cats[c] || []).push(p.no);
  const catBytes = {};
  for (const it of its) catBytes[it.category] = (catBytes[it.category] || 0) + it.bytes;
  for (const [c, nos] of Object.entries(cats)) if (catBytes[c] <= PT.capacity(limit)) assert.equal(nos.length, 1, c + ' in parts ' + nos);
});

test('plan: a category bigger than a part is split by size; one huge texture is refused', () => {
  const its = sized(items(30, 16)).map((x) => Object.assign(x, { category: 'ground' }));
  const limit = PT.limitBytes(0.5);
  const plan = PT.planParts(its, { limit });
  assert.ok(plan.parts.length >= 2);
  assert.equal(new Set(allHashes(plan)).size, its.length);
  const huge = [{ hash: fakeHash('huge'), category: 'ground', bytes: 5 * PT.MB }];
  assert.throws(() => PT.planParts(huge, { limit }), /larger than one part/);
  assert.throws(() => PT.planParts([its[0], its[0]], { limit }), /twice/);
  assert.throws(() => PT.limitBytes(0), /at least/);
  assert.equal(PT.reserve(PT.limitBytes(1400)), 256 * 1024);
  assert.equal(PT.reserve(PT.limitBytes(0.2)), 16 * 1024);
  // more parts than the launcher has pack places: refused
  const many = [];
  for (let i = 0; i < 40; i++) many.push({ hash: fakeHash('many' + i), category: 'ground', bytes: 30000 });
  assert.throws(() => PT.planParts(many, { limit: PT.limitBytes(0.06) }), /more than the 32 pack places/);
});

test('plan: stable across versions – kept, added, overflow moved', () => {
  const its = sized(items(40, 16));
  const limit = PT.limitBytes(0.6);
  const v1 = PT.planParts(its, { limit });
  const assign = PT.assignmentOf(v1);
  // same textures again: identical parts
  const same = PT.planParts(its.slice().reverse(), { limit, prev: { assign } });
  assert.deepEqual(PT.assignmentOf(same), assign);
  assert.equal(same.kept, its.length);
  // new textures: old ones stay where they were
  const more = its.concat(sized(items(45, 16)).slice(40));
  const v2 = PT.planParts(more, { limit, prev: { assign } });
  const a2 = PT.assignmentOf(v2);
  for (const h of Object.keys(assign)) assert.equal(a2[h], assign[h], 'moved ' + h);
  assert.equal(v2.added, 5);
  assert.equal(new Set(allHashes(v2)).size, more.length);
  // one part grows past the limit: only the overflow moves
  const grown = its.map((x) => (assign[x.hash] === 1 ? Object.assign({}, x, { bytes: x.bytes * 2 }) : x));
  const v3 = PT.planParts(grown, { limit, prev: { assign } });
  const a3 = PT.assignmentOf(v3);
  const stayed = Object.keys(assign).filter((h) => a3[h] === assign[h]).length;
  assert.ok(v3.moved > 0 && stayed >= its.length - v3.moved, JSON.stringify({ moved: v3.moved, stayed }));
  for (const p of v3.parts) assert.ok(p.bytes <= limit - PT.reserve(limit));
  // removed textures: no texture appears that was not given
  const fewer = its.filter((x, i) => i % 3);
  const v4 = PT.planParts(fewer, { limit, prev: { assign } });
  assert.equal(allHashes(v4).length, fewer.length);
});

test('part meta: own id, same version, "Part n of m", all parts in the description', () => {
  const plan = PT.planParts(sized(items(20, 16)), { limit: PT.limitBytes(0.4) });
  const n = plan.parts.length;
  const m = PT.partMeta(META, plan, 2);
  assert.equal(m.id, 'tester.big-pack.part2');
  assert.equal(m.version, '1.0.0');
  assert.equal(m.name, 'Big Pack (Part 2 of ' + n + ')');
  for (let i = 1; i <= n; i++) assert.match(m.description, new RegExp('tester\\.big-pack\\.part' + i + ' '));
  assert.match(m.description, /Install all parts/);
  assert.ok(P.ID_RE.test(m.id));
  assert.equal(PT.baseId(m.id), 'tester.big-pack');
  assert.equal(PT.partNo(m.id), 2);
  assert.match(PT.checkBaseId('tester.big-pack.part3'), /must not end/);
  assert.equal(PT.checkBaseId('tester.big-pack'), '');
});

test('build: every part green and within the limit, together no conflicts, nothing lost or doubled', async () => {
  const its = items(24, 16);
  const r = await PT.buildParts(META, its, { limitMb: 0.4 });
  assert.ok(r.parts.length >= 2, 'parts: ' + r.parts.length);
  assert.equal(r.verdict, 'green');
  assert.equal(r.overlap.shared, 0);
  const seen = new Set();
  for (const p of r.parts) {
    assert.equal(p.res.verdict, 'green', JSON.stringify(p.res.findings));
    assert.ok(p.blob.size <= 0.4 * PT.MB - PT.reserve(0.4 * PT.MB), 'size ' + p.blob.size);
    // independent check of the written file
    const v = await P.validatePack(p.blob, { game: 'sb' });
    assert.equal(v.verdict, 'green');
    assert.equal(v.manifest.id, 'tester.big-pack.part' + p.no);
    assert.equal(v.manifest.version, '1.0.0');
    for (const e of v.entries) { assert.ok(!seen.has(e.hash), 'twice ' + e.hash); seen.add(e.hash); }
  }
  assert.deepEqual(Array.from(seen).sort(), its.map((x) => x.hash).sort());
  assert.ok(r.diff.parts.every((d) => d.state === 'new'));
});

test('versions: unchanged parts are recognised, changed ones reported', async () => {
  const its = items(24, 16);
  const r1 = await PT.buildParts(META, its, { limitMb: 0.4 });
  let projects = PT.recordParts({}, META, 0.4, r1.plan, r1.parts, '2026-12-19');
  const prev = projects[META.id].parts;
  assert.equal(prev.list.length, r1.parts.length);
  assert.equal(Object.keys(prev.assign).length, its.length);
  // version 1.1.0: one texture in part 1 gets a new image
  const changedHash = r1.plan.parts[0].hashes[0];
  const its2 = its.map((x) => (x.hash !== changedHash ? x : item('t-new-image', 16, x.category, 'RGBA8', 99)))
    .map((x, i) => (x.hash === fakeHash('t-new-image') ? Object.assign({}, x, { hash: its[i].hash }) : x));
  const meta2 = Object.assign({}, META, { version: '1.1.0' });
  const r2 = await PT.buildParts(meta2, its2, { limitMb: 0.4, prev });
  assert.deepEqual(PT.assignmentOf(r2.plan), prev.assign);
  const st = Object.fromEntries(r2.diff.parts.map((d) => [d.no, d.state]));
  assert.equal(st[1], 'changed');
  for (const no of Object.keys(st).filter((k) => k !== '1')) assert.equal(st[no], 'unchanged', 'part ' + no);
  // what an old file shows (part count, name, author, license, own description) also counts:
  // another license in 1.1.0 makes every part "changed"
  const meta3 = Object.assign({}, meta2, { license: META.license === 'MIT' ? 'CC0-1.0' : 'MIT' });
  const r3 = await PT.buildParts(meta3, its2, { limitMb: 0.4, prev });
  assert.ok(r3.diff.parts.every((d) => d.state === 'changed'), JSON.stringify(r3.diff.parts));
  // the own page of each part goes into that part only (a page of the whole pack never), and adding
  // the pages later is no change that needs a new upload
  const meta4 = Object.assign({}, meta2, { links: { gamebanana: 'https://gamebanana.com/mods/42', source: 'https://example.org/p' } });
  const r4 = await PT.buildParts(meta4, its2, { limitMb: 0.4, prev, pages: { 1: 'gamebanana.com/mods/501', 2: 'https://gamebanana.com/mods/502' } });
  assert.deepEqual(r4.parts[0].manifest.links, { source: 'https://example.org/p', gamebanana: 'https://gamebanana.com/mods/501' });
  assert.deepEqual(r4.parts[1].manifest.links, { source: 'https://example.org/p', gamebanana: 'https://gamebanana.com/mods/502' });
  for (const p of r4.parts.slice(2)) assert.deepEqual(p.manifest.links, { source: 'https://example.org/p' });
  assert.deepEqual(r4.diff.parts.map((d) => d.state), r2.diff.parts.map((d) => d.state));
  for (const p of r4.parts) assert.equal(p.res.verdict, 'green');
  await assert.rejects(PT.buildParts(meta2, its2, { limitMb: 0.4, prev, pages: { 1: 'gamebanana.com/mods/7', 2: 'https://gamebanana.com/mods/7' } }), /same page/);
  // the fingerprint of a part read back from its file equals the one from the build
  const back = await P.validatePack(r2.parts[1].blob, {});
  assert.equal(await PT.fingerprint(back.entries, back.manifest), r2.parts[1].fp);
  projects = PT.recordParts(projects, meta2, 0.4, r2.plan, r2.parts, '2026-12-20');
  const l2 = projects[META.id].parts.list;
  assert.equal(l2[0].since, '1.1.0');
  assert.equal(l2[1].since, '1.0.0');
});

test('GameBanana: one upload zip per part (within the limit), one page per part, descriptions link each other', async () => {
  const its = items(24, 16);
  const r = await PT.buildParts(META, its, { limitMb: 0.4 });
  const packs = r.parts.map((p) => ({ blob: p.blob, name: p.meta.id + '-1.0.0.sbpack' }));
  const share = { ai: 'no', credits: 'Tester', gb: '', year: 2026 };
  const g = await PT.prepareGameBananaParts(packs.slice().reverse(), share, { limit: 0.4 * PT.MB, changes: { 1: { state: 'changed' }, 2: { state: 'unchanged', since: '0.9.0' } } });
  assert.ok(g.ok, JSON.stringify(g.errors));
  assert.equal(g.folder, 'tester.big-pack-1.0.0-gamebanana');
  const zips = g.files.filter((f) => /\.zip$/.test(f.path));
  assert.equal(zips.length, r.parts.length);
  for (const z of zips) {
    assert.ok(z.data.size <= 0.4 * PT.MB, z.path + ' ' + z.data.size);
    const zr = await new Z.ZipReader(z.data).open();
    const names = zr.entries.map((e) => e.name).sort();
    assert.equal(names.length, 3);
    const readme = B.fromUtf8(await zr.read('README.txt'));
    for (const p of r.parts) assert.ok(readme.indexOf(p.meta.id + '-1.0.0.sbpack') >= 0, 'readme lists ' + p.meta.id);
    assert.match(readme, /Install ALL parts/);
    const inner = names.find((n) => /\.sbpack$/.test(n));
    const v = await P.validatePack(new Blob([await zr.read(inner)]), { game: 'sb' });
    assert.equal(v.verdict, 'green');
  }
  // one description per part page; each names and links the other parts
  const n = r.parts.length;
  assert.deepEqual(g.files.filter((f) => /^description/.test(f.path)).map((f) => f.path), r.parts.map((p) => 'description_part' + p.no + '_en.txt'));
  const desc = B.fromUtf8(g.files.find((f) => f.path === 'description_part2_en.txt').data);
  assert.match(desc, /Install all parts/);
  assert.match(desc, new RegExp('part 2 of ' + n));
  assert.match(desc, /Part 2 of \d+: .* – this page/);
  assert.equal((desc.match(/ – its own GameBanana page$/gm) || []).length, n - 1);
  const cl = B.fromUtf8(g.files.find((f) => f.path === 'checklist.txt').data);
  assert.match(cl, /OWN GameBanana page/);
  assert.match(cl, /only the current file/);
  assert.match(cl, /changed – replace/);
  assert.match(cl, /unchanged since 0\.9\.0/);
  assert.match(cl, /GameBanana's current/);
  assert.equal((cl.match(/\[ \] New page/g) || []).length, n);
  assert.match(cl, /paste each page address into the studio/);
  // with a page for every part: descriptions link the pages, checklist opens them, the README names them
  const pages = Object.fromEntries(r.parts.map((p) => [p.no, 'https://gamebanana.com/mods/' + (600 + p.no)]));
  const g2 = await PT.prepareGameBananaParts(packs, Object.assign({}, share, { pages }), { limit: 0.4 * PT.MB, changes: { 2: { state: 'unchanged', since: '0.9.0' } } });
  assert.ok(g2.ok, JSON.stringify(g2.errors));
  const d1 = B.fromUtf8(g2.files.find((f) => f.path === 'description_part1_en.txt').data);
  for (const p of r.parts.slice(1)) assert.ok(d1.indexOf(pages[p.no]) >= 0, 'description of part 1 links part ' + p.no);
  assert.ok(d1.indexOf(pages[1]) < 0, 'its own page says "this page"');
  const cl2 = B.fromUtf8(g2.files.find((f) => f.path === 'checklist.txt').data);
  for (const p of r.parts) assert.ok(cl2.indexOf('Open its page ' + pages[p.no]) >= 0);
  assert.doesNotMatch(cl2, /New page|paste each page address/);
  assert.match(cl2, /Nothing to upload/);
  assert.match(cl2, /remove the older file of this part/);
  const zr1 = await new Z.ZipReader(g2.files.find((f) => /part1-1\.0\.0\.zip$/.test(f.path)).data).open();
  const rd1 = B.fromUtf8(await zr1.read('README.txt'));
  assert.match(rd1, /Page: {5}https:\/\/gamebanana\.com\/mods\/601/);
  for (const p of r.parts) assert.ok(rd1.indexOf(pages[p.no]) >= 0);
  // the parts do not carry these pages yet: a hint per part, no error
  assert.ok(g2.warnings.some((w) => /^Part 1: The pack does not carry/.test(w)), JSON.stringify(g2.warnings));
  // one page for two parts, or a page for a part that does not exist, is refused
  const same = await PT.prepareGameBananaParts(packs, Object.assign({}, share, { pages: { 1: 'gamebanana.com/mods/9', 2: 'gamebanana.com/mods/9' } }), {});
  assert.ok(!same.ok && same.errors.some((e) => /own GameBanana page/.test(e)), JSON.stringify(same.errors));
  const extra = await PT.prepareGameBananaParts(packs, Object.assign({}, share, { pages: { [n + 1]: 'gamebanana.com/mods/9' } }), {});
  assert.ok(!extra.ok && extra.errors.some((e) => /has a page, but/.test(e)), JSON.stringify(extra.errors));
  const bad = await PT.prepareGameBananaParts(packs, Object.assign({}, share, { pages: { 1: 'https://example.org/x' } }), {});
  assert.ok(!bad.ok && bad.errors.some((e) => /^Part 1: Use the address/.test(e)), JSON.stringify(bad.errors));
  // a missing part or a doubled texture is refused
  const only1 = await PT.prepareGameBananaParts(packs.slice(0, 1), share, {});
  assert.ok(!only1.ok && only1.errors.some((e) => /expected part 1 to \d/.test(e)), JSON.stringify(only1.errors));
  assert.equal(PT.partCount({ name: 'Big Pack (Part 2 of 3)' }), 3);
  assert.equal(PT.partCount({ name: 'Big Pack' }), 0);
  const miss = await PT.prepareGameBananaParts(packs.slice(1), share, {});
  assert.ok(!miss.ok && miss.errors.some((e) => /missing/.test(e)));
  const dup = await PT.prepareGameBananaParts([packs[0], packs[0]], share, {});
  assert.ok(!dup.ok);
  // too small a limit for the zips is refused
  const small = await PT.prepareGameBananaParts(packs, share, { limit: 1000 });
  assert.ok(!small.ok && small.errors.some((e) => /more than the size per part/.test(e)));
});

test('pages per part: normalized, project remembers them, one page per part', () => {
  const r = PT.normPages(['gamebanana.com/mods/5', '', 'http://www.gamebanana.com/mods/7/']);
  assert.deepEqual(r, { pages: { 1: 'https://gamebanana.com/mods/5', 3: 'https://gamebanana.com/mods/7' }, errors: [] });
  assert.deepEqual(PT.normPages(null), { pages: {}, errors: [] });
  assert.deepEqual(PT.normPages({ 0: 'gamebanana.com/mods/1', 99: 'gamebanana.com/mods/2', x: 'gamebanana.com/mods/3', 2: 5 }).pages, {});
  assert.match(PT.normPages({ 1: 'gamebanana.com/mods/5', 4: 'gamebanana.com/mods/5' }).errors[0], /Part 1 and part 4 have the same page/);
  let pr = PT.setProjectPages({ 'a.b': { id: 'a.b', gb: 'https://gamebanana.com/mods/1', builds: [{ version: '1.0.0' }] } }, 'a.b', { 1: 'gamebanana.com/mods/11', 2: 'nonsense' });
  assert.deepEqual(pr['a.b'].gbParts, { 1: 'https://gamebanana.com/mods/11' });
  assert.equal(pr['a.b'].builds.length, 1);
  pr = PT.setProjectPages(pr, 'new.pack', {});
  assert.deepEqual(pr['new.pack'], { id: 'new.pack', builds: [], gbParts: {} });
});
