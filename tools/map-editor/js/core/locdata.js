// SPDX-License-Identifier: GPL-3.0-or-later
// locdata.js - reads what the Map Editor shows from YOUR OWN copy of Line of
// Contact, at run time only (nothing is stored or uploaded):
//
//   default.xbe                   map object tables (bases, their buildings,
//                                 Battle Royal start placeholders) and the
//                                 Capture the Container tables
//   media/StgData/rstartNN.rst    Battle Royal start points of map NN
//   media/BumpData/mapNN.gnd      ground height of map NN (first plane:
//                                 280 x 280 heights in cm, 50 m per cell)
//   media/BumpData/mapNNrgb.tga   overview image of map NN (ground colours,
//                                 280 x 280, one pixel per 50 m cell)
//   media/bin/ATARI.bin           collision shapes; each map object names its
//                                 own entry, so buildings, bases and other
//                                 objects show at their real size (footprint
//                                 and height) instead of placeholders
//   media/bin/MODEL.bin           3D models; for objects without a readable
//                                 collision shape the outline of the object's
//                                 own model gives the real size instead
//
// The table places below are those of the one supported release (the World
// disc, the same release the Steelbound client patches). The program file is
// recognised like the client does it: title id plus the exact bytes of the
// two calls the client hooks for map variants. Any other release is refused,
// so nothing is read from wrong places.
(function () {
  'use strict';

  const LOC_TITLE_ID = 0x43430009;
  // Recognition: the client hooks these two calls (E8 rel32) and refuses to run if the bytes differ.
  const CHECK_CALLS = [{ va: 0x2ee5b, target: 0x4a220 }, { va: 0x2eea0, target: 0x28700 }];
  // Tables of the World disc release
  const T_MAP_OBJECTS = 0x22f0c0; // u32 pointer per map -> objects (0x60 bytes each, ends with type 0xFFFF)
  const T_CTC_HOME0 = 0x22f148;   // i32 per map: home base of container 0
  const T_CTC_HOME1 = 0x22f1b8;   // i32 per map: home base of container 1
  const T_CTC_SIDES = 0x22f228;   // i32 [map * 12 + base id]: side of the base in Capture the Container
  const CTC_SIDES_PER_MAP = 12;
  const MAPS = 27;
  const OBJ_SIZE = 0x60;
  const MAX_OBJECTS = 4096;
  const TYPE_END = 0xffff;
  const TYPE_BASE = 0x3a8;        // with flag 0x8000
  const FLAG_BASE = 0x8000;
  const PART_TYPES = [0x3ac, 0x3ae, 0x3b0, 0x3b2]; // buildings of a base
  const TYPE_START = 0x4a0;       // Battle Royal start placeholder
  const RSTART_SIZE = 4 + 10 * 32;
  const GRID = 280, CELL_CM = 5000;
  const GND_SIZE = GRID * GRID * 4 * 3;
  const TGA_MAX_SIDE = 2048;
  // Collision shapes (media/bin/ATARI.bin), read the way the game reads them (see README, "Real sizes"):
  // a "BIN0" archive (u32 'BIN0', u32 count, count x {u32 offset, u32 size}); a map object names its entry at +8
  // (0xFFFF = no collision). An entry: +0 i32 radius of the bounding sphere (cm), +4 u32 number of parts (map
  // objects: 1, the shape is in the object's own frame), +0x10 u32 offset (from +0x10) of a box tree. A node of the
  // tree (0x20 bytes): i32 centre x/y/z (cm), u16 half size x/y/z (cm), +0x12 i16 number of children (first child
  // follows at +0x20), +0x18 i32 offset to the next sibling (0 = last). The inner nodes only group; a leaf (no children)
  // is the box around one collision polygon (+0x1C its number), so the leaves are the real outline - a wall is a thin
  // plate, a roof a flat one, a big building a hollow shell instead of one solid block. Turned like the object: x' = x cos + z sin,
  // z' = -x sin + z cos with the object's heading (the same turn the top view uses).
  const ATARI_PATH = 'media/bin/ATARI.bin';
  const BIN0_MAGIC = 0x304e4942;  // 'BIN0'
  const NO_SHAPE = 0xffff;
  const ATARI_MAX_ENTRIES = 4096, ATARI_MAX_ENTRY = 1 << 20, ATARI_MAX_NODES = 4096, ATARI_MAX_DEPTH = 16, ATARI_NODE = 0x20;
  const SHAPE_MAX_CM = 2000000;   // 20 km - anything larger is not a shape
  // 3D models (media/bin/MODEL.bin), read the way the game reads them (see README, "Real sizes"): the same BIN0
  // archive; a map object's type at +2 is the number of its model. An entry: +0 u32 offset of the part list H,
  // +0x18 u32 offset of the index lists ({u32 offset (from there), u32 size} per part from part 1 on). At H:
  // u8 number of parts, +2 u16 offset (from H) of the parents (u8 per part, part 0 = the object itself; a parent may
  // come later in the list), from +8 {u32 offset (from H) of the part, u32 size} per part. A part: f32 x/y/z where its
  // origin sits in its parent (cm), f32 x/y/z turn (rad), +0x1C u32 size of its vertices, +0x20 u32 kind of drawing (6 = triangle strip),
  // +0x24 u16 offset of its vertices (from the part), +0x26 u16 number of triangles, +0x28 u16 number of vertices.
  // A vertex is 16 or 20 bytes and starts with its position: three i16 in cm, in the object's frame - the same
  // frame and unit as the collision shapes (where both exist they match). The editor joins the triangles into the
  // connected pieces of the model, one box each, and merges the closest pieces into at most MODEL_MAX_BOXES boxes.
  // The order of the three turns of a part is not known: a part that is turned (or hangs on a turned one) is only
  // bounded - a cube around its origin that holds it in any turn - and its shape counts as approximate.
  const MODEL_PATH = 'media/bin/MODEL.bin';
  const MODEL_MAX_ENTRY = 4 << 20, MODEL_MAX_PARTS = 64, MODEL_MAX_PIECES = 4096, MODEL_MAX_BOXES = 32, MODEL_PART = 0x30;
  const MODEL_STRIDES = [16, 20];
  const PRIM_TRIANGLE_STRIP = 6;
  const PIECE_PAD_CM = 50;        // a flat piece counts as 50 cm thick when the editor merges pieces

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const i32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
  const f32 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true);

  class GameDataError extends Error {}

  // ------------------------------------------------------------------ XBE
  // -> {base, titleId, region, sections:[{va, vsize, raw, rsize}], read(va, len) -> Uint8Array|null}
  function parseXbe(x) {
    if (x.length < 0x200 || u32(x, 0) !== 0x48454258) throw new GameDataError('This is not an Xbox program file (default.xbe).');
    const base = u32(x, 0x104), cert = u32(x, 0x118), nsec = u32(x, 0x11c), sh = u32(x, 0x120);
    const co = cert - base;
    if (cert < base || co + 0xb0 > x.length) throw new GameDataError('The program file is damaged (certificate).');
    const titleId = u32(x, co + 8), region = u32(x, co + 0xa0);
    const sections = [];
    const so = sh - base;
    if (sh < base || nsec > 200 || so + nsec * 56 > x.length) throw new GameDataError('The program file is damaged (sections).');
    for (let k = 0; k < nsec; k++) {
      const o = so + k * 56;
      const s = { va: u32(x, o + 4), vsize: u32(x, o + 8), raw: u32(x, o + 12), rsize: u32(x, o + 16) };
      if (s.raw + s.rsize > x.length) throw new GameDataError('The program file is incomplete.');
      sections.push(s);
    }
    const read = (va, len) => {
      for (const s of sections) {
        if (va >= s.va && va + len <= s.va + s.rsize) return x.subarray(s.raw + (va - s.va), s.raw + (va - s.va) + len);
      }
      return null;
    };
    return { base, titleId, region, sections, read };
  }

  // Is it the supported Line of Contact release? -> {ok, game, reason}
  function recognise(xbe) {
    if (xbe.titleId !== LOC_TITLE_ID) {
      return { ok: false, reason: xbe.titleId === 0x43430002 ? 'This is Steel Battalion. The Map Editor works with Line of Contact.' : 'This is not Line of Contact (title id ' + xbe.titleId.toString(16).padStart(8, '0') + ').' };
    }
    for (const c of CHECK_CALLS) {
      const b = xbe.read(c.va, 5);
      const rel = (c.target - (c.va + 5)) | 0;
      if (!b || b[0] !== 0xe8 || i32(b, 1) !== rel) return { ok: false, reason: 'This release of Line of Contact is not supported yet (the map tables are known for the World disc only).' };
    }
    return { ok: true };
  }

  // ------------------------------------------------------------------ map tables
  // -> [{index, type, x, y, z (cm), yaw (rad), baseId, side, strengthByte, flags, kind}]
  function readObjects(xbe, map) {
    const pb = xbe.read(T_MAP_OBJECTS + 4 * map, 4);
    if (!pb) throw new GameDataError('Map table not found.');
    let va = u32(pb, 0);
    const out = [];
    for (let i = 0; i < MAX_OBJECTS; i++, va += OBJ_SIZE) {
      // the end marker may be the last 4 bytes of a section (type at +2)
      const head = xbe.read(va, 4);
      if (head && u16(head, 2) === TYPE_END) return out;
      const e = xbe.read(va, OBJ_SIZE);
      if (!e) throw new GameDataError('Map ' + map + ': object table ends outside the program file.');
      const type = u16(e, 2);
      const flags = u32(e, 0x2c);
      const o = {
        index: i, type, x: f32(e, 0x0c), y: f32(e, 0x10), z: f32(e, 0x14), yaw: f32(e, 0x1c),
        baseId: u16(e, 0x26), side: e[0x28], strengthByte: e[0x29], flags, atari: u16(e, 8),
      };
      if (!Number.isFinite(o.x) || !Number.isFinite(o.z) || !Number.isFinite(o.yaw)) throw new GameDataError('Map ' + map + ': object ' + i + ' has no valid position.');
      o.kind = type === TYPE_BASE && (flags & FLAG_BASE) ? 'base' : PART_TYPES.indexOf(type) >= 0 ? 'part' : type === TYPE_START ? 'start' : 'other';
      out.push(o);
    }
    throw new GameDataError('Map ' + map + ': object table has no end.');
  }

  // Capture the Container: {home: [id0, id1], sides: [12 x side]}
  function readCtc(xbe, map) {
    const h0 = xbe.read(T_CTC_HOME0 + 4 * map, 4), h1 = xbe.read(T_CTC_HOME1 + 4 * map, 4);
    const sd = xbe.read(T_CTC_SIDES + 4 * map * CTC_SIDES_PER_MAP, 4 * CTC_SIDES_PER_MAP);
    if (!h0 || !h1 || !sd) return null;
    const sides = [];
    for (let i = 0; i < CTC_SIDES_PER_MAP; i++) sides.push(i32(sd, 4 * i));
    return { home: [i32(h0, 0), i32(h1, 0)], sides };
  }

  // rstartNN.rst -> {enabled, starts:[{id, x, y, z, yaw}]} (cm, rad) or null
  function parseRstart(b) {
    if (!b || b.length < RSTART_SIZE) return null;
    const starts = [];
    for (let k = 0; k < 10; k++) {
      const o = 4 + 32 * k;
      const s = { id: k, x: f32(b, o), y: f32(b, o + 4), z: f32(b, o + 8), yaw: f32(b, o + 12) };
      if (![s.x, s.y, s.z, s.yaw].every(Number.isFinite)) return null;
      starts.push(s);
    }
    return { enabled: i32(b, 0) !== 0, starts };
  }

  // mapNN.gnd -> Float32Array(280*280) heights in cm (index z*280 + x) or null if it does not look like one
  function parseGround(b) {
    if (!b || b.length !== GND_SIZE) return null;
    const h = new Float32Array(GRID * GRID);
    const dv = new DataView(b.buffer, b.byteOffset, GRID * GRID * 4);
    for (let i = 0; i < GRID * GRID; i++) {
      const v = dv.getFloat32(i * 4, true);
      if (!Number.isFinite(v) || v < -200000 || v > 2000000) return null;
      h[i] = v;
    }
    return h;
  }

  // mapNNrgb.tga -> {w, h, rgba: Uint8ClampedArray (w*h*4, opaque)} with row 0 = north (largest z), or null.
  // Only plain uncompressed true-colour files (type 2, 24 or 32 bit) are read; anything else is null.
  // Orientation: shown the normal way (TGA origin honoured), the image has x to the right and z growing
  // DOWN - row y covers z = y * 50 m .. (y + 1) * 50 m. Measured on all maps of the World disc that have
  // ground data: only this placement makes the image's brightness follow the slopes of mapNN.gnd
  // (see README, "Map image"). A north-up view therefore shows it upside down compared to an image viewer.
  function parseTga(b) {
    if (!b || b.length < 18) return null;
    const idLen = b[0], cmapType = b[1], type = b[2];
    const w = u16(b, 12), h = u16(b, 14), bpp = b[16], desc = b[17];
    if (cmapType !== 0 || type !== 2 || (bpp !== 24 && bpp !== 32)) return null;
    if (w < 1 || h < 1 || w > TGA_MAX_SIDE || h > TGA_MAX_SIDE || (desc & 0x10)) return null; // no right-to-left files
    const bp = bpp / 8, off = 18 + idLen;
    if (off + w * h * bp > b.length) return null;
    const topFirst = (desc & 0x20) !== 0;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) {
      // file row r is shown at row (topFirst ? r : h-1-r); north-up row = h-1-shown row
      const out = topFirst ? h - 1 - r : r;
      let o = off + r * w * bp, d = out * w * 4;
      for (let x = 0; x < w; x++, o += bp, d += 4) {
        rgba[d] = b[o + 2]; rgba[d + 1] = b[o + 1]; rgba[d + 2] = b[o]; rgba[d + 3] = 255;
      }
    }
    return { w, h, rgba };
  }

  // ------------------------------------------------------------------ collision shapes
  // BIN0 archive -> {count, entry(i) -> Uint8Array|null} or null (maxEntry: largest entry that is read)
  function parseBin0(b, maxEntry = ATARI_MAX_ENTRY) {
    if (!b || b.length < 8 || u32(b, 0) !== BIN0_MAGIC) return null;
    const count = u32(b, 4);
    if (count < 1 || count > ATARI_MAX_ENTRIES || 8 + count * 8 > b.length) return null;
    return {
      count,
      entry(i) {
        if (!Number.isInteger(i) || i < 0 || i >= count) return null;
        const off = u32(b, 8 + 8 * i), size = u32(b, 12 + 8 * i);
        if (size < 0x14 || size > maxEntry || off + size > b.length) return null;
        return b.subarray(off, off + size);
      },
    };
  }

  // One collision entry -> {radius, boxes: [{cx, cy, cz, hx, hy, hz}] (the leaves of the tree, object frame, cm),
  // min: [x, y, z], max: [x, y, z] (of the leaves)} or null if it is not a single-part shape or breaks a rule.
  function parseAtari(e) {
    if (!e || e.length < 0x14) return null;
    const radius = i32(e, 0), parts = u32(e, 4);
    if (parts !== 1 || radius <= 0 || radius > SHAPE_MAX_CM) return null;
    const rel = u32(e, 0x10);
    if (rel > e.length) return null;
    const boxes = [], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const stack = [[0x10 + rel, 0]];
    let nodes = 0;
    while (stack.length) {
      let [p, depth] = stack.pop();
      for (;;) {
        if (++nodes > ATARI_MAX_NODES || depth > ATARI_MAX_DEPTH || p < 0x14 || (p & 3) || p + ATARI_NODE > e.length) return null;
        const c = [i32(e, p), i32(e, p + 4), i32(e, p + 8)], h = [u16(e, p + 12), u16(e, p + 14), u16(e, p + 16)];
        for (let k = 0; k < 3; k++) if (Math.abs(c[k]) > SHAPE_MAX_CM) return null;
        const kids = (e[p + 0x12] | (e[p + 0x13] << 8)) !== 0, sib = i32(e, p + 0x18);
        if (kids) stack.push([p + ATARI_NODE, depth + 1]);
        else {
          boxes.push({ cx: c[0], cy: c[1], cz: c[2], hx: h[0], hy: h[1], hz: h[2] });
          for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[k] - h[k]); max[k] = Math.max(max[k], c[k] + h[k]); }
        }
        if (sib === 0) break;
        if (sib < 0 || (sib & 3)) return null;
        p += sib;
      }
    }
    if (!boxes.length) return null;
    return { radius, boxes, min, max };
  }

  // ------------------------------------------------------------------ models
  const boxVolume = (b) => (b.max[0] - b.min[0] + PIECE_PAD_CM) * (b.max[1] - b.min[1] + PIECE_PAD_CM) * (b.max[2] - b.min[2] + PIECE_PAD_CM);
  const boxUnion = (a, b) => ({ min: [0, 1, 2].map((k) => Math.min(a.min[k], b.min[k])), max: [0, 1, 2].map((k) => Math.max(a.max[k], b.max[k])) });
  const boxInside = (a, b) => [0, 1, 2].every((k) => a.min[k] >= b.min[k] && a.max[k] <= b.max[k]);
  // drop boxes that lie inside another one (of two equal boxes the first stays)
  const dropInner = (bs) => bs.filter((a, i) => !bs.some((b, j) => j !== i && boxInside(a, b) && (!boxInside(b, a) || j < i)));

  // Pieces (boxes {min, max}) -> at most max boxes: boxes inside another one are dropped, then the two boxes whose
  // common box adds the least volume are merged until few enough are left. Deterministic (fixed order).
  function mergePieces(pieces, max) {
    let bs = dropInner(pieces);
    while (bs.length > max) {
      let best = null;
      for (let i = 0; i < bs.length; i++) {
        for (let j = i + 1; j < bs.length; j++) {
          const cost = boxVolume(boxUnion(bs[i], bs[j])) - boxVolume(bs[i]) - boxVolume(bs[j]);
          if (!best || cost < best.cost) best = { cost, i, j };
        }
      }
      const m = boxUnion(bs[best.i], bs[best.j]);
      bs.splice(best.j, 1);
      bs[best.i] = m;
      bs = dropInner(bs);
    }
    return bs;
  }

  // Connected pieces of one part's triangle strip: the corners of a triangle belong together, and so do vertices at
  // the same place (a corner with two normals is stored twice). Triangles that repeat a vertex only join strips and
  // are skipped. -> [{min, max}] in the part's frame (pieces with area only), or null if an index lies outside the
  // vertices
  function stripPieces(pos, n, idx, prims) {
    const up = new Int32Array(n);
    for (let i = 0; i < n; i++) up[i] = i;
    const root = (x) => { while (up[x] !== x) { up[x] = up[up[x]]; x = up[x]; } return x; };
    const join = (a, b) => { a = root(a); b = root(b); if (a !== b) up[b] = a; };
    const at = new Map();
    for (let i = 0; i < n; i++) {
      const key = pos[3 * i] + ',' + pos[3 * i + 1] + ',' + pos[3 * i + 2];
      if (at.has(key)) join(at.get(key), i); else at.set(key, i);
    }
    const used = new Uint8Array(n);
    for (let j = 0; j < prims; j++) {
      const a = idx(j), b = idx(j + 1), c = idx(j + 2);
      if (a >= n || b >= n || c >= n) return null;
      if (a === b || b === c || a === c) continue;
      join(a, b); join(b, c);
      used[a] = used[b] = used[c] = 1;
    }
    const pieces = new Map();
    for (let i = 0; i < n; i++) {
      if (!used[i]) continue;
      const r = root(i), v = [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
      const p = pieces.get(r);
      if (!p) { pieces.set(r, { min: v.slice(), max: v.slice() }); continue; }
      for (let k = 0; k < 3; k++) { p.min[k] = Math.min(p.min[k], v[k]); p.max[k] = Math.max(p.max[k], v[k]); }
    }
    // a piece without area (all its triangles in one point or on one line) is no surface
    return [...pieces.values()].filter((p) => [0, 1, 2].filter((k) => p.max[k] > p.min[k]).length >= 2);
  }

  // One model entry -> {radius, boxes: [{cx, cy, cz, hx, hy, hz}] (object frame, cm), min, max, source: 'model',
  // approx: true when a turned part is only bounded} or null if it breaks a rule of the layout (see MODEL_PATH)
  function parseModel(e) {
    if (!e || e.length < 0x20) return null;
    const H = u32(e, 0);
    if (H < 0x20 || H + 8 > e.length) return null;
    const n = e[H];
    if (n < 2 || n > MODEL_MAX_PARTS || H + 8 + 8 * n > e.length) return null;
    const parents = H + u16(e, H + 2), lists = u32(e, 0x18);
    if (parents + n > e.length || lists + 8 * (n - 1) > e.length) return null;
    // the parts: where each one sits in its parent and whether it is turned (parents may come later in the list)
    const part = [null];
    for (let p = 1; p < n; p++) {
      const q = e[parents + p], d = H + u32(e, H + 8 + 8 * p);
      if (q >= n || q === p || d + MODEL_PART > e.length) return null;
      const t = [f32(e, d), f32(e, d + 4), f32(e, d + 8)], r = [f32(e, d + 12), f32(e, d + 16), f32(e, d + 20)];
      if (!t.concat(r).every(Number.isFinite) || t.some((v) => Math.abs(v) > SHAPE_MAX_CM)) return null;
      part.push({ q, d, t, turn: r.some((v) => v !== 0) });
    }
    // origin of each part in the object's frame: exact while nothing above it is turned, otherwise only known to
    // lie within unsure[p] cm of origin[p]; a chain of parents that comes back to itself breaks the layout
    const origin = [[0, 0, 0]], unsure = [0], turned = [false], state = new Uint8Array(n); // 1 = in work, 2 = done
    state[0] = 2;
    const place = (p) => {
      if (state[p] === 2) return true;
      if (state[p] === 1) return false;
      state[p] = 1;
      const { q, t, turn } = part[p];
      if (!place(q)) return false;
      if (turned[q]) { origin[p] = origin[q]; unsure[p] = unsure[q] + Math.hypot(t[0], t[1], t[2]); }
      else { origin[p] = [0, 1, 2].map((k) => origin[q][k] + t[k]); unsure[p] = unsure[q]; }
      turned[p] = turned[q] || turn;
      state[p] = 2;
      return true;
    };
    for (let p = 1; p < n; p++) if (!place(p)) return null;
    const pieces = [];
    let approx = false;
    for (let p = 1; p < n; p++) {
      const d = part[p].d;
      const verts = u16(e, d + 0x28);
      if (!verts) continue;
      const size = u32(e, d + 0x1c), stride = size / verts, vb = d + u16(e, d + 0x24), prims = u16(e, d + 0x26);
      if (MODEL_STRIDES.indexOf(stride) < 0 || u32(e, d + 0x20) !== PRIM_TRIANGLE_STRIP || vb + size > e.length) return null;
      const io = lists + u32(e, lists + 8 * (p - 1)), isz = u32(e, lists + 8 * (p - 1) + 4);
      if (!prims || isz !== (prims + 2) * 2 || io + isz > e.length) return null;
      const pos = new Int16Array(3 * verts);
      for (let i = 0; i < verts; i++) for (let k = 0; k < 3; k++) pos[3 * i + k] = u16(e, vb + i * stride + 2 * k);
      const own = stripPieces(pos, verts, (j) => u16(e, io + 2 * j), prims);
      if (!own) return null;
      if (!own.length) continue;
      if (turned[p] || unsure[p]) {
        // a cube around the part's origin that holds every used vertex in any turn
        let reachCm = 0;
        for (const b of own) for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) reachCm = Math.max(reachCm, Math.hypot(x, y, z));
        const h = unsure[p] + reachCm, o = origin[p];
        pieces.push({ min: [o[0] - h, o[1] - h, o[2] - h], max: [o[0] + h, o[1] + h, o[2] + h] });
        approx = true;
      } else {
        for (const b of own) pieces.push({ min: [0, 1, 2].map((k) => b.min[k] + origin[p][k]), max: [0, 1, 2].map((k) => b.max[k] + origin[p][k]) });
      }
      if (pieces.length > MODEL_MAX_PIECES) return null;
    }
    if (!pieces.length) return null;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let radius = 0;
    const boxes = mergePieces(pieces, MODEL_MAX_BOXES).map((b) => {
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
      radius = Math.max(radius, Math.hypot(Math.max(-b.min[0], b.max[0]), Math.max(-b.min[1], b.max[1]), Math.max(-b.min[2], b.max[2])));
      return { cx: (b.min[0] + b.max[0]) / 2, cy: (b.min[1] + b.max[1]) / 2, cz: (b.min[2] + b.max[2]) / 2, hx: (b.max[0] - b.min[0]) / 2, hy: (b.max[1] - b.min[1]) / 2, hz: (b.max[2] - b.min[2]) / 2 };
    });
    return { radius: Math.ceil(radius), boxes, min, max, source: 'model', approx };
  }

  // Shapes of a game: reads ATARI.bin once; shapeOf(index) -> shape|null (parsed on first use)
  async function gameShapes(game) {
    if (game.shapes !== undefined) return game.shapes;
    const bin = parseBin0(await game.source.read(ATARI_PATH));
    if (!bin) { game.shapes = null; return null; }
    const cache = new Map();
    game.shapes = {
      count: bin.count,
      shapeOf(i) {
        if (i === NO_SHAPE) return null;
        if (!cache.has(i)) cache.set(i, parseAtari(bin.entry(i)));
        return cache.get(i);
      },
    };
    return game.shapes;
  }

  // Models of a game: reads MODEL.bin once; modelOf(type) -> shape|null (parsed on first use)
  async function gameModels(game) {
    if (game.models !== undefined) return game.models;
    const bin = parseBin0(await game.source.read(MODEL_PATH), MODEL_MAX_ENTRY);
    if (!bin) { game.models = null; return null; }
    const cache = new Map();
    game.models = {
      count: bin.count,
      modelOf(type) {
        if (!cache.has(type)) cache.set(type, parseModel(bin.entry(type)));
        return cache.get(type);
      },
    };
    return game.models;
  }

  // Height in cm at x/z (cm), bilinear between cell corners; 0 without ground data
  function heightAt(ground, x, z) {
    if (!ground) return 0;
    const fx = Math.min(GRID - 1.001, Math.max(0, x / CELL_CM)), fz = Math.min(GRID - 1.001, Math.max(0, z / CELL_CM));
    const i = Math.floor(fx), j = Math.floor(fz), a = fx - i, c = fz - j;
    const H = (ii, jj) => ground[Math.min(GRID - 1, jj) * GRID + Math.min(GRID - 1, ii)];
    return H(i, j) * (1 - a) * (1 - c) + H(i + 1, j) * a * (1 - c) + H(i, j + 1) * (1 - a) * c + H(i + 1, j + 1) * a * c;
  }

  const strengthOf = (byte) => (byte >= 50 ? 999 : byte * 10);
  const two = (n) => String(n).padStart(2, '0');

  // ------------------------------------------------------------------ game source
  // source: {read(path) -> Promise<Uint8Array|null>} with paths like 'default.xbe' (case-insensitive)
  async function openGame(source) {
    const xb = await source.read('default.xbe');
    if (!xb) throw new GameDataError('No default.xbe found. Pick your Line of Contact disc image or the unpacked game folder.');
    const xbe = parseXbe(xb);
    const rec = recognise(xbe);
    if (!rec.ok) throw new GameDataError(rec.reason);
    return { xbe, source, maps: new Map() };
  }

  // -> {map, bases:[...], parts:[...], others:[...], starts|null, startsEnabled, ctc, ground|null, mapImage|null,
  //     shapes: true when ATARI.bin or MODEL.bin was read}; every object gets shape: its collision shape
  //     (parseAtari, source 'collision'), else the outline of its own model (parseModel, source 'model'), else null
  async function loadMap(game, map) {
    if (game.maps.has(map)) return game.maps.get(map);
    const objs = readObjects(game.xbe, map);
    const bases = objs.filter((o) => o.kind === 'base').map((o) => Object.assign(o, { strength: strengthOf(o.strengthByte) }));
    const parts = objs.filter((o) => o.kind === 'part');
    const others = objs.filter((o) => o.kind === 'other');
    const shapes = await gameShapes(game), models = await gameModels(game);
    for (const o of objs) {
      const c = shapes ? shapes.shapeOf(o.atari) : null;
      o.shape = c ? Object.assign({ source: 'collision' }, c) : models ? models.modelOf(o.type) : null;
    }
    const rst = parseRstart(await game.source.read('media/StgData/rstart' + two(map) + '.rst'));
    const ground = parseGround(await game.source.read('media/BumpData/map' + two(map) + '.gnd'));
    const mapImage = parseTga(await game.source.read('media/BumpData/map' + two(map) + 'rgb.tga'));
    const m = {
      map, objects: objs, bases, parts, others,
      starts: rst ? rst.starts : null, startsEnabled: rst ? rst.enabled : false,
      ctc: readCtc(game.xbe, map), ground, mapImage, shapes: !!(shapes || models),
    };
    game.maps.set(map, m);
    return m;
  }

  // Sources --------------------------------------------------------------
  // Disc image (XDVDFS) through a random-access reader {size, read(off, len)}
  async function imageSource(reader, xdvdfs) {
    const img = await xdvdfs.open(reader);
    const byPath = new Map(img.files.map((f) => [f.path.toLowerCase(), f]));
    return {
      kind: 'image',
      async read(p) {
        const f = byPath.get(p.toLowerCase());
        if (!f || f.size > 64 * 1024 * 1024) return null;
        return reader.read(f.offset, f.size);
      },
    };
  }
  // Unpacked folder: [{path, file}] with paths relative to the picked folder (the game folder or its parent)
  function folderSource(entries, readFile) {
    const byPath = new Map();
    let root = '';
    for (const e of entries) {
      const p = e.path.replace(/\\/g, '/').toLowerCase();
      if (p === 'default.xbe' || p.endsWith('/default.xbe')) { const r = p.slice(0, p.length - 'default.xbe'.length); if (!root || r.length < root.length) root = r; }
    }
    for (const e of entries) {
      const p = e.path.replace(/\\/g, '/').toLowerCase();
      if (p.startsWith(root)) byPath.set(p.slice(root.length), e.file);
    }
    return {
      kind: 'folder',
      async read(p) { const f = byPath.get(p.toLowerCase()); return f ? readFile(f) : null; },
    };
  }

  const api = {
    LOC_TITLE_ID, CHECK_CALLS, T_MAP_OBJECTS, T_CTC_HOME0, T_CTC_HOME1, T_CTC_SIDES, CTC_SIDES_PER_MAP, MAPS, OBJ_SIZE,
    TYPE_END, TYPE_BASE, FLAG_BASE, PART_TYPES, TYPE_START, RSTART_SIZE, GRID, CELL_CM, GND_SIZE, TGA_MAX_SIDE, GameDataError,
    ATARI_PATH, BIN0_MAGIC, NO_SHAPE, ATARI_NODE, ATARI_MAX_NODES,
    MODEL_PATH, MODEL_MAX_PARTS, MODEL_MAX_PIECES, MODEL_MAX_BOXES, MODEL_PART, MODEL_STRIDES, PRIM_TRIANGLE_STRIP,
    parseXbe, recognise, readObjects, readCtc, parseRstart, parseGround, parseTga, heightAt, strengthOf, openGame, loadMap,
    parseBin0, parseAtari, gameShapes, parseModel, mergePieces, gameModels,
    imageSource, folderSource,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBME = globalThis.SBME || {}; globalThis.SBME.locdata = api; }
})();
