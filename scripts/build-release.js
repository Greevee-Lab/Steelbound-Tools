#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// build-release.js - builds the player download of a tool:
//
//   out/release/Steelbound-Texture-Studio-<version>.zip   (default)
//   out/release/Steelbound-Map-Editor-<version>.zip       (--tool map-editor)
//   out/release/SHA256SUMS                                 (one line per zip)
//
// The zip holds one folder "Steelbound-<Tool>-<version>/" with start.html,
// css/, js/, assets/, vendor/ (Texture Studio: the built-in upscale model and
// MODELS.md; Map Editor: three.js), each vendor folder with its license,
// README.md, LICENSE and "HOW TO START.txt" - no tests, no command line tools,
// nothing else. Only text files from an allow-list are packed, so the download
// can never carry game data; vendor files must match the SHA-256 in their
// vendor.json. Texture Studio: the version comes from TOOL_VERSION in
// js/core/sbpack.js and must match package.json. Map Editor: EDITOR_VERSION in
// js/app/app.js.
//
//   node scripts/build-release.js [--tool map-editor]           build
//   node scripts/build-release.js --tag texture-studio-v0.4.1   build, and fail
//   node scripts/build-release.js --tool map-editor --tag map-editor-v0.2.0
//                                                       unless the tag matches the version
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'release');
const INCLUDE_FILES = ['start.html', 'README.md'];
const ALLOWED_EXT = new Set(['.html', '.css', '.js', '.svg', '.md', '.txt']);

const HOW_TO_START_STUDIO = [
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
  'License: GPL-3.0-or-later (see LICENSE). The built-in upscale model',
  'Real-ESRGAN realesr-general-x4v3 is BSD-3-Clause licensed (see',
  'vendor/realesrgan/LICENSE and MODELS.md).',
  '',
].join('\r\n');

const HOW_TO_START_EDITOR = [
  'Steelbound Map Editor',
  '',
  '1. Double-click start.html - it opens in your browser (current Chrome or Edge).',
  '2. Press "Open game image" and pick your own Line of Contact disc image',
  '   (or an unpacked game folder).',
  '3. The full guide is in README.md in this folder.',
  '',
  'Nothing to install. The editor works offline, has no network access and',
  'uploads nothing. It contains no game data; it only reads your own game.',
  '',
  'License: GPL-3.0-or-later (see LICENSE). The 3D preview uses three.js',
  '(MIT license, see vendor/three/LICENSE).',
  '',
].join('\r\n');

const TOOLS = {
  'texture-studio': {
    dir: path.join(ROOT, 'tools', 'texture-studio'), zip: 'Steelbound-Texture-Studio', dirs: ['css', 'js', 'assets', 'vendor'], extra: ['MODELS.md'], howTo: HOW_TO_START_STUDIO,
    version() {
      const src = fs.readFileSync(path.join(this.dir, 'js', 'core', 'sbpack.js'), 'utf8');
      const m = src.match(/const TOOL_VERSION = '([^']+)'/);
      if (!m) throw new Error('TOOL_VERSION not found in js/core/sbpack.js');
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      if (pkg.version !== m[1]) throw new Error('version mismatch: sbpack.js TOOL_VERSION ' + m[1] + ', package.json ' + pkg.version);
      return m[1];
    },
  },
  'map-editor': {
    dir: path.join(ROOT, 'tools', 'map-editor'), zip: 'Steelbound-Map-Editor', dirs: ['css', 'js', 'assets', 'vendor'], howTo: HOW_TO_START_EDITOR,
    version() {
      const src = fs.readFileSync(path.join(this.dir, 'js', 'app', 'app.js'), 'utf8');
      const m = src.match(/const EDITOR_VERSION = '([^']+)'/);
      if (!m) throw new Error('EDITOR_VERSION not found in js/app/app.js');
      return m[1];
    },
  },
};
const toolOf = (name) => { const t = TOOLS[name || 'texture-studio']; if (!t) throw new Error('unknown tool ' + name); return t; };
function toolVersion(name) { return toolOf(name).version(); }

function walk(dir, rel) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// Vendor files (vendor/<name>/...) must be listed in vendor.json with the same SHA-256.
function checkVendor(dir, files) {
  const groups = new Map();
  for (const f of files) {
    const m = f.match(/^vendor\/([a-z0-9-]+)\/(.+)$/);
    if (!m) continue;
    if (!groups.has(m[1])) groups.set(m[1], []);
    groups.get(m[1]).push(m[2]);
  }
  for (const [name, list] of groups) {
    const man = JSON.parse(fs.readFileSync(path.join(dir, 'vendor', name, 'vendor.json'), 'utf8'));
    for (const f of list) {
      if (f === 'vendor.json' || f === 'README.md') continue;
      const want = man.files && man.files[f];
      const have = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'vendor', name, f))).digest('hex');
      if (!want || want !== have) throw new Error('vendor/' + name + '/' + f + ' does not match vendor.json');
    }
  }
}

// Relative paths (tool folder) of every file that goes into the download.
function collect(name) {
  const t = toolOf(name);
  const files = INCLUDE_FILES.concat(t.extra || []);
  for (const d of t.dirs) files.push(...walk(path.join(t.dir, d), d));
  for (const f of files) {
    const vendorMeta = /^vendor\/[a-z0-9-]+\/(LICENSE|vendor\.json)$/.test(f);
    if (!vendorMeta && !ALLOWED_EXT.has(path.extname(f).toLowerCase())) throw new Error('file type not allowed in the download: ' + f);
  }
  checkVendor(t.dir, files);
  return files.sort();
}

// Every local script/stylesheet/icon that start.html loads must be in the download.
function checkReferences(dir, files) {
  const html = fs.readFileSync(path.join(dir, 'start.html'), 'utf8');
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
  const name = opts.tool || 'texture-studio';
  const t = toolOf(name);
  const version = t.version();
  const okTag = name === 'texture-studio' ? [name + '-v' + version, 'v' + version] : [name + '-v' + version];
  if (opts.tag && !okTag.includes(opts.tag)) {
    throw new Error('tag ' + opts.tag + ' does not match the ' + name + ' version ' + version + ' (expected ' + okTag[0] + ')');
  }
  const files = collect(name);
  checkReferences(t.dir, files);
  const { ZipWriter } = require(path.join(ROOT, 'tools', 'texture-studio', 'js', 'core', 'zip.js'));
  const base = t.zip + '-' + version;
  const zw = new ZipWriter();
  const entries = [];
  const add = async (name, data) => { await zw.add(base + '/' + name, data, 8); entries.push(name); };
  for (const f of files) await add(f, new Uint8Array(fs.readFileSync(path.join(t.dir, f))));
  await add('LICENSE', new Uint8Array(fs.readFileSync(path.join(ROOT, 'LICENSE'))));
  await add('HOW TO START.txt', new Uint8Array(Buffer.from(t.howTo, 'utf8')));
  const zip = Buffer.from(await zw.finish().arrayBuffer());
  fs.mkdirSync(OUT, { recursive: true });
  const zipName = base + '.zip';
  fs.writeFileSync(path.join(OUT, zipName), zip);
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  // SHA256SUMS: one line per tool zip in out/release (other versions of this tool are dropped)
  const sumsPath = path.join(OUT, 'SHA256SUMS');
  const keep = fs.existsSync(sumsPath) ? fs.readFileSync(sumsPath, 'utf8').split('\n').filter((l) => l && !l.includes('  ' + t.zip + '-')) : [];
  fs.writeFileSync(sumsPath, keep.concat([sha + '  ' + zipName]).sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n') + '\n');
  return { version, zipName, zipPath: path.join(OUT, zipName), size: zip.length, sha256: sha, entries };
}

async function main() {
  const i = process.argv.indexOf('--tag');
  const tag = i > 0 ? process.argv[i + 1] : null;
  const k = process.argv.indexOf('--tool');
  const tool = k > 0 ? process.argv[k + 1] : 'texture-studio';
  const r = await build({ tag, tool });
  console.log('build-release: ' + r.zipName + ' (' + r.entries.length + ' files, ' + r.size + ' bytes)');
  console.log('build-release: sha256 ' + r.sha256);
  console.log('build-release: written to out/release/');
}

if (require.main === module) main().catch((e) => { console.error('build-release: ' + e.message); process.exit(1); });
module.exports = { build, collect, toolVersion, TOOLS };
