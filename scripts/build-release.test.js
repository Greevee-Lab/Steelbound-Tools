// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { build } = require('./build-release.js');
const { ZipReader } = require('../tools/texture-studio/js/core/zip.js');

async function entries(r) {
  const zr = await new ZipReader(new Blob([fs.readFileSync(r.zipPath)])).open();
  return zr.entries.map((e) => e.name);
}

test('release zip: one folder, start.html, no tests or cli, every loaded file present', async () => {
  const r = await build({});
  const names = await entries(r);
  const base = 'Steelbound-Texture-Studio-' + r.version + '/';
  assert.ok(names.every((n) => n.startsWith(base)), 'all entries in one folder');
  const rel = names.map((n) => n.slice(base.length));
  for (const must of ['start.html', 'README.md', 'LICENSE', 'HOW TO START.txt', 'css/studio.css', 'js/app/app.js', 'js/core/zip.js', 'assets/icon.svg',
    'MODELS.md', 'js/core/upscale-onnx.js', 'js/app/upscale-ui.js', 'vendor/realesrgan/realesr-general-x4v3.onnx.js', 'vendor/realesrgan/LICENSE', 'vendor/realesrgan/vendor.json']) {
    assert.ok(rel.includes(must), 'contains ' + must);
  }
  assert.ok(!rel.includes('index.html'), 'no index.html');
  assert.ok(!rel.some((n) => n.startsWith('tests/') || n.startsWith('cli/')), 'no tests or cli');
  assert.ok(rel.every((n) => n === 'LICENSE' || /^vendor\/[a-z0-9-]+\/(LICENSE|vendor\.json)$/.test(n) || /\.(html|css|js|svg|md|txt)$/.test(n)), 'text files only');
  const sums = fs.readFileSync(path.join(path.dirname(r.zipPath), 'SHA256SUMS'), 'utf8');
  assert.ok(sums.split('\n').includes(r.sha256 + '  ' + r.zipName), 'SHA256SUMS lists the zip');
});

test('release zip of the Map Editor: vendor folder with three.js, its license and hashes; no tests or cli', async () => {
  const r = await build({ tool: 'map-editor' });
  const names = await entries(r);
  const base = 'Steelbound-Map-Editor-' + r.version + '/';
  assert.ok(names.every((n) => n.startsWith(base)), 'all entries in one folder');
  const rel = names.map((n) => n.slice(base.length));
  for (const must of ['start.html', 'README.md', 'LICENSE', 'HOW TO START.txt', 'css/editor.css', 'js/app/app.js', 'js/core/mapvar.js',
    'js/core/locdata.js', 'js/core/xdvdfs.js', 'assets/icon.svg', 'vendor/three/three.classic.js', 'vendor/three/LICENSE', 'vendor/three/vendor.json']) {
    assert.ok(rel.includes(must), 'contains ' + must);
  }
  assert.ok(!rel.some((n) => n.startsWith('tests/') || n.startsWith('cli/')), 'no tests or cli');
  const sums = fs.readFileSync(path.join(path.dirname(r.zipPath), 'SHA256SUMS'), 'utf8');
  assert.ok(sums.split('\n').includes(r.sha256 + '  ' + r.zipName), 'SHA256SUMS lists the zip');
});

test('release zip: reproducible (same input, same bytes)', async () => {
  for (const tool of ['texture-studio', 'map-editor']) {
    const a = await build({ tool });
    const b = await build({ tool });
    assert.strictEqual(a.sha256, b.sha256, tool);
  }
});

test('release tag must match the tool version', async () => {
  await assert.rejects(build({ tag: 'texture-studio-v0.0.0' }), /does not match/);
  const r = await build({});
  await build({ tag: 'texture-studio-v' + r.version });
  await assert.rejects(build({ tool: 'map-editor', tag: 'texture-studio-v' + r.version }), /does not match/);
  const m = await build({ tool: 'map-editor' });
  await build({ tool: 'map-editor', tag: 'map-editor-v' + m.version });
});
