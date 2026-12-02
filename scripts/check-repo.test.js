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
