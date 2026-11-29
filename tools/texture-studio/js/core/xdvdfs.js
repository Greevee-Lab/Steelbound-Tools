// SPDX-License-Identifier: GPL-3.0-or-later
// xdvdfs.js - read-only reader for Xbox disc images (XDVDFS, "XISO").
// Works on any random-access reader {size, read(offset, length) -> Promise<Uint8Array>},
// so the browser can stream a multi-gigabyte image file without loading it.
// Supports plain XISO files and full disc dumps where the game partition
// starts after a video partition.
(function () {
  'use strict';

  const SECTOR = 2048;
  const MAGIC = 'MICROSOFT*XBOX*MEDIA';
  // Game partition offsets: plain XISO, full XGD1 dump, XGD2, XGD3.
  const PARTITIONS = [0, 0x18300000, 0x0fd90000, 0x02080000];
  const MAX_DIR_TABLE = 16 * 1024 * 1024;
  const MAX_ENTRIES = 200000;
  const ATTR_DIR = 0x10;

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  function hasMagic(b, o) {
    if (b.length < o + MAGIC.length) return false;
    for (let i = 0; i < MAGIC.length; i++) if (b[o + i] !== MAGIC.charCodeAt(i)) return false;
    return true;
  }

  // -> {base, rootSector, rootSize} or null
  async function probe(reader) {
    for (const base of PARTITIONS) {
      const off = base + 32 * SECTOR;
      if (off + SECTOR > reader.size) continue;
      const vd = await reader.read(off, SECTOR);
      if (hasMagic(vd, 0) && hasMagic(vd, 0x7ec)) return { base, rootSector: u32(vd, 0x14), rootSize: u32(vd, 0x18) };
    }
    return null;
  }

  // Parse one directory table (binary tree, walked in order) -> [{name, sector, size, attr}]
  function parseDirTable(t) {
    const out = [];
    const n = t.length;
    if (!n) return out;
    const seen = new Set();
    const stack = [[0, false]];
    while (stack.length) {
      const [cur, leftDone] = stack.pop();
      if (cur + 14 > n) continue;
      if (stack.length > (n / 4 + 2) * 3) throw new Error('directory walk overflow');
      if (!leftDone) {
        const l = u16(t, cur), r = u16(t, cur + 2);
        if (l === 0xffff && r === 0xffff) continue; // padding
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push([cur, true]);
        if (l !== 0 && l !== 0xffff) stack.push([l * 4, false]);
        continue;
      }
      const r = u16(t, cur + 2);
      const sector = u32(t, cur + 4), size = u32(t, cur + 8), attr = t[cur + 12], nl = t[cur + 13];
      if (nl === 0 || cur + 14 + nl > n) throw new Error('broken directory entry');
      let name = '';
      for (let i = 0; i < nl; i++) name += String.fromCharCode(t[cur + 14 + i]);
      out.push({ name, sector, size, attr });
      if (r !== 0 && r !== 0xffff) stack.push([r * 4, false]);
    }
    return out;
  }

  // Open an image: -> {base, files:[{path, size, offset}], dirs:Set(lpath)} (paths '/'-joined, stored case)
  async function open(reader) {
    const p = await probe(reader);
    if (!p) throw new Error('This file is not an Xbox game image (no XDVDFS signature).');
    const files = [], dirs = new Set(['']);
    const queue = [{ path: '', off: p.base + p.rootSector * SECTOR, size: p.rootSize }];
    let count = 0;
    while (queue.length) {
      const d = queue.shift();
      if (!d.size) continue;
      if (d.size > MAX_DIR_TABLE) throw new Error('directory table too large');
      if (d.off + d.size > reader.size) throw new Error('The image is incomplete (directory outside the file).');
      const ents = parseDirTable(await reader.read(d.off, d.size));
      for (const e of ents) {
        if (++count > MAX_ENTRIES) throw new Error('too many entries');
        const path = d.path ? d.path + '/' + e.name : e.name;
        const off = p.base + e.sector * SECTOR;
        if (e.attr & ATTR_DIR) { dirs.add(path.toLowerCase()); queue.push({ path, off, size: e.size }); }
        else files.push({ path, size: e.size, offset: off });
      }
    }
    return { base: p.base, files, dirs };
  }

  // Reader for one file inside the image.
  function subReader(reader, offset, size) {
    return {
      size,
      read(off, len) {
        if (off < 0 || off + len > size) return Promise.reject(new Error('read outside file'));
        return reader.read(offset + off, len);
      },
    };
  }

  const api = { SECTOR, PARTITIONS, probe, parseDirTable, open, subReader };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.xdvdfs = api; }
})();
