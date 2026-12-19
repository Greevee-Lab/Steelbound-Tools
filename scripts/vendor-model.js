#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// vendor-model.js - puts the upscale model that comes with the Texture Studio
// into tools/texture-studio/vendor/realesrgan/:
//
//   node scripts/vendor-model.js <realesr-general-x4v3.onnx> <LICENSE of Real-ESRGAN> [--check]
//
// The .onnx comes from scripts/convert-realesr-general-x4v3.py (official
// weights, see tools/texture-studio/MODELS.md); its SHA-256 is pinned below.
// The studio is opened from file://, where a page cannot read files next to
// it, so the model is stored as a classic script: base64 text in lines of 76
// characters (like e-mail attachments), assigned to SBTS_MODELS[<key>]. The
// studio checks the SHA-256 of the decoded bytes before it uses them.
// vendor.json records the hashes; scripts/check-repo.js and the release build
// refuse vendor files that do not match. --check writes nothing and fails
// when the committed files differ.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEST = path.join(ROOT, 'tools', 'texture-studio', 'vendor', 'realesrgan');
const PIN = {
  key: 'realesr-general-x4v3',
  onnxSha256: '8c666804b75134fa293d0833c31dd5801ab271ddbc6ba651c20207fcedbb3a80',
  licenseSha256: '4a699ec4863d96a91fc265948a0c90033f7e8735d515524dcf3444736406e0c2',
  weights: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth',
  weightsSha256: '8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292',
  licenseUrl: 'https://github.com/xinntao/Real-ESRGAN/blob/v0.2.5.0/LICENSE',
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function script(onnx) {
  const b64 = Buffer.from(onnx).toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return [
    '/* ' + PIN.key + '.onnx - Real-ESRGAN "realesr-general-x4v3" (BSD-3-Clause, Copyright (c) 2021, Xintao Wang, see LICENSE)',
    ' * converted from the official weights ' + PIN.weights,
    ' * (sha256 ' + PIN.weightsSha256 + ') by scripts/convert-realesr-general-x4v3.py,',
    ' * stored as base64 by scripts/vendor-model.js. Decoded: ' + onnx.length + ' bytes, sha256 ' + PIN.onnxSha256 + '.',
    ' * Data only: the studio decodes it and checks the SHA-256 before it reads the model. */',
    '(globalThis.SBTS_MODELS = globalThis.SBTS_MODELS || {})[' + JSON.stringify(PIN.key) + '] = `',
    ...lines,
    '`;',
    '',
  ].join('\n');
}

function main() {
  const [onnxPath, licPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const checkOnly = process.argv.includes('--check');
  if (!onnxPath || !licPath) { console.error('usage: node scripts/vendor-model.js <model.onnx> <LICENSE> [--check]'); process.exit(2); }
  const onnx = fs.readFileSync(onnxPath), lic = fs.readFileSync(licPath);
  if (sha(onnx) !== PIN.onnxSha256) throw new Error('model sha256 ' + sha(onnx) + ' is not the pinned ' + PIN.onnxSha256);
  if (sha(lic) !== PIN.licenseSha256) throw new Error('LICENSE sha256 ' + sha(lic) + ' is not the pinned ' + PIN.licenseSha256);
  const js = Buffer.from(script(onnx), 'utf8');
  const name = PIN.key + '.onnx.js';
  const vendor = {
    name: 'Real-ESRGAN realesr-general-x4v3 (upscale model)',
    version: 'v0.2.5.0',
    license: 'BSD-3-Clause',
    source: { weights: PIN.weights, weights_sha256: PIN.weightsSha256, license: PIN.licenseUrl, onnx_sha256: PIN.onnxSha256 },
    made_by: 'scripts/convert-realesr-general-x4v3.py, scripts/vendor-model.js',
    files: { [name]: sha(js), LICENSE: sha(lic) },
    // the model is data (base64 text): scripts/check-repo.js allows the base64
    // block only in these pinned files
    data_files: [name],
  };
  const vj = JSON.stringify(vendor, null, 2) + '\n';
  if (checkOnly) {
    const have = (f) => fs.readFileSync(path.join(DEST, f));
    if (sha(have(name)) !== sha(js) || sha(have('LICENSE')) !== sha(lic) || have('vendor.json').toString('utf8') !== vj) {
      console.error('vendor-model: committed files differ'); process.exit(1);
    }
    console.log('vendor-model: OK (' + name + ' sha256 ' + sha(js) + ')');
    return;
  }
  fs.mkdirSync(DEST, { recursive: true });
  fs.writeFileSync(path.join(DEST, name), js);
  fs.writeFileSync(path.join(DEST, 'LICENSE'), lic);
  fs.writeFileSync(path.join(DEST, 'vendor.json'), vj);
  console.log('vendor-model: ' + name + ' ' + js.length + ' bytes, sha256 ' + sha(js));
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('vendor-model: ' + e.message); process.exit(1); }
}
module.exports = { script, PIN };
