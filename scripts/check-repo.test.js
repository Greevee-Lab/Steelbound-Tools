// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('./check-repo.js');

const f = (p, content) => ({ p, read: () => Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8') });

test('repository check catches game data, binaries, paths and secrets', () => {
  const found = check([
    f('README.md', 'fine text, remaster_dir=D:/SteelboundTextures, you@example.com'),
    f('tools/texture-studio/assets/icon.svg', '<svg></svg>'),
    f('docs/shot.png', Buffer.from([0x89, 0x50, 0x4E, 0x47, 0, 0])),
    f('pack.sbpack', Buffer.from('PK\x03\x04')),
    f('notes.txt', 'DDS \u0000\u0000'),
    f('a.js', '// C:' + '\\Users\\someone\\file'),
    f('b.md', 'token ghp_' + 'a'.repeat(36)),
    f('c.css', 'x { background: url(data:' + 'image/png;base64,AAAA) }'),
    f('d.md', 'mail me: someone' + '@' + 'realmail.test'),
    f('icons/other.svg', '<svg></svg>'),
    f('tools/x/assets/raster.svg', '<svg><image href="data:' + 'image/png;base64,AA"/></svg>'),
  ], [/forbidden-word/i]);
  const files = found.map((x) => x.split(':')[0]);
  assert.ok(!files.includes('README.md'), found.join('\n'));
  assert.ok(!files.includes('tools/texture-studio/assets/icon.svg'));
  for (const p of ['docs/shot.png', 'pack.sbpack', 'notes.txt', 'a.js', 'b.md', 'c.css', 'd.md', 'icons/other.svg', 'tools/x/assets/raster.svg']) {
    assert.ok(files.includes(p), 'expected a finding for ' + p + '\n' + found.join('\n'));
  }
  assert.ok(check([f('e.md', 'a Forbidden-Word here')], [/forbidden-word/i]).length === 1);
});

test('Map Editor: game files and pictures of them never get in (map image, ground, start points, program, image)', () => {
  const tga = Buffer.alloc(64); tga[2] = 2; // a TGA has no magic number - the file type alone must refuse it
  const names = ['tools/map-editor/cache/map07rgb.tga', 'tools/map-editor/map07.gnd', 'tools/map-editor/rstart07.rst',
    'tools/map-editor/default.xbe', 'tools/map-editor/game.iso', 'tools/map-editor/shots/own_map07_map.png', 'tools/map-editor/map07.bin'];
  const found = check(names.map((p) => f(p, tga)));
  for (const p of names) assert.ok(found.some((x) => x.startsWith(p + ':')), 'expected a finding for ' + p + '\n' + found.join('\n'));
  // the pixels of a map image as text (a cache in a .json / .js) are caught as embedded blob
  const pixels = Buffer.alloc(3000, 7).toString('base64');
  assert.ok(check([f('tools/map-editor/js/app/cache.json', '{"map07":"' + pixels + '"}')]).some((x) => /embedded blob/.test(x)));
});

test('vendor files: only in tools/<tool>/vendor/<name>/, listed with their SHA-256, may be larger', () => {
  const crypto = require('crypto');
  const big = Buffer.from('const a = 1;\n'.repeat(32 * 1024) + '// local word here\n');
  const sha = crypto.createHash('sha256').update(big).digest('hex');
  const man = JSON.stringify({ files: { 'lib.js': sha, LICENSE: crypto.createHash('sha256').update('MIT').digest('hex') } });
  const ok = check([f('tools/t/vendor/lib/vendor.json', man), f('tools/t/vendor/lib/lib.js', big), f('tools/t/vendor/lib/LICENSE', 'MIT')], [/local word/i]);
  assert.deepStrictEqual(ok, []);
  const bad = check([
    f('tools/t/vendor/lib/vendor.json', man),
    f('tools/t/vendor/lib/lib.js', Buffer.concat([big, Buffer.from('changed')])),
    f('tools/t/vendor/lib/extra.js', 'x'),
    f('tools/t/js/vendor/x.js', 'x'),
  ], []).join('\n');
  assert.match(bad, /lib\.js: vendor file differs/);
  assert.match(bad, /lib\.js: file too large/);
  assert.match(bad, /extra\.js: vendor file not listed/);
  assert.match(bad, /js\/vendor\/x\.js: vendor code only/);
});

test('base64 in blocks of short lines is caught in every file; only pinned vendor data files may hold it', () => {
  const crypto = require('crypto');
  // 200 KB of binary data that starts like a PNG, as base64 in 76-character lines
  const bin = Buffer.alloc(200 * 1024);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bin);
  for (let i = 8; i < bin.length; i++) bin[i] = (i * 2654435761) >>> 24;
  const lines = bin.toString('base64').match(/.{1,76}/g);
  const js = 'const data = `\n' + lines.join('\n') + '`;\n';
  assert.ok(check([f('tools/texture-studio/js/core/anything.js', js)]).some((x) => /embedded blob \(base64 block/.test(x)));
  // quoted and joined with + over many lines is caught as well
  const quoted = 'const d =\n' + lines.slice(0, 60).map((l) => "  '" + l + "' +").join('\n') + "\n  '';\n";
  assert.ok(check([f('docs/notes.md', quoted)]).some((x) => /embedded blob \(base64 block/.test(x)));
  // ordinary code with long words is not base64
  assert.deepStrictEqual(check([f('tools/t/js/a.js', 'const veryLongIdentifierName = 1;\nfunction anotherVeryLongName() {}\n'.repeat(200))]), []);
  // the vendor exception: pinned, listed and marked as data
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const file = Buffer.from(js);
  const man = (extra) => JSON.stringify(Object.assign({ files: { 'model.onnx.js': sha(file) } }, extra));
  const dir = 'tools/texture-studio/vendor/realesrgan/';
  assert.deepStrictEqual(check([f(dir + 'vendor.json', man({ data_files: ['model.onnx.js'] })), f(dir + 'model.onnx.js', file)]), []);
  // not marked as data, or changed (hash differs): caught
  assert.ok(check([f(dir + 'vendor.json', man({})), f(dir + 'model.onnx.js', file)]).some((x) => /embedded blob/.test(x)));
  const changed = Buffer.concat([file, Buffer.from('// x\n')]);
  const bad = check([f(dir + 'vendor.json', man({ data_files: ['model.onnx.js'] })), f(dir + 'model.onnx.js', changed)]).join('\n');
  assert.match(bad, /vendor file differs/);
  assert.match(bad, /embedded blob/);
});

test('data split up to slip past the block rule is caught by the per-file sum', () => {
  const bin = Buffer.alloc(8 * 1024);
  for (let i = 0; i < bin.length; i++) bin[i] = (i * 2654435761) >>> 24;
  const lines = bin.toString('base64').match(/.{1,76}/g);
  const caught = (name, text) => assert.ok(check([f('tools/texture-studio/js/core/' + name, text)]).some((x) => /embedded (data|blob)/.test(x)), name);
  caught('plus.js', 'let s = "";\n' + lines.map((l) => 's += "' + l + '";').join('\n') + '\n');
  caught('comment.js', lines.map((l) => "'" + l + "', // x").join('\n') + '\n');
  caught('gaps.js', lines.map((l, i) => "'" + l + "'," + (i % 25 === 24 ? '\n' : '')).join('\n') + '\n');
  caught('calls.js', lines.map((l) => 'q("' + l + '");').join('\n') + '\n');
  const nums = Array.from(bin.slice(0, 5000)).join(', ');
  caught('numbers.js', 'const d = [' + nums + '];\n');
  caught('number-lines.js', 'const d = [\n' + Array.from(bin.slice(0, 5000)).map(String).join(',\n') + '];\n');
  // hex text: one hash per line without a context counts as data, and so do
  // very many hashes with a context
  const hex = (i) => require('crypto').createHash('sha256').update('h' + i).digest('hex');
  caught('hex.js', 'let s = "";\n' + Array.from({ length: 700 }, (v, i) => 's += "' + hex(i) + '";').join('\n') + '\n');
  caught('hex-pairs.js', Array.from({ length: 700 }, (v, i) => '"' + hex(i).slice(0, 32) + '" + "' + hex(i) + '",').join('\n') + '\n');
  caught('many.json', '{' + Array.from({ length: 600 }, (v, i) => '"m' + i + '": "' + hex(i) + '"').join(',\n') + '}\n');
  // a few hundred hex hashes, short number lists and ordinary text stay fine
  const hashes = Array.from({ length: 300 }, (v, i) => '"map' + i + '": "' + require('crypto').createHash('sha256').update(String(i)).digest('hex') + '"').join(',\n');
  assert.deepStrictEqual(check([f('tools/t/tests/expected.json', '{' + hashes + '}\n')]), []);
  const floats = Array.from({ length: 900 }, (v, i) => ((i * 37) % 1000 / 1000).toFixed(6)).join(', ');
  assert.deepStrictEqual(check([f('tools/t/tests/ref.json', '{"values": [' + floats + ']}\n')]), []);
  assert.deepStrictEqual(check([f('tools/t/js/m.js', 'const m = [1, 2, 3, 4];\n'.repeat(500))]), []);
});

test('Python only in scripts/', () => {
  assert.deepStrictEqual(check([f('scripts/convert-model.py', 'import sys\n')]), []);
  assert.ok(check([f('tools/texture-studio/js/helper.py', 'import sys\n')]).some((x) => /Python files only in scripts/.test(x)));
  assert.ok(check([f('scripts/sub/x.py', 'import sys\n')]).some((x) => /Python files only in scripts/.test(x)));
});
