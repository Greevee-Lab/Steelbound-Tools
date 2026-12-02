// SPDX-License-Identifier: GPL-3.0-or-later
// mapvar.js - the "steelbound-map-variant" format (versions 1 and 2): read,
// check, clean, write the canonical form, checksum. Same decisions as the game
// client's core (Steelbound, harness/src/mapvar.c, checked with
// "mapvar_selftest <file>"); the conformance tests compare both on a set of
// self-made files.
//
// Rules of the format: a file holds only your own data - positions, settings,
// your own texts - and references to your own copy of the game ("map 10",
// "base 3"). No game data, no copies: only changes against the original.
// Texts are cleaned when reading and writing (no local paths, no e-mail
// addresses, no control characters); the canonical form is always the
// cleaned one. Unknown keys are refused, so a file has the same effect
// everywhere.
//
// Works on the raw bytes (UTF-8) like the client: keys are compared as
// written, numbers are read as decimal text into whole centimetres and
// hundredths of a degree (no floating point), the JSON reader has the same
// limits (64 KB, 4096 values, 12 levels).
(function () {
  'use strict';

  const FORMAT_ID = 'steelbound-map-variant';
  const FORMAT_VERSION = 3;      // highest version this core reads
  const FORMAT_VERSION_BASE = 1; // a new variant; 2 only with single buildings, 3 only with other objects
  const MAX_FILE = 64 * 1024;
  const MAX_BASES = 16;
  const MAX_STARTS = 10;
  const MAX_BUILDINGS = 64;          // single building changes (format_version 2)
  const BUILDING_INDEX_MAX = 4095;   // index in the map's object table
  const BUILDING_TYPES = [940, 942, 944, 946]; // buildings of a base (0x3AC, 0x3AE, 0x3B0, 0x3B2)
  const MAX_OBJECTS = 64;            // other map objects (scenery, obstacles; format_version 3)
  const TYPE_BASE = 0x3a8, TYPE_START = 0x4a0;
  // A type an "objects" entry may have: anything but a base, a building of a base, a Battle Royal start point and
  // the end marker. Whether the object can move in the game (flags 0) is checked where it is applied.
  const isMovableObjectType = (t) => Number.isInteger(t) && t >= 0 && t <= 0xfffe && t !== TYPE_BASE && t !== TYPE_START && BUILDING_TYPES.indexOf(t) < 0;
  const NAME_CAP = 64, AUTHOR_CAP = 48, LICENSE_CAP = 48, DESC_CAP = 512;
  const LOC_MAPS = 27;
  const MODE = { conquest: 1, battle_royal: 2, capture_the_container: 4 };
  const MODE_ALL = 7;
  const MODE_NAMES = ['conquest', 'battle_royal', 'capture_the_container'];
  const SET = { POS: 1, YAW: 2, SIDE: 4, STRENGTH: 8, Y: 16 };
  const STRENGTH_INVULN = 999;
  const SIDE_NEUTRAL = 2;
  const XZ_MIN = 0, XZ_MAX = 1400000, Y_MIN = -100000, Y_MAX = 1000000;
  const TIME_MIN_S = 60, TIME_MAX_S = 7200;
  const RESERVED = ['mission', 'units', 'objectives', 'triggers', 'script', 'stage', 'texts'];

  class MvError extends Error {}
  const fail = (msg) => { throw new MvError(msg); };

  // ------------------------------------------------------------------ JSON reader
  const JN = { OBJ: 1, ARR: 2, STR: 3, NUM: 4, TRUE: 5, FALSE: 6, NULL: 7 };
  const JN_MAX = 4096, JN_DEPTH = 12;

  function isHex(c) { return (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46); }

  // -> root node {type, kids:[node], key:[start,end], s:[start,end]} over bytes b
  function parseJson(b) {
    let p = 0, nn = 0;
    const end = b.length;
    const err = (msg) => fail('JSON error at byte ' + p + ': ' + msg);
    const ws = () => { while (p < end && (b[p] === 0x20 || b[p] === 0x09 || b[p] === 0x0d || b[p] === 0x0a)) p++; };
    const node = (type) => { if (nn >= JN_MAX) err('too many values'); nn++; return { type, kids: null, key: null, s: null }; };
    function str() { // at '"' -> [start, end] of the raw text
      if (p >= end || b[p] !== 0x22) err('string expected');
      const q = ++p;
      while (p < end) {
        const c = b[p];
        if (c === 0x22) { p++; return [q, p - 1]; }
        if (c < 0x20) err('control character in string');
        if (c === 0x5c) {
          if (p + 1 >= end) break;
          const e = b[p + 1];
          if (e === 0x75) { // \u
            if (p + 6 > end) break;
            for (let k = 2; k < 6; k++) if (!isHex(b[p + k])) err('bad \\u escape');
            p += 6;
            continue;
          }
          if ([0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74].indexOf(e) < 0) err('bad escape');
          p += 2;
          continue;
        }
        p++;
      }
      err('string not closed');
    }
    function digits() { while (p < end && b[p] >= 0x30 && b[p] <= 0x39) p++; }
    function number() {
      const q = p;
      if (p < end && b[p] === 0x2d) p++;
      if (p >= end) err('number expected');
      if (b[p] === 0x30) p++;
      else if (b[p] >= 0x31 && b[p] <= 0x39) digits();
      else err('number expected');
      if (p < end && b[p] === 0x2e) {
        p++;
        if (p >= end || b[p] < 0x30 || b[p] > 0x39) err('digit after point expected');
        digits();
      }
      if (p < end && (b[p] === 0x65 || b[p] === 0x45)) {
        p++;
        if (p < end && (b[p] === 0x2b || b[p] === 0x2d)) p++;
        if (p >= end || b[p] < 0x30 || b[p] > 0x39) err('exponent expected');
        digits();
      }
      const n = node(JN.NUM);
      n.s = [q, p];
      return n;
    }
    function lit(word, type) {
      for (let i = 0; i < word.length; i++) if (p + i >= end || b[p + i] !== word.charCodeAt(i)) err('unknown word');
      p += word.length;
      return node(type);
    }
    function container(depth, obj) {
      if (depth >= JN_DEPTH) err('nested too deep');
      const n = node(obj ? JN.OBJ : JN.ARR);
      n.kids = [];
      const close = obj ? 0x7d : 0x5d;
      p++;
      ws();
      if (p < end && b[p] === close) { p++; return n; }
      for (;;) {
        let k = null;
        ws();
        if (obj) {
          k = str();
          ws();
          if (p >= end || b[p] !== 0x3a) err("':' expected");
          p++;
        }
        const c = value(depth + 1);
        if (obj) {
          for (const o of n.kids) if (rawEq(b, o.key, b, k)) err('duplicate key');
          c.key = k;
        }
        n.kids.push(c);
        ws();
        if (p < end && b[p] === 0x2c) { p++; continue; }
        if (p < end && b[p] === close) { p++; return n; }
        err(obj ? "',' or '}' expected" : "',' or ']' expected");
      }
    }
    function value(depth) {
      ws();
      if (p >= end) err('value expected');
      switch (b[p]) {
        case 0x7b: return container(depth, true);
        case 0x5b: return container(depth, false);
        case 0x22: { const r = str(); const n = node(JN.STR); n.s = r; return n; }
        case 0x74: return lit('true', JN.TRUE);
        case 0x66: return lit('false', JN.FALSE);
        case 0x6e: return lit('null', JN.NULL);
        default: return number();
      }
    }
    const root = value(0);
    ws();
    if (p !== end) fail('JSON error: text after the end');
    return root;
  }

  function rawEq(a, ra, b2, rb) {
    if (ra[1] - ra[0] !== rb[1] - rb[0]) return false;
    for (let i = 0; i < ra[1] - ra[0]; i++) if (a[ra[0] + i] !== b2[rb[0] + i]) return false;
    return true;
  }

  // ------------------------------------------------------------------ text: decode, clean, encode
  // Raw JSON string bytes -> UTF-8 bytes; null = invalid, 'long' = more than cap-1 bytes
  function decodeStr(b, r, cap) {
    const out = [];
    let i = r[0];
    const len = r[1];
    const hex4 = (o) => { let v = 0; for (let k = 0; k < 4; k++) { const h = b[o + k]; v = (v << 4) | (h <= 0x39 ? h - 0x30 : (h | 0x20) - 0x61 + 10); } return v; };
    while (i < len) {
      const c = b[i];
      let cp;
      if (c === 0x5c) {
        const e = b[i + 1];
        i += 2;
        if (e === 0x6e) cp = 10;
        else if (e === 0x74) cp = 9;
        else if (e === 0x72) cp = 13;
        else if (e === 0x62) cp = 8;
        else if (e === 0x66) cp = 12;
        else if (e === 0x75) {
          cp = hex4(i);
          i += 4;
          if (cp >= 0xd800 && cp < 0xdc00) {
            if (i + 6 > len || b[i] !== 0x5c || b[i + 1] !== 0x75) return null;
            const lo = hex4(i + 2);
            if (lo < 0xdc00 || lo > 0xdfff) return null;
            i += 6;
            cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          } else if (cp >= 0xdc00 && cp <= 0xdfff) return null;
          if (cp === 0) return null;
        } else cp = e; // " \ /
      } else if (c < 0x80) {
        cp = c;
        i++;
      } else {
        let n;
        if ((c & 0xe0) === 0xc0) { n = 1; cp = c & 0x1f; }
        else if ((c & 0xf0) === 0xe0) { n = 2; cp = c & 0x0f; }
        else if ((c & 0xf8) === 0xf0) { n = 3; cp = c & 0x07; }
        else return null;
        if (i + n > len - 1) return null;
        for (let k = 1; k <= n; k++) {
          const t = b[i + k];
          if ((t & 0xc0) !== 0x80) return null;
          cp = (cp << 6) | (t & 0x3f);
        }
        if ((n === 1 && cp < 0x80) || (n === 2 && cp < 0x800) || (n === 3 && cp < 0x10000) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
        i += n + 1;
      }
      const enc = utf8(cp);
      if (out.length + enc.length >= cap) return 'long';
      for (const x of enc) out.push(x);
    }
    return out;
  }

  function utf8(cp) {
    if (cp < 0x80) return [cp];
    if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
    if (cp < 0x10000) return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
    return [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
  }

  const lower = (c) => (c >= 0x41 && c <= 0x5a ? c + 32 : c);
  const isLetter = (c) => { const l = c | 0x20; return l >= 0x61 && l <= 0x7a; };
  function ciHas(t, a, n, needle) {
    const l = needle.length;
    if (l > n) return false;
    for (let i = 0; i + l <= n; i++) {
      let k = 0;
      for (; k < l; k++) if (lower(t[a + i + k]) !== needle.charCodeAt(k)) break;
      if (k === l) return true;
    }
    return false;
  }
  // Is the word t[a..a+n) a local path or an e-mail address?
  function tokenPersonal(t, a, n) {
    if (n >= 3 && isLetter(t[a]) && t[a + 1] === 0x3a && (t[a + 2] === 0x5c || t[a + 2] === 0x2f)) return true;
    for (let i = 0; i + 2 < n; i++) if (isLetter(t[a + i]) && t[a + i + 1] === 0x3a && t[a + i + 2] === 0x5c) return true;
    if (n >= 2 && t[a] === 0x5c && t[a + 1] === 0x5c) return true;
    for (const w of ['file:', '/users/', '\\users\\', '/home/', '%userprofile%', 'appdata', '~/']) if (ciHas(t, a, n, w)) return true;
    for (let i = 1; i + 1 < n; i++) {
      if (t[a + i] === 0x40) for (let k = i + 2; k + 1 < n; k++) if (t[a + k] === 0x2e) return true;
    }
    return false;
  }

  // Clean UTF-8 bytes (array) -> new array. Same steps as the client.
  function sanitizeBytes(s, cap, allowNl) {
    if (cap > DESC_CAP) cap = DESC_CAP;
    let n = s.length;
    if (n >= cap) n = cap - 1;
    const tmp = [];
    let r = 0;
    while (r < n) {
      let c = s[r++];
      if (c === 0x0d) { c = 0x0a; if (r < n && s[r] === 0x0a) r++; }
      if (c === 0x09) c = 0x20;
      if (c === 0x0a && !allowNl) c = 0x20;
      if ((c < 0x20 && c !== 0x0a) || c === 0x7f) continue;
      tmp.push(c);
    }
    const out = [];
    let i = 0, pendSp = false, pendNl = 0;
    const w = tmp.length;
    while (i < w) {
      if (tmp[i] === 0x20 || tmp[i] === 0x0a) {
        if (tmp[i] === 0x0a) pendNl++; else pendSp = true;
        i++;
        continue;
      }
      const a = i;
      while (i < w && tmp[i] !== 0x20 && tmp[i] !== 0x0a) i++;
      if (tokenPersonal(tmp, a, i - a)) continue;
      if (out.length > 0) {
        if (pendNl) for (let k = 0; k < Math.min(pendNl, 2); k++) out.push(0x0a);
        else if (pendSp) out.push(0x20);
      }
      pendSp = false;
      pendNl = 0;
      for (let k = a; k < i; k++) out.push(tmp[k]);
    }
    return out;
  }

  const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
  const toBytes = (s) => Array.from(textEncoder.encode(String(s)));
  const fromBytes = (a) => textDecoder.decode(new Uint8Array(a));

  // Clean a JS string the same way the client does (for the editor fields).
  function sanitizeText(s, cap, allowNl) { return fromBytes(sanitizeBytes(toBytes(s), cap, allowNl)); }

  function licenseOk(s) { return s.length > 0 && /^[A-Za-z0-9.+-]+$/.test(s); }

  // ------------------------------------------------------------------ numbers
  // Decimal text of a number node -> whole number with `digits` decimals (rounded half away from 0), null = invalid
  function numFixed(b, n, digits, allowFrac) {
    if (n.type !== JN.NUM) return null;
    let p = n.s[0];
    const e = n.s[1];
    let neg = false, fd = 0, roundup = false, v = 0;
    if (p < e && b[p] === 0x2d) { neg = true; p++; }
    while (p < e && b[p] >= 0x30 && b[p] <= 0x39) {
      v = v * 10 + (b[p] - 0x30);
      if (v > 100000000000) return null;
      p++;
    }
    if (p < e && b[p] === 0x2e) {
      if (!allowFrac) return null;
      p++;
      while (p < e && b[p] >= 0x30 && b[p] <= 0x39) {
        if (fd < digits) { v = v * 10 + (b[p] - 0x30); fd++; }
        else if (fd === digits) { roundup = b[p] >= 0x35; fd++; }
        p++;
      }
    }
    if (p !== e) return null;
    for (; fd < digits; fd++) v *= 10;
    if (roundup) v++;
    return neg ? -v : v; // |v| <= 1e13: exact in a double
  }
  const getInt = (b, n, lo, hi) => { const v = numFixed(b, n, 0, false); return v === null || v < lo || v > hi ? null : v; };
  const getCm = (b, n, lo, hi) => { const v = numFixed(b, n, 2, true); return v === null || v < lo || v > hi ? null : v; };
  function getCdeg(b, n) {
    let v = numFixed(b, n, 2, true);
    if (v === null || v < -3600000 || v > 3600000) return null;
    v %= 36000;
    if (v < 0) v += 36000;
    return v === 0 ? 0 : v; // no -0
  }

  // ------------------------------------------------------------------ variant
  function emptyVariant() {
    return {
      format_version: FORMAT_VERSION_BASE, game: 'loc', map: -1, modes: MODE_ALL, variant_version: 1,
      name: '', author: '', license: '', description: '',
      bases: [], starts: [], buildings: [], objects: [], ctc_home: null, time_limit_s: 0,
    };
  }

  const isKey = (b, n, k) => {
    if (n.key[1] - n.key[0] !== k.length) return false;
    for (let i = 0; i < k.length; i++) if (b[n.key[0] + i] !== k.charCodeAt(i)) return false;
    return true;
  };
  const keyName = (b, n) => { let s = ''; for (let i = n.key[0]; i < n.key[1] && s.length < 31; i++) s += b[i] >= 0x20 && b[i] < 0x7f ? String.fromCharCode(b[i]) : '?'; return s; };
  const strIs = (b, n, w) => n.type === JN.STR && n.s[1] - n.s[0] === w.length && w.split('').every((ch, i) => b[n.s[0] + i] === ch.charCodeAt(0));

  function getText(b, n, cap, allowNl) {
    if (n.type !== JN.STR) return null;
    const d = decodeStr(b, n.s, cap);
    if (d === null || d === 'long') return null;
    return fromBytes(sanitizeBytes(d, cap, allowNl));
  }

  function parseBase(b, o) {
    if (o.type !== JN.OBJ) fail('bases: entry is not an object');
    const e = { id: -1, set: 0, x_cm: 0, z_cm: 0, yaw_cdeg: 0, side: 0, strength: 0 };
    let haveId = false;
    for (const c of o.kids) {
      if (isKey(b, c, 'id')) {
        const v = getInt(b, c, 0, 63); if (v === null) fail('bases: id must be 0..63');
        e.id = v; haveId = true;
      } else if (isKey(b, c, 'pos')) {
        if (c.type !== JN.ARR || c.kids.length !== 2) fail('bases: pos must be [x, z] in metres');
        const x = getCm(b, c.kids[0], XZ_MIN, XZ_MAX), z = getCm(b, c.kids[1], XZ_MIN, XZ_MAX);
        if (x === null || z === null) fail('bases: pos outside 0..14000 m');
        e.x_cm = x; e.z_cm = z; e.set |= SET.POS;
      } else if (isKey(b, c, 'yaw')) {
        const v = getCdeg(b, c); if (v === null) fail('bases: yaw (degrees) invalid');
        e.yaw_cdeg = v; e.set |= SET.YAW;
      } else if (isKey(b, c, 'side')) {
        if (strIs(b, c, 'neutral')) e.side = SIDE_NEUTRAL;
        else { const v = getInt(b, c, 0, 1); if (v === null) fail('bases: side must be 0, 1 or "neutral"'); e.side = v; }
        e.set |= SET.SIDE;
      } else if (isKey(b, c, 'strength')) {
        if (strIs(b, c, 'invulnerable')) e.strength = STRENGTH_INVULN;
        else {
          const v = getInt(b, c, 10, 490);
          if (v === null || v % 10) fail('bases: strength must be 10..490 in steps of 10 or "invulnerable"');
          e.strength = v;
        }
        e.set |= SET.STRENGTH;
      } else fail('bases: unknown key "' + keyName(b, c) + '"');
    }
    if (!haveId) fail('bases: id missing');
    if (!e.set) fail('bases: entry without a change');
    return e;
  }

  function parseStart(b, o) {
    if (o.type !== JN.OBJ) fail('battle_royal_starts: entry is not an object');
    const s = { id: -1, set: 0, x_cm: 0, y_cm: 0, z_cm: 0, yaw_cdeg: 0 };
    let haveId = false;
    for (const c of o.kids) {
      if (isKey(b, c, 'id')) {
        const v = getInt(b, c, 0, MAX_STARTS - 1); if (v === null) fail('battle_royal_starts: id must be 0..9');
        s.id = v; haveId = true;
      } else if (isKey(b, c, 'pos')) {
        if (c.type !== JN.ARR || (c.kids.length !== 2 && c.kids.length !== 3)) fail('battle_royal_starts: pos must be [x, z] or [x, y, z] in metres');
        let ok;
        if (c.kids.length === 3) {
          const x = getCm(b, c.kids[0], XZ_MIN, XZ_MAX), y = getCm(b, c.kids[1], Y_MIN, Y_MAX), z = getCm(b, c.kids[2], XZ_MIN, XZ_MAX);
          ok = x !== null && y !== null && z !== null;
          if (ok) { s.x_cm = x; s.y_cm = y; s.z_cm = z; }
          s.set |= SET.Y;
        } else {
          const x = getCm(b, c.kids[0], XZ_MIN, XZ_MAX), z = getCm(b, c.kids[1], XZ_MIN, XZ_MAX);
          ok = x !== null && z !== null;
          if (ok) { s.x_cm = x; s.z_cm = z; }
        }
        if (!ok) fail('battle_royal_starts: pos outside the limits');
        s.set |= SET.POS;
      } else if (isKey(b, c, 'yaw')) {
        const v = getCdeg(b, c); if (v === null) fail('battle_royal_starts: yaw (degrees) invalid');
        s.yaw_cdeg = v; s.set |= SET.YAW;
      } else fail('battle_royal_starts: unknown key "' + keyName(b, c) + '"');
    }
    if (!haveId) fail('battle_royal_starts: id missing');
    if (!(s.set & SET.POS) && !(s.set & SET.YAW)) fail('battle_royal_starts: entry without a change');
    return s;
  }

  // an entry of "buildings" (objects false) or "objects" (objects true): same shape, other types
  function parseBuilding(b, o, objects) {
    const L = objects ? 'objects' : 'buildings';
    if (o.type !== JN.OBJ) fail(L + ': entry is not an object');
    const e = { index: -1, type: 0, set: 0, x_cm: 0, z_cm: 0, yaw_cdeg: 0 };
    let haveIndex = false, haveType = false;
    for (const c of o.kids) {
      if (isKey(b, c, 'index')) {
        const v = getInt(b, c, 0, BUILDING_INDEX_MAX); if (v === null) fail(L + ': index must be 0..4095');
        e.index = v; haveIndex = true;
      } else if (isKey(b, c, 'type')) {
        const t = getInt(b, c, 0, 65535);
        if (objects ? t === null || !isMovableObjectType(t) : t === null || BUILDING_TYPES.indexOf(t) < 0) {
          fail(objects ? 'objects: type must not be a base, a building of a base or a start point' : 'buildings: type must be a building type (940, 942, 944, 946)');
        }
        e.type = t; haveType = true;
      } else if (isKey(b, c, 'pos')) {
        if (c.type !== JN.ARR || c.kids.length !== 2) fail(L + ': pos must be [x, z] in metres');
        const x = getCm(b, c.kids[0], XZ_MIN, XZ_MAX), z = getCm(b, c.kids[1], XZ_MIN, XZ_MAX);
        if (x === null || z === null) fail(L + ': pos outside 0..14000 m');
        e.x_cm = x; e.z_cm = z; e.set |= SET.POS;
      } else if (isKey(b, c, 'yaw')) {
        const v = getCdeg(b, c); if (v === null) fail(L + ': yaw (degrees) invalid');
        e.yaw_cdeg = v; e.set |= SET.YAW;
      } else fail(L + ': unknown key "' + keyName(b, c) + '"');
    }
    if (!haveIndex) fail(L + ': index missing');
    if (!haveType) fail(L + ': type missing');
    if (!e.set) fail(L + ': entry without a change');
    return e;
  }

  // bytes (Uint8Array) -> variant; throws MvError with the reason
  function parseBytes(input) {
    let b = input;
    if (b.length > MAX_FILE) fail('file too large (max. 64 KB)');
    if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
    const root = parseJson(b);
    if (root.type !== JN.OBJ) fail('top level must be an object');
    const v = emptyVariant();
    let haveFmt = false, haveVer = false, haveGame = false, haveMap = false, haveName = false, haveLic = false;
    for (const c of root.kids) {
      if (isKey(b, c, 'format')) {
        if (!strIs(b, c, FORMAT_ID)) fail('not a Steelbound map variant (format)');
        haveFmt = true;
      } else if (isKey(b, c, 'format_version')) {
        const fv = getInt(b, c, 1, 1000);
        if (fv === null) fail('format_version invalid');
        if (fv > FORMAT_VERSION) fail('newer format version - please update');
        v.format_version = fv;
        haveVer = true;
      }
    }
    if (!haveFmt) fail('not a Steelbound map variant (format missing)');
    if (!haveVer) fail('format_version missing');
    for (const c of root.kids) {
      if (isKey(b, c, 'format') || isKey(b, c, 'format_version')) continue;
      if (isKey(b, c, 'game')) {
        if (strIs(b, c, 'loc')) v.game = 'loc';
        else if (strIs(b, c, 'sb')) fail('Steel Battalion missions follow in a later format version');
        else fail('game must be "loc"');
        haveGame = true;
      } else if (isKey(b, c, 'map')) {
        const m = getInt(b, c, 0, LOC_MAPS - 1); if (m === null) fail('map must be 0..26');
        v.map = m; haveMap = true;
      } else if (isKey(b, c, 'name')) {
        const t = getText(b, c, NAME_CAP, false);
        if (t === null || !t) fail('name missing or too long (max. 63 bytes)');
        v.name = t; haveName = true;
      } else if (isKey(b, c, 'author')) {
        const t = getText(b, c, AUTHOR_CAP, false);
        if (t === null) fail('author invalid or too long (max. 47 bytes)');
        v.author = t;
      } else if (isKey(b, c, 'license')) {
        const t = getText(b, c, LICENSE_CAP, false);
        if (t === null || !licenseOk(t)) fail('license missing or invalid (for example CC-BY-SA-4.0)');
        v.license = t; haveLic = true;
      } else if (isKey(b, c, 'description')) {
        const t = getText(b, c, DESC_CAP, true);
        if (t === null) fail('description invalid or too long (max. 511 bytes)');
        v.description = t;
      } else if (isKey(b, c, 'variant_version')) {
        const n = getInt(b, c, 1, 1000000); if (n === null) fail('variant_version must be 1..1000000');
        v.variant_version = n;
      } else if (isKey(b, c, 'modes')) {
        if (c.type !== JN.ARR || c.kids.length < 1) fail('modes must be a list that is not empty');
        let mask = 0;
        for (const m of c.kids) {
          let bit = 0;
          for (const name of MODE_NAMES) if (strIs(b, m, name)) bit = MODE[name];
          if (!bit || (mask & bit)) fail('modes: unknown or repeated mode');
          mask |= bit;
        }
        v.modes = mask;
      } else if (isKey(b, c, 'bases')) {
        if (c.type !== JN.ARR || c.kids.length > MAX_BASES) fail('bases: a list with at most 16 entries');
        for (const e of c.kids) {
          const x = parseBase(b, e);
          if (v.bases.some((o) => o.id === x.id)) fail('bases: repeated id');
          v.bases.push(x);
        }
      } else if (isKey(b, c, 'battle_royal_starts')) {
        if (c.type !== JN.ARR || c.kids.length > MAX_STARTS) fail('battle_royal_starts: a list with at most 10 entries');
        for (const e of c.kids) {
          const x = parseStart(b, e);
          if (v.starts.some((o) => o.id === x.id)) fail('battle_royal_starts: repeated id');
          v.starts.push(x);
        }
      } else if (isKey(b, c, 'buildings')) {
        if (v.format_version < 2) fail('buildings need format_version 2');
        if (c.type !== JN.ARR || c.kids.length > MAX_BUILDINGS) fail('buildings: a list with at most 64 entries');
        for (const e of c.kids) {
          const x = parseBuilding(b, e, false);
          if (v.buildings.some((o) => o.index === x.index)) fail('buildings: repeated index');
          v.buildings.push(x);
        }
      } else if (isKey(b, c, 'objects')) {
        if (v.format_version < 3) fail('objects need format_version 3');
        if (c.type !== JN.ARR || c.kids.length > MAX_OBJECTS) fail('objects: a list with at most 64 entries');
        for (const e of c.kids) {
          const x = parseBuilding(b, e, true);
          if (v.objects.some((o) => o.index === x.index)) fail('objects: repeated index');
          v.objects.push(x);
        }
      } else if (isKey(b, c, 'ctc')) {
        if (c.type !== JN.OBJ) fail('ctc must be an object');
        for (const m of c.kids) {
          if (isKey(b, m, 'home')) {
            if (m.type !== JN.ARR || m.kids.length !== 2) fail('ctc.home must be [base id container 0, base id container 1]');
            const h0 = getInt(b, m.kids[0], 0, 63), h1 = getInt(b, m.kids[1], 0, 63);
            if (h0 === null || h1 === null || h0 === h1) fail('ctc.home: two different base ids 0..63');
            v.ctc_home = [h0, h1];
          } else fail('ctc: unknown key "' + keyName(b, m) + '"');
        }
      } else if (isKey(b, c, 'match')) {
        if (c.type !== JN.OBJ) fail('match must be an object');
        for (const m of c.kids) {
          if (isKey(b, m, 'time_limit_s')) {
            const t = getInt(b, m, TIME_MIN_S, TIME_MAX_S); if (t === null) fail('match.time_limit_s must be 60..7200');
            v.time_limit_s = t;
          } else fail('match: unknown key "' + keyName(b, m) + '"');
        }
      } else {
        const kn = keyName(b, c);
        if (RESERVED.some((r) => isKey(b, c, r))) fail('"' + kn + '" is reserved for a later format version');
        fail('unknown key "' + kn + '"');
      }
    }
    if (!haveGame) fail('game missing');
    if (!haveMap) fail('map missing');
    if (!haveName) fail('name missing');
    if (!haveLic) fail('license missing (for example CC-BY-SA-4.0)');
    validate(v);
    return v;
  }

  const byteLen = (s) => textEncoder.encode(s).length;
  const isInt = (x) => Number.isInteger(x);

  // Check a variant (for example after editing). Throws MvError.
  function validate(v) {
    if (!v || typeof v !== 'object') fail('no variant');
    if (!isInt(v.format_version) || v.format_version < 1 || v.format_version > FORMAT_VERSION) fail('format_version');
    if (v.game !== 'loc') fail('game must be loc');
    if (!isInt(v.map) || v.map < 0 || v.map >= LOC_MAPS) fail('map must be 0..26');
    if (!isInt(v.modes) || !v.modes || (v.modes & ~MODE_ALL)) fail('modes invalid');
    if (!isInt(v.variant_version) || v.variant_version < 1 || v.variant_version > 1000000) fail('variant_version must be 1..1000000');
    if (typeof v.name !== 'string' || !v.name || byteLen(v.name) >= NAME_CAP) fail('name missing or too long (max. 63 bytes)');
    if (typeof v.author !== 'string' || byteLen(v.author) >= AUTHOR_CAP) fail('author too long (max. 47 bytes)');
    if (typeof v.description !== 'string' || byteLen(v.description) >= DESC_CAP) fail('description too long (max. 511 bytes)');
    if (typeof v.license !== 'string' || byteLen(v.license) >= LICENSE_CAP || !licenseOk(v.license)) fail('license missing or invalid (for example CC-BY-SA-4.0)');
    if (!Array.isArray(v.bases) || v.bases.length > MAX_BASES || !Array.isArray(v.starts) || v.starts.length > MAX_STARTS) fail('too many entries');
    v.bases.forEach((e, i) => {
      if (!isInt(e.id) || e.id < 0 || e.id > 63 || !e.set || (e.set & ~(SET.POS | SET.YAW | SET.SIDE | SET.STRENGTH))) fail('bases: entry invalid');
      if ((e.set & SET.POS) && !(isInt(e.x_cm) && isInt(e.z_cm) && e.x_cm >= XZ_MIN && e.x_cm <= XZ_MAX && e.z_cm >= XZ_MIN && e.z_cm <= XZ_MAX)) fail('bases: pos outside 0..14000 m');
      if ((e.set & SET.YAW) && !(isInt(e.yaw_cdeg) && e.yaw_cdeg >= 0 && e.yaw_cdeg < 36000)) fail('bases: yaw');
      if ((e.set & SET.SIDE) && !(e.side === 0 || e.side === 1 || e.side === SIDE_NEUTRAL)) fail('bases: side');
      if ((e.set & SET.STRENGTH) && e.strength !== STRENGTH_INVULN && !(isInt(e.strength) && e.strength >= 10 && e.strength <= 490 && e.strength % 10 === 0)) fail('bases: strength');
      for (let k = 0; k < i; k++) if (v.bases[k].id === e.id) fail('bases: repeated id');
    });
    v.starts.forEach((s, i) => {
      if (!isInt(s.id) || s.id < 0 || s.id >= MAX_STARTS || !(s.set & (SET.POS | SET.YAW)) || (s.set & ~(SET.POS | SET.YAW | SET.Y)) || ((s.set & SET.Y) && !(s.set & SET.POS))) fail('battle_royal_starts: entry invalid');
      if ((s.set & SET.POS) && !(isInt(s.x_cm) && isInt(s.z_cm) && s.x_cm >= XZ_MIN && s.x_cm <= XZ_MAX && s.z_cm >= XZ_MIN && s.z_cm <= XZ_MAX &&
        (!(s.set & SET.Y) || (isInt(s.y_cm) && s.y_cm >= Y_MIN && s.y_cm <= Y_MAX)))) fail('battle_royal_starts: pos outside the limits');
      if ((s.set & SET.YAW) && !(isInt(s.yaw_cdeg) && s.yaw_cdeg >= 0 && s.yaw_cdeg < 36000)) fail('battle_royal_starts: yaw');
      for (let k = 0; k < i; k++) if (v.starts[k].id === s.id) fail('battle_royal_starts: repeated id');
    });
    const bl = v.buildings === undefined ? [] : v.buildings;
    if (!Array.isArray(bl) || bl.length > MAX_BUILDINGS || (bl.length && v.format_version < 2)) fail('buildings: too many entries or format_version below 2');
    bl.forEach((e, i) => {
      if (!isInt(e.index) || e.index < 0 || e.index > BUILDING_INDEX_MAX || BUILDING_TYPES.indexOf(e.type) < 0 || !e.set || (e.set & ~(SET.POS | SET.YAW))) fail('buildings: entry invalid');
      if ((e.set & SET.POS) && !(isInt(e.x_cm) && isInt(e.z_cm) && e.x_cm >= XZ_MIN && e.x_cm <= XZ_MAX && e.z_cm >= XZ_MIN && e.z_cm <= XZ_MAX)) fail('buildings: pos outside 0..14000 m');
      if ((e.set & SET.YAW) && !(isInt(e.yaw_cdeg) && e.yaw_cdeg >= 0 && e.yaw_cdeg < 36000)) fail('buildings: yaw');
      for (let k = 0; k < i; k++) if (bl[k].index === e.index) fail('buildings: repeated index');
    });
    const ol = v.objects === undefined ? [] : v.objects;
    if (!Array.isArray(ol) || ol.length > MAX_OBJECTS || (ol.length && v.format_version < 3)) fail('objects: too many entries or format_version below 3');
    ol.forEach((e, i) => {
      if (!isInt(e.index) || e.index < 0 || e.index > BUILDING_INDEX_MAX || !isMovableObjectType(e.type) || !e.set || (e.set & ~(SET.POS | SET.YAW))) fail('objects: entry invalid');
      if ((e.set & SET.POS) && !(isInt(e.x_cm) && isInt(e.z_cm) && e.x_cm >= XZ_MIN && e.x_cm <= XZ_MAX && e.z_cm >= XZ_MIN && e.z_cm <= XZ_MAX)) fail('objects: pos outside 0..14000 m');
      if ((e.set & SET.YAW) && !(isInt(e.yaw_cdeg) && e.yaw_cdeg >= 0 && e.yaw_cdeg < 36000)) fail('objects: yaw');
      for (let k = 0; k < i; k++) if (ol[k].index === e.index) fail('objects: repeated index');
      if (bl.some((x) => x.index === e.index)) fail('objects: index is already in buildings');
    });
    if (v.ctc_home !== null && v.ctc_home !== undefined) {
      const h = v.ctc_home;
      if (!Array.isArray(h) || h.length !== 2 || !isInt(h[0]) || !isInt(h[1]) || h[0] < 0 || h[1] < 0 || h[0] > 63 || h[1] > 63 || h[0] === h[1]) fail('ctc.home: two different base ids 0..63');
    }
    if (v.time_limit_s && !(isInt(v.time_limit_s) && v.time_limit_s >= TIME_MIN_S && v.time_limit_s <= TIME_MAX_S)) fail('match.time_limit_s must be 60..7200');
    return true;
  }

  // ------------------------------------------------------------------ canonical form
  function jsonStr(s) {
    let o = '"';
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (cp === 0x22) o += '\\"';
      else if (cp === 0x5c) o += '\\\\';
      else if (cp === 0x0a) o += '\\n';
      else if (cp < 0x20 || cp === 0x7f) o += '\\u' + cp.toString(16).padStart(4, '0');
      else if (cp < 0x80) o += ch;
      else if (cp < 0x10000) o += '\\u' + cp.toString(16).padStart(4, '0');
      else { const u = cp - 0x10000; o += '\\u' + (0xd800 + (u >> 10)).toString(16) + '\\u' + (0xdc00 + (u & 0x3ff)).toString(16); }
    }
    return o + '"';
  }
  function fix2(v) { // hundredths -> "12.5" / "12" / "-0.05"
    const a = Math.abs(v), sign = v < 0 ? '-' : '';
    const whole = Math.floor(a / 100), frac = a % 100;
    if (frac === 0) return sign + whole;
    if (frac % 10 === 0) return sign + whole + '.' + frac / 10;
    return sign + whole + '.' + String(frac).padStart(2, '0');
  }

  // Variant -> canonical text (cleaned, sorted, ASCII only, \n). Throws MvError if invalid.
  function write(v0) {
    validate(v0);
    const v = Object.assign({}, v0);
    v.name = sanitizeText(v.name, NAME_CAP, false);
    v.author = sanitizeText(v.author, AUTHOR_CAP, false);
    v.license = sanitizeText(v.license, LICENSE_CAP, false);
    v.description = sanitizeText(v.description, DESC_CAP, true);
    if (!v.name || !licenseOk(v.license)) fail('name or license empty after cleaning');
    const bases = v.bases.slice().sort((a, b) => a.id - b.id);
    const starts = v.starts.slice().sort((a, b) => a.id - b.id);
    const buildings = (v.buildings || []).slice().sort((a, b) => a.index - b.index);
    const objects = (v.objects || []).slice().sort((a, b) => a.index - b.index);
    let o ='{\n  "format": ' + jsonStr(FORMAT_ID);
    o += ',\n  "format_version": ' + v.format_version;
    o += ',\n  "game": "loc",\n  "map": ' + v.map;
    o += ',\n  "name": ' + jsonStr(v.name);
    if (v.author) o += ',\n  "author": ' + jsonStr(v.author);
    o += ',\n  "license": ' + jsonStr(v.license);
    if (v.description) o += ',\n  "description": ' + jsonStr(v.description);
    o += ',\n  "variant_version": ' + v.variant_version;
    if (v.modes !== MODE_ALL) o += ',\n  "modes": [' + MODE_NAMES.filter((n) => v.modes & MODE[n]).map(jsonStr).join(', ') + ']';
    if (bases.length) {
      o += ',\n  "bases": [' + bases.map((b) => {
        let e = '\n    { "id": ' + b.id;
        if (b.set & SET.POS) e += ', "pos": [' + fix2(b.x_cm) + ', ' + fix2(b.z_cm) + ']';
        if (b.set & SET.YAW) e += ', "yaw": ' + fix2(b.yaw_cdeg);
        if (b.set & SET.SIDE) e += ', "side": ' + (b.side === SIDE_NEUTRAL ? '"neutral"' : b.side);
        if (b.set & SET.STRENGTH) e += ', "strength": ' + (b.strength === STRENGTH_INVULN ? '"invulnerable"' : b.strength);
        return e + ' }';
      }).join(',') + '\n  ]';
    }
    if (starts.length) {
      o += ',\n  "battle_royal_starts": [' + starts.map((s) => {
        let e = '\n    { "id": ' + s.id;
        if (s.set & SET.POS) e += ', "pos": [' + fix2(s.x_cm) + ((s.set & SET.Y) ? ', ' + fix2(s.y_cm) : '') + ', ' + fix2(s.z_cm) + ']';
        if (s.set & SET.YAW) e += ', "yaw": ' + fix2(s.yaw_cdeg);
        return e + ' }';
      }).join(',') + '\n  ]';
    }
    if (buildings.length) {
      o += ',\n  "buildings": [' + buildings.map((e) => {
        let s = '\n    { "index": ' + e.index + ', "type": ' + e.type;
        if (e.set & SET.POS) s += ', "pos": [' + fix2(e.x_cm) + ', ' + fix2(e.z_cm) + ']';
        if (e.set & SET.YAW) s += ', "yaw": ' + fix2(e.yaw_cdeg);
        return s + ' }';
      }).join(',') + '\n  ]';
    }
    if (objects.length) {
      o += ',\n  "objects": [' + objects.map((e) => {
        let s = '\n    { "index": ' + e.index + ', "type": ' + e.type;
        if (e.set & SET.POS) s += ', "pos": [' + fix2(e.x_cm) + ', ' + fix2(e.z_cm) + ']';
        if (e.set & SET.YAW) s += ', "yaw": ' + fix2(e.yaw_cdeg);
        return s + ' }';
      }).join(',') + '\n  ]';
    }
    if (v.ctc_home) o += ',\n  "ctc": { "home": [' + v.ctc_home[0] + ', ' + v.ctc_home[1] + '] }';
    if (v.time_limit_s) o += ',\n  "match": { "time_limit_s": ' + v.time_limit_s + ' }';
    return o + '\n}\n';
  }

  // ------------------------------------------------------------------ SHA-256
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function sha256(bytes) { // Uint8Array -> Uint8Array(32)
    const n = bytes.length, total = ((n + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(total);
    m.set(bytes);
    m[n] = 0x80;
    const bits = n * 8;
    for (let i = 0; i < 8; i++) m[total - 1 - i] = Math.floor(bits / Math.pow(2, 8 * i)) & 0xff;
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const W = new Uint32Array(64);
    const rotr = (x, r) => (x >>> r) | (x << (32 - r));
    for (let o = 0; o < total; o += 64) {
      for (let i = 0; i < 16; i++) W[i] = (m[o + 4 * i] << 24) | (m[o + 4 * i + 1] << 16) | (m[o + 4 * i + 2] << 8) | m[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = (H[i] >>> 16) & 0xff; out[4 * i + 2] = (H[i] >>> 8) & 0xff; out[4 * i + 3] = H[i] & 0xff; }
    return out;
  }
  const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');

  // Checksum: SHA-256 of the canonical form; hash64 = first 8 bytes as 16 hex digits (upper case, like the client log)
  function checksum(v) {
    const text = write(v);
    const h = sha256(new Uint8Array(toBytes(text)));
    let h64 = hex(h.subarray(0, 8)).toUpperCase();
    if (h64 === '0000000000000000') h64 = '0000000000000001';
    return { sha256: hex(h), hash64: h64, text };
  }

  // Parse + checksum in one: -> {ok:true, variant, hash64, sha256, text} or {ok:false, error}
  function check(bytes) {
    try {
      const v = parseBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      const c = checksum(v);
      return { ok: true, variant: v, hash64: c.hash64, sha256: c.sha256, text: c.text };
    } catch (e) {
      if (e instanceof MvError) return { ok: false, error: e.message };
      throw e;
    }
  }

  // ------------------------------------------------------------------ angles (same math as the client)
  function sincosSmall(x) {
    const x2 = x * x;
    let ts = x, tc = 1.0, ss = x, cc = 1.0;
    for (let k = 1; k <= 9; k++) {
      ts = -ts * x2 / ((2 * k) * (2 * k + 1));
      tc = -tc * x2 / ((2 * k - 1) * (2 * k));
      ss += ts;
      cc += tc;
    }
    return [ss, cc];
  }
  // sin/cos of hundredths of a degree -> [s, c]
  function sincosCdeg(cdeg) {
    let a = cdeg % 36000;
    if (a < 0) a += 36000;
    const q = Math.floor(a / 9000), r = a % 9000;
    let ss, cc;
    if (r <= 4500) [ss, cc] = sincosSmall(r * (Math.PI / 18000.0));
    else { const [s2, c2] = sincosSmall((9000 - r) * (Math.PI / 18000.0)); ss = c2; cc = s2; }
    switch (q) {
      case 0: return [ss, cc];
      case 1: return [cc, -ss];
      case 2: return [-ss, -cc];
      default: return [-cc, ss];
    }
  }
  function radToCdeg(rad) {
    const d = Math.fround(rad) * (18000.0 / Math.PI);
    if (d !== d || d > 1e9 || d < -1e9) return 0;
    let v = Math.trunc(d >= 0 ? d + 0.5 : d - 0.5) % 36000;
    if (v < 0) v += 36000;
    return v === 0 ? 0 : v;
  }
  function cdegToRad(cdeg) {
    let a = cdeg % 36000;
    if (a < 0) a += 36000;
    if (a > 18000) a -= 36000;
    return Math.fround(a * (Math.PI / 18000.0));
  }

  // ------------------------------------------------------------------ where things end up (preview)
  // Same rule as the client: a building (part) belongs to the nearest base within 300 m (original positions).
  const PART_RADIUS_CM = 30000;

  // objects: [{kind:'base'|'part'|..., index, type, x, z, yaw (rad), baseId}] in cm (original; index = place in
  // the map's object table, type = object type);
  // -> new array with moved/rotated positions for the variant's base changes, then its single buildings
  // (absolute, only where the object at that index has the expected type) - same formulas and order as the client.
  // stats (optional): gets buildings_set, buildings_missing and missing (indices of buildings not applied), then
  // objects_set, objects_missing and objectsMissing for the other objects (applied only where the object at that
  // index has the expected type and flags 0 - those are the ones the game puts back on the ground itself).
  function applyToObjects(v, objects, stats) {
    const out = objects.map((o) => Object.assign({}, o));
    const bases = out.filter((o) => o.kind === 'base');
    const owner = new Map();
    for (const o of out) {
      if (o.kind !== 'part') continue;
      let best = PART_RADIUS_CM * PART_RADIUS_CM, bo = null;
      for (const b of bases) {
        const dx = Math.fround(o.x) - Math.fround(b.x), dz = Math.fround(o.z) - Math.fround(b.z);
        const d2 = dx * dx + dz * dz;
        if (d2 < best) { best = d2; bo = b; }
      }
      if (bo) owner.set(o, bo);
    }
    for (const e of v.bases) {
      const b = bases.find((x) => x.baseId === e.id);
      if (!b) continue;
      const ox = Math.fround(b.x), oz = Math.fround(b.z);
      if (e.set & (SET.POS | SET.YAW)) {
        let s = 0, c = 1, dyaw = 0;
        if (e.set & SET.YAW) { dyaw = e.yaw_cdeg - radToCdeg(b.yaw); [s, c] = sincosCdeg(dyaw); }
        const nx = (e.set & SET.POS) ? e.x_cm : ox, nz = (e.set & SET.POS) ? e.z_cm : oz;
        for (const o of out) {
          if (owner.get(o) !== b) continue;
          const dx = Math.fround(o.x) - ox, dz = Math.fround(o.z) - oz;
          o.x = Math.fround(nx + dx * c + dz * s);
          o.z = Math.fround(nz - dx * s + dz * c);
          if (dyaw) {
            let y = Math.fround(o.yaw) + cdegToRad(dyaw);
            while (y > Math.PI) y -= 2.0 * Math.PI;
            while (y <= -Math.PI) y += 2.0 * Math.PI;
            o.yaw = Math.fround(y);
          }
          o.moved = true;
        }
        if (e.set & SET.POS) { b.x = Math.fround(e.x_cm); b.z = Math.fround(e.z_cm); }
        if (e.set & SET.YAW) b.yaw = cdegToRad(e.yaw_cdeg);
        b.moved = true;
      }
      if (e.set & SET.SIDE) b.side = e.side;
      if (e.set & SET.STRENGTH) b.strength = e.strength;
    }
    const st = stats || {};
    st.buildings_set = 0; st.buildings_missing = 0; st.missing = [];
    for (const e of v.buildings || []) {
      const o = out.find((x) => x.index === e.index);
      if (!o || o.type !== e.type) { st.buildings_missing++; st.missing.push(e.index); continue; }
      if (e.set & SET.POS) { o.x = Math.fround(e.x_cm); o.z = Math.fround(e.z_cm); }
      if (e.set & SET.YAW) o.yaw = cdegToRad(e.yaw_cdeg);
      o.moved = true;
      o.single = e.set;
      st.buildings_set++;
    }
    st.objects_set = 0; st.objects_missing = 0; st.objectsMissing = [];
    for (const e of v.objects || []) {
      const o = out.find((x) => x.index === e.index);
      if (!o || o.type !== e.type || o.flags !== 0 || !isMovableObjectType(o.type)) { st.objects_missing++; st.objectsMissing.push(e.index); continue; }
      if (e.set & SET.POS) { o.x = Math.fround(e.x_cm); o.z = Math.fround(e.z_cm); }
      if (e.set & SET.YAW) o.yaw = cdegToRad(e.yaw_cdeg);
      o.moved = true;
      o.single = e.set;
      st.objects_set++;
    }
    return out;
  }

  const api = {
    FORMAT_ID, FORMAT_VERSION, FORMAT_VERSION_BASE, MAX_FILE, MAX_BASES, MAX_STARTS, MAX_BUILDINGS, BUILDING_INDEX_MAX, BUILDING_TYPES, MAX_OBJECTS, isMovableObjectType, NAME_CAP, AUTHOR_CAP, LICENSE_CAP, DESC_CAP, LOC_MAPS,
    MODE, MODE_ALL, MODE_NAMES, SET, STRENGTH_INVULN, SIDE_NEUTRAL, XZ_MIN, XZ_MAX, Y_MIN, Y_MAX, TIME_MIN_S, TIME_MAX_S,
    PART_RADIUS_CM, MvError,
    emptyVariant, parseBytes, validate, write, checksum, check, sanitizeText, licenseOk, sha256, hex,
    sincosCdeg, radToCdeg, cdegToRad, applyToObjects,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBME = globalThis.SBME || {}; globalThis.SBME.mapvar = api; }
})();
