#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// build-release.js - builds the player download of the Texture Studio:
//
//   out/release/Steelbound-Texture-Studio-<version>.zip
//   out/release/SHA256SUMS
//
// The zip holds one folder "Steelbound-Texture-Studio-<version>/" with
// start.html, css/, js/, assets/, README.md, LICENSE and "HOW TO START.txt" -
// no tests, no command line tools, nothing else. Only text files from an
// allow-list are packed, so the download can never carry game data.
// The version comes from TOOL_VERSION in js/core/sbpack.js and must match
// package.json.
//
//   node scripts/build-release.js                       build
//   node scripts/build-release.js --tag texture-studio-v0.2.0   build, and fail
//                                                       unless the tag matches the version
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const STUDIO = path.join(ROOT, 'tools', 'texture-studio');
const OUT = path.join(ROOT, 'out', 'release');
const INCLUDE_DIRS = ['css', 'js', 'assets'];
const INCLUDE_FILES = ['start.html', 'README.md'];
const ALLOWED_EXT = new Set(['.html', '.css', '.js', '.svg', '.md', '.txt']);

const HOW_TO_START = [
  'Steelbound Texture Studio',
  '',
  '1. Double-click start.html - it opens in your browser (current Chrome or Edge).',
  '2. Press "Open your game image" and pick your own Steel Battalion or',
  '   Line of Contact disc image (or an unpacked game folder).',
  '3. The full guide is in README.md in this folder.',
  '',
  'Nothing to install. The studio works offline, has no network access and',
  'uploads nothing. It contains no game data; it only reads your own game.',
  '',
  'License: GPL-3.0-or-later (see LICENSE).',
  '',
].join('\r\n');

function toolVersion() {
  const src = fs.readFileSync(path.join(STUDIO, 'js', 'core', 'sbpack.js'), 'utf8');
  const m = src.match(/const TOOL_VERSION = '([^']+)'/);
  if (!m) throw new Error('TOOL_VERSION not found in js/core/sbpack.js');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  if (pkg.version !== m[1]) throw new Error('version mismatch: sbpack.js TOOL_VERSION ' + m[1] + ', package.json ' + pkg.version);
  return m[1];
}

function walk(dir, rel) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// Relative paths (studio folder) of every file that goes into the download.
function collect() {
  const files = INCLUDE_FILES.slice();
  for (const d of INCLUDE_DIRS) files.push(...walk(path.join(STUDIO, d), d));
  for (const f of files) {
    if (!ALLOWED_EXT.has(path.extname(f).toLowerCase())) throw new Error('file type not allowed in the download: ' + f);
  }
  return files.sort();
}

// Every local script/stylesheet/icon that start.html loads must be in the download.
function checkReferences(files) {
  const html = fs.readFileSync(path.join(STUDIO, 'start.html'), 'utf8');
  const have = new Set(files);
  const missing = [];
  for (const m of html.matchAll(/\s(?:src|href)="([^"#?]+)"/g)) {
    const ref = m[1];
    if (/^[a-z]+:/i.test(ref) || ref.startsWith('//')) continue; // external links (only in text)
    if (!have.has(ref)) missing.push(ref);
  }
  if (missing.length) throw new Error('start.html loads files that are not in the download: ' + missing.join(', '));
}

async function build(opts) {
  const version = toolVersion();
  if (opts.tag && opts.tag !== 'texture-studio-v' + version && opts.tag !== 'v' + version) {
    throw new Error('tag ' + opts.tag + ' does not match the studio version ' + version + ' (expected texture-studio-v' + version + ')');
  }
  const files = collect();
  checkReferences(files);
  const { ZipWriter } = require(path.join(STUDIO, 'js', 'core', 'zip.js'));
  const base = 'Steelbound-Texture-Studio-' + version;
  const zw = new ZipWriter();
  const entries = [];
  const add = async (name, data) => { await zw.add(base + '/' + name, data, 8); entries.push(name); };
  for (const f of files) await add(f, new Uint8Array(fs.readFileSync(path.join(STUDIO, f))));
  await add('LICENSE', new Uint8Array(fs.readFileSync(path.join(ROOT, 'LICENSE'))));
  await add('HOW TO START.txt', new Uint8Array(Buffer.from(HOW_TO_START, 'utf8')));
  const zip = Buffer.from(await zw.finish().arrayBuffer());
  fs.mkdirSync(OUT, { recursive: true });
  const zipName = base + '.zip';
  fs.writeFileSync(path.join(OUT, zipName), zip);
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  fs.writeFileSync(path.join(OUT, 'SHA256SUMS'), sha + '  ' + zipName + '\n');
  return { version, zipName, zipPath: path.join(OUT, zipName), size: zip.length, sha256: sha, entries };
}

async function main() {
  const i = process.argv.indexOf('--tag');
  const tag = i > 0 ? process.argv[i + 1] : null;
  const r = await build({ tag });
  console.log('build-release: ' + r.zipName + ' (' + r.entries.length + ' files, ' + r.size + ' bytes)');
  console.log('build-release: sha256 ' + r.sha256);
  console.log('build-release: written to out/release/');
}

if (require.main === module) main().catch((e) => { console.error('build-release: ' + e.message); process.exit(1); });
module.exports = { build, collect, toolVersion };
