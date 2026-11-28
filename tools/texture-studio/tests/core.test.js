// SPDX-License-Identifier: GPL-3.0-or-later
// Core tests: bytes, PNG, BC, DDS, scaling, dump index. Synthetic data only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const B = require('../js/core/bytes.js');
const PNG = require('../js/core/png.js');
const BC = require('../js/core/bc.js');
const DDS = require('../js/core/dds.js');
const S = require('../js/core/scale.js');
const D = require('../js/core/dump.js');
const { pattern } = require('./synthetic.js');

const ascii = (s) => new Uint8Array(Buffer.from(s, 'latin1'));

test('crc32 and sha256 vectors', async () => {
  assert.equal(B.crc32(ascii('123456789')).toString(16), 'cbf43926');
  assert.equal(B.sha256Js(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(B.sha256Js(ascii('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const big = pattern('noise', 300, 217, 7); // not a multiple of 64 bytes
  assert.equal(B.sha256Js(big), await B.sha256Hex(big));
  for (const n of [55, 56, 63, 64, 65, 119, 120]) {
    const u = big.subarray(0, n);
    assert.equal(B.sha256Js(u), require('node:crypto').createHash('sha256').update(u).digest('hex'), 'len ' + n);
  }
});

// ---------------------------------------------------------------- PNG
function pngChunk(type, body) {
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
  const tb = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(B.crc32(new Uint8Array(Buffer.concat([tb, body]))));
  return Buffer.concat([len, tb, body, crc]);
}
function makePng(w, h, bd, ct, rows, extra, interlace) {
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = bd; ih[9] = ct; ih[12] = interlace ? 1 : 0;
  const raw = Buffer.concat(rows.map((r) => Buffer.concat([Buffer.from([0]), r])));
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ih),
    ...(extra || []), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]));
}

test('png roundtrip RGBA8', async () => {
  for (const [w, h] of [[1, 1], [7, 3], [64, 32]]) {
    const img = pattern('noise', w, h, w * h);
    for (let i = 3; i < img.length; i += 16) img[i] = (i * 7) & 0xFF; // varied alpha
    const enc = await PNG.encodePNG(img, w, h);
    assert.deepEqual(PNG.pngSize(enc), { w, h });
    const dec = await PNG.decodePNG(enc);
    assert.equal(dec.w, w); assert.equal(dec.h, h);
    assert.deepEqual(Buffer.from(dec.data), Buffer.from(img));
  }
});

test('png decode: gray 1-bit, palette + tRNS, 16-bit RGBA, gray+alpha, RGB key', async () => {
  // 1-bit gray 3x2: rows 101 / 010
  let d = await PNG.decodePNG(makePng(3, 2, 1, 0, [Buffer.from([0b10100000]), Buffer.from([0b01000000])]));
  assert.deepEqual(Array.from(d.data.filter((_, i) => i % 4 === 0)), [255, 0, 255, 0, 255, 0]);
  // palette 2x1 with tRNS: idx0 red alpha 0, idx1 green opaque
  d = await PNG.decodePNG(makePng(2, 1, 8, 3, [Buffer.from([0, 1])],
    [pngChunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0])), pngChunk('tRNS', Buffer.from([0]))]));
  assert.deepEqual(Array.from(d.data), [255, 0, 0, 0, 0, 255, 0, 255]);
  assert.equal(d.hasAlphaChannel, true);
  // 16-bit RGBA 1x1
  d = await PNG.decodePNG(makePng(1, 1, 16, 6, [Buffer.from([0xFF, 0xFF, 0x80, 0x00, 0x00, 0x00, 0x7F, 0xFF])]));
  assert.deepEqual(Array.from(d.data), [255, 128, 0, 127]);
  // gray+alpha 8-bit
  d = await PNG.decodePNG(makePng(1, 1, 8, 4, [Buffer.from([100, 50])]));
  assert.deepEqual(Array.from(d.data), [100, 100, 100, 50]);
  // RGB with tRNS colour key
  d = await PNG.decodePNG(makePng(2, 1, 8, 2, [Buffer.from([1, 2, 3, 9, 9, 9])], [pngChunk('tRNS', Buffer.from([0, 1, 0, 2, 0, 3]))]));
  assert.deepEqual(Array.from(d.data), [1, 2, 3, 0, 9, 9, 9, 255]);
});

test('png decode: Adam7 interlaced equals plain', async () => {
  const w = 11, h = 9, img = pattern('noise', w, h, 3);
  const A7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  const rows = [];
  for (const [x0, y0, dx, dy] of A7) {
    for (let y = y0; y < h; y += dy) {
      const r = [];
      for (let x = x0; x < w; x += dx) r.push(...img.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));
      if (r.length) rows.push(Buffer.from(r));
    }
  }
  const d = await PNG.decodePNG(makePng(w, h, 8, 6, rows, [], true));
  assert.deepEqual(Buffer.from(d.data), Buffer.from(img));
});

test('png rejects non-png and alphaKind', async () => {
  await assert.rejects(PNG.decodePNG(ascii('GIF89a......')));
  assert.equal(PNG.alphaKind(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255])), 'none');
  assert.equal(PNG.alphaKind(new Uint8Array([1, 2, 3, 0, 4, 5, 6, 255])), '1bit');
  assert.equal(PNG.alphaKind(new Uint8Array([1, 2, 3, 0, 4, 5, 6, 128])), 'full');
});

// ---------------------------------------------------------------- BC / DDS
function psnr(a, b, chans) {
  let se = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) for (const c of chans) { const d = a[i + c] - b[i + c]; se += d * d; n++; }
  return se === 0 ? 99 : 10 * Math.log10((255 * 255) / (se / n));
}

test('bc1/bc3 roundtrip quality', () => {
  const w = 64, h = 48;
  const grad = pattern('gradient', w, h);
  const bc1 = BC.encode(grad, w, h, 'BC1');
  assert.equal(bc1.length, 16 * 12 * 8);
  assert.ok(psnr(grad, BC.decode(bc1, w, h, 'BC1'), [0, 1, 2]) > 34);
  const solid = new Uint8Array(16 * 4).fill(0); for (let i = 0; i < 64; i += 4) { solid[i] = 255; solid[i + 1] = 0; solid[i + 2] = 255; solid[i + 3] = 255; }
  assert.equal(psnr(solid, BC.decode(BC.encode(solid, 4, 4, 'BC1'), 4, 4, 'BC1'), [0, 1, 2]), 99);
  const txt = pattern('text', w, h);
  const bc3 = BC.encode(txt, w, h, 'BC3');
  assert.equal(bc3.length, 16 * 12 * 16);
  const dec = BC.decode(bc3, w, h, 'BC3');
  assert.equal(psnr(txt, dec, [3]), 99, 'binary alpha exact in BC3');
  // odd size pads by clamping
  const odd = pattern('rings', 5, 3);
  assert.equal(BC.encode(odd, 5, 3, 'BC1').length, 2 * 1 * 8);
});

test('dds header and mip chain', async () => {
  const img = pattern('checker', 8, 4);
  const r = await DDS.encodeDDS(img, 8, 4, 'RGBA8');
  assert.equal(r.mips, 4); // 8x4, 4x2, 2x1, 1x1
  assert.equal(r.bytes.length, 128 + (32 + 8 + 2 + 1) * 4);
  const p = DDS.parseDDS(r.bytes);
  assert.deepEqual([p.w, p.h, p.fmt, p.mips, p.off], [8, 4, 'RGBA8', 4, 128]);
  assert.equal(B.rd32(r.bytes, 92), 0x000000FF, 'R mask in low byte (R8G8B8A8)');
  assert.deepEqual(Buffer.from(r.bytes.subarray(128, 128 + 128)), Buffer.from(img), 'level 0 stored as is');
  const c1 = await DDS.encodeDDS(pattern('gradient', 16, 16), 16, 16, 'BC1');
  assert.equal(c1.mips, 5);
  assert.equal(c1.bytes.length, 128 + (16 + 4 + 1 + 1 + 1) * 8);
  assert.equal(DDS.parseDDS(c1.bytes).fmt, 'BC1');
  assert.equal(String.fromCharCode(...c1.bytes.subarray(84, 88)), 'DXT1');
  const c3 = await DDS.encodeDDS(pattern('text', 12, 6), 12, 6, 'BC3');
  assert.equal(DDS.parseDDS(c3.bytes).fmt, 'BC3');
  assert.equal(c3.mips, DDS.fullChain(12, 6));
  const back = DDS.decodeDDSLevel0(c3.bytes);
  assert.equal(back.w, 12);
  const one = await DDS.encodeDDS(pattern('noise', 4, 4), 4, 4, 'RGBA8', { mips: false });
  assert.equal(one.mips, 1);
  assert.throws(() => DDS.parseDDS(new Uint8Array(64)));
});

test('mip filter keeps colour under transparent pixels', () => {
  const img = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // 2x2: one opaque red
  const lv = DDS.mipChain(img, 2, 2);
  assert.equal(lv.length, 2);
  assert.deepEqual(Array.from(lv[1].data), [255, 0, 0, 64]);
});

// ---------------------------------------------------------------- scaling
test('scaling helpers', () => {
  const img = pattern('checker', 8, 8);
  const n = S.upscale(img, 8, 8, 4, 'nearest');
  assert.equal(n.length, 32 * 32 * 4);
  assert.deepEqual(Array.from(n.subarray(0, 4)), Array.from(img.subarray(0, 4)));
  const e = S.upscale(img, 8, 8, 2, 'scale2x');
  assert.equal(e.length, 16 * 16 * 4);
  // Scale2x of a flat image is the same flat image
  const flat = new Uint8Array(4 * 4 * 4).fill(77);
  assert.ok(S.upscale(flat, 4, 4, 4, 'scale2x').every((v) => v === 77));
  assert.ok(S.upscale(flat, 4, 4, 2, 'bicubic').every((v) => v === 77));
  const sm = S.resize(pattern('noise', 16, 8), 16, 8, 8, 4, 'auto');
  assert.equal(sm.length, 8 * 4 * 4);
  const ca = S.copyAlpha(flat, 4, 4, new Uint8Array([0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]), 2, 2);
  assert.equal(ca[3], 0); assert.equal(ca[4 * 3 + 3], 255);
  assert.ok(S.dropAlpha(ca).filter((_, i) => i % 4 === 3).every((v) => v === 255));
  // transparent neighbours must not darken colour in bicubic
  const tr = new Uint8Array([200, 100, 50, 255, 0, 0, 0, 0, 0, 0, 0, 0, 200, 100, 50, 255]);
  const up = S.upscale(tr, 2, 2, 2, 'bicubic');
  for (let i = 0; i < up.length; i += 4) if (up[i + 3] > 32) assert.ok(Math.abs(up[i] - 200) <= 3, 'no dark fringe');
});

// ---------------------------------------------------------------- dump index
test('dump index parsing', () => {
  const text = '{\n"format":"sb-remaster-dump","version":1,\n"textures":[\n' +
    '{"hash":"00000000000000aa","png":"00000000000000aa.png","w":64,"h":32,"fmt":"DXT1","alpha_kind":"none","category":"cockpit","src":"a\\q"},\n' +
    '{"hash":"00000000000000bb","w":16,"h":16,"alpha":true,"cpu":true,"category":"menu"},\n' +
    '{"hash":"BAD","w":1,"h":1}\n]\n}\n';
  const e = D.parseIndex(text);
  assert.equal(e.length, 2);
  assert.equal(e[0].category, 'cockpit');
  assert.equal(e[0].src, 'a\\q'); // unescaped backslash repaired
  assert.equal(e[1].category, 'cpu');
  assert.equal(e[1].alphaKind, 'full');
  const broken = '{"hash":"00000000000000cc","w":8,"h":8,"category":"world"},\n{"hash":"00000000000000dd","w":8';
  assert.equal(D.parseIndex(broken).length, 1);
  assert.equal(D.guessGame('loc/dump', 'x'), 'loc');
  assert.equal(D.guessGame('dump', 'x'), 'sb');
  assert.equal(D.guessGame('', 'dump'), null);
  const f = D.entriesFromFiles(['00000000000000ee.png', 'other.txt'], new Map([['00000000000000ee', { w: 4, h: 4 }]]));
  assert.equal(f.length, 1);
});

test('dump index header: game, client version, format version', () => {
  // dump format 2 (Steelbound 0.7.1+): header names the game; strings escaped
  const v2 = '{\n"format":"sb-remaster-dump","version":2,"format_version":2,\n' +
    '"game":"loc","game_name":"Line of Contact","client":"Steelbound","client_version":"0.7.1",\n"textures":[\n' +
    '{"hash":"00000000000000aa","w":8,"h":8,"src":"a\\\\b \\"q\\" \\u00e4","category":"cockpit"}\n]\n}\n';
  assert.deepEqual(D.parseIndexMeta(v2), { game: 'loc', clientVersion: '0.7.1', formatVersion: 2 });
  assert.equal(D.parseIndex(v2)[0].src, 'a\\b "q" \u00e4');
  // old dumps: no header -> game from the folder
  assert.deepEqual(D.parseIndexMeta('{"format":"sb-remaster-dump","version":1,"textures":[]}'), { game: null, clientVersion: '', formatVersion: 1 });
  assert.equal(D.parseIndexMeta('{"version":1,"game":"line-of-contact","textures":[]}').game, 'loc');
  assert.equal(D.parseIndexMeta('{"game":"steel-battalion","textures":[]}').game, 'sb');
  assert.equal(D.parseIndexMeta('{"game":"other","textures":[]}').game, null);
  // broken file: header still read from the first lines
  assert.equal(D.parseIndexMeta('{\n"format":"sb-remaster-dump","version":2,\n"game":"sb","client_version":"dev",\n"textures":[\n{"hash":').game, 'sb');
});

test('dds: DXT3/DXT2 are BC2 like the client loads them', () => {
  const hdr = (fcc) => {
    const u = new Uint8Array(128 + 16);
    u.set(ascii('DDS '), 0); u[4] = 124; u[8] = 7; u[9] = 0x10; u[12] = 4; u[16] = 4; u[80] = 4;
    u.set(ascii(fcc), 84);
    return u;
  };
  assert.equal(DDS.parseDDS(hdr('DXT3')).fmt, 'BC2');
  assert.equal(DDS.parseDDS(hdr('DXT2')).fmt, 'BC2');
  assert.equal(DDS.parseDDS(hdr('DXT5')).fmt, 'BC3');
  assert.equal(DDS.decodeDDSLevel0(hdr('DXT3')).w, 4);
});
