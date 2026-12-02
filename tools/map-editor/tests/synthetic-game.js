// SPDX-License-Identifier: GPL-3.0-or-later
// synthetic-game.js - a tiny self-made "Line of Contact" for the Map Editor
// tests: a program file with made-up map tables at the places the editor reads,
// made-up start point files, made-up ground (smooth hills from sine waves),
// made-up map images (four coloured quarters) and made-up collision shapes
// (simple boxes in an archive laid out like the game's), made-up 3D models
// (a few boxes as triangle strips, same archive layout),
// packed into a small Xbox disc image (XDVDFS). No game data: every number is
// invented here; only the layout rules the editor looks for are the same.
//
// CLI: node tests/synthetic-game.js <out.iso>
'use strict';
const LD = require('../js/core/locdata.js');

const SECTOR = 2048;
const BASE = 0x10000;

// Made-up maps: 0 = three bases with buildings + start file + ground,
// 1 = two bases, no ground, 2 = one base, no start file, others empty.
function mapSpec(m) {
  if (m === 0) return { bases: [{ id: 0, x: 3000, z: 3000, yaw: 0, side: 0, str: 30 }, { id: 1, x: 7000, z: 9000, yaw: Math.PI, side: 1, str: 50 }, { id: 2, x: 10500, z: 4000, yaw: Math.PI / 2, side: 2, str: 12 }], ring: 180, starts: true, ground: true };
  if (m === 1) return { bases: [{ id: 0, x: 2000, z: 12000, yaw: 0, side: 0, str: 20 }, { id: 3, x: 12000, z: 2000, yaw: -Math.PI / 2, side: 1, str: 20 }], ring: 120, starts: true, ground: false };
  if (m === 2) return { bases: [{ id: 5, x: 7000, z: 7000, yaw: 0.25, side: 2, str: 40 }], ring: 90, starts: false, ground: true };
  return { bases: [], ring: 0, starts: false, ground: false };
}

function obj(type, xm, zm, yaw, extra) {
  const b = Buffer.alloc(LD.OBJ_SIZE);
  b.writeUInt16LE(0x0101, 0);
  b.writeUInt16LE(type, 2);
  b.writeUInt16LE(extra && extra.atari !== undefined ? extra.atari : 0xffff, 8); // collision shape (0xFFFF = none)
  b.writeFloatLE(xm * 100, 0x0c);
  b.writeFloatLE(0, 0x10);
  b.writeFloatLE(zm * 100, 0x14);
  b.writeFloatLE(yaw, 0x1c);
  b.writeUInt16LE(extra && extra.id !== undefined ? extra.id : 0x7fff, 0x26);
  b[0x28] = extra && extra.side !== undefined ? extra.side : 3;
  b[0x29] = extra && extra.str !== undefined ? extra.str : 0;
  b.writeUInt32LE(extra && extra.flags !== undefined ? extra.flags : 0, 0x2c);
  return b;
}

// Made-up collision shapes (cm, object frame): [radius, parts, top-level boxes [cx, cy, cz, hx, hy, hz, child?]]
const SHAPES = [
  [700, 1, [[0, 150, -400, 500, 150, 20, true], [480, 150, 0, 20, 150, 400]]], // 0: wall corner (L), first box with a child
  [1900, 1, [[0, 400, 0, 1000, 400, 1500]]],                                 // 1: hangar 20 x 8 x 30 m
  [3000, 1, [[0, 1500, 0, 600, 1500, 600]]],                                 // 2: tower 12 x 30 x 12 m
  [1200, 1, [[0, 200, 0, 800, 200, 800]]],                                   // 3: rock 16 x 4 x 16 m
  [3000, 1, [[-1500, 1000, -1500, 1000, 1000, 1000]]],                       // 4: structure of a base, off its centre
  [900, 3, [[0, 300, 0, 500, 300, 500]]],                                    // 5: three parts (not a map object shape)
];
const PART_SHAPE = { 0x3ac: 0, 0x3ae: 1, 0x3b0: 2 }; // 0x3b2: no collision shape
const TYPE_ROCK = 0x348, TYPE_MULTI = 0x350;
// map 0 only: other objects (index = 10 start points + 3 x 6 base objects + 1 = 28..32)
const OTHERS0 = [
  { type: 0x3ce, x: 6000, z: 6000, flags: 0 },                       // 28: movable, no collision shape
  { type: TYPE_ROCK, x: 3000, z: 3300, flags: 0, atari: 3 },         // 29: movable rock
  { type: TYPE_ROCK, x: 3060, z: 3300, flags: 1, atari: 3 },         // 30: keeps its own height (cannot move)
  { type: TYPE_MULTI, x: 3120, z: 3300, flags: 0, atari: 5 },        // 31: shape with three parts (size unknown)
  { type: 0x4d4, x: 3180, z: 3300, flags: 9 },                       // 32: a special (system) object of the game
];

// BIN0 archive of the shapes (u32 'BIN0', u32 count, {offset, size} each, entries 16-byte aligned)
function atariBin() {
  const entries = SHAPES.map(([radius, parts, boxes]) => {
    const nodes = [];
    boxes.forEach((b, i) => {
      const last = i === boxes.length - 1;
      const node = (box, kids, sib) => {
        const n = Buffer.alloc(LD.ATARI_NODE);
        n.writeInt32LE(box[0], 0); n.writeInt32LE(box[1], 4); n.writeInt32LE(box[2], 8);
        n.writeUInt16LE(box[3], 12); n.writeUInt16LE(box[4], 14); n.writeUInt16LE(box[5], 16);
        n.writeInt16LE(kids ? 1 : 0, 0x12); n.writeUInt16LE(1, 0x14); n.writeInt32LE(sib, 0x18);
        return n;
      };
      // a box with a child: the parent only groups (larger than its child, as an outer box would be)
      if (b[6]) { nodes.push(node([b[0], b[1], b[2], b[3] + 200, b[4] + 200, b[5] + 200], true, last ? 0 : 2 * LD.ATARI_NODE)); nodes.push(node(b, false, 0)); }
      else nodes.push(node(b, false, last ? 0 : LD.ATARI_NODE));
    });
    const head = Buffer.alloc(0x18);
    head.writeInt32LE(radius, 0); head.writeUInt32LE(parts, 4); head.writeUInt32LE(8, 0x10);
    return Buffer.concat([head].concat(nodes));
  });
  return bin0(entries);
}

// Made-up 3D models (cm, object frame), stored at the number of the object type that uses them. A model is a list
// of parts after the object itself: {parent, t: [x, y, z], r: [x, y, z], stride, boxes: [[cx, cy, cz, hx, hy, hz]]};
// each box becomes the band of its four walls (a triangle strip), boxes of one part are joined by repeated
// vertices like the game joins strips.
const MODELS = {
  0x3b2: [{ parent: 0, t: [0, 0, 0], r: [0, 0, 0], stride: 20, boxes: [[-1000, 150, 0, 300, 150, 200], [900, 300, 100, 200, 300, 300]] }], // two huts
  0x350: [{ parent: 0, t: [0, 0, 0], r: [0, 0, 0], stride: 16, boxes: [[0, 250, 0, 600, 250, 400]] }],                                     // shed 12 x 5 x 8 m
  0x3ce: [                                                                                                                              // mast with a turned arm
    { parent: 0, t: [0, 0, 0], r: [0, 0, 0], stride: 20, boxes: [[0, 500, 0, 50, 500, 50]] },
    { parent: 1, t: [0, 900, 0], r: [0, 0.5, 0], stride: 20, boxes: [[300, 0, 0, 300, 20, 20]] },
  ],
};
const MODEL_COUNT = 0x4e0; // entries up to the largest type the maps use; types without a model get an empty entry

function modelEntry(parts) {
  const n = parts.length + 1, H = 0x50;
  const descs = [], lists = [];
  for (const p of parts) {
    const verts = [], idx = [];
    for (const [cx, cy, cz, hx, hy, hz] of p.boxes) {
      const base = verts.length;
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { verts.push([cx + sx * hx, cy - hy, cz + sz * hz]); verts.push([cx + sx * hx, cy + hy, cz + sz * hz]); }
      const band = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1].map((k) => base + k);
      if (idx.length) idx.push(idx[idx.length - 1], band[0]); // join: repeated vertices (triangles without area)
      idx.push(...band);
    }
    const vb = Buffer.alloc(verts.length * p.stride);
    verts.forEach((v, i) => { vb.writeInt16LE(v[0], i * p.stride); vb.writeInt16LE(v[1], i * p.stride + 2); vb.writeInt16LE(v[2], i * p.stride + 4); });
    const d = Buffer.alloc(LD.MODEL_PART);
    p.t.forEach((v, k) => d.writeFloatLE(v, 4 * k)); p.r.forEach((v, k) => d.writeFloatLE(v, 12 + 4 * k));
    d.writeUInt32LE(p.stride === 20 ? 0x152 : 0x52, 0x18); d.writeUInt32LE(vb.length, 0x1c); d.writeUInt32LE(LD.PRIM_TRIANGLE_STRIP, 0x20);
    d.writeUInt16LE(LD.MODEL_PART, 0x24); d.writeUInt16LE(idx.length - 2, 0x26); d.writeUInt16LE(verts.length, 0x28);
    descs.push(Buffer.concat([d, vb]));
    const ib = Buffer.alloc(idx.length * 2);
    idx.forEach((v, i) => ib.writeUInt16LE(v, 2 * i));
    lists.push(ib);
  }
  // part list: head (8) + table (8 per part) + parents, then the parts
  const tableLen = 8 + 8 * n, parentsLen = (n + 3) & ~3;
  const head = Buffer.alloc(tableLen + parentsLen);
  head[0] = n; head.writeUInt16LE(tableLen, 2);
  head.writeUInt32LE(8, 8); head.writeUInt32LE(0x18, 12); // part 0: the object itself (no vertices)
  let off = tableLen + parentsLen;
  descs.forEach((dsc, i) => { head.writeUInt32LE(off, 8 + 8 * (i + 1)); head.writeUInt32LE(dsc.length, 12 + 8 * (i + 1)); off += dsc.length; });
  head[tableLen] = 0xff;
  parts.forEach((p, i) => { head[tableLen + 1 + i] = p.parent; });
  const partList = Buffer.concat([head].concat(descs));
  const listTable = Buffer.alloc(8 * parts.length);
  let lo = listTable.length;
  lists.forEach((l, i) => { listTable.writeUInt32LE(lo, 8 * i); listTable.writeUInt32LE(l.length, 8 * i + 4); lo += l.length; });
  const top = Buffer.alloc(H);
  top.writeUInt32LE(H, 0); top.writeUInt32LE(H + partList.length, 0x18);
  return Buffer.concat([top, partList, listTable].concat(lists));
}

function modelBin() {
  const empty = Buffer.from([0x50, 0, 0, 0]); // like the game's unused entries (too short to be a model)
  const entries = [];
  for (let t = 0; t < MODEL_COUNT; t++) entries.push(MODELS[t] ? modelEntry(MODELS[t]) : empty);
  return bin0(entries);
}

// BIN0 archive (u32 'BIN0', u32 count, {offset, size} each, entries 16-byte aligned)
function bin0(entries) {
  const dirLen = 8 + 8 * entries.length;
  const out = [Buffer.alloc(dirLen)];
  let off = (dirLen + 15) & ~15;
  out[0].writeUInt32LE(LD.BIN0_MAGIC, 0); out[0].writeUInt32LE(entries.length, 4);
  if (off > dirLen) out.push(Buffer.alloc(off - dirLen));
  entries.forEach((e, i) => {
    out[0].writeUInt32LE(off, 8 + 8 * i); out[0].writeUInt32LE(e.length, 12 + 8 * i);
    const pad = ((e.length + 15) & ~15) - e.length;
    out.push(e, Buffer.alloc(pad));
    off += e.length + pad;
  });
  return Buffer.concat(out);
}

// Objects of a made-up map; the last map's end marker is cut to 4 bytes (as at the end of a section)
function mapObjects(m) {
  const s = mapSpec(m);
  const list = [];
  for (let k = 0; k < 10; k++) list.push(obj(LD.TYPE_START, 500 + 50 * k, 500, 0, { flags: 4 })); // start placeholders
  for (const b of s.bases) {
    list.push(obj(LD.TYPE_BASE, b.x, b.z, b.yaw, { id: b.id, side: b.side, str: b.str, flags: LD.FLAG_BASE, atari: 4 }));
    LD.PART_TYPES.forEach((t, i) => {
      const a = (i / 4) * Math.PI * 2 + 0.3;
      list.push(obj(t, b.x + Math.sin(a) * s.ring, b.z + Math.cos(a) * s.ring, a, { flags: 0x400, atari: PART_SHAPE[t] }));
    });
    list.push(obj(LD.PART_TYPES[0], b.x + 20, b.z - 15, 0, { flags: 0x400, atari: PART_SHAPE[LD.PART_TYPES[0]] })); // core building
  }
  if (m === 0) for (const o of OTHERS0) list.push(obj(o.type, o.x, o.z, 0, o));
  else list.push(obj(0x3ce, 6000, 6000, 0)); // something else
  const end = Buffer.alloc(4);
  end.writeUInt16LE(0xffff, 2);
  return Buffer.concat(list.concat([end]));
}

function rstart(m) {
  const b = Buffer.alloc(LD.RSTART_SIZE);
  b.writeInt32LE(1, 0);
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    const o = 4 + 32 * k;
    b.writeFloatLE((7000 + Math.sin(a) * 4000) * 100, o);
    b.writeFloatLE(4000 + 100 * m, o + 4);
    b.writeFloatLE((7000 + Math.cos(a) * 4000) * 100, o + 8);
    b.writeFloatLE(a + Math.PI, o + 12);
  }
  return b;
}

// Ground height in cm for a made-up landscape (smooth hills), 3 planes like the real file
function groundHeight(i, j, m) {
  return 6000 + 2500 * Math.sin(i / 23 + m) * Math.cos(j / 31) + 1500 * Math.sin((i + j) / 47);
}
function gnd(m) {
  const n = LD.GRID;
  const b = Buffer.alloc(LD.GND_SIZE);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    b.writeFloatLE(groundHeight(i, j, m), k * 4);
    b.writeFloatLE(0, (n * n + k) * 4);
    b.writeUInt32LE((k * 2654435761) >>> 0, (2 * n * n + k) * 4); // not floats, like the real third plane
  }
  return b;
}

// Made-up map image: the four quarters of the map in four colours, so a test can check the placement.
// QUARTER_RGB[(z in north half ? 2 : 0) + (x in east half ? 1 : 0)] = [r, g, b]
const QUARTER_RGB = [[200, 180, 40], [40, 60, 200], [40, 170, 60], [210, 40, 40]]; // SW yellow, SE blue, NW green, NE red
function quarterAt(xCell, zCell, n) { return QUARTER_RGB[(zCell >= n / 2 ? 2 : 0) + (xCell >= n / 2 ? 1 : 0)]; }
// opts: {size (default 280), bpp 24|32, topFirst} - written like the real files (bottom row first) unless topFirst
function tga(opts) {
  const o = Object.assign({ size: LD.GRID, bpp: 32, topFirst: false }, opts || {});
  const n = o.size, bp = o.bpp / 8;
  const b = Buffer.alloc(18 + n * n * bp + 26);
  b[2] = 2;
  b.writeUInt16LE(n, 12); b.writeUInt16LE(n, 14);
  b[16] = o.bpp; b[17] = (o.bpp === 32 ? 8 : 0) | (o.topFirst ? 0x20 : 0);
  for (let r = 0; r < n; r++) {
    const shown = o.topFirst ? r : n - 1 - r; // row as shown in an image viewer
    const z = shown; // shown row y covers z cell y (x right, z down)
    for (let x = 0; x < n; x++) {
      const c = quarterAt(x, z, n), q = 18 + (r * n + x) * bp;
      b[q] = c[2]; b[q + 1] = c[1]; b[q + 2] = c[0];
      if (bp === 4) b[q + 3] = 160 + (x % 90);
    }
  }
  Buffer.from('TRUEVISION-XFILE.', 'latin1').copy(b, b.length - 18); // footer of a TGA 2.0 file (last byte stays 0)
  return b;
}

// Program file. opts: {titleId, badCall, mapsInOwnSections}
function xbe(opts) {
  const o = opts || {};
  const sections = [];
  // code: the two calls the client hooks
  const text = Buffer.alloc(0x2000, 0x90);
  const textVa = 0x2e000;
  for (const c of LD.CHECK_CALLS) {
    const off = c.va - textVa;
    text[off] = 0xe8;
    text.writeInt32LE((c.target - (c.va + 5)) | 0, off + 1);
  }
  if (o.badCall) text[LD.CHECK_CALLS[1].va - textVa + 1] ^= 0x10;
  sections.push({ name: '.text', va: textVa, data: text });
  // map data: one section per map (the end marker of each map sits at the end of its section)
  const ptrs = [];
  let va = 0x300000;
  for (let m = 0; m < LD.MAPS; m++) {
    const d = mapObjects(m);
    sections.push({ name: 'seg' + String(m).padStart(2, '0'), va, data: d });
    ptrs.push(va);
    va += Math.ceil((d.length + 0x100) / 0x1000) * 0x1000;
  }
  // tables
  const dataVa = 0x22f000;
  const data = Buffer.alloc(0x1000);
  ptrs.forEach((p, m) => data.writeUInt32LE(p, LD.T_MAP_OBJECTS - dataVa + 4 * m));
  for (let m = 0; m < LD.MAPS; m++) {
    const ids = mapSpec(m).bases.map((b) => b.id);
    data.writeInt32LE(ids[0] || 0, LD.T_CTC_HOME0 - dataVa + 4 * m);
    data.writeInt32LE(ids[ids.length - 1] || 0, LD.T_CTC_HOME1 - dataVa + 4 * m);
    for (let i = 0; i < LD.CTC_SIDES_PER_MAP; i++) data.writeInt32LE(i % 3 === 0 ? 1 : 0, LD.T_CTC_SIDES - dataVa + 4 * (m * LD.CTC_SIDES_PER_MAP + i));
  }
  sections.push({ name: '.data', va: dataVa, data });
  // layout: header (0x1000) + sections
  const head = Buffer.alloc(0x1000);
  Buffer.from('XBEH', 'latin1').copy(head, 0);
  head.writeUInt32LE(BASE, 0x104);
  head.writeUInt32LE(BASE + 0x200, 0x118);
  head.writeUInt32LE(sections.length, 0x11c);
  head.writeUInt32LE(BASE + 0x300, 0x120);
  head.writeUInt32LE(o.titleId || LD.LOC_TITLE_ID, 0x200 + 8);
  Buffer.from('SYNTHETIC', 'utf16le').copy(head, 0x200 + 0xc);
  head.writeUInt32LE(4, 0x200 + 0xa0);
  let raw = 0x1000;
  const parts = [head];
  sections.forEach((s, k) => {
    const h = 0x300 + k * 56;
    head.writeUInt32LE(0, h);
    head.writeUInt32LE(s.va, h + 4);
    head.writeUInt32LE(s.data.length + 0x60, h + 8); // virtual size larger (zero filled), like the real file
    head.writeUInt32LE(raw, h + 12);
    head.writeUInt32LE(s.data.length, h + 16);
    parts.push(s.data);
    raw += s.data.length;
  });
  return Buffer.concat(parts);
}

// XDVDFS image from a tree {name: Buffer | {subtree}}
function xiso(tree) {
  const sectors = [];
  let next = 33;
  const alloc = (len) => { const s = next; next += Math.max(1, Math.ceil(len / SECTOR)); return s; };
  function dir(node) {
    const ents = Object.keys(node).map((name) => {
      const v = node[name];
      if (Buffer.isBuffer(v)) { const s = alloc(v.length); sectors.push([s, v]); return { name, sector: s, size: v.length, attr: 0x80 }; }
      const d = dir(v);
      return { name, sector: d.sector, size: d.size, attr: 0x10 };
    });
    let pos = 0;
    const offs = ents.map((e) => { const q = pos; pos += Math.ceil((14 + e.name.length) / 4) * 4; return q; });
    const t = Buffer.alloc(Math.max(SECTOR, Math.ceil(pos / SECTOR) * SECTOR), 0xff);
    ents.forEach((e, i) => {
      const q = offs[i];
      t.writeUInt16LE(0, q);
      t.writeUInt16LE(i + 1 < ents.length ? offs[i + 1] / 4 : 0, q + 2);
      t.writeUInt32LE(e.sector, q + 4);
      t.writeUInt32LE(e.size, q + 8);
      t[q + 12] = e.attr;
      t[q + 13] = e.name.length;
      Buffer.from(e.name, 'latin1').copy(t, q + 14);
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

// {tree, image}: the files of the made-up game and its disc image
function syntheticGame(opts) {
  const stg = {}, bump = {};
  for (let m = 0; m < 3; m++) {
    const s = mapSpec(m);
    if (s.starts) stg['rstart' + String(m).padStart(2, '0') + '.rst'] = rstart(m);
    if (s.ground) bump['map' + String(m).padStart(2, '0') + '.gnd'] = gnd(m);
  }
  // map 0: like the real files; map 1: other spelling, 24 bit, top row first; map 2: none
  bump['map00rgb.tga'] = tga();
  bump['MAP01RGB.tga'] = tga({ bpp: 24, topFirst: true });
  const media = { StgData: stg, BumpData: bump };
  // noShapes: neither collision shapes nor models; noModels: collision shapes only
  if (!(opts && opts.noShapes)) media.bin = { 'ATARI.bin': atariBin() };
  if (!(opts && (opts.noShapes || opts.noModels))) media.bin['MODEL.bin'] = modelBin();
  const tree = { 'default.xbe': xbe(opts), media };
  return { tree, image: xiso(tree) };
}

module.exports = { mapSpec, mapObjects, rstart, gnd, groundHeight, tga, QUARTER_RGB, quarterAt, xbe, xiso, syntheticGame, SHAPES, PART_SHAPE, OTHERS0, TYPE_ROCK, atariBin, MODELS, modelEntry, modelBin };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node tests/synthetic-game.js <out.iso>'); process.exit(2); }
  require('fs').writeFileSync(out, syntheticGame().image);
  console.log('wrote ' + out);
}
