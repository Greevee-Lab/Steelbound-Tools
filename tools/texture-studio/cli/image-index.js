#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// image-index.js - command-line twin of "Open your game image": reads your
// own game image (XISO file) or unpacked game folder with the same code as
// the studio, prints a summary and optionally writes an index or compares
// the IDs with a texture dump that Steelbound wrote (dump/index.json).
//
//   node cli/image-index.js <image.iso | game folder> [--out index.json]
//        [--compare <dump index.json>] [--game sb|loc]
//
// The output stays on your computer. Never share files made from game data.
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
function walk(dir, rel, out) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name), r = rel ? rel + '/' + d.name : d.name;
    if (d.isDirectory()) walk(p, r, out);
    else if (d.isFile()) out.push({ abs: p, path: r, size: fs.statSync(p).size });
  }
  return out;
}

async function main(argv) {
  const a = { in: null, out: null, compare: null, game: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') a.out = argv[++i];
    else if (argv[i] === '--compare') a.compare = argv[++i];
    else if (argv[i] === '--game') a.game = argv[++i];
    else if (!a.in) a.in = argv[i];
    else { console.error('unknown argument ' + argv[i]); return 64; }
  }
  if (!a.in) { console.error('usage: node cli/image-index.js <image.iso | game folder> [--out index.json] [--compare dump/index.json] [--game sb|loc]'); return 64; }
  const fds = [];
  try {
    let source;
    if (fs.statSync(a.in).isDirectory()) {
      const files = walk(a.in, '', []).map((f) => ({ path: f.path, size: f.size,
        reader: () => ({ size: f.size, async read(off, len) { const fd = await fs.promises.open(f.abs, 'r'); try { return await fileReader(fd, f.size).read(off, len); } finally { await fd.close(); } } }) }));
      source = X.fromFolder(files, path.basename(a.in));
    } else {
      const fd = await fs.promises.open(a.in, 'r');
      fds.push(fd);
      source = await X.fromImage(fileReader(fd, (await fd.stat()).size), path.basename(a.in));
    }
    const lay = X.layout(source);
    const info = await X.detectGame(source, lay);
    const game = a.game || info.game;
    if (!game) { console.error('game not recognised, use --game sb|loc'); return 2; }
    const t0 = Date.now();
    const res = await X.scan(source, { game });
    const entries = X.toEntries(res.records, game);
    const ms = Date.now() - t0;
    const s = res.stats;
    console.log('game: ' + game + ' (' + info.how + (info.titleId ? ', title ' + info.titleId : '') + ')  source: ' + source.kind);
    console.log('containers: ' + s.containers + '  textures: ' + s.textures + '  atlas tiles: ' + s.tiles + '  unique IDs: ' + entries.length +
      '  time: ' + ms + ' ms  (' + (s.bytes / 1048576 / Math.max(0.001, ms / 1000)).toFixed(0) + ' MB/s over ' + (s.bytes / 1048576).toFixed(0) + ' MB)');
    console.log('skipped: zero ' + s.skipped.zero + ', tiny ' + s.skipped.tiny + ', size ' + s.skipped.size + ', formats ' + JSON.stringify(s.skipped.format) + ', errors ' + s.errors.length);
    const cats = {};
    for (const e of entries) cats[e.category] = (cats[e.category] || 0) + 1;
    console.log('categories: ' + JSON.stringify(cats));
    if (a.out) {
      fs.writeFileSync(a.out, JSON.stringify(X.toIndex(entries, Object.assign({}, info, { game }), s), null, 1) + '\n');
      console.log('wrote ' + a.out);
    }
    if (a.compare) {
      const d = JSON.parse(fs.readFileSync(a.compare, 'utf8'));
      const list = Array.isArray(d) ? d : d.textures;
      const mine = new Map(entries.map((e) => [e.hash, e]));
      let match = 0, sizeDiff = 0;
      const missing = {};
      let cpuRuntime = 0;
      for (const g of list) {
        const e = mine.get(g.hash);
        if (e) { match++; if (e.w !== g.w || e.h !== g.h || e.fmt !== g.fmt) sizeDiff++; continue; }
        const runtime = g.cpu === true || /^LIN_/.test(g.fmt || '') && !g.src;
        if (runtime) cpuRuntime++;
        const k = (g.fmt || '?') + ' ' + g.w + 'x' + g.h + (g.cpu ? ' cpu' : '') + (g.src ? ' ' + g.src : ' (no source)');
        missing[k] = (missing[k] || 0) + 1;
      }
      const n = list.length;
      console.log('compare: dump ' + n + '  matched ' + match + ' (' + (100 * match / Math.max(1, n)).toFixed(1) + ' %)  not in image ' + (n - match) +
        '  size/format differences ' + sizeDiff);
      for (const [k, v] of Object.entries(missing).sort((x, y) => y[1] - x[1])) console.log('  not in image: ' + v + ' x ' + k);
    }
    return 0;
  } finally {
    for (const fd of fds) await fd.close();
  }
}

main(process.argv.slice(2)).then((rc) => { process.exitCode = rc; }, (e) => { console.error('error: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
