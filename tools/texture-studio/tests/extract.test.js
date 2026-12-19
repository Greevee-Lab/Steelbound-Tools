// SPDX-License-Identifier: GPL-3.0-or-later
// Tests for reading textures from a game image: sbt1 IDs, XDVDFS, BIN0/XPR0,
// deswizzle, decoding and the scan. Only self-made mini containers.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S1 = require('../js/core/sbt1.js');
const XPR = require('../js/core/xpr.js');
const XD = require('../js/core/xdvdfs.js');
const X = require('../js/core/extract.js');
const BC = require('../js/core/bc.js');
const SI = require('./synthetic-image.js');
const { pattern } = require('./synthetic.js');

const memReader = (buf) => ({ size: buf.length, async read(off, len) { if (off + len > buf.length) throw new Error('eof'); return new Uint8Array(buf.buffer, buf.byteOffset + off, len); } });

test('FNV-1a 64 and sbt1 test vectors from PACK_FORMAT.md', () => {
  assert.equal(S1.fnv64Hex(new Uint8Array(0)), 'cbf29ce484222325');
  assert.equal(S1.fnv64Hex(Buffer.from('a')), 'af63dc4c8601ec8c');
  assert.equal(S1.fnv64Hex(Buffer.from('foobar')), '85944171f73967e8');
  const lin = Uint8Array.from({ length: 64 }, (_, i) => i);
  assert.equal(S1.hash(2, 0x12, 4, 4, lin, 0, 16), '224532c1bc550205');
  const dxt = Uint8Array.from({ length: 16 }, (_, i) => i);
  assert.equal(S1.hash(1, 0x0C, 8, 4, dxt, 0, 16), '9dd1b671c45ec6d7');
  // all-zero examples (never looked up by the client)
  assert.equal(S1.hash(2, 0x12, 256, 256, new Uint8Array(256 * 256 * 4), 0, 1024), '3c2dbd7a7c6c2a55');
  assert.equal(S1.hash(2, 0x12, 64, 64, new Uint8Array(64 * 64 * 4), 0, 256), '338471d56d184e05');
  assert.equal(S1.isZero(2, 0x12, 64, 64, new Uint8Array(64 * 64 * 4), 0, 256), true);
  // limb arithmetic == BigInt reference on random data
  const rnd = pattern('noise', 97, 31, 5);
  let x = 0xcbf29ce484222325n;
  for (const c of rnd) x = ((x ^ BigInt(c)) * 0x100000001b3n) & 0xffffffffffffffffn;
  assert.equal(S1.fnv64Hex(rnd), x.toString(16).padStart(16, '0'));
  // pitch padding is not hashed; DXT smaller than a block has no ID
  const padded = new Uint8Array(4 * 32); for (let y = 0; y < 4; y++) padded.set(lin.subarray(y * 16, y * 16 + 16), y * 32);
  assert.equal(S1.hash(2, 0x12, 4, 4, padded, 0, 32), '224532c1bc550205');
  assert.equal(S1.hash(1, 0x0C, 2, 2, dxt, 0, 8), null);
});

test('swizzle round trip and client-identical DXT decode', () => {
  const lin = pattern('noise', 32, 8, 3);
  const swz = XPR.swizzle32(lin, 32, 8);
  assert.notDeepEqual(Buffer.from(swz), Buffer.from(lin));
  assert.deepEqual(Buffer.from(XPR.unswizzle32(swz, 0, 32, 8)), Buffer.from(lin));
  // known 4x4 morton order: texel (1,0) is the 2nd stored, (0,1) the 3rd
  const t = XPR.swizzleTables(4, 4);
  assert.deepEqual(Array.from(t.xs), [0, 1, 4, 5]);
  assert.deepEqual(Array.from(t.ys), [0, 2, 8, 10]);
  // DXT1 block: c0 = white, c1 = black, indices 0..3 per row -> rounded thirds
  const blk = Uint8Array.from([0xff, 0xff, 0x00, 0x00, 0xe4, 0xe4, 0xe4, 0xe4]);
  const px = XPR.decodeDxt(0x0C, blk, 0, 4, 4, 8);
  assert.deepEqual(Array.from(px.subarray(0, 16)), [255, 255, 255, 255, 0, 0, 0, 255, 170, 170, 170, 255, 85, 85, 85, 255]);
  // 3-colour mode (c0 <= c1): index 3 is transparent
  const blk3 = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  assert.equal(XPR.decodeDxt(0x0C, blk3, 0, 4, 4, 8)[3], 0);
  assert.equal(XPR.alphaKind({ code: 0x0C, levels: [{ w: 4, h: 4, pitch: 8 }] }, blk3, 0), '1bit');
  assert.equal(XPR.alphaKind({ code: 0x0C, levels: [{ w: 4, h: 4, pitch: 8 }] }, blk, 0), 'none');
  // BC1 from the studio's encoder: same pixels as bc.js up to the client's rounding (+-1)
  const img = pattern('gradient', 16, 16, 1), enc = BC.encode(img, 16, 16, 'BC1');
  const mine = XPR.decodeDxt(0x0C, enc, 0, 16, 16, 32), ref = BC.decode(enc, 16, 16, 'BC1');
  assert.ok(mine.every((v, i) => Math.abs(v - ref[i]) <= 1));
});

test('XDVDFS: files of a synthetic image, also at the full-dump partition offset', async () => {
  const g = SI.syntheticGame('sb');
  const img = await XD.open(memReader(g.image));
  const paths = img.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['default.xbe', 'media/bin/EDGECASES.bin', 'media/bin/NOTEX.bin', 'media/bin/PATTERNS.bin', 'media/other/readme.txt', 'media/title/logo.xpr']);
  assert.equal(img.base, 0);
  // same image behind a video partition (virtual reader, no big buffer)
  const base = 0x18300000;
  const shifted = { size: base + g.image.length, async read(off, len) {
    const out = new Uint8Array(len);
    const s = Math.max(off, base), e = Math.min(off + len, base + g.image.length);
    if (e > s) out.set(g.image.subarray(s - base, e - base), s - off);
    return out;
  } };
  const img2 = await XD.open(shifted);
  assert.equal(img2.base, base);
  assert.equal(img2.files.length, 6);
  const xbe = img2.files.find((f) => f.path === 'default.xbe');
  const head = await XD.subReader(shifted, xbe.offset, xbe.size).read(0, 4);
  assert.equal(Buffer.from(head).toString('latin1'), 'XBEH');
  await assert.rejects(XD.open(memReader(Buffer.alloc(200000))), /not an Xbox game image/);
});

test('scan: IDs equal the independent reference, edge cases skipped', async () => {
  for (const game of ['sb', 'loc']) {
    const g = SI.syntheticGame(game);
    const src = await X.fromImage(memReader(g.image), 'synthetic.iso');
    const lay = X.layout(src);
    assert.equal(lay.media, 'media');
    assert.deepEqual(lay.containers.map((c) => c.rel), ['bin/EDGECASES.bin', 'bin/NOTEX.bin', 'bin/PATTERNS.bin', 'title/logo.xpr']);
    const info = await X.detectGame(src, lay);
    assert.equal(info.game, game);
    assert.equal(info.how, 'xbe');
    const progress = [];
    const res = await X.scan(src, { game, onProgress: (d, t) => progress.push([d, t]) });
    const entries = X.toEntries(res.records, game);
    const want = g.expect.filter((e) => e.hash);
    const uniq = Array.from(new Set(want.map((e) => e.hash)));
    assert.deepEqual(entries.map((e) => e.hash).sort(), uniq.sort(), game);
    assert.equal(res.stats.skipped.zero, 1);
    assert.equal(res.stats.skipped.tiny, 1);
    assert.deepEqual(res.stats.skipped.format, { R5G6B5: 1 });
    assert.equal(res.stats.errors.length, 0);
    const dup = entries.find((e) => e.hash === want[0].hash);
    assert.equal(dup.uses, 2);
    assert.equal(dup.mips, 3);
    assert.deepEqual(progress[progress.length - 1], [res.stats.bytes, res.stats.bytes]);
    // pixels: mip 0 and a smaller mip, both decodable
    const p0 = await X.readRGBA(src, lay, dup.rec, 0), p2 = await X.readRGBA(src, lay, dup.rec, 2);
    assert.deepEqual([p0.w, p0.h, p2.w, p2.h], [64, 32, 16, 8]);
    assert.equal(X.thumbLevel(dup.rec, 16), 2);
    // linear texture with row padding and swizzled 32-bit: exact pixels back
    const lin = entries.find((e) => e.fmt === 'LIN_A8R8G8B8');
    assert.deepEqual(Buffer.from((await X.readRGBA(src, lay, lin.rec, 0)).data), Buffer.from(pattern('noise', 20, 6, 4)));
    const swz = entries.find((e) => e.fmt === 'A8R8G8B8');
    assert.deepEqual(Buffer.from((await X.readRGBA(src, lay, swz.rec, 0)).data), Buffer.from(pattern('noise', 16, 8, 5)));
    const t3 = entries.find((e) => e.fmt === 'DXT3');
    assert.notEqual(t3.alphaKind, 'none');
    assert.equal(entries.find((e) => e.src === 'title/logo.xpr').category, 'menu');
  }
});

test('scan: unpacked folder (media folder picked directly) gives the same IDs', async () => {
  const g = SI.syntheticGame('sb');
  const files = [];
  const add = (node, rel) => { for (const [k, v] of Object.entries(node)) { const r = rel ? rel + '/' + k : k; if (Buffer.isBuffer(v)) files.push({ path: r, size: v.length, reader: () => memReader(v) }); else add(v, r); } };
  add(g.tree.media, '');
  const src = X.fromFolder(files, 'media');
  const lay = X.layout(src);
  assert.equal(lay.media, null);
  const info = await X.detectGame(src, lay);
  assert.equal(info.game, null); // no default.xbe, no known container
  const res = await X.scan(src, { game: 'sb' });
  const want = Array.from(new Set(g.expect.filter((e) => e.hash).map((e) => e.hash))).sort();
  assert.deepEqual(X.toEntries(res.records, 'sb').map((e) => e.hash).sort(), want);
});

test('scan: cancel stops with AbortError', async () => {
  const g = SI.syntheticGame('sb');
  const src = await X.fromImage(memReader(g.image));
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(X.scan(src, { game: 'sb', signal: ac.signal }), (e) => e.name === 'AbortError');
});

test('Line of Contact atlas: one ID per 1024 tile (as the client), equal tiles once', async () => {
  const a = SI.atlasXpr();
  const image = SI.xiso({ 'default.xbe': SI.xbeStub(SI.TITLE.loc), media: { bin: { 'ATLAS.bin': SI.bin0([a.xpr]) } } });
  const src = await X.fromImage(memReader(image));
  const lay = X.layout(src);
  const res = await X.scan(src, { game: 'loc' });
  const entries = X.toEntries(res.records, 'loc');
  const ids = entries.map((e) => e.hash).sort();
  assert.deepEqual(ids, Array.from(new Set([a.atlasHash].concat(a.tileHashes))).sort());
  assert.equal(entries.length, 4); // atlas + 3 different tiles
  const atlas = entries.find((e) => e.hash === a.atlasHash);
  assert.equal(atlas.tiles.length, 3);
  const t1 = entries.find((e) => e.hash === a.tileHashes[1]);
  assert.deepEqual(t1.tile, [1, 0]);
  assert.equal(t1.atlasOf, a.atlasHash);
  const px = await X.readRGBA(src, lay, t1.rec, 0);
  assert.deepEqual([px.w, px.h], [1024, 1024]);
  const full = await X.readRGBA(src, lay, atlas.rec, 0);
  // tile pixels == the matching quarter of the atlas
  for (const y of [0, 511, 1023]) {
    const a0 = (y * 2048 + 1024) * 4, t0 = (y * 1024) * 4;
    assert.deepEqual(Buffer.from(full.data.subarray(a0, a0 + 4096)), Buffer.from(px.data.subarray(t0, t0 + 4096)));
  }
  // Steel Battalion never splits atlases
  const sb = X.toEntries((await X.scan(src, { game: 'sb' })).records, 'sb');
  assert.equal(sb.length, 1);
});

test('category suggestions follow the container (and size rules for Line of Contact)', () => {
  const t = (code, w, h) => ({ code, w, h });
  assert.equal(X.category('sb', 'BIN/TEX05.bin', t(0x0C, 256, 256))[0], 'ground');
  assert.equal(X.category('sb', 'BIN/TEXOBJ.bin', t(0x0C, 256, 256))[0], 'buildings');
  assert.equal(X.category('sb', 'BIN/DVDMOVIE.bin', t(0x0C, 512, 512))[0], 'cockpit');
  assert.equal(X.category('sb', 'Title/x.xpr', t(0x0C, 512, 512))[0], 'menu');
  assert.equal(X.category('loc', 'bin/TEXTURE.bin', t(0x0C, 1024, 512))[0], 'cockpit');
  assert.equal(X.category('loc', 'bin/TEXTURE.bin', t(0x0E, 512, 512))[0], 'font_hud');
  assert.equal(X.category('loc', 'bin/TEXTURE.bin', t(0x0C, 128, 128))[0], 'menu');
  assert.equal(X.category('sb', 'bin/other.bin', t(0x0C, 64, 64))[0], 'unknown');
});

test('Steel Battalion: HUD and text sheets in shared containers are told apart by their format', () => {
  const t = (code, w, h, mips) => ({ code, w, h, mips });
  const cat = (src, tt, a) => X.category('sb', src, tt, a)[0];
  // TEXOBJ: HUD and monitor text sheets are 256 × 256, no mip levels, DXT3 or 32-bit ARGB
  for (const code of [0x0E, 0x06, 0x12]) for (const a of ['none', '1bit', 'full']) assert.equal(cat('BIN/TEXOBJ.bin', t(code, 256, 256, 1), a), 'font_hud', code + ' ' + a);
  assert.match(X.category('sb', 'BIN/TEXOBJ.bin', t(0x0E, 256, 256, 1), 'full')[1], /HUD/);
  // buildings, trees, sky, clouds and cockpit parts stay where they were
  assert.equal(cat('BIN/TEXOBJ.bin', t(0x0C, 256, 256, 1), 'none'), 'buildings'); // DXT1 (cockpit parts)
  assert.equal(cat('BIN/TEXOBJ.bin', t(0x0E, 256, 256, 9), 'full'), 'buildings'); // mip-mapped (trees)
  assert.equal(cat('BIN/TEXOBJ.bin', t(0x0E, 512, 256, 1), 'full'), 'buildings'); // other size (clouds)
  assert.equal(cat('BIN/TEXOBJ.bin', t(0x06, 128, 128, 1), 'none'), 'buildings');
  assert.equal(cat('BIN/TEXOBJ.bin', t(0x0C, 1024, 512, 1), 'none'), 'buildings'); // sky
  // ADVANCE: menu text sheets (DXT3 without soft alpha), fonts and buttons (small DXT1 cut-outs)
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0E, 512, 512, 1), '1bit'), 'font_hud');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0E, 1024, 512, 1), 'none'), 'font_hud');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0C, 128, 256, 1), '1bit'), 'font_hud');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0C, 256, 128, 1), '1bit'), 'font_hud');
  // menu pictures stay menu
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0E, 512, 512, 1), 'full'), 'menu');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0C, 512, 512, 1), '1bit'), 'menu');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0C, 256, 256, 1), 'none'), 'menu');
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0C, 1024, 1024, 1), 'none'), 'menu');
  // without the alpha kind (older callers) nothing in ADVANCE becomes HUD
  assert.equal(cat('BIN/ADVANCE.bin', t(0x0E, 512, 512, 1)), 'menu');
  // Line of Contact keeps its own rules
  assert.equal(X.category('loc', 'bin/TEXTURE.bin', t(0x0E, 256, 128, 1), 'full')[0], 'effects');
  assert.equal(X.category('loc', 'bin/TEXTURE.bin', t(0x0E, 256, 256, 1), 'full')[0], 'unknown');
});

test('command line: summary, index and comparison with a dump index', () => {
  const os = require('os'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbts-cli-'));
  try {
    const g = SI.syntheticGame('sb');
    const iso = path.join(dir, 'synthetic.iso'), idx = path.join(dir, 'index.json'), dump = path.join(dir, 'dump.json');
    fs.writeFileSync(iso, g.image);
    const ids = Array.from(new Set(g.expect.filter((e) => e.hash).map((e) => e.hash)));
    // a made-up "dump": two IDs from the image and one runtime layer that is not in it
    fs.writeFileSync(dump, JSON.stringify({ textures: [{ hash: ids[0], w: 64, h: 32, fmt: 'DXT1' }, { hash: ids[1], w: 32, h: 32, fmt: 'DXT3' },
      { hash: 'ffffffffffffffff', w: 640, h: 480, fmt: 'LIN_A8R8G8B8', cpu: true }] }));
    const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'cli', 'image-index.js'), iso, '--out', idx, '--compare', dump]).toString();
    assert.match(out, /game: sb \(xbe, title 43430002\)/);
    assert.ok(out.includes('unique IDs: ' + ids.length + ' '), out);
    assert.match(out, /compare: dump 3 {2}matched 2 \(66\.7 %\) {2}not in image 1/);
    const j = JSON.parse(fs.readFileSync(idx, 'utf8'));
    assert.deepEqual(j.textures.map((e) => e.hash).sort(), ids.sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
