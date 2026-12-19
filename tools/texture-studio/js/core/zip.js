// SPDX-License-Identifier: GPL-3.0-or-later
// zip.js - minimal ZIP writer and reader for .sbpack files.
// Writer: method 0 (stored) or 8 (deflate), no encryption, no data
// descriptors, no directory entries, fixed timestamps (reproducible output),
// ZIP64 when sizes/offsets need it. Reader: EOCD + ZIP64, central directory,
// local headers; reads from a Blob (only the needed byte ranges).
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const B = NODE ? require('./bytes.js') : globalThis.SBTS.bytes;

  const U32 = 0xFFFFFFFF;
  const DOS_TIME = 0;               // 00:00:00
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01

  class ZipWriter {
    constructor(opts) {
      this.forceZip64 = !!(opts && opts.forceZip64);
      this.parts = [];
      this.central = [];
      this.offset = 0;
      this.names = new Set();
    }

    // data: Uint8Array. method: 0 or 8.
    async add(name, data, method) {
      if (this.names.has(name)) throw new Error('duplicate zip entry ' + name);
      if (method !== 0 && method !== 8) throw new Error('bad zip method');
      this.names.add(name);
      const nameB = B.utf8(name);
      const crc = B.crc32(data);
      const body = method === 8 ? await B.deflateRaw(data) : data;
      const usize = data.length, csize = body.length, lho = this.offset;
      const z64local = this.forceZip64 || usize >= U32 || csize >= U32;
      const lext = z64local ? new B.ByteWriter(20).u16(0x0001).u16(16).u64(usize).u64(csize).done() : new Uint8Array(0);
      const need = z64local ? 45 : 20;
      const lh = new B.ByteWriter(30 + nameB.length + lext.length);
      lh.u32(0x04034b50).u16(need).u16(0).u16(method).u16(DOS_TIME).u16(DOS_DATE).u32(crc)
        .u32(z64local ? U32 : csize).u32(z64local ? U32 : usize).u16(nameB.length).u16(lext.length)
        .bytes(nameB).bytes(lext);
      const lhb = lh.done();
      this.parts.push(lhb, new Blob([body]));
      this.offset += lhb.length + csize;
      this.central.push({ nameB, crc, usize, csize, lho, method, need });
    }

    finish() {
      const cdParts = [];
      let cdSize = 0;
      for (const e of this.central) {
        const big = this.forceZip64;
        const fu = big || e.usize >= U32, fc = big || e.csize >= U32, fl = big || e.lho >= U32;
        const xs = (fu ? 8 : 0) + (fc ? 8 : 0) + (fl ? 8 : 0);
        let ext = new Uint8Array(0);
        if (xs) {
          const xw = new B.ByteWriter(4 + xs).u16(0x0001).u16(xs);
          if (fu) xw.u64(e.usize);
          if (fc) xw.u64(e.csize);
          if (fl) xw.u64(e.lho);
          ext = xw.done();
        }
        const need = xs ? 45 : e.need;
        const c = new B.ByteWriter(46 + e.nameB.length + ext.length);
        c.u32(0x02014b50).u16(need).u16(need).u16(0).u16(e.method).u16(DOS_TIME).u16(DOS_DATE).u32(e.crc)
          .u32(fc ? U32 : e.csize).u32(fu ? U32 : e.usize).u16(e.nameB.length).u16(ext.length).u16(0)
          .u16(0).u16(0).u32(0).u32(fl ? U32 : e.lho).bytes(e.nameB).bytes(ext);
        const cb = c.done();
        cdParts.push(cb);
        cdSize += cb.length;
      }
      const cdOff = this.offset, n = this.central.length;
      const z64 = this.forceZip64 || n >= 0xFFFF || cdOff >= U32 || cdSize >= U32;
      const tail = [];
      if (z64) {
        const e64Off = cdOff + cdSize;
        tail.push(new B.ByteWriter(56).u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0)
          .u64(n).u64(n).u64(cdSize).u64(cdOff).done());
        tail.push(new B.ByteWriter(20).u32(0x07064b50).u32(0).u64(e64Off).u32(1).done());
      }
      tail.push(new B.ByteWriter(22).u32(0x06054b50).u16(0).u16(0)
        .u16(z64 ? 0xFFFF : n).u16(z64 ? 0xFFFF : n).u32(z64 && cdSize >= U32 ? U32 : cdSize)
        .u32(z64 ? U32 : cdOff).u16(0).done());
      return new Blob(this.parts.concat(cdParts, tail), { type: 'application/zip' });
    }
  }

  async function blobBytes(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }

  // Parse the central directory. Returns {entries:[{name, method, flags, crc,
  // csize, usize, lho}], zip64}. Throws on a broken archive.
  async function readZipDirectory(blob) {
    const size = blob.size;
    if (size < 22) throw new Error('not a zip archive');
    const tailN = Math.min(size, 65535 + 22 + 20);
    const tail = await blobBytes(blob, size - tailN, size);
    let found = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4B && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
        const clen = B.rd16(tail, i + 20);
        if (i + 22 + clen === tail.length) { found = i; break; }
      }
    }
    if (found < 0) throw new Error('zip: end of central directory not found');
    let cnum = B.rd16(tail, found + 10), coff = B.rd32(tail, found + 16), csz = B.rd32(tail, found + 12);
    let zip64 = false;
    if ((cnum === 0xFFFF || coff === U32 || csz === U32) && found >= 20 &&
        B.rd32(tail, found - 20) === 0x07064b50) {
      const e64 = B.rd64(tail, found - 12);
      const h = await blobBytes(blob, e64, e64 + 56);
      if (h.length < 56 || B.rd32(h, 0) !== 0x06064b50) throw new Error('zip: bad ZIP64 record');
      cnum = B.rd64(h, 32); csz = B.rd64(h, 40); coff = B.rd64(h, 48);
      zip64 = true;
    }
    if (coff > size) throw new Error('zip: bad central directory offset');
    const cd = await blobBytes(blob, coff, size);
    const entries = [];
    let p = 0;
    while (entries.length < cnum && p + 46 <= cd.length) {
      if (B.rd32(cd, p) !== 0x02014b50) throw new Error('zip: bad central directory entry');
      const flags = B.rd16(cd, p + 8), method = B.rd16(cd, p + 10), crc = B.rd32(cd, p + 16);
      let csize = B.rd32(cd, p + 20), usize = B.rd32(cd, p + 24);
      const fnl = B.rd16(cd, p + 28), efl = B.rd16(cd, p + 30), fcl = B.rd16(cd, p + 32);
      let lho = B.rd32(cd, p + 42);
      const nameRaw = cd.subarray(p + 46, p + 46 + fnl);
      let name;
      try { name = B.fromUtf8(nameRaw); } catch (e) { name = String.fromCharCode.apply(null, nameRaw); }
      if (usize === U32 || csize === U32 || lho === U32) {
        let x = p + 46 + fnl;
        const xe = x + efl;
        while (x + 4 <= xe) {
          const tag = B.rd16(cd, x), sz = B.rd16(cd, x + 2);
          let d = x + 4;
          if (tag === 0x0001) {
            if (usize === U32) { usize = B.rd64(cd, d); d += 8; }
            if (csize === U32) { csize = B.rd64(cd, d); d += 8; }
            if (lho === U32) { lho = B.rd64(cd, d); }
            break;
          }
          x += 4 + sz;
        }
      }
      entries.push({ name, method, flags, crc, csize, usize, lho, isDir: name.endsWith('/') });
      p += 46 + fnl + efl + fcl;
    }
    if (entries.length !== cnum) throw new Error('zip: central directory truncated');
    return { entries, zip64 };
  }

  class ZipReader {
    constructor(blob) { this.blob = blob; this.dir = null; this.map = null; }
    async open() {
      this.dir = await readZipDirectory(this.blob);
      this.map = new Map(this.dir.entries.map((e) => [e.name, e]));
      return this;
    }
    get entries() { return this.dir.entries; }
    has(name) { return this.map.has(name); }
    entry(name) { return this.map.get(name); }
    async dataOffset(e) {
      const lh = await blobBytes(this.blob, e.lho, e.lho + 30);
      if (lh.length < 30 || B.rd32(lh, 0) !== 0x04034b50) throw new Error('zip: bad local header ' + e.name);
      return e.lho + 30 + B.rd16(lh, 26) + B.rd16(lh, 28);
    }
    // maxSize: refuse entries that unpack to more bytes (files from elsewhere).
    async read(name, checkCrc, maxSize) {
      const e = this.map.get(name);
      if (!e) throw new Error('zip: no entry ' + name);
      if (e.flags & 1) throw new Error('zip: encrypted entry ' + name);
      if (maxSize !== undefined && (e.usize > maxSize || e.csize > maxSize)) {
        const err = new Error('zip: entry too large ' + name);
        err.code = 'too_large';
        throw err;
      }
      const off = await this.dataOffset(e);
      if (off + e.csize > this.blob.size) throw new Error('zip: entry outside the archive ' + name);
      const raw = await blobBytes(this.blob, off, off + e.csize);
      let data;
      if (e.method === 0) data = raw;
      else if (e.method === 8) data = await B.inflateRaw(raw, e.usize); // never more than the directory says
      else throw new Error('zip: unsupported method ' + e.method);
      if (data.length !== e.usize) throw new Error('zip: size mismatch ' + name);
      if (checkCrc && B.crc32(data) !== e.crc) throw new Error('zip: CRC mismatch ' + name);
      return data;
    }
  }

  const api = { ZipWriter, ZipReader, readZipDirectory };
  if (NODE) module.exports = api;
  else globalThis.SBTS.zip = api;
})();
