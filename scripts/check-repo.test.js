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
