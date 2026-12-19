#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// bulk-export.js - "Bulk > Export originals" on the command line, with the
// same code as the studio: reads your own game image (or unpacked game
// folder) and writes every texture as <hash>.png in its original size, plus
// manifest.json and HOW-TO-UPSCALE.txt, into <out-folder>.
//
//   node cli/bulk-export.js <image.iso | game folder> <out-folder>
//        [--game sb|loc] [--only-category font_hud,cockpit,...] [--min-size N]
//        [--alpha-separate] [--flat] [--overwrite]
//
//   --only-category  only these categories (font_hud, cockpit, ground,
//                    buildings, vehicles, effects, menu, world, unknown)
//   --min-size N     leave out textures smaller than N px (longer side)
//   --alpha-separate also write <hash>.alpha.png (grey mask) for textures
//                    with transparency - many upscalers drop alpha
//   --flat           no sub folders by category
//   --overwrite      replace the files of an earlier export in <out-folder>
//                    (without it the tool stops when it would overwrite one)
//
// Writes only inside <out-folder> and never through links (symlinks or
// junctions), no network. The files come from your own game: keep them to
// yourself. Exit 0 = written, 1 = error or nothing to export, 64 = usage.
'use strict';
const fs = require('fs');
const X = require('../js/core/extract.js');
const PNG = require('../js/core/png.js');
const BU = require('../js/core/bulk.js');
const DU = require('../js/core/dump.js');
const C = require('./common.js');

const USAGE = 'usage: node cli/bulk-export.js <image.iso | game folder> <out-folder> [--game sb|loc] [--only-category a,b] [--min-size N] [--alpha-separate] [--flat] [--overwrite]';

async function main(argv) {
  let a;
  try { a = C.parseArgs(argv, ['--game', '--only-category', '--min-size'], ['--alpha-separate', '--flat', '--overwrite']); } catch (e) { console.error(e.message + '\n' + USAGE); return 64; }
  if (a.pos.length !== 2) { console.error(USAGE); return 64; }
  if (a.game && a.game !== 'sb' && a.game !== 'loc') { console.error('--game must be sb or loc'); return 64; }
  const cats = a['only-category'] ? a['only-category'].split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (cats && cats.some((c) => DU.DUMP_CATEGORIES.indexOf(c) < 0)) { console.error('unknown category; use ' + DU.DUMP_CATEGORIES.filter((c) => c !== 'cpu').join(', ')); return 64; }
  const minSize = a['min-size'] !== undefined ? Number(a['min-size']) : 0;
  if (!Number.isInteger(minSize) || minSize < 0 || minSize > 4096) { console.error('--min-size must be a whole number 0-4096'); return 64; }
  const [input, outDir] = a.pos;
  if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) { console.error(outDir + ' is a file, not a folder'); return 64; }
  const out = C.outWriter(outDir);
  try { C.noLink(out.root, 'the output folder'); } catch (e) { console.error(e.message); return 1; }
  const g = await C.openGame(input);
  try {
    const lay = X.layout(g.source);
    if (!lay.containers.length) { console.error('no texture containers found: pick the game image, the unpacked game folder or its media folder'); return 1; }
    const info = await X.detectGame(g.source, lay);
    const game = a.game || info.game;
    if (!game) { console.error('game not recognised, use --game sb|loc'); return 1; }
    const res = await X.scan(g.source, { game });
    let entries = X.toEntries(res.records, game);
    if (cats) entries = entries.filter((e) => cats.indexOf(e.category) >= 0);
    const plan = BU.exportPlan(entries, { byCategory: !a.flat, minSize, alphaSeparate: !!a['alpha-separate'] });
    if (!plan.items.length) {
      console.error('nothing to export: no texture left after the filters' + (plan.skipped.small ? ' (' + plan.skipped.small + ' smaller than ' + minSize + ' px)' : '') + '; nothing written');
      return 1;
    }
    // an earlier export is never overwritten silently
    if (C.noLink(out.root, 'the output folder')) {
      out.walkTo(BU.MANIFEST, false);
      const clashes = BU.exportClashes(plan, C.walk(out.root, '', [], BU.LIMITS.maxZipEntries).map((f) => f.path));
      if (clashes.length) {
        const old = clashes.indexOf(BU.MANIFEST) >= 0 ? BU.manifestCount(out.read(BU.MANIFEST).toString('utf8')) : null;
        const text = BU.clashText(clashes, plan, old);
        if (!a.overwrite) { console.error(text + ' Nothing written. Use --overwrite to replace them, or pick an empty folder.'); return 1; }
        console.error('note: ' + text + ' (--overwrite)');
      }
    }
    // every target first: a link or a non-file on the way stops before anything is written
    try {
      for (const it of plan.items) for (const rel of it.alphaFile ? [it.file, it.alphaFile] : [it.file]) out.walkTo(rel, false);
      for (const rel of [BU.MANIFEST, BU.HOWTO]) out.walkTo(rel, false);
    } catch (e) { console.error(e.message + '; nothing written'); return 1; }
    const done = [];
    let failed = 0;
    for (const it of plan.items) {
      try {
        const img = await X.readRGBA(g.source, lay, it.e.rec, 0);
        out.write(it.file, await PNG.encodePNG(img.data, img.w, img.h));
        if (it.alphaFile) out.write(it.alphaFile, await PNG.encodePNG(BU.alphaMask(img.data), img.w, img.h));
        done.push(it);
      } catch (e) {
        if (e && e.code === 'EREFUSED') throw e; // a link appeared while writing: stop
        failed++; console.error('not exported ' + it.hash + ': ' + (e.message || e));
      }
    }
    if (!done.length) { console.error('nothing exported: every texture failed; ' + BU.MANIFEST + ' not written'); return 1; }
    const kept = Object.assign({}, plan, { items: done });
    out.write(BU.MANIFEST, JSON.stringify(BU.manifestFor(game, kept), null, 1) + '\n');
    out.write(BU.HOWTO, BU.howToText(game, kept));
    const masks = done.filter((x) => x.alphaFile).length;
    console.log('game: ' + game + '  exported: ' + done.length + ' textures' + (masks ? ' + ' + masks + ' alpha masks' : '') +
      (plan.skipped.small ? '  left out (smaller than ' + minSize + ' px): ' + plan.skipped.small : '') + (failed ? '  failed: ' + failed : ''));
    console.log('written: ' + out.root);
    return failed ? 1 : 0;
  } finally { await g.close(); }
}

main(process.argv.slice(2)).then((rc) => { process.exitCode = rc; }, (e) => { console.error('error: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
