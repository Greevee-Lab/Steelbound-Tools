// SPDX-License-Identifier: GPL-3.0-or-later
// synthetic-image.js - a tiny self-made Xbox disc image (XDVDFS) with BIN0/XPR0
// texture containers, for tests of "Open your game image". No game data: the
// containers hold generated patterns, the program file is a stub header with a
// made-up layout, and every name is invented except the folder layout rules
// the studio looks for (default.xbe + media/).
//
// CLI: node tests/synthetic-image.js <out.iso> [sb|loc]
'use strict';
const fs = require('fs');
const BC = require('../js/core/bc.js');
const XPR = require('../js/core/xpr.js');
const { pattern } = require('./synthetic.js');

const SECTOR = 2048;
const TITLE = { sb: 0x43430002, loc: 0x43430009 };

function le32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }
const log2 = (n) => Math.round(Math.log2(n));

// Independent sbt1 reference (BigInt FNV-1a 64) over header + dense rows.
function refHash(code, w, h, denseRows) {
  let x = 0xcbf29ce484222325n;
  const feed = (buf) => { for (const c of buf) x = ((x ^ BigInt(c)) * 0x100000001b3n) & 0xffffffffffffffffn; };
  feed(Buffer.concat([le32(0x31544253), le32(code), le32(w), le32(h), le32(0)]));
  feed(denseRows);
  const s = (x === 0n ? 1n : x).toString(16).padStart(16, '0');
  return s;
}

// RGBA (top-down) -> BGRA bytes
function bgra(rgba) {
  const o = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) { o[i] = rgba[i + 2]; o[i + 1] = rgba[i + 1]; o[i + 2] = rgba[i]; o[i + 3] = rgba[i + 3]; }
  return o;
}

// One texture -> {xpr: Buffer, expect: {hash|null, code, w, h, why}}
// spec: {kind:'dxt1'|'dxt3'|'dxt5'|'lin32'|'swz32'|'swz16'|'zero'|'tiny', w, h, seed, mips}
function texture(spec) {
  const { w, h } = spec;
  let code, fmtw, size = 0, data, dense = null, mips = spec.mips || 1;
  const pat = (ww, hh) => pattern(spec.pattern || 'noise', ww, hh, spec.seed || 1);
  if (spec.kind === 'dxt1' || spec.kind === 'dxt3' || spec.kind === 'dxt5' || spec.kind === 'zero' || spec.kind === 'tiny') {
    code = spec.kind === 'dxt3' ? 0x0E : spec.kind === 'dxt5' ? 0x0F : 0x0C;
    const fmt = { 0x0C: 'BC1', 0x0E: 'BC2', 0x0F: 'BC3' }[code];
    const lv = [];
    let lw = w, lh = h;
    for (let i = 0; i < mips; i++) {
      let b;
      if (spec.kind === 'zero') b = Buffer.alloc(Math.max(1, lw >> 2) * Math.max(1, lh >> 2) * (code === 0x0C ? 8 : 16));
      else if (fmt === 'BC2') b = bc2(pat(lw, lh), lw, lh);
      else b = Buffer.from(BC.encode(pat(lw, lh), lw, lh, fmt));
      lv.push(b);
      lw = Math.max(1, lw >> 1); lh = Math.max(1, lh >> 1);
    }
    data = Buffer.concat(lv);
    dense = lv[0];
    fmtw = 0x2a | (code << 8) | (mips << 16) | (log2(w) << 20) | (log2(h) << 24);
  } else if (spec.kind === 'lin32') {
    code = 0x12;
    const pitch = Math.ceil(w * 4 / 64) * 64;
    const px = bgra(pat(w, h));
    data = Buffer.alloc(pitch * h, 0xee); // padding bytes must not enter the ID
    for (let y = 0; y < h; y++) px.copy(data, y * pitch, y * w * 4, (y + 1) * w * 4);
    dense = px;
    fmtw = 0x2a | (code << 8) | (1 << 16);
    size = ((w - 1) & 0xfff) | (((h - 1) & 0xfff) << 12) | (((pitch / 64) - 1) << 24);
    mips = 1;
  } else if (spec.kind === 'swz32') {
    code = 0x06;
    const px = bgra(pat(w, h));
    data = Buffer.from(XPR.swizzle32(px, w, h));
    dense = px;
    fmtw = 0x2a | (code << 8) | (1 << 16) | (log2(w) << 20) | (log2(h) << 24);
    mips = 1;
  } else if (spec.kind === 'swz16') { // R5G6B5 swizzled: the client never uploads it
    code = 0x05;
    data = Buffer.alloc(w * h * 2, 0x5a);
    fmtw = 0x2a | (code << 8) | (1 << 16) | (log2(w) << 20) | (log2(h) << 24);
    mips = 1;
  } else throw new Error('kind ' + spec.kind);
  const hsize = 2048;
  const head = Buffer.alloc(hsize, 0xad);
  Buffer.from('XPR0', 'latin1').copy(head, 0);
  head.writeUInt32LE(hsize + data.length, 4);
  head.writeUInt32LE(hsize, 8);
  head.writeUInt32LE(0x00040001, 12); // common: type 4 (texture), refcount 1
  head.writeUInt32LE(0, 16); // data: right after the header
  head.writeUInt32LE(0, 20); // lock
  head.writeUInt32LE(fmtw >>> 0, 24);
  head.writeUInt32LE(size >>> 0, 28);
  head.writeUInt32LE(0xffffffff, 32);
  let hash = null, why = '';
  if (spec.kind === 'zero') why = 'zero';
  else if (spec.kind === 'tiny') why = 'tiny';
  else if (spec.kind === 'swz16') why = 'format';
  else hash = refHash(code, w, h, dense);
  return { xpr: Buffer.concat([head, data]), expect: { hash, code, w, h, why, spec } };
}
// BC2 (DXT3): explicit 4-bit alpha + colour block (BC1 colour of the BC3 encoder)
function bc2(rgba, w, h) {
  const bc3 = Buffer.from(BC.encode(rgba, w, h, 'BC3'));
  const out = Buffer.alloc(bc3.length);
  const bw = Math.max(1, w >> 2), bh = Math.max(1, h >> 2);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const o = (by * bw + bx) * 16;
    for (let i = 0; i < 16; i++) {
      const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
      const a = (x < w && y < h) ? rgba[(y * w + x) * 4 + 3] >> 4 : 15;
      out[o + (i >> 1)] |= a << ((i & 1) * 4);
    }
    bc3.copy(out, o + 8, o + 8, o + 16);
  }
  return out;
}

// BIN0 archive of XPR0 entries, each entry 2048-aligned.
function bin0(xprs) {
  const n = xprs.length;
  let off = Math.ceil((8 + n * 8) / SECTOR) * SECTOR;
  const table = Buffer.alloc(off);
  Buffer.from('BIN0', 'latin1').copy(table, 0);
  table.writeUInt32LE(n, 4);
  const parts = [table];
  xprs.forEach((x, i) => {
    const padded = Math.ceil(x.length / SECTOR) * SECTOR;
    table.writeUInt32LE(off, 8 + i * 8);
    table.writeUInt32LE(padded, 12 + i * 8);
    parts.push(x, Buffer.alloc(padded - x.length));
    off += padded;
  });
  return Buffer.concat(parts);
}

// Program file stub: only the header fields the studio reads (title ID).
function xbeStub(titleId, name) {
  const b = Buffer.alloc(0x400);
  Buffer.from('XBEH', 'latin1').copy(b, 0);
  b.writeUInt32LE(0x10000, 0x104); // base address
  b.writeUInt32LE(0x10000 + 0x200, 0x118); // certificate address
  b.writeUInt32LE(titleId, 0x200 + 8);
  Buffer.from(name || 'SYNTHETIC', 'utf16le').copy(b, 0x200 + 0xc);
  b.writeUInt32LE(1, 0x200 + 0xa0);
  return b;
}

// XDVDFS image from a tree {name: Buffer | {subtree}}. Directory entries are
// chained as right children (a valid, if lopsided, binary tree).
function xiso(tree) {
  const sectors = []; // Buffers placed at sector indexes
  let next = 33; // after the volume descriptor (sector 32)
  const alloc = (len) => { const s = next; next += Math.max(1, Math.ceil(len / SECTOR)); return s; };
  function dir(node) {
    const names = Object.keys(node);
    // first pass: lay out children
    const ents = names.map((name) => {
      const v = node[name];
      if (Buffer.isBuffer(v)) { const s = alloc(v.length); sectors.push([s, v]); return { name, sector: s, size: v.length, attr: 0x80 }; }
      const d = dir(v);
      return { name, sector: d.sector, size: d.size, attr: 0x10 };
    });
    // table
    const recs = [];
    let pos = 0;
    const offs = ents.map((e) => { const o = pos; pos += Math.ceil((14 + e.name.length) / 4) * 4; return o; });
    const t = Buffer.alloc(Math.max(SECTOR, Math.ceil(pos / SECTOR) * SECTOR), 0xff);
    ents.forEach((e, i) => {
      const o = offs[i];
      t.writeUInt16LE(0, o);
      t.writeUInt16LE(i + 1 < ents.length ? offs[i + 1] / 4 : 0, o + 2);
      t.writeUInt32LE(e.sector, o + 4);
      t.writeUInt32LE(e.size, o + 8);
      t[o + 12] = e.attr;
      t[o + 13] = e.name.length;
      Buffer.from(e.name, 'latin1').copy(t, o + 14);
      recs.push(e);
    });
    const s = alloc(t.length);
    sectors.push([s, t]);
    return { sector: s, size: pos };
  }
  const root = dir(tree);
  const vd = Buffer.alloc(SECTOR);
  Buffer.from('MICROSOFT*XBOX*MEDIA', 'latin1').copy(vd, 0);
  vd.writeUInt32LE(root.sector, 0x14);
  vd.writeUInt32LE(root.size, 0x18);
  Buffer.from('MICROSOFT*XBOX*MEDIA', 'latin1').copy(vd, 0x7ec);
  const img = Buffer.alloc(next * SECTOR);
  vd.copy(img, 32 * SECTOR);
  for (const [s, b] of sectors) b.copy(img, s * SECTOR);
  return img;
}

// A small "game" for one title: returns {image, tree, expect: [..]}.
// Container names are made up; the category test uses its own names.
function syntheticGame(game) {
  const specs = [
    { kind: 'dxt1', w: 64, h: 32, seed: 1, mips: 3 },
    { kind: 'dxt3', w: 32, h: 32, seed: 2, pattern: 'text' },
    { kind: 'dxt5', w: 16, h: 64, seed: 3, pattern: 'text' },
    { kind: 'lin32', w: 20, h: 6, seed: 4 },
    { kind: 'swz32', w: 16, h: 8, seed: 5 },
    { kind: 'dxt1', w: 64, h: 32, seed: 1, mips: 3 }, // duplicate -> one entry, used twice
    { kind: 'zero', w: 32, h: 32 },
    { kind: 'tiny', w: 2, h: 2, seed: 6 },
    { kind: 'swz16', w: 8, h: 8 },
  ];
  const tex = specs.map(texture);
  const tree = {
    'default.xbe': xbeStub(TITLE[game], game === 'loc' ? '' : 'SYNTHETIC'),
    media: {
      bin: { 'PATTERNS.bin': bin0(tex.slice(0, 6).map((t) => t.xpr)), 'EDGECASES.bin': bin0(tex.slice(6).map((t) => t.xpr)), 'NOTEX.bin': bin0([Buffer.from('not a texture container')]) },
      title: { 'logo.xpr': texture({ kind: 'dxt1', w: 32, h: 16, seed: 9 }).xpr },
      other: { 'readme.txt': Buffer.from('synthetic test image') },
    },
  };
  const logo = texture({ kind: 'dxt1', w: 32, h: 16, seed: 9 });
  return { image: xiso(tree), tree, expect: tex.map((t) => t.expect).concat([logo.expect]) };
}

// A Line of Contact style atlas: 2048x2048 DXT1 made of four 1024 tiles,
// two of them equal (one ID for both).
function atlasXpr() {
  const T = 1024, W = 2048;
  const tiles = [pattern('checker', T, T, 1), pattern('rings', T, T, 2), pattern('checker', T, T, 1), pattern('gradient', T, T, 3)];
  const enc = tiles.map((t) => Buffer.from(BC.encode(t, T, T, 'BC1')));
  const pitch = (W / 4) * 8, tp = (T / 4) * 8;
  const data = Buffer.alloc(pitch * (W / 4));
  for (let k = 0; k < 4; k++) {
    const tx = k % 2, ty = k >> 1;
    for (let r = 0; r < T / 4; r++) enc[k].copy(data, (ty * (T / 4) + r) * pitch + tx * tp, r * tp, (r + 1) * tp);
  }
  const hsize = 2048;
  const head = Buffer.alloc(hsize);
  Buffer.from('XPR0', 'latin1').copy(head, 0);
  head.writeUInt32LE(hsize + data.length, 4);
  head.writeUInt32LE(hsize, 8);
  head.writeUInt32LE(0x00040001, 12);
  head.writeUInt32LE((0x2a | (0x0C << 8) | (1 << 16) | (11 << 20) | (11 << 24)) >>> 0, 24);
  head.writeUInt32LE(0xffffffff, 32);
  return { xpr: Buffer.concat([head, data]), tileHashes: enc.map((e) => refHash(0x0C, T, T, e)), atlasHash: refHash(0x0C, W, W, data) };
}

module.exports = { refHash, texture, bin0, xbeStub, xiso, syntheticGame, atlasXpr, TITLE };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node tests/synthetic-image.js <out.iso> [sb|loc]'); process.exit(2); }
  fs.writeFileSync(out, syntheticGame(process.argv[3] || 'sb').image);
  console.log('wrote ' + out);
}
