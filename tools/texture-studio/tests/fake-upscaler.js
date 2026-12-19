#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// fake-upscaler.js - stands in for an external upscaler in the tests: reads
// every PNG of a folder (sub folders too), scales it with nearest neighbour,
// DROPS the transparency (like many upscalers) and writes "<name>_x4_out.png"
// into another folder with the same sub folders.
//
//   node tests/fake-upscaler.js <in-folder> <out-folder> [--factor 4] [--extras]
//
// --extras adds the trouble cases the import must report: the first texture
// at 3x instead (resized to the 4x slot), a copy with another shape and a
// file without a texture hash.
'use strict';
const fs = require('fs');
const path = require('path');
const PNG = require('../js/core/png.js');
const SC = require('../js/core/scale.js');

function walk(dir, rel, out) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + d.name : d.name;
    if (d.isDirectory()) walk(path.join(dir, d.name), r, out);
    else if (/\.png$/i.test(d.name)) out.push(r);
  }
  return out;
}
function opaque(d) { const o = new Uint8Array(d); for (let i = 3; i < o.length; i += 4) o[i] = 255; return o; }

async function upscaleFolder(inDir, outDir, opts) {
  const o = Object.assign({ factor: 4, extras: false }, opts || {});
  const files = walk(inDir, '', []).sort();
  const written = [];
  const put = async (rel, rgba, w, h) => {
    const p = path.join(outDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, await PNG.encodePNG(rgba, w, h));
    written.push(rel);
  };
  let first = true;
  for (const rel of files) {
    const img = await PNG.decodePNG(new Uint8Array(fs.readFileSync(path.join(inDir, ...rel.split('/')))));
    const isMask = /\.alpha\.png$/i.test(rel);
    const f = o.extras && first && !isMask ? 3 : o.factor;
    if (!isMask) first = false;
    const stem = rel.replace(/\.png$/i, '');
    await put(stem + '_x' + f + '_out.png', opaque(SC.nearest(img.data, img.w, img.h, img.w * f, img.h * f)), img.w * f, img.h * f);
    if (o.extras && !isMask && f === o.factor && !written.some((x) => /_crop/.test(x))) {
      await put(stem + '_crop.png', opaque(SC.nearest(img.data, img.w, img.h, img.w * f + 7, img.h * f)), img.w * f + 7, img.h * f);
    }
  }
  if (o.extras) await put('holiday-photo.png', opaque(new Uint8Array(8 * 8 * 4).fill(200)), 8, 8);
  return written;
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const pos = a.filter((x, i) => !x.startsWith('--') && a[i - 1] !== '--factor');
  if (pos.length !== 2) { console.error('usage: node tests/fake-upscaler.js <in-folder> <out-folder> [--factor 4] [--extras]'); process.exit(2); }
  const fi = a.indexOf('--factor');
  upscaleFolder(pos[0], pos[1], { factor: fi >= 0 ? Number(a[fi + 1]) : 4, extras: a.indexOf('--extras') >= 0 })
    .then((w) => console.log('wrote ' + w.length + ' files'), (e) => { console.error(e.stack || e); process.exit(1); });
}
module.exports = { upscaleFolder };
