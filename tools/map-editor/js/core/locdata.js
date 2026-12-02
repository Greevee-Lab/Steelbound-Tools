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
        baseId: u16(e, 0x26), side: e[0x28], strengthByte: e[0x29], flags,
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

  // -> {map, bases:[...], parts:[...], others:[...], starts|null, startsEnabled, ctc, ground|null, mapImage|null}
  async function loadMap(game, map) {
    if (game.maps.has(map)) return game.maps.get(map);
    const objs = readObjects(game.xbe, map);
    const bases = objs.filter((o) => o.kind === 'base').map((o) => Object.assign(o, { strength: strengthOf(o.strengthByte) }));
    const parts = objs.filter((o) => o.kind === 'part');
    const others = objs.filter((o) => o.kind === 'other');
    const rst = parseRstart(await game.source.read('media/StgData/rstart' + two(map) + '.rst'));
    const ground = parseGround(await game.source.read('media/BumpData/map' + two(map) + '.gnd'));
    const mapImage = parseTga(await game.source.read('media/BumpData/map' + two(map) + 'rgb.tga'));
    const m = {
      map, objects: objs, bases, parts, others,
      starts: rst ? rst.starts : null, startsEnabled: rst ? rst.enabled : false,
      ctc: readCtc(game.xbe, map), ground, mapImage,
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
    parseXbe, recognise, readObjects, readCtc, parseRstart, parseGround, parseTga, heightAt, strengthOf, openGame, loadMap,
    imageSource, folderSource,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBME = globalThis.SBME || {}; globalThis.SBME.locdata = api; }
})();
