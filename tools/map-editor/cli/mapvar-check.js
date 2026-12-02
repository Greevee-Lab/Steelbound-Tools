#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// mapvar-check.js - checks map variant files with the editor's format core,
// the same decision as the game client's "mapvar_selftest <file>":
//
//   node tools/map-editor/cli/mapvar-check.js <file.sbmv.json> ...
//   node tools/map-editor/cli/mapvar-check.js --canonical <file>   print the canonical form
//
// Per file: "<file>: OK map N, B bases, S starts, checksum XXXXXXXXXXXXXXXX"
// or "<file>: INVALID - <reason>". Exit code 1 if a file is invalid.
'use strict';
const fs = require('fs');
const MV = require('../js/core/mapvar.js');

function main(argv) {
  const canon = argv[0] === '--canonical';
  const files = canon ? argv.slice(1) : argv;
  if (!files.length) { console.error('usage: mapvar-check.js [--canonical] <file.sbmv.json> ...'); return 2; }
  let bad = 0;
  for (const f of files) {
    let buf;
    try { buf = fs.readFileSync(f); } catch (e) { console.log(f + ': not readable'); bad++; continue; }
    const r = MV.check(new Uint8Array(buf));
    if (!r.ok) { console.log(f + ': INVALID - ' + r.error); bad++; continue; }
    if (canon) process.stdout.write(r.text);
    else console.log(f + ': OK map ' + r.variant.map + ', ' + r.variant.bases.length + ' bases, ' + r.variant.starts.length + ' starts' +
      (r.variant.buildings.length ? ', ' + r.variant.buildings.length + ' buildings' : '') + ((r.variant.objects || []).length ? ', ' + r.variant.objects.length + ' objects' : '') + ', checksum ' + r.hash64);
  }
  return bad ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main };
