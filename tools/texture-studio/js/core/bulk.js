// SPDX-License-Identifier: GPL-3.0-or-later
// bulk.js - many textures at once, for external upscalers: export the
// originals as <hash>.png with a manifest.json and HOW-TO-UPSCALE.txt, and
// bring the upscaled files back. Shared by the page and the command line
// (cli/bulk-export.js, cli/build-pack.js), so both follow the same rules:
//
// - A file belongs to a texture through the 16-digit hash in its name; extra
//   text of upscalers (prefix, suffix, "_x4", "-4x", "_out", model names),
//   sub folders and upper/lower case do not matter.
// - The factor comes from the size: under 1.5x is refused (no upscale),
//   1.5x to under 3x fills the 2x slot, 3x and more the 4x slot. Exactly 2x /
//   4x is used as it is; other factors of the same shape are resized to the
//   slot (shrinking averages, growing is bicubic) and reported; another
//   shape is refused.
// - Alpha: "auto" uses the original alpha when the image has none, "orig"
//   always uses it, "image" keeps the image's own. An upscaled
//   <hash>.alpha.png (grey mask) is preferred over the original alpha.
//
// Imported files come from elsewhere: sizes are checked from the PNG header
// before anything is unpacked, and decoding has hard limits.
(function () {
  'use strict';
  const NODE = typeof module === 'object' && module.exports;
  const NS = NODE ? null : globalThis.SBTS;
  const PNG = NODE ? require('./png.js') : NS.png;
  const SC = NODE ? require('./scale.js') : NS.scale;
  const Z = NODE ? require('./zip.js') : NS.zip;
  const P = NODE ? require('./sbpack.js') : NS.sbpack;
  const DU = NODE ? require('./dump.js') : NS.dump;

  // 4x of a 2048 x 2048 atlas is 8192 px; nothing a pack can use is larger.
  const LIMITS = {
    maxSide: 8192,
    maxPixels: 8192 * 8192,
    maxFileBytes: 256 * 1024 * 1024, // one PNG file
    maxZipEntries: 100000,
    maxPathLength: 1024,
  };
  const EXPORT_FORMAT = 'steelbound-texture-export';
  const SLOTS = ['x2', 'x4'];
  const FACTOR = { x2: 2, x4: 4 };
  const MIN_FACTOR = 1.5;
  const ALPHA_MODES = ['auto', 'orig', 'image'];
  const GAME_NAME = { sb: 'Steel Battalion', loc: 'Line of Contact' };
  const MANIFEST = 'manifest.json';
  const HOWTO = 'HOW-TO-UPSCALE.txt';

  // ---------------------------------------------------------------- names
  function baseName(p) {
    const s = String(p || '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }
  // Relative path inside an export folder: plain names only, no way out.
  function safeRel(p) {
    if (typeof p !== 'string' || !p || p.length > 200) return false;
    if (p.indexOf('\\') >= 0 || p.indexOf(':') >= 0 || p.startsWith('/')) return false;
    return p.split('/').every((s) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s) && s !== '.' && s !== '..');
  }
  function exportFile(hash, category, byCategory, alpha) {
    const dir = byCategory && /^[a-z_]+$/.test(category || '') ? category + '/' : '';
    return dir + hash + (alpha ? '.alpha' : '') + '.png';
  }

  // Which known texture a file name belongs to. known: Set or Map of hashes.
  // -> {mask, hashes: [known hashes found], runs: [all 16-digit hex groups]}
  function matchName(p, known) {
    const base = baseName(p).toLowerCase();
    const stem = base.replace(/\.[a-z0-9]+$/, '');
    const hashes = [], runs = [];
    const re = /[0-9a-f]{16,}/g;
    let m;
    while ((m = re.exec(stem))) {
      const run = m[0];
      if (run.length === 16) runs.push(run);
      // longer hex groups ("<hash>4x"): every 16-digit window is tried
      for (let i = 0; i + 16 <= run.length; i++) {
        const h = run.slice(i, i + 16);
        if (known && known.has(h) && hashes.indexOf(h) < 0) hashes.push(h);
      }
    }
    const tokens = stem.split(/[^a-z0-9]+/);
    const mask = tokens.some((t) => /^alpha(mask)?$/.test(t)) || /[0-9a-f]{16}alpha/.test(stem);
    return { mask, hashes, runs };
  }

  // Slot for an image of size W x H made from an original w x h.
  // -> {ok, slot, factor, resized} or {ok: false, reason}
  function classify(w, h, W, H, limits) {
    const L = Object.assign({}, LIMITS, limits || {});
    if (!(W > 0 && H > 0)) return { ok: false, reason: 'bad_png' };
    if (W > L.maxSide || H > L.maxSide || W * H > L.maxPixels) return { ok: false, reason: 'too_large' };
    // same shape: at most one pixel off (rounding of the upscaler)
    if (Math.abs(W * h - H * w) > Math.max(w, h)) return { ok: false, reason: 'wrong_shape' };
    // factor rule: under 1.5x is no upscale, 1.5x to under 3x fills the 2x
    // slot, 3x and more the 4x slot
    const s = Math.sqrt((W / w) * (H / h));
    if (s < MIN_FACTOR) return { ok: false, reason: 'not_upscaled' };
    const slot = s < 3 ? 'x2' : 'x4';
    const f = FACTOR[slot];
    return { ok: true, slot, factor: Math.round(s * 100) / 100, resized: W !== w * f || H !== h * f };
  }

  // ---------------------------------------------------------------- export
  // entries: studio entries; opts: {byCategory, minSize, skipLocked (default
  // true), alphaSeparate, categoryOf(e)}
  function exportPlan(entries, opts) {
    const o = Object.assign({ byCategory: true, minSize: 0, skipLocked: true, alphaSeparate: false }, opts || {});
    const catOf = o.categoryOf || ((e) => e.category);
    const items = [], skipped = { small: 0, locked: 0 };
    const seen = new Set();
    for (const e of entries) {
      if (!e || !P.HASH_RE.test(e.hash) || seen.has(e.hash)) continue;
      if (o.skipLocked && e.cpu) { skipped.locked++; continue; }
      if (o.minSize && Math.max(e.w, e.h) < o.minSize) { skipped.small++; continue; }
      seen.add(e.hash);
      const category = e.cpu ? 'cpu' : (catOf(e) || 'unknown');
      const hasAlpha = e.alphaKind === '1bit' || e.alphaKind === 'full';
      items.push({ e, hash: e.hash, category, file: exportFile(e.hash, category, o.byCategory, false),
        alphaFile: o.alphaSeparate && hasAlpha ? exportFile(e.hash, category, o.byCategory, true) : null });
    }
    items.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    return { items, skipped, opts: o };
  }

  function manifestFor(game, plan, extra) {
    const o = plan.opts;
    return Object.assign({
      format: EXPORT_FORMAT,
      version: 1,
      game,
      game_name: GAME_NAME[game] || game,
      hash_algo: 'sbt1-fnv64',
      tool: P.TOOL_NAME + ' ' + P.TOOL_VERSION,
      note: 'Textures from your own copy of the game. Keep them to yourself; share only your own artwork.',
      options: { by_category: !!o.byCategory, alpha_separate: !!o.alphaSeparate, min_size: o.minSize || 0, skip_locked: !!o.skipLocked },
      textures: plan.items.map((it) => {
        const e = it.e;
        const t = { hash: it.hash, file: it.file, w: e.w, h: e.h, alpha: e.alphaKind === '1bit' || e.alphaKind === 'full' ? e.alphaKind : 'none',
          category: it.category, format: e.fmt || '' };
        if (it.alphaFile) t.alpha_file = it.alphaFile;
        if (e.atlasOf) t.tile_of = e.atlasOf;
        if (e.tiles && e.tiles.length) t.tiles = e.tiles.length;
        return t;
      }),
    }, extra || {});
  }

  function howToText(game, plan) {
    const n = plan.items.length, na = plan.items.filter((x) => x.alphaFile).length;
    const L = [
      'Steelbound Texture Studio ' + P.TOOL_VERSION + ' - how to upscale these textures',
      '',
      'This folder: ' + n + ' textures of ' + (GAME_NAME[game] || game) + ' as <hash>.png in their original size' +
        (plan.opts.byCategory ? ' (sub folders by category)' : '') + ', plus manifest.json.',
      'They come from your own copy of the game. Keep them to yourself.',
      '',
      '1. Upscale the PNG files with the tool of your choice, 2x or 4x',
      '   (4x is best; the studio makes the 2x image from it if you like).',
      '   Write the results into a NEW folder; keep this folder as it is.',
      '2. Keep the 16-digit hash in every file name. Additions are fine:',
      '   "upscaled_<hash>_x4_out.png" works, "texture1.png" does not.',
      '   Sub folders and upper/lower case do not matter.',
      '3. Keep the shape. Exactly 2x or 4x is best. Under 1.5x is refused,',
      '   1.5x to under 3x goes to 2x, 3x and more to 4x (resized when not exact).',
      '4. Transparency: many upscalers drop it. The studio puts the original',
      '   transparency back when an image has none.' + (na ? ' For better edges also upscale' : ''),
      na ? '   the ' + na + ' "<hash>.alpha.png" masks (grey, white = visible) with the same factor.' : null,
      '5. Text, HUD and gauges often look better with the studio\'s own',
      '   "Keep text crisp" (Bulk > Sharp scale many...) than with AI upscalers.',
      '6. Ground and terrain textures repeat (tile): use the tile / wrap / seamless',
      '   mode of your upscaler if it has one, or the edges show seams.',
      '',
      'Back into the studio: Bulk > Import upscaled folder... (or on the command',
      'line: node cli/build-pack.js <this folder> <upscaled folder> --out my.sbpack ...).',
      'The import report lists what was matched, skipped or refused.',
      '',
      'Scaled originals are still the game\'s artwork: when you share a pack,',
      'follow the rules of the site and say if AI was used.',
      '',
    ];
    return L.filter((x) => x !== null).join('\r\n');
  }

  // Files of this export already in the target folder. names: the files
  // there (paths with "/"); compared without upper/lower case.
  function exportClashes(plan, names) {
    const have = new Set(Array.from(names, (n) => String(n).toLowerCase()));
    const want = [MANIFEST, HOWTO];
    for (const it of plan.items) { want.push(it.file); if (it.alphaFile) want.push(it.alphaFile); }
    return want.filter((w) => have.has(w.toLowerCase()));
  }
  // Number of textures in an earlier manifest.json (null when unreadable).
  function manifestCount(text) {
    try { return parseManifest(text).textures.length; } catch (e) { return null; }
  }
  // What an export would overwrite, in one or two sentences.
  // oldCount: textures in the earlier manifest.json (null = none or unknown).
  function clashText(clashes, plan, oldCount) {
    const png = clashes.filter((c) => /\.png$/i.test(c)).length;
    const parts = [];
    if (png) parts.push(png + ' PNG file' + (png === 1 ? '' : 's'));
    if (clashes.indexOf(MANIFEST) >= 0) parts.push(MANIFEST + (oldCount !== null ? ' of an earlier export (' + oldCount + ' textures)' : ''));
    if (!parts.length) parts.push(clashes.length + ' file' + (clashes.length === 1 ? '' : 's'));
    let t = 'The folder already has ' + parts.join(' and ') + ' of this export; they would be overwritten.';
    if (oldCount !== null && oldCount > plan.items.length) t += ' This export has only ' + plan.items.length + ' textures: ' + MANIFEST + ' would then list only these.';
    return t;
  }

  // Grey mask of the alpha channel (opaque RGB, white = visible).
  function alphaMask(rgba) {
    const out = new Uint8Array(rgba.length);
    for (let i = 0; i < rgba.length; i += 4) { const a = rgba[i + 3]; out[i] = a; out[i + 1] = a; out[i + 2] = a; out[i + 3] = 255; }
    return out;
  }

  // manifest.json of an export -> {game, textures: [{hash, file, w, h, alpha,
  // category, format, alphaFile}]}. Strict: every known field is type-checked,
  // unknown or unsafe values throw (game only "sb" or "loc").
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function parseManifest(text) {
    let m;
    try { m = JSON.parse(text); } catch (e) { throw new Error('manifest.json: not JSON'); }
    if (!isObj(m) || m.format !== EXPORT_FORMAT || m.version !== 1) throw new Error('manifest.json: not a Texture Studio export (format ' + EXPORT_FORMAT + ' 1)');
    if (m.game !== 'sb' && m.game !== 'loc') throw new Error('manifest.json: game must be "sb" or "loc"');
    const str = (k, max) => { if (own(m, k) && (typeof m[k] !== 'string' || m[k].length > max)) throw new Error('manifest.json: ' + k + ' must be text'); };
    str('game_name', 100); str('tool', 100); str('note', 1000);
    if (own(m, 'hash_algo') && m.hash_algo !== 'sbt1-fnv64') throw new Error('manifest.json: hash_algo must be sbt1-fnv64');
    if (own(m, 'options')) {
      const op = m.options;
      if (!isObj(op)) throw new Error('manifest.json: options must be an object');
      for (const k of ['by_category', 'alpha_separate', 'skip_locked']) if (own(op, k) && typeof op[k] !== 'boolean') throw new Error('manifest.json: options.' + k + ' must be true or false');
      if (own(op, 'min_size') && !(Number.isInteger(op.min_size) && op.min_size >= 0 && op.min_size <= 4096)) throw new Error('manifest.json: options.min_size must be a whole number 0-4096');
    }
    if (!Array.isArray(m.textures)) throw new Error('manifest.json: no texture list');
    if (m.textures.length > LIMITS.maxZipEntries) throw new Error('manifest.json: more than ' + LIMITS.maxZipEntries + ' textures');
    const cats = DU.DUMP_CATEGORIES;
    const seen = new Set();
    const textures = m.textures.map((t, i) => {
      const bad = (what) => new Error('manifest.json: texture ' + (i + 1) + ': ' + what);
      if (!isObj(t)) throw bad('not an object');
      if (typeof t.hash !== 'string' || !P.HASH_RE.test(t.hash)) throw bad('bad hash');
      if (seen.has(t.hash)) throw bad('hash twice');
      seen.add(t.hash);
      if (!Number.isInteger(t.w) || !Number.isInteger(t.h) || t.w < 1 || t.h < 1 || t.w > 4096 || t.h > 4096) throw bad('bad size');
      if (!safeRel(t.file)) throw bad('unsafe file name');
      if (own(t, 'alpha_file') && !safeRel(t.alpha_file)) throw bad('unsafe alpha file name');
      if (own(t, 'alpha') && ['none', '1bit', 'full'].indexOf(t.alpha) < 0) throw bad('alpha must be none, 1bit or full');
      if (own(t, 'category') && (typeof t.category !== 'string' || cats.indexOf(t.category) < 0)) throw bad('unknown category');
      if (own(t, 'format') && (typeof t.format !== 'string' || !/^[A-Za-z0-9_#]{0,16}$/.test(t.format))) throw bad('bad format');
      if (own(t, 'tile_of') && (typeof t.tile_of !== 'string' || !P.HASH_RE.test(t.tile_of))) throw bad('bad tile_of');
      if (own(t, 'tiles') && !(Number.isInteger(t.tiles) && t.tiles >= 0 && t.tiles <= LIMITS.maxZipEntries)) throw bad('bad tiles');
      return { hash: t.hash, file: t.file, w: t.w, h: t.h, alphaKind: t.alpha === '1bit' || t.alpha === 'full' ? t.alpha : 'none',
        category: own(t, 'category') ? t.category : 'unknown', fmt: own(t, 'format') ? t.format : '',
        alphaFile: own(t, 'alpha_file') ? t.alpha_file : null, cpu: t.category === 'cpu' };
    });
    return { game: m.game, textures };
  }

  // ---------------------------------------------------------------- import
  function newReport() {
    return { files: 0, assigned: [], exists: [], unknown: [], ambiguous: [], ignored: [], wrongShape: [], tooLarge: [], notUpscaled: [],
      badPng: [], duplicates: [], resized: [], locked: [], masks: [], maskUnused: [], maskBad: [], derived: [], failed: [], cancelled: false };
  }
  function abortError() { const e = new Error('Cancelled'); e.name = 'AbortError'; return e; }

  // files: [{path, size, head() -> Uint8Array (at least 33 bytes), read() -> Uint8Array}]
  // entries: Map hash -> entry ({w, h, alphaKind, cpu})
  // opts: {overwrite, from4, has(hash, slot), signal, onProgress(done, total), yieldFn, limits}
  // -> {jobs: [{hash, e, slot, file, W, H, resized, factor, mask, derive2}], report}
  async function planImport(files, entries, opts) {
    const o = opts || {};
    const L = Object.assign({}, LIMITS, o.limits || {});
    const has = o.has || (() => false);
    const R = newReport();
    R.files = files.length;
    const groups = new Map();
    for (const f of files) {
      const name = String(f.path || '');
      const low = baseName(name).toLowerCase();
      if (name.length > L.maxPathLength) { R.ignored.push({ file: name.slice(0, 80) + '…', detail: 'name too long' }); continue; }
      if (!/\.png$/.test(low)) {
        R.ignored.push({ file: name, detail: low === MANIFEST.toLowerCase() || low === HOWTO.toLowerCase() ? 'export info' : 'not a PNG' });
        continue;
      }
      if (f.size > L.maxFileBytes) { R.tooLarge.push({ file: name, detail: 'file larger than ' + Math.round(L.maxFileBytes / 1048576) + ' MB' }); continue; }
      const m = matchName(name, entries);
      if (!m.hashes.length) { R.unknown.push({ file: name, detail: m.runs.length ? 'hash ' + m.runs[0] + ' is not in this game' : 'no texture hash in the name' }); continue; }
      if (m.hashes.length > 1) { R.ambiguous.push({ file: name, detail: 'several hashes: ' + m.hashes.join(', ') }); continue; }
      const hash = m.hashes[0];
      const e = entries.get(hash);
      if (e.cpu) { R.locked.push({ file: name, hash, detail: 'not replaceable' }); continue; }
      if (!groups.has(hash)) groups.set(hash, { color: [], mask: [] });
      groups.get(hash)[m.mask ? 'mask' : 'color'].push(f);
    }
    const jobs = [];
    const hashes = Array.from(groups.keys()).sort();
    let done = 0;
    for (const hash of hashes) {
      if (o.signal && o.signal.aborted) throw abortError();
      const g = groups.get(hash), e = entries.get(hash);
      const headOf = async (f) => {
        try { return PNG.pngSize(await f.head()); } catch (er) { return null; }
      };
      // alpha mask: one per texture, same shape
      let mask = null;
      if (g.mask.length > 1) R.duplicates.push({ file: g.mask.map((f) => f.path).join(' | '), hash, detail: 'several alpha masks, none used' });
      else if (g.mask.length === 1) {
        const f = g.mask[0], s = await headOf(f);
        const c = s ? classify(e.w, e.h, s.w, s.h, L) : { ok: false, reason: 'bad_png' };
        if (!c.ok && !(c.reason === 'not_upscaled' && s.w === e.w && s.h === e.h)) R.maskBad.push({ file: f.path, hash, detail: reasonText(c.reason) });
        else mask = { file: f, W: s.w, H: s.h };
      }
      // colour images per slot
      const bySlot = { x2: [], x4: [] };
      for (const f of g.color) {
        const s = await headOf(f);
        if (!s) { R.badPng.push({ file: f.path, hash, detail: 'not a PNG file' }); continue; }
        const c = classify(e.w, e.h, s.w, s.h, L);
        const dims = s.w + ' x ' + s.h + ' for ' + e.w + ' x ' + e.h;
        if (!c.ok) {
          const list = { too_large: R.tooLarge, wrong_shape: R.wrongShape, not_upscaled: R.notUpscaled }[c.reason] || R.badPng;
          list.push({ file: f.path, hash, detail: dims });
          continue;
        }
        bySlot[c.slot].push({ f, W: s.w, H: s.h, c });
      }
      let used = false;
      const slotJobs = {};
      for (const slot of SLOTS) {
        const list = bySlot[slot];
        if (!list.length) continue;
        if (list.length > 1) { R.duplicates.push({ file: list.map((x) => x.f.path).join(' | '), hash, slot, detail: list.length + ' images for ' + slot + ', none used' }); continue; }
        const x = list[0];
        if (has(hash, slot) && !o.overwrite) { R.exists.push({ file: x.f.path, hash, slot, detail: slot + ' image already there' }); continue; }
        slotJobs[slot] = { hash, e, slot, file: x.f, W: x.W, H: x.H, resized: x.c.resized, factor: x.c.factor, mask, derive2: false };
        used = true;
      }
      if (o.from4 && slotJobs.x4 && !slotJobs.x2 && !bySlot.x2.length && (!has(hash, 'x2') || o.overwrite)) slotJobs.x4.derive2 = true;
      for (const slot of SLOTS) if (slotJobs[slot]) jobs.push(slotJobs[slot]);
      if (mask && !used) R.maskUnused.push({ file: mask.file.path, hash, detail: 'no upscaled image for this mask' });
      done++;
      if (o.onProgress) o.onProgress(done, hashes.length);
      if (o.yieldFn && done % 16 === 0) await o.yieldFn();
    }
    return { jobs, report: R };
  }

  function reasonText(r) {
    return { too_large: 'too large', wrong_shape: 'other shape than the original', not_upscaled: 'too small to be an upscale (under 1.5x)', bad_png: 'not a PNG file' }[r] || r;
  }

  // Alpha of ref (rw x rh) at tw x th: cut-out (0/255) alpha stays hard
  // (nearest), soft alpha is scaled smoothly.
  function scaledAlpha(ref, rw, rh, tw, th, hard) {
    const grey = alphaMask(ref);
    const g = hard ? SC.nearest(grey, rw, rh, tw, th) : SC.resize(grey, rw, rh, tw, th, 'auto');
    const a = new Uint8Array(tw * th);
    for (let i = 0; i < a.length; i++) a[i] = g[i * 4];
    return a;
  }
  function hasZeroAlpha(rgba) {
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 0) return true;
    return false;
  }
  function setAlpha(rgba, a) {
    const out = new Uint8Array(rgba);
    for (let i = 0; i < a.length; i++) out[i * 4 + 3] = a[i];
    return out;
  }

  // Decode, check and fit one job -> {slot: {rgba, w, h, note}, x2?: {...}}.
  // io: {origRGBA() -> {w, h, data} (only read when needed)}; opts.alpha.
  async function materialize(job, io, opts) {
    const o = opts || {};
    const L = Object.assign({}, LIMITS, o.limits || {});
    const mode = ALPHA_MODES.indexOf(o.alpha) >= 0 ? o.alpha : 'auto';
    const e = job.e, f = FACTOR[job.slot], tw = e.w * f, th = e.h * f;
    const img = await PNG.decodePNG(await job.file.read(), { maxSide: L.maxSide, maxPixels: L.maxPixels });
    if (img.w !== job.W || img.h !== job.H) throw new Error('size changed while reading');
    const notes = [];
    const imgAlpha = PNG.alphaKind(img.data) !== 'none';
    let data = img.data;
    if (img.w !== tw || img.h !== th) { data = SC.resize(data, img.w, img.h, tw, th, 'auto'); notes.push('resized from ' + img.w + ' x ' + img.h); }
    const origAlpha = e.alphaKind === '1bit' || e.alphaKind === 'full';
    let useOrig = false, maskUsed = false;
    if (mode === 'orig') useOrig = true;
    else if (mode === 'auto') useOrig = !imgAlpha && origAlpha;
    if (useOrig) {
      if (!origAlpha) { if (imgAlpha) { data = SC.dropAlpha(data); notes.push('made opaque like the original'); } }
      else if (job.mask) {
        const mk = await PNG.decodePNG(await job.mask.file.read(), { maxSide: L.maxSide, maxPixels: L.maxPixels });
        const grey = new Uint8Array(mk.w * mk.h * 4);
        for (let i = 0; i < grey.length; i += 4) { const v = mk.data[i]; grey[i] = v; grey[i + 1] = v; grey[i + 2] = v; grey[i + 3] = 255; }
        const g = mk.w === tw && mk.h === th ? grey : SC.resize(grey, mk.w, mk.h, tw, th, 'auto');
        const a = new Uint8Array(tw * th);
        for (let i = 0; i < a.length; i++) a[i] = g[i * 4];
        data = setAlpha(data, a);
        maskUsed = true;
        notes.push('alpha from ' + baseName(job.mask.file.path));
      } else {
        const ref = await io.origRGBA(e);
        data = setAlpha(data, scaledAlpha(ref.data, ref.w, ref.h, tw, th, e.alphaKind === '1bit'));
        notes.push('alpha from the original');
      }
    }
    // the colour under fully transparent texels as in the original: additive
    // textures show it, and an outside upscaler (or the resize above) changes it
    let ref = null;
    const keepHidden = async (rgba, w, h) => {
      if (!origAlpha || !hasZeroAlpha(rgba)) return rgba;
      ref = ref || await io.origRGBA(e);
      return SC.restoreHidden(rgba, w, h, ref.data, ref.w, ref.h);
    };
    data = await keepHidden(data, tw, th);
    const out = {};
    out[job.slot] = { rgba: data, w: tw, h: th, note: notes.join(', ') };
    if (job.derive2) out.x2 = { rgba: await keepHidden(SC.resize(data, tw, th, e.w * 2, e.h * 2, 'auto'), e.w * 2, e.h * 2), w: e.w * 2, h: e.h * 2, note: 'made from the 4x image' };
    // the mask counts only when it was put in (not when the image keeps its
    // own alpha or the original has none)
    if (job.mask) out.maskUsed = maskUsed;
    return out;
  }

  function maskUnusedText(job) {
    const e = job.e;
    if (e.alphaKind !== '1bit' && e.alphaKind !== 'full') return 'not used: the original has no transparency';
    return 'not used: the image keeps its own alpha';
  }

  // Adds the result of one job to the report.
  function recordResult(R, job, res) {
    for (const slot of SLOTS) {
      if (!res[slot]) continue;
      const item = { file: job.file.path, hash: job.hash, slot, detail: res[slot].note };
      if (slot !== job.slot) { R.derived.push(item); continue; }
      R.assigned.push(item);
      if (job.resized) R.resized.push({ file: job.file.path, hash: job.hash, slot, detail: job.W + ' x ' + job.H + ' (' + job.factor + 'x) -> ' + res[slot].w + ' x ' + res[slot].h });
      if (job.mask && res.maskUsed) R.masks.push({ file: job.mask.file.path, hash: job.hash, slot });
      else if (job.mask) R.maskUnused.push({ file: job.mask.file.path, hash: job.hash, slot, detail: maskUnusedText(job) });
    }
  }

  // Runs the jobs one by one (one image in memory at a time).
  // put(hash, slot, {rgba, w, h, note}, job) stores a result.
  async function runImport(plan, io, opts) {
    const o = opts || {};
    const R = plan.report;
    let done = 0;
    for (const job of plan.jobs) {
      if (o.signal && o.signal.aborted) { R.cancelled = true; break; }
      try {
        const res = await materialize(job, io, o);
        for (const slot of SLOTS) if (res[slot]) await io.put(job.hash, slot, res[slot], job);
        recordResult(R, job, res);
      } catch (er) {
        if (er && er.name === 'AbortError') { R.cancelled = true; break; }
        R.failed.push({ file: job.file.path, hash: job.hash, slot: job.slot, detail: (er && er.message) || String(er) });
      }
      done++;
      if (o.onProgress) o.onProgress(done, plan.jobs.length, job);
      if (o.yieldFn) await o.yieldFn();
    }
    return R;
  }

  const REPORT_PARTS = [
    ['assigned', 'Imported'],
    ['derived', '2x made from the 4x image'],
    ['resized', 'Resized to the nearest slot'],
    ['masks', 'Alpha masks used'],
    ['exists', 'Skipped: slot already has an image'],
    ['duplicates', 'Skipped: several files for the same slot'],
    ['wrongShape', 'Refused: other shape than the original'],
    ['notUpscaled', 'Refused: too small to be an upscale (under 1.5x)'],
    ['tooLarge', 'Refused: too large'],
    ['badPng', 'Refused: not a readable PNG'],
    ['failed', 'Failed while reading'],
    ['maskBad', 'Alpha masks refused'],
    ['maskUnused', 'Alpha masks not used'],
    ['locked', 'Skipped: not replaceable'],
    ['unknown', 'Unknown files (no hash of this game)'],
    ['ambiguous', 'Unclear: several hashes in the name'],
    ['ignored', 'Ignored (not PNG)'],
  ];
  function summaryLine(R) {
    const n = (k) => R[k].length;
    const parts = [n('assigned') + ' imported'];
    if (n('derived')) parts.push(n('derived') + ' 2x from 4x');
    if (n('resized')) parts.push(n('resized') + ' resized');
    const skipped = n('exists') + n('duplicates') + n('locked');
    if (skipped) parts.push(skipped + ' skipped');
    const refused = n('wrongShape') + n('notUpscaled') + n('tooLarge') + n('badPng') + n('failed');
    if (refused) parts.push(refused + ' refused');
    if (n('unknown') + n('ambiguous')) parts.push(n('unknown') + n('ambiguous') + ' unknown');
    return parts.join(', ') + (R.cancelled ? ' (cancelled)' : '');
  }
  // File names come from elsewhere: control characters (terminal escape
  // sequences, line breaks) are shown as "?".
  const plain = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?');
  function reportText(R, head) {
    const L = [];
    if (head) L.push(plain(head));
    L.push('Files looked at: ' + R.files, 'Result: ' + summaryLine(R), '');
    for (const [k, title] of REPORT_PARTS) {
      const list = R[k];
      if (!list.length) continue;
      L.push(title + ' (' + list.length + '):');
      for (const x of list) L.push('  ' + plain(x.file) + (x.slot ? '  [' + x.slot + ']' : '') + (x.detail ? '  ' + plain(x.detail) : ''));
      L.push('');
    }
    return L.join('\r\n');
  }

  // ---------------------------------------------------------------- zip input
  // Files of a zip archive in the same form as folder files. Nothing is
  // written anywhere; names are only matched. Entries are size-limited.
  async function zipFiles(blob, limits) {
    const L = Object.assign({}, LIMITS, limits || {});
    const zr = await new Z.ZipReader(blob).open();
    if (zr.entries.length > L.maxZipEntries) throw new Error('zip: more than ' + L.maxZipEntries + ' files');
    return zr.entries.filter((e) => !e.isDir).map((e) => ({
      path: e.name,
      size: Math.max(e.usize, e.csize),
      async head() {
        if (e.method === 0) {
          const off = await zr.dataOffset(e);
          return new Uint8Array(await blob.slice(off, off + Math.min(64, e.csize)).arrayBuffer());
        }
        return (await zr.read(e.name, false, L.maxFileBytes)).subarray(0, 64);
      },
      read() { return zr.read(e.name, true, L.maxFileBytes); },
    }));
  }

  // Batch sharp scale: HUD & fonts get "Keep text crisp" when crispHud is on.
  function batchMethod(category, chosen, crispHud) {
    if (crispHud && category === 'font_hud') return 'crisp';
    return SC.METHODS.indexOf(chosen) >= 0 ? chosen : 'nearest';
  }

  const api = { LIMITS, EXPORT_FORMAT, ALPHA_MODES, MANIFEST, HOWTO, baseName, safeRel, exportFile, matchName, classify,
    exportPlan, manifestFor, howToText, exportClashes, manifestCount, clashText, alphaMask, parseManifest, MIN_FACTOR, planImport, materialize, recordResult, runImport,
    summaryLine, reportText, reasonText, zipFiles, batchMethod };
  if (NODE) module.exports = api;
  else NS.bulk = api;
})();
