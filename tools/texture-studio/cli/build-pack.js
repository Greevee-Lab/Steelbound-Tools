#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// build-pack.js - from an export folder (bulk-export.js or "Bulk > Export
// originals") and a folder of upscaled files to a checked .sbpack, with the
// same matching, size and alpha rules as "Bulk > Import upscaled folder".
//
//   node cli/build-pack.js <export-folder> <upscaled-folder> --out <pack.sbpack>
//        --name "My Pack" --author Me --version 1.0.0 --license CC-BY-4.0
//        [--id me.my-pack] [--description TEXT] [--format compressed|lossless]
//        [--alpha auto|orig|image] [--no-from4] [--priority normal|fallback]
//        [--report <report.txt>] [--overwrite]
//
//   --alpha     auto (default): original alpha when an image has none;
//               orig: always the original alpha; image: keep the image's own
//   --no-from4  do not make the 2x image from the 4x image
//   --overwrite replace an existing --out / --report file
//
// Prints the import report and the check of the pack (the launcher's rules).
// Writes only --out (and --report), never through links (symlinks or
// junctions). No network.
// Exit 0 = green and every matched file used, 1 = yellow, or files were
// refused or failed (see the report), 2 = red or nothing built (no pack
// written), 64 = usage.
'use strict';
const fs = require('fs');
const path = require('path');
const PNG = require('../js/core/png.js');
const P = require('../js/core/sbpack.js');
const BU = require('../js/core/bulk.js');
const C = require('./common.js');

const USAGE = 'usage: node cli/build-pack.js <export-folder> <upscaled-folder> --out <pack.sbpack> --name NAME --author AUTHOR --version 1.0.0 --license LICENSE\n' +
  '       [--id ID] [--description TEXT] [--format compressed|lossless] [--alpha auto|orig|image] [--no-from4] [--priority normal|fallback] [--report FILE] [--overwrite]';

async function main(argv) {
  let a;
  try {
    a = C.parseArgs(argv, ['--out', '--name', '--author', '--version', '--license', '--id', '--description', '--format', '--alpha', '--priority', '--report'], ['--no-from4', '--overwrite']);
  } catch (e) { console.error(e.message + '\n' + USAGE); return 64; }
  if (a.pos.length !== 2 || !a.out) { console.error(USAGE); return 64; }
  const fmt = a.format || 'compressed', alpha = a.alpha || 'auto', prio = a.priority || 'normal';
  if (['compressed', 'lossless'].indexOf(fmt) < 0) { console.error('--format must be compressed or lossless'); return 64; }
  if (BU.ALPHA_MODES.indexOf(alpha) < 0) { console.error('--alpha must be auto, orig or image'); return 64; }
  if (['normal', 'fallback'].indexOf(prio) < 0) { console.error('--priority must be normal or fallback'); return 64; }
  if (!/\.sbpack$/i.test(a.out)) { console.error('--out must end with .sbpack'); return 64; }
  const [expDir, upDir] = a.pos;
  for (const d of [expDir, upDir]) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) { console.error(d + ' is not a folder'); return 64; }
  // output files: checked now (links, existing files) and again when written
  const outFiles = () => ({ out: C.outFile(a.out, a.overwrite, '--out'), report: a.report ? C.outFile(a.report, a.overwrite, '--report') : null });
  try {
    const o = outFiles();
    if (o.report && o.report.toLowerCase() === o.out.toLowerCase()) { console.error('--report and --out must be different files'); return 64; }
  } catch (e) { console.error(e.message); return 2; }

  // the export: metadata only, the originals are read for their alpha
  const exp = C.outWriter(expDir); // reads only inside the export folder, never through links
  let man;
  try { man = BU.parseManifest(exp.read(BU.MANIFEST).toString('utf8')); } catch (e) { console.error(e.message); return 2; }
  const meta = { name: a.name || '', author: a.author || '', version: a.version || '', license: a.license || '', description: a.description || '', game: man.game };
  meta.id = a.id || P.makeId(meta.author, meta.name);
  const errs = P.checkMeta(meta);
  if (errs.length) { console.error('pack info: ' + errs.join('; ')); return 64; }
  const entries = new Map(man.textures.map((t) => [t.hash, t]));
  const origRGBA = async (e) => {
    const img = await PNG.decodePNG(new Uint8Array(exp.read(e.file)), { maxSide: 4096 });
    if (img.w !== e.w || img.h !== e.h) throw new Error('original ' + e.file + ' has another size than in manifest.json');
    return img;
  };

  const files = C.bulkFiles(upDir, BU.LIMITS.maxZipEntries);
  const plan = await BU.planImport(files, entries, { from4: !a['no-from4'] });
  const R = plan.report;
  // check every job once (broken files are reported and left out) ...
  const jobs = [];
  for (const job of plan.jobs) {
    try { await BU.materialize(job, { origRGBA }, { alpha }); jobs.push(job); } catch (e) { R.failed.push({ file: job.file.path, hash: job.hash, slot: job.slot, detail: e.message || String(e) }); }
  }
  // ... then build with one image in memory at a time
  let last = null;
  const result = async (job) => {
    if (last && last.job === job) return last.res;
    const res = await BU.materialize(job, { origRGBA }, { alpha });
    BU.recordResult(R, job, res);
    last = { job, res };
    return res;
  };
  const byHash = new Map();
  for (const job of jobs) {
    if (!byHash.has(job.hash)) byHash.set(job.hash, []);
    byHash.get(job.hash).push(job);
  }
  const items = [];
  for (const [hash, list] of Array.from(byHash.entries()).sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const e = entries.get(hash);
    const variants = {};
    for (const job of list) {
      const slots = job.derive2 ? [job.slot, 'x2'] : [job.slot];
      for (const slot of slots) {
        variants[slot] = { load: async () => {
          const r = (await result(job))[slot];
          return { rgba: r.rgba, w: r.w, h: r.h, fmt: fmt === 'lossless' ? 'RGBA8' : (PNG.alphaKind(r.rgba) === 'none' ? 'BC1' : 'BC3') };
        } };
      }
    }
    items.push({ hash, category: e.category === 'cpu' ? 'unknown' : e.category, kind: 'mixed', priority: prio, orig: { w: e.w, h: e.h, fmt: e.fmt || undefined }, variants });
  }
  const head = 'Texture Studio ' + P.TOOL_VERSION + ' - ' + path.basename(path.resolve(upDir)) + ' -> ' + path.basename(a.out);
  if (!items.length) {
    console.log(BU.reportText(R, head));
    console.error('nothing to build: no upscaled file matched a texture of the export');
    return 2;
  }
  const built = await P.buildPack(meta, items);
  const res = await P.validatePack(built.blob, { game: man.game });
  const text = BU.reportText(R, head);
  console.log(text);
  const o = outFiles();
  if (o.report) fs.writeFileSync(o.report, text);
  for (const f of res.findings) console.log(P.findingText(f));
  console.log('check: ' + res.verdict.toUpperCase());
  if (res.verdict === 'red') { console.error('pack not written: the check is RED (the launcher would refuse it)'); return 2; }
  fs.writeFileSync(o.out, Buffer.from(await built.blob.arrayBuffer()));
  console.log('pack: ' + o.out + '  (' + built.manifest.entries.length + ' textures, ' + (built.blob.size / 1048576).toFixed(1) + ' MB)');
  // files that had a texture's hash but were not used
  const refused = ['wrongShape', 'notUpscaled', 'tooLarge', 'badPng', 'failed', 'duplicates', 'ambiguous', 'maskBad'].reduce((n, k) => n + R[k].length, 0);
  if (refused && res.verdict === 'green') console.error('note: ' + refused + ' file' + (refused === 1 ? ' was' : 's were') + ' refused or failed, see the report (exit 1)');
  return res.verdict === 'green' && !refused ? 0 : 1;
}

main(process.argv.slice(2)).then((rc) => { process.exitCode = rc; }, (e) => { console.error('error: ' + (e && e.message ? e.message : e)); process.exitCode = 2; });
