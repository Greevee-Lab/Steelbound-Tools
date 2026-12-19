// SPDX-License-Identifier: GPL-3.0-or-later
// parts.js - big texture packs as several parts ("Part 1 of 3"), each a
// complete, independently valid .sbpack (PACK_FORMAT version 1, no new
// fields): own id <id>.part<n>, same version, disjoint textures. Plans the
// split by category and size (exact DDS sizes), keeps the texture -> part
// assignment stable across versions, tells which parts changed, and prepares
// the GameBanana upload folder for all parts. Offline only, no network.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : globalThis.SBTS;
  const B = NODE ? require('./bytes.js') : NS.bytes;
  const Z = NODE ? require('./zip.js') : NS.zip;
  const P = NODE ? require('./sbpack.js') : NS.sbpack;
  const DDS = NODE ? require('./dds.js') : NS.dds;
  const SH = NODE ? require('./share.js') : NS.share;

  const MB = 1000000; // decimal megabytes: the smaller reading of "1.4 GB"
  const DEFAULT_LIMIT_MB = 1400;
  const MIN_LIMIT_MB = 0.05;
  // Room kept free in every part for README + LICENSE + zip headers of the
  // upload zip: 0.2 % of the limit, at least 16 KiB, at most 256 KiB.
  const RESERVE_MIN = 16 * 1024, RESERVE_MAX = 256 * 1024;
  const reserve = (limit) => Math.min(RESERVE_MAX, Math.max(RESERVE_MIN, Math.ceil(limit * 0.002)));
  // Manifest header, readme.txt and zip end records of one part.
  const PACK_FIXED_BYTES = 8 * 1024;
  // Per texture: manifest entry (uncompressed upper bound) + zip headers per file.
  const ENTRY_BYTES = 700;
  const FILE_BYTES = 200;
  const LAUNCHER_MAX_PACKS = 32; // pack slots in the launcher's list
  const MANY_PARTS = 8;
  const PART_RE = /\.part([1-9][0-9]{0,2})$/;
  // Parts are grouped in this order, so a part makes sense on its own
  // (HUD and cockpit together, terrain together, ...).
  const CAT_ORDER = ['font_hud', 'menu', 'cockpit', 'vehicles', 'effects', 'world', 'ground', 'buildings', 'unknown'];
  const CAT_LABEL = {
    font_hud: 'HUD & fonts', menu: 'Menus', cockpit: 'Cockpit', vehicles: 'Vehicles', effects: 'Effects',
    world: 'World', ground: 'Ground', buildings: 'Buildings', unknown: 'Other',
  };
  const normCat = (c) => (c === 'effect' ? 'effects' : (CAT_ORDER.indexOf(c) >= 0 ? c : 'unknown'));
  const catRank = (c) => CAT_ORDER.indexOf(normCat(c));

  // ---------------------------------------------------------------- sizes
  // Exact size of the DDS file the studio writes (128-byte header + full mip chain).
  function ddsBytes(w, h, fmt) {
    let n = 128 + DDS.levelBytes(fmt, w, h);
    while (w > 1 || h > 1) {
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
      n += DDS.levelBytes(fmt, w, h);
    }
    return n;
  }
  // item: {hash, category, variants: {x2: {w, h, fmt}, x4: {...}}} -> bytes in a pack
  function itemBytes(it) {
    let n = ENTRY_BYTES;
    for (const s of ['x2', 'x4']) {
      const v = it.variants && it.variants[s];
      if (!v) continue;
      n += FILE_BYTES + ddsBytes(v.w, v.h, v.fmt || 'RGBA8');
    }
    return n;
  }
  function limitBytes(limitMb) {
    const mb = Number(limitMb);
    if (!(mb >= MIN_LIMIT_MB)) throw new Error('size per part must be at least ' + MIN_LIMIT_MB + ' MB');
    return Math.floor(mb * MB);
  }
  // Room for textures in one part.
  function capacity(limit) { return limit - reserve(limit) - PACK_FIXED_BYTES; }

  // ---------------------------------------------------------------- plan
  // items: [{hash, category, bytes}] (bytes from itemBytes)
  // opts: {limit (bytes of a part file incl. reserve), prev: {assign: {hash: partNo}}}
  // -> {parts: [{no, hashes, bytes, cats}], moved, kept, added, renumbered}
  // Rules: every texture in exactly one part; textures keep their part from
  // the previous version while it has room; new textures go to a part that
  // already holds their category, else into a part with room for the whole
  // category, else into new parts; a category is split only when it does not
  // fit into one part.
  function planParts(items, opts) {
    opts = opts || {};
    const cap = capacity(opts.limit);
    if (!(cap > 0)) throw new Error('size per part is too small');
    const seen = new Set();
    for (const it of items) {
      if (!it || typeof it.hash !== 'string' || !P.HASH_RE.test(it.hash)) throw new Error('bad texture hash ' + (it && it.hash));
      if (seen.has(it.hash)) throw new Error('texture twice: ' + it.hash);
      seen.add(it.hash);
      if (!(it.bytes > 0)) throw new Error(it.hash + ': unknown size');
    }
    const big = items.filter((it) => it.bytes > cap);
    if (big.length) {
      const e = new Error(big.length + ' texture(s) are larger than one part (' + big.map((b) => b.hash).slice(0, 3).join(', ') + '); raise the size per part');
      e.tooBig = big.map((b) => b.hash);
      throw e;
    }
    const byOrder = (a, b) => (catRank(a.category) - catRank(b.category)) || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
    const parts = [];
    const part = (i) => {
      while (parts.length <= i) parts.push({ items: [], bytes: 0 });
      return parts[i];
    };
    const put = (p, it) => { p.items.push(it); p.bytes += it.bytes; };
    const assign = (opts.prev && opts.prev.assign) || {};
    // 1. keep previous assignments while they fit
    const kept = [], rest = [];
    const prevGroups = new Map();
    for (const it of items) {
      const no = assign[it.hash];
      if (Number.isInteger(no) && no >= 1 && no <= 999) {
        if (!prevGroups.has(no)) prevGroups.set(no, []);
        prevGroups.get(no).push(it);
      } else rest.push(it);
    }
    let moved = 0;
    const maxPrev = prevGroups.size ? Math.max.apply(null, Array.from(prevGroups.keys())) : 0;
    if (maxPrev) part(maxPrev - 1);
    for (const no of Array.from(prevGroups.keys()).sort((a, b) => a - b)) {
      const p = part(no - 1);
      for (const it of prevGroups.get(no).sort(byOrder)) {
        if (p.bytes + it.bytes <= cap) { put(p, it); kept.push(it); } else { rest.push(it); moved++; }
      }
    }
    // 2. place the rest by category
    const groups = new Map();
    for (const it of rest.sort(byOrder)) {
      const c = normCat(it.category);
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(it);
    }
    const hasCat = (p, c) => p.items.some((x) => normCat(x.category) === c);
    for (const c of CAT_ORDER) {
      let list = groups.get(c);
      if (!list) continue;
      // a) parts that already hold this category
      const left = [];
      for (const it of list) {
        const p = parts.find((q) => hasCat(q, c) && q.bytes + it.bytes <= cap);
        if (p) put(p, it); else left.push(it);
      }
      list = left;
      if (!list.length) continue;
      const size = list.reduce((s, it) => s + it.bytes, 0);
      // b) the whole rest of the category into one part with room (empty parts first)
      if (size <= cap) {
        let p = parts.find((q) => !q.items.length) || parts.find((q) => q.bytes + size <= cap);
        if (!p) p = part(parts.length);
        for (const it of list) put(p, it);
        continue;
      }
      // c) too big for one part: the last part's room and new parts, filled
      //    largest texture first (first fit), so the category needs few parts
      const pool = parts.length ? [parts[parts.length - 1]] : [];
      const bySize = list.slice().sort((x, y) => (y.bytes - x.bytes) || (x.hash < y.hash ? -1 : 1));
      for (const it of bySize) {
        let p = pool.find((q) => q.bytes + it.bytes <= cap);
        if (!p) { p = parts.find((q) => !q.items.length) || part(parts.length); pool.push(p); }
        put(p, it);
      }
    }
    // 3. drop parts that became empty; a gap in the middle renumbers the parts after it
    const out = parts.filter((p) => p.items.length);
    // an empty part before a filled one: the parts after it get new numbers (ids)
    const lastFull = parts.map((p) => p.items.length > 0).lastIndexOf(true);
    const renumbered = parts.slice(0, lastFull + 1).some((p) => !p.items.length);
    if (out.length > LAUNCHER_MAX_PACKS) {
      throw new Error(out.length + ' parts – more than the ' + LAUNCHER_MAX_PACKS + ' pack places of the launcher; raise the size per part');
    }
    return {
      parts: out.map((p, i) => {
        const cats = {};
        for (const it of p.items) { const c = normCat(it.category); cats[c] = (cats[c] || 0) + 1; }
        return { no: i + 1, hashes: p.items.map((x) => x.hash), bytes: p.bytes + PACK_FIXED_BYTES, cats };
      }),
      kept: kept.length, moved, added: items.length - kept.length - moved, renumbered,
    };
  }
  // {hash: partNo} of a plan (stored in the pack project).
  function assignmentOf(plan) {
    const a = {};
    for (const p of plan.parts) for (const h of p.hashes) a[h] = p.no;
    return a;
  }
  function catList(cats) {
    return Object.keys(cats).sort((a, b) => catRank(a) - catRank(b)).map((c) => CAT_LABEL[c] || c).join(', ');
  }

  // ---------------------------------------------------------------- meta per part
  const baseId = (id) => String(id || '').replace(PART_RE, '');
  const partNo = (id) => { const m = PART_RE.exec(String(id || '')); return m ? Number(m[1]) : 0; };
  const partId = (id, no) => baseId(id) + '.part' + no;
  // Number of parts from a part's name "… (Part 2 of 3)" (0 when unknown).
  const partCount = (m) => { const r = /\(Part [0-9]+ of ([0-9]+)\)$/.exec(String(m && m.name || '')); return r ? Number(r[1]) : 0; };
  // One line per part for descriptions and readmes.
  function partLines(id, plan) {
    return plan.parts.map((p) => '  Part ' + p.no + ': ' + partId(id, p.no) + ' – ' + catList(p.cats) + ' (' + p.hashes.length + ' textures)');
  }
  // meta of the whole pack -> meta of part no (same version, author, license).
  // links.gamebanana is the part's own page (pages[no]); a page of the whole
  // pack is never copied into the parts – every part has its own page.
  function partMeta(meta, plan, no, pages) {
    const n = plan.parts.length;
    const desc = [meta.description ? String(meta.description).trim() : '',
      'Part ' + no + ' of ' + n + '. Install all parts:', ...partLines(meta.id, plan)].filter(Boolean).join('\n');
    const links = Object.assign({}, meta.links && typeof meta.links === 'object' ? meta.links : {});
    delete links.gamebanana;
    const page = pages && pages[no] ? SH.normGbUrl(pages[no]).url : '';
    if (page) links.gamebanana = page;
    return Object.assign({}, meta, { id: partId(meta.id, no), name: meta.name + ' (Part ' + no + ' of ' + n + ')', description: desc,
      links: Object.keys(links).length ? links : null });
  }

  // ---------------------------------------------------------------- pages
  // Every part has its own GameBanana page: the launcher 0.10.0 checks one
  // page per installed pack for updates and compares with the newest file of
  // that page. pages: {1: url, 2: url, …} or [url1, url2, …] (empty = no page
  // yet) -> {pages: {no: normalized url}, errors}
  function normPages(pages) {
    const out = {}, errors = [];
    const src = Array.isArray(pages) ? Object.fromEntries(pages.map((u, i) => [i + 1, u]))
      : (pages && typeof pages === 'object' ? pages : {});
    for (const k of Object.keys(src)) {
      const no = Number(k);
      if (!Number.isInteger(no) || no < 1 || no > LAUNCHER_MAX_PACKS || typeof src[k] !== 'string') continue;
      const r = SH.normGbUrl(src[k]);
      if (r.error) errors.push('Part ' + no + ': ' + r.error);
      else if (r.url) out[no] = r.url;
    }
    const seen = new Map();
    for (const no of Object.keys(out).map(Number).sort((a, b) => a - b)) {
      if (seen.has(out[no])) errors.push('Part ' + seen.get(out[no]) + ' and part ' + no + ' have the same page. Every part needs its own GameBanana page.');
      else seen.set(out[no], no);
    }
    return { pages: out, errors };
  }
  // Pack project: remember the page of each part (valid addresses only).
  function setProjectPages(projects, id, pages) {
    const out = Object.assign({}, projects || {});
    out[id] = Object.assign({ id, builds: [] }, out[id] || {}, { gbParts: normPages(pages).pages });
    return out;
  }
  // Pre-flight of the base id: <id>.part<n> must stay a valid id.
  function checkBaseId(id) {
    if (PART_RE.test(id)) return 'the pack id must not end in .part<n> – the studio adds it for each part';
    if (!P.ID_RE.test(partId(id, 1))) return 'pack id is not valid';
    return '';
  }

  // ---------------------------------------------------------------- versions
  // Fingerprint of a part's content (textures + image data), independent of
  // names and version: unchanged parts need no new upload.
  // m: the part's manifest – what an old file would show wrongly is part of
  // the fingerprint too: number of parts, pack name, author, license and the
  // creator's own description. Not the links: a part keeps its own page for
  // all versions, and adding the address later needs no new upload (the
  // launcher 0.10.0 knows the page of a download from the download itself).
  async function fingerprint(entries, m) {
    const lines = [];
    if (m) {
      const own = String(m.description || '').split(/\n?Part [0-9]+ of [0-9]+\. Install all parts:/)[0].trim();
      lines.push('#meta ' + JSON.stringify([partCount(m), baseName(m), m.author || '', m.license || '', own]));
    }
    for (const e of entries || []) {
      if (!e || typeof e.hash !== 'string') continue;
      for (const s of ['x2', 'x4']) {
        const v = e.variants && e.variants[s];
        if (v) lines.push(e.hash + ' ' + s + ' ' + v.sha256 + ' ' + (e.priority || 'normal') + ' ' + (e.category || ''));
      }
    }
    lines.sort();
    return (await B.sha256Hex(B.utf8(lines.join('\n')))).slice(0, 32);
  }
  // prev/cur: [{no, fp}] -> [{no, state: 'new'|'changed'|'unchanged'}] + removed part numbers
  function diffParts(prev, cur) {
    const old = new Map((prev || []).map((p) => [p.no, p]));
    const out = cur.map((p) => {
      const o = old.get(p.no);
      return { no: p.no, state: !o ? 'new' : (o.fp === p.fp ? 'unchanged' : 'changed'), since: o && o.fp === p.fp ? (o.since || o.version || '') : '' };
    });
    const nos = new Set(cur.map((p) => p.no));
    const removed = (prev || []).filter((p) => !nos.has(p.no)).map((p) => p.no);
    return { parts: out, removed };
  }
  // Project record: parts of the last build of a pack project (localStorage in the app).
  // The parts of the version before (a rebuild of the same version compares
  // with the version before that, not with itself).
  function previousParts(project, version) {
    const pp = project && project.parts;
    if (!pp) return null;
    if (pp.version === version) return { assign: pp.assign, list: pp.prevList || [], limitMb: pp.limitMb };
    return { assign: pp.assign, list: pp.list || [], limitMb: pp.limitMb };
  }
  function recordParts(projects, meta, limitMb, plan, built, date) {
    const out = Object.assign({}, projects || {});
    const old = out[meta.id] || {};
    const prevList = (previousParts(old, meta.version) || { list: [] }).list;
    const prevByNo = new Map(prevList.map((p) => [p.no, p]));
    const list = built.map((b) => {
      const o = prevByNo.get(b.no);
      const same = !!o && o.fp === b.fp;
      return { no: b.no, id: partId(meta.id, b.no), fp: b.fp, count: b.count, bytes: b.bytes, version: meta.version,
        since: same ? (o.since || o.version) : meta.version, state: !o ? 'new' : (same ? 'unchanged' : 'changed') };
    });
    const nos = new Set(list.map((p) => p.no));
    const removed = prevList.filter((p) => !nos.has(p.no)).map((p) => p.no);
    out[meta.id] = Object.assign({}, old, { parts: { limitMb: Number(limitMb), date: date || '', version: meta.version, assign: assignmentOf(plan), list, prevList, removed } });
    return out;
  }

  // ---------------------------------------------------------------- build
  // meta: pack info of the whole pack (base id). items: as for sbpack.buildPack,
  // each variant also with {w, h, fmt} (for the size plan before encoding).
  // opts: {limitMb, game, prev: project.parts, pages: {no: url} (own page per part), onProgress(done, total, what), yieldFn}
  // -> {plan, parts: [{no, meta, blob, manifest, res, fp, count, bytes}], overlap, diff, verdict}
  async function buildParts(meta, items, opts) {
    opts = opts || {};
    const bad = checkBaseId(meta.id);
    if (bad) throw new Error(bad);
    const errs = P.checkMeta(meta);
    if (errs.length) throw new Error('pack info: ' + errs.join('; '));
    const limit = limitBytes(opts.limitMb === undefined ? DEFAULT_LIMIT_MB : opts.limitMb);
    const byHash = new Map(items.map((it) => [it.hash, it]));
    const plan = planParts(items.map((it) => ({ hash: it.hash, category: it.category, bytes: itemBytes(it) })), { limit, prev: opts.prev });
    const total = items.reduce((s, it) => s + Object.keys(it.variants || {}).length, 0);
    const pg = normPages(opts.pages);
    if (pg.errors.length) throw new Error(pg.errors.join(' '));
    let base = 0;
    const parts = [];
    for (const p of plan.parts) {
      const pm = partMeta(meta, plan, p.no, pg.pages);
      const its = p.hashes.map((h) => byHash.get(h));
      const r = await P.buildPack(pm, its, {
        yieldFn: opts.yieldFn,
        onProgress: opts.onProgress ? (d, t, what) => opts.onProgress(base + d, total, 'part ' + p.no + ': ' + what) : null,
      });
      base += its.reduce((s, it) => s + Object.keys(it.variants || {}).length, 0);
      const res = await P.validatePack(r.blob, { game: opts.game || meta.game });
      if (r.blob.size > limit - reserve(limit)) res.findings.push({ level: 'red', rule: 'size', reason: 'part_too_big', detail: fmtMB(r.blob.size) + ' > ' + fmtMB(limit - reserve(limit)) });
      res.verdict = P.verdict(res.findings);
      parts.push({ no: p.no, meta: pm, blob: r.blob, manifest: r.manifest, res, fp: await fingerprint(r.manifest.entries, r.manifest), count: its.length, bytes: r.blob.size });
    }
    const overlap = P.overlap(parts.map((p) => ({ label: p.meta.id, entries: p.res.entries })));
    const prevList = opts.prev && opts.prev.list ? opts.prev.list : [];
    const diff = diffParts(prevList, parts);
    const verdict = overlap.shared ? 'red' : P.verdict(parts.map((p) => ({ level: p.res.verdict })));
    return { plan, parts, overlap, diff, verdict, limit };
  }

  // ---------------------------------------------------------------- GameBanana
  function fmtMB(n) { return (n / MB).toFixed(n < MB ? 2 : n < 10 * MB ? 1 : 0) + ' MB'; }
  function gameName(m) { return m && m.game && m.game.family === 'line-of-contact' ? 'Line of Contact' : 'Steel Battalion'; }
  function aiLine(share) {
    return share && share.ai === 'yes' ? 'AI usage: yes – AI tools were used to make some of these textures.'
      : 'AI usage: no – no AI tools were used to make these textures.';
  }
  const tidy = (lines) => lines.filter((l) => l !== null).filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  // parts: [{m (manifest), stats, file}] sorted by part number.
  // pages: {no: url} – every part has its own page; here: the part whose page
  // this text is for (its line says "this page").
  function partsTable(parts, pages, here) {
    return parts.map((p) => {
      const no = partNo(p.m.id);
      const where = !pages ? '' : ' – ' + (no === here ? 'this page' : (pages[no] || 'its own GameBanana page'));
      return '  Part ' + no + ' of ' + parts.length + ': ' + p.file + ' – ' + SH.packStats(p.m, p.m.entries).count +
        ' textures (' + catList(catsOf(p.m.entries)) + ')' + where;
    });
  }
  function catsOf(entries) {
    const c = {};
    for (const e of entries || []) { const k = normCat(e && e.category); c[k] = (c[k] || 0) + 1; }
    return c;
  }
  function baseName(m) { return String(m.name || '').replace(/ \(Part [0-9]+ of [0-9]+\)$/, ''); }
  const descName = (no) => 'description_part' + no + '_en.txt';
  // Description of the page of part no (every part has its own page; each
  // page names and links the other parts).
  function descriptionText(parts, share, no) {
    const m = parts[0].m, total = parts.reduce((s, p) => s + p.stats.count, 0);
    const pages = normPages(share && share.pages).pages;
    const me = parts.find((p) => partNo(p.m.id) === no) || parts[0];
    const userDesc = String(m.description || '').split('\nPart ')[0].replace(/^Part [0-9]+ of [0-9]+\..*$/s, '').trim();
    return tidy([
      baseName(m) + ' ' + m.version + ' – part ' + no + ' of ' + parts.length + ' – texture pack for ' + gameName(m),
      '',
      userDesc ? userDesc + '\n' : '',
      'This page holds part ' + no + ' of ' + parts.length + ': ' + me.stats.count + ' textures (' + catList(catsOf(me.m.entries)) + ').',
      'The whole pack replaces ' + total + ' textures in ' + parts.length + ' parts, each on its own GameBanana page:',
      ...partsTable(parts, pages, no),
      '',
      'Install all parts',
      '- Download the file of this page and of every other part page (each page holds only the current file of its part).',
      '- Steelbound launcher › Packs › "+ Add pack…" (or drop the files onto the launcher), once per part.',
      '- Then choose texture detail 2× or 4×. Texture packs are Experimental in the launcher.',
      '- The parts do not overlap, so their order on the Packs page does not matter.',
      '- Updates come per part: when a part changes, only its page gets a new file.',
      '',
      'Game: ' + gameName(m) + ' (Steelbound). Pack id of this part: ' + me.m.id + ' (all parts: ' + baseId(m.id) + '.part1 … .part' + parts.length + '), version ' + m.version + '.',
      'Credits: ' + ((share && share.credits) ? share.credits : m.author),
      'License: ' + m.license,
      aiLine(share),
      '',
      'Made with Steelbound Texture Studio. ' + SH.NO_HOSTING,
      '',
    ]);
  }
  function readmeText(p, parts, share) {
    const m = p.m, no = partNo(m.id);
    const pages = normPages(share && share.pages).pages;
    return tidy([
      m.name + ' ' + m.version,
      'Texture pack for ' + gameName(m) + ' (Steelbound .sbpack format) – part ' + no + ' of ' + parts.length + '.',
      '',
      'Install ALL parts of this pack (each part has its own GameBanana page):',
      ...partsTable(parts, pages, 0),
      '',
      'Pack id:  ' + m.id,
      'Author:   ' + m.author,
      'Credits:  ' + ((share && share.credits) ? share.credits : m.author),
      'License:  ' + m.license + ' – see LICENSE.txt',
      'Textures: ' + p.stats.count,
      aiLine(share),
      pages[no] ? 'Page:     ' + pages[no] : null,
      '',
      'Install: Steelbound launcher, page Packs, "+ Add pack…", and pick ' + p.file + ' (or this whole zip);',
      'do the same for every other part. Then choose texture detail 2× or 4×.',
      '',
      'The author is responsible for the content of this pack. ' + SH.NO_HOSTING,
      '',
    ]);
  }
  function checklistText(parts, share, opts) {
    opts = opts || {};
    const m = parts[0].m;
    const pages = normPages(share && share.pages).pages;
    const sub = SH.normSubmitUrl(share && share.submitUrl).url;
    const state = opts.changes || {};
    const missing = parts.map((p) => partNo(p.m.id)).filter((no) => !pages[no]);
    const lines = [
      'Share ' + baseName(m) + ' ' + m.version + ' (' + parts.length + ' parts) on GameBanana – checklist',
      '',
      'The studio prepares the files; you upload them yourself in your browser.',
      SH.NO_HOSTING,
      '',
      'Every part gets its OWN GameBanana page, and each page holds only the current file of its part.',
      '(The Steelbound launcher checks one page per installed pack for updates and compares with the newest file on that page.)',
      '',
    ];
    for (const p of parts) {
      const no = partNo(p.m.id);
      const st = state[no] || {};
      const note = st.state === 'unchanged' ? '   (unchanged since ' + (st.since || 'the last version') + ' – keep the file on its page)'
        : st.state === 'changed' ? '   (changed – replace the old file on its page)' : st.state === 'new' ? '   (new part)' : '';
      lines.push('Part ' + no + ' of ' + parts.length + ': ' + p.zip + ' (' + fmtMB(p.zipBytes) + ')' + note);
      if (pages[no]) lines.push('[ ] Open its page ' + pages[no] + ' and choose Edit.');
      else {
        lines.push(sub ? '[ ] New page: open the submission page ' + sub
          : '[ ] New page: ' + gameName(m) + ' has no GameBanana game page yet. Once it exists, open it and choose Submit › Mod.');
        lines.push('    Category: Texture Pack (' + gameName(m) + '). Title: ' + p.m.name + '.');
      }
      if (st.state === 'unchanged' && pages[no]) lines.push('[ ] Nothing to upload; keep the file that is there.');
      else lines.push('[ ] Upload ' + p.zip + ' exactly as it is' + (pages[no] ? ', then remove the older file of this part, so the page holds only this one.' : '.'));
      lines.push('[ ] Paste ' + descName(no) + ' into the description (it names and links the other parts).');
      lines.push('');
    }
    lines.push(
      'On every page:',
      (opts.ownPreviews ? '[ ] Add the images in preview/ (your own textures only) and your own in-game screenshots.'
        : '[ ] Add your own in-game screenshots as previews (no images from the original game).'),
      '[ ] License: ' + m.license + '.',
      '[ ] AI Usage: ' + (share && share.ai === 'yes' ? 'yes' : 'no') + ' (as in the description).',
      '[ ] Credits: ' + ((share && share.credits) ? share.credits : m.author) + '.',
      '',
      'The studio kept every zip below ' + fmtMB(opts.limit || DEFAULT_LIMIT_MB * MB) + ' (your setting). Check GameBanana\'s current upload rules.',
      opts.removed && opts.removed.length ? '[ ] Part ' + opts.removed.join(', ') + ' of the last version is gone: withdraw its page (or remove its file) – this version has no such part.' : null,
      missing.length ? '[ ] After creating the new page(s) of part ' + missing.join(', ') + ': paste each page address into the studio' : null,
      missing.length ? '    (one field per part), prepare again and paste the new descriptions on every page, so all pages link each other.' : null,
      missing.length ? '    The next build also writes each part\'s page into the part (launchers can then match manual installs).' : null,
      '',
      'Next version: build again from the same pack project. Textures stay in their part where possible;',
      'the studio tells you which parts changed, so you only replace the files on those pages.',
      '');
    return tidy(lines);
  }

  // packs: [{blob, name}] (all parts of one pack).
  // share: {ai, pages: {no: url} (own GameBanana page per part), credits, submitUrl, year}
  // opts: {limit (bytes per upload zip), changes: {no: {state, since}}, removed: [no], yieldFn}
  // -> {ok, errors, warnings, folder, files: [{path, data}], parts: [{no, id, zip, zipBytes, verdict}], verdicts}
  async function prepareGameBananaParts(packs, share, opts) {
    opts = opts || {};
    share = share || {};
    const limit = opts.limit || DEFAULT_LIMIT_MB * MB;
    const errors = [], warnings = [];
    const parts = [];
    for (const pk of packs) {
      const res = await P.validatePack(pk.blob, {});
      const m = res.manifest;
      if (!m) { errors.push(pk.name + ': not a valid pack'); continue; }
      const stats = SH.packStats(m, res.entries, pk.blob.size);
      parts.push({ blob: pk.blob, m: Object.assign({}, m, { entries: res.entries }), res, stats, file: m.id + '-' + m.version + '.sbpack' });
    }
    if (errors.length) return { ok: false, errors, warnings, files: [] };
    parts.sort((a, b) => partNo(a.m.id) - partNo(b.m.id));
    const m0 = parts[0].m;
    if (parts.some((p) => !partNo(p.m.id))) errors.push('Every file must be a part (id ending in .part1, .part2, …).');
    if (parts.some((p) => baseId(p.m.id) !== baseId(m0.id))) errors.push('The files belong to different packs (ids differ).');
    if (parts.some((p) => p.m.version !== m0.version)) errors.push('All parts must have the same version.');
    const want = partCount(m0) || parts.length;
    if (parts.length !== want || parts.some((p, i) => partNo(p.m.id) !== i + 1)) errors.push('Parts are missing: expected part 1 to ' + want + '.');
    const ov = P.overlap(parts.map((p) => ({ label: p.m.id, entries: p.res.entries })));
    if (ov.shared) errors.push(ov.shared + ' texture(s) are in more than one part.');
    const pg = normPages(share.pages);
    for (const e of pg.errors) errors.push(e);
    for (const no of Object.keys(pg.pages)) if (Number(no) > parts.length) errors.push('Part ' + no + ' has a page, but the pack has ' + parts.length + ' parts.');
    for (const p of parts) {
      const chk = SH.shareCheck(p.m, p.res.verdict, p.stats, Object.assign({}, share, { gb: pg.pages[partNo(p.m.id)] || '' }));
      for (const e of chk.errors) if (errors.indexOf(e) < 0) errors.push(e);
      for (const w of chk.warnings) {
        const t = /^The pack (carries|does not carry)/.test(w) ? 'Part ' + partNo(p.m.id) + ': ' + w : w;
        if (warnings.indexOf(t) < 0) warnings.push(t);
      }
    }
    if (parts.length > MANY_PARTS) warnings.push(parts.length + ' parts: each part takes one of the ' + LAUNCHER_MAX_PACKS + ' pack places in the launcher. A larger size per part makes fewer parts.');
    const verdicts = parts.map((p) => p.res.verdict);
    const base = { ok: false, errors, warnings, verdicts, manifest: m0 };
    if (errors.length) return Object.assign(base, { files: [] });
    const files = [];
    const folder = baseId(m0.id) + '-' + m0.version + '-gamebanana';
    const out = [];
    for (const p of parts) {
      p.zip = p.m.id + '-' + p.m.version + '.zip';
      const zw = new Z.ZipWriter();
      await zw.add(p.file, new Uint8Array(await p.blob.arrayBuffer()), 0);
      await zw.add('README.txt', B.utf8(readmeText(p, parts, share)), 8);
      await zw.add('LICENSE.txt', B.utf8(SH.licenseText(p.m, share.year)), 8);
      const blob = zw.finish();
      p.zipBytes = blob.size;
      if (blob.size > limit) errors.push(p.zip + ' is ' + fmtMB(blob.size) + ', more than the size per part (' + fmtMB(limit) + '). Build again with a smaller size per part.');
      files.push({ path: p.zip, data: blob });
      out.push({ no: partNo(p.m.id), id: p.m.id, zip: p.zip, zipBytes: blob.size, verdict: p.res.verdict });
      if (opts.yieldFn) await opts.yieldFn();
    }
    if (errors.length) return Object.assign(base, { files: [], parts: out });
    // previews: only the creator's own textures, from all parts
    const max = SH.PREVIEW.cols * SH.PREVIEW.rows * SH.PREVIEW.maxSheets;
    const owner = new Map();
    const all = [];
    for (const p of parts) for (const e of p.res.entries) { owner.set(e.hash, p); all.push(e); }
    const imgs = [];
    const readers = new Map();
    for (const e of SH.previewPick(all, max)) {
      const p = owner.get(e.hash);
      const v = e.variants.x4 || e.variants.x2;
      try {
        if (!readers.has(p)) readers.set(p, await new Z.ZipReader(p.blob).open());
        const zr = readers.get(p);
        if (!v || typeof v.file !== 'string' || !zr.has(v.file)) continue;
        const img = DDS.decodeDDSLevel0(await zr.read(v.file));
        imgs.push({ rgba: img.data, w: img.w, h: img.h });
      } catch (er) { /* formats the studio cannot decode: skip */ }
      if (opts.yieldFn) await opts.yieldFn();
    }
    for (const p of parts) files.push({ path: descName(partNo(p.m.id)), data: B.utf8(descriptionText(parts, share, partNo(p.m.id))) });
    files.push({ path: 'checklist.txt', data: B.utf8(checklistText(parts, share, { limit, changes: opts.changes, removed: opts.removed, ownPreviews: imgs.length > 0 })) });
    for (const s of await SH.previewSheets(imgs)) files.push({ path: s.name, data: s.png });
    return Object.assign(base, { ok: true, folder, files, parts: out, previews: imgs.length });
  }

  const api = { MB, DEFAULT_LIMIT_MB, MIN_LIMIT_MB, reserve, PACK_FIXED_BYTES, LAUNCHER_MAX_PACKS, MANY_PARTS, CAT_ORDER, CAT_LABEL, PART_RE,
    ddsBytes, itemBytes, limitBytes, capacity, planParts, assignmentOf, catList, baseId, partNo, partId, partCount, partLines, partMeta, checkBaseId,
    buildParts, normPages, setProjectPages, descName, fingerprint, diffParts, previousParts, recordParts, descriptionText, readmeText, checklistText, prepareGameBananaParts, fmtMB };
  if (NODE) module.exports = api;
  else NS.parts = api;
})();
