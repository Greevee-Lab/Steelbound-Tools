// SPDX-License-Identifier: GPL-3.0-or-later
// synthetic.js - self-made test images and a synthetic texture dump.
// No game data: every image is a generated pattern, every hash is made up.
//
// CLI: node tests/synthetic.js <out-folder>
//   writes <out>/dump/... (Steel Battalion layout) and <out>/loc/dump/...
//   (Line of Contact layout) so the tool can be tried without the game.
'use strict';
const fs = require('fs');
const path = require('path');
const PNG = require('../js/core/png.js');

// Deterministic made-up hash (16 hex digits) from a label.
function fakeHash(label) {
  let h = 0xcbf29ce484222325n;
  for (const c of Buffer.from('synthetic:' + label)) h = ((h ^ BigInt(c)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, '0');
}

// Patterns: 'checker', 'gradient', 'rings', 'text' (blocky glyph-like marks
// with transparency), 'noise' (seeded).
function pattern(kind, w, h, seed) {
  const d = new Uint8Array(w * h * 4);
  let s = (seed || 1) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s >>> 24; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r = 0, g = 0, b = 0, a = 255;
      if (kind === 'checker') {
        const c = ((x >> 2) + (y >> 2)) & 1; r = c ? 200 : 40; g = c ? 180 : 60; b = c ? 90 : 30;
      } else if (kind === 'gradient') {
        r = Math.round(255 * x / Math.max(1, w - 1)); g = Math.round(255 * y / Math.max(1, h - 1)); b = 128;
      } else if (kind === 'rings') {
        const dx = x - w / 2, dy = y - h / 2, t = Math.sqrt(dx * dx + dy * dy);
        const c = (Math.floor(t / 3) & 1) ? 230 : 20; r = c; g = 255 - c; b = 100;
      } else if (kind === 'text') {
        const on = ((x >> 1) % 4 !== 3) && ((y >> 1) % 5 !== 4) && (((x >> 3) + (y >> 3)) % 3 !== 0);
        r = g = b = 255; a = on ? 255 : 0;
      } else {
        r = rnd(); g = rnd(); b = rnd(); a = 255;
      }
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
    }
  }
  return d;
}

const SPEC = [
  // [label, category, w, h, fmt, pattern, alpha_kind]
  ['cockpit-panel-a', 'cockpit', 64, 64, 'DXT1', 'checker', 'none'],
  ['cockpit-panel-b', 'cockpit', 128, 64, 'DXT1', 'gradient', 'none'],
  ['cockpit-gauge', 'cockpit', 32, 32, 'DXT5', 'rings', 'none'],
  ['hud-font', 'font_hud', 64, 32, 'LIN_A8R8G8B8', 'text', '1bit'],
  ['menu-frame', 'menu', 64, 64, 'DXT1', 'gradient', 'none'],
  ['ground-tile', 'ground', 32, 32, 'DXT1', 'noise', 'none'],
  ['movie-layer', 'cpu', 64, 32, 'LIN_A8R8G8B8', 'gradient', 'none'],
];

async function writeDump(dir, game) {
  fs.mkdirSync(dir, { recursive: true });
  const tex = [];
  let i = 0;
  for (const [label, cat, w, h, fmt, pat, ak] of SPEC) {
    const hash = fakeHash(game + ':' + label);
    const png = await PNG.encodePNG(pattern(pat, w, h, ++i), w, h);
    fs.writeFileSync(path.join(dir, hash + '.png'), png);
    tex.push({ hash, png: hash + '.png', file: hash + '.png', w, h, width: w, height: h, fmt, format: fmt,
      code: 0, mips: 1, alpha: ak !== 'none', alpha_kind: ak, uses: 10 + i, uploads: 1, runs: 1,
      draw2d: cat === 'font_hud' || cat === 'menu' ? 5 : 0, draw3d: cat === 'ground' ? 5 : 0,
      dark: 10, cpu: cat === 'cpu', src: 'synthetic/' + label, category: cat, cat_reason: 'src' });
  }
  // Same line layout as the client: one texture per line.
  const lines = tex.map((t, k) => JSON.stringify(t) + (k + 1 < tex.length ? ',' : ''));
  const text = '{\n"format":"sb-remaster-dump","version":1,\n"hash_algo":"synthetic",\n"textures":[\n' + lines.join('\n') + '\n]\n}\n';
  fs.writeFileSync(path.join(dir, 'index.json'), text);
  return tex;
}

async function writeSyntheticDumps(root) {
  const sb = await writeDump(path.join(root, 'dump'), 'sb');
  const loc = await writeDump(path.join(root, 'loc', 'dump'), 'loc');
  return { sb, loc };
}

module.exports = { fakeHash, pattern, SPEC, writeDump, writeSyntheticDumps };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node tests/synthetic.js <out-folder>'); process.exit(2); }
  writeSyntheticDumps(out).then((r) => {
    console.log('synthetic dump written: ' + r.sb.length + ' + ' + r.loc.length + ' textures');
  });
}
