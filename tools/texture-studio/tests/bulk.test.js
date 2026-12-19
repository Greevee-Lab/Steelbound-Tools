// SPDX-License-Identifier: GPL-3.0-or-later
// Bulk export / import for external upscalers, and the limits for files
// from elsewhere (broken PNGs, decompression bombs, zip archives).
// Synthetic data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const B = require('../js/core/bytes.js');
const PNG = require('../js/core/png.js');
const Z = require('../js/core/zip.js');
const BU = require('../js/core/bulk.js');
const { pattern, fakeHash } = require('./synthetic.js');

const H1 = fakeHash('bulk-a'), H2 = fakeHash('bulk-b'), H3 = fakeHash('bulk-c'), H4 = fakeHash('bulk-d');
const ENTRIES = new Map([
  [H1, { hash: H1, w: 16, h: 8, alphaKind: 'none', category: 'ground' }],
  [H2, { hash: H2, w: 8, h: 8, alphaKind: '1bit', category: 'font_hud' }],
  [H3, { hash: H3, w: 8, h: 8, alphaKind: 'full', category: 'cockpit' }],
  [H4, { hash: H4, w: 8, h: 8, alphaKind: 'none', category: 'cpu', cpu: true }],
]);
function opaque(rgba) { const o = new Uint8Array(rgba); for (let i = 3; i < o.length; i += 4) o[i] = 255; return o; }
async function pngFile(path, rgba, w, h) {
  const bytes = await PNG.encodePNG(rgba, w, h);
  return { path, size: bytes.length, head: async () => bytes.subarray(0, 64), read: async () => bytes };
}
function textFile(path, s) {
  const b = new Uint8Array(Buffer.from(s));
  return { path, size: b.length, head: async () => b.subarray(0, 64), read: async () => b };
}
function origOf(e) {
  const d = pattern('rings', e.w, e.h, 3);
  for (let y = 0; y < e.h; y++) {
    for (let x = 0; x < e.w; x++) {
      const i = (y * e.w + x) * 4 + 3;
      d[i] = e.alphaKind === 'none' ? 255 : e.alphaKind === '1bit' ? (((x >> 1) ^ (y >> 1)) & 1 ? 255 : 0) : (x * 31 + y * 7) & 255;
    }
  }
  return { w: e.w, h: e.h, data: d };
}
function store() {
  const s = new Map();
  return { s, has: (h, sl) => s.has(h + ':' + sl), put: async (h, sl, v) => { s.set(h + ':' + sl, v); }, origRGBA: async (e) => origOf(e) };
}

test('matchName: hash with upscaler additions, folders, case, masks', () => {
  const k = ENTRIES;
  for (const n of [H1 + '.png', 'up/' + H1 + '_x4.png', H1.toUpperCase() + '-4x.PNG', 'realesrgan_' + H1 + '_out.png',
    'a\\b\\' + H1 + '_upscayl_4x_realesrgan-x4plus.png', H1 + '4x.png', 'x4_' + H1 + '.png']) {
    const m = BU.matchName(n, k);
    assert.deepEqual(m.hashes, [H1], n);
    assert.equal(m.mask, false, n);
  }
  for (const n of [H2 + '.alpha.png', H2 + '.alpha_x4.png', 'x/' + H2 + '_alpha-4x_out.png']) assert.equal(BU.matchName(n, k).mask, true, n);
  assert.deepEqual(BU.matchName('texture1.png', k).hashes, []);
  assert.deepEqual(BU.matchName('0123456789abcdef.png', k).runs, ['0123456789abcdef']);
  assert.deepEqual(BU.matchName(H1 + '_' + H2 + '.png', k).hashes.sort(), [H1, H2].sort());
});

test('classify: exact slots, nearest slot for other factors, shape and size limits', () => {
  assert.deepEqual(BU.classify(16, 8, 32, 16), { ok: true, slot: 'x2', factor: 2, resized: false });
  assert.deepEqual(BU.classify(16, 8, 64, 32), { ok: true, slot: 'x4', factor: 4, resized: false });
  assert.equal(BU.classify(16, 8, 48, 24).slot, 'x4');   // 3x -> 4x slot
  assert.equal(BU.classify(16, 8, 48, 24).resized, true);
  assert.equal(BU.classify(16, 8, 40, 20).slot, 'x2');   // 2.5x
  assert.equal(BU.classify(16, 8, 128, 64).slot, 'x4');  // 8x -> shrink
  assert.equal(BU.classify(16, 8, 64, 33).ok, true);     // one pixel of rounding
  assert.equal(BU.classify(16, 8, 64, 64).reason, 'wrong_shape');
  assert.equal(BU.classify(16, 8, 16, 8).reason, 'not_upscaled');
  assert.equal(BU.classify(2048, 2048, 8192, 8192).ok, true);
  assert.equal(BU.classify(2048, 2048, 16384, 16384).reason, 'too_large');
});

test('safeRel and parseManifest refuse paths out of the folder', () => {
  for (const p of ['a.png', 'cockpit/' + H1 + '.png', 'x_y-z/a.b.png']) assert.equal(BU.safeRel(p), true, p);
  for (const p of ['../a.png', '/a.png', 'C:/a.png', 'a\\b.png', 'a/../../b.png', './a.png', '', 'a//b.png', '.hidden/x.png']) assert.equal(BU.safeRel(p), false, p);
  const ok = { format: 'steelbound-texture-export', version: 1, game: 'sb', textures: [{ hash: H1, file: 'ground/' + H1 + '.png', w: 16, h: 8, alpha: 'none', category: 'ground' }] };
  assert.equal(BU.parseManifest(JSON.stringify(ok)).textures[0].hash, H1);
  const bad = (t) => JSON.stringify(Object.assign({}, ok, { textures: [Object.assign({}, ok.textures[0], t)] }));
  assert.throws(() => BU.parseManifest(bad({ file: '../../evil.png' })), /unsafe/);
  assert.throws(() => BU.parseManifest(bad({ alpha_file: 'C:/x.png' })), /unsafe/);
  assert.throws(() => BU.parseManifest(bad({ hash: '../x' })), /hash/);
  assert.throws(() => BU.parseManifest(bad({ w: 1e9 })), /size/);
  assert.throws(() => BU.parseManifest('{"format":"other"}'), /not a Texture Studio export/);
});

test('export plan, manifest (metadata only) and how-to', () => {
  const list = Array.from(ENTRIES.values()).concat([{ hash: fakeHash('small'), w: 4, h: 4, alphaKind: 'none', category: 'menu' }]);
  const plan = BU.exportPlan(list, { byCategory: true, alphaSeparate: true, minSize: 8 });
  assert.deepEqual(plan.skipped, { small: 1, locked: 1 });
  assert.deepEqual(plan.items.map((x) => x.file), ['cockpit/' + H3 + '.png', 'font_hud/' + H2 + '.png', 'ground/' + H1 + '.png']);
  assert.equal(plan.items.find((x) => x.hash === H2).alphaFile, 'font_hud/' + H2 + '.alpha.png');
  assert.equal(plan.items.find((x) => x.hash === H1).alphaFile, null);
  const m = BU.manifestFor('sb', plan);
  assert.equal(m.format, 'steelbound-texture-export');
  assert.match(m.tool, /^Steelbound Texture Studio \d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(m.textures[0]).sort(), ['alpha', 'alpha_file', 'category', 'file', 'format', 'h', 'hash', 'w']);
  assert.equal(BU.parseManifest(JSON.stringify(m)).textures.length, 3);
  const flat = BU.exportPlan(list, { byCategory: false });
  assert.ok(flat.items.every((x) => x.file === x.hash + '.png'));
  const how = BU.howToText('sb', plan);
  assert.match(how, /16-digit hash/);
  assert.match(how, /alpha\.png/);
  assert.match(how, /\r\n/);
});

test('import: suffixes, factors, alpha back, mask, duplicates, unknown, report', async () => {
  const st = store();
  const files = [
    await pngFile('out/' + H1 + '_x4_out.png', opaque(pattern('checker', 64, 32, 1)), 64, 32),   // exact 4x
    await pngFile('out/' + H2 + '-3x.png', opaque(pattern('text', 24, 24, 2)), 24, 24),          // 3x -> 4x, alpha dropped
    await pngFile('out/' + H2 + '.alpha_3x.png', opaque(pattern('rings', 24, 24, 2)), 24, 24),   // upscaled mask
    await pngFile('out/' + H3 + '_x2.png', opaque(pattern('rings', 16, 16, 2)), 16, 16),        // 2x, full alpha from original
    await pngFile('out/' + H3 + '_2x_again.png', opaque(pattern('rings', 16, 16, 4)), 16, 16),  // duplicate slot
    await pngFile('out/' + H1 + '_wrong.png', opaque(pattern('rings', 64, 64, 2)), 64, 64),     // wrong shape
    await pngFile('out/' + H4 + '.png', opaque(pattern('rings', 32, 32, 2)), 32, 32),           // locked
    await pngFile('out/holiday.png', opaque(pattern('rings', 8, 8, 2)), 8, 8),                  // unknown
    await pngFile('out/' + fakeHash('nope') + '.png', opaque(pattern('rings', 8, 8, 2)), 8, 8), // hash not in game
    textFile('out/manifest.json', '{}'),
    textFile('out/' + H1 + '_broken.png', 'not a png at all'),
  ];
  const plan = await BU.planImport(files, ENTRIES, { has: st.has, from4: true });
  const R = await BU.runImport(plan, st, { alpha: 'auto' });
  assert.equal(R.assigned.length, 2, BU.reportText(R));
  assert.deepEqual(R.assigned.map((x) => x.hash + ':' + x.slot).sort(), [H1 + ':x4', H2 + ':x4'].sort());
  assert.deepEqual(R.derived.map((x) => x.hash).sort(), [H1, H2].sort());
  assert.equal(R.resized.length, 1);
  assert.equal(R.masks.length, 1);
  assert.equal(R.duplicates.length, 1);
  assert.equal(R.wrongShape.length, 1);
  assert.equal(R.locked.length, 1);
  assert.equal(R.unknown.length, 2);
  assert.equal(R.badPng.length, 1);
  assert.equal(R.ignored.length, 1);
  const x4 = st.s.get(H1 + ':x4');
  assert.equal(x4.w, 64); assert.equal(x4.h, 32);
  assert.equal(PNG.alphaKind(x4.rgba), 'none');
  const h2 = st.s.get(H2 + ':x4');
  assert.equal(h2.w, 32);
  assert.match(h2.note, /resized from 24 x 24/);
  assert.match(h2.note, /alpha from .*alpha_3x\.png/);
  assert.notEqual(PNG.alphaKind(h2.rgba), 'none');
  assert.equal(st.s.get(H2 + ':x2').w, 16);
  const text = BU.reportText(R, 'test');
  for (const s of ['Imported (2)', 'Resized to the nearest slot (1)', 'Refused: other shape', 'Unknown files (no hash of this game) (2)', 'several files for the same slot']) assert.ok(text.indexOf(s) >= 0, s);
  assert.match(BU.summaryLine(R), /^2 imported, 2 2x from 4x, 1 resized/);
});

test('import: original alpha (no mask), keep image alpha, overwrite rules', async () => {
  const st = store();
  const files = [await pngFile(H3 + '_x2.png', opaque(pattern('rings', 16, 16, 2)), 16, 16)];
  let R = await BU.runImport(await BU.planImport(files, ENTRIES, { has: st.has }), st, { alpha: 'auto' });
  assert.equal(R.assigned.length, 1);
  assert.equal(PNG.alphaKind(st.s.get(H3 + ':x2').rgba), 'full');
  assert.match(st.s.get(H3 + ':x2').note, /alpha from the original/);
  // existing slot: skipped unless overwrite
  R = await BU.runImport(await BU.planImport(files, ENTRIES, { has: st.has }), st, {});
  assert.equal(R.exists.length, 1); assert.equal(R.assigned.length, 0);
  R = await BU.runImport(await BU.planImport(files, ENTRIES, { has: st.has, overwrite: true }), st, { alpha: 'image' });
  assert.equal(R.assigned.length, 1);
  assert.equal(PNG.alphaKind(st.s.get(H3 + ':x2').rgba), 'none');
  // "orig": original alpha even when the image has its own; opaque originals stay opaque
  const withA = pattern('text', 16, 16, 9);
  R = await BU.runImport(await BU.planImport([await pngFile(H3 + '.png', withA, 16, 16)], ENTRIES, { has: st.has, overwrite: true }), st, { alpha: 'orig' });
  const o = origOf(ENTRIES.get(H3));
  assert.equal(st.s.get(H3 + ':x2').rgba[3], o.data[3]);
  R = await BU.runImport(await BU.planImport([await pngFile(H1 + '.png', pattern('text', 32, 16, 9), 32, 16)], ENTRIES, { has: st.has }), st, { alpha: 'orig' });
  assert.equal(PNG.alphaKind(st.s.get(H1 + ':x2').rgba), 'none');
  // cut-out originals keep hard 0/255 alpha
  R = await BU.runImport(await BU.planImport([await pngFile(H2 + '.png', opaque(pattern('rings', 32, 32, 9)), 32, 32)], ENTRIES, { has: st.has }), st, {});
  assert.equal(PNG.alphaKind(st.s.get(H2 + ':x4').rgba), '1bit');
});

test('import can be cancelled between images', async () => {
  const st = store();
  const ac = new AbortController();
  const files = [await pngFile(H1 + '.png', opaque(pattern('rings', 32, 16, 1)), 32, 16), await pngFile(H3 + '.png', opaque(pattern('rings', 16, 16, 1)), 16, 16)];
  const plan = await BU.planImport(files, ENTRIES, {});
  const R = await BU.runImport(plan, st, { onProgress: () => ac.abort(), signal: ac.signal });
  assert.equal(R.cancelled, true);
  assert.equal(R.assigned.length, 1);
  assert.match(BU.summaryLine(R), /cancelled/);
});

// ---------------------------------------------------------------- files from elsewhere
function chunk(type, body) {
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  const tb = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(B.crc32(new Uint8Array(Buffer.concat([tb, body]))));
  return Buffer.concat([len, tb, body, crc]);
}
function rawPng(w, h, idat, ihdrExtra) {
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  if (ihdrExtra) ihdrExtra(ih);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
}

test('PNG decoder: decompression bomb, huge sizes and broken files are refused', async () => {
  // 64 x 64 header, but the data unpacks to 64 MB of zeros
  const bomb = rawPng(64, 64, zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 }));
  assert.ok(bomb.length < 200 * 1024);
  await assert.rejects(PNG.decodePNG(bomb), /unpacks to more than/);
  // size limits come from the header, before anything is unpacked
  await assert.rejects(PNG.decodePNG(rawPng(16385, 1, zlib.deflateSync(Buffer.alloc(10)))), /unsupported size/);
  await assert.rejects(PNG.decodePNG(rawPng(9000, 4, zlib.deflateSync(Buffer.alloc(10))), { maxSide: 8192 }), /limit 8192/);
  await assert.rejects(PNG.decodePNG(rawPng(0, 4, zlib.deflateSync(Buffer.alloc(10)))), /unsupported size/);
  // truncated data, bad filter, bad methods, garbage, bad IHDR length
  await assert.rejects(PNG.decodePNG(rawPng(8, 8, zlib.deflateSync(Buffer.alloc(10)))), /truncated/);
  const badFilter = Buffer.alloc(8 * (1 + 32)); badFilter[0] = 9;
  await assert.rejects(PNG.decodePNG(rawPng(8, 8, zlib.deflateSync(badFilter))), /bad filter/);
  await assert.rejects(PNG.decodePNG(rawPng(8, 8, zlib.deflateSync(Buffer.alloc(8 * 33)), (ih) => { ih[10] = 1; })), /unknown compression/);
  await assert.rejects(PNG.decodePNG(rawPng(8, 8, Buffer.from('not zlib data at all'))));
  await assert.rejects(PNG.decodePNG(new Uint8Array(Buffer.from('GIF89a....'))), /not a PNG/);
  const good = await PNG.encodePNG(pattern('rings', 8, 8, 1), 8, 8);
  assert.equal(PNG.pngSize(good).w, 8);
  const badLen = new Uint8Array(good); badLen[11] = 14;
  assert.equal(PNG.pngSize(badLen), null);
  for (let cut = 8; cut < good.length - 16; cut += 7) await assert.rejects(PNG.decodePNG(good.subarray(0, cut)), undefined, 'cut ' + cut);
  // the same files through the import: refused with a reason, nothing stored
  const st = store();
  const f = (name, b) => ({ path: name, size: b.length, head: async () => b.subarray(0, 64), read: async () => b });
  const bigHead = rawPng(32, 16, zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 }));
  const plan = await BU.planImport([f(H1 + '_bomb.png', bigHead), f(H3 + '_huge.png', rawPng(9000, 9000, Buffer.alloc(4)))], ENTRIES, {});
  assert.equal(plan.report.tooLarge.length, 1);
  const R = await BU.runImport(plan, st, {});
  assert.equal(R.failed.length, 1);
  assert.match(R.failed[0].detail, /unpacks to more than/);
  assert.equal(st.s.size, 0);
});

test('zip input: names are only matched, entries are size-limited, bombs refused', async () => {
  const zw = new Z.ZipWriter();
  const img = await PNG.encodePNG(opaque(pattern('checker', 32, 16, 1)), 32, 16);
  await zw.add('up/' + H1 + '_x2.png', img, 0);
  await zw.add('../../evil/' + H3 + '_x2.png', await PNG.encodePNG(opaque(pattern('checker', 16, 16, 1)), 16, 16), 8);
  await zw.add('bomb.bin', new Uint8Array(32 * 1024 * 1024), 8);
  const blob = zw.finish();
  assert.ok(blob.size < 1024 * 1024);
  const files = await BU.zipFiles(blob, { maxFileBytes: 4 * 1024 * 1024 });
  assert.equal(files.length, 3);
  const bomb = files.find((x) => x.path === 'bomb.bin');
  await assert.rejects(bomb.read(), /too large/);
  const st = store();
  const R = await BU.runImport(await BU.planImport(files, ENTRIES, { limits: { maxFileBytes: 4 * 1024 * 1024 } }), st, {});
  assert.equal(R.assigned.length, 2);
  assert.equal(R.ignored.length + R.tooLarge.length, 1);
  // a zip whose directory lies about the size: inflate stops at the stated size
  const zr = await new Z.ZipReader(blob).open();
  const e = zr.entry('bomb.bin');
  e.usize = 1000;
  await assert.rejects(zr.read('bomb.bin'), /unpacks to more than 1000/);
  await assert.rejects(BU.zipFiles(new Blob([new Uint8Array(100)])), /zip/);
});

test('batch method: Keep text crisp for HUD & fonts', () => {
  assert.equal(BU.batchMethod('font_hud', 'bicubic', true), 'crisp');
  assert.equal(BU.batchMethod('font_hud', 'bicubic', false), 'bicubic');
  assert.equal(BU.batchMethod('ground', 'scale2x', true), 'scale2x');
  assert.equal(BU.batchMethod('ground', 'evil', true), 'nearest');
});

test('bounded inflate keeps working for normal data', async () => {
  const d = new Uint8Array(Buffer.from('hello hello hello hello'));
  const z = await B.deflateZlib(d);
  assert.deepEqual(await B.inflateZlib(z, d.length), d);
  await assert.rejects(B.inflateZlib(z, d.length - 1), /unpacks to more than/);
  assert.deepEqual(await B.inflateZlib(z), d);
});

test('factor rule: under 1.5x refused, 1.5x to under 3x -> 2x, 3x and more -> 4x', async () => {
  assert.equal(BU.MIN_FACTOR, 1.5);
  assert.equal(BU.classify(64, 64, 65, 65).reason, 'not_upscaled');   // 1.02x (padding of an upscaler)
  assert.equal(BU.classify(64, 64, 95, 95).reason, 'not_upscaled');   // 1.48x
  assert.deepEqual(BU.classify(64, 64, 96, 96), { ok: true, slot: 'x2', factor: 1.5, resized: true });
  assert.equal(BU.classify(64, 64, 191, 191).slot, 'x2');              // 2.98x
  assert.equal(BU.classify(64, 64, 192, 192).slot, 'x4');              // 3x
  assert.equal(BU.classify(64, 64, 512, 512).slot, 'x4');              // 8x
  // in the import: listed as too small, nothing imported
  const plan = await BU.planImport([await pngFile(H1 + '_x1.png', pattern(17, 9, 1), 17, 9)], ENTRIES, {});
  assert.equal(plan.jobs.length, 0);
  assert.equal(plan.report.notUpscaled.length, 1);
  assert.match(BU.reportText(plan.report), /Refused: too small to be an upscale \(under 1\.5x\) \(1\)/);
});

test('manifest: game only sb or loc, every field type-checked', () => {
  const t0 = { hash: H1, file: 'ground/' + H1 + '.png', w: 16, h: 8, alpha: 'none', category: 'ground', format: 'DXT1' };
  const ok = { format: 'steelbound-texture-export', version: 1, game: 'loc', game_name: 'Line of Contact', hash_algo: 'sbt1-fnv64', tool: 'x', note: 'y',
    options: { by_category: true, alpha_separate: false, min_size: 0, skip_locked: true }, textures: [t0] };
  assert.equal(BU.parseManifest(JSON.stringify(ok)).game, 'loc');
  const top = (o) => JSON.stringify(Object.assign({}, ok, o));
  const tex = (o) => top({ textures: [Object.assign({}, t0, o)] });
  for (const g of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'SB', '', 1, null, ['sb'], { sb: 1 }]) {
    assert.throws(() => BU.parseManifest(top({ game: g })), /game must be "sb" or "loc"/, JSON.stringify(g));
  }
  assert.throws(() => BU.parseManifest('{"format":"steelbound-texture-export","version":1,"game":"sb","__proto__":{"x":1},"textures":"no"}'), /no texture list/);
  assert.throws(() => BU.parseManifest(JSON.stringify([ok])), /not a Texture Studio export/);
  assert.throws(() => BU.parseManifest(top({ game_name: 5 })), /game_name must be text/);
  assert.throws(() => BU.parseManifest(top({ hash_algo: 'md5' })), /hash_algo/);
  assert.throws(() => BU.parseManifest(top({ options: [] })), /options must be an object/);
  assert.throws(() => BU.parseManifest(top({ options: { by_category: 'yes' } })), /by_category/);
  assert.throws(() => BU.parseManifest(top({ options: { min_size: -1 } })), /min_size/);
  assert.throws(() => BU.parseManifest(tex({ w: '16' })), /bad size/);
  assert.throws(() => BU.parseManifest(tex({ h: 8.5 })), /bad size/);
  assert.throws(() => BU.parseManifest(tex({ alpha: 'half' })), /alpha must be/);
  assert.throws(() => BU.parseManifest(tex({ alpha: true })), /alpha must be/);
  assert.throws(() => BU.parseManifest(tex({ category: 'constructor' })), /unknown category/);
  assert.throws(() => BU.parseManifest(tex({ category: ['ground'] })), /unknown category/);
  assert.throws(() => BU.parseManifest(tex({ format: { x: 1 } })), /bad format/);
  assert.throws(() => BU.parseManifest(tex({ format: '<b>' })), /bad format/);
  assert.throws(() => BU.parseManifest(tex({ alpha_file: 7 })), /unsafe alpha file name/);
  assert.throws(() => BU.parseManifest(tex({ tile_of: 'x' })), /bad tile_of/);
  assert.throws(() => BU.parseManifest(tex({ tiles: '3' })), /bad tiles/);
  assert.throws(() => BU.parseManifest(top({ textures: ['x'] })), /not an object/);
  // the pack side refuses the same names
  const P = require('../js/core/sbpack.js');
  for (const g of ['constructor', '__proto__', 'toString']) assert.equal(P.isGame(g), false, g);
  assert.ok(P.checkMeta({ name: 'a', author: 'b', license: 'c', id: 'b.a', version: '1.0.0', game: 'constructor' }).indexOf('choose a game') >= 0);
});

test('report: alpha mask counted as used only when it was put in', async () => {
  const solid = (w, h, a) => { const d = new Uint8Array(w * h * 4).fill(200); for (let i = 3; i < d.length; i += 4) d[i] = a; return d; };
  const orig = solid(8, 8, 0);
  for (let i = 3; i < 32 * 4; i += 4) orig[i] = 255;
  const io = (got) => ({ origRGBA: async () => ({ w: 8, h: 8, data: orig }), put: async (h, s, r) => got.push(r.rgba[3]) });
  const files = async (imgAlpha) => [await pngFile(H2 + '_x4.png', solid(32, 32, imgAlpha), 32, 32), await pngFile(H2 + '.alpha_x4.png', new Uint8Array(32 * 32 * 4).fill(255), 32, 32)];
  const cases = [
    // [image alpha, mode, alpha in the result, mask used]
    [128, 'image', 128, false],
    [128, 'auto', 128, false],
    [255, 'auto', 255, true],   // opaque image: no alpha of its own -> the mask is put in
    [128, 'orig', 255, true],
  ];
  for (const [ia, mode, want, used] of cases) {
    const got = [];
    const plan = await BU.planImport(await files(ia), ENTRIES, { from4: false });
    const R = await BU.runImport(plan, io(got), { alpha: mode });
    assert.deepEqual(got, [want], mode + ' ' + ia);
    assert.equal(R.masks.length, used ? 1 : 0, mode + ' ' + ia);
    assert.equal(R.maskUnused.length, used ? 0 : 1, mode + ' ' + ia);
    if (!used) assert.match(BU.reportText(R), /Alpha masks not used \(1\):[\s\S]*the image keeps its own alpha/);
  }
  // original without transparency: a mask is never put in
  const H5 = fakeHash('bulk-e');
  const E5 = new Map([[H5, { hash: H5, w: 8, h: 8, alphaKind: 'none', category: 'menu' }]]);
  const plan = await BU.planImport([await pngFile(H5 + '_x4.png', solid(32, 32, 255), 32, 32), await pngFile(H5 + '.alpha_x4.png', solid(32, 32, 255), 32, 32)], E5, {});
  const R = await BU.runImport(plan, io([]), { alpha: 'orig' });
  assert.equal(R.masks.length, 0);
  assert.match(R.maskUnused[0].detail, /original has no transparency/);
});

test('report text shows control characters of file names as "?"', () => {
  const R = BU.planImport ? Object.assign({ files: 1 }, Object.fromEntries(['assigned', 'exists', 'unknown', 'ambiguous', 'ignored', 'wrongShape', 'tooLarge', 'notUpscaled', 'badPng', 'duplicates', 'resized', 'locked', 'masks', 'maskUnused', 'maskBad', 'derived', 'failed'].map((k) => [k, []]))) : null;
  R.unknown.push({ file: 'a' + String.fromCharCode(27) + '[2Jb' + String.fromCharCode(10) + 'c' + String.fromCharCode(0x2028) + '.png', detail: 'x' + String.fromCharCode(7) });
  const t = BU.reportText(R);
  assert.match(t, /a\?\[2Jb\?c\?\.png {2}x\?/);
  assert.doesNotMatch(t, /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u2028]/);
});

test('export clashes: an earlier export is found, a smaller one is named', () => {
  const entries = [H1, H2, H3].map((h) => ENTRIES.get(h));
  const plan = BU.exportPlan(entries.slice(0, 1), { byCategory: true });
  assert.deepEqual(BU.exportClashes(plan, []), []);
  assert.deepEqual(BU.exportClashes(plan, ['other.png', 'notes.txt']), []);
  const c = BU.exportClashes(plan, ['MANIFEST.JSON', 'Ground/' + H1.toUpperCase() + '.png']);
  assert.deepEqual(c, ['manifest.json', 'ground/' + H1 + '.png']);
  const t = BU.clashText(c, plan, 3);
  assert.match(t, /1 PNG file and manifest\.json of an earlier export \(3 textures\)/);
  assert.match(t, /only 1 textures: manifest\.json would then list only these/);
  assert.equal(BU.manifestCount('nope'), null);
});
