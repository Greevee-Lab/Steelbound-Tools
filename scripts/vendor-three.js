#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// vendor-three.js - turns the official three.js ES modules into one classic
// script for the Map Editor:
//
//   node scripts/vendor-three.js <unpacked npm package folder> [--check]
//
// Why: the tools are plain web pages that players open with a double-click
// (file://). Chrome and Edge refuse ES modules from file:// (CORS), and
// three.js ships only ES modules since its CommonJS build became a stub. So
// the two module files are wrapped - unchanged in their code - into
// functions, and the module's export list becomes the global object THREE:
//
//   three.core.js    -> function body, "export { ... };" -> return { ... }
//   three.module.js  -> function body, "import { ... } from './three.core.js';"
//                       -> const { ... } = core, both export lines -> return
//
// Input: the npm package "three" in the exact version pinned below, fetched
// once with "npm pack three@<version>" and unpacked (nothing of it is run).
// The script checks the SHA-256 of the tarball's files, writes
// tools/map-editor/vendor/three/three.classic.js and LICENSE, and prints the
// SHA-256 of the output. tools/map-editor/vendor/three/vendor.json records all
// hashes; scripts/check-repo.js refuses vendor files that do not match it.
// With --check nothing is written; the output must equal the committed file.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEST = path.join(ROOT, 'tools', 'map-editor', 'vendor', 'three');
const PIN = {
  version: '0.186.1',
  files: ['package/build/three.core.js', 'package/build/three.module.js', 'package/LICENSE'],
};

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// "a, b as c" -> [['a','a'], ['b','c']]  (local name, exported name)
function names(list) {
  return list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
    if (!m) throw new Error('unexpected name in export/import list: ' + s);
    return [m[1], m[2] || m[1]];
  });
}

// Split a module into lines and pull out its top-level import/export lines.
function takeLines(src, file) {
  const lines = src.split('\n');
  const out = { body: [], imports: [], reexports: [], exports: [] };
  for (const ln of lines) {
    let m;
    if ((m = ln.match(/^import \{([^}]*)\} from '\.\/three\.core\.js';\r?$/))) out.imports.push(...names(m[1]));
    else if ((m = ln.match(/^export \{([^}]*)\} from '\.\/three\.core\.js';\r?$/))) out.reexports.push(...names(m[1]));
    else if ((m = ln.match(/^export \{([^}]*)\};\r?$/))) out.exports.push(...names(m[1]));
    else if (/^\s*(import|export)\b/.test(ln) && !/^\s*(import|export)\b\s*[:=(]/.test(ln)) throw new Error(file + ': unexpected module statement: ' + ln.slice(0, 80));
    else out.body.push(ln);
  }
  if (/\bimport\s*\(|\bimport\.meta\b/.test(out.body.join('\n'))) throw new Error(file + ': dynamic import or import.meta not supported');
  return out;
}

const objLit = (pairs) => '{ ' + pairs.map(([local, exp]) => (local === exp ? local : exp + ': ' + local)).join(', ') + ' }';

function convert(core, mod, licenseHashes) {
  const c = takeLines(core, 'three.core.js');
  const m = takeLines(mod, 'three.module.js');
  if (c.imports.length || c.reexports.length || c.exports.length === 0) throw new Error('three.core.js: unexpected layout');
  if (!m.imports.length || !m.reexports.length || !m.exports.length) throw new Error('three.module.js: unexpected layout');
  const coreNames = new Set(c.exports.map((p) => p[1]));
  for (const [n] of m.imports.concat(m.reexports)) if (!coreNames.has(n)) throw new Error('three.core.js does not export ' + n);
  const header = [
    '/* three.classic.js - three.js ' + PIN.version + ' (MIT, Copyright 2010-2026 Three.js Authors, see LICENSE)',
    ' * as one classic script with the global object THREE, made by scripts/vendor-three.js',
    ' * from the npm package three@' + PIN.version + ' (unchanged code, only the module wrapper differs):',
    ...Object.keys(licenseHashes).map((f) => ' *   ' + f + ' sha256 ' + licenseHashes[f]),
    ' */',
  ];
  return header.concat([
    '(function () {',
    "'use strict';",
    'const __core = (function () {',
    ...c.body,
    'return ' + objLit(c.exports) + ';',
    '})();',
    'const __module = (function () {',
    'const ' + objLit(m.imports.map(([imported, local]) => [local, imported])) + ' = __core;',
    ...m.body,
    'return ' + objLit(m.exports) + ';',
    '})();',
    'const THREE = {};',
    'for (const [from, to] of ' + JSON.stringify(m.reexports) + ') THREE[to] = __core[from];',
    'Object.assign(THREE, __module);',
    'globalThis.THREE = Object.freeze(THREE);',
    '})();',
    '',
  ]).join('\n');
}

function main() {
  const src = process.argv[2];
  const checkOnly = process.argv.includes('--check');
  if (!src || src.startsWith('--')) { console.error('usage: node scripts/vendor-three.js <unpacked npm package folder> [--check]'); process.exit(2); }
  const vendor = JSON.parse(fs.readFileSync(path.join(DEST, 'vendor.json'), 'utf8'));
  if (vendor.version !== PIN.version) throw new Error('vendor.json pins ' + vendor.version + ', script pins ' + PIN.version);
  const read = (rel) => fs.readFileSync(path.join(src, rel.replace(/^package\//, '')));
  const got = {};
  for (const rel of PIN.files) {
    const h = sha(read(rel));
    const want = vendor.source_files[rel];
    if (want && h !== want) throw new Error(rel + ': sha256 ' + h + ' does not match vendor.json ' + want);
    got[rel] = h;
  }
  const out = convert(read('package/build/three.core.js').toString('utf8'), read('package/build/three.module.js').toString('utf8'), got);
  const outHash = sha(Buffer.from(out, 'utf8'));
  const lic = read('package/LICENSE');
  if (checkOnly) {
    const have = fs.readFileSync(path.join(DEST, 'three.classic.js'));
    if (sha(have) !== outHash) { console.error('vendor-three: committed three.classic.js differs from the conversion'); process.exit(1); }
    console.log('vendor-three: OK, three.classic.js matches (' + outHash + ')');
    return;
  }
  fs.writeFileSync(path.join(DEST, 'three.classic.js'), out);
  fs.writeFileSync(path.join(DEST, 'LICENSE'), lic);
  console.log('vendor-three: three.classic.js ' + Buffer.byteLength(out) + ' bytes, sha256 ' + outHash);
  console.log('vendor-three: LICENSE sha256 ' + sha(lic));
  for (const rel of Object.keys(got)) console.log('vendor-three: source ' + rel + ' sha256 ' + got[rel]);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('vendor-three: ' + e.message); process.exit(1); }
}
module.exports = { convert, names };
