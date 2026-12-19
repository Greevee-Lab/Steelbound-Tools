#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// gb-export.js - "Prepare for GameBanana" on the command line: the same code
// as the studio dialog. Writes a folder with <id>-<version>.zip (the pack
// plus README and LICENSE), description_en.txt, checklist.txt and preview
// images made only from the creator's own textures. No network, no upload.
//
// usage: node cli/gb-export.js <pack.sbpack> <out-folder> --ai yes|no
//          [--page https://gamebanana.com/mods/<n>] [--credits "..."]
//          [--submit https://gamebanana.com/...] [--overwrite]
//        node cli/gb-export.js <part1.sbpack> <part2.sbpack> ... <out-folder> --ai yes|no
//          [--limit-mb 1400] [--parts-state parts.json] [--pages URL1,URL2,...] [--overwrite] [--credits ...]
//          all parts of a pack (build-pack.js --split-mb): every part has its
//          own GameBanana page; one upload zip and one description per part
//          (it links the other parts), one checklist. --limit-mb is the size
//          per upload zip, --parts-state (from build-pack.js) marks changed
//          parts and brings the pages, --pages gives the page of each part in
//          part order (empty = no page yet).
// Writes only below <out-folder>, never through links (symlinks or
// junctions); existing files are replaced only with --overwrite.
//        node cli/gb-export.js --example <out-folder>
//          builds a pack from self-made test patterns (no game data) and
//          exports it, to see what the result looks like.
// Exit 0 = written, 1 = blocked (missing license/author/AI answer, red pack), 2 = usage.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../js/core/sbpack.js');
const SH = require('../js/core/share.js');
const PT = require('../js/core/parts.js');
const C = require('./common.js');

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node cli/gb-export.js <pack.sbpack> <out-folder> --ai yes|no [--page URL] [--credits TEXT] [--submit URL] [--overwrite]\n' +
    '       node cli/gb-export.js <part1.sbpack> <part2.sbpack> ... <out-folder> --ai yes|no [--limit-mb MB] [--parts-state FILE] [--pages URL1,URL2,...] [--overwrite] [...]\n' +
    '       node cli/gb-export.js --example <out-folder> [--overwrite]');
  process.exit(2);
}

function args(argv) {
  const o = { pos: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--example') o.example = true;
    else if (a === '--overwrite') o.overwrite = true;
    else if (['--ai', '--page', '--pages', '--credits', '--submit', '--limit-mb', '--parts-state'].indexOf(a) >= 0) {
      if (i + 1 >= argv.length) usage('missing value for ' + a);
      o[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) usage('unknown option ' + a);
    else o.pos.push(a);
  }
  return o;
}

// A small pack from generated patterns: two own textures and one "scaled
// original" stand-in (kind mixed) that must not appear in the previews.
async function examplePack() {
  const { pattern, fakeHash } = require('../tests/synthetic.js');
  const it = (label, w, h, pat, cat, kind) => ({
    hash: fakeHash('example:' + label), category: cat, kind, orig: { w, h, fmt: 'DXT1' },
    variants: { x2: { rgba: pattern(pat, w * 2, h * 2, 7), w: w * 2, h: h * 2, fmt: 'BC1' },
      x4: { rgba: pattern(pat, w * 4, h * 4, 7), w: w * 4, h: h * 4, fmt: 'BC1' } },
  });
  const meta = { id: 'example.synthetic-patterns', name: 'Synthetic Patterns', version: '1.0.0', author: 'Example',
    license: 'CC0-1.0', description: 'Self-made test patterns, no game artwork.', game: 'sb',
    links: SH.linksFor('https://gamebanana.com/mods/1') };
  const items = [it('rings', 32, 32, 'rings', 'cockpit', 'manual'), it('checker', 64, 32, 'checker', 'ground', 'manual'),
    it('text', 32, 16, 'text', 'font_hud', 'manual'), it('gradient', 32, 32, 'gradient', 'menu', 'mixed')];
  return (await P.buildPack(meta, items)).blob;
}

async function main() {
  const o = args(process.argv.slice(2));
  let pack, out, share;
  if (o.example) {
    if (o.pos.length !== 1) usage();
    out = path.resolve(o.pos[0]);
    pack = await examplePack();
    share = { ai: 'no', gb: 'https://gamebanana.com/mods/1', credits: 'Example', submitUrl: '' };
  } else {
    if (o.pos.length < 2) usage();
    pack = new Blob([fs.readFileSync(o.pos[0])]);
    out = path.resolve(o.pos[o.pos.length - 1]);
    share = { ai: o.ai || '', gb: o.page || '', credits: o.credits || '', submitUrl: SH.normSubmitUrl(o.submit).url || '' };
    if (o.submit && SH.normSubmitUrl(o.submit).error) usage(SH.normSubmitUrl(o.submit).error);
    if (o.pos.length > 2 || o['limit-mb'] !== undefined || o['parts-state'] !== undefined || o.pages !== undefined) {
      if (o.page !== undefined) usage('every part has its own GameBanana page: use --pages URL1,URL2,... (in part order) instead of --page');
      await parts(o, out, share);
      return;
    }
  }
  const r = await SH.prepareGameBanana(pack, share);
  for (const w of r.warnings) console.log('warning: ' + w);
  if (!r.ok) {
    for (const e of r.errors) console.error('error: ' + e);
    process.exit(1);
  }
  const dir = await writeFolder(out, r.folder, r.files, o.overwrite);
  console.log('verdict ' + r.verdict + ', ' + r.stats.count + ' textures, ' + r.previews + ' in previews');
  console.log('written: ' + dir);
  for (const f of r.files) console.log('  ' + f.path);
  if (r.split) console.log('suggestion: split into ' + r.split.map((p) => p.id).join(', '));
}

// Writes the files below <out>/<folder>: never through links (symlinks or
// junctions), existing files only with --overwrite (nothing is written when
// one of them exists). -> the folder
async function writeFolder(out, folder, files, overwrite) {
  let dir;
  try {
    const w = C.outWriter(out);
    dir = path.join(w.root, folder);
    for (const f of files) if (w.walkTo(folder + '/' + f.path, false).st && !overwrite) throw new Error(path.join(dir, ...f.path.split('/')) + ' already exists; use --overwrite to replace it');
    for (const f of files) w.write(folder + '/' + f.path, f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer()));
  } catch (e) { console.error('error: ' + e.message); process.exit(1); }
  return dir;
}

// All parts of one pack (same checks as the studio dialog).
async function parts(o, out, share) {
  share.year = new Date().getFullYear();
  if (o['limit-mb'] !== undefined && !(Number(o['limit-mb']) >= PT.MIN_LIMIT_MB)) usage('--limit-mb must be a number of at least ' + PT.MIN_LIMIT_MB);
  const packs = o.pos.slice(0, -1).map((f) => ({ blob: new Blob([fs.readFileSync(f)]), name: path.basename(f) }));
  const changes = {};
  let removed = [], statePages = {};
  if (o['parts-state'] !== undefined) {
    let s = null;
    try { s = JSON.parse(fs.readFileSync(o['parts-state'], 'utf8')); } catch (e) { usage('--parts-state is not a parts file of the studio'); }
    if (!s || s.format !== 'sbts-parts' || !Array.isArray(s.list)) usage('--parts-state is not a parts file of the studio');
    statePages = PT.normPages(s.pages).pages;
    let sameVersion = false;
    for (const pk of packs) {
      const res = await P.validatePack(pk.blob, {});
      if (!res.manifest || res.manifest.version !== s.version) continue;
      sameVersion = true;
      const fp = await PT.fingerprint(res.entries, res.manifest);
      const rec = s.list.find((x) => x && x.id === res.manifest.id && x.fp === fp);
      if (rec) changes[PT.partNo(res.manifest.id)] = { state: String(rec.state || ''), since: String(rec.since || '') };
    }
    // the state belongs to another version: no "unchanged" and no "remove the old file" hints
    if (sameVersion && Array.isArray(s.removed)) removed = s.removed.filter(Number.isInteger);
    if (!sameVersion) console.log('note: --parts-state is from version ' + s.version + ', not from these parts; no changed/unchanged marks');
  }
  // own page per part: --pages, else the pages remembered in --parts-state
  if (o.pages !== undefined) {
    const pg = PT.normPages(String(o.pages).split(',').map((x) => x.trim()));
    if (pg.errors.length) usage('--pages: ' + pg.errors.join(' '));
    share.pages = pg.pages;
  } else share.pages = statePages;
  delete share.gb;
  const r = await PT.prepareGameBananaParts(packs, share, { limit: PT.limitBytes(o['limit-mb'] || PT.DEFAULT_LIMIT_MB), changes, removed });
  for (const w of r.warnings) console.log('warning: ' + w);
  if (!r.ok) {
    for (const e of r.errors) console.error('error: ' + e);
    process.exit(1);
  }
  const dir = await writeFolder(out, r.folder, r.files, o.overwrite);
  console.log(r.parts.length + ' parts, checks ' + r.verdicts.join(', ') + ', ' + r.previews + ' in previews');
  console.log('written: ' + dir);
  for (const f of r.files) console.log('  ' + f.path);
}

main().catch((e) => { console.error(e && e.stack ? e.stack : String(e)); process.exit(1); });
