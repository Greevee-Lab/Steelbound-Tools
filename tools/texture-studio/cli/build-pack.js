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
//        [--report <report.txt>] [--overwrite] [--kind ai|mixed|manual]
//        [--ai-list <hashes.txt>]
//        [--split-mb <MB> [--parts-state <parts.json>] [--pages URL1,URL2,...]]
//
//   --alpha     auto (default): original alpha when an image has none;
//               orig: always the original alpha; image: keep the image's own
//   --no-from4  do not make the 2x image from the 4x image
//   --overwrite replace an existing --out / --report file
//   --kind      how the images were made, written per texture (default mixed):
//               ai = AI upscaler, mixed = AI and other methods, manual = by hand
//   --ai-list   text file with one texture hash per line (# = comment): these
//               textures get kind ai, all others --kind
//   --split-mb  build the pack in parts of at most this size (1 MB = 1,000,000
//               bytes, a reserve for README/LICENSE is kept): --out is then a
//               folder that gets <id>.part<n>-<version>.sbpack per part
//   --parts-state  JSON file that remembers which texture is in which part;
//               read when it exists (textures keep their part), then updated.
//               Use the same file for every version of the pack.
//   --pages     the GameBanana page of each part, in part order, separated by
//               commas (empty = no page yet): every part has its own page and
//               carries it as links.gamebanana. Remembered in --parts-state.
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
const PT = require('../js/core/parts.js');

const USAGE = 'usage: node cli/build-pack.js <export-folder> <upscaled-folder> --out <pack.sbpack> --name NAME --author AUTHOR --version 1.0.0 --license LICENSE\n' +
  '       [--id ID] [--description TEXT] [--format compressed|lossless] [--alpha auto|orig|image] [--no-from4] [--priority normal|fallback] [--report FILE] [--overwrite] [--kind ai|mixed|manual] [--ai-list FILE]\n' +
  '       [--split-mb MB [--parts-state FILE.json] [--pages URL1,URL2,...]]   (with --split-mb, --out is a folder for the parts)';
const STATE_MAX = 16 * 1048576;
const AILIST_MAX = 4 * 1048576;
const KINDS = ['ai', 'mixed', 'manual'];

// --ai-list: one hash per line, empty lines and # comments ignored; any other line is an error
function readAiList(file) {
  const st = C.noLink(path.resolve(file), '--ai-list');
  if (!st || !st.isFile() || st.size > AILIST_MAX) throw new Error('--ai-list is not a usable file');
  const set = new Set();
  const lines = fs.readFileSync(path.resolve(file), 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l || l[0] === '#') continue;
    if (!P.HASH_RE.test(l)) throw new Error('--ai-list line ' + (i + 1) + ' is not a texture hash');
    set.add(l);
  }
  return set;
}

// --parts-state: {format: "sbts-parts", id, version, limitMb, assign: {hash: n}, list: [...]} or null
function readState(file, id) {
  const st = C.noLink(path.resolve(file), '--parts-state');
  if (!st) return null;
  if (!st.isFile() || st.size > STATE_MAX) throw new Error('--parts-state is not a usable file');
  let s;
  try { s = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); } catch (e) { throw new Error('--parts-state is not valid JSON'); }
  if (!s || s.format !== 'sbts-parts' || typeof s.assign !== 'object' || !s.assign || !Array.isArray(s.list)) throw new Error('--parts-state is not a parts file of the studio');
  if (s.id !== id) throw new Error('--parts-state belongs to the pack ' + JSON.stringify(s.id) + ', not ' + id);
  const assign = {};
  for (const [h, n] of Object.entries(s.assign)) if (P.HASH_RE.test(h) && Number.isInteger(n) && n >= 1 && n <= 999) assign[h] = n;
  const list = s.list.filter((p) => p && Number.isInteger(p.no) && typeof p.fp === 'string').map((p) => ({ no: p.no, id: String(p.id || ''), fp: p.fp, version: String(p.version || ''), since: String(p.since || ''), state: String(p.state || '') }));
  const prevList = Array.isArray(s.prevList) ? s.prevList.filter((p) => p && Number.isInteger(p.no) && typeof p.fp === 'string') : [];
  return { id: s.id, gbParts: PT.normPages(s.pages).pages, parts: { version: String(s.version || ''), limitMb: Number(s.limitMb) || 0, assign, list, prevList } };
}

async function main(argv) {
  let a;
  try {
    a = C.parseArgs(argv, ['--out', '--name', '--author', '--version', '--license', '--id', '--description', '--format', '--alpha', '--priority', '--report', '--split-mb', '--parts-state', '--pages', '--kind', '--ai-list'], ['--no-from4', '--overwrite']);
  } catch (e) { console.error(e.message + '\n' + USAGE); return 64; }
  if (a.pos.length !== 2 || !a.out) { console.error(USAGE); return 64; }
  const fmt = a.format || 'compressed', alpha = a.alpha || 'auto', prio = a.priority || 'normal';
  if (['compressed', 'lossless'].indexOf(fmt) < 0) { console.error('--format must be compressed or lossless'); return 64; }
  if (BU.ALPHA_MODES.indexOf(alpha) < 0) { console.error('--alpha must be auto, orig or image'); return 64; }
  if (['normal', 'fallback'].indexOf(prio) < 0) { console.error('--priority must be normal or fallback'); return 64; }
  const kind = a.kind || 'mixed';
  if (KINDS.indexOf(kind) < 0) { console.error('--kind must be ai, mixed or manual'); return 64; }
  let aiSet = null;
  if (a['ai-list'] !== undefined) {
    try { aiSet = readAiList(a['ai-list']); } catch (e) { console.error(e.message); return 64; }
  }
  const split = a['split-mb'] !== undefined;
  if (split) {
    if (!(Number(a['split-mb']) >= PT.MIN_LIMIT_MB)) { console.error('--split-mb must be a number of at least ' + PT.MIN_LIMIT_MB); return 64; }
    if (/\.sbpack$/i.test(a.out)) { console.error('with --split-mb, --out is a folder for the parts (not a .sbpack file)'); return 64; }
    if (a.report && path.resolve(a.report).toLowerCase().startsWith(path.resolve(a.out).toLowerCase() + path.sep)) { console.error('--report must not be inside the --out folder'); return 64; }
  } else {
    if (a['parts-state']) { console.error('--parts-state needs --split-mb'); return 64; }
    if (a.pages !== undefined) { console.error('--pages needs --split-mb'); return 64; }
    if (!/\.sbpack$/i.test(a.out)) { console.error('--out must end with .sbpack'); return 64; }
  }
  const [expDir, upDir] = a.pos;
  for (const d of [expDir, upDir]) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) { console.error(d + ' is not a folder'); return 64; }
  // output files: checked now (links, existing files) and again when written;
  // with --split-mb the part files are checked when the names are known
  const outFiles = () => ({ out: split ? null : C.outFile(a.out, a.overwrite, '--out'), report: a.report ? C.outFile(a.report, a.overwrite, '--report') : null });
  try {
    const o = outFiles();
    if (o.report && o.out && o.report.toLowerCase() === o.out.toLowerCase()) { console.error('--report and --out must be different files'); return 64; }
    if (split) C.outWriter(a.out).walkTo('x.sbpack', false); // the folder (if it exists) is no link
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
  const sizes = new Map(); // "hash slot" -> {w, h, fmt} for the size plan of the parts
  const fmtOf = (rgba) => (fmt === 'lossless' ? 'RGBA8' : (PNG.alphaKind(rgba) === 'none' ? 'BC1' : 'BC3'));
  for (const job of plan.jobs) {
    try {
      const res = await BU.materialize(job, { origRGBA }, { alpha });
      for (const s of ['x2', 'x4']) if (res[s]) sizes.set(job.hash + ' ' + s, { w: res[s].w, h: res[s].h, fmt: fmtOf(res[s].rgba) });
      jobs.push(job);
    } catch (e) { R.failed.push({ file: job.file.path, hash: job.hash, slot: job.slot, detail: e.message || String(e) }); }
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
        variants[slot] = Object.assign({}, sizes.get(hash + ' ' + slot), { load: async () => {
          const r = (await result(job))[slot];
          return { rgba: r.rgba, w: r.w, h: r.h, fmt: fmtOf(r.rgba) };
        } });
      }
    }
    items.push({ hash, category: e.category === 'cpu' ? 'unknown' : e.category, kind: aiSet && aiSet.has(hash) ? 'ai' : kind, priority: prio, orig: { w: e.w, h: e.h, fmt: e.fmt || undefined }, variants });
  }
  const head = 'Texture Studio ' + P.TOOL_VERSION + ' - ' + path.basename(path.resolve(upDir)) + ' -> ' + path.basename(a.out);
  if (!items.length) {
    console.log(BU.reportText(R, head));
    console.error('nothing to build: no upscaled file matched a texture of the export');
    return 2;
  }
  // files that had a texture's hash but were not used
  const refusedN = () => ['wrongShape', 'notUpscaled', 'tooLarge', 'badPng', 'failed', 'duplicates', 'ambiguous', 'maskBad'].reduce((n, k) => n + R[k].length, 0);
  const finish = (verdict) => {
    const refused = refusedN();
    if (refused && verdict === 'green') console.error('note: ' + refused + ' file' + (refused === 1 ? ' was' : 's were') + ' refused or failed, see the report (exit 1)');
    return verdict === 'green' && !refused ? 0 : 1;
  };
  if (split) return writeParts(a, meta, items, man.game, R, head, outFiles, finish);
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
  return finish(res.verdict);
}

// --split-mb: every part a complete pack, all checked; nothing is written when
// one part is red or the parts overlap.
async function writeParts(a, meta, items, game, R, head, outFiles, finish) {
  let prev = null, raw = null;
  try {
    const bad = PT.checkBaseId(meta.id);
    if (bad) { console.error(bad); return 64; }
    if (a['parts-state']) {
      raw = readState(a['parts-state'], meta.id);
      if (raw) prev = PT.previousParts(raw, meta.version);
    }
  } catch (e) { console.error(e.message); return 2; }
  // own page per part: --pages, else the pages remembered in --parts-state
  const pg = a.pages !== undefined ? PT.normPages(String(a.pages).split(',').map((x) => x.trim())) : { pages: raw ? raw.gbParts : {}, errors: [] };
  if (pg.errors.length) { console.error('--pages: ' + pg.errors.join(' ')); return 64; }
  let r;
  try { r = await PT.buildParts(meta, items, { limitMb: Number(a['split-mb']), game, prev, pages: pg.pages }); } catch (e) { console.log(BU.reportText(R, head)); console.error(e.message); return 2; }
  const text = BU.reportText(R, head);
  console.log(text);
  const o = outFiles();
  if (o.report) fs.writeFileSync(o.report, text);
  const st = new Map(r.diff.parts.map((d) => [d.no, d]));
  for (const p of r.parts) {
    for (const f of p.res.findings) console.log('part ' + p.no + ': ' + P.findingText(f));
    const d = st.get(p.no) || {};
    console.log('part ' + p.no + ': ' + p.res.verdict.toUpperCase() + '  ' + p.meta.id + '  ' + p.count + ' textures, ' + PT.fmtMB(p.blob.size) + ', ' + PT.catList(r.plan.parts[p.no - 1].cats) +
      (d.state ? ', ' + (d.state === 'unchanged' ? 'unchanged since ' + d.since : d.state) : ''));
  }
  if (r.diff.removed.length) console.log('parts of the last version that are gone: ' + r.diff.removed.join(', '));
  console.log('conflicts between the parts: ' + (r.overlap.shared ? r.overlap.shared : 'none'));
  console.log('check: ' + r.verdict.toUpperCase() + ' (' + r.parts.length + ' parts)');
  if (r.verdict === 'red') { console.error('parts not written: the check is RED (the launcher would refuse a part, or parts overlap)'); return 2; }
  const w = C.outWriter(a.out);
  const names = r.parts.map((p) => p.meta.id + '-' + p.meta.version + '.sbpack');
  try {
    for (const n of names) if (w.walkTo(n, false).st && !a.overwrite) throw new Error(path.join(w.root, n) + ' already exists; use --overwrite to replace it');
    for (let i = 0; i < r.parts.length; i++) console.log('pack: ' + w.write(names[i], Buffer.from(await r.parts[i].blob.arrayBuffer())));
    if (a['parts-state']) {
      const rec = PT.recordParts(raw ? { [meta.id]: raw } : {}, meta, Number(a['split-mb']), r.plan, r.parts, new Date().toISOString().slice(0, 10))[meta.id].parts;
      const sf = C.outFile(a['parts-state'], true, '--parts-state');
      fs.writeFileSync(sf, JSON.stringify(Object.assign({ format: 'sbts-parts', id: meta.id, pages: pg.pages }, rec), null, 1) + '\n');
      console.log('parts state: ' + sf);
    }
  } catch (e) { console.error(e.message); return 2; }
  return finish(r.verdict);
}

main(process.argv.slice(2)).then((rc) => { process.exitCode = rc; }, (e) => { console.error('error: ' + (e && e.message ? e.message : e)); process.exitCode = 2; });
