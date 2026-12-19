// SPDX-License-Identifier: GPL-3.0-or-later
// sbpack.js - build and validate .sbpack texture packs (format version 1).
// Implements the open package specification "PACK_FORMAT.md" of the
// Steelbound project (specification licensed CC BY 4.0): manifest, paths,
// allow-list, ZIP rules and validation rules V1-V12 with the same stable
// reason codes the Steelbound launcher prints.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : globalThis.SBTS;
  const B = NODE ? require('./bytes.js') : NS.bytes;
  const DDS = NODE ? require('./dds.js') : NS.dds;
  const Z = NODE ? require('./zip.js') : NS.zip;

  const HASH_RE = /^[0-9a-f]{16}$/;
  const SHA_RE = /^[0-9a-f]{64}$/;
  const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9a-zA-Z.-]+)?$/;
  const ID_RE = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;
  // PACK_FORMAT section 3 "links" (optional, V15 yellow when wrong).
  const GB_MOD_RE = /^https:\/\/gamebanana\.com\/mods\/[1-9][0-9]{0,9}$/;
  // printable ASCII without space, quote and angle brackets (same in the launcher and sbpack.py)
  const LINK_RE = /^https?:\/\/[\x21\x23-\x3b\x3d\x3f-\x7e]{1,500}$/;
  const CATEGORIES = ['font_hud', 'cockpit', 'ground', 'buildings', 'vehicles', 'effects', 'effect', 'menu', 'world', 'unknown'];
  const KINDS = ['ai', 'text', 'manual', 'mixed'];
  const VFMT = ['BC1', 'BC2', 'BC3', 'BC7', 'RGBA8'];
  const GAMES = {
    sb: { key: 'sb', family: 'steel-battalion', title_id: '43430002', name: 'Steel Battalion' },
    loc: { key: 'loc', family: 'line-of-contact', title_id: '43430009', name: 'Line of Contact' },
  };
  const FAMILY_TO_GAME = { 'steel-battalion': 'sb', 'line-of-contact': 'loc' };
  // Own keys only: "constructor" or "__proto__" are no game.
  const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
  const isGame = (k) => own(GAMES, k);
  const TOOL_NAME = 'Steelbound Texture Studio';
  const TOOL_VERSION = '0.3.0';

  // ---------------------------------------------------------------- ids
  function slug(s) {
    return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  }
  // "author.pack-name" (first part without dashes, like reverse-DNS labels)
  function makeId(author, name) {
    const a = slug(author).replace(/-/g, '') || 'player';
    const n = slug(name) || 'texture-pack';
    return a + '.' + n;
  }

  function checkPath(name) {
    if (name.length > 200) return 'path_too_long';
    if (name.startsWith('/') || name.split('/').indexOf('..') >= 0 ||
        (name.length > 1 && name[1] === ':') || name.indexOf('\\') >= 0) return 'bad_path';
    return null;
  }
  function suffixOk(name) {
    const n = name.toLowerCase();
    if (n === 'manifest.json' || n === 'entries.json') return true;
    if (n.endsWith('.png')) return n.startsWith('preview/');
    return n.endsWith('.json') || n.endsWith('.dds') || n.endsWith('.txt') || n.endsWith('.md');
  }

  // ---------------------------------------------------------------- manifest
  // meta: {id, name, version, author, license, description, game: 'sb'|'loc'}
  // entries: manifest entries (built by buildPack or given directly)
  function makeManifest(meta, entries) {
    const g = isGame(meta.game) ? GAMES[meta.game] : null;
    if (!g) throw new Error('unknown game ' + meta.game);
    const m = {
      format: 'sbpack',
      format_version: 1,
      id: meta.id,
      name: meta.name,
      version: meta.version,
      type: 'texture',
      author: meta.author,
      license: meta.license,
    };
    if (meta.description) m.description = meta.description;
    m.game = { family: g.family, title_id: g.title_id };
    const links = cleanLinks(meta.links);
    if (links) m.links = links;
    m.hash_algo = 'sbt1-fnv64';
    m.created_with = TOOL_NAME + ' ' + TOOL_VERSION;
    m.entries = entries;
    return m;
  }

  // {gamebanana, source} without empty values, or null.
  function cleanLinks(l) {
    if (!l || typeof l !== 'object') return null;
    const o = {};
    if (l.gamebanana) o.gamebanana = String(l.gamebanana);
    if (l.source) o.source = String(l.source);
    return Object.keys(o).length ? o : null;
  }
  // V15 findings for a manifest "links" value (undefined = no field).
  function linkFindings(links) {
    const out = [];
    if (links === undefined) return out;
    if (!links || typeof links !== 'object' || Array.isArray(links)) return [F('yellow', 'V15', 'bad_link', 'links')];
    if ('gamebanana' in links && !(typeof links.gamebanana === 'string' && GB_MOD_RE.test(links.gamebanana))) {
      out.push(F('yellow', 'V15', 'bad_link', 'gamebanana'));
    }
    if ('source' in links && !(typeof links.source === 'string' && LINK_RE.test(links.source))) {
      out.push(F('yellow', 'V15', 'bad_link', 'source'));
    }
    return out;
  }

  // Pre-flight check of the user's input (before any encoding work).
  function checkMeta(meta) {
    const errs = [];
    if (!meta.name || !String(meta.name).trim()) errs.push('name is empty');
    if (!meta.author || !String(meta.author).trim()) errs.push('author is empty');
    if (!meta.license || !String(meta.license).trim()) errs.push('license is empty');
    if (!ID_RE.test(meta.id || '')) errs.push('id must look like "author.pack-name" (a-z, 0-9, dots, dashes)');
    if (!SEMVER_RE.test(meta.version || '')) errs.push('version must look like 1.0.0');
    if (!isGame(meta.game)) errs.push('choose a game');
    const l = cleanLinks(meta.links);
    if (l && l.gamebanana && !GB_MOD_RE.test(l.gamebanana)) errs.push('GameBanana page must look like https://gamebanana.com/mods/123456');
    if (l && l.source && !LINK_RE.test(l.source)) errs.push('source link must start with https://');
    return errs;
  }

  function readmeText(meta, count) {
    const g = GAMES[meta.game];
    return [
      meta.name + ' ' + meta.version,
      'Texture pack for ' + g.name + ' (Steelbound .sbpack format).',
      '',
      'Author:  ' + meta.author,
      'License: ' + meta.license,
      'Textures: ' + count,
      '',
      meta.description ? meta.description + '\n' : '',
      'Install: Steelbound launcher, page Packs, "+ Add pack", or drop this file onto the launcher.',
      'This pack must contain only the author\'s own artwork. The author is responsible for its content.',
      'Made with ' + TOOL_NAME + ' ' + TOOL_VERSION + '.',
      '',
    ].join('\n');
  }

  // items: [{hash, category, kind, priority, orig:{w,h,fmt}, variants:{x2:{rgba,w,h,fmt}, x4:{...}}}]
  // fmt per variant: 'RGBA8' | 'BC1' | 'BC3'. Returns {blob, manifest}.
  async function buildPack(meta, items, opts) {
    opts = opts || {};
    const errs = checkMeta(meta);
    if (errs.length) throw new Error('pack info: ' + errs.join('; '));
    const zw = new Z.ZipWriter({ forceZip64: !!opts.forceZip64 });
    const entries = [];
    const seen = new Set();
    const files = [];
    let done = 0;
    const total = items.reduce((s, it) => s + Object.keys(it.variants || {}).length, 0);
    for (const it of items) {
      if (!HASH_RE.test(it.hash)) throw new Error('bad texture hash ' + it.hash);
      if (seen.has(it.hash)) throw new Error('texture twice in pack: ' + it.hash);
      seen.add(it.hash);
      const e = { hash: it.hash };
      e.category = CATEGORIES.indexOf(it.category) >= 0 ? it.category : 'unknown';
      if (it.kind) e.kind = KINDS.indexOf(it.kind) >= 0 ? it.kind : 'manual';
      e.priority = it.priority === 'fallback' ? 'fallback' : 'normal';
      if (it.orig) e.orig = { w: it.orig.w, h: it.orig.h, fmt: it.orig.fmt || undefined };
      e.variants = {};
      for (const slot of ['x2', 'x4']) {
        let v = it.variants && it.variants[slot];
        if (!v) continue;
        if (!v.rgba && typeof v.load === 'function') v = Object.assign({ fmt: v.fmt }, await v.load()); // lazy (big packs)
        if (it.orig) {
          const ow = it.orig.w, oh = it.orig.h;
          if (v.w * oh !== v.h * ow || v.w < ow) throw new Error(it.hash + ' ' + slot + ': size ' + v.w + 'x' + v.h + ' does not fit ' + ow + 'x' + oh);
        }
        const enc = await DDS.encodeDDS(v.rgba, v.w, v.h, v.fmt || 'RGBA8', { yieldFn: opts.yieldFn });
        const file = slot + '/' + it.hash + '.dds';
        const sha = await B.sha256Hex(enc.bytes);
        files.push({ file, bytes: enc.bytes });
        e.variants[slot] = { file, w: enc.w, h: enc.h, fmt: enc.fmt, mips: enc.mips, sha256: sha };
        done++;
        if (opts.onProgress) opts.onProgress(done, total, it.hash + ' ' + slot);
        if (opts.yieldFn) await opts.yieldFn();
      }
      if (!Object.keys(e.variants).length) throw new Error(it.hash + ': no 2x or 4x image');
      entries.push(e);
    }
    const manifest = makeManifest(meta, entries);
    await zw.add('manifest.json', B.utf8(JSON.stringify(manifest, null, 2) + '\n'), 8);
    if (opts.readme !== false) await zw.add('readme.txt', B.utf8(readmeText(meta, entries.length)), 8);
    files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    for (const f of files) {
      await zw.add(f.file, f.bytes, 0);
      f.bytes = null;
    }
    return { blob: zw.finish(), manifest };
  }

  // ---------------------------------------------------------------- validate
  function F(level, rule, reason, detail) { return { level, rule, reason, detail: detail || '' }; }
  function findingText(f) { return f.level + ' ' + f.rule + ' ' + f.reason + (f.detail ? ' ' + f.detail : ''); }
  function verdict(fs) {
    if (fs.some((f) => f.level === 'red')) return 'red';
    if (fs.some((f) => f.level === 'yellow')) return 'yellow';
    return 'green';
  }

  // Validate a .sbpack (Blob/File). opts.game: 'sb' | 'loc' (V2 against the
  // chosen game, by family). Returns {findings, manifest, entries, verdict}.
  async function validatePack(blob, opts) {
    opts = opts || {};
    const out = [];
    let zr;
    try { zr = await new Z.ZipReader(blob).open(); } catch (e) {
      out.push(F('red', 'V1', 'not_zip', String(e.message || e)));
      return { findings: out, manifest: null, entries: [], verdict: 'red' };
    }
    const names = zr.entries.filter((e) => !e.isDir).map((e) => e.name);
    for (const e of zr.entries) {
      if (e.flags & 1) out.push(F('red', 'V3', 'zip_encrypted', e.name));
    }
    for (const n of names) {
      const r = checkPath(n);
      if (r) out.push(F('red', 'V3', r, n));
      if (!suffixOk(n)) out.push(F('red', 'V3', 'deny_suffix', n));
    }
    const has = (n) => zr.has(n) && !zr.entry(n).isDir;
    if (!has('manifest.json')) {
      out.push(F('red', 'V1', 'missing_manifest'));
      return { findings: out, manifest: null, entries: [], verdict: 'red' };
    }
    let m;
    try { m = JSON.parse(B.fromUtf8(await zr.read('manifest.json'))); } catch (e) { m = null; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      out.push(F('red', 'V1', 'manifest_not_json'));
      return { findings: out, manifest: null, entries: [], verdict: 'red' };
    }
    const rep = (v) => JSON.stringify(v === undefined ? null : v);
    if (m.format !== 'sbpack') out.push(F('red', 'V1', 'bad_format', rep(m.format)));
    if (m.format_version !== 1) out.push(F('red', 'V1', 'bad_format_version', rep(m.format_version)));
    for (const f of ['id', 'name', 'version', 'type', 'author', 'license', 'game', 'hash_algo']) {
      if (!(f in m)) out.push(F('red', 'V1', 'missing_field', f));
    }
    if ('id' in m && !(typeof m.id === 'string' && ID_RE.test(m.id))) out.push(F('red', 'V1', 'bad_id', rep(m.id)));
    if ('version' in m && !(typeof m.version === 'string' && SEMVER_RE.test(m.version))) out.push(F('red', 'V1', 'bad_version', rep(m.version)));
    if (m.type !== 'texture' && m.type !== 'effect') out.push(F('red', 'V1', 'bad_type', rep(m.type)));
    if (m.hash_algo !== 'sbt1-fnv64') out.push(F('red', 'V1', 'bad_hash_algo', rep(m.hash_algo)));
    for (const f of linkFindings(m.links)) out.push(f);
    const gd = (m.game && typeof m.game === 'object' && !Array.isArray(m.game)) ? m.game : {};
    const fam = own(FAMILY_TO_GAME, gd.family);
    if ('family' in gd && !fam) out.push(F('red', 'V1', 'bad_game', 'family'));
    const xl = gd.xbe_sha256;
    if (Array.isArray(xl) && xl.length) {
      if (xl.some((s) => typeof s !== 'string' || !SHA_RE.test(s))) out.push(F('red', 'V1', 'bad_game', 'xbe_sha256 hex'));
    } else if (!fam || ('xbe_sha256' in gd && !Array.isArray(xl))) {
      out.push(F('red', 'V1', 'bad_game', 'xbe_sha256'));
    }
    if (isGame(opts.game)) {
      if (fam) {
        if (FAMILY_TO_GAME[gd.family] !== opts.game) out.push(F('red', 'V2', 'game_mismatch', 'pack is for ' + GAMES[FAMILY_TO_GAME[gd.family]].name));
      } else {
        // Without "family" only the launcher can compare the game version hash.
        out.push(F('yellow', 'V2', 'game_unchecked', 'no game.family; the launcher checks the game version'));
      }
    }
    let entries = [];
    if ('entries' in m && 'entries_file' in m) out.push(F('red', 'V1', 'entries_and_file'));
    else if ('entries_file' in m) {
      const ef = m.entries_file;
      if (typeof ef !== 'string' || checkPath(ef) || !has(ef)) out.push(F('red', 'V1', 'entries_file_missing'));
      else {
        let d = null;
        try { d = JSON.parse(B.fromUtf8(await zr.read(ef))); } catch (e) { d = null; }
        if (!d || typeof d !== 'object' || !Array.isArray(d.entries)) out.push(F('red', 'V1', 'entries_file_not_json'));
        else entries = d.entries;
      }
    } else if (!Array.isArray(m.entries)) out.push(F('red', 'V1', 'entries_not_list'));
    else entries = m.entries;

    const seen = new Set();
    const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      const tag = 'entries[' + idx + ']';
      if (!e || typeof e !== 'object' || Array.isArray(e)) { out.push(F('red', 'V1', 'bad_entry', tag)); continue; }
      const hh = e.hash;
      if (typeof hh !== 'string' || !HASH_RE.test(hh)) { out.push(F('red', 'V1', 'bad_hash', tag + ' ' + rep(hh))); continue; }
      if (seen.has(hh)) out.push(F('red', 'V10', 'dup_hash', hh));
      seen.add(hh);
      if (e.category && CATEGORIES.indexOf(e.category) < 0) out.push(F('yellow', 'V12', 'unknown_category', hh + ' ' + e.category));
      if ('kind' in e && KINDS.indexOf(e.kind) < 0) out.push(F('red', 'V1', 'bad_kind', hh + ' ' + rep(e.kind)));
      const pri = 'priority' in e ? e.priority : 'normal';
      if (pri !== 'normal' && pri !== 'fallback') out.push(F('red', 'V1', 'bad_priority', hh + ' ' + rep(e.priority)));
      const v = e.variants;
      if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length) { out.push(F('red', 'V1', 'no_variants', hh)); continue; }
      for (const s of Object.keys(v)) if (s !== 'x2' && s !== 'x4') out.push(F('red', 'V1', 'bad_slot', hh + ' ' + s));
      const orig = (e.orig && typeof e.orig === 'object') ? e.orig : {};
      const ow = orig.w, oh = orig.h;
      for (const slot of ['x2', 'x4']) {
        const vv = v[slot];
        if (vv === undefined || vv === null) continue;
        const vtag = hh + ' ' + slot;
        if (typeof vv !== 'object' || Array.isArray(vv)) { out.push(F('red', 'V1', 'bad_variant', vtag)); continue; }
        for (const f of ['file', 'w', 'h', 'fmt', 'mips', 'sha256']) {
          if (!(f in vv)) out.push(F('red', 'V1', 'missing_variant_field', vtag + ' ' + f));
        }
        const fn = vv.file;
        if (typeof fn !== 'string' || checkPath(fn)) { out.push(F('red', 'V3', 'bad_variant_path', vtag)); continue; }
        if (!has(fn)) { out.push(F('red', 'V4', 'file_missing', vtag + ' ' + fn)); continue; }
        if (fn.toLowerCase().endsWith('.dds') && zr.entry(fn).method !== 0) out.push(F('red', 'V11', 'dds_not_stored', vtag));
        let data;
        try { data = await zr.read(fn); } catch (ex) { out.push(F('red', 'V4', 'file_unreadable', vtag)); continue; }
        if ((await B.sha256Hex(data)) !== vv.sha256) out.push(F('red', 'V9', 'sha_mismatch', vtag));
        if (!fn.toLowerCase().endsWith('.dds')) continue;
        let di;
        try { di = DDS.parseDDS(data); } catch (ex) { out.push(F('red', 'V5', 'dds_bad_header', vtag + ' ' + ex.message)); continue; }
        // Older tools wrote BC3 for DXT3 files; the client loads by the header (BC2), so this is a hint only.
        if (vv.fmt === 'BC3' && (di.fourcc === 'DXT3' || di.fourcc === 'DXT2')) out.push(F('yellow', 'V5', 'fmt_dxt3_bc3', vtag + ' manifest=BC3 dds=DXT3(BC2)'));
        else if (vv.fmt !== di.fmt) out.push(F('red', 'V5', 'fmt_mismatch', vtag + ' manifest=' + vv.fmt + ' dds=' + di.fmt));
        if (vv.w !== di.w || vv.h !== di.h) out.push(F('red', 'V5', 'size_mismatch', vtag + ' manifest=' + vv.w + 'x' + vv.h + ' dds=' + di.w + 'x' + di.h));
        if (vv.mips !== di.mips) out.push(F('yellow', 'V8', 'mips_mismatch', vtag + ' manifest=' + vv.mips + ' dds=' + di.mips));
        else if (di.mips < 1 || di.mips > DDS.fullChain(di.w, di.h)) out.push(F('yellow', 'V8', 'mips_implausible', vtag + ' mips=' + di.mips));
        if (isInt(ow) && isInt(oh) && ow > 0 && oh > 0) {
          if (di.w * oh !== di.h * ow || di.w < ow) {
            out.push(F('red', 'V6', 'aspect_mismatch', vtag + ' dds=' + di.w + 'x' + di.h + ' orig=' + ow + 'x' + oh));
          } else {
            const f = slot === 'x2' ? 2 : 4;
            if (di.w !== ow * f || di.h !== oh * f) out.push(F('yellow', 'V7', 'size_not_factor', vtag + ' dds=' + di.w + 'x' + di.h + ' orig=' + ow + 'x' + oh));
          }
        }
      }
    }
    if (m.type === 'texture' && has('params.json')) out.push(F('yellow', 'V13', 'params_ignored', 'params.json in texture pack'));
    return { findings: out, manifest: m, entries, verdict: verdict(out) };
  }

  // Several packs in load order (top wins): which hashes are covered.
  // packs: [{label, entries}] -> {perPack:[{label, total, covered, coveredBy:{label:n}}], shared:n}
  function overlap(packs) {
    const owner = new Map();
    const res = packs.map((p) => ({ label: p.label, total: 0, covered: 0, coveredBy: {} }));
    for (const pass of ['normal', 'fallback']) {
      packs.forEach((p, i) => {
        for (const e of p.entries || []) {
          if (!e || typeof e.hash !== 'string') continue;
          if ((e.priority === 'fallback' ? 'fallback' : 'normal') !== pass) continue;
          res[i].total++;
          const o = owner.get(e.hash);
          if (o === undefined) owner.set(e.hash, i);
          else if (o !== i) { res[i].covered++; res[i].coveredBy[packs[o].label] = (res[i].coveredBy[packs[o].label] || 0) + 1; }
        }
      });
    }
    return { perPack: res, shared: res.reduce((s, r) => s + r.covered, 0) };
  }

  const api = { isGame, HASH_RE, SHA_RE, SEMVER_RE, ID_RE, GB_MOD_RE, LINK_RE, cleanLinks, linkFindings, CATEGORIES, KINDS, VFMT, GAMES, TOOL_NAME, TOOL_VERSION,
    slug, makeId, checkPath, suffixOk, makeManifest, checkMeta, readmeText, buildPack,
    validatePack, verdict, findingText, overlap };
  if (NODE) module.exports = api;
  else NS.sbpack = api;
})();
