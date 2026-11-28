#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// check-repo.js - keeps game data, binaries, personal paths and secrets out
// of this repository. Runs before every push (.githooks/pre-push) and by hand:
//
//   node scripts/check-repo.js              tracked + new (not ignored) files
//   node scripts/check-repo.js --ref <sha>  the tree of one commit
//
// Extra patterns (one regular expression per line, case-insensitive, # for
// comments) can be kept in an untracked file ".check-repo.local" - for names
// that must never appear in the repository but should not be listed in it.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MAX_BYTES = 300 * 1024;
const TEXT_EXT = new Set(['.md', '.txt', '.html', '.css', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.svg']);
const TEXT_NAMES = new Set(['LICENSE', '.gitignore', '.gitattributes', '.editorconfig', '.githooks/pre-push']);
// Self-made icons only, as SVG, inside a tool's assets folder.
const SVG_OK = /^tools\/[a-z0-9-]+\/assets\/[a-z0-9-]+\.svg$/;
const MAGIC = [
  ['PNG image', [0x89, 0x50, 0x4E, 0x47]], ['DDS texture', [0x44, 0x44, 0x53, 0x20]], ['ZIP/.sbpack', [0x50, 0x4B, 0x03, 0x04]],
  ['XBE executable', [0x58, 0x42, 0x45, 0x48]], ['RIFF media', [0x52, 0x49, 0x46, 0x46]], ['Bink video', [0x42, 0x49, 0x4B]],
  ['Windows executable', [0x4D, 0x5A]], ['JPEG image', [0xFF, 0xD8, 0xFF]], ['GIF image', [0x47, 0x49, 0x46, 0x38]],
];
const CONTENT_RULES = [
  ['personal path', /\b[A-Za-z]:[\\/]+(Users|Documents and Settings)[\\/]+[^\\/\s"'`]+/],
  ['personal path', /(^|[\s"'`(])\/(home|Users)\/[A-Za-z0-9._-]+\//],
  ['network path', /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9.$_-]+/],
  ['secret token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/],
  ['secret token', /\bgithub_pat_[A-Za-z0-9_]{30,}/],
  ['secret token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['webhook url', /discord(app)?\.com\/api\/webhooks\/\d+/i],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['embedded image', /data:image\/[a-z+]+;base64,/i],
  ['embedded blob', /[A-Za-z0-9+/]{2000,}={0,2}/],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const EMAIL_OK = /@(example\.(com|org|net)|users\.noreply\.github\.com)$/i;

function git(args, opts) { return execFileSync('git', args, Object.assign({ cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }, opts || {})); }

function listFiles(ref) {
  if (ref) {
    return git(['ls-tree', '-r', '-z', '--name-only', ref]).toString('utf8').split('\0').filter(Boolean)
      .map((p) => ({ p, read: () => git(['show', ref + ':' + p]) }));
  }
  const tracked = git(['ls-files', '-z']).toString('utf8').split('\0');
  const extra = git(['ls-files', '-z', '-o', '--exclude-standard']).toString('utf8').split('\0');
  return Array.from(new Set(tracked.concat(extra))).filter(Boolean)
    .filter((p) => fs.existsSync(path.join(ROOT, p)))
    .map((p) => ({ p, read: () => fs.readFileSync(path.join(ROOT, p)) }));
}

function localPatterns() {
  const f = path.join(ROOT, '.check-repo.local');
  if (!fs.existsSync(f)) return null;
  return fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => { try { return new RegExp(l, 'i'); } catch (e) { console.error('check-repo: bad pattern in .check-repo.local: ' + l); return null; } })
    .filter(Boolean);
}

function check(files, local) {
  const out = [];
  const add = (p, why, line) => out.push(p + (line ? ':' + line : '') + ': ' + why);
  for (const { p, read } of files) {
    const ext = path.extname(p).toLowerCase();
    const base = path.basename(p);
    if (!TEXT_EXT.has(ext) && !TEXT_NAMES.has(p) && !TEXT_NAMES.has(base)) { add(p, 'file type not allowed (only source code and text; no images, textures, packs, archives or executables)'); continue; }
    if (ext === '.svg' && !SVG_OK.test(p)) add(p, 'SVG allowed only as self-made icon in tools/<tool>/assets/');
    const buf = read();
    if (buf.length > MAX_BYTES) add(p, 'file too large (' + buf.length + ' bytes, limit ' + MAX_BYTES + ')');
    for (const [name, sig] of MAGIC) if (sig.every((b, i) => buf[i] === b)) add(p, 'binary content: ' + name);
    if (buf.includes(0)) { add(p, 'binary content (NUL bytes)'); continue; }
    const text = buf.toString('utf8');
    if (ext === '.svg' && /<image\b|xlink:href\s*=\s*["']data:|href\s*=\s*["']data:/i.test(text)) add(p, 'SVG with embedded raster image');
    const lines = text.split(/\r?\n/);
    lines.forEach((ln, i) => {
      for (const [why, re] of CONTENT_RULES) if (re.test(ln)) add(p, why, i + 1);
      for (const m of ln.match(EMAIL) || []) if (!EMAIL_OK.test(m) && p !== 'LICENSE') add(p, 'e-mail address ' + m, i + 1);
      for (const re of local || []) if (re.test(ln)) add(p, 'local pattern /' + re.source + '/', i + 1);
    });
  }
  return out;
}

function main() {
  const i = process.argv.indexOf('--ref');
  const ref = i > 0 ? process.argv[i + 1] : null;
  const files = listFiles(ref);
  const local = localPatterns();
  const found = check(files, local);
  const what = ref ? 'commit ' + ref.slice(0, 12) : 'working tree';
  if (found.length) {
    console.error('check-repo: ' + found.length + ' finding(s) in ' + what + ':');
    for (const f of found) console.error('  ' + f);
    process.exit(1);
  }
  console.log('check-repo: OK, ' + files.length + ' files in ' + what + (local ? ', ' + local.length + ' local patterns' : ', no .check-repo.local'));
}

if (require.main === module) main();
module.exports = { check };
