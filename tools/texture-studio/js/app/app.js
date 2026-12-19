// SPDX-License-Identifier: GPL-3.0-or-later
// app.js - Texture Studio user interface. Runs fully offline in the browser.
(function () {
  'use strict';
  const { png: PNG, bc: BC, dds: DDS, sbpack: P, scale: SC, dump: DU, store: ST, extract: EX, share: SH, bulk: BU, zip: Z } = globalThis.SBTS;
  const $ = (id) => document.getElementById(id);
  const GAME_NAME = { sb: 'Steel Battalion', loc: 'Line of Contact' };
  const SLOTS = ['x2', 'x4'];
  const FACTOR = { x2: 2, x4: 4 };
  const PAGE = 240;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  const S = {
    games: {},          // key -> {key, entries, byHash, src, where}
    game: null,
    vmeta: ST.Prefs.get('vmeta', {}), // "game:hash:slot" -> {w,h,kind,derived,fmt,alpha,source,note}
    sel: { sb: new Set(ST.Prefs.get('sel.sb', [])), loc: new Set(ST.Prefs.get('sel.loc', [])) },
    filtered: [],
    rendered: 0,
    thumbs: new Map(),  // hash -> object URL
    cur: -1,            // index in filtered (detail view)
    cache: new Map(),   // rgba cache key -> {w,h,data}
  };

  // ---------------------------------------------------------------- helpers
  let toastT = 0;
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => { t.className = ''; }, bad ? 6000 : 3000);
  }
  function busy(text, frac) {
    const b = $('busy');
    if (text === false) { b.hidden = true; return; }
    b.hidden = false;
    $('busyText').textContent = text;
    const bar = $('busyBar');
    if (frac === undefined) bar.removeAttribute('value'); else bar.value = frac;
  }
  function el(tag, attrs, kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const c of [].concat(kids || [])) if (c) e.append(c);
    return e;
  }
  function download(blob, name) {
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  function errText(e) { return (e && e.message) ? e.message : String(e); }
  const vk = (g, h, s) => g + ':' + h + ':' + s;
  const saveVmeta = () => ST.Prefs.set('vmeta', S.vmeta);
  const saveSel = (g) => ST.Prefs.set('sel.' + g, Array.from(S.sel[g]));
  const G = () => S.games[S.game];
  const hasVar = (g, h, s) => !!S.vmeta[vk(g, h, s)];
  const hasAny = (g, h) => SLOTS.some((s) => hasVar(g, h, s));
  function catOf(e) {
    if (e.cpu) return 'cpu';
    const n = ST.Notes.get(S.game, e.hash);
    return n.category || e.category;
  }

  // ---------------------------------------------------------------- variants
  // keep: false for bulk work (no pixels kept in memory, metadata saved by the caller)
  async function putVariant(g, hash, slot, rgba, w, h, meta, keep) {
    rgba = await keepHidden(g, hash, rgba, w, h, keep);
    const png = await PNG.encodePNG(rgba, w, h);
    const m = Object.assign({ w, h, kind: 'manual', derived: false, fmt: 'auto', source: '' }, meta, { alpha: PNG.alphaKind(rgba) });
    await ST.Variants.put(g, hash, slot, { png, meta: m });
    S.vmeta[vk(g, hash, slot)] = m;
    if (keep === false) { S.cache.delete(vk(g, hash, slot)); return; }
    cachePut(vk(g, hash, slot), { w, h, data: rgba });
    saveVmeta();
  }
  async function delVariant(g, hash, slot) {
    await ST.Variants.del(g, hash, slot);
    delete S.vmeta[vk(g, hash, slot)];
    S.cache.delete(vk(g, hash, slot));
    saveVmeta();
  }
  async function variantRGBA(g, hash, slot) {
    const k = vk(g, hash, slot);
    if (S.cache.has(k)) return S.cache.get(k);
    const v = await ST.Variants.get(g, hash, slot);
    if (!v) return null;
    const img = await PNG.decodePNG(v.png);
    cachePut(k, { w: img.w, h: img.h, data: img.data });
    return S.cache.get(k);
  }
  function cachePut(k, v) {
    S.cache.set(k, v);
    if (S.cache.size > 24) S.cache.delete(S.cache.keys().next().value);
  }
  // Every image the studio keeps has the colour of the original under fully
  // transparent texels (scale.js restoreHidden), whatever made it: Steel
  // Battalion draws some HUD and monitor textures additively and shows it.
  async function keepHidden(g, hash, rgba, w, h, keep) {
    const gm = S.games[g], e = gm && gm.byHash.get(hash);
    if (!e || e.cpu || e.alphaKind === 'none') return rgba;
    let zero = false;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 0) { zero = true; break; }
    if (!zero) return rgba;
    const o = await origRGBA(e, keep, g);
    return SC.restoreHidden(rgba, w, h, o.data, o.w, o.h);
  }
  // keep: false for bulk work (read without filling the cache); g: game (default: the open one)
  async function origRGBA(e, keep, g) {
    const gk = g || S.game, gm = S.games[gk];
    const k = 'orig:' + gk + ':' + e.hash;
    if (S.cache.has(k)) return S.cache.get(k);
    let img;
    if (gm.src.getRGBA) img = await gm.src.getRGBA(e);
    else {
      const d = await PNG.decodePNG(new Uint8Array(await (await gm.src.getFile(e.file)).arrayBuffer()));
      img = { w: d.w, h: d.h, data: d.data };
    }
    if (keep !== false) cachePut(k, img);
    return img;
  }
  function fmtFor(meta, mode) {
    if (meta.fmt === 'RGBA8' || meta.fmt === 'BC1' || meta.fmt === 'BC3') return meta.fmt;
    if (mode === 'lossless') return 'RGBA8';
    return meta.alpha === 'none' ? 'BC1' : 'BC3';
  }
  // HUD/text textures need soft alpha edges; BC1 keeps only hard 1-bit edges.
  const HUD_HINT = 'Use BC3 for HUD/text: BC1 only keeps hard 1-bit edges.';
  function looksHud(e) {
    return /font|hud|menu|text/i.test(catOf(e) + ' ' + (e.category || '')) || e.draw2d > e.draw3d;
  }
  function hudBc1(e, m, mode) {
    return !!m && looksHud(e) && fmtFor(m, mode) === 'BC1' && (e.alphaKind !== 'none' || m.alpha !== 'none');
  }
  // Reconcile metadata with IndexedDB (e.g. after local storage was cleared).
  async function reconcile() {
    let keys = [];
    try { keys = await ST.Variants.keys(); } catch (e) { toast('Browser storage is not available: ' + errText(e), true); return; }
    const ks = new Set(keys.map(String));
    let changed = false;
    for (const k of Object.keys(S.vmeta)) if (!ks.has(k)) { delete S.vmeta[k]; changed = true; }
    for (const k of ks) {
      if (S.vmeta[k]) continue;
      const [g, h, s] = k.split(':');
      const v = await ST.Variants.get(g, h, s);
      if (v && v.meta) { S.vmeta[k] = v.meta; changed = true; }
    }
    if (changed) saveVmeta();
  }

  // ---------------------------------------------------------------- loading
  function dirSource(dir) {
    return { async getFile(name) { return (await dir.getFileHandle(name)).getFile(); } };
  }
  async function subdir(root, rel) {
    let d = root;
    for (const part of rel.split('/').filter(Boolean)) {
      try { d = await d.getDirectoryHandle(part); } catch (e) { return null; }
    }
    return d;
  }
  async function pngSizes(src, names) {
    const sizes = new Map();
    for (const n of names) {
      try {
        const f = await src.getFile(n);
        const s = PNG.pngSize(new Uint8Array(await f.slice(0, 33).arrayBuffer()));
        if (s) sizes.set(n.slice(0, 16).toLowerCase(), s);
      } catch (e) { /* skip */ }
    }
    return sizes;
  }
  function askGame(text) {
    return new Promise((resolve) => {
      const d = $('gameDlg');
      $('gameDlgText').textContent = text || 'The folder does not say it. Steelbound writes Line of Contact dumps into a "loc" folder.';
      const done = (g) => { d.close(); resolve(g); };
      $('gSb').onclick = () => done('sb');
      $('gLoc').onclick = () => done('loc');
      d.oncancel = (ev) => { ev.preventDefault(); };
      d.showModal();
    });
  }
  async function register(found, pickedName) {
    let n = 0;
    for (const f of found) {
      let entries = f.indexText != null ? DU.parseIndex(f.indexText) : DU.entriesFromFiles(f.pngs, await pngSizes(f.src, f.pngs));
      if (!entries.length) continue;
      // The dump header names the game (Steelbound dump format 2); the folder
      // layout is the fallback for older dumps, asking the player the last one.
      const meta = f.indexText != null ? DU.parseIndexMeta(f.indexText) : { game: null, clientVersion: '' };
      let g = meta.game || DU.guessGame(f.rel, pickedName);
      if (!g) g = await askGame();
      for (const u of S.thumbs.values()) URL.revokeObjectURL(u);
      S.thumbs.clear();
      S.games[g] = { key: g, entries, byHash: new Map(entries.map((e) => [e.hash, e])), src: f.src, where: (pickedName || '') + (f.rel ? '/' + f.rel : ''), clientVersion: meta.clientVersion || '' };
      S.game = g;
      n++;
    }
    if (!n) { toast('No texture dump found in this folder (index.json or <hash>.png files).', true); return; }
    S.cache.clear();
    ST.Prefs.set('game', S.game);
    renderTabs();
    buildFilterOptions();
    applyFilters();
    toast('Loaded ' + Object.values(S.games).map((x) => GAME_NAME[x.key] + ': ' + x.entries.length).join(' · '));
  }
  async function loadFromHandle(root) {
    busy('Reading dump folder…');
    try {
      const found = [];
      for (const rel of DU.CANDIDATE_DIRS) {
        const dir = await subdir(root, rel);
        if (!dir) continue;
        let text = null;
        try { text = await (await (await dir.getFileHandle('index.json')).getFile()).text(); } catch (e) { text = null; }
        if (text != null) { found.push({ rel, src: dirSource(dir), indexText: text }); continue; }
        const pngs = [];
        for await (const [name, h] of dir.entries()) if (h.kind === 'file' && /^[0-9a-f]{16}\.png$/i.test(name)) pngs.push(name);
        if (pngs.length) found.push({ rel, src: dirSource(dir), indexText: null, pngs });
      }
      busy(false);
      await register(found, root.name);
    } catch (e) { busy(false); toast('Could not read the folder: ' + errText(e), true); }
  }
  async function loadFromFileList(files) {
    busy('Reading dump folder…');
    try {
      const map = new Map();
      let picked = '';
      for (const f of files) {
        let rel = f.webkitRelativePath || f.name;
        const parts = rel.split('/');
        if (f.webkitRelativePath && parts.length > 1) { picked = parts[0]; rel = parts.slice(1).join('/'); }
        map.set(rel, f);
      }
      const found = [];
      for (const rel of DU.CANDIDATE_DIRS) {
        const pre = rel ? rel + '/' : '';
        const src = { async getFile(name) { const f = map.get(pre + name); if (!f) throw new Error('missing ' + name); return f; } };
        const idx = map.get(pre + 'index.json');
        if (idx) { found.push({ rel, src, indexText: await idx.text() }); continue; }
        const pngs = [];
        for (const k of map.keys()) {
          if (!k.startsWith(pre)) continue;
          const rest = k.slice(pre.length);
          if (/^[0-9a-f]{16}\.png$/i.test(rest)) pngs.push(rest);
        }
        if (pngs.length) found.push({ rel, src, indexText: null, pngs });
      }
      busy(false);
      await register(found, picked);
    } catch (e) { busy(false); toast('Could not read the files: ' + errText(e), true); }
  }

  // ---------------------------------------------------------------- game image / unpacked game folder
  // Pixels come straight from the image: thumbnails from a small mip level,
  // the detail view and "Save PNG" from mip 0 (decoded like the client's dump).
  let thumbRun = 0;
  const thumbWait = [];
  async function thumbSlot(fn) {
    if (thumbRun >= 4) await new Promise((r) => thumbWait.push(r));
    thumbRun++;
    try { return await fn(); } finally { thumbRun--; const n = thumbWait.shift(); if (n) n(); }
  }
  function canvasOf(img) {
    const cv = document.createElement('canvas');
    cv.width = img.w; cv.height = img.h;
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(img.w, img.h);
    id.data.set(img.data);
    ctx.putImageData(id, 0, 0);
    return cv;
  }
  function imageSrc(source, lay) {
    return {
      async getRGBA(e) { return EX.readRGBA(source, lay, e.rec, 0); },
      async getFile(name) {
        const e = G().byHash.get(name.slice(0, 16));
        const img = await EX.readRGBA(source, lay, e.rec, 0);
        return new Blob([await PNG.encodePNG(img.data, img.w, img.h)], { type: 'image/png' });
      },
      getThumb(e) {
        return thumbSlot(async () => {
          const img = await EX.readRGBA(source, lay, e.rec, EX.thumbLevel(e.rec, 128));
          let cv = canvasOf(img);
          const m = Math.max(img.w, img.h);
          if (m > 192) {
            const s = 192 / m, c2 = document.createElement('canvas');
            c2.width = Math.max(1, Math.round(img.w * s)); c2.height = Math.max(1, Math.round(img.h * s));
            c2.getContext('2d').drawImage(cv, 0, 0, c2.width, c2.height);
            cv = c2;
          }
          const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
          return URL.createObjectURL(blob);
        });
      },
    };
  }
  let scanAbort = null;
  async function loadGameSource(source) {
    const lay = EX.layout(source);
    if (!lay.containers.length) { toast('No texture containers found. Pick the game image, the unpacked game folder or its media folder.', true); return; }
    const info = await EX.detectGame(source, lay);
    let g = info.game;
    if (!g) g = await askGame('The studio could not tell which game this is (no default.xbe it knows).');
    scanAbort = new AbortController();
    $('busyCancel').hidden = false;
    const t0 = Date.now();
    busy('Reading textures from your game…', 0);
    let res;
    try {
      res = await EX.scan(source, {
        game: g, signal: scanAbort.signal, tick,
        onProgress: (d, t, label) => busy('Reading textures from your game… ' + Math.round(100 * d / Math.max(1, t)) + ' %' + (label ? ' – ' + label : ''), d / Math.max(1, t)),
      });
    } catch (e) {
      busy(false); $('busyCancel').hidden = true;
      if (e && e.name === 'AbortError') toast('Cancelled.'); else toast('Could not read the game: ' + errText(e), true);
      return;
    }
    busy(false); $('busyCancel').hidden = true;
    const entries = EX.toEntries(res.records, g);
    if (!entries.length) { toast('No textures found in this ' + (source.kind === 'image' ? 'image' : 'folder') + '.', true); return; }
    for (const u of S.thumbs.values()) URL.revokeObjectURL(u);
    S.thumbs.clear();
    S.games[g] = { key: g, entries, byHash: new Map(entries.map((e) => [e.hash, e])), src: imageSrc(source, lay), where: source.label, clientVersion: '',
      origin: 'image', stats: res.stats, ms: Date.now() - t0 };
    S.game = g;
    S.cache.clear();
    ST.Prefs.set('game', S.game);
    renderTabs();
    buildFilterOptions();
    applyFilters();
    toast('Read ' + entries.length + ' textures from ' + GAME_NAME[g] + ' in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s.');
  }
  async function openImageFile(file) {
    busy('Opening ' + file.name + '…');
    let source;
    try { source = await EX.fromImage(EX.blobReader(file), file.name); } catch (e) { busy(false); toast(errText(e), true); return; }
    busy(false);
    await loadGameSource(source);
  }
  async function walkDir(dir, rel, out) {
    for await (const [name, h] of dir.entries()) {
      const r = rel ? rel + '/' + name : name;
      if (h.kind === 'directory') await walkDir(h, r, out);
      else { const f = await h.getFile(); out.push({ path: r, size: f.size, reader: () => EX.blobReader(f) }); }
    }
    return out;
  }
  async function openGameDirHandle(h) {
    busy('Reading game folder…');
    let files;
    try { files = await walkDir(h, '', []); } catch (e) { busy(false); toast('Could not read the folder: ' + errText(e), true); return; }
    busy(false);
    await loadGameSource(EX.fromFolder(files, h.name));
  }
  async function openGameFileList(list) {
    let picked = '';
    const files = list.map((f) => {
      let rel = f.webkitRelativePath || f.name;
      const parts = rel.split('/');
      if (f.webkitRelativePath && parts.length > 1) { picked = parts[0]; rel = parts.slice(1).join('/'); }
      return { path: rel, size: f.size, reader: () => EX.blobReader(f) };
    });
    await loadGameSource(EX.fromFolder(files, picked || 'game folder'));
  }
  async function pickImage() {
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({ id: 'sbts-image', multiple: false });
        try { await ST.Handles.put('last', h); } catch (e) { /* optional */ }
        await openImageFile(await h.getFile());
      } catch (e) { if (e && e.name !== 'AbortError') $('imgInput').click(); }
    } else $('imgInput').click();
  }
  async function pickGameDir() {
    if (window.showDirectoryPicker) {
      try { await openGameDirHandle(await window.showDirectoryPicker({ id: 'sbts-game', mode: 'read' })); } catch (e) { if (e && e.name !== 'AbortError') $('gameDirInput').click(); }
    } else $('gameDirInput').click();
  }

  // ---------------------------------------------------------------- tabs, filters, grid
  function renderTabs() {
    const nav = $('gameTabs');
    nav.textContent = '';
    for (const g of ['sb', 'loc']) {
      if (!S.games[g]) continue;
      nav.append(el('button', { class: g === S.game ? 'active' : '', text: GAME_NAME[g] + ' (' + S.games[g].entries.length + ')',
        'data-game': g, onclick: () => { S.game = g; S.cache.clear(); renderTabs(); buildFilterOptions(); applyFilters(); } }));
    }
    $('btnBuild').disabled = !S.game;
    $('welcome').hidden = !!S.game;
  }
  function buildFilterOptions() {
    const g = G();
    if (!g) return;
    const counts = {};
    for (const e of g.entries) { const c = catOf(e); counts[c] = (counts[c] || 0) + 1; }
    const off = new Set(ST.Prefs.get('catsOff', ['cpu']));
    const box = $('fCats');
    box.textContent = '';
    for (const c of DU.DUMP_CATEGORIES) {
      if (!counts[c]) continue;
      const cb = el('input', { type: 'checkbox', value: c });
      cb.checked = !off.has(c);
      cb.addEventListener('change', () => {
        const o = new Set(ST.Prefs.get('catsOff', ['cpu']));
        if (cb.checked) o.delete(c); else o.add(c);
        ST.Prefs.set('catsOff', Array.from(o));
        applyFilters();
      });
      box.append(el('label', {}, [cb, el('span', { text: DU.CATEGORY_LABEL[c] || c }), el('span', { class: 'n', text: String(counts[c]) })]));
    }
    const sizes = {};
    for (const e of g.entries) { const k = e.w + 'x' + e.h; sizes[k] = (sizes[k] || 0) + 1; }
    const fs = $('fSize');
    const keep = fs.value;
    fs.textContent = '';
    fs.append(el('option', { value: '', text: 'any' }));
    for (const k of Object.keys(sizes).sort((a, b) => { const [aw, ah] = a.split('x').map(Number), [bw, bh] = b.split('x').map(Number); return bw * bh - aw * ah || bw - aw; })) {
      fs.append(el('option', { value: k, text: k.replace('x', ' × ') + '  (' + sizes[k] + ')' }));
    }
    fs.value = sizes[keep] ? keep : '';
  }
  function applyFilters() {
    const g = G();
    if (!g) return;
    const q = $('fSearch').value.trim().toLowerCase();
    const off = new Set(ST.Prefs.get('catsOff', ['cpu']));
    const size = $('fSize').value, alpha = $('fAlpha').value, state = $('fState').value, sort = $('fSort').value;
    const sel = S.sel[S.game];
    const list = g.entries.filter((e) => {
      if (off.has(catOf(e))) return false;
      if (size && e.w + 'x' + e.h !== size) return false;
      if (alpha && e.alphaKind !== alpha) return false;
      const done = hasAny(S.game, e.hash);
      if (state === 'done' && !done) return false;
      if (state === 'todo' && done) return false;
      if (state === 'sel' && !sel.has(e.hash)) return false;
      const n = ST.Notes.get(S.game, e.hash);
      if (state === 'notes' && !n.note && !n.tags.length) return false;
      if (q) {
        const hay = (e.hash + ' ' + n.tags.join(' ') + ' ' + n.note + ' ' + e.src + ' ' + catOf(e)).toLowerCase();
        if (q.split(/\s+/).some((t) => hay.indexOf(t) < 0)) return false;
      }
      return true;
    });
    const by = {
      uses: (a, b) => b.uses - a.uses || a.hash.localeCompare(b.hash),
      size: (a, b) => b.w * b.h - a.w * a.h || a.hash.localeCompare(b.hash),
      hash: (a, b) => a.hash.localeCompare(b.hash),
      cat: (a, b) => catOf(a).localeCompare(catOf(b)) || b.uses - a.uses,
    }[sort] || ((a, b) => 0);
    list.sort(by);
    S.filtered = list;
    S.rendered = 0;
    $('grid').textContent = '';
    renderMore();
    updateStatus();
    ST.Prefs.set('filters', { q: $('fSearch').value, alpha, state, sort });
  }
  const thumbObs = new IntersectionObserver((ents) => {
    for (const it of ents) {
      if (!it.isIntersecting) continue;
      thumbObs.unobserve(it.target);
      loadThumb(it.target);
    }
  }, { root: $('gridWrap'), rootMargin: '300px' });
  async function loadThumb(card) {
    const hash = card.dataset.hash, g = G();
    if (!g) return;
    const e = g.byHash.get(hash);
    let u = S.thumbs.get(hash);
    if (!u) {
      try {
        u = g.src.getThumb ? await g.src.getThumb(e) : URL.createObjectURL(await g.src.getFile(e.file));
        if (G() !== g) { URL.revokeObjectURL(u); return; }
        S.thumbs.set(hash, u);
      } catch (er) { return; }
    }
    const img = card.querySelector('img');
    if (img) img.src = u;
  }
  function cardFor(e, idx) {
    const g = S.game, n = ST.Notes.get(g, e.hash), cpu = e.cpu;
    const ck = el('input', { type: 'checkbox', class: 'ck', title: cpu ? 'not replaceable' : 'include in pack' });
    ck.checked = S.sel[g].has(e.hash);
    ck.disabled = cpu;
    ck.addEventListener('click', (ev) => { ev.stopPropagation(); toggleSel(e.hash, ck.checked); });
    const badges = el('div', { class: 'badges' }, [
      cpu ? el('span', { class: 'badge lock', text: 'locked' }) : null,
      (n.note || n.tags.length) ? el('span', { class: 'badge note', text: '✎' }) : null,
      SLOTS.some((sl) => (S.vmeta[vk(g, e.hash, sl)] || {}).ai) ? el('span', { class: 'badge ai', text: 'AI', title: 'made with the AI upscaler' }) : null,
      el('span', { class: 'badge' + (hasVar(g, e.hash, 'x2') ? ' on' : ''), text: '2×' }),
      el('span', { class: 'badge' + (hasVar(g, e.hash, 'x4') ? ' on' : ''), text: '4×' }),
    ]);
    const card = el('div', { class: 'card' + (ck.checked ? ' sel' : ''), role: 'listitem', 'data-hash': e.hash, title: e.hash, onclick: () => openDetail(idx) }, [
      ck, badges,
      el('div', { class: 'thumb' }, [el('img', { alt: '', loading: 'lazy' })]),
      el('div', { class: 'cap' }, [el('span', { text: e.w + '×' + e.h }), el('span', { class: 'cat', text: DU.CATEGORY_LABEL[catOf(e)] || catOf(e) })]),
    ]);
    return card;
  }
  function renderMore() {
    const grid = $('grid');
    const end = Math.min(S.filtered.length, S.rendered + PAGE);
    const frag = document.createDocumentFragment();
    for (let i = S.rendered; i < end; i++) {
      const c = cardFor(S.filtered[i], i);
      frag.append(c);
      thumbObs.observe(c);
    }
    grid.append(frag);
    S.rendered = end;
  }
  new IntersectionObserver((ents) => { if (ents.some((x) => x.isIntersecting) && S.rendered < S.filtered.length) renderMore(); },
    { root: $('gridWrap'), rootMargin: '600px' }).observe($('sentinel'));
  function refreshCard(hash) {
    const c = $('grid').querySelector('.card[data-hash="' + hash + '"]');
    if (!c) return;
    const idx = S.filtered.findIndex((e) => e.hash === hash);
    if (idx < 0) return;
    const nc = cardFor(S.filtered[idx], idx);
    c.replaceWith(nc);
    loadThumb(nc);
  }
  function toggleSel(hash, on) {
    const s = S.sel[S.game];
    if (on) s.add(hash); else s.delete(hash);
    saveSel(S.game);
    const c = $('grid').querySelector('.card[data-hash="' + hash + '"]');
    if (c) { c.classList.toggle('sel', on); const ck = c.querySelector('.ck'); if (ck) ck.checked = on; }
    updateStatus();
  }
  function updateStatus() {
    const g = G();
    if (!g) return;
    const withImg = g.entries.filter((e) => hasAny(S.game, e.hash)).length;
    const sel = Array.from(S.sel[S.game]).filter((h) => g.byHash.has(h));
    const ready = sel.filter((h) => hasAny(S.game, h)).length;
    $('statusText').textContent = GAME_NAME[S.game] + ' – ' + g.entries.length + ' textures from ' + (g.where || 'dump') + (g.origin === 'image' ? ' (game image)' : '') +
      (g.clientVersion ? ' (Steelbound ' + g.clientVersion + ')' : '') + ' · ' + withImg + ' with my images';
    $('selInfo').textContent = sel.length + ' selected (' + ready + ' ready for the pack)';
    $('stats').textContent = 'Showing ' + S.filtered.length + ' of ' + g.entries.length + '.';
  }

  // ---------------------------------------------------------------- detail view
  const dlg = $('detail');
  const panel = (slot) => dlg.querySelector('.panel[data-slot="' + slot + '"]');
  function curEntry() { return S.filtered[S.cur]; }
  function openDetail(idx) {
    S.cur = idx;
    if (!dlg.open) dlg.showModal();
    renderDetail();
  }
  function drawCanvas(cv, img) {
    cv.width = img.w; cv.height = img.h;
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(img.w, img.h);
    id.data.set(img.data);
    ctx.putImageData(id, 0, 0);
  }
  function applyZoom() {
    const z = $('dZoom').value;
    const dark = $('dDark').checked;
    for (const slot of ['orig', 'x2', 'x4']) {
      const v = panel(slot).querySelector('.view'), cv = v.querySelector('canvas');
      v.classList.toggle('fit', z === 'fit');
      v.classList.toggle('dark', dark);
      if (z === 'fit') { cv.style.width = ''; cv.style.height = ''; }
      else { cv.style.width = (cv.width * Number(z)) + 'px'; cv.style.height = (cv.height * Number(z)) + 'px'; }
    }
  }
  let renderSeq = 0;
  async function renderDetail() {
    const e = curEntry();
    if (!e) return;
    const seq = ++renderSeq;
    const g = S.game;
    $('dHash').textContent = e.hash;
    $('dMeta').textContent = e.w + ' × ' + e.h + ' · ' + (e.fmt || '?') + ' · transparency: ' + e.alphaKind + ' · ' +
      (e.origin === 'image' ? 'in the image ' + e.uses + '×' : 'used ' + e.uses + '×') + ' · ' + (S.cur + 1) + '/' + S.filtered.length;
    $('dSel').checked = S.sel[g].has(e.hash);
    $('dSel').disabled = e.cpu;
    const n = ST.Notes.get(g, e.hash);
    $('dTags').value = n.tags.join(', ');
    $('dNote').value = n.note;
    $('dSrc').textContent = (e.src ? 'Source: ' + e.src + ' · ' : '') + 'Category from ' + (e.origin === 'image' ? 'game image' : 'dump') + ': ' +
      (DU.CATEGORY_LABEL[e.category] || e.category) + (e.catReason ? ' (' + e.catReason + ')' : '') +
      (e.atlasOf ? ' · Tile ' + (e.tile[0] + 1) + ',' + (e.tile[1] + 1) + ' of atlas ' + e.atlasOf + ' – the game uses this tile in every map that contains it' : '') +
      (e.tiles && e.tiles.length ? ' · Atlas of ' + e.tiles.length + ' tiles: replacing the tiles fits every map, replacing the atlas only this one' : '');
    const dc = $('dCat');
    dc.textContent = '';
    for (const c of DU.DUMP_CATEGORIES.filter((x) => x !== 'cpu')) dc.append(el('option', { value: c, text: DU.CATEGORY_LABEL[c] }));
    dc.value = e.cpu ? 'unknown' : catOf(e);
    dc.disabled = e.cpu;
    for (const p of dlg.querySelectorAll('.panel')) for (const c of p.querySelectorAll('button,select')) c.disabled = e.cpu && p.dataset.slot !== 'orig';
    // original
    try {
      const o = await origRGBA(e);
      if (seq !== renderSeq) return;
      drawCanvas(panel('orig').querySelector('canvas'), o);
      panel('orig').querySelector('.pinfo').textContent = o.w + ' × ' + o.h;
    } catch (er) { panel('orig').querySelector('.pinfo').textContent = 'cannot read: ' + errText(er); }
    const mode = $('bCompress').value || 'bc';
    for (const slot of SLOTS) {
      const p = panel(slot), cv = p.querySelector('canvas'), warn = p.querySelector('.pwarn');
      const m = S.vmeta[vk(g, e.hash, slot)];
      p.querySelector('.emptyslot').hidden = !!m;
      p.querySelector('[data-act=fmt]').value = m ? (m.fmt || 'auto') : 'auto';
      p.querySelector('[data-act=scale]').value = '';
      p.querySelector('[data-act=alpha]').value = '';
      for (const a of ['savepng', 'remove', 'fmt', 'alpha']) p.querySelector('[data-act=' + a + ']').disabled = !m || e.cpu;
      const f4 = p.querySelector('[data-act=from4]');
      if (f4) f4.disabled = e.cpu || !hasVar(g, e.hash, 'x4');
      if (!m) {
        cv.width = 1; cv.height = 1; cv.getContext('2d').clearRect(0, 0, 1, 1);
        p.querySelector('.pinfo').textContent = 'target ' + e.w * FACTOR[slot] + ' × ' + e.h * FACTOR[slot];
        warn.textContent = e.cpu ? 'The game writes this texture while running; it is never replaced.' : '';
        warn.className = 'pwarn';
        continue;
      }
      let img = await variantRGBA(g, e.hash, slot);
      if (seq !== renderSeq) return;
      const fmt = fmtFor(m, mode);
      if ($('dCompressed').checked && fmt !== 'RGBA8') img = { w: img.w, h: img.h, data: BC.decode(BC.encode(img.data, img.w, img.h, fmt), img.w, img.h, fmt) };
      drawCanvas(cv, img);
      p.querySelector('.pinfo').textContent = m.w + ' × ' + m.h + ' · ' + fmt + (m.source ? ' · ' + m.source : '');
      const w = [];
      if (e.alphaKind === 'none' && m.alpha !== 'none') w.push('Your image has transparency, the original has none – the game may show holes. Use "make opaque" if unsure.');
      if (e.alphaKind !== 'none' && m.alpha === 'none') w.push('The original uses transparency, your image is fully opaque. "use original alpha" copies it.');
      if (fmt === 'BC1' && m.alpha !== 'none') w.push('BC1 drops transparency – choose BC3 or RGBA8.');
      if (hudBc1(e, m, mode)) w.push(HUD_HINT);
      if (m.ai) w.push('AI made – the pack is marked "AI used".');
      if (m.derived) w.push('Scaled from the original (game artwork) – keep such packs for yourself.');
      if (m.note) w.push(m.note);
      warn.textContent = w.join(' ') || 'OK – fits ' + e.w + ' × ' + e.h + ' × ' + FACTOR[slot] + '.';
      warn.className = 'pwarn' + (w.length ? '' : ' ok');
    }
    applyZoom();
  }
  function step(d) {
    if (!S.filtered.length) return;
    S.cur = (S.cur + d + S.filtered.length) % S.filtered.length;
    renderDetail();
  }
  async function importSlot(slot, bytes) {
    const e = curEntry(), g = S.game;
    let img;
    // same hard limits as the bulk import (a slot is at most 4x of 2048 px)
    try { img = await PNG.decodePNG(bytes, { maxSide: BU.LIMITS.maxSide, maxPixels: BU.LIMITS.maxPixels }); } catch (er) { toast('Not a usable PNG: ' + errText(er), true); return; }
    const f = FACTOR[slot], tw = e.w * f, th = e.h * f;
    if (img.w * e.h !== img.h * e.w) {
      toast('Image is ' + img.w + ' × ' + img.h + ' but must have the shape of the original ' + e.w + ' × ' + e.h + ' (' + slot + ': ' + tw + ' × ' + th + ').', true);
      return;
    }
    let note = '', data = img.data;
    if (img.w !== tw) {
      data = SC.resize(img.data, img.w, img.h, tw, th, 'auto');
      note = 'Resized from ' + img.w + ' × ' + img.h + '.';
    }
    const old = S.vmeta[vk(g, e.hash, slot)];
    await putVariant(g, e.hash, slot, data, tw, th, { kind: 'manual', derived: false, source: 'imported', fmt: old ? old.fmt : 'auto', note });
    if (!e.cpu && !S.sel[g].has(e.hash)) toggleSel(e.hash, true);
    refreshCard(e.hash);
    updateStatus();
    renderDetail();
    toast(slot + ' image set' + (note ? ' (' + note.toLowerCase().replace(/\.$/, '') + ')' : '') + '.');
  }
  async function slotAction(slot, act, val) {
    const e = curEntry(), g = S.game;
    if (!e || e.cpu) return;
    const k = vk(g, e.hash, slot), m = S.vmeta[k];
    try {
      if (act === 'import') { $('slotInput').dataset.slot = slot; $('slotInput').click(); return; }
      if (act === 'scale' && val) {
        if (m && !m.derived && !confirm('Replace your ' + slot + ' image with a scaled original?')) { renderDetail(); return; }
        busy('Scaling…');
        await tick();
        const o = await origRGBA(e);
        const data = SC.upscale(o.data, o.w, o.h, FACTOR[slot], val);
        await putVariant(g, e.hash, slot, data, o.w * FACTOR[slot], o.h * FACTOR[slot], { kind: 'mixed', derived: true, source: 'scaled: ' + val, fmt: m ? m.fmt : 'auto' });
        if (!S.sel[g].has(e.hash)) toggleSel(e.hash, true);
      } else if (act === 'from4') {
        const v4 = await variantRGBA(g, e.hash, 'x4'), m4 = S.vmeta[vk(g, e.hash, 'x4')];
        if (!v4) return;
        if (m && !confirm('Replace your 2× image with a reduced copy of the 4× image?')) return;
        busy('Scaling…');
        await tick();
        const data = SC.resize(v4.data, v4.w, v4.h, e.w * 2, e.h * 2, 'auto');
        await putVariant(g, e.hash, 'x2', data, e.w * 2, e.h * 2, { kind: m4.kind, derived: m4.derived, ai: !!m4.ai, source: 'from 4×', fmt: m ? m.fmt : m4.fmt });
      } else if (act === 'fmt' && m) {
        m.fmt = val;
        const v = await ST.Variants.get(g, e.hash, slot);
        if (v) { v.meta = m; await ST.Variants.put(g, e.hash, slot, v); }
        saveVmeta();
      } else if (act === 'alpha' && m && val) {
        const v = await variantRGBA(g, e.hash, slot);
        let data;
        if (val === 'copy') { const o = await origRGBA(e); data = SC.copyAlpha(v.data, v.w, v.h, o.data, o.w, o.h); }
        else if (val === 'smooth') { busy('Smoothing alpha edges…'); await tick(); data = SC.smoothAlpha(v.data, v.w, v.h, 1); }
        else data = SC.dropAlpha(v.data);
        const note = val === 'copy' ? 'Alpha copied from the original.' : (val === 'smooth' ? 'Alpha edges smoothed – use BC3.' : 'Made opaque.');
        // putVariant recomputes the alpha kind, so "auto" resolves to BC3 for soft alpha
        await putVariant(g, e.hash, slot, data, v.w, v.h, Object.assign({}, m, { note }));
      } else if (act === 'savepng') {
        if (slot === 'orig') { const f = await G().src.getFile(e.file); download(f, e.hash + '.png'); return; }
        const v = await ST.Variants.get(g, e.hash, slot);
        if (v) download(new Blob([v.png], { type: 'image/png' }), e.hash + '_' + slot + '.png');
        return;
      } else if (act === 'remove' && m) {
        if (!confirm('Remove your ' + slot + ' image?')) return;
        await delVariant(g, e.hash, slot);
      } else return;
    } catch (er) { toast(errText(er), true); } finally { busy(false); }
    refreshCard(e.hash);
    updateStatus();
    renderDetail();
  }
  function saveNotes() {
    const e = curEntry();
    if (!e) return;
    const n = ST.Notes.get(S.game, e.hash);
    n.tags = $('dTags').value.split(',').map((t) => t.trim()).filter(Boolean);
    n.note = $('dNote').value;
    ST.Notes.set(S.game, e.hash, n);
    refreshCard(e.hash);
  }

  // ---------------------------------------------------------------- build
  function scopeItems() {
    const g = G();
    const scope = $('bScope').value;
    const hashes = scope === 'all' ? g.entries.map((e) => e.hash) : Array.from(S.sel[S.game]);
    return hashes.map((h) => g.byHash.get(h)).filter((e) => e && !e.cpu && hasAny(S.game, e.hash));
  }
  // Non-blocking hint: HUD/text textures with transparency that end up as BC1.
  function hudCount(items, mode) {
    return items.filter((e) => SLOTS.some((sl) => hudBc1(e, S.vmeta[vk(S.game, e.hash, sl)], mode))).length;
  }
  function hudText(n) {
    return n + (n === 1 ? ' HUD/text texture uses' : ' HUD/text textures use') + ' BC1 with transparency. ' + HUD_HINT;
  }
  function updateBuildSummary() {
    const g = G();
    if (!g) return;
    const items = scopeItems();
    const nv = items.reduce((s, e) => s + SLOTS.filter((sl) => hasVar(S.game, e.hash, sl)).length, 0);
    const missing = $('bScope').value === 'sel' ? Array.from(S.sel[S.game]).filter((h) => g.byHash.has(h) && !hasAny(S.game, h)).length : 0;
    const cats = {};
    for (const e of items) { const c = catOf(e); cats[c] = (cats[c] || 0) + 1; }
    $('bSummary').textContent = items.length + ' textures, ' + nv + ' images (' +
      Object.entries(cats).map(([c, n]) => (DU.CATEGORY_LABEL[c] || c) + ' ' + n).join(', ') + ')' +
      (missing ? ' · ' + missing + ' selected textures have no image yet and are skipped' : '');
    const derived = items.filter((e) => SLOTS.some((sl) => { const m = S.vmeta[vk(S.game, e.hash, sl)]; return m && m.derived; })).length;
    $('bDerived').hidden = !derived;
    $('bDerived').textContent = derived + ' of these textures are scaled originals (the game\'s artwork). Keep such a pack for yourself; share only packs with your own artwork.';
    const hud = hudCount(items, $('bCompress').value || 'bc');
    $('bHud').hidden = !hud;
    $('bHud').textContent = hudText(hud);
    $('bGo').disabled = !items.length;
    if (globalThis.SBTS.partsUi) globalThis.SBTS.partsUi.summary(); // split into parts
  }
  // Pack projects: the id stays, the version goes up with every build (the
  // launcher matches updates by id). Kept in this browser only.
  function projects() { return ST.Prefs.get('projects', {}); }
  function fillProjects(id, keepVersion) {
    const sel = $('bProject');
    const pr = projects();
    while (sel.options.length > 1) sel.remove(1);
    Object.values(pr).filter((p) => p && p.id && (!p.game || p.game === S.game))
      .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)))
      .forEach((p) => sel.append(el('option', { value: p.id, text: (p.name || p.id) + ' – ' + p.id + ' ' + (p.lastVersion || '') })));
    sel.value = id && pr[id] && (!pr[id].game || pr[id].game === S.game) ? id : '';
    pickProject(keepVersion);
  }
  function pickProject(keepVersion) {
    const p = projects()[$('bProject').value];
    const wasProject = $('bId').readOnly;
    $('bId').readOnly = !!p;
    if (p) {
      if (p.name) $('bName').value = p.name;
      $('bId').value = p.id;
      $('bId').dataset.touched = '1';
      if (!keepVersion) $('bVersion').value = SH.proposeVersion(p, 'patch');
      $('bGb').value = p.gb || '';
    } else if (wasProject) {
      $('bId').dataset.touched = '';
      $('bVersion').value = '1.0.0';
    }
    updateVerHint();
  }
  function bumpVersion(kind) {
    const p = projects()[$('bId').value.trim()];
    const cur = $('bVersion').value.trim();
    const base = p && p.lastVersion && (!SH.parseVer(cur) || SH.cmpVersion(p.lastVersion, cur) > 0) ? p.lastVersion : cur;
    $('bVersion').value = SH.nextVersion(base, kind);
    updateVerHint();
  }
  function updateVerHint() {
    const msgs = [];
    const v = SH.versionCheck(projects()[$('bId').value.trim()], $('bVersion').value.trim());
    if (v) msgs.push(v);
    const g = SH.normGbUrl($('bGb').value);
    if (g.error) msgs.push(g.error);
    $('bVerHint').hidden = !msgs.length;
    $('bVerHint').textContent = msgs.join(' ');
  }
  function openBuild() {
    if (!G()) return;
    const f = ST.Prefs.get('form', {});
    $('bName').value = f.name || '';
    $('bAuthor').value = f.author || '';
    $('bId').value = f.id || '';
    $('bVersion').value = f.version || '1.0.0';
    $('bLicense').value = f.license && ['CC-BY-4.0', 'CC-BY-SA-4.0', 'CC-BY-NC-4.0', 'CC0-1.0', 'All rights reserved'].indexOf(f.license) >= 0 ? f.license : (f.license ? 'custom' : 'CC-BY-4.0');
    $('bLicenseCustom').value = $('bLicense').value === 'custom' ? f.license : '';
    $('bLicenseCustom').disabled = $('bLicense').value !== 'custom';
    $('bDesc').value = f.description || '';
    $('bPriority').value = f.priority || 'normal';
    $('bGb').value = f.gb || '';
    $('bGame').value = GAME_NAME[S.game];
    fillProjects(f.id);
    $('bResult').hidden = true;
    $('bResult').textContent = '';
    updateBuildSummary();
    $('buildDlg').showModal();
  }
  function formMeta() {
    const lic = $('bLicense').value === 'custom' ? $('bLicenseCustom').value.trim() : $('bLicense').value;
    return { name: $('bName').value.trim(), author: $('bAuthor').value.trim(), id: $('bId').value.trim(), version: $('bVersion').value.trim(),
      license: lic, description: $('bDesc').value.trim(), game: S.game };
  }
  function showFindings(box, res, extra) {
    box.textContent = '';
    box.append(el('p', {}, [el('span', { class: 'verdict ' + res.verdict, text: res.verdict.toUpperCase() }),
      document.createTextNode(' ' + (res.verdict === 'green' ? 'All checks passed – the launcher will accept this pack.' :
        res.verdict === 'yellow' ? 'Loads, with warnings.' : 'The launcher will reject this pack.'))]));
    if (res.findings.length) {
      const f = el('div', { class: 'findings' });
      for (const x of res.findings) f.append(el('div', { class: x.level, text: P.findingText(x) }));
      box.append(f);
    }
    if (extra) box.append(extra);
  }
  async function doBuild(ev) {
    ev.preventDefault();
    const meta = formMeta();
    const errs = P.checkMeta(meta);
    if (errs.length) { toast(errs.join('; '), true); return; }
    const gbr = SH.normGbUrl($('bGb').value);
    if (gbr.error) { toast(gbr.error, true); return; }
    meta.links = SH.linksFor(gbr.url);
    const vmsg = SH.versionCheck(projects()[meta.id], meta.version);
    if (vmsg && !confirm(vmsg + ' Build anyway?')) return;
    ST.Prefs.set('form', { name: meta.name, author: meta.author, id: meta.id, version: meta.version, license: meta.license, description: meta.description, priority: $('bPriority').value, gb: gbr.url });
    const mode = $('bCompress').value, prio = $('bPriority').value, g = S.game;
    const hud = hudCount(scopeItems(), mode);
    const items = scopeItems().map((e) => {
      const variants = {};
      let derived = false, ai = false;
      for (const slot of SLOTS) {
        const m = S.vmeta[vk(g, e.hash, slot)];
        if (!m) continue;
        derived = derived || !!m.derived;
        ai = ai || !!m.ai;
        variants[slot] = { fmt: fmtFor(m, mode), w: m.w, h: m.h, load: async () => { const v = await variantRGBA(g, e.hash, slot); return { rgba: v.data, w: v.w, h: v.h }; } };
      }
      return { hash: e.hash, category: catOf(e), kind: ai ? 'ai' : derived ? 'mixed' : 'manual', priority: prio, orig: { w: e.w, h: e.h, fmt: e.fmt || undefined }, variants };
    });
    if (!items.length) return;
    // big packs as several parts
    if ($('bSplit').checked) { await globalThis.SBTS.partsUi.build(meta, items, { gbUrl: gbr.url, hud }); return; }
    try {
      busy('Building pack…', 0);
      const r = await P.buildPack(meta, items, { yieldFn: tick, onProgress: (d, t, what) => busy('Encoding ' + what + ' (' + d + '/' + t + ')…', d / t) });
      busy('Checking pack…');
      const res = await P.validatePack(r.blob, { game: g });
      busy(false);
      const name = meta.id + '-' + meta.version + '.sbpack';
      download(r.blob, name);
      ST.Prefs.set('projects', SH.recordBuild(projects(), meta, gbr.url, new Date().toISOString().slice(0, 10)));
      fillProjects(meta.id, true);
      const tips = el('div', {}, [
        el('p', { text: 'Saved as ' + name + ' (' + (r.blob.size / 1048576).toFixed(1) + ' MB, ' + r.manifest.entries.length + ' textures).' }),
        ...(hud ? [el('p', { class: 'warn hudhint', text: 'Hint: ' + hudText(hud) })] : []),
        el('p', { class: 'muted', text: 'Install: Steelbound launcher › Packs › "+ Add pack…" (or drop the file onto the launcher), then choose texture detail 2× or 4×. Texture packs are Experimental in the launcher.' }),
        el('p', { class: 'row' }, [
          el('button', { text: 'Download again', onclick: () => download(r.blob, name) }),
          res.verdict === 'red' ? null : el('button', { id: 'bShare', class: 'primary', text: 'Prepare for GameBanana…', onclick: () => openShare(r.blob, name) }),
        ]),
      ]);
      $('bResult').hidden = false;
      showFindings($('bResult'), res, tips);
    } catch (er) { busy(false); toast('Build failed: ' + errText(er), true); }
  }

  // ---------------------------------------------------------------- share on GameBanana
  // Prepares files only. The studio has no network access (CSP connect-src
  // 'none'); links open in the browser when the player clicks them.
  function shareInput() {
    const ai = document.querySelector('input[name=sAi]:checked');
    return { ai: ai ? ai.value : '', gb: $('sGb').value, credits: $('sCredits').value.trim(), submitUrl: SH.normSubmitUrl($('sSubmit').value).url || '' };
  }
  function extLink(href, text) { return el('a', { href, target: '_blank', rel: 'noopener noreferrer', text }); }
  async function openShare(blob, fileName) {
    busy('Checking pack…');
    let res;
    try { res = await P.validatePack(blob, {}); } catch (er) { busy(false); toast(errText(er), true); return; }
    busy(false);
    const m = res.manifest;
    if (!m) { toast('Not a valid pack: ' + res.findings.map(P.findingText).join('; '), true); return; }
    const game = m.game && m.game.family === 'line-of-contact' ? 'loc' : 'sb';
    S.share = { blob, name: fileName, res, m, game };
    const pr = projects()[m.id] || {};
    $('sGb').value = pr.gb || (m.links && typeof m.links.gamebanana === 'string' ? m.links.gamebanana : '');
    $('sCredits').value = ST.Prefs.get('credits', {})[m.id] || m.author || '';
    $('sSubmit').value = ST.Prefs.get('gbSubmit.' + game, SH.GB_SUBMIT_DEFAULT[game]) || '';
    for (const r of document.querySelectorAll('input[name=sAi]')) r.checked = false; // asked every time
    if (res.entries.some((x) => x && x.kind === 'ai')) $('sAiYes').checked = true; // made with the studio's AI upscaler
    $('sPack').textContent = fileName + ' · ' + m.name + ' ' + m.version + ' · ' + GAME_NAME[game] + ' · ' + res.entries.length + ' textures · ' +
      (blob.size / 1048576).toFixed(1) + ' MB · check ' + res.verdict.toUpperCase();
    $('sResult').hidden = true;
    $('sResult').textContent = '';
    renderShareChecks();
    if ($('buildDlg').open) $('buildDlg').close();
    $('shareDlg').showModal();
  }
  function renderShareChecks() {
    const sh = S.share;
    if (!sh) return;
    if (sh.parts) { globalThis.SBTS.partsUi.renderShareChecks(); return; }
    const inp = shareInput();
    const stats = SH.packStats(sh.m, sh.res.entries, sh.blob.size);
    const chk = SH.shareCheck(sh.m, sh.res.verdict, stats, inp);
    const gb = SH.normGbUrl($('sGb').value), sbe = SH.normSubmitUrl($('sSubmit').value).error;
    if (sbe) chk.errors.push(sbe);
    const box = $('sChecks');
    box.textContent = '';
    const f = el('div', { class: 'findings' });
    for (const e of chk.errors) f.append(el('div', { class: 'red', text: e }));
    for (const w of chk.warnings) f.append(el('div', { class: 'yellow', text: w }));
    if (chk.errors.length || chk.warnings.length) box.append(f);
    const split = SH.splitSuggestion(sh.m, stats);
    if (split) {
      box.append(el('p', { class: 'muted', text: 'Large pack (' + (stats.size / 1048576).toFixed(0) + ' MB). If it is too big for one upload, build it again with Build pack › Split into parts (' +
        split.map((p) => p.label + ' ' + p.count).join(', ') + ').' }));
    }
    const sub = inp.submitUrl;
    box.append(el('p', { id: 'sSubmitInfo' }, sub ? [document.createTextNode('Submission page: '), extLink(sub, 'Open GameBanana in the browser')]
      : [document.createTextNode(GAME_NAME[sh.game] + ' has no GameBanana game page yet. When the community has made one, paste its submission address above.')]));
    if (gb.url) box.append(el('p', {}, [document.createTextNode('Your page: '), extLink(gb.url, gb.url)]));
    $('sGo').disabled = chk.errors.length > 0;
  }
  async function writeFolder(root, folder, files) {
    const dir = await root.getDirectoryHandle(folder, { create: true });
    for (const f of files) await writeFile(dir, f.path, f.data);
  }
  async function doShare() {
    const sh = S.share;
    if (!sh) return;
    if (sh.parts) { await globalThis.SBTS.partsUi.doShare(); return; }
    const inp = Object.assign(shareInput(), { year: new Date().getFullYear() });
    let r;
    try {
      busy('Preparing GameBanana files…');
      r = await SH.prepareGameBanana(sh.blob, inp, { yieldFn: tick });
    } catch (er) { busy(false); toast('Could not prepare: ' + errText(er), true); return; }
    busy(false);
    if (!r.ok) { toast(r.errors.join(' '), true); renderShareChecks(); return; }
    let where = '';
    if (window.showDirectoryPicker) {
      try {
        const root = await window.showDirectoryPicker({ id: 'sbts-share', mode: 'readwrite' });
        busy('Writing files…');
        await writeFolder(root, r.folder, r.files);
        where = 'Saved in ' + root.name + '/' + r.folder + '.';
      } catch (er) {
        if (er && er.name === 'AbortError') { busy(false); return; }
        where = '';
      } finally { busy(false); }
    }
    if (!where) {
      const name = r.folder + '.zip';
      download(await SH.bundleZip(r.folder, r.files), name);
      where = 'Downloaded ' + name + '. Unpack it and upload only the inner ' + r.files[0].path + '.';
    }
    const checklist = new TextDecoder().decode(r.files.find((x) => x.path === 'checklist.txt').data);
    const out = $('sResult');
    out.textContent = '';
    out.append(el('h3', { text: 'Ready to upload' }),
      el('p', { text: where }),
      el('p', { class: 'muted', text: 'Files: ' + r.files.map((x) => x.path).join(', ') + (r.previews ? '' : ' (no preview images: add your own in-game screenshots)') }),
      el('pre', { class: 'checklist', text: checklist }),
      el('p', { class: 'muted', text: 'After the upload paste the address of your mod page above (Your GameBanana page). It is saved for this pack project and goes into the next build.' }));
    out.hidden = false;
    toast('GameBanana files prepared.');
  }

  // ---------------------------------------------------------------- bulk: external upscalers
  // Export originals as <hash>.png (+ manifest.json, HOW-TO-UPSCALE.txt),
  // import the upscaled files back (matched by the hash in the name), sharp
  // scale many textures. One image in memory at a time; Cancel stops between images.
  function needGame() { if (G()) return true; toast('Open your game image (or a dump folder) first.', true); return false; }
  function scopeEntries(scope) {
    const g = G();
    if (scope === 'all') return g.entries.slice();
    if (scope === 'sel') return Array.from(S.sel[S.game]).map((h) => g.byHash.get(h)).filter(Boolean);
    return S.filtered.slice();
  }
  // The progress box is not in the top layer: the dialog steps aside while a
  // job runs (so Cancel can be reached) and comes back with the result.
  let jobDlg = null;
  function startJob(dlgId) {
    scanAbort = new AbortController();
    $('busyCancel').hidden = false;
    jobDlg = dlgId ? $(dlgId) : null;
    if (jobDlg && jobDlg.open) jobDlg.close();
    return scanAbort.signal;
  }
  function endJob() {
    busy(false);
    $('busyCancel').hidden = true;
    saveVmeta();
    if (jobDlg && !jobDlg.open) jobDlg.showModal();
    jobDlg = null;
  }
  function exportOpts() {
    const min = Math.max(0, Math.min(4096, Math.floor(Number($('xMin').value) || 0)));
    return { byCategory: $('xByCat').checked, alphaSeparate: $('xAlpha').checked, skipLocked: $('xLocked').checked, minSize: min, categoryOf: catOf };
  }
  function updateExportSummary() {
    if (!G()) return;
    const plan = BU.exportPlan(scopeEntries($('xScope').value), exportOpts());
    const na = plan.items.filter((x) => x.alphaFile).length;
    $('xSummary').textContent = (plan.items.length ? plan.items.length + ' textures' : 'Nothing to export with these settings') + (na ? ' (+ ' + na + ' alpha masks)' : '') +
      (plan.skipped.small ? ' · ' + plan.skipped.small + ' smaller ones left out' : '') + (plan.skipped.locked ? ' · ' + plan.skipped.locked + ' not replaceable left out' : '');
    $('xGo').disabled = !plan.items.length;
  }
  function openExport() {
    if (!needGame()) return;
    const p = ST.Prefs.get('bulkExport', {});
    if (p.scope) $('xScope').value = p.scope;
    if (p.byCategory !== undefined) $('xByCat').checked = p.byCategory;
    if (p.alphaSeparate !== undefined) $('xAlpha').checked = p.alphaSeparate;
    if (p.skipLocked !== undefined) $('xLocked').checked = p.skipLocked;
    if (p.minSize !== undefined) $('xMin').value = String(p.minSize);
    $('xResult').hidden = true;
    $('xResult').textContent = '';
    updateExportSummary();
    $('exportDlg').showModal();
  }
  async function writeFile(dir, rel, data) {
    const parts = rel.split('/');
    let d = dir;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
    const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
  }
  async function doExport() {
    const o = exportOpts();
    ST.Prefs.set('bulkExport', { scope: $('xScope').value, byCategory: o.byCategory, alphaSeparate: o.alphaSeparate, skipLocked: o.skipLocked, minSize: o.minSize });
    const g = S.game, src = G().src;
    const plan = BU.exportPlan(scopeEntries($('xScope').value), o);
    if (!plan.items.length) { toast('Nothing to export: no texture is left with these settings.', true); return; }
    const folder = g + '-originals';
    let dir = null, zw = null, where = '';
    if (window.showDirectoryPicker) {
      let root = null;
      try { root = await window.showDirectoryPicker({ id: 'sbts-export', mode: 'readwrite' }); } catch (er) { if (er && er.name === 'AbortError') return; }
      if (root) {
        // an earlier export in this folder is never overwritten without asking
        let old = null;
        try { old = await root.getDirectoryHandle(folder); } catch (er) { old = null; }
        if (old) {
          let clashes, text;
          try {
            clashes = BU.exportClashes(plan, await listNames(old, '', []));
            let count = null;
            if (clashes.indexOf(BU.MANIFEST) >= 0) count = BU.manifestCount(await (await (await old.getFileHandle(BU.MANIFEST)).getFile()).text());
            text = BU.clashText(clashes, plan, count);
          } catch (er) { toast('Could not look into ' + folder + ': ' + errText(er), true); return; }
          if (clashes.length && !confirm(root.name + '/' + folder + ': ' + text + '\n\nOK = overwrite them, Cancel = stop (pick another folder or move the old export first).')) return;
        }
        try {
          dir = await root.getDirectoryHandle(folder, { create: true });
          where = root.name + '/' + folder;
        } catch (er) { dir = null; }
      }
    }
    if (!dir) zw = new Z.ZipWriter();
    const put = (rel, data) => (dir ? writeFile(dir, rel, data) : zw.add(folder + '/' + rel, data, /\.(json|txt)$/.test(rel) ? 8 : 0));
    const signal = startJob('exportDlg');
    const done = [], failed = [];
    try {
      for (let i = 0; i < plan.items.length; i++) {
        if (signal.aborted) break;
        const it = plan.items[i];
        busy('Exporting ' + (i + 1) + ' / ' + plan.items.length + '…', i / plan.items.length);
        try {
          const bytes = new Uint8Array(await (await src.getFile(it.e.file)).arrayBuffer());
          await put(it.file, bytes);
          if (it.alphaFile) {
            const img = await PNG.decodePNG(bytes);
            await put(it.alphaFile, await PNG.encodePNG(BU.alphaMask(img.data), img.w, img.h));
          }
          done.push(it);
        } catch (er) { failed.push(it.hash + ': ' + errText(er)); }
        await tick();
      }
      const cancelled = signal.aborted;
      if (!done.length) {
        endJob();
        const box = $('xResult');
        box.textContent = '';
        box.append(el('p', { class: 'warn', text: 'Nothing exported' + (cancelled ? ' (cancelled)' : '') + '; ' + BU.MANIFEST + ' was not written.' }),
          failed.length ? el('pre', { class: 'checklist', text: 'Not exported (' + failed.length + '):\n' + failed.join('\n') }) : null);
        box.hidden = false;
        toast('Nothing exported.', true);
        return;
      }
      const kept = Object.assign({}, plan, { items: done });
      await put(BU.MANIFEST, new TextEncoder().encode(JSON.stringify(BU.manifestFor(g, kept), null, 1) + '\n'));
      await put(BU.HOWTO, new TextEncoder().encode(BU.howToText(g, kept)));
      if (zw) { busy('Packing zip…'); download(zw.finish(), folder + '.zip'); where = 'the download ' + folder + '.zip'; }
      endJob();
      const box = $('xResult');
      box.textContent = '';
      box.append(el('p', { class: cancelled || failed.length ? 'warn' : '', text: 'Exported ' + done.length + ' textures to ' + where + '.' + (cancelled ? ' Cancelled before the end.' : '') }),
        failed.length ? el('pre', { class: 'checklist', text: 'Not exported (' + failed.length + '):\n' + failed.join('\n') }) : null,
        el('p', { class: 'muted', text: 'Next: upscale the PNG files into a new folder (keep the hash in the names), then Bulk › Import upscaled folder…. See HOW-TO-UPSCALE.txt.' }));
      box.hidden = false;
      toast('Exported ' + done.length + ' textures.');
    } catch (er) { endJob(); toast('Export failed: ' + errText(er), true); }
  }

  const fileOf = (f, path) => ({ path, size: f.size,
    head: async () => new Uint8Array(await f.slice(0, 64).arrayBuffer()), read: async () => new Uint8Array(await f.arrayBuffer()) });
  // Paths of all files below a folder handle (names only, nothing is read).
  async function listNames(dir, rel, out) {
    for await (const [name, h] of dir.entries()) {
      if (out.length > BU.LIMITS.maxZipEntries) throw new Error('more than ' + BU.LIMITS.maxZipEntries + ' files in this folder');
      const r = rel ? rel + '/' + name : name;
      if (h.kind === 'directory') await listNames(h, r, out);
      else out.push(r);
    }
    return out;
  }
  async function walkFiles(dir, rel, out) {
    for await (const [name, h] of dir.entries()) {
      if (out.length > BU.LIMITS.maxZipEntries) throw new Error('more than ' + BU.LIMITS.maxZipEntries + ' files in this folder');
      const r = rel ? rel + '/' + name : name;
      if (h.kind === 'directory') await walkFiles(h, r, out);
      else out.push(fileOf(await h.getFile(), r));
    }
    return out;
  }
  // Files picked one by one (PNG or zip) -> bulk file list.
  async function filesFromList(list) {
    const out = [];
    for (const f of list) {
      const rel = f.webkitRelativePath || f.name;
      if (/\.zip$/i.test(f.name)) {
        const zf = await BU.zipFiles(f);
        for (const z of zf) out.push(Object.assign(z, { path: f.name + '/' + z.path }));
      } else out.push(fileOf(f, rel));
    }
    return out;
  }
  function openImport() {
    if (!needGame()) return;
    const p = ST.Prefs.get('bulkImport', {});
    if (p.alpha && BU.ALPHA_MODES.indexOf(p.alpha) >= 0) $('iAlpha').value = p.alpha;
    if (p.from4 !== undefined) $('iFrom4').checked = p.from4;
    $('iOverwrite').checked = false; // asked every time
    $('iResult').hidden = true;
    $('iResult').textContent = '';
    $('importDlg').showModal();
  }
  async function pickImportFolder() {
    if (!window.showDirectoryPicker) { $('iDirInput').click(); return; }
    let h;
    try { h = await window.showDirectoryPicker({ id: 'sbts-upscaled', mode: 'read' }); } catch (er) { if (er && er.name !== 'AbortError') $('iDirInput').click(); return; }
    busy('Reading folder…');
    let files;
    try { files = await walkFiles(h, '', []); } catch (er) { busy(false); toast('Could not read the folder: ' + errText(er), true); return; }
    busy(false);
    await doImport(files, h.name);
  }
  async function doImport(files, label) {
    const g = S.game, G0 = G();
    const o = { alpha: $('iAlpha').value, from4: $('iFrom4').checked, overwrite: $('iOverwrite').checked };
    ST.Prefs.set('bulkImport', { alpha: o.alpha, from4: o.from4 });
    const signal = startJob('importDlg');
    let R;
    try {
      busy('Matching ' + files.length + ' files…', 0);
      const plan = await BU.planImport(files, G0.byHash, { overwrite: o.overwrite, from4: o.from4, has: (h, s) => hasVar(g, h, s), signal, yieldFn: tick,
        onProgress: (d, t) => busy('Matching files… ' + d + ' / ' + t, d / Math.max(1, t)) });
      R = await BU.runImport(plan, {
        origRGBA: (e) => origRGBA(e, false),
        put: async (hash, slot, r, job) => {
          const old = S.vmeta[vk(g, hash, slot)];
          await putVariant(g, hash, slot, r.rgba, r.w, r.h, { kind: 'mixed', derived: true, source: slot === job.slot ? 'bulk import' : 'bulk import, from 4×',
            fmt: old ? old.fmt : 'auto', note: r.note ? 'Imported: ' + r.note + '.' : '' }, false);
          S.sel[g].add(hash);
        },
      }, { alpha: o.alpha, signal, yieldFn: tick,
        onProgress: (d, t) => busy('Importing ' + d + ' / ' + t + '…', d / Math.max(1, t)) });
    } catch (er) {
      endJob();
      if (er && er.name === 'AbortError') toast('Cancelled.'); else toast('Import failed: ' + errText(er), true);
      return;
    }
    saveSel(g);
    endJob();
    S.lastReport = R;
    if (S.game === g) applyFilters();
    const text = BU.reportText(R, 'Texture Studio ' + P.TOOL_VERSION + ' – import of ' + label + ' into ' + GAME_NAME[g]);
    const box = $('iResult');
    box.textContent = '';
    box.append(el('p', { class: 'summary', id: 'iSummary', text: BU.summaryLine(R) }),
      el('pre', { class: 'checklist report', text }),
      el('p', { class: 'row' }, [el('button', { id: 'iSave', text: 'Save report…', onclick: () => download(new Blob([text], { type: 'text/plain' }), 'import-report-' + g + '.txt') })]));
    box.hidden = false;
    toast(BU.summaryLine(R) + '.');
  }

  function scaleOpts() {
    return { scope: $('kScope').value, method: $('kMethod').value, x2: $('kX2').checked, x4: $('kX4').checked, crisp: $('kCrisp').checked, overwrite: $('kOverwrite').checked };
  }
  function scaleWork() {
    const o = scaleOpts();
    const slots = ['x2', 'x4'].filter((s) => o[s]);
    const list = scopeEntries(o.scope).filter((e) => !e.cpu);
    let todo = 0, kept = 0;
    for (const e of list) for (const s of slots) { if (hasVar(S.game, e.hash, s) && !o.overwrite) kept++; else todo++; }
    return { o, slots, list, todo, kept };
  }
  function updateScaleSummary() {
    if (!G()) return;
    const w = scaleWork();
    const hud = w.o.crisp ? w.list.filter((e) => catOf(e) === 'font_hud').length : 0;
    $('kSummary').textContent = w.list.length + ' textures, ' + w.todo + ' images to make' + (w.kept ? ' · ' + w.kept + ' existing images stay' : '') +
      (hud ? ' · ' + hud + ' HUD & fonts with Keep text crisp' : '');
    $('kGo').disabled = !w.todo;
  }
  function openScale() {
    if (!needGame()) return;
    const p = ST.Prefs.get('bulkScale', {});
    if (p.method && SC.METHODS.indexOf(p.method) >= 0) $('kMethod').value = p.method;
    if (p.crisp !== undefined) $('kCrisp').checked = p.crisp;
    $('kOverwrite').checked = false;
    $('kResult').hidden = true;
    updateScaleSummary();
    $('scaleDlg').showModal();
  }
  async function doScale() {
    const w = scaleWork(), g = S.game;
    ST.Prefs.set('bulkScale', { method: w.o.method, crisp: w.o.crisp });
    const signal = startJob('scaleDlg');
    let made = 0, failed = 0, n = 0;
    try {
      for (const e of w.list) {
        if (signal.aborted) break;
        const slots = w.slots.filter((s) => w.o.overwrite || !hasVar(g, e.hash, s));
        if (!slots.length) continue;
        busy('Scaling ' + (n + 1) + ' / ' + w.list.length + '…', n / w.list.length);
        n++;
        try {
          const o = await origRGBA(e, false);
          const m = BU.batchMethod(catOf(e), w.o.method, w.o.crisp);
          for (const s of slots) {
            const f = s === 'x2' ? 2 : 4;
            const old = S.vmeta[vk(g, e.hash, s)];
            await putVariant(g, e.hash, s, SC.upscale(o.data, o.w, o.h, f, m), o.w * f, o.h * f, { kind: 'mixed', derived: true, source: 'scaled: ' + m, fmt: old ? old.fmt : 'auto' }, false);
            made++;
            await tick();
          }
          S.sel[g].add(e.hash);
        } catch (er) { failed++; }
      }
    } finally { saveSel(g); endJob(); }
    if (S.game === g) applyFilters();
    const msg = made + ' images made' + (failed ? ', ' + failed + ' textures could not be read' : '') + (signal.aborted ? ' (cancelled)' : '') + '.';
    $('kResult').textContent = msg;
    $('kResult').hidden = false;
    updateScaleSummary();
    toast(msg);
  }

  // ---------------------------------------------------------------- check packs / load pack
  async function checkFiles(files) {
    const box = $('cResult');
    box.textContent = '';
    const game = $('cGame').value;
    const packs = [];
    busy('Checking…');
    try {
      for (const f of files) {
        const res = await P.validatePack(f, { game });
        const m = res.manifest || {};
        const wrap = el('div', { class: 'packres' }, [el('b', { text: f.name }), el('span', { class: 'muted', text: '  ' + (m.name || '?') + ' ' + (m.version || '') + ' · ' + res.entries.length + ' textures' })]);
        const inner = el('div');
        showFindings(inner, res);
        wrap.append(inner);
        box.append(wrap);
        packs.push({ label: f.name, entries: res.entries });
      }
      if (packs.length > 1) {
        const ov = P.overlap(packs);
        const t = el('table', { class: 'ov' }, [el('tr', {}, [el('th', { text: 'Order' }), el('th', { text: 'Pack' }), el('th', { text: 'Textures' }), el('th', { text: 'Covered by a higher pack' })])]);
        ov.perPack.forEach((p, i) => t.append(el('tr', {}, [el('td', { text: String(i + 1) }), el('td', { text: p.label }), el('td', { text: String(p.total) }),
          el('td', { text: p.covered ? p.covered + ' (' + Object.entries(p.coveredBy).map(([k, v]) => k + ': ' + v).join(', ') + ')' : '–' })])));
        box.append(el('h3', { text: 'Conflicts' }), t,
          el('p', { class: 'muted', text: ov.shared ? 'When two packs change the same texture, the higher one wins (normal entries before fallback entries).' : 'No conflicts: every texture comes from one pack.' }));
      }
    } catch (er) { toast(errText(er), true); } finally { busy(false); }
  }
  async function loadPack(file) {
    busy('Reading pack…');
    try {
      const res = await P.validatePack(file, {});
      if (!res.manifest) throw new Error('not a valid pack (' + res.findings.map(P.findingText).join('; ') + ')');
      const fam = res.manifest.game && res.manifest.game.family;
      const g = fam === 'line-of-contact' ? 'loc' : fam === 'steel-battalion' ? 'sb' : (S.game || await askGame());
      const Z = globalThis.SBTS.zip;
      const zr = await new Z.ZipReader(file).open();
      let n = 0, skipped = 0;
      for (const e of res.entries) {
        if (!e || !P.HASH_RE.test(e.hash || '')) continue;
        for (const slot of SLOTS) {
          const v = e.variants && e.variants[slot];
          if (!v || typeof v.file !== 'string' || !zr.has(v.file)) continue;
          try {
            const img = DDS.decodeDDSLevel0(await zr.read(v.file));
            await putVariant(g, e.hash, slot, img.data, img.w, img.h, { kind: e.kind || 'manual', derived: e.kind === 'mixed' || e.kind === 'ai', ai: e.kind === 'ai', source: 'from pack', fmt: ['RGBA8', 'BC1', 'BC3'].indexOf(v.fmt) >= 0 ? v.fmt : 'auto' });
            n++;
          } catch (er) { skipped++; }
          busy('Reading pack… ' + n, undefined);
          await tick();
        }
        S.sel[g].add(e.hash);
        if (e.category && P.CATEGORIES.indexOf(e.category) >= 0) {
          const nt = ST.Notes.get(g, e.hash);
          if (!nt.category) { nt.category = e.category === 'effect' ? 'effects' : e.category; ST.Notes.set(g, e.hash, nt); }
        }
      }
      saveSel(g);
      const m = res.manifest;
      ST.Prefs.set('form', { name: m.name, author: m.author, id: m.id, version: m.version, license: m.license, description: m.description || '',
        priority: (res.entries[0] && res.entries[0].priority) || 'normal' });
      busy(false);
      if (S.game === g) applyFilters();
      toast('Loaded ' + n + ' images from ' + file.name + ' into ' + GAME_NAME[g] + (skipped ? ' (' + skipped + ' not readable, e.g. BC7)' : '') + '.');
    } catch (er) { busy(false); toast('Could not load the pack: ' + errText(er), true); }
  }

  // ---------------------------------------------------------------- wiring
  function wire() {
    $('ver').textContent = 'v' + P.TOOL_VERSION;
    $('btnOpen').addEventListener('click', async () => {
      if (window.showDirectoryPicker) {
        try {
          const h = await window.showDirectoryPicker({ id: 'sbts-dump', mode: 'read' });
          try { await ST.Handles.put('last', h); } catch (e) { /* optional */ }
          await loadFromHandle(h);
        } catch (e) { if (e && e.name !== 'AbortError') $('dirInput').click(); }
      } else $('dirInput').click();
    });
    $('dirInput').addEventListener('change', (ev) => { if (ev.target.files.length) loadFromFileList(Array.from(ev.target.files)); ev.target.value = ''; });
    $('btnOpenImage').addEventListener('click', pickImage);
    $('wOpenImage').addEventListener('click', pickImage);
    $('btnOpenGameDir').addEventListener('click', pickGameDir);
    $('wOpenGameDir').addEventListener('click', (ev) => { ev.preventDefault(); pickGameDir(); });
    $('wOpenDump').addEventListener('click', () => $('btnOpen').click());
    $('imgInput').addEventListener('change', (ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) openImageFile(f); });
    $('gameDirInput').addEventListener('change', (ev) => { const fs = Array.from(ev.target.files); ev.target.value = ''; if (fs.length) openGameFileList(fs); });
    $('busyCancel').addEventListener('click', () => { if (scanAbort) scanAbort.abort(); });
    $('btnReopen').addEventListener('click', async () => {
      try {
        const h = await ST.Handles.get('last');
        if (!h) return;
        if ((await h.requestPermission({ mode: 'read' })) !== 'granted') return;
        if (h.kind === 'file') await openImageFile(await h.getFile());
        else await loadFromHandle(h);
      } catch (e) { toast(errText(e), true); }
    });
    for (const id of ['fSearch', 'fSize', 'fAlpha', 'fState', 'fSort']) $(id).addEventListener(id === 'fSearch' ? 'input' : 'change', applyFilters);
    $('btnSelVisible').addEventListener('click', () => {
      const s = S.sel[S.game];
      if (!s) return;
      for (const e of S.filtered) if (!e.cpu) s.add(e.hash);
      saveSel(S.game); applyFilters();
    });
    $('btnSelNone').addEventListener('click', () => { if (!S.game) return; S.sel[S.game].clear(); saveSel(S.game); applyFilters(); });
    // detail
    $('dClose').addEventListener('click', () => dlg.close());
    $('dPrev').addEventListener('click', () => step(-1));
    $('dNext').addEventListener('click', () => step(1));
    dlg.addEventListener('keydown', (ev) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
      if (ev.key === 'ArrowLeft') step(-1);
      if (ev.key === 'ArrowRight') step(1);
    });
    $('dSel').addEventListener('change', () => { const e = curEntry(); if (e) toggleSel(e.hash, $('dSel').checked); });
    $('dZoom').addEventListener('change', applyZoom);
    $('dDark').addEventListener('change', applyZoom);
    $('dCompressed').addEventListener('change', renderDetail);
    $('dCat').addEventListener('change', () => {
      const e = curEntry();
      if (!e) return;
      const n = ST.Notes.get(S.game, e.hash);
      n.category = $('dCat').value === e.category ? '' : $('dCat').value;
      ST.Notes.set(S.game, e.hash, n);
      refreshCard(e.hash);
    });
    $('dTags').addEventListener('change', saveNotes);
    $('dNote').addEventListener('change', saveNotes);
    for (const p of dlg.querySelectorAll('.panel')) {
      const slot = p.dataset.slot;
      for (const c of p.querySelectorAll('[data-act]')) {
        const act = c.dataset.act;
        if (c.tagName === 'SELECT') c.addEventListener('change', () => slotAction(slot, act, c.value));
        else c.addEventListener('click', () => slotAction(slot, act));
      }
      if (slot === 'orig') continue;
      p.addEventListener('dragover', (ev) => { ev.preventDefault(); p.classList.add('drop'); });
      p.addEventListener('dragleave', () => p.classList.remove('drop'));
      p.addEventListener('drop', async (ev) => {
        ev.preventDefault(); p.classList.remove('drop');
        const f = ev.dataTransfer.files[0];
        const e = curEntry();
        if (f && e && !e.cpu) importSlot(slot, new Uint8Array(await f.arrayBuffer()));
      });
    }
    $('slotInput').addEventListener('change', async (ev) => {
      const f = ev.target.files[0];
      const slot = ev.target.dataset.slot;
      ev.target.value = '';
      if (f && slot) importSlot(slot, new Uint8Array(await f.arrayBuffer()));
    });
    // sync scrolling between panels (pixel views)
    const views = Array.from(dlg.querySelectorAll('.view'));
    let syncing = false;
    for (const v of views) {
      v.addEventListener('scroll', () => {
        if (syncing) return;
        syncing = true;
        const fx = v.scrollLeft / Math.max(1, v.scrollWidth - v.clientWidth), fy = v.scrollTop / Math.max(1, v.scrollHeight - v.clientHeight);
        for (const o of views) if (o !== v) { o.scrollLeft = fx * (o.scrollWidth - o.clientWidth); o.scrollTop = fy * (o.scrollHeight - o.clientHeight); }
        requestAnimationFrame(() => { syncing = false; });
      });
    }
    // build
    $('btnBuild').addEventListener('click', openBuild);
    $('buildForm').addEventListener('submit', doBuild);
    $('bCancel').addEventListener('click', (ev) => { ev.preventDefault(); $('buildDlg').close(); });
    $('bScope').addEventListener('change', updateBuildSummary);
    $('bLicense').addEventListener('change', () => { $('bLicenseCustom').disabled = $('bLicense').value !== 'custom'; });
    const autoId = () => { if (!$('bId').dataset.touched && !$('bId').readOnly) $('bId').value = P.makeId($('bAuthor').value, $('bName').value); };
    $('bName').addEventListener('input', autoId);
    $('bAuthor').addEventListener('input', autoId);
    $('bId').addEventListener('input', () => { $('bId').dataset.touched = '1'; updateVerHint(); });
    $('bProject').addEventListener('change', () => pickProject());
    $('bVerPatch').addEventListener('click', () => bumpVersion('patch'));
    $('bVerMinor').addEventListener('click', () => bumpVersion('minor'));
    $('bVersion').addEventListener('input', updateVerHint);
    $('bGb').addEventListener('input', updateVerHint);
    // share on GameBanana (files only, no network)
    $('btnShare').addEventListener('click', () => $('shareInput').click());
    $('shareInput').addEventListener('change', (ev) => {
      const fs = Array.from(ev.target.files);
      ev.target.value = '';
      if (fs.length) globalThis.SBTS.partsUi.openShareFiles(fs); // parts of a pack, or one pack (back to openShare)
    });
    $('sGo').addEventListener('click', doShare);
    $('sClose').addEventListener('click', () => $('shareDlg').close());
    for (const r of document.querySelectorAll('input[name=sAi]')) r.addEventListener('change', renderShareChecks);
    $('sCredits').addEventListener('input', () => {
      const c = ST.Prefs.get('credits', {});
      if (S.share && S.share.m) { c[S.share.id || S.share.m.id] = $('sCredits').value; ST.Prefs.set('credits', c); }
    });
    $('sGb').addEventListener('input', () => {
      const r = SH.normGbUrl($('sGb').value);
      if (!r.error && S.share && S.share.m) ST.Prefs.set('projects', SH.setProjectGb(projects(), S.share.id || S.share.m.id, r.url));
      renderShareChecks();
    });
    $('sSubmit').addEventListener('input', () => {
      const r = SH.normSubmitUrl($('sSubmit').value);
      if (!r.error && S.share) ST.Prefs.set('gbSubmit.' + S.share.game, r.url);
      renderShareChecks();
    });
    $('bCompress').value = ST.Prefs.get('compress', 'bc');
    $('bCompress').addEventListener('change', () => { ST.Prefs.set('compress', $('bCompress').value); updateBuildSummary(); });
    // check / load
    $('btnCheck').addEventListener('click', () => { $('cGame').value = S.game || 'sb'; $('cResult').textContent = ''; $('checkDlg').showModal(); });
    $('cPick').addEventListener('click', () => $('cInput').click());
    $('cInput').addEventListener('change', (ev) => { const fs = Array.from(ev.target.files); ev.target.value = ''; if (fs.length) checkFiles(fs); });
    $('cClose').addEventListener('click', () => $('checkDlg').close());
    $('btnLoadPack').addEventListener('click', () => $('loadPackInput').click());
    $('loadPackInput').addEventListener('change', (ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) loadPack(f); });
    // bulk: external upscalers
    $('btnBulkExport').addEventListener('click', openExport);
    $('btnBulkImport').addEventListener('click', openImport);
    $('btnBulkScale').addEventListener('click', openScale);
    for (const id of ['xScope', 'xByCat', 'xAlpha', 'xLocked', 'xMin']) $(id).addEventListener(id === 'xMin' ? 'input' : 'change', updateExportSummary);
    $('xGo').addEventListener('click', doExport);
    $('xClose').addEventListener('click', () => $('exportDlg').close());
    $('iFolder').addEventListener('click', pickImportFolder);
    $('iFiles').addEventListener('click', () => $('iFileInput').click());
    $('iClose').addEventListener('click', () => $('importDlg').close());
    for (const id of ['iDirInput', 'iFileInput']) {
      $(id).addEventListener('change', async (ev) => {
        const list = Array.from(ev.target.files);
        ev.target.value = '';
        if (!list.length) return;
        let files;
        try { files = await filesFromList(list); } catch (er) { toast('Could not read the files: ' + errText(er), true); return; }
        const top = list[0].webkitRelativePath ? list[0].webkitRelativePath.split('/')[0] : (list.length === 1 ? list[0].name : list.length + ' files');
        await doImport(files, top);
      });
    }
    for (const id of ['kScope', 'kMethod', 'kX2', 'kX4', 'kCrisp', 'kOverwrite']) $(id).addEventListener('change', updateScaleSummary);
    $('kGo').addEventListener('click', doScale);
    $('kClose').addEventListener('click', () => $('scaleDlg').close());
    // notes, help, clear
    $('btnNotesExport').addEventListener('click', () => download(new Blob([ST.Notes.exportJson()], { type: 'application/json' }), 'texture-notes.json'));
    $('btnNotesImport').addEventListener('click', () => $('notesInput').click());
    $('notesInput').addEventListener('change', async (ev) => {
      const f = ev.target.files[0];
      ev.target.value = '';
      if (!f) return;
      try { toast('Imported notes for ' + ST.Notes.importJson(await f.text()) + ' textures.'); applyFilters(); } catch (er) { toast(errText(er), true); }
    });
    $('btnClearWork').addEventListener('click', async () => {
      if (!S.game || !confirm('Remove all your 2×/4× images for ' + GAME_NAME[S.game] + ' from this browser?')) return;
      await ST.Variants.clearGame(S.game);
      for (const k of Object.keys(S.vmeta)) if (k.startsWith(S.game + ':')) delete S.vmeta[k];
      saveVmeta(); S.cache.clear(); applyFilters();
    });
    const help = (ev) => { if (ev) ev.preventDefault(); $('helpDlg').showModal(); };
    $('btnHelp').addEventListener('click', help);
    $('lnkHelp').addEventListener('click', help);
    $('hClose').addEventListener('click', () => $('helpDlg').close());
    for (const d of document.querySelectorAll('details.menu')) d.addEventListener('click', (ev) => { if (ev.target.tagName === 'BUTTON') d.open = false; });
    // filters from last time
    const f = ST.Prefs.get('filters', {});
    if (f.q) $('fSearch').value = f.q;
    if (f.alpha) $('fAlpha').value = f.alpha;
    if (f.state) $('fState').value = f.state;
    if (f.sort) $('fSort').value = f.sort;
  }

  async function start() {
    wire();
    await reconcile();
    try {
      const h = window.showDirectoryPicker ? await ST.Handles.get('last') : null;
      if (h) { $('btnReopen').hidden = false; $('btnReopen').textContent = 'Reopen "' + h.name + '"'; }
    } catch (e) { /* no stored handle */ }
  }
  // open a texture by hash (quality report), clearing filters that hide it
  function openByHash(hash) {
    let i = S.filtered.findIndex((e) => e.hash === hash);
    if (i < 0) {
      $('fSearch').value = hash; $('fState').value = ''; $('fAlpha').value = ''; $('fSize').value = '';
      ST.Prefs.set('catsOff', ['cpu']);
      buildFilterOptions();
      applyFilters();
      i = S.filtered.findIndex((e) => e.hash === hash);
    }
    if (i >= 0) openDetail(i);
    return i >= 0;
  }
  // for the AI upscaler (upscale-ui.js)
  globalThis.SBTS.app = { state: S, studio: { G, curEntry, catOf, origRGBA, variantRGBA, putVariant, hasVar, vk, toggleSel, saveSel, saveVmeta, refreshCard,
    updateStatus, renderDetail, applyFilters, busy, toast, startJob, endJob, scopeEntries, needGame, tick, errText, el, download, FACTOR } };
  // functions for guide.js, parts-ui.js and quality-ui.js
  globalThis.SBTS.app.ui = { el, busy, toast, download, tick, errText, showFindings, writeFolder, projects, fillProjects, extLink, scopeItems, shareInput, openShare,
    curEntry, origRGBA, variantRGBA, putVariant, refreshCard, updateStatus, renderDetail, openByHash, fmtFor, catOf, toggleSel,
    vmeta: (g, h, s) => S.vmeta[vk(g, h, s)], hasAny, G, GAME_NAME, SLOTS, FACTOR };
  start();
})();
