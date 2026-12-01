#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// run-client.js - runs the game client's file check ("mapvar_selftest <file>",
// built from the Steelbound repository) on every conformance case and compares
// its decision with the editor's format core.
//
//   node tests/conformance/run-client.js <path to mapvar_selftest(.exe)> [--record] [--fuzz N]
//
// --record writes the client's decisions to expected.json (the conformance
// unit test checks the editor against that file without the client).
// --fuzz N adds N mutated copies of the valid cases (fixed seed: byte flips,
// insertions, deletions, digit and quote changes) - compared live only.
// Exit code 1 on any difference.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { cases } = require('./cases.js');
const MV = require('../../js/core/mapvar.js');

const EXPECTED = path.join(__dirname, 'expected.json');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function jsDecision(bytes) {
  const r = MV.check(new Uint8Array(bytes));
  return r.ok ? 'OK ' + r.hash64 : 'INVALID';
}

function clientDecisions(exe, list) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbme-conformance-'));
  try {
    for (const c of list) fs.writeFileSync(path.join(dir, c.name + '.sbmv.json'), c.bytes);
    let out = '';
    for (let k = 0; k < list.length; k += 200) { // command line length limit
      try {
        out += execFileSync(exe, list.slice(k, k + 200).map((c) => c.name + '.sbmv.json'), { cwd: dir, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).toString('latin1');
      } catch (e) {
        if (e.status !== 1 || !e.stdout) throw e; // 1 = some files invalid (expected)
        out += e.stdout.toString('latin1');
      }
    }
    const res = new Map();
    for (const line of out.split(/\r?\n/)) {
      const i = line.indexOf('.sbmv.json: ');
      if (i < 0) continue;
      const rest = line.slice(i + 12);
      const h = rest.match(/([0-9A-F]{16})\s*$/);
      res.set(line.slice(0, i), rest.startsWith('OK') && h ? 'OK ' + h[1] : 'INVALID');
    }
    return res;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Deterministic mutations of the valid cases (xorshift32, fixed seed)
function fuzzCases(base, n) {
  let x = 0x9e3779b9;
  const rnd = (m) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % m; };
  const pool = base.filter((c) => MV.check(new Uint8Array(c.bytes)).ok);
  const special = Buffer.from([...Buffer.from('0123456789-.e,:{}[] u"', 'latin1'), 0x5c, 0x0a, 0xe9, 0x00, 0xff]);
  const out = [];
  for (let i = 0; i < n; i++) {
    const src = pool[rnd(pool.length)].bytes;
    const b = Array.from(src);
    const k = 1 + rnd(3);
    for (let j = 0; j < k && b.length; j++) {
      const at = rnd(b.length);
      const op = rnd(4);
      if (op === 0) b[at] = special[rnd(special.length)];
      else if (op === 1) b.splice(at, 0, special[rnd(special.length)]);
      else if (op === 2) b.splice(at, 1);
      else b[at] = rnd(256);
    }
    out.push({ name: 'fuzz_' + String(i).padStart(5, '0'), bytes: Buffer.from(b) });
  }
  return out;
}

function main() {
  const exe = process.argv[2];
  if (!exe || exe.startsWith('--')) { console.error('usage: node tests/conformance/run-client.js <mapvar_selftest.exe> [--record] [--fuzz N]'); return 2; }
  const fz = process.argv.indexOf('--fuzz');
  const base = cases();
  const list = fz > 0 ? base.concat(fuzzCases(base, Number(process.argv[fz + 1]) || 1000)) : base;
  const client = clientDecisions(path.resolve(exe), list);
  let same = 0;
  const diff = [];
  const record = { note: 'Decisions of the Steelbound client core (mapvar_selftest <file>) for tests/conformance/cases.js; recorded by run-client.js --record.', cases: {} };
  for (const c of list) {
    const cd = client.get(c.name);
    const jd = jsDecision(c.bytes);
    if (!cd) diff.push(c.name + ': no answer from the client');
    else if (cd === jd) same++;
    else diff.push(c.name + ': client ' + cd + ', editor ' + jd);
    if (!c.name.startsWith('fuzz_')) record.cases[c.name] = { input_sha256: sha(c.bytes), client: cd || null };
  }
  const ok = list.length - diff.length;
  console.log('conformance: ' + list.length + ' cases, ' + same + ' same decision and checksum (' + (100 * same / list.length).toFixed(1) + ' %), ' +
    list.filter((c) => (client.get(c.name) || '').startsWith('OK')).length + ' valid');
  for (const d of diff) console.log('  DIFF ' + d);
  if (process.argv.includes('--record')) {
    if (fz > 0) { console.error('conformance: --record without --fuzz'); return 1; }
    if (diff.length) { console.error('conformance: not recording while client and editor differ'); return 1; }
    fs.writeFileSync(EXPECTED, JSON.stringify(record, null, 1) + '\n');
    console.log('conformance: wrote ' + path.relative(process.cwd(), EXPECTED));
  }
  return ok === list.length ? 0 : 1;
}

if (require.main === module) process.exitCode = main();
module.exports = { clientDecisions, jsDecision, fuzzCases };
