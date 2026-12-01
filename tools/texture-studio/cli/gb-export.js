#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// gb-export.js - "Prepare for GameBanana" on the command line: the same code
// as the studio dialog. Writes a folder with <id>-<version>.zip (the pack
// plus README and LICENSE), description_en.txt, checklist.txt and preview
// images made only from the creator's own textures. No network, no upload.
//
// usage: node cli/gb-export.js <pack.sbpack> <out-folder> --ai yes|no
//          [--page https://gamebanana.com/mods/<n>] [--credits "..."]
//          [--submit https://gamebanana.com/...]
//        node cli/gb-export.js --example <out-folder>
//          builds a pack from self-made test patterns (no game data) and
//          exports it, to see what the result looks like.
// Exit 0 = written, 1 = blocked (missing license/author/AI answer, red pack), 2 = usage.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../js/core/sbpack.js');
const SH = require('../js/core/share.js');

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node cli/gb-export.js <pack.sbpack> <out-folder> --ai yes|no [--page URL] [--credits TEXT] [--submit URL]\n' +
    '       node cli/gb-export.js --example <out-folder>');
  process.exit(2);
}

function args(argv) {
  const o = { pos: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--example') o.example = true;
    else if (['--ai', '--page', '--credits', '--submit'].indexOf(a) >= 0) {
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
    if (o.pos.length !== 2) usage();
    pack = new Blob([fs.readFileSync(o.pos[0])]);
    out = path.resolve(o.pos[1]);
    share = { ai: o.ai || '', gb: o.page || '', credits: o.credits || '', submitUrl: SH.normSubmitUrl(o.submit).url || '' };
    if (o.submit && SH.normSubmitUrl(o.submit).error) usage(SH.normSubmitUrl(o.submit).error);
  }
  const r = await SH.prepareGameBanana(pack, share);
  for (const w of r.warnings) console.log('warning: ' + w);
  if (!r.ok) {
    for (const e of r.errors) console.error('error: ' + e);
    process.exit(1);
  }
  const dir = path.join(out, r.folder);
  for (const f of r.files) {
    const p = path.join(dir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer());
    fs.writeFileSync(p, data);
  }
  console.log('verdict ' + r.verdict + ', ' + r.stats.count + ' textures, ' + r.previews + ' in previews');
  console.log('written: ' + dir);
  for (const f of r.files) console.log('  ' + f.path);
  if (r.split) console.log('suggestion: split into ' + r.split.map((p) => p.id).join(', '));
}

main().catch((e) => { console.error(e && e.stack ? e.stack : String(e)); process.exit(1); });
