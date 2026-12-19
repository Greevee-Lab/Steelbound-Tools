// SPDX-License-Identifier: GPL-3.0-or-later
// extract.js - read the textures straight from your own game image (XISO
// file or unpacked game folder) and compute the same texture IDs (sbt1)
// Steelbound uses to swap in pack textures. Nothing here contains game
// data: every name, size and ID is read at run time from the player's copy.
//
// A "source" is {kind, label, files:[{path, size, reader()}]} where reader()
// returns {size, read(offset, length) -> Promise<Uint8Array>}. The browser
// builds it from a File (image) or a folder, node from the file system.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const XPR = NODE ? require('./xpr.js') : globalThis.SBTS.xpr;
  const SBT1 = NODE ? require('./sbt1.js') : globalThis.SBTS.sbt1;
  const XD = NODE ? require('./xdvdfs.js') : globalThis.SBTS.xdvdfs;

  const TITLE_IDS = { 0x43430002: 'sb', 0x43430009: 'loc' };
  const ATLAS_TILE = 1024; // Line of Contact atlas tiles (client: one ID per 1024x1024 quarter)
  const WINDOW = 4 * 1024 * 1024;

  function abortError() { const e = new Error('Cancelled'); e.name = 'AbortError'; return e; }

  // ------------------------------------------------------------------ readers
  // Browser File/Blob -> reader (reads only the requested slice).
  function blobReader(blob) {
    return {
      size: blob.size,
      async read(off, len) { return new Uint8Array(await blob.slice(off, off + len).arrayBuffer()); },
    };
  }
  // Serves small reads from a cached window: containers are read front to back.
  function windowReader(r, win) {
    const W = win || WINDOW;
    let start = -1, buf = null;
    return {
      size: r.size,
      async read(off, len) {
        if (buf && off >= start && off + len <= start + buf.length) return buf.subarray(off - start, off - start + len);
        if (len >= W) return r.read(off, len);
        start = off;
        buf = await r.read(off, Math.min(W, r.size - off));
        if (len > buf.length) throw new Error('read outside file');
        return buf.subarray(0, len);
      },
    };
  }

  // ------------------------------------------------------------------ sources
  async function fromImage(reader, label) {
    const img = await XD.open(reader);
    return {
      kind: 'image', label: label || 'game image', base: img.base,
      files: img.files.map((f) => ({ path: f.path, size: f.size, reader: () => XD.subReader(reader, f.offset, f.size) })),
    };
  }
  // files: [{path ('/'-joined, relative to the picked folder), size, reader()}]
  function fromFolder(files, label) { return { kind: 'folder', label: label || 'game folder', files }; }

  // The game's data folder ("media", any case) and the texture containers in it.
  // Picking the media folder itself works too.
  function layout(source) {
    let pre = null;
    for (const f of source.files) {
      const parts = f.path.toLowerCase().split('/');
      const i = parts.indexOf('media');
      if (i >= 0 && i < parts.length - 1) {
        const p = parts.slice(0, i + 1).join('/');
        if (pre === null || p.length < pre.length) pre = p;
      }
    }
    const root = pre === null ? '' : pre.split('/').slice(0, -1).join('/');
    const containers = [];
    let xbe = null;
    for (const f of source.files) {
      const lp = f.path.toLowerCase();
      if (lp === (root ? root + '/' : '') + 'default.xbe') xbe = f;
      if (pre !== null && !lp.startsWith(pre + '/')) continue;
      const rel = pre === null ? f.path : f.path.slice(pre.length + 1);
      if (!/\.(bin|xpr)$/i.test(rel) || !f.size) continue;
      containers.push({ rel, size: f.size, reader: f.reader });
    }
    const prio = (c) => {
      const p = c.rel.toLowerCase().split('/');
      const d = p.length > 1 ? p[p.length - 2] : '', b = p[p.length - 1];
      return (d === 'bin' && b.endsWith('.bin')) || (d === 'title' && b.endsWith('.xpr')) ? 0 : 1;
    };
    containers.sort((a, b) => prio(a) - prio(b) || (a.rel.toLowerCase() < b.rel.toLowerCase() ? -1 : a.rel.toLowerCase() > b.rel.toLowerCase() ? 1 : 0));
    return { media: pre, containers, xbe };
  }

  // Title ID from default.xbe (certificate) -> {game, titleId, title}
  async function readXbe(f) {
    const r = f.reader();
    const head = await r.read(0, Math.min(r.size, 0x200));
    if (head.length < 0x120 || XPR.u32(head, 0) !== 0x48454258) return null; // 'XBEH'
    const base = XPR.u32(head, 0x104), cert = XPR.u32(head, 0x118) - base;
    if (cert < 0 || cert + 0xa4 > r.size) return null;
    const c = await r.read(cert, 0xa4);
    const titleId = XPR.u32(c, 8);
    let title = '';
    for (let i = 0; i < 40; i++) { const ch = c[0xc + 2 * i] | (c[0xd + 2 * i] << 8); if (!ch) break; title += String.fromCharCode(ch); }
    return { game: TITLE_IDS[titleId] || null, titleId: titleId.toString(16).padStart(8, '0'), title: title.trim(), region: XPR.u32(c, 0xa0) };
  }
  async function detectGame(source, lay) {
    const L = lay || layout(source);
    let info = null;
    if (L.xbe) { try { info = await readXbe(L.xbe); } catch (e) { info = null; } }
    if (info && info.game) return Object.assign({ how: 'xbe' }, info);
    const names = new Set(L.containers.map((c) => c.rel.toLowerCase().split('/').pop()));
    if (names.has('texobj.bin')) return { game: 'sb', how: 'files' };
    if (names.has('texture.bin')) return { game: 'loc', how: 'files' };
    return { game: null, how: 'none' };
  }

  // ------------------------------------------------------------------ categories
  // Suggestion from the container (and, for Line of Contact, size/format),
  // following the client's dump rules. Players can change it per texture.
  // Steel Battalion keeps HUD sheets and fonts in containers with other
  // things (TEXOBJ: buildings, sky, cockpit parts; ADVANCE: menu pictures);
  // their format tells them apart: the HUD and monitor text sheets in TEXOBJ
  // are 256 x 256 without mip levels in DXT3 or 32-bit ARGB (everything
  // else there is mip-mapped or DXT1, or another size), the text sheets of
  // the menus in ADVANCE are DXT3 without soft alpha and its fonts and
  // buttons small DXT1 cut-outs (its pictures: DXT1, opaque or larger, or
  // DXT3 with soft alpha). alphaKind: 'none' | '1bit' | 'full'.
  function category(game, src, t, alphaKind) {
    const s = src.toLowerCase(), w = t.w, h = t.h, c = t.code;
    if (game === 'sb' && s.indexOf('texobj') >= 0 && t.mips === 1 && w === 256 && h === 256 && (c === 0x0E || c === 0x06 || c === 0x12)) return ['font_hud', 'container + format (HUD and text sheets)'];
    if (game === 'sb' && s.indexOf('advance') >= 0) {
      if (c === 0x0E && (alphaKind === 'none' || alphaKind === '1bit')) return ['font_hud', 'container + format (menu text sheets)'];
      if (c === 0x0C && alphaKind === '1bit' && Math.max(w, h) <= 256) return ['font_hud', 'container + format (fonts and buttons)'];
    }
    if (game === 'loc' && s.indexOf('texture.bin') >= 0) {
      if (w === 1024 && h === 512 && c === 0x0C) return ['cockpit', 'size rule'];
      if (w === 128 && h === 128 && c === 0x0C) return ['menu', 'size rule (pilot portraits)'];
      if (c === 0x0E && w >= 1024 && h >= 1024) return ['buildings', 'size rule (atlases)'];
      if (c === 0x0E && w === 512 && h === 512) return ['font_hud', 'size rule'];
      if (c === 0x0E && w < 512 && h !== w) return ['effects', 'size rule'];
      if (c === 0x0C && w === 512 && h === 512) return ['world', 'size rule (sky, title art)'];
      if (c === 0x0C && w === 1024 && h === 1024) return ['ground', 'size rule (terrain, maps)'];
      return ['unknown', 'container'];
    }
    if (s.indexOf('fonts/') >= 0) return ['font_hud', 'container'];
    if (s.indexOf('cockpit/') >= 0) return ['cockpit', 'container'];
    if (s.indexOf('advance') >= 0) return ['menu', 'container'];
    if (s.indexOf('title/') >= 0) return ['menu', 'container'];
    if (s.indexOf('dvdmovie') >= 0 || s.indexOf('texmovie') >= 0) return ['cockpit', 'container (monitor pictures)'];
    if (s.indexOf('effdata/') >= 0) return ['effects', 'container'];
    if (s.indexOf('model.bin') >= 0) return ['vehicles', 'container'];
    if (s.indexOf('texobj') >= 0) return ['buildings', 'container (objects: buildings, sky, cockpit and HUD parts)'];
    if (/(^|\/)tex\d/.test(s)) return ['ground', 'container (mission terrain)'];
    return ['unknown', 'container'];
  }

  // ------------------------------------------------------------------ scan
  const isAtlas = (t) => t.kind === 1 && t.w >= 2 * ATLAS_TILE && t.h >= 2 * ATLAS_TILE &&
    t.w % ATLAS_TILE === 0 && t.h % ATLAS_TILE === 0 && t.w / ATLAS_TILE <= 4 && t.h / ATLAS_TILE <= 4;
  function tileOffset(t, lv, tx, ty, T) {
    const blk = t.code === 0x0C ? 8 : 16;
    return ty * (T >>> 2) * lv.pitch + tx * (T >>> 2) * blk;
  }

  // Scan all containers. opts: {game, signal, onProgress(done, total, label), tick()}
  // -> {records, stats}. One record per texture occurrence (and per atlas tile).
  async function scan(source, opts) {
    const o = opts || {};
    const L = layout(source);
    const game = o.game || null;
    const total = L.containers.reduce((a, c) => a + c.size, 0);
    const stats = { containers: 0, textures: 0, skipped: { format: {}, size: 0, tiny: 0, zero: 0 }, tiles: 0, errors: [], bytes: total };
    const records = [];
    let done = 0, last = Date.now();
    const pace = async (label, pos) => {
      if (o.signal && o.signal.aborted) throw abortError();
      if (Date.now() - last > 40) {
        last = Date.now();
        if (o.onProgress) o.onProgress(done + pos, total, label);
        if (o.tick) await o.tick();
        if (o.signal && o.signal.aborted) throw abortError();
      }
    };
    const abortable = (rd) => (!o.signal ? rd : {
      size: rd.size,
      async read(off, len) {
        if (o.signal.aborted) throw abortError();
        const v = await rd.read(off, len);
        if (o.signal.aborted) throw abortError();
        return v;
      },
    });
    for (const c of L.containers) {
      const r = windowReader(abortable(c.reader()));
      let entries = null;
      try {
        const head = await r.read(0, Math.min(16, c.size));
        const n = XPR.bin0Count(head);
        if (n >= 0) {
          if (n > 1000000 || 8 + n * 8 > c.size) throw new Error('broken BIN0 table');
          entries = XPR.bin0Table(await r.read(8, n * 8), n);
        } else if (XPR.isXpr(head)) entries = [{ off: 0, size: c.size }];
      } catch (e) { if (e && e.name === 'AbortError') throw e; stats.errors.push(c.rel + ': ' + e.message); entries = null; }
      if (!entries) { done += c.size; continue; }
      stats.containers++;
      for (let ei = 0; ei < entries.length; ei++) {
        const ent = entries[ei];
        await pace(c.rel, Math.min(ent.off, c.size));
        if (ent.off + 12 > c.size) continue;
        try {
          const h12 = await r.read(ent.off, 12);
          if (!XPR.isXpr(h12)) continue;
          const hs = XPR.xprHead(h12).hsize;
          if (hs < 12 || hs > (1 << 20) || ent.off + hs > c.size) continue;
          const hdr = await r.read(ent.off, hs);
          for (const res of XPR.xprResources(hdr)) {
            const t = XPR.describe(res, SBT1.KIND);
            if (!t) continue;
            stats.textures++;
            if (t.skip) {
              if (t.skip === 'format') stats.skipped.format[t.fmt] = (stats.skipped.format[t.fmt] || 0) + 1;
              else stats.skipped[t.skip]++;
              continue;
            }
            const lv = t.levels[0];
            if (ent.off + lv.off + lv.bytes > c.size) { stats.errors.push(c.rel + '#' + ei + ': truncated'); continue; }
            const data = await r.read(ent.off + lv.off, lv.bytes);
            let hp = data, pitch = lv.pitch;
            if (t.kind === 3) { hp = XPR.unswizzle32(data, 0, t.w, t.h); pitch = t.w * 4; }
            if (SBT1.isZero(t.kind, t.code, t.w, t.h, hp, 0, pitch)) { stats.skipped.zero++; continue; }
            const hash = SBT1.hash(t.kind, t.code, t.w, t.h, hp, 0, pitch);
            if (!hash) { stats.skipped.tiny++; continue; }
            const rec = { hash, src: c.rel, entry: ei, base: ent.off, t, alphaKind: XPR.alphaKind(t, data, 0) };
            records.push(rec);
            if (game === 'loc' && isAtlas(t)) {
              const T = ATLAS_TILE, nx = t.w / T, ny = t.h / T;
              for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
                const off = tileOffset(t, lv, tx, ty, T);
                if (SBT1.isZero(1, t.code, T, T, data, off, lv.pitch)) continue;
                const th = SBT1.hash(1, t.code, T, T, data, off, lv.pitch);
                const tt = { code: t.code, fmt: t.fmt, kind: 1, w: T, h: T, mips: 1, levels: [{ off: 0, w: T, h: T, pitch: lv.pitch }] };
                records.push({ hash: th, src: c.rel, entry: ei, base: ent.off, t: tt, tile: [tx, ty], atlas: rec, alphaKind: XPR.alphaKind(tt, data, off) });
                stats.tiles++;
              }
            }
          }
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          stats.errors.push(c.rel + '#' + ei + ': ' + (e && e.message ? e.message : e));
        }
      }
      done += c.size;
    }
    if (o.onProgress) o.onProgress(total, total, '');
    return { records, stats, layout: L };
  }

  // Records -> studio entries (one per ID), same fields as dump entries.
  function toEntries(records, game) {
    const by = new Map();
    for (const r of records) {
      const e = by.get(r.hash);
      if (e) { e.uses++; continue; }
      const [cat, why] = r.tile ? ['buildings', 'atlas tile'] : category(game, r.src, r.t, r.alphaKind);
      by.set(r.hash, {
        hash: r.hash, w: r.t.w, h: r.t.h, file: r.hash + '.png', fmt: r.t.fmt, mips: r.t.mips,
        alphaKind: r.alphaKind, category: cat, catReason: why, uses: 1, draw2d: 0, draw3d: 0,
        src: r.src, cpu: false, origin: 'image', rec: r,
        tile: r.tile ? r.tile.slice() : null, atlasOf: r.tile ? r.atlas.hash : null,
      });
    }
    const out = Array.from(by.values());
    for (const e of out) if (e.atlasOf && by.has(e.atlasOf)) { const a = by.get(e.atlasOf); (a.tiles = a.tiles || []).push(e.hash); }
    return out;
  }

  // ------------------------------------------------------------------ pixels
  function containerOf(source, lay, src) {
    const L = lay || layout(source);
    const c = L.containers.find((x) => x.rel === src);
    if (!c) throw new Error('container missing: ' + src);
    return c;
  }
  // Mip levels usable for a record (tiles: same tile in the atlas mips).
  function levelsOf(rec) {
    if (!rec.tile) return rec.t.levels.map((lv, i) => ({ i, w: lv.w, h: lv.h }));
    const out = [], T = rec.t.w;
    rec.atlas.t.levels.forEach((lv, i) => { const ti = T >>> i; if (ti >= 4) out.push({ i, w: ti, h: ti }); });
    return out;
  }
  // Decode one mip level of a record -> {w, h, data (RGBA8)}
  async function readRGBA(source, lay, rec, level) {
    const c = containerOf(source, lay, rec.src);
    const r = c.reader();
    const li = level || 0;
    if (!rec.tile) {
      const lv = rec.t.levels[li];
      const bytes = await r.read(rec.base + lv.off, lv.bytes);
      return { w: lv.w, h: lv.h, data: XPR.decodeLevel(rec.t, lv, bytes, 0) };
    }
    const at = rec.atlas.t, lv = at.levels[li], T = rec.t.w >>> li;
    const [tx, ty] = rec.tile;
    const rowStart = ty * (T >>> 2) * lv.pitch;
    const bytes = await r.read(rec.base + lv.off + rowStart, (T >>> 2) * lv.pitch);
    const off = tx * (T >>> 2) * (at.code === 0x0C ? 8 : 16);
    return { w: T, h: T, data: XPR.decodeDxt(at.code, bytes, off, T, T, lv.pitch) };
  }
  // Smallest mip level that is still at least `min` pixels on its longer side.
  function thumbLevel(rec, min) {
    const ls = levelsOf(rec);
    let best = ls[0];
    for (const l of ls) if (Math.max(l.w, l.h) >= (min || 128) && Math.min(l.w, l.h) >= 4) best = l;
    return best.i;
  }

  // Compact index (like a dump's index.json) for comparisons; no pixels.
  function toIndex(entries, info, stats) {
    return {
      format: 'sbt1-image-index', version: 1, hash_algo: 'sbt1-fnv64', game: info.game || null,
      title_id: info.titleId || null,
      textures: entries.map((e) => ({ hash: e.hash, w: e.w, h: e.h, fmt: e.fmt, mips: e.mips, src: e.src, category: e.category,
        alpha_kind: e.alphaKind, occurrences: e.uses, tile: e.tile || undefined, atlas_of: e.atlasOf || undefined })),
      stats,
    };
  }

  const api = { TITLE_IDS, ATLAS_TILE, blobReader, windowReader, fromImage, fromFolder, layout, readXbe, detectGame,
    category, isAtlas, scan, toEntries, levelsOf, readRGBA, thumbLevel, toIndex };
  if (NODE) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.extract = api; }
})();
