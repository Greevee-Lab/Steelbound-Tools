// SPDX-License-Identifier: GPL-3.0-or-later
// upscale-ui.js - the studio's own AI upscaler in the user interface:
// Models (add / list / remove .onnx files, model guide), "AI upscale…" for
// one texture with preview, and "Bulk › AI upscale many…" with a setting per
// category. Everything runs offline; models run in a worker (upscale-run.js).
// Every AI result is marked (meta.ai) and makes the pack kind "ai".
(function () {
  'use strict';
  const NS = globalThis.SBTS;
  const { upRun: R, upStore: MS, scale: SC, dump: DU, store: ST, upOnnx: O } = NS;
  const A = NS.app.studio, S = NS.app.state;
  const $ = (id) => document.getElementById(id);
  const el = A.el;
  const METHODS = { ai: 'AI model', crisp: 'Keep text crisp', scale2x: 'Scale2x (edges)', bicubic: 'Bicubic (smooth)', skip: 'leave out' };
  const CATS = DU.DUMP_CATEGORIES.filter((c) => c !== 'cpu');
  function defaultPresets() {
    const p = {};
    for (const c of CATS) p[c] = { method: c === 'font_hud' ? 'crisp' : 'ai', wrap: c === 'ground' };
    return p;
  }
  const pct = (v) => Math.round(v * 100) + ' %';
  function eta(s) {
    if (s === null || !isFinite(s)) return '';
    if (s < 60) return 'about ' + Math.max(1, Math.round(s)) + ' s left';
    return 'about ' + Math.round(s / 60) + ' min left';
  }
  const mb = (n) => (n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB');
  const weights = (n) => (n >= 1e5 ? (n / 1e6).toFixed(1) + ' M' : Math.round(n / 1000) + ' k') + ' weights';
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  // ------------------------------------------------------------ runner (one model at a time)
  let runner = null, runnerKey = '', opening = null;
  function closeRunner() { if (runner) runner.close(); runner = null; runnerKey = ''; }
  async function getRunner(id) {
    const backend = ST.Prefs.get('ai.backend', 'auto'), key = id + '|' + backend;
    if (runner && runnerKey === key && runner.boxes.length && !runner.boxes.some((b) => b.dead)) return runner;
    if (opening && opening.key === key) return opening.p;
    closeRunner();
    const p = (async () => {
      const meta = await MS.get(id);
      if (!meta) throw new Error('model not found – pick another one');
      if (meta.refused) throw new O.ModelError('the studio refused this model earlier: ' + meta.refused + ' (remove it in Models)');
      const bytes = await MS.bytes(id);
      const r = await R.WorkerRunner.open(bytes, meta.settings || {}, { backend });
      r.meta = meta;
      return r;
    })();
    opening = { key, p };
    try { runner = await p; runnerKey = key; return runner; } finally { opening = null; }
  }
  // A model that fails a check while it runs (memory, size rule) is marked in
  // the list and not run again; the built-in model is never marked.
  async function refuse(id, er) {
    if (!(er instanceof O.ModelError)) return;
    try {
      const m = await MS.get(id);
      if (!m || m.bundled || m.refused) return;
      m.refused = A.errText(er);
      await MS.update(m);
    } catch (e) { /* storage gone: the run still stopped */ }
  }
  // A GPU error (driver reset, out of memory, refused step): offer the processor.
  function offerCpu(er) {
    if (!(er && er.gpu) || ST.Prefs.get('ai.backend', 'auto') === 'cpu') return false;
    closeRunner();
    if (!confirm('The graphics card stopped the AI upscaler:\n' + A.errText(er) + '\n\nRun the model on the processor instead? (slower, but works on every computer; you can change this in Models.)')) return false;
    ST.Prefs.set('ai.backend', 'cpu');
    return true;
  }
  const backendText = (r) => (r.backend === 'webgpu' ? 'graphics card (WebGPU' + (r.adapter ? ', ' + r.adapter : '') + ')' : 'processor (' + r.parallel + ' threads)') + (r.note ? ' – ' + r.note : '');

  async function fillModels(sel) {
    const list = await MS.list(), last = ST.Prefs.get('ai.model', MS.BUNDLED[0].id);
    sel.textContent = '';
    for (const m of list) sel.append(el('option', { value: m.id, text: m.name + ' · ' + m.factor + '×' }));
    sel.value = list.some((m) => m.id === last) ? last : list[0].id;
    return list;
  }

  // Result images for the slots from one model run (4× model: 2× reduced from 4×; 2× model: 4× = second run).
  async function slotImages(r, img, opts, slots, onProgress, signal) {
    const f = r.info.factor, out = {};
    const res = await R.upscaleImage(r, img, opts, onProgress, signal);
    if (f === 4) {
      if (slots.includes('x4')) out.x4 = res.data;
      if (slots.includes('x2')) out.x2 = SC.restoreHidden(SC.resize(res.data, res.w, res.h, img.w * 2, img.h * 2, 'auto'), img.w * 2, img.h * 2, img.data, img.w, img.h, opts && opts.wrap, true);
    } else {
      if (slots.includes('x2')) out.x2 = res.data;
      if (slots.includes('x4')) out.x4 = (await R.upscaleImage(r, res, opts, onProgress, signal)).data;
    }
    return { out, ms: res.ms };
  }
  async function putAi(g, e, slot, data, name) {
    const f = A.FACTOR[slot], old = S.vmeta[A.vk(g, e.hash, slot)];
    await A.putVariant(g, e.hash, slot, data, e.w * f, e.h * f, { kind: 'ai', derived: true, ai: true, source: 'AI: ' + name, fmt: old ? old.fmt : 'auto' }, false);
  }

  // ------------------------------------------------------------ one texture
  let single = null; // {e, g, result, abort}
  function drawTo(cv, w, h, data, box) {
    const s = Math.max(1, Math.floor(box / Math.max(w, h)));
    const k = Math.min(1, box / Math.max(w, h));
    cv.width = w; cv.height = h;
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), w, h), 0, 0);
    cv.style.width = Math.round(w * (s > 1 ? s : k)) + 'px';
    cv.style.height = Math.round(h * (s > 1 ? s : k)) + 'px';
  }
  function sliderText() {
    $('aStrengthV').textContent = $('aStrength').value + ' %';
    $('aSharpenV').textContent = $('aSharpen').value + ' %';
    $('mStrengthV').textContent = $('mStrength').value + ' %';
    $('mSharpenV').textContent = $('mSharpen').value + ' %';
  }
  async function openSingle() {
    const e = A.curEntry();
    if (!e || e.cpu) return;
    single = { e, g: S.game, result: null, abort: null };
    await fillModels($('aModel'));
    const p = ST.Prefs.get('ai.single', {});
    if (p.alpha) $('aAlpha').value = p.alpha;
    if (p.slot) $('aSlot').value = p.slot;
    $('aWrap').checked = A.catOf(e) === 'ground';
    $('aApply').disabled = true;
    $('aProg').hidden = true;
    $('aPrevCap').textContent = 'Result';
    const cr = $('aPrevR'); cr.width = 1; cr.height = 1;
    try { const o = await A.origRGBA(e); drawTo($('aPrevO'), o.w, o.h, o.data, 320); } catch (er) { A.toast(A.errText(er), true); return; }
    $('aInfo').textContent = e.w + ' × ' + e.h + ' → 2× ' + e.w * 2 + ' × ' + e.h * 2 + ', 4× ' + e.w * 4 + ' × ' + e.h * 4 + (A.catOf(e) === 'font_hud' ? ' · Text and HUD often look better with Sharp scale › Keep text crisp.' : '');
    sliderText();
    $('aiDlg').showModal();
  }
  async function runSingle() {
    if (!single) return;
    const { e } = single, id = $('aModel').value;
    ST.Prefs.set('ai.model', id);
    ST.Prefs.set('ai.single', { alpha: $('aAlpha').value, slot: $('aSlot').value });
    const ac = new AbortController();
    single.abort = ac;
    $('aRun').disabled = true; $('aApply').disabled = true;
    $('aProg').hidden = false; $('aBar').removeAttribute('value'); $('aProgText').textContent = 'Loading the model…';
    try {
      const r = await getRunner(id);
      ac.signal.addEventListener('abort', closeRunner);
      const o = await A.origRGBA(e);
      $('aProgText').textContent = 'Upscaling on the ' + backendText(r) + '…';
      const slots = $('aSlot').value === 'both' ? ['x2', 'x4'] : [$('aSlot').value];
      const opts = { wrap: $('aWrap').checked, alpha: $('aAlpha').value, strength: $('aStrength').value / 100, sharpen: $('aSharpen').value / 100 };
      const t0 = Date.now();
      const { out } = await slotImages(r, o, opts, slots, (d, t, s) => { $('aBar').value = d / t; $('aProgText').textContent = 'Tile ' + d + ' / ' + t + (s ? ' · ' + eta(s) : ''); }, ac.signal);
      single.result = { out, name: r.meta.name, ms: Date.now() - t0 };
      const show = out.x4 ? 'x4' : 'x2', f = A.FACTOR[show];
      drawTo($('aPrevR'), e.w * f, e.h * f, out[show], 320);
      $('aPrevCap').textContent = show.slice(1) + '× result · ' + (single.result.ms / 1000).toFixed(1) + ' s · ' + r.meta.name + ' · ' + (r.backend === 'webgpu' ? 'WebGPU' : 'CPU');
      $('aApply').disabled = false;
      $('aProg').hidden = true;
    } catch (er) {
      $('aProg').hidden = true;
      if (er && er.name === 'AbortError') A.toast('Cancelled.');
      else if (offerCpu(er)) { single.abort = null; $('aRun').disabled = false; return runSingle(); }
      else { closeRunner(); await refuse(id, er); A.toast('AI upscale failed: ' + A.errText(er), true); }
    } finally { $('aRun').disabled = false; single.abort = null; }
  }
  async function applySingle() {
    if (!single || !single.result) return;
    const { e, g } = single, out = single.result.out;
    const own = Object.keys(out).filter((s) => { const m = S.vmeta[A.vk(g, e.hash, s)]; return m && !m.derived; });
    if (own.length && !confirm('Replace your own ' + own.join(' and ') + ' image with the AI result?')) return;
    for (const s of Object.keys(out)) await putAi(g, e, s, out[s], single.result.name);
    A.saveVmeta();
    if (!S.sel[g].has(e.hash)) A.toggleSel(e.hash, true);
    A.refreshCard(e.hash); A.updateStatus(); A.renderDetail();
    $('aiDlg').close();
    A.toast('AI result set for ' + Object.keys(out).map((s) => s.slice(1) + '×').join(' and ') + '.');
  }

  // ------------------------------------------------------------ many textures
  function presets() { return Object.assign(defaultPresets(), ST.Prefs.get('ai.presets', {})); }
  function renderPresets(p) {
    const t = $('mPresets');
    t.textContent = '';
    t.append(el('tr', {}, [el('th', { text: 'Category' }), el('th', { text: 'Method' }), el('th', { text: 'Tiling (wrap edges)' }), el('th', { text: 'Textures' })]));
    for (const c of CATS) {
      const sel = el('select', { 'data-cat': c, 'aria-label': 'Method for ' + DU.CATEGORY_LABEL[c] });
      for (const [k, v] of Object.entries(METHODS)) sel.append(el('option', { value: k, text: v }));
      sel.value = p[c].method;
      const wrap = el('input', { type: 'checkbox', 'data-wrap': c, 'aria-label': 'Wrap edges for ' + DU.CATEGORY_LABEL[c] });
      wrap.checked = !!p[c].wrap;
      sel.addEventListener('change', updateMany); wrap.addEventListener('change', updateMany);
      t.append(el('tr', {}, [el('td', { text: DU.CATEGORY_LABEL[c] }), el('td', {}, sel), el('td', {}, wrap), el('td', { class: 'num', 'data-count': c, text: '0' })]));
    }
  }
  function readPresets() {
    const p = {};
    for (const c of CATS) p[c] = { method: document.querySelector('#mPresets [data-cat="' + c + '"]').value, wrap: document.querySelector('#mPresets [data-wrap="' + c + '"]').checked };
    return p;
  }
  function manyWork() {
    const slots = [$('mX2').checked && 'x2', $('mX4').checked && 'x4'].filter(Boolean);
    const list = A.scopeEntries($('mScope').value).filter((e) => !e.cpu);
    return { slots, list, presets: readPresets(), overwrite: $('mOverwrite').checked };
  }
  function updateMany() {
    const w = manyWork(), g = S.game, counts = {};
    let todo = 0, ai = 0, kept = 0, px = 0;
    for (const e of w.list) {
      const c = A.catOf(e), p = w.presets[c] || w.presets.unknown;
      counts[c] = (counts[c] || 0) + 1;
      if (p.method === 'skip') continue;
      const slots = w.slots.filter((s) => w.overwrite || !A.hasVar(g, e.hash, s));
      if (!slots.length) { kept++; continue; }
      todo++;
      if (p.method === 'ai') { ai++; px += e.w * e.h; }
    }
    for (const c of CATS) { const td = document.querySelector('#mPresets [data-count="' + c + '"]'); if (td) td.textContent = String(counts[c] || 0); }
    $('mSummary').textContent = w.list.length + ' textures · ' + todo + ' to make (' + ai + ' with the AI model, ' + (px / 1e6).toFixed(1) + ' megapixels)' +
      (kept ? ' · ' + kept + ' keep their images' : '') + (w.slots.length ? '' : ' · pick 2× and/or 4×');
    $('mGo').disabled = !todo || !w.slots.length;
  }
  async function openMany() {
    if (!A.needGame()) return;
    await fillModels($('mModel'));
    const p = ST.Prefs.get('ai.many', {});
    if (p.alpha) $('mAlpha').value = p.alpha;
    $('mOverwrite').checked = false;
    renderPresets(presets());
    $('mResult').hidden = true;
    sliderText();
    updateMany();
    $('aiManyDlg').showModal();
  }
  async function doMany() {
    const w = manyWork(), g = S.game, id = $('mModel').value;
    ST.Prefs.set('ai.presets', w.presets);
    ST.Prefs.set('ai.model', id);
    ST.Prefs.set('ai.many', { alpha: $('mAlpha').value });
    const opts = { alpha: $('mAlpha').value, strength: $('mStrength').value / 100, sharpen: $('mSharpen').value / 100 };
    const signal = A.startJob('aiManyDlg');
    const rep = { made: 0, textures: 0, ai: 0, classic: 0, kept: 0, left: 0, failed: [], ms: 0, backend: '' };
    const t0 = Date.now();
    let r = null, n = 0, pxDone = 0, msAi = 0;
    const pxAll = w.list.reduce((s, e) => s + ((w.presets[A.catOf(e)] || {}).method === 'ai' ? e.w * e.h : 0), 0);
    const onAbort = () => closeRunner();
    signal.addEventListener('abort', onAbort);
    try {
      for (let li = 0; li < w.list.length; li++) {
        const e = w.list[li];
        if (signal.aborted) break;
        n++;
        const p = w.presets[A.catOf(e)] || w.presets.unknown;
        if (p.method === 'skip') { rep.left++; continue; }
        const slots = w.slots.filter((s) => w.overwrite || !A.hasVar(g, e.hash, s));
        if (!slots.length) { rep.kept++; continue; }
        const base = 'Upscaling ' + n + ' / ' + w.list.length + ' (' + e.hash + ')';
        A.busy(base + '…', n / w.list.length);
        try {
          const o = await A.origRGBA(e, false);
          if (p.method === 'ai') {
            if (!r) { A.busy('Loading the model…'); r = await getRunner(id); rep.backend = backendText(r); }
            const t1 = Date.now();
            const { out } = await slotImages(r, o, Object.assign({ wrap: p.wrap }, opts), slots, (d, t) => {
              const done = pxDone + e.w * e.h * d / t, el2 = msAi + Date.now() - t1;
              A.busy(base + ' – tile ' + d + '/' + t + (done > 0 ? ' · ' + eta((el2 / 1000) * (pxAll - done) / done) : ''), done / Math.max(1, pxAll));
            }, signal);
            msAi += Date.now() - t1; pxDone += e.w * e.h;
            for (const s of slots) { await putAi(g, e, s, out[s], r.meta.name); rep.made++; }
            rep.ai++;
          } else {
            for (const s of slots) {
              const f = A.FACTOR[s], old = S.vmeta[A.vk(g, e.hash, s)];
              await A.putVariant(g, e.hash, s, SC.upscale(o.data, o.w, o.h, f, p.method), o.w * f, o.h * f, { kind: 'mixed', derived: true, source: 'scaled: ' + p.method, fmt: old ? old.fmt : 'auto' }, false);
              rep.made++;
            }
            rep.classic++;
          }
          rep.textures++;
          S.sel[g].add(e.hash);
          await A.tick();
        } catch (er) {
          if (er && er.name === 'AbortError') break;
          // GPU stopped: on the processor this texture runs again
          if (offerCpu(er)) { r = null; li--; n--; continue; }
          rep.failed.push(e.hash + ': ' + A.errText(er));
          if (er instanceof O.ModelError || /worker|GPU|tile took/.test(A.errText(er))) { closeRunner(); r = null; if (er instanceof O.ModelError || er.timeout) { await refuse(id, er); break; } }
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      A.saveSel(g);
      // endJob() saves the image metadata (putVariant(..., false) leaves it to
      // the caller): AI marks survive a reload
      A.endJob();
    }
    rep.ms = Date.now() - t0;
    if (S.game === g) A.applyFilters();
    const box = $('mResult');
    box.textContent = '';
    box.append(el('p', { class: 'summary', text: plural(rep.made, 'image', 'images') + ' made for ' + plural(rep.textures, 'texture', 'textures') + ' (' + rep.ai + ' with the AI model, ' + rep.classic + ' classic) in ' +
      Math.round(rep.ms / 1000) + ' s' + (signal.aborted ? ' – cancelled' : '') + '.' }));
    const lines = [];
    if (rep.backend) lines.push('Model ran on the ' + rep.backend + '.');
    if (rep.kept) lines.push(plural(rep.kept, 'texture', 'textures') + ' kept ' + (rep.kept === 1 ? 'its' : 'their') + ' images (tick "replace images that are already there" to redo them).');
    if (rep.left) lines.push(plural(rep.left, 'texture', 'textures') + ' left out by their category setting.');
    for (const l of lines) box.append(el('p', { class: 'muted', text: l }));
    if (rep.failed.length) box.append(el('div', { class: 'findings' }, rep.failed.slice(0, 20).map((f) => el('div', { class: 'red', text: f }))));
    box.hidden = false;
    NS.app.lastAiReport = rep;
  }

  // ------------------------------------------------------------ models
  async function renderModels() {
    const list = await MS.list(), box = $('mdList');
    box.textContent = '';
    for (const m of list) {
      const acts = [el('button', Object.assign({ text: 'Test speed', title: 'Upscale a 256 × 256 test pattern and show the time', onclick: () => testSpeed(m, row) }, m.refused ? { disabled: '' } : {}))];
      if (!m.bundled) {
        acts.push(el('button', { text: 'Settings…', onclick: () => editModel(m) }));
        acts.push(el('button', { class: 'danger', text: 'Remove', onclick: async () => { if (!confirm('Remove the model ' + m.name + ' from this browser?')) return; await MS.remove(m.id); closeRunner(); renderModels(); } }));
      }
      const row = el('div', { class: 'mdrow' }, [
        el('div', {}, [el('b', { text: m.name }), el('span', { class: 'muted', text: '  ' + m.factor + '× · ' + mb(m.size) + (m.params ? ' · ' + weights(m.params) : '') }),
          el('div', { class: 'muted small', text: (m.bundled ? 'Comes with the studio. ' : 'Added ' + new Date(m.added).toLocaleDateString() + ' from ' + m.file + '. ') +
            'License: ' + (m.license || 'not given') + (m.note ? ' · ' + m.note : '') + ' · SHA-256 ' + m.sha256.slice(0, 16) + '…', title: 'SHA-256 ' + m.sha256 }),
          m.refused ? el('div', { class: 'red small', text: 'Refused: ' + m.refused + ' – remove this model.' }) : null,
          el('div', { class: 'mdtest small' })].filter(Boolean)),
        el('div', { class: 'row' }, acts)]);
      box.append(row);
    }
  }
  async function testSpeed(m, row) {
    const out = row.querySelector('.mdtest');
    out.textContent = 'Testing…';
    out.dataset.running = '1';
    try {
      const r = await getRunner(m.id), n = 256, data = new Uint8Array(n * n * 4);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = (y * n + x) * 4; data[i] = (x * 5) & 255; data[i + 1] = ((x ^ y) & 16) ? 220 : 40; data[i + 2] = (y * 3) & 255; data[i + 3] = 255; }
      const res = await R.upscaleImage(r, { w: n, h: n, data }, {}, (d, t) => { out.textContent = 'Testing… tile ' + d + ' / ' + t; });
      out.textContent = n + ' × ' + n + ' → ' + res.w + ' × ' + res.h + ' in ' + (res.ms / 1000).toFixed(1) + ' s on the ' + backendText(r) + '.';
      out.dataset.ms = String(res.ms);
      out.dataset.backend = r.backend;
    } catch (er) {
      if (offerCpu(er)) { $('mdBackend').value = 'cpu'; return testSpeed(m, row); }
      out.textContent = 'Test failed: ' + A.errText(er); closeRunner();
      if (er instanceof O.ModelError) { await refuse(m.id, er); renderModels(); }
    } finally { delete out.dataset.running; }
  }
  function openModels() {
    $('mdBackend').value = ST.Prefs.get('ai.backend', 'auto');
    $('mdGpu').textContent = navigator.gpu ? 'This browser offers WebGPU: models run on the graphics card.' : 'This browser offers no WebGPU: models run on the processor (slower). Current Chrome or Edge offer WebGPU on most computers.';
    renderModels();
    if (!$('modelsDlg').open) $('modelsDlg').showModal();
  }

  // add / edit
  let adding = null; // {bytes, meta}
  async function addFile(file) {
    if (!/\.onnx$/i.test(file.name)) {
      A.toast((/\.(pth|pt|ckpt|safetensors|bin)$/i.test(file.name) ? file.name + ' is a PyTorch file. Convert it to ONNX outside the studio first (see Models › Where to get models…).' : file.name + ' is not an .onnx file.'), true);
      return;
    }
    if (file.size > O.LIMITS.maxFileBytes) { A.toast(file.name + ' is larger than ' + mb(O.LIMITS.maxFileBytes) + '.', true); return; }
    A.busy('Checking ' + file.name + '…');
    try {
      // the file is handed to a worker (no copy): checksum, reading and the
      // check run there, never on the page - the page stays responsive
      const chk = await R.checkModel(new Uint8Array(await file.arrayBuffer()), 60000);
      const bytes = chk.bytes, sha = chk.sha256, info = chk.info;
      const dup = (await MS.list()).find((m) => m.sha256 === sha);
      if (dup) { A.busy(false); A.toast('This model is already there: ' + dup.name + '.', true); return; }
      A.busy(false);
      const meta = { id: 'own:' + sha.slice(0, 24), name: file.name.replace(/\.onnx$/i, ''), file: file.name, size: bytes.length, sha256: sha, factor: info.factor,
        align: info.align, params: info.params, macsPerPixel: info.macsPerPixel, settings: { range: 1, bgr: false }, license: '', note: '', added: Date.now() };
      adding = { bytes, meta };
      showAdd(meta, info);
    } catch (er) {
      A.busy(false);
      A.toast('This model cannot be used: ' + A.errText(er), true);
    }
  }
  function showAdd(meta, info) {
    const rel = MS.BUNDLED[0].macsPerPixel || 1209024;
    $('maInfo').textContent = meta.file + ' · ' + meta.factor + '× · ' + mb(meta.size) + ' · ' + weights(meta.params) + ' · ' +
      (meta.align > 1 ? 'tiles in multiples of ' + meta.align + ' px' : 'any size') + ' · about ' + Math.max(0.1, (meta.macsPerPixel || 0) / rel).toFixed(1) + '× the work of the built-in model' +
      (info && info.receptive ? '' : '');
    $('maName').value = meta.name; $('maNote').value = meta.note || ''; $('maLicense').value = meta.license || '';
    $('maBgr').value = meta.settings.bgr ? 'bgr' : 'rgb'; $('maRange').value = String(meta.settings.range || 1);
    $('maSave').textContent = adding && adding.bytes ? 'Add' : 'Save';
    $('modelAddDlg').showModal();
  }
  function editModel(m) { adding = { bytes: null, meta: Object.assign({}, m) }; showAdd(adding.meta); }
  async function saveAdd() {
    if (!adding) return;
    const m = adding.meta;
    m.name = $('maName').value.trim() || m.file; m.note = $('maNote').value.trim(); m.license = $('maLicense').value.trim();
    m.settings = { bgr: $('maBgr').value === 'bgr', range: Number($('maRange').value) === 255 ? 255 : 1 };
    try {
      if (adding.bytes) await MS.put(m, adding.bytes); else await MS.update(m);
    } catch (er) { A.toast('Could not store the model: ' + A.errText(er), true); return; }
    closeRunner();
    ST.Prefs.set('ai.model', m.id);
    adding = null;
    $('modelAddDlg').close();
    A.toast('Model ' + m.name + ' is ready.');
    openModels();
  }

  // ------------------------------------------------------------ wiring
  function wire() {
    $('dAi').addEventListener('click', openSingle);
    $('aRun').addEventListener('click', runSingle);
    $('aApply').addEventListener('click', applySingle);
    $('aCancel').addEventListener('click', () => { if (single && single.abort) single.abort.abort(); });
    $('aClose').addEventListener('click', () => { if (single && single.abort) single.abort.abort(); $('aiDlg').close(); });
    for (const id of ['aStrength', 'aSharpen', 'mStrength', 'mSharpen']) $(id).addEventListener('input', sliderText);
    $('btnBulkAi').addEventListener('click', openMany);
    for (const id of ['mScope', 'mX2', 'mX4', 'mOverwrite']) $(id).addEventListener('change', updateMany);
    $('mDefaults').addEventListener('click', () => { renderPresets(defaultPresets()); updateMany(); });
    $('mGo').addEventListener('click', doMany);
    $('mClose').addEventListener('click', () => $('aiManyDlg').close());
    $('btnModels').addEventListener('click', openModels);
    $('btnModelAdd').addEventListener('click', () => $('mdInput').click());
    $('mdAdd').addEventListener('click', () => $('mdInput').click());
    $('mdInput').addEventListener('change', (ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) addFile(f); });
    $('mdBackend').addEventListener('change', () => { ST.Prefs.set('ai.backend', $('mdBackend').value); closeRunner(); renderModels(); });
    $('mdClose').addEventListener('click', () => $('modelsDlg').close());
    // closing the dialog ends a running speed test (its workers stop)
    $('modelsDlg').addEventListener('close', () => { if (document.querySelector('#mdList .mdtest[data-running]')) closeRunner(); });
    const guide = (ev) => { if (ev) ev.preventDefault(); $('modelGuideDlg').showModal(); };
    $('btnModelGuide').addEventListener('click', guide);
    $('mdGuide').addEventListener('click', guide);
    $('lgClose').addEventListener('click', () => $('modelGuideDlg').close());
    $('maSave').addEventListener('click', saveAdd);
    $('maCancel').addEventListener('click', () => { adding = null; $('modelAddDlg').close(); });
  }
  wire();
  NS.upUi = { closeRunner, getRunner, defaultPresets };
})();
