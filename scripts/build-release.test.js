// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { build } = require('./build-release.js');
const { ZipReader } = require('../tools/texture-studio/js/core/zip.js');

test('release zip: one folder, start.html, no tests or cli, every loaded file present', async () => {
  const r = await build({});
  const blob = new Blob([fs.readFileSync(r.zipPath)]);
  const zr = await new ZipReader(blob).open();
  const names = zr.entries.map((e) => e.name);
  const base = 'Steelbound-Texture-Studio-' + r.version + '/';
  assert.ok(names.every((n) => n.startsWith(base)), 'all entries in one folder');
  const rel = names.map((n) => n.slice(base.length));
  for (const must of ['start.html', 'README.md', 'LICENSE', 'HOW TO START.txt', 'css/studio.css', 'js/app/app.js', 'js/core/zip.js', 'assets/icon.svg']) {
    assert.ok(rel.includes(must), 'contains ' + must);
  }
  assert.ok(!rel.includes('index.html'), 'no index.html');
  assert.ok(!rel.some((n) => n.startsWith('tests/') || n.startsWith('cli/')), 'no tests or cli');
  assert.ok(rel.every((n) => n === 'LICENSE' || /\.(html|css|js|svg|md|txt)$/.test(n)), 'text files only');
  const sums = fs.readFileSync(path.join(path.dirname(r.zipPath), 'SHA256SUMS'), 'utf8');
  assert.strictEqual(sums, r.sha256 + '  ' + r.zipName + '\n');
});

test('release zip: reproducible (same input, same bytes)', async () => {
  const a = await build({});
  const b = await build({});
  assert.strictEqual(a.sha256, b.sha256);
});

test('release tag must match the studio version', async () => {
  await assert.rejects(build({ tag: 'texture-studio-v0.0.0' }), /does not match/);
  const r = await build({});
  await build({ tag: 'texture-studio-v' + r.version });
});
