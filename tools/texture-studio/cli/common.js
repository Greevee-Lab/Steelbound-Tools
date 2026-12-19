// SPDX-License-Identifier: GPL-3.0-or-later
// common.js - shared helpers of the command line tools: open a game image or
// an unpacked game folder with the studio's reading code, list the files of a
// folder in the form the bulk import expects, and write files only inside one
// output folder. No network.
'use strict';
const fs = require('fs');
const path = require('path');
const X = require('../js/core/extract.js');

function fileReader(fd, size) {
  return {
    size,
    async read(off, len) {
      const b = Buffer.allocUnsafe(len);
      let got = 0;
      while (got < len) {
        const { bytesRead } = await fd.read(b, got, len - got, off + got);
        if (!bytesRead) throw new Error('short read');
        got += bytesRead;
      }
      return new Uint8Array(b.buffer, b.byteOffset, len);
    },
  };
}

// All files below dir (no links followed): [{abs, path (with /), size}]
function walk(dir, rel, out, max) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name), r = rel ? rel + '/' + d.name : d.name;
    if (d.isDirectory()) walk(p, r, out, max);
    else if (d.isFile()) {
      out.push({ abs: p, path: r, size: fs.statSync(p).size });
      if (max && out.length > max) throw new Error('more than ' + max + ' files in ' + dir);
    }
  }
  return out;
}

// Game image (XISO) or unpacked game folder -> {source, close()}
async function openGame(input) {
  if (fs.statSync(input).isDirectory()) {
    const files = walk(input, '', []).map((f) => ({ path: f.path, size: f.size,
      reader: () => ({ size: f.size, async read(off, len) { const fd = await fs.promises.open(f.abs, 'r'); try { return await fileReader(fd, f.size).read(off, len); } finally { await fd.close(); } } }) }));
    return { source: X.fromFolder(files, path.basename(input)), close: async () => {} };
  }
  const fd = await fs.promises.open(input, 'r');
  try {
    const source = await X.fromImage(fileReader(fd, (await fd.stat()).size), path.basename(input));
    return { source, close: () => fd.close() };
  } catch (e) { await fd.close(); throw e; }
}

// Folder files in the form of bulk.js planImport (read lazily, one at a time).
function bulkFiles(dir, max) {
  return walk(dir, '', [], max).map((f) => ({
    path: f.path, size: f.size, abs: f.abs,
    async head() {
      const fd = await fs.promises.open(f.abs, 'r');
      try { const b = Buffer.alloc(64); const { bytesRead } = await fd.read(b, 0, 64, 0); return new Uint8Array(b.buffer, 0, bytesRead); } finally { await fd.close(); }
    },
    async read() { return new Uint8Array(await fs.promises.readFile(f.abs)); },
  }));
}

// Writes only below root: rel must be a plain relative path, and the final
// path must stay inside root (no "..", no drive, no absolute path).
function outWriter(root) {
  const base = path.resolve(root);
  return {
    root: base,
    pathOf(rel) {
      if (typeof rel !== 'string' || !rel || rel.indexOf('\0') >= 0 || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) ||
          rel.split(/[\\/]/).some((s) => s === '..' || s === '.' || s === '')) throw new Error('refused to write outside the output folder: ' + rel);
      const p = path.resolve(base, ...rel.split('/'));
      if (p !== base && !p.startsWith(base + path.sep)) throw new Error('refused to write outside the output folder: ' + rel);
      return p;
    },
    write(rel, data) {
      const p = this.pathOf(rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
      return p;
    },
  };
}

// Small argument parser: --name value, --flag, positionals.
function parseArgs(argv, valued, flags) {
  const o = { pos: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valued.indexOf(a) >= 0) {
      if (i + 1 >= argv.length) throw new Error('missing value for ' + a);
      o[a.slice(2)] = argv[++i];
    } else if (flags.indexOf(a) >= 0) o[a.slice(2)] = true;
    else if (a.startsWith('--')) throw new Error('unknown option ' + a);
    else o.pos.push(a);
  }
  return o;
}

module.exports = { fileReader, walk, openGame, bulkFiles, outWriter, parseArgs };
