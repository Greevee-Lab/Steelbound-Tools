// SPDX-License-Identifier: GPL-3.0-or-later
// dump.js - read the texture dump that Steelbound writes with tex_dump=1:
// <folder>/dump/index.json + <hash>.png (Steel Battalion) and
// <folder>/loc/dump/... (Line of Contact). Nothing here contains game data;
// everything is read at run time from the player's own dump folder.
(function () {
  'use strict';

  const HASH_RE = /^[0-9a-f]{16}$/;
  // Categories the dump can report. "cpu" = written by the game at run time
  // (movies, text layers): the client never replaces those.
  const DUMP_CATEGORIES = ['font_hud', 'cockpit', 'ground', 'buildings', 'vehicles', 'effects', 'menu', 'world', 'cpu', 'unknown'];
  const CATEGORY_LABEL = {
    font_hud: 'HUD & fonts', cockpit: 'Cockpit', ground: 'Ground', buildings: 'Buildings', vehicles: 'Vehicles',
    effects: 'Effects', menu: 'Menus', world: 'World', cpu: 'Not replaceable', unknown: 'Other',
  };

  function num(v, d) { const n = typeof v === 'string' ? parseInt(v, v.startsWith('0x') ? 16 : 10) : v; return Number.isFinite(n) ? n : d; }

  function normEntry(o) {
    if (!o || typeof o !== 'object') return null;
    const hash = String(o.hash || '').toLowerCase();
    if (!HASH_RE.test(hash)) return null;
    const w = num(o.w !== undefined ? o.w : o.width, 0), h = num(o.h !== undefined ? o.h : o.height, 0);
    if (!w || !h) return null;
    const cpu = o.cpu === true || o.cpu === 'true' || o.category === 'cpu';
    let cat = typeof o.category === 'string' ? o.category : 'unknown';
    if (cpu) cat = 'cpu';
    if (DUMP_CATEGORIES.indexOf(cat) < 0) cat = 'unknown';
    let ak = o.alpha_kind;
    if (ak !== 'none' && ak !== '1bit' && ak !== 'full') ak = (o.alpha === true || o.alpha === 'true') ? 'full' : 'none';
    return {
      hash, w, h,
      file: typeof o.file === 'string' && o.file ? o.file : (typeof o.png === 'string' && o.png ? o.png : hash + '.png'),
      fmt: typeof o.fmt === 'string' ? o.fmt : (typeof o.format === 'string' ? o.format : ''),
      mips: num(o.mips, 1),
      alphaKind: ak,
      category: cat,
      catReason: typeof o.cat_reason === 'string' ? o.cat_reason : '',
      uses: num(o.uses, 0),
      draw2d: num(o.draw2d, 0),
      draw3d: num(o.draw3d, 0),
      src: typeof o.src === 'string' ? o.src : '',
      cpu,
    };
  }

  function parseJsonTolerant(text) {
    try { return JSON.parse(text); } catch (e) {
      try { return JSON.parse(text.replace(/\\(?!["\\/bfnrtu])/g, '\\\\')); } catch (e2) { return null; }
    }
  }

  // Game key from the dump header: Steelbound writes "game":"sb"|"loc" since
  // dump format 2; some older dumps say "line-of-contact". null = not stated.
  const GAME_ALIASES = { sb: 'sb', 'steel-battalion': 'sb', loc: 'loc', 'line-of-contact': 'loc' };
  function normGame(v) { return typeof v === 'string' ? (GAME_ALIASES[v.toLowerCase()] || null) : null; }

  // Header of index.json: {game, clientVersion, formatVersion}. Works with old
  // dumps (no header fields) and, from the first lines only, with files that
  // are not valid JSON.
  function parseIndexMeta(text) {
    let d = parseJsonTolerant(text);
    if (!d || Array.isArray(d) || typeof d !== 'object') {
      d = {};
      const head = String(text).slice(0, 2048);
      const g = /"game"\s*:\s*"([a-z-]{1,32})"/i.exec(head);
      if (g) d.game = g[1];
      const cv = /"client_version"\s*:\s*"([0-9A-Za-z.+-]{1,32})"/.exec(head);
      if (cv) d.client_version = cv[1];
      const fv = /"format_version"\s*:\s*(\d+)/.exec(head) || /"version"\s*:\s*(\d+)/.exec(head);
      if (fv) d.format_version = Number(fv[1]);
    }
    const fv = Number.isFinite(d.format_version) ? d.format_version : (Number.isFinite(d.version) ? d.version : 1);
    return {
      game: normGame(d.game),
      clientVersion: typeof d.client_version === 'string' ? d.client_version : '',
      formatVersion: fv,
    };
  }

  // index.json text -> entries. Tolerant: unescaped backslashes are repaired,
  // and as a last resort each line is parsed on its own (one texture per line).
  function parseIndex(text) {
    const d = parseJsonTolerant(text);
    let list = [];
    if (d && Array.isArray(d.textures)) list = d.textures;
    else if (Array.isArray(d)) list = d;
    else {
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim().replace(/,$/, '');
        if (!t.startsWith('{"hash"')) continue;
        try { list.push(JSON.parse(t.replace(/\\(?!["\\/bfnrtu])/g, '\\\\'))); } catch (e) { /* skip */ }
      }
    }
    const out = [], seen = new Set();
    for (const o of list) {
      const e = normEntry(o);
      if (e && !seen.has(e.hash)) { seen.add(e.hash); out.push(e); }
    }
    return out;
  }

  // Entries from bare file names (<hash>.png) when no index.json exists.
  // sizes: Map hash -> {w,h} read from the PNG headers.
  function entriesFromFiles(names, sizes) {
    const out = [];
    for (const n of names) {
      const m = /^([0-9a-f]{16})\.png$/i.exec(n);
      if (!m) continue;
      const hash = m[1].toLowerCase(), s = sizes.get(hash);
      if (!s) continue;
      out.push(normEntry({ hash, w: s.w, h: s.h, file: n, category: 'unknown' }));
    }
    return out.filter(Boolean);
  }

  // Which game a dump folder belongs to, from its path below the picked folder.
  // relDir: e.g. "dump", "loc/dump", "" (picked the dump folder itself).
  // pickedName: name of the folder the player picked.
  function guessGame(relDir, pickedName) {
    const parts = (relDir || '').toLowerCase().split('/').filter(Boolean);
    if (parts.indexOf('loc') >= 0) return 'loc';
    if (parts.length) return 'sb';
    const pn = (pickedName || '').toLowerCase();
    if (pn === 'loc') return 'loc';
    return null; // unknown: the player chooses
  }

  // Where to look for dumps below the picked folder.
  const CANDIDATE_DIRS = ['', 'dump', 'loc/dump', 'remaster/dump', 'remaster/loc/dump'];

  const api = { HASH_RE, DUMP_CATEGORIES, CATEGORY_LABEL, normEntry, parseIndex, parseIndexMeta, normGame, entriesFromFiles, guessGame, CANDIDATE_DIRS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { globalThis.SBTS = globalThis.SBTS || {}; globalThis.SBTS.dump = api; }
})();
